"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const Xpj = require("../xpj.js");
const {
  gunzipText, gzip, makeProject, projectBytes, projectText,
} = require("./helpers.js");

const NOTE = { time: 0, note: 36, velocity: 1, length: 10 };

const eventsOf = (project, key = 0) =>
  Xpj.clips(Xpj.findSequence(project, key))["Drum 001"].eventList.events;
const notesOf = (project, key = 0) => eventsOf(project, key).filter((e) => e.type === 3);
const textOf = async (project) => gunzipText(await Xpj.serialise(project));

test("unedited project is rewritten byte for byte, including 1.0 and 64-bit integers", async () => {
  const project = await makeProject();
  assert.equal(project.lossless, true);
  const text = await textOf(project);
  assert.equal(text, projectText());
  assert.ok(text.includes("9223372036854775807"));
  assert.ok(text.includes('"bpm": 120.0'));
});

test("rejects files that aren't projects", async () => {
  await assert.rejects(Xpj.parse(new TextEncoder().encode("not gzip")), Xpj.XpjError);
  await assert.rejects(Xpj.parse(await gzip("NOPE\na\nb\nc\nd\n{}")), Xpj.XpjError);
  await assert.rejects(Xpj.parse(await gzip("ACVS\na\nb\nc\nd\n{not json")), Xpj.XpjError);
  await assert.rejects(Xpj.parse(await gzip("ACVS\na\nb\nc\nd\n{}")), Xpj.XpjError);
});

test("a project that can't be reproduced exactly can be viewed but not saved", async () => {
  // JavaScript moves number-like keys to the front of an object.
  const text = projectText().replace('"tracks": [', '"5": 1,\n"tracks": [');
  const project = await Xpj.parse(await gzip(text));
  assert.equal(project.lossless, false);
  assert.equal(Xpj.view(project).canSave, false);
  await assert.rejects(Xpj.serialise(project), Xpj.XpjError);
});

test("view lists drum tracks, pads, notes and tempo as plain numbers", async () => {
  const view = Xpj.view(await makeProject());
  assert.deepEqual(view.tracks.map((t) => t.name), ["Drum 001"]);
  assert.deepEqual(view.tracks[0].pads[0], { pad: 0, note: 36, sample: "Kick", file: "", start: 0, end: 0, filterType: null, cutoff: 1, resonance: 0, coarseTune: 0, fineTune: 0, oneShot: true, playMode: "oneShot", fx: false });
  assert.deepEqual(view.sequences[0].notes["Drum 001"], [
    { time: 0, note: 36, velocity: 1, length: 100, probability: 50 },
  ]);
  assert.equal(view.bpm, 90);
  assert.equal(view.sequences[0].bpm, 120);
  assert.equal(view.canSave, true);
});

test("resaving unchanged notes changes nothing at all", async () => {
  const project = await makeProject();
  const notes = Xpj.view(project).sequences[0].notes["Drum 001"];
  Xpj.setNotes(project, 0, "Drum 001", notes);
  assert.equal(await textOf(project), projectText());
});

test("adding a note keeps existing fields and automation, and sorts by time", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", [
    { time: 480, note: 38, velocity: 0.5, length: 240 },
    { time: 0, note: 36, velocity: 0.75, length: 100 },
  ]);
  const events = eventsOf(project);
  assert.deepEqual(events.map((e) => e.type), [1, 3, 3]);
  assert.deepEqual(events.map((e) => e.time), [0, 0, 480]);
  assert.equal(events[1].note.probability, 50);
  assert.equal(events[1].note.velocity, 0.75);
  assert.equal(events[2].note.note, 38);
  assert.equal(events[2].note.ratchet, 1);
});

test("a new note writes float fields as floats", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", [{ time: 240, note: 37, velocity: 1, length: 10 }]);
  const text = await textOf(project);
  assert.ok(text.includes('"velocity": 1.0'));
  assert.ok(text.includes('"modifierValue2": 0.0'));
  assert.ok(text.includes('"modifierValue6": 1.0'));
});

test("probability is saved, and kept when not sent", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", [
    { time: 0, note: 36, velocity: 1, length: 100 },
    { time: 240, note: 37, velocity: 1, length: 100, probability: 25 },
  ]);
  assert.deepEqual(notesOf(project).map((e) => e.note.probability), [50, 25]);
});

