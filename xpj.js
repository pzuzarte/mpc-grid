"use strict";
/* Read and write MPC Sample .xpj project files.

   An .xpj is gzip-compressed text: five header lines followed by JSON. Numbers
   JavaScript can't reproduce exactly, such as 1.0 or a 64-bit integer, are kept
   as their original text, so an unedited project is rewritten byte for byte. A
   project that can't be reproduced exactly can be viewed but not saved.
*/
const Xpj = (() => {
  const HEADER_LINES = 5;
  const NOTE_EVENT = 3;
  const AUTOMATION_EVENT = 2;
  /* The pad filter settings the MPC Sample records as automation: cutoff and resonance
     from 0 to 1, and the filter mode as its type number divided by 29. */
  const FILTER = { cutoff: 514, resonance: 515, mode: 1082 };
  /* Pitch as the MPC records it: coarse in semitones, from -36 to +36, as 0.5 plus
     semitones/72, and fine in cents, from -99 to +99, as 0.5 plus cents/198. */
  const PITCH = { coarse: 1043, fine: 1044 };
  const PITCH_STEPS = { 1043: 72, 1044: 198 };
  const FILTER_PARAMETERS = new Set([...Object.values(FILTER), ...Object.values(PITCH)]);
  const MODE_SCALE = 29;
  // The mode knob's eight positions, in order, with the type each stores.
  const FILTER_MODES = [
    { name: "Off", type: 0 }, { name: "Classic", type: 29 }, { name: "LPF2", type: 2 }, { name: "LPF4", type: 3 },
    { name: "HPF2", type: 7 }, { name: "HPF4", type: 8 }, { name: "BPF2", type: 11 }, { name: "BPF4", type: 12 },
  ];
  const DATA_SUFFIX = "_[ProjectData]";
  const SEQUENCE_SLOTS = 16;
  const MAX_BARS = 64;

  class XpjError extends Error {}

  const num = (value) => (JSON.isRawJSON(value) ? Number(value.rawJSON) : value);
  // Float fields must stay floats in the file: 1 is written as 1.0.
  const toFloat = (value) =>
    (Number.isInteger(value) ? JSON.rawJSON(value.toFixed(1)) : value);

  function parseJson(text) {
    return JSON.parse(text, (_key, value, context) => {
      if (typeof value === "number" && String(value) !== context.source) {
        return JSON.rawJSON(context.source);
      }
      return value;
    });
  }

  // The MPC writes one value per line with no indentation.
  function serialiseJson(value) {
    if (value === null || typeof value !== "object") {
      return typeof value === "number" ? String(value) : JSON.stringify(value);
    }
    if (JSON.isRawJSON(value)) return value.rawJSON;
    if (Array.isArray(value)) {
      if (!value.length) return "[]";
      return `[\n${value.map(serialiseJson).join(",\n")}\n]`;
    }
    const keys = Object.keys(value);
    if (!keys.length) return "{}";
    const items = keys.map((key) => `${JSON.stringify(key)}: ${serialiseJson(value[key])}`);
    return `{\n${items.join(",\n")}\n}`;
  }

  function deepCopy(value) {
    if (value === null || typeof value !== "object" || JSON.isRawJSON(value)) return value;
    if (Array.isArray(value)) return value.map(deepCopy);
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepCopy(v)]));
  }

  // Field values observed on notes recorded by MPC Sample firmware 1.3.0.12.
  function noteTemplate() {
    const note = {
      version: 1,
      note: 36,
      velocity: toFloat(1),
      length: 240,
      probability: 100,
      ratchet: 1,
      articulation: 197,
    };
    const defaults = [0.5, 0.5, 0, 0, 0, 0.5, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    defaults.forEach((value, index) => {
      note[`modifierValue${index}`] = toFloat(value);
      note[`modifierActiveState${index}`] = false;
    });
    note["EnumCerealisationWrapper(selectedModifierType)"] = "Tuning (coarse)";
    return note;
  }

  async function pipe(bytes, transform) {
    const stream = new Blob([bytes]).stream().pipeThrough(transform);
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  function textOf(project) {
    return `${project.header.join("\n")}\n${serialiseJson(project.root)}`;
  }

  async function parse(bytes) {
    let text;
    try {
      const raw = await pipe(bytes, new DecompressionStream("gzip"));
      text = new TextDecoder("utf-8", { fatal: true }).decode(raw);
    } catch (error) {
      throw new XpjError(`Not a readable .xpj file: ${error.message}`);
    }
    let bodyStart = 0;
    for (let line = 0; line < HEADER_LINES; line += 1) {
      bodyStart = text.indexOf("\n", bodyStart) + 1;
      if (bodyStart === 0) throw new XpjError("Unexpected .xpj header.");
    }
    const header = text.slice(0, bodyStart - 1).split("\n");
    if (header[0] !== "ACVS") throw new XpjError("Unexpected .xpj header.");
    let root;
    try {
      root = parseJson(text.slice(bodyStart));
    } catch (error) {
      throw new XpjError(`Project data is unreadable: ${error.message}`);
    }
    if (!root.data || !root.data.sequences) throw new XpjError("Project has no sequence data.");
    const project = { header, root, data: root.data };
    project.lossless = textOf(project) === text;
    return project;
  }

  async function serialise(project) {
    if (!project.lossless) {
      throw new XpjError(
        "This project's format couldn't be reproduced exactly, so it won't be saved.");
    }
    return pipe(new TextEncoder().encode(textOf(project)), new CompressionStream("gzip"));
  }

  const isDrumTrack = (track) => track.program && track.program.type === 0 && track.program.drum;

  /* How a pad plays its sample, as the MPC's pad play setting has it:
       oneShot  the whole sample, however long the note
       noteOn   only while the note lasts
       loop     round and round while the note lasts
       reverse  the whole sample, backwards
     One shot and Note on are the amp envelope's OneShot. Reverse is the sample layers'
     direction 1, as Akai's own reversed sounds have it. Loop is the layers' loop switch:
     not yet checked against a project saved by an MPC Sample. */
  const PLAY_MODES = ["oneShot", "noteOn", "loop", "reverse"];
  const sampleLayers = (instrument) => (instrument.layersv || []).filter((layer) => layer.sampleName);

  function playModeOf(instrument) {
    const layers = sampleLayers(instrument);
    if (layers.some((layer) => num(layer.direction) === 1)) return "reverse";
    if (layers.some((layer) => layer.loop === true)) return "loop";
    return instrument.synthSection?.ampEnvelope?.OneShot?.value0 === false ? "noteOn" : "oneShot";
  }

  function setPlayMode(instrument, mode) {
    const oneShot = instrument.synthSection?.ampEnvelope?.OneShot;
    if (oneShot) oneShot.value0 = mode === "oneShot" || mode === "reverse";
    for (const layer of instrument.layersv || []) {
      if ("direction" in layer) layer.direction = mode === "reverse" ? 1 : 0;
      if ("loop" in layer) layer.loop = mode === "loop";
      if ("loopMode" in layer) layer.loopMode = mode === "loop" ? 1 : 0;
    }
  }

  /* Sets pads' play modes: changes is [{pad, mode}]. It's applied after the kit, so a pad
     given a new sample or copied from another pad plays it this way. */
  function setPadModes(project, trackName, changes) {
    const track = project.data.tracks.find((item) => item.name === trackName && isDrumTrack(item));
    if (!track) throw new XpjError(`No drum track called ${JSON.stringify(trackName)}.`);
    for (const { pad, mode } of changes) {
      if (!PLAY_MODES.includes(mode)) throw new XpjError(`Not a play mode: ${JSON.stringify(mode)}.`);
      const instrument = track.program.drum.instruments[pad];
      if (!instrument) throw new XpjError(`There's no pad ${pad + 1}.`);
      setPlayMode(instrument, mode);
    }
  }

  /* Knob FX: the MPC Sample's one insert effect, which any of the pads can play through.
     The effect is on Submix 1, and is repeated on that submix's track and, switched off,
     on the input. A pad plays through it when its audio route is 1 (Submix 1), and goes
     straight to the output at 2. An effect's settings are a small binary block, written as
     text in JUCE's own base 64: a header, then each setting's name and its value as a
     32-bit float from 0 to 1. Worked out from projects saved by firmware 1.3.0.12. */
  const FX_ROUTE = 1;
  const DIRECT_ROUTE = 2;
  const STATE_CHARS = ".ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+";
  const STATE_HEADER = 29;
  const STATE_END = "PRESETNAME";
  // The effects a project can be changed to, with the settings each starts with.
  const KNOB_FX = [
    { name: "LP Filter", uid: 1094932066, settings: [["Freq", 1], ["Res", 0]] },
    {
      name: "Delay Tape Sync",
      uid: 1094932056,
      settings: [["DryWet", 0.3], ["Feedbk", 0.3], ["Head1", 1], ["Head2", 0], ["Head3", 0], ["Head4", 0],
        ["Ramp", 0.5], ["Spread", 0.5], ["Time", 0.375], ["Tone", 0.5], ["WowFlut", 0.5]],
    },
  ];

  function stateBytes(text) {
    const match = /^(\d+)\.([.A-Za-z0-9+]*)$/.exec(typeof text === "string" ? text : "");
    if (!match || Number(match[1]) > 1e6) return null;
    const bytes = new Uint8Array(Number(match[1]));
    [...match[2]].forEach((char, index) => {
      const value = STATE_CHARS.indexOf(char);
      for (let bit = 0; bit < 6; bit += 1) {
        const at = index * 6 + bit;
        if ((value >> bit) & 1 && at >> 3 < bytes.length) bytes[at >> 3] |= 1 << (at & 7);
      }
    });
    return bytes;
  }

  function stateText(bytes) {
    let text = `${bytes.length}.`;
    for (let start = 0; start < bytes.length * 8; start += 6) {
      let value = 0;
      for (let bit = 0; bit < 6; bit += 1) {
        const at = start + bit;
        if (at >> 3 < bytes.length && (bytes[at >> 3] >> (at & 7)) & 1) value |= 1 << bit;
      }
      text += STATE_CHARS[value];
    }
    return text;
  }

  // Where each setting's value is in the block, as [{ name, at, value }], or null if it isn't one we can read.
  function stateSettings(bytes) {
    if (!bytes || bytes.length < STATE_HEADER) return null;
    const data = new DataView(bytes.buffer);
    const ascii = (from, length) => String.fromCharCode(...bytes.subarray(from, from + length));
    if (ascii(0, 4) !== "ACVS" || bytes[8] !== 1) return null;
    const count = data.getUint32(9, true) - 1;
    const settings = [];
    let at = STATE_HEADER;
    while (settings.length < count) {
      if (at + 8 > bytes.length) return null;
      const length = data.getUint32(at, true);
      const valueAt = at + 8 + length;
      if (length < 1 || length > 64 || valueAt + 4 > bytes.length) return null;
      const name = ascii(at + 8, length);
      const value = data.getFloat32(valueAt, true);
      if (!/^[\x20-\x7e]+$/.test(name) || !(value >= 0 && value <= 1)) return null;
      settings.push({ name, at: valueAt, value });
      at = valueAt + 4;
    }
    return settings.length && ascii(at + 1, STATE_END.length) === STATE_END ? settings : null;
  }

  // A new settings block, laid out as the MPC writes it.
  function newState(settings) {
    const size = STATE_HEADER + settings.reduce((sum, [name]) => sum + 12 + name.length, 0) + 1 + STATE_END.length + 4;
    const bytes = new Uint8Array(size);
    const data = new DataView(bytes.buffer);
    const write = (text, at) => { for (let i = 0; i < text.length; i += 1) bytes[at + i] = text.charCodeAt(i); };
    write("ACVS", 0);
    bytes[8] = 1;
    data.setUint32(9, settings.length + 1, true);
    let at = STATE_HEADER;
    for (const [name, value] of settings) {
      data.setUint32(at, name.length, true);
      write(name, at + 8);
      data.setFloat32(at + 8 + name.length, value, true);
      at += 12 + name.length;
    }
    write(STATE_END, at + 1);
    data.setUint32(at + 1 + STATE_END.length, 1, true);
    return stateText(bytes);
  }

  // Every copy of the Knob FX slot, Submix 1's first, or none if the project isn't laid out as expected.
  function fxSlots(project) {
    const { mixer, tracks } = project.data;
    const submix = mixer?.submixes?.[0];
    const slot = (node) => node?.mixable?.inserts?.effects?.[0];
    if (!slot(submix)?.plugin?.description) return [];
    const name = slot(submix).plugin.description.name;
    const track = tracks.find((item) => item.program?.type === 8 && item.name === submix.name);
    return [submix, track?.program, mixer.input].map(slot)
      .filter((item) => item?.plugin?.description?.name === name);
  }

  // The project's Knob FX as { name, enabled, settings: { name: 0..1 } or null }, or null if it has none.
  function knobFxOf(project) {
    const [slot] = fxSlots(project);
    if (!slot) return null;
    const settings = stateSettings(stateBytes(slot.plugin.state));
    return {
      name: slot.plugin.description.name,
      enabled: slot.enable !== false,
      settings: settings && Object.fromEntries(settings.map((item) => [item.name, item.value])),
    };
  }

  /* Changes the effect, its settings, or both: { name, settings: { name: 0..1 } }. Settings
     not given stay as they are. */
  function setKnobFx(project, { name, settings = {} }) {
    const slots = fxSlots(project);
    if (!slots.length) throw new XpjError("This project has no Knob FX to change.");
    const known = KNOB_FX.find((item) => item.name === name);
    for (const { plugin } of slots) {
      if (plugin.description.name !== name) {
        if (!known) throw new XpjError(`Can't change to the effect ${JSON.stringify(name)}.`);
        Object.assign(plugin.description, { name, descriptiveName: name, fileOrIdentifier: name, uid: known.uid });
        Object.assign(plugin, { state: newState(known.settings), programNumber: 0, presetName: "", presetEdited: false });
      }
      const bytes = stateBytes(plugin.state);
      const places = stateSettings(bytes);
      const wanted = Object.entries(settings);
      if (wanted.length && !places) throw new XpjError(`Can't read the settings of ${name}.`);
      for (const [setting, value] of wanted) {
        const place = places.find((item) => item.name === setting);
        if (!place) throw new XpjError(`${name} has no setting called ${JSON.stringify(setting)}.`);
        if (typeof value !== "number" || !(value >= 0 && value <= 1)) throw new XpjError(`${setting} is out of range.`);
        new DataView(bytes.buffer).setFloat32(place.at, value, true);
      }
      if (wanted.length) plugin.state = stateText(bytes);
    }
  }

  // Sets which pads play through the Knob FX: changes is [{pad, on}].
  function setPadFx(project, trackName, changes) {
    const track = project.data.tracks.find((item) => item.name === trackName && isDrumTrack(item));
    if (!track) throw new XpjError(`No drum track called ${JSON.stringify(trackName)}.`);
    if (!fxSlots(project).length) throw new XpjError("This project has no Knob FX to change.");
    for (const { pad, on } of changes) {
      const route = track.program.drum.instruments[pad]?.mixable?.audioRoute;
      if (!route) throw new XpjError(`Pad ${pad + 1} can't be sent to the Knob FX.`);
      route.destination = on ? FX_ROUTE : DIRECT_ROUTE;
      route.audioRouteSubIndex = 0;
    }
  }

  // The edits to pads and the Knob FX among a save's edits, applied once the kit is in place.
  const isPadEdit = (edit) => edit !== null && typeof edit === "object" && edit.sequence === undefined
    && (Array.isArray(edit.padModes) || Array.isArray(edit.padFx) || Boolean(edit.knobFx));

  function applyPadEdits(project, edits) {
    for (const edit of (edits || []).filter(isPadEdit)) {
      if (edit.padModes) setPadModes(project, edit.track, edit.padModes);
      if (edit.knobFx) setKnobFx(project, edit.knobFx);
      if (edit.padFx) setPadFx(project, edit.track, edit.padFx);
    }
  }

  function padRows(track) {
    const noteMap = (track.program.padNoteMap || {}).noteForPad || {};
    const rows = [];
    track.program.drum.instruments.forEach((instrument, pad) => {
      const note = noteMap[`value${pad}`];
      if (note === undefined) return;
      let sample = "";
      let file = "";
      let start = 0;
      let end = 0;
      for (const layer of instrument.layersv || []) {
        sample = layer.sampleName || layer.name || "";
        if (sample) {
          // The sample file and the part of it the pad plays, in frames.
          file = layer.sampleFile || "";
          start = num(layer.sliceInfo?.Start) || 0;
          end = num(layer.sliceInfo?.End) || 0;
          break;
        }
      }
      // The filter mode the pad plays with, unless a sequence's movements change it.
      const filter = instrument.synthSection?.filterData?.value0;
      const filterType = num(filter?.filterType);
      // The pad's own knob settings, which its lanes move away from and back to.
      const setting = (value, fallback) => (Number.isFinite(num(value)) ? num(value) : fallback);
      rows.push({
        pad, note, sample, file, start, end, filterType: Number.isInteger(filterType) ? filterType : null,
        cutoff: setting(filter?.filterCutoff, 1), resonance: setting(filter?.filterResonance, 0),
        coarseTune: setting(instrument.coarseTune, 0), fineTune: setting(instrument.fineTune, 0),
        // One shot plays the whole sample; otherwise it stops when the note ends.
        oneShot: instrument.synthSection?.ampEnvelope?.OneShot?.value0 !== false,
        playMode: playModeOf(instrument),
        // Whether the pad plays through the Knob FX.
        fx: num(instrument.mixable?.audioRoute?.destination) === FX_ROUTE,
      });
    });
    return rows;
  }

  // Track name -> clip, for the sequence's first clip row.
  function clips(sequence) {
    const maps = sequence.value.trackClipMaps;
    return Object.fromEntries((maps[0] || []).map((entry) => [entry.key, entry.value]));
  }

  function view(project) {
    const { data } = project;
    const tracks = data.tracks.filter(isDrumTrack);
    const sequences = data.sequences.map((sequence) => {
      const { value } = sequence;
      const signature = ((value.timeSignatureTrack || {}).timeSignatures || [])[0]
        || { beatsPerBar: 4, beatLength: 960 };
      const sequenceClips = clips(sequence);
      const notes = {};
      const automation = {};
      for (const track of tracks) {
        const clip = sequenceClips[track.name];
        // The pads' filter movements, as recorded on the MPC or drawn here.
        automation[track.name] = (clip ? clip.eventList.events : [])
          .filter((event) => event.type === AUTOMATION_EVENT && event.automation
            && FILTER_PARAMETERS.has(event.automation.parameter))
          .map((event) => ({
            time: event.time, note: event.automation.note, parameter: event.automation.parameter, value: num(event.automation.value),
          }));
        notes[track.name] = (clip ? clip.eventList.events : [])
          .filter((event) => event.type === NOTE_EVENT)
          .map((event) => ({
            time: event.time,
            note: event.note.note,
            velocity: num(event.note.velocity),
            length: event.note.length,
            probability: event.note.probability ?? 100,
          }));
      }
      return {
        key: sequence.key,
        name: value.name,
        bpm: num(value.bpm),
        lengthPulses: value.lengthPulses,
        beatsPerBar: signature.beatsPerBar,
        beatLength: signature.beatLength,
        notes,
        automation,
      };
    });
    sequences.sort((a, b) => a.key - b.key);
    return {
      firmware: project.header[1],
      bpm: data.masterTempoEnabled ? num(data.masterTempo) : null,
      currentSequence: data.currentSequence,
      tracks: tracks.map((track) => ({
        name: track.name,
        pads: padRows(track),
        volume: num(track.volume ?? 0.7079457640647888),
        pan: num(track.pan ?? 0.5),
      })),
      sequences,
      knobFx: knobFxOf(project),
      canSave: project.lossless,
    };
  }

  function findSequence(project, key) {
    const found = project.data.sequences.find((sequence) => sequence.key === key);
    if (!found) throw new XpjError(`No sequence with key ${JSON.stringify(key)}.`);
    return found;
  }

  function cleanNote(raw, lengthPulses) {
    const show = JSON.stringify(raw);
    if (raw === null || typeof raw !== "object") throw new XpjError(`Bad note: ${show}`);
    const { time, note, velocity, length, probability } = raw;
    if (![time, note, length].every(Number.isInteger)) {
      throw new XpjError(`Note has a missing or non-integer value: ${show}`);
    }
    if (typeof velocity !== "number" || !(velocity > 0 && velocity <= 1)) {
      throw new XpjError(`Velocity out of range: ${show}`);
    }
    if (time < 0 || time >= lengthPulses) throw new XpjError(`Note time is outside the sequence: ${show}`);
    if (note < 0 || note > 127) throw new XpjError(`Note number out of range: ${show}`);
    if (length < 1) throw new XpjError(`Note length out of range: ${show}`);
    if (probability !== undefined && probability !== null
        && !(Number.isInteger(probability) && probability >= 0 && probability <= 100)) {
      throw new XpjError(`Probability out of range: ${show}`);
    }
    // A note moved in the grid says where it came from, to keep its other fields.
    const sourceTime = raw.sourceTime ?? time;
    if (!Number.isInteger(sourceTime)) throw new XpjError(`Note has a bad source time: ${show}`);
    return { time, note, velocity, length, probability, sourceTime };
  }

  function newNoteEvent(time, note, velocity, length) {
    return {
      version: 2,
      time,
      type: NOTE_EVENT,
      channel: 0,
      selected: false,
      muted: false,
      invented: false,
      note: { ...noteTemplate(), note, velocity: toFloat(velocity), length },
    };
  }

  /* Replace one track's notes in one sequence. Non-note events are kept, and notes
     that still exist keep every field the grid doesn't edit. */
  function setNotes(project, sequenceKey, trackName, notes) {
    const sequence = findSequence(project, sequenceKey);
    const clip = clips(sequence)[trackName];
    if (!clip) throw new XpjError(`No track named ${JSON.stringify(trackName)} in this sequence.`);
    const cleaned = notes.map((note) => cleanNote(note, sequence.value.lengthPulses));

    const kept = [];
    const existing = new Map();
    for (const event of clip.eventList.events) {
      if (event.type === NOTE_EVENT) {
        const key = `${event.time}:${event.note.note}`;
        if (!existing.has(key)) existing.set(key, []);
        existing.get(key).push(event);
      } else {
        kept.push(event);
      }
    }
    for (const item of cleaned) {
      const matches = existing.get(`${item.sourceTime}:${item.note}`);
      let event;
      if (matches && matches.length) {
        event = matches.shift();
        event.time = item.time;
        if (num(event.note.velocity) !== item.velocity) event.note.velocity = toFloat(item.velocity);
        event.note.length = item.length;
      } else {
        event = newNoteEvent(item.time, item.note, item.velocity, item.length);
      }
      if (item.probability !== undefined && item.probability !== null) {
        event.note.probability = item.probability;
      }
      kept.push(event);
    }
    // Stable, so events sharing a time keep automation ahead of notes.
    kept.sort((a, b) => a.time - b.time);
    clip.eventList.events = kept;
  }

  function cleanPoint(raw, lengthPulses) {
    const show = JSON.stringify(raw);
    if (raw === null || typeof raw !== "object") throw new XpjError(`Bad filter point: ${show}`);
    const { time, note, parameter, value } = raw;
    if (!Number.isInteger(time) || time < 0 || time >= lengthPulses) throw new XpjError(`Filter point outside the sequence: ${show}`);
    if (!Number.isInteger(note) || note < 0 || note > 127) throw new XpjError(`Filter point for a bad pad: ${show}`);
    if (!FILTER_PARAMETERS.has(parameter)) throw new XpjError(`Not a setting the lanes edit: ${show}`);
    if (typeof value !== "number" || !(value >= 0 && value <= 1)) throw new XpjError(`Filter value out of range: ${show}`);
    const steps = PITCH_STEPS[parameter];
    if (steps && Math.abs(Math.round(value * steps) - value * steps) > 0.001) {
      throw new XpjError(`Not a whole ${parameter === PITCH.coarse ? "semitone" : "cent"}: ${show}`);
    }
    if (parameter === FILTER.mode && !FILTER_MODES.some((mode) => Math.abs(mode.type / MODE_SCALE - value) < 0.001)) {
      throw new XpjError(`Not one of the MPC's filter modes: ${show}`);
    }
    return { time, note, parameter, value };
  }

  function automationEvent(time, note, parameter, value, invented) {
    return {
      version: 2, time, type: AUTOMATION_EVENT, channel: 0, selected: false, muted: false, invented,
      automation: { note, value: toFloat(value), parameter },
    };
  }

  /* Replace one track's filter and pitch movements in one sequence. Other automation and the notes
     are kept. Each pad and setting starts with a point at the sequence's start, which the
     MPC marks as invented, as it does for the ones it records. */
  function setAutomation(project, sequenceKey, trackName, points) {
    const sequence = findSequence(project, sequenceKey);
    const clip = clips(sequence)[trackName];
    if (!clip) throw new XpjError(`No track named ${JSON.stringify(trackName)} in this sequence.`);
    const cleaned = points.map((point) => cleanPoint(point, sequence.value.lengthPulses))
      .sort((a, b) => a.time - b.time);
    const isFilter = (event) => event.type === AUTOMATION_EVENT && event.automation
      && FILTER_PARAMETERS.has(event.automation.parameter);
    const kept = clip.eventList.events.filter((event) => !isFilter(event));
    // A point that hasn't changed keeps its event exactly as the MPC wrote it.
    const before = new Map(clip.eventList.events.filter(isFilter)
      .map((event) => [`${event.automation.note}:${event.automation.parameter}:${event.time}`, event]));
    // In the order given, which for a project read here is the MPC's own order.
    const added = [];
    const seen = new Set();
    const started = new Set();
    for (const point of cleaned) {
      const key = `${point.note}:${point.parameter}`;
      if (seen.has(`${key}:${point.time}`)) continue;
      seen.add(`${key}:${point.time}`);
      if (!started.has(key) && point.time !== 0) added.push(automationEvent(0, point.note, point.parameter, point.value, true));
      started.add(key);
      const same = before.get(`${key}:${point.time}`);
      added.push(same && num(same.automation.value) === point.value
        ? same : automationEvent(point.time, point.note, point.parameter, point.value, point.time === 0));
    }
    // Events at the same time go in order of their type, then as they were, as the MPC
    // saves them: other events (type 1), then automation (2), then notes (3).
    clip.eventList.events = [...kept, ...added]
      .map((event, index) => ({ event, index }))
      .sort((a, b) => a.event.time - b.event.time || (a.event.type ?? 9) - (b.event.type ?? 9) || a.index - b.index)
      .map(({ event }) => event);
  }

  // Sets pads' own filter modes, as the MPC's mode knob does outside recording.
  function setPadFilters(project, trackName, changes) {
    const track = project.data.tracks.find((item) => item.name === trackName);
    if (!track) throw new XpjError(`No track named ${JSON.stringify(trackName)}.`);
    for (const { pad, type } of changes) {
      if (!FILTER_MODES.some((mode) => mode.type === type)) throw new XpjError(`Not one of the MPC's filter modes: ${type}`);
      const filter = track.program?.drum?.instruments?.[pad]?.synthSection?.filterData?.value0;
      if (!filter) throw new XpjError(`Pad ${pad + 1} has no filter settings.`);
      filter.filterType = type;
    }
  }

  function pulsesPerBar(value) {
    const signature = value.timeSignatureTrack.timeSignatures[0];
    return signature.beatsPerBar * signature.beatLength;
  }

  // Events past the new end are dropped.
  function setSequenceLength(project, key, lengthPulses) {
    const { value } = findSequence(project, key);
    const perBar = pulsesPerBar(value);
    if (!Number.isInteger(lengthPulses) || lengthPulses < perBar
        || lengthPulses % perBar || lengthPulses > MAX_BARS * perBar) {
      throw new XpjError(`Sequence length must be 1-${MAX_BARS} whole bars.`);
    }
    if (lengthPulses === value.lengthPulses) return;
    const bars = lengthPulses / perBar;
    Object.assign(value, {
      lengthBars: bars, lengthPulses, loopEndBar: bars, loopEndPulses: lengthPulses,
    });
    if (value.loopStartPulses >= lengthPulses) {
      value.loopStartBar = 0;
      value.loopStartPulses = 0;
    }
    for (const row of value.trackClipMaps) {
      for (const { value: clip } of row) {
        for (const field of ["endPulses", "loopEndPulses"]) {
          if (field in clip) clip[field] = lengthPulses;
        }
        if (clip.eventList) {
          clip.eventList.events = clip.eventList.events.filter((e) => e.time < lengthPulses);
        }
      }
    }
  }

  // Create an empty sequence in a free slot (key 0 is pad 1 on the MPC).
  function addSequence(project, key) {
    if (!Number.isInteger(key) || key < 0 || key >= SEQUENCE_SLOTS) {
      throw new XpjError(`Sequence slot out of range: ${JSON.stringify(key)}.`);
    }
    const { sequences } = project.data;
    if (sequences.some((sequence) => sequence.key === key)) {
      throw new XpjError(`Sequence slot ${key + 1} is already used.`);
    }
    if (!sequences.length) throw new XpjError("Project has no sequence to use as a template.");
    const value = deepCopy(sequences[0].value);
    value.name = `Sequence ${String(key + 1).padStart(2, "0")}`;
    if (value.seqEventList && value.seqEventList.events) value.seqEventList.events = [];
    for (const row of value.trackClipMaps) {
      for (const { value: clip } of row) {
        if (clip.eventList) clip.eventList.events = [];
      }
    }
    const keys = sequences.map((sequence) => sequence.key);
    const descending = keys.every((k, i) => i === 0 || keys[i - 1] >= k);
    sequences.push({ key, value });
    // Projects saved by the MPC list sequences from highest key to lowest.
    if (descending) sequences.sort((a, b) => b.key - a.key);
  }

  // The name the MPC shows for a sequence, kept short and plain.
  function setSequenceName(project, key, name) {
    const { value } = findSequence(project, key);
    const cleaned = String(name ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 32);
    if (!cleaned) throw new XpjError("A sequence needs a name.");
    value.name = cleaned;
  }

  /* The project's tempo, as the MPC's tempo screen sets it: the master tempo, and each
     sequence's own, so it plays at this tempo whether Master Tempo is on or off. */
  function setTempo(project, bpm) {
    if (typeof bpm !== "number" || !Number.isFinite(bpm) || bpm < 20 || bpm > 300) {
      throw new XpjError(`Tempo must be 20-300 BPM, not ${JSON.stringify(bpm)}.`);
    }
    const value = Math.round(bpm * 100) / 100;
    const { data } = project;
    if ("masterTempo" in data) data.masterTempo = toFloat(value);
    for (const { value: sequence } of data.sequences) {
      if ("bpm" in sequence) sequence.bpm = toFloat(value);
    }
  }

  /* Edits are applied in order. {tempo: bpm} sets the project's tempo; put it after any
     edit that creates a sequence, so the new sequence gets it too. */
  /* Each edit is {sequence: key, track: name, notes: [...]} and may also have
     create: true, lengthPulses: n, name: "..." and automation: [{time, note, parameter, value}],
     the track's filter movements. */
  function applyEdits(project, edits) {
    for (const edit of edits) {
      if (edit !== null && typeof edit === "object" && edit.tempo !== undefined && edit.sequence === undefined) {
        setTempo(project, edit.tempo);
        continue;
      }
      // Pads' settings and the Knob FX come after the kit: see applyPadEdits.
      if (isPadEdit(edit)) continue;
      if (edit === null || typeof edit !== "object" || !Array.isArray(edit.notes)) {
        throw new XpjError("Bad edit.");
      }
      if (edit.create) addSequence(project, edit.sequence);
      if (edit.lengthPulses !== undefined) {
        setSequenceLength(project, edit.sequence, edit.lengthPulses);
      }
      setNotes(project, edit.sequence, edit.track, edit.notes);
      if (Array.isArray(edit.automation)) setAutomation(project, edit.sequence, edit.track, edit.automation);
      if (Array.isArray(edit.padFilters)) setPadFilters(project, edit.track, edit.padFilters);
      if (typeof edit.name === "string" && edit.name.trim()) setSequenceName(project, edit.sequence, edit.name);
    }
  }

  /* Kits: which sample each pad plays. A pad's sample is its first layer's, so a new
     sample goes on layer 1 and the other layers are emptied, as loading a sample onto a
     pad does on the MPC. Each change is one of
       {pad, sample: {name, file, frames}}  a sample in the project's folder,
       {pad, from: n}                       a copy of pad n as the project has it,
       {pad, clear: true}                   an empty pad. */
  const copyOf = (value) => parseJson(serialiseJson(value));

  function emptyLayer(layer) {
    layer.sampleName = "";
    layer.sampleFile = "";
    layer.sampleStart = 0;
    layer.sampleEnd = 0;
    layer.loopStart = 0;
    layer.loopEnd = 0;
    layer.offset = 0;
    if (layer.sliceInfo) {
      Object.assign(layer.sliceInfo, { Start: 0, End: 0, LoopStart: 0, LoopMode: 0, PulsePosition: 0 });
    }
  }

  /* The lists of samples the MPC loads with the project: the project's own, and the drum
     track's. A one-shot's tempo is written as 20.0, as the MPC does for drum hits. */
  const ONE_SHOT_TEMPO = 20;
  const EMPTY_PAD_TEMPO = 120;

  function addSampleEntry(project, track, { name, file }) {
    const lists = [project.data.samples || (project.data.samples = [])];
    if (Array.isArray(track.samples)) lists.push(track.samples);
    for (const samples of lists) {
      if (samples.some((entry) => entry.path === file)) continue;
      samples.push({
        version: 1, name, path: file, loadImpl: 0,
        metadata: { tempo: toFloat(ONE_SHOT_TEMPO), rootNote: 60, tune: toFloat(0), key: "C Major" },
      });
    }
  }

  function setKit(project, { track: trackName, pads }) {
    const track = project.data.tracks.find((item) => item.name === trackName && isDrumTrack(item));
    if (!track) throw new XpjError(`No drum track called ${JSON.stringify(trackName)}.`);
    const instruments = track.program.drum.instruments;
    // Copies come from the pads as they were, so pads can swap places.
    const before = instruments.map(copyOf);
    for (const change of pads) {
      const { pad } = change;
      if (!Number.isInteger(pad) || !instruments[pad]) throw new XpjError(`There's no pad ${pad + 1}.`);
      if (Number.isInteger(change.from)) {
        if (!before[change.from]) throw new XpjError(`There's no pad ${change.from + 1}.`);
        instruments[pad] = copyOf(before[change.from]);
        continue;
      }
      const layers = instruments[pad].layersv || [];
      for (const layer of layers) emptyLayer(layer);
      // The MPC sets a pad's tempo from its sample, and an empty pad has 120.0.
      if ("tempo" in instruments[pad]) instruments[pad].tempo = toFloat(change.clear ? EMPTY_PAD_TEMPO : ONE_SHOT_TEMPO);
      if (change.clear) continue;
      const { name, file, frames } = change.sample || {};
      if (!name || !file || !Number.isInteger(frames) || frames < 1 || !layers[0]) {
        throw new XpjError(`Pad ${pad + 1} has a bad sample.`);
      }
      Object.assign(layers[0], { active: true, sampleName: name, sampleFile: file, sliceIndex: 129 });
      layers[0].sliceInfo = {
        ...(layers[0].sliceInfo || {}),
        Start: 0, End: frames - 1, LoopStart: 0, LoopMode: 1, PulsePosition: 0,
        LoopCrossfadeLength: 0, LoopCrossfadeType: 0,
      };
      addSampleEntry(project, track, { name, file });
    }
  }

  function cleanName(name) {
    let cleaned = String(name ?? "").trim();
    if (cleaned.toLowerCase().endsWith(".xpj")) cleaned = cleaned.slice(0, -4);
    if (!/^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$/.test(cleaned)) {
      throw new XpjError("Project names can use letters, numbers, spaces, '_', '-' and '.'");
    }
    return cleaned;
  }

  /* The samples on a project's drum pads, to load its kit into another project:
     [{ pad, name, file }], where file is in the project's DATA_SUFFIX folder. */
  function kitSamples(project) {
    const track = project.data.tracks.find(isDrumTrack);
    if (!track) return [];
    return padRows(track).filter((row) => row.sample)
      .map((row) => ({ pad: row.pad, name: row.sample, file: row.file || `${row.sample}.wav` }));
  }

  /* The samples on the pads of an MPC desktop drum program (.xpm, as in Akai's
     expansions): [{ pad, name, file }], from each pad's first layer with a sample.
     Instrument 1 is pad A01. file is the sample's own file if the program names one,
     otherwise "" and the sample is found by name beside the program. Throws XpjError if
     the text isn't a drum program. */
  function xpmSamples(text) {
    const program = /<Program\s+type="([^"]*)"/.exec(text);
    if (!program) throw new XpjError("Not an MPC program file.");
    if (program[1] !== "Drum") throw new XpjError(`It's a ${program[1].toLowerCase()} program, not a drum kit.`);
    const unescape = (value) => value.replace(/&(lt|gt|quot|apos|amp);/g, (_, name) => ({
      lt: "<", gt: ">", quot: '"', apos: "'", amp: "&",
    })[name]);
    const field = (block, name) => unescape((new RegExp(`<${name}>([^<]*)</${name}>`).exec(block) || [])[1] || "").trim();
    const samples = [];
    const instruments = /<Instrument\s+number="(\d+)">([\s\S]*?)<\/Instrument>/g;
    for (let match = instruments.exec(text); match; match = instruments.exec(text)) {
      const pad = Number(match[1]) - 1;
      if (pad < 0 || pad > 127) continue;
      for (const layer of match[2].split(/<Layer\s/).slice(1)) {
        const name = field(layer, "SampleName");
        if (!name) continue;
        samples.push({ pad, name, file: field(layer, "SampleFile").split(/[\\/]/).pop() });
        break;
      }
    }
    return samples;
  }

  return {
    DATA_SUFFIX,
    FILTER,
    FILTER_MODES,
    KNOB_FX,
    PITCH,
    PITCH_STEPS,
    PLAY_MODES,
    MODE_SCALE,
    SEQUENCE_SLOTS,
    XpjError,
    addSequence,
    applyEdits,
    applyPadEdits,
    cleanName,
    clips,
    findSequence,
    kitSamples,
    xpmSamples,
    parse,
    serialise,
    setAutomation,
    setNotes,
    setPadFilters,
    setPadModes,
    setKit,
    setKnobFx,
    setPadFx,
    setSequenceLength,
    view,
  };
})();

if (typeof module !== "undefined") module.exports = Xpj;