test("a moved note keeps its other fields", async () => {
  const project = await makeProject();
  notesOf(project)[0].note.articulation = 123;
  Xpj.setNotes(project, 0, "Drum 001", [
    { time: 60, note: 36, velocity: 1, length: 100, sourceTime: 0 },
  ]);
  const [moved] = notesOf(project);
  assert.equal(moved.time, 60);
  assert.equal(moved.note.articulation, 123);
  assert.equal(moved.note.probability, 50);
});

test("a stale source time makes a new note", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", [
    { time: 60, note: 36, velocity: 1, length: 100, sourceTime: 999 },
  ]);
  assert.deepEqual(notesOf(project).map((e) => [e.time, e.note.probability]), [[60, 100]]);
});

test("removing notes keeps automation", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", []);
  assert.deepEqual(eventsOf(project).map((e) => e.type), [1]);
});

test("bad notes are rejected without changing the project", async () => {
  const bad = [
    { ...NOTE, time: 7680 },
    { ...NOTE, time: -1 },
    { ...NOTE, note: 128 },
    { ...NOTE, velocity: 0 },
    { ...NOTE, velocity: 1.5 },
    { ...NOTE, length: 0 },
    { ...NOTE, time: 1.5 },
    { ...NOTE, time: "0" },
    { ...NOTE, probability: 101 },
    { ...NOTE, probability: -1 },
    { ...NOTE, probability: 50.5 },
    { ...NOTE, sourceTime: "x" },
    { time: 0 },
    null,
  ];
  for (const note of bad) {
    const project = await makeProject();
    assert.throws(() => Xpj.setNotes(project, 0, "Drum 001", [NOTE, note]), Xpj.XpjError,
      JSON.stringify(note));
    assert.equal(await textOf(project), projectText());
  }
});

test("unknown targets are rejected", async () => {
  const project = await makeProject();
  assert.throws(() => Xpj.setNotes(project, 99, "Drum 001", []), Xpj.XpjError);
  assert.throws(() => Xpj.setNotes(project, 0, "Nope", []), Xpj.XpjError);
});

test("a new sequence is empty and the existing one is untouched", async () => {
  const project = await makeProject();
  const before = JSON.stringify(eventsOf(project));
  Xpj.addSequence(project, 4);
  assert.deepEqual(project.data.sequences.map((s) => s.key), [4, 0]);
  const created = Xpj.findSequence(project, 4);
  assert.equal(created.value.name, "Sequence 05");
  const clip = Xpj.clips(created)["Drum 001"];
  assert.deepEqual(clip.eventList.events, []);
  assert.ok((await textOf(project)).includes("9223372036854775807"));
  assert.equal(JSON.stringify(eventsOf(project)), before);
});

test("used or invalid slots are rejected", async () => {
  const project = await makeProject();
  for (const key of [0, -1, 16, "3", true, 1.5]) {
    assert.throws(() => Xpj.addSequence(project, key), Xpj.XpjError, String(key));
  }
});

test("length updates the sequence and clips, and trims events", async () => {
  const project = await makeProject();
  Xpj.setNotes(project, 0, "Drum 001", [NOTE, { ...NOTE, time: 5000 }]);
  Xpj.setSequenceLength(project, 0, 3840);
  const { value } = Xpj.findSequence(project, 0);
  assert.deepEqual(
    [value.lengthBars, value.lengthPulses, value.loopEndBar, value.loopEndPulses],
    [1, 3840, 1, 3840]);
  const clip = Xpj.clips(Xpj.findSequence(project, 0))["Drum 001"];
  assert.deepEqual([clip.endPulses, clip.loopEndPulses], [3840, 3840]);
  assert.deepEqual(clip.eventList.events.map((e) => e.time), [0, 0]);
});

test("lengths that aren't whole bars are rejected", async () => {
  const project = await makeProject();
  for (const length of [0, 100, 3841, -3840, 3840.5, true, 65 * 3840]) {
    assert.throws(() => Xpj.setSequenceLength(project, 0, length), Xpj.XpjError, String(length));
  }
});

test("edits can create, resize and fill a sequence", async () => {
  const project = await makeProject();
  Xpj.applyEdits(project, [{
    sequence: 6,
    track: "Drum 001",
    create: true,
    lengthPulses: 15360,
    notes: [{ ...NOTE, time: 15000 }],
  }]);
  const reread = await Xpj.parse(await Xpj.serialise(project));
  const sequence = Xpj.view(reread).sequences.find((s) => s.key === 6);
  assert.equal(sequence.lengthPulses, 15360);
  assert.equal(sequence.notes["Drum 001"][0].time, 15000);
  assert.throws(
    () => Xpj.applyEdits(project, [{ sequence: 6, track: "Drum 001", create: true, notes: [] }]),
    Xpj.XpjError);
});

test("view includes the track's volume and pan", async () => {
  const project = await makeProject();
  project.data.tracks[0].volume = 0.5;
  project.data.tracks[0].pan = 0.25;
  const [track] = Xpj.view(project).tracks;
  assert.deepEqual([track.volume, track.pan], [0.5, 0.25]);
});

test("automation recorded on the MPC survives editing notes", async () => {
  const project = await makeProject();
  const recorded = {
    version: 2, time: 480, type: 2, channel: 0, automation: { note: 36, value: 0.25, parameter: 514 },
  };
  eventsOf(project).push(recorded);
  Xpj.setNotes(project, 0, "Drum 001", [
    { time: 0, note: 36, velocity: 1, length: 100 },
    { time: 960, note: 37, velocity: 1, length: 100 },
  ]);
  assert.ok(eventsOf(project).includes(recorded));
  assert.deepEqual(eventsOf(project).map((e) => e.time), [0, 0, 480, 960]);
});

test("project names are checked", () => {
  assert.equal(Xpj.cleanName(" song v2.xpj "), "song v2");
  for (const name of ["../evil", "a/b", "", ".hidden", "a".repeat(80)]) {
    assert.throws(() => Xpj.cleanName(name), Xpj.XpjError, name);
  }
});

// Read-only checks against any real projects kept beside the code, which aren't
// part of the repository.
const libraryDir = path.join(__dirname, "..", "library");
const realProjects = fs.existsSync(libraryDir)
  ? fs.readdirSync(libraryDir).filter((n) => n.endsWith(".xpj") && !n.startsWith("."))
  : [];

for (const name of realProjects) {
  test(`real project ${name} is reproduced exactly`, async () => {
    const bytes = fs.readFileSync(path.join(libraryDir, name));
    const project = await Xpj.parse(bytes);
    assert.equal(project.lossless, true);
    const view = Xpj.view(project);
    for (const sequence of view.sequences) {
      for (const [track, notes] of Object.entries(sequence.notes)) {
        Xpj.setNotes(project, sequence.key, track, notes);
      }
    }
    assert.equal(await textOf(project), await gunzipText(bytes));
  });
}

test("sample project helper is valid", async () => {
  assert.ok((await projectBytes()).length > 0);
});

test("filter movements are written as the MPC records them, and read back", async () => {
  const project = await makeProject();
  const { FILTER, MODE_SCALE } = Xpj;
  Xpj.applyEdits(project, [{
    sequence: 0, track: "Drum 001", notes: [NOTE],
    automation: [
      { time: 480, note: 36, parameter: FILTER.cutoff, value: 0.25 },
      { time: 960, note: 36, parameter: FILTER.mode, value: 3 / MODE_SCALE },
    ],
  }]);
  const automation = eventsOf(project).filter((e) => e.type === 2);
  // Each setting gets an invented starting point at 0, as the MPC saves them.
  assert.deepEqual(automation.map((e) => [e.time, e.invented, e.automation.parameter]),
    [[0, true, FILTER.cutoff], [0, true, FILTER.mode], [480, false, FILTER.cutoff], [960, false, FILTER.mode]]);
  const again = await Xpj.parse(await Xpj.serialise(project));
  const points = Xpj.view(again).sequences[0].automation["Drum 001"];
  assert.equal(points.length, 4);
  assert.ok(points.some((p) => p.time === 480 && p.value === 0.25));
});

test("only real filter modes and in-range values are accepted, and other automation is kept", async () => {
  const project = await makeProject();
  const other = { version: 2, time: 0, type: 2, channel: 0, selected: false, muted: false, invented: true, automation: { note: 36, value: 0.5, parameter: 9999 } };
  eventsOf(project).unshift(other);
  const edit = (point) => () => Xpj.applyEdits(project, [{ sequence: 0, track: "Drum 001", notes: [NOTE], automation: [point] }]);
  assert.throws(edit({ time: 0, note: 36, parameter: Xpj.FILTER.mode, value: 0.5 }), /filter modes/);
  assert.throws(edit({ time: 0, note: 36, parameter: Xpj.FILTER.cutoff, value: 1.5 }), /out of range/);
  assert.throws(edit({ time: 0, note: 36, parameter: 9999, value: 0.5 }), /Not a setting the lanes edit/);
  edit({ time: 0, note: 36, parameter: Xpj.FILTER.resonance, value: 0.4 })();
  assert.ok(eventsOf(project).includes(other));
  assert.equal(Xpj.FILTER_MODES.map((m) => m.name).join(" "), "Off Classic LPF2 LPF4 HPF2 HPF4 BPF2 BPF4");
});

test("a pad's own filter mode is read and saved", async () => {
  const project = await makeProject();
  project.data.tracks[0].program.drum.instruments[0].synthSection = { filterData: { value0: { filterType: 29 } } };
  const pad = Xpj.view(project).tracks[0].pads[0];
  assert.equal(pad.filterType, 29);
  Xpj.applyEdits(project, [{ sequence: 0, track: "Drum 001", notes: [NOTE], padFilters: [{ pad: pad.pad, type: 8 }] }]);
  const again = await Xpj.parse(await Xpj.serialise(project));
  assert.equal(Xpj.view(again).tracks[0].pads[0].filterType, 8);
  assert.throws(() => Xpj.applyEdits(project, [{ sequence: 0, track: "Drum 001", notes: [NOTE], padFilters: [{ pad: pad.pad, type: 5 }] }]), /filter modes/);
});

test("pitch movements are whole semitones or cents around the centre", async () => {
  const project = await makeProject();
  const { PITCH } = Xpj;
  Xpj.applyEdits(project, [{ sequence: 0, track: "Drum 001", notes: [NOTE], automation: [
    { time: 0, note: 36, parameter: PITCH.coarse, value: 0.5 + 7 / 72 },
    { time: 240, note: 36, parameter: PITCH.fine, value: 0.5 - 50 / 198 },
  ] }]);
  const points = Xpj.view(await Xpj.parse(await Xpj.serialise(project))).sequences[0].automation["Drum 001"];
  assert.equal(Math.round((points.find((p) => p.parameter === PITCH.coarse).value - 0.5) * 72), 7);
  assert.throws(() => Xpj.applyEdits(project, [{ sequence: 0, track: "Drum 001", notes: [NOTE], automation: [
    { time: 0, note: 36, parameter: PITCH.coarse, value: 0.51 },
  ] }]), /whole semitone/);
});

test("the blank project has empty pads, no samples and one empty sequence", async () => {
  const bytes = new Uint8Array(require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "blank.xpj")));
  const project = await Xpj.parse(bytes);
  assert.equal(project.lossless, true);
  const view = Xpj.view(project);
  assert.equal(view.tracks.length, 1);
  assert.equal(view.tracks[0].pads.length, 128);
  assert.ok(view.tracks[0].pads.every((pad) => !pad.sample));
  assert.deepEqual(project.data.samples, []);
  assert.deepEqual(view.sequences.map((s) => Object.values(s.notes).flat().length), [0]);
});

test("kitSamples lists the samples on a project's pads, with their files", async () => {
  const project = await makeProject();
  assert.deepEqual(Xpj.kitSamples(project), [{ pad: 0, name: "Kick", file: "Kick.wav" }]);
  const pads = project.data.tracks[0].program.drum.instruments;
  pads[5].layersv = [{ sampleName: "", sampleFile: "" }, { sampleName: "Snare 2", sampleFile: "Snare 2.WAV" }];
  assert.deepEqual(Xpj.kitSamples(project).map((item) => [item.pad, item.file]), [[0, "Kick.wav"], [5, "Snare 2.WAV"]]);
});

test("kitSamples of a project with no drum track is empty", async () => {
  const project = await makeProject();
  project.data.tracks = [];
  assert.deepEqual(Xpj.kitSamples(project), []);
});

const xpm = (type, instruments) => `<?xml version="1.0" encoding="UTF-8"?>
<MPCVObject>
  <Program type="${type}">
    <Instruments>
${instruments.map(([number, layers]) => `      <Instrument number="${number}">
        <Layers>
${layers.map(([name, file = ""], i) => `          <Layer number="${i + 1}">
            <SampleName>${name}</SampleName>
            <SampleFile>${file}</SampleFile>
          </Layer>`).join("\n")}
        </Layers>
      </Instrument>`).join("\n")}
    </Instruments>
  </Program>
</MPCVObject>`;

test("xpmSamples reads a drum program's pads from their first layer with a sample", () => {
  const text = xpm("Drum", [
    [1, [["Kick &amp; Sub"]]],
    [2, [[""], ["Clap 1"], ["Snare 1"]]],
    [3, [[""]]],
    [16, [["Hat", "C:\\Samples\\Hat.wav"]]],
    [129, [["Too far"]]],
  ]);
  assert.deepEqual(Xpj.xpmSamples(text), [
    { pad: 0, name: "Kick & Sub", file: "" },
    { pad: 1, name: "Clap 1", file: "" },
    { pad: 15, name: "Hat", file: "Hat.wav" },
  ]);
});

test("xpmSamples refuses programs that aren't drum kits", () => {
  assert.throws(() => Xpj.xpmSamples(xpm("Keygroup", [[1, [["Piano"]]]])), /keygroup program/);
  assert.throws(() => Xpj.xpmSamples("<html></html>"), Xpj.XpjError);
});

test("a tempo edit sets the master tempo and every sequence's, new ones included", async () => {
  const project = await makeProject();
  Xpj.applyEdits(project, [
    { sequence: 5, track: "Drum 001", create: true, notes: [] },
    { tempo: 97 },
  ]);
  const saved = Xpj.view(await Xpj.parse(await Xpj.serialise(project)));
  assert.equal(saved.bpm, 97);
  assert.deepEqual(saved.sequences.map((s) => s.bpm), saved.sequences.map(() => 97));
  // Float fields stay floats in the file.
  const text = await textOf(project);
  assert.match(text, /"masterTempo": 97\.0\b/);
  assert.match(text, /"bpm": 97\.0\b/);
});

test("a tempo edit keeps fractions and refuses tempos the MPC can't play", async () => {
  const project = await makeProject();
  Xpj.applyEdits(project, [{ tempo: 92.5 }]);
  assert.equal(Xpj.view(project).sequences[0].bpm, 92.5);
  for (const tempo of [0, 400, "120", NaN]) {
    assert.throws(() => Xpj.applyEdits(project, [{ tempo }]), /Tempo must be 20-300 BPM/);
  }
});

const blankProject = () => Xpj.parse(fs.readFileSync(path.join(__dirname, "..", "blank.xpj")));
const drumPads = (project) => project.data.tracks.find((t) => t.program?.drum).program.drum.instruments;

test("play modes are written as the MPC has them, and read back", async () => {
  const project = await blankProject();
  const track = Xpj.view(project).tracks[0].name;
  const pads = drumPads(project);
  for (const pad of [0, 1, 2, 3]) pads[pad].layersv[0].sampleName = "Hit";
  Xpj.setPadModes(project, track, [
    { pad: 0, mode: "oneShot" }, { pad: 1, mode: "noteOn" }, { pad: 2, mode: "loop" }, { pad: 3, mode: "reverse" },
  ]);
  const saved = await Xpj.parse(await Xpj.serialise(project));
  const view = Xpj.view(saved).tracks[0].pads;
  assert.deepEqual([0, 1, 2, 3].map((pad) => view.find((row) => row.pad === pad).playMode), ["oneShot", "noteOn", "loop", "reverse"]);
  const after = drumPads(saved);
  assert.equal(after[1].synthSection.ampEnvelope.OneShot.value0, false);
  assert.equal(after[3].layersv[0].direction, 1);
  assert.equal(after[3].synthSection.ampEnvelope.OneShot.value0, true);
  assert.equal(after[2].layersv[0].loop, true);
  // Back to one shot clears the others.
  Xpj.setPadModes(saved, track, [{ pad: 3, mode: "oneShot" }, { pad: 2, mode: "oneShot" }]);
  assert.equal(drumPads(saved)[3].layersv[0].direction, 0);
  assert.equal(drumPads(saved)[2].layersv[0].loop, false);
  assert.throws(() => Xpj.setPadModes(saved, track, [{ pad: 0, mode: "sideways" }]), /Not a play mode/);
});

test("play mode edits are left for after the kit, and applied by applyPadEdits", async () => {
  const project = await blankProject();
  const track = Xpj.view(project).tracks[0].name;
  drumPads(project)[5].layersv[0].sampleName = "Hit";
  const edits = [{ track, padModes: [{ pad: 5, mode: "reverse" }] }];
  Xpj.applyEdits(project, edits);
  assert.equal(drumPads(project)[5].layersv[0].direction, 0);
  Xpj.applyPadEdits(project, edits);
  assert.equal(drumPads(project)[5].layersv[0].direction, 1);
});

const fxCopies = ({ data }) => [
  data.mixer.submixes[0],
  data.tracks.find((t) => t.program?.type === 8).program,
  data.mixer.input,
].map((node) => node.mixable.inserts.effects[0]);
const reopened = async (project) => Xpj.parse(await Xpj.serialise(project));
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

test("a project's Knob FX and the pads that use it are read", async () => {
  const view = Xpj.view(await blankProject());
  assert.deepEqual(view.knobFx, { name: "LP Filter", enabled: true, settings: { Freq: 1, Res: 0 } });
  assert.ok(view.tracks[0].pads.every((pad) => pad.fx));
  // A project without a mixer has none.
  assert.equal(Xpj.view(await makeProject()).knobFx, null);
});

test("Knob FX settings change only their own values, in every copy of the effect", async () => {
  const project = await blankProject();
  const before = await textOf(project);
  const states = fxCopies(project).map((slot) => slot.plugin.state);
  Xpj.setKnobFx(project, { name: "LP Filter", settings: { Freq: 0.5, Res: 0.25 } });
  const saved = await reopened(project);
  assert.deepEqual(Xpj.view(saved).knobFx.settings, { Freq: 0.5, Res: 0.25 });
  assert.equal(new Set(fxCopies(saved).map((slot) => slot.plugin.state)).size, 1);
  assert.deepEqual(fxCopies(saved).map((slot) => slot.enable), [true, true, false]);
  // Put back, the project is the same, byte for byte.
  Xpj.setKnobFx(saved, { name: "LP Filter", settings: { Freq: 1, Res: 0 } });
  assert.deepEqual(fxCopies(saved).map((slot) => slot.plugin.state), states);
  assert.equal(await textOf(saved), before);
});

test("the Knob FX can change to another effect and back", async () => {
  const project = await blankProject();
  const before = await textOf(project);
  Xpj.setKnobFx(project, { name: "Delay Tape Sync", settings: { DryWet: 0.6 } });
  const saved = await reopened(project);
  const { name, settings } = Xpj.view(saved).knobFx;
  assert.equal(name, "Delay Tape Sync");
  assert.equal(Object.keys(settings).length, 11);
  near(settings.DryWet, 0.6);
  near(settings.Feedbk, 0.3);
  for (const { plugin } of fxCopies(saved)) {
    assert.equal(Number(plugin.description.uid), 1094932056);
    assert.equal(plugin.description.fileOrIdentifier, "Delay Tape Sync");
    assert.match(plugin.state, /^233\./); // As long as the MPC's own.
  }
  // A new LP Filter's settings are the same as the ones the MPC wrote.
  Xpj.setKnobFx(saved, { name: "LP Filter" });
  assert.equal(await textOf(saved), before);
});

test("pads are sent through the Knob FX or past it, after the kit is in place", async () => {
  const project = await blankProject();
  const track = Xpj.view(project).tracks[0].name;
  const edits = [{ track, padFx: [{ pad: 0, on: false }, { pad: 5, on: false }, { pad: 5, on: true }], knobFx: { name: "LP Filter", settings: { Res: 0.5 } } }];
  Xpj.applyEdits(project, edits);
  assert.ok(Xpj.view(project).tracks[0].pads.every((pad) => pad.fx));
  Xpj.applyPadEdits(project, edits);
  const view = Xpj.view(await reopened(project));
  assert.deepEqual(view.tracks[0].pads.filter((pad) => !pad.fx).map((pad) => pad.pad), [0]);
  assert.equal(view.knobFx.settings.Res, 0.5);
});

test("Knob FX changes that can't be made are refused", async () => {
  const project = await blankProject();
  assert.throws(() => Xpj.setKnobFx(project, { name: "Spring Reverb" }), /Can't change/);
  assert.throws(() => Xpj.setKnobFx(project, { name: "LP Filter", settings: { Mix: 0.5 } }), /no setting/);
  assert.throws(() => Xpj.setKnobFx(project, { name: "LP Filter", settings: { Freq: 1.5 } }), /out of range/);
  assert.throws(() => Xpj.setPadFx(project, "Drum 001", [{ pad: 500, on: true }]), /can't be sent/);
  // An effect whose settings can't be read is shown by name, and its pads can still be chosen.
  for (const { plugin } of fxCopies(project)) { plugin.description.name = "Mystery"; plugin.state = "3.abcd"; }
  assert.deepEqual(Xpj.view(project).knobFx, { name: "Mystery", enabled: true, settings: null });
  assert.throws(() => Xpj.setKnobFx(project, { name: "Mystery", settings: { Freq: 1 } }), /Can't read/);
});
