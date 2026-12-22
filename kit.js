"use strict";
/* The Kit tab: browse samples on this computer, put them on the pads, hear them, and
   save the kit into a new copy of the open project, ready to copy to the card.

   Pads are laid out as on the MPC Sample, 16 to a bank with pad 1 at the bottom left,
   in banks A-H. Changes are kept here until saved: a new sample from the computer, a
   copy of another pad, or an empty pad. Saving writes a new project in the library with
   the new samples in its folder, so the original is never changed.

   It uses the page's state and project functions from app.js, which loads after it. */
const Kit = (() => {
  const TAB_KEY = "mpc-grid-tab";
  const FOLDER_KEY = "kit-samples-folder";
  const PATH_KEY = "mpc-grid-kit-path";
  const AUTOPLAY_KEY = "mpc-grid-kit-autoplay";
  const BANK_SIZE = 16;
  const BANK_COUNT = 8;
  const PAD_COUNT = BANK_SIZE * BANK_COUNT;
  // The MPC software's keys for pads 1-16: the bottom row of the keyboard is the bottom row of pads.
  const PAD_KEYS = ["z", "x", "c", "v", "a", "s", "d", "f", "q", "w", "e", "r", "1", "2", "3", "4"];
  const MOST_LISTED = 2000;
  const MOST_INDEXED = 30000;
  const MOST_FOUND = 500;
  const BUFFERS_KEPT = 200;
  const HISTORY_KEPT = 100;

  const kit = {
    tab: "seq",
    bank: 0,
    selected: 0,
    changes: new Map(), // pad -> { type: "new", name, file, key, source } | { type: "from", pad } | { type: "clear" }
    swaps: [], // Pad swaps whose notes were moved in the grid, not saved yet: [padA, padB].
    history: [],
    future: [],
    projectPath: null,
    folder: null,
    folderState: "none", // none, ready, permission
    trail: [], // Folders below the chosen one, each { name, handle }.
    entries: [],
    cursor: -1,
    search: "",
    index: null,
    indexing: null,
    autoplay: true,
    ctx: null,
    buffers: new Map(),
    voices: new Map(),
    dragging: null, // { kind: "file", entry } or { kind: "pad", pad }
  };

  const el = (id) => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const padName = (pad) => `${"ABCDEFGH"[Math.floor(pad / BANK_SIZE)]}${String((pad % BANK_SIZE) + 1).padStart(2, "0")}`;
  const say = (message, isError) => setStatus(message, isError);

  /* ---------- Folder storage ---------- */

  // The same small store the project backend uses, which can keep folder handles.
  const store = (() => {
    let opened = null;
    const db = () => {
      opened ||= new Promise((resolve, reject) => {
        const request = indexedDB.open("mpc-grid", 1);
        request.onupgradeneeded = () => request.result.createObjectStore("kv");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return opened;
    };
    const run = async (mode, action) => {
      const base = await db();
      return new Promise((resolve, reject) => {
        const request = action(base.transaction("kv", mode).objectStore("kv"));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    };
    return {
      get: (key) => run("readonly", (kv) => kv.get(key)),
      set: (key, value) => run("readwrite", (kv) => kv.put(value, key)),
    };
  })();

  function remember(key, value) {
    try { localStorage.setItem(key, value); } catch { /* Only a convenience. */ }
  }
  function recall(key) {
    try { return localStorage.getItem(key); } catch { return null; }
  }

  /* ---------- Pads ---------- */

  const projectPads = () => (state.view?.tracks?.[0]?.pads || []);
  const original = (pad) => projectPads().find((item) => item.pad === pad) || { pad, sample: "", file: "" };

  // What a pad holds now, with any change made here.
  function padNow(pad) {
    const change = kit.changes.get(pad);
    if (!change) {
      const base = original(pad);
      return { sample: base.sample, file: base.file, start: base.start, end: base.end, from: pad, changed: false };
    }
    if (change.type === "new") return { sample: change.name, source: change.source, key: change.key, changed: true, change };
    if (change.type === "from") {
      const base = original(change.pad);
      return { sample: base.sample, file: base.file, start: base.start, end: base.end, from: change.pad, changed: true, change };
    }
    return { sample: "", changed: true, change };
  }

  // The change that puts what a pad holds now onto another pad.
  function changeFor(pad) {
    const change = kit.changes.get(pad);
    if (change) return { ...change };
    return original(pad).sample ? { type: "from", pad } : { type: "clear" };
  }

  function setChange(pad, change) {
    const unchanged = (change.type === "from" && change.pad === pad) || (change.type === "clear" && !original(pad).sample);
    if (unchanged) kit.changes.delete(pad);
    else kit.changes.set(pad, change);
  }

  // A step for Undo. swap is the pads whose notes a change swapped, to swap back.
  function snapshot(swap = null) {
    const step = new Map(kit.changes);
    step.swap = swap;
    kit.history.push(step);
    if (kit.history.length > HISTORY_KEPT) kit.history.shift();
    kit.future = [];
  }

  function undo(redo = false) {
    const from = redo ? kit.future : kit.history;
    const to = redo ? kit.history : kit.future;
    if (!from.length) {
      say(redo ? "Nothing to redo in the kit." : "Nothing to undo in the kit.");
      return;
    }
    const step = from.pop();
    const now = new Map(kit.changes);
    now.swap = step.swap;
    to.push(now);
    kit.changes = step;
    // A swap's notes swap back, or again for Redo.
    if (step.swap) moveNotes(...step.swap);
    renderPads();
    say(redo ? "Redone." : "Undone.");
  }

  function sourceKey(file, where = "") {
    return `${where}/${file.name}:${file.size}:${file.lastModified}`;
  }

  function loadOnto(pad, file, where) {
    const { name, file: fileName } = Samples.cleanName(file.name);
    setChange(pad, { type: "new", name, file: fileName, key: sourceKey(file, where), source: file });
  }

  async function loadEntry(entry, pad = kit.selected, { advance = true } = {}) {
    const where = entry.where ?? currentWhere();
    // Moves on straight away, so pressing Enter quickly fills pad after pad.
    if (advance && pad + 1 < PAD_COUNT) {
      selectPad(pad + 1, { keepBank: false });
      renderPads();
    }
    try {
      const file = await entry.handle.getFile();
      snapshot();
      loadOnto(pad, file, where);
      renderPads();
      say(`${padName(pad)}: ${Samples.cleanName(file.name).name}. Save kit keeps it.`);
    } catch (error) {
      say(`Couldn't read ${entry.name}: ${error.message}`, true);
    }
  }

  // Files dropped from the computer go on pads from the one they're dropped on.
  function loadDropped(files, pad) {
    const audio = [...files].filter((file) => Samples.isAudio(file.name));
    if (!audio.length) {
      say("Drop WAV, AIFF, MP3 or FLAC files onto a pad.", true);
      return;
    }
    snapshot();
    const placed = audio.slice(0, PAD_COUNT - pad);
    placed.forEach((file, i) => loadOnto(pad + i, file, "dropped"));
    selectPad(pad, { keepBank: false });
    renderPads();
    say(placed.length === 1 ? `${padName(pad)}: ${Samples.cleanName(placed[0].name).name}.` : `Put ${placed.length} samples on ${padName(pad)} to ${padName(pad + placed.length - 1)}.`);
  }

  /* ---------- Pad swaps and the grid's notes ---------- */

  /* Swaps two pads' notes in the grid, and remembers it until the kit is saved. The
     swaps are autosaved with the patterns, so if the kit's swaps are lost before saving
     (the page closes, or another project opens), the notes can be put back. */
  function moveNotes(a, b) {
    kit.swaps.push([a, b]);
    return swapPadNotes(a, b);
  }

  // The swaps to autosave with this project's patterns.
  const unsavedSwaps = () => (kit.projectPath === state.path ? kit.swaps.map((swap) => [...swap]) : []);

  function movePad(from, to, copy) {
    if (from === to) return;
    snapshot(copy ? null : [from, to]);
    const moving = changeFor(from);
    if (copy) setChange(to, moving);
    else {
      // Marked, so both halves of a swap are dropped together if another project opens.
      const other = { ...changeFor(to), swapped: true };
      setChange(to, { ...moving, swapped: true });
      setChange(from, other);
    }
    // A swap takes the patterns with the sounds; a copy leaves them.
    const moved = copy ? 0 : moveNotes(from, to);
    selectPad(to, { keepBank: true });
    renderPads();
    const notes = moved ? `, with their ${moved} note(s) in the patterns` : "";
    say(copy ? `Copied ${padName(from)} to ${padName(to)}. Its notes in the patterns stay on ${padName(from)}.` : `Swapped ${padName(from)} and ${padName(to)}${notes}.`);
  }

  function clearPad(pad = kit.selected) {
    if (!padNow(pad).sample) return;
    snapshot();
    setChange(pad, { type: "clear" });
    renderPads();
    say(`Emptied ${padName(pad)}.`);
  }

  function revertPad(pad = kit.selected) {
    if (!kit.changes.has(pad)) return;
    snapshot();
    kit.changes.delete(pad);
    renderPads();
    say(`${padName(pad)} is back as the project has it.`);
  }

  function emptyAll() {
    const used = [];
    for (let pad = 0; pad < PAD_COUNT; pad += 1) if (padNow(pad).sample) used.push(pad);
    if (!used.length) return;
    snapshot();
    for (const pad of used) setChange(pad, { type: "clear" });
    renderPads();
    say(`Emptied ${used.length} pad(s), to start a kit from scratch. Undo puts them back.`);
  }

  function selectPad(pad, { keepBank = false } = {}) {
    kit.selected = Math.max(0, Math.min(PAD_COUNT - 1, pad));
    if (!keepBank || Math.floor(kit.selected / BANK_SIZE) !== kit.bank) kit.bank = Math.floor(kit.selected / BANK_SIZE);
  }

  function setBank(bank) {
    kit.bank = bank;
    kit.selected = bank * BANK_SIZE + (kit.selected % BANK_SIZE);
    renderPads();
  }

  /* ---------- Sound ---------- */

  function audio() {
    if (!kit.ctx) kit.ctx = new AudioContext({ sampleRate: Samples.RATE, latencyHint: "interactive" });
    if (kit.ctx.state === "suspended") kit.ctx.resume().catch(() => {});
    return kit.ctx;
  }

  async function decode(bytes, name) {
    const ctx = audio();
    if (Samples.isAiff(name) || String.fromCharCode(...bytes.subarray(0, 4)) === "FORM") {
      const read = Samples.readAiff(bytes);
      if (!read) throw new Error("this kind of AIFF can't be read here");
      const buffer = ctx.createBuffer(read.channels.length, Math.max(1, read.channels[0].length), read.rate);
      read.channels.forEach((data, i) => buffer.copyToChannel(data, i));
      return buffer;
    }
    return ctx.decodeAudioData(bytes.slice().buffer);
  }

  async function bufferFor(key, name, readBytes) {
    if (kit.buffers.has(key)) {
      const kept = kit.buffers.get(key);
      kit.buffers.delete(key);
      kit.buffers.set(key, kept);
      return kept;
    }
    const buffer = await decode(await readBytes(), name);
    kit.buffers.set(key, buffer);
    while (kit.buffers.size > BUFFERS_KEPT) kit.buffers.delete(kit.buffers.keys().next().value);
    return buffer;
  }

  // A buffer played backwards, made once for each buffer.
  const reversedBuffers = new WeakMap();
  function reversed(buffer) {
    if (!reversedBuffers.has(buffer)) {
      const back = audio().createBuffer(buffer.numberOfChannels, buffer.length, buffer.sampleRate);
      for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
        back.copyToChannel(buffer.getChannelData(channel).slice().reverse(), channel);
      }
      reversedBuffers.set(buffer, back);
    }
    return reversedBuffers.get(buffer);
  }

  /* The part of a buffer a pad plays, from frame start to frame end (0 for the end), as
     { buffer, from, length } in seconds, backwards when the pad plays in reverse. */
  function region(buffer, start, end, backwards) {
    const rate = buffer.sampleRate;
    const last = end > start ? Math.min(end, buffer.length - 1) : buffer.length - 1;
    const first = Math.min(start, last);
    const played = backwards ? reversed(buffer) : buffer;
    const from = (backwards ? buffer.length - 1 - last : first) / rate;
    return { buffer: played, from, length: (last - first + 1) / rate };
  }

  const playModeOf = (pad) => (typeof padPlayMode === "function" ? padPlayMode(pad) : "oneShot");

  function play(buffer, voice, start = 0, end = 0, backwards = false, pad = null) {
    const ctx = audio();
    kit.voices.get(voice)?.stop();
    const source = ctx.createBufferSource();
    const part = region(buffer, start, end, backwards);
    source.buffer = part.buffer;
    source.connect(pad === null ? ctx.destination : KnobFx.outputFor(ctx, pad));
    source.start(0, part.from, part.length);
    source.onended = () => { if (kit.voices.get(voice) === source) kit.voices.delete(voice); };
    kit.voices.set(voice, source);
  }

  function silence() {
    for (const source of kit.voices.values()) source.stop();
    kit.voices.clear();
  }

  // Where a pad's sound comes from, or null if it has none this page can play.
  function padSound(pad) {
    const now = padNow(pad);
    if (!now.sample) return null;
    if (now.source) {
      return { now, key: `new:${now.key}`, name: now.source.name, start: 0, end: 0, read: async () => new Uint8Array(await now.source.arrayBuffer()) };
    }
    if (!now.file || isBlank()) return { now, missing: true };
    const path = state.path;
    return { now, key: `project:${path}:${now.file}`, name: now.file, start: now.start || 0, end: now.end || 0, read: () => backend.readSample({ path, file: now.file }) };
  }

  async function hearPad(pad) {
    flash(pad);
    const sound = padSound(pad);
    if (!sound) return;
    if (sound.missing) {
      say(`${padName(pad)} plays ${sound.now.sample} on the MPC. Open the project here to hear it from this computer.`);
      return;
    }
    try {
      const buffer = await bufferFor(sound.key, sound.name, sound.read);
      play(buffer, `pad:${pad}`, sound.start, sound.end, playModeOf(pad) === "reverse", pad);
    } catch (error) {
      say(`Couldn't play ${sound.now.sample}: ${error.message}`, true);
    }
  }

  /* ---------- Playing the sequencer through the kit ----------
     An output for the Output menu that behaves like a MIDI port: note messages play the
     kit's samples from this computer, timed with the audio clock, and with an MPC it also
     passes everything on to it. Each pad plays one sound at a time, as on the MPC, and a
     pad that isn't one shot stops when its note ends. */
  const ports = new Map();
  const noteVoices = new Map(); // pad -> { source, gain }
  const scheduled = new Set();

  const padForNote = (note) => {
    const found = projectPads().find((item) => item.note === note);
    if (found) return found.pad;
    const pad = (note - 36 + 128) % 128;
    return pad < PAD_COUNT ? pad : -1;
  };

  // A time from performance.now() as a time on the audio clock.
  function audioTime(at) {
    const ctx = audio();
    if (at === undefined) return ctx.currentTime;
    return ctx.currentTime + Math.max(0, (at - performance.now()) / 1000);
  }

  /* How long a note's pad plays its sample, in seconds, as the MPC plays it: the part of
     the sample the pad plays, at the pad's tuning. { seconds } when it's known now. When
     the sample has to be loaded first, seconds is null and later gives it. Both are null
     when the pad has no sample this page can read. */
  function sampleLength(note) {
    const pad = padForNote(note);
    const sound = pad >= 0 ? padSound(pad) : null;
    if (!sound) return { seconds: null, later: null };
    const settings = original(sound.now.from ?? pad);
    const cents = (settings.coarseTune || 0) * 100 + (settings.fineTune || 0);
    const start = sound.now.start || 0;
    const end = sound.now.end || 0;
    const seconds = (frames) => (frames > 0 ? frames / Samples.RATE / 2 ** (cents / 1200) : null);
    if (end > start) return { seconds: seconds(end - start + 1), later: null };
    if (sound.missing) return { seconds: null, later: null };
    const fromBuffer = (buffer) => seconds(Math.round(buffer.duration * Samples.RATE) - start);
    const kept = kit.buffers.get(sound.key);
    if (kept) return { seconds: fromBuffer(kept), later: null };
    return { seconds: null, later: bufferFor(sound.key, sound.name, sound.read).then(fromBuffer).catch(() => null) };
  }

  function startVoice(pad, buffer, sound, velocity, when) {
    const ctx = audio();
    const settings = original(sound.now.from ?? pad);
    const mode = playModeOf(pad);
    const part = region(buffer, sound.start, sound.end, mode === "reverse");
    const source = ctx.createBufferSource();
    source.buffer = part.buffer;
    const cents = (settings.coarseTune || 0) * 100 + (settings.fineTune || 0);
    if (cents) source.playbackRate.value = 2 ** (cents / 1200);
    const gain = ctx.createGain();
    gain.gain.value = velocity / 127;
    source.connect(gain).connect(KnobFx.outputFor(ctx, pad));
    const previous = noteVoices.get(pad);
    if (previous) fade(previous, when);
    // A looping pad goes round its part of the sample until its note ends.
    if (mode === "loop") {
      source.loop = true;
      source.loopStart = part.from;
      source.loopEnd = part.from + part.length;
      source.start(when, part.from);
    } else {
      source.start(when, part.from, part.length);
    }
    const voice = { source, gain, oneShot: mode === "oneShot" || mode === "reverse" };
    noteVoices.set(pad, voice);
    scheduled.add(source);
    source.onended = () => {
      scheduled.delete(source);
      if (noteVoices.get(pad) === voice) noteVoices.delete(pad);
    };
    if (kit.tab === "kit") window.setTimeout(() => flash(pad), Math.max(0, (when - ctx.currentTime) * 1000));
  }

  // Ends a sound quickly without a click.
  function fade(voice, when) {
    try {
      voice.gain.gain.setTargetAtTime(0, when, 0.004);
      voice.source.stop(when + 0.03);
    } catch {
      // Already stopped.
    }
  }

  function noteOn(note, velocity, at) {
    const pad = padForNote(note);
    const sound = pad >= 0 && padSound(pad);
    if (!sound || sound.missing) return;
    const kept = kit.buffers.get(sound.key);
    if (kept) {
      startVoice(pad, kept, sound, velocity, audioTime(at));
      return;
    }
    // Not loaded yet: it plays if it's ready in time, and is ready for the next time round.
    bufferFor(sound.key, sound.name, sound.read).then((buffer) => {
      if (at === undefined || at - performance.now() > -60) startVoice(pad, buffer, sound, velocity, audioTime(at));
    }).catch(() => {});
  }

  function noteOff(note, at) {
    const pad = padForNote(note);
    const voice = noteVoices.get(pad);
    if (voice && !voice.oneShot) fade(voice, audioTime(at));
  }

  function silenceNotes() {
    for (const source of scheduled) {
      try { source.stop(); } catch { /* Already stopped. */ }
    }
    scheduled.clear();
    noteVoices.clear();
  }

  function receive(bytes, at) {
    const kind = bytes[0] & 0xf0;
    if (kind === 0x90 && bytes[2] > 0) noteOn(bytes[1], bytes[2], at);
    else if (kind === 0x80 || kind === 0x90) noteOff(bytes[1], at);
    else if (kind === 0xb0 && (bytes[1] === 120 || bytes[1] === 123)) silenceNotes();
  }

  // The output for the Output menu, alone or with a MIDI port to pass everything on to.
  function output(midi = null) {
    const key = midi ? midi.id : "";
    if (!ports.has(key) || ports.get(key).midi !== midi) {
      ports.set(key, {
        id: midi ? `both:${midi.id}` : "kit",
        name: midi ? `${midi.name} + this computer` : "This computer (kit sounds)",
        isKit: true,
        midi,
        send(bytes, at) {
          if (midi) {
            if (at === undefined) midi.send(bytes);
            else midi.send(bytes, at);
          }
          receive(bytes, at);
        },
        silence: silenceNotes,
      });
    }
    return ports.get(key);
  }

  // Loads every pad's sound, so the first time through a pattern isn't missing hits.
  async function preload() {
    for (let pad = 0; pad < PAD_COUNT; pad += 1) {
      const sound = padSound(pad);
      if (!sound || sound.missing || kit.buffers.has(sound.key)) continue;
      try {
        await bufferFor(sound.key, sound.name, sound.read);
      } catch {
        // It's tried again when the pad plays.
      }
    }
  }

  async function hearEntry(entry) {
    if (!entry || entry.kind !== "file") return;
    try {
      const file = await entry.handle.getFile();
      const buffer = await bufferFor(`file:${sourceKey(file, entry.where ?? currentWhere())}`, file.name, async () => new Uint8Array(await file.arrayBuffer()));
      play(buffer, "browse");
    } catch (error) {
      say(`Couldn't play ${entry.name}: ${error.message}`, true);
    }
  }

  function flash(pad) {
    const node = el("kit-pads")?.querySelector(`[data-pad="${pad}"]`);
    if (!node) return;
    node.classList.remove("hit");
    void node.offsetWidth;
    node.classList.add("hit");
  }

  /* ---------- Saving ---------- */

  // A new sample as the MPC wants it: its own bytes if it's already a suitable WAV, or converted.
  async function prepare(change) {
    const bytes = new Uint8Array(await change.source.arrayBuffer());
    if (Samples.isWav(change.source.name)) {
      const info = Samples.wavInfo(bytes);
      if (Samples.keepsAsIs(info)) return { bytes, frames: info.frames, converted: false };
    }
    let buffer = await decode(bytes, change.source.name);
    if (buffer.sampleRate !== Samples.RATE) {
      const frames = Math.max(1, Math.ceil(buffer.length * Samples.RATE / buffer.sampleRate));
      const offline = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), frames, Samples.RATE);
      const source = offline.createBufferSource();
      source.buffer = buffer;
      source.connect(offline.destination);
      source.start();
      buffer = await offline.startRendering();
    }
    const channels = [buffer.getChannelData(0)];
    if (buffer.numberOfChannels > 1) channels.push(buffer.getChannelData(1));
    return { bytes: Samples.encodeWav(channels), frames: buffer.length, converted: true };
  }

  /* The kit's changes, ready to save with the project: { kit, pads, converted }, or null
     if no pads have changed. kit is what backend saves take. */
  async function pending() {
    if (!kit.changes.size) return null;
    silence();
    const prepared = new Map(); // source key -> { name, file, bytes, frames }
    const usedNames = new Set();
    const pads = [];
    let converted = 0;
    for (const [pad, change] of [...kit.changes].sort((a, b) => a[0] - b[0])) {
      if (change.type === "from") pads.push({ pad, from: change.pad });
      else if (change.type === "clear") pads.push({ pad, clear: true });
      else {
        let ready = prepared.get(change.key);
        if (!ready) {
          const made = await prepare(change);
          if (made.converted) converted += 1;
          // Two different files with the same name get different names here.
          let { name: sampleName, file } = change;
          for (let n = 2; usedNames.has(file.toLowerCase()); n += 1) {
            sampleName = `${change.name}-${n}`;
            file = `${sampleName}.wav`;
          }
          usedNames.add(file.toLowerCase());
          ready = { name: sampleName, file, bytes: made.bytes, frames: made.frames };
          prepared.set(change.key, ready);
        }
        pads.push({ pad, sample: { name: ready.name, file: ready.file, frames: ready.frames } });
      }
    }
    return {
      kit: { track: track().name, pads, files: [...prepared.values()].map((item) => ({ name: item.file, bytes: item.bytes })) },
      pads: pads.length,
      converted,
    };
  }

  // Forgets the kit's changes, as Discard changes does. The grid's notes come back from the project.
  function discard() {
    kit.changes.clear();
    kit.history = [];
    kit.future = [];
    kit.swaps = [];
    renderPads();
  }

  // After the kit is saved into a project, its pads are the project's own.
  function saved() {
    kit.changes.clear();
    kit.history = [];
    kit.future = [];
    kit.swaps = [];
    for (const key of kit.buffers.keys()) if (key.startsWith("project:")) kit.buffers.delete(key);
    renderPads();
  }

  // What a pad holds if the kit changed it and that isn't saved yet: its sample's name, or
  // "" if it was emptied. null if it's as the project has it.
  function sampleOn(pad) {
    const change = kit.changes.get(pad);
    return change ? padNow(pad).sample : null;
  }

  /* ---------- Kits from other projects ---------- */

  // Projects, and the MPC software's drum programs. Its other programs aren't kits.
  const isKit = (name) => /\.(xpj|xpm)$/i.test(name) && !name.startsWith("._")
    && !/\.(keygroup|audio|midi|cv|plugin)\.xpm$/i.test(name);
  const kitStem = (name) => name.replace(/(\.drum)?\.(xpj|xpm)$/i, "");

  // The audio files in a folder, by lower-case name and by lower-case name without its type.
  async function audioFiles(dir) {
    const files = new Map();
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind !== "file" || !Samples.isAudio(name)) continue;
      const lower = name.toLowerCase();
      files.set(lower, handle);
      // Some of Akai's files have a space before the type ("Kik .WAV").
      const stem = lower.replace(/\.[^.]*$/, "").trim();
      if (!files.has(stem)) files.set(stem, handle);
    }
    return files;
  }

  /* Puts another kit on the pads, each sample on the pad it has there, and empties the
     other pads. A kit is an MPC Sample project, with its samples in its data folder
     beside it, as the MPC saves them, or a drum program (.xpm) from the MPC software or
     Akai's expansions, with its samples in the same folder. One Undo takes it back off.
     The patterns aren't changed. */
  async function loadKit(entry) {
    const program = /\.xpm$/i.test(entry.name);
    const stem = kitStem(entry.name);
    let samples;
    let data;
    let dataName;
    try {
      const file = await entry.handle.getFile();
      if (program) {
        samples = Xpj.xpmSamples(await file.text());
        data = entry.dir;
        dataName = "";
      } else {
        samples = Xpj.kitSamples(await Xpj.parse(new Uint8Array(await file.arrayBuffer())));
        dataName = `${stem}${Xpj.DATA_SUFFIX}`;
        data = await entry.dir.getDirectoryHandle(dataName).catch(() => null);
      }
    } catch (error) {
      say(`Couldn't load ${entry.name}: ${error.message}`, true);
      return;
    }
    if (!samples.length) {
      say(`${stem} has no samples on its pads.`, true);
      return;
    }
    if (!data) {
      say(`${stem}'s samples weren't found: they should be in a folder called ${dataName} beside it.`, true);
      return;
    }
    const base = entry.where ?? currentWhere();
    const where = dataName ? `${base}/${dataName}` : base;
    const files = await audioFiles(data);
    const found = [];
    const missing = [];
    for (const sample of samples) {
      // The MPC software writes .WAV, and may leave the file's name out.
      const handle = (sample.file && files.get(sample.file.toLowerCase())) || files.get(sample.name.toLowerCase().trim());
      if (handle) found.push({ pad: sample.pad, file: await handle.getFile() });
      else missing.push(sample.name);
    }
    if (!found.length) {
      say(`None of ${stem}'s samples are in ${dataName ? `its ${dataName} folder` : "its folder"}.`, true);
      return;
    }
    snapshot();
    const loaded = new Set(found.map((item) => item.pad));
    for (let pad = 0; pad < PAD_COUNT; pad += 1) if (!loaded.has(pad) && padNow(pad).sample) setChange(pad, { type: "clear" });
    for (const { pad, file } of found) loadOnto(pad, file, where);
    selectPad(found[0].pad);
    renderPads();
    const gone = missing.length ? ` ${missing.length} weren't found: ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? "..." : ""}.` : "";
    say(`Loaded the ${stem} kit: ${found.length} sample(s) on their own pads, and the other pads emptied. Undo (Cmd+Z) puts your pads back; Save keeps it.${gone}`, Boolean(missing.length));
  }

  /* ---------- Sample browser ---------- */

  const currentDir = () => (kit.trail.length ? kit.trail[kit.trail.length - 1].handle : kit.folder);
  const currentWhere = () => kit.trail.map((item) => item.name).join("/");

  async function listFolder(dir) {
    const entries = [];
    for await (const [name, handle] of dir.entries()) {
      if (name.startsWith(".")) continue;
      if (handle.kind === "directory") entries.push({ kind: "dir", name, handle });
      else if (Samples.isAudio(name)) entries.push({ kind: "file", name, handle });
      else if (isKit(name)) entries.push({ kind: "kit", name, handle, dir });
      if (entries.length >= MOST_LISTED) break;
    }
    const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    return entries.sort((a, b) => (a.kind === b.kind ? order.compare(a.name, b.name) : a.kind === "dir" ? -1 : 1));
  }

  async function showFolder({ keepCursor = false } = {}) {
    if (!kit.folder || kit.folderState !== "ready") {
      kit.entries = [];
      renderBrowser();
      return;
    }
    try {
      kit.entries = await listFolder(currentDir());
    } catch (error) {
      kit.entries = [];
      say(`Couldn't open that folder: ${error.message}`, true);
    }
    if (!keepCursor) kit.cursor = kit.entries.findIndex((entry) => entry.kind === "file");
    if (kit.cursor < 0 && kit.entries.length) kit.cursor = 0;
    remember(PATH_KEY, JSON.stringify(kit.trail.map((item) => item.name)));
    renderBrowser();
  }

  async function openFolder(entry) {
    kit.trail.push({ name: entry.name, handle: entry.handle });
    kit.search = "";
    el("kit-search").value = "";
    await showFolder();
  }

  async function goUp(levels = 1) {
    if (!kit.trail.length || levels <= 0) return;
    const left = kit.trail.slice(-levels)[0]?.name;
    kit.trail = kit.trail.slice(0, Math.max(0, kit.trail.length - levels));
    await showFolder();
    const back = kit.entries.findIndex((entry) => entry.name === left);
    if (back >= 0) {
      kit.cursor = back;
      renderBrowser();
    }
  }

  async function useFolder(handle, { restore = false } = {}) {
    kit.folder = handle;
    kit.trail = [];
    kit.index = null;
    kit.search = "";
    el("kit-search").value = "";
    kit.folderState = (await handle.queryPermission({ mode: "read" })) === "granted" ? "ready" : "permission";
    renderFolderButton();
    // Goes back into the folder you were in last time, or shows the top of a new one.
    if (restore && kit.folderState === "ready") await restoreTrail();
    else await showFolder();
  }

  async function chooseFolder() {
    if (kit.folder && kit.folderState === "permission") {
      if ((await kit.folder.requestPermission({ mode: "read" })) === "granted") {
        kit.folderState = "ready";
        renderFolderButton();
        await restoreTrail();
      }
      return;
    }
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: "kit-samples", mode: "read" });
    } catch (error) {
      if (error.name !== "AbortError") say(error.message, true);
      return;
    }
    await store.set(FOLDER_KEY, handle);
    remember(PATH_KEY, "[]");
    await useFolder(handle);
    say(`Browsing ${handle.name}. Arrow keys move through the samples and play them, and Enter puts one on the selected pad.`);
  }

  // Goes back into the folder you were last in.
  async function restoreTrail() {
    let names = [];
    try { names = JSON.parse(recall(PATH_KEY) || "[]"); } catch { names = []; }
    kit.trail = [];
    for (const name of Array.isArray(names) ? names : []) {
      try {
        const handle = await currentDir().getDirectoryHandle(name);
        kit.trail.push({ name, handle });
      } catch {
        break;
      }
    }
    await showFolder();
  }

  // Every sample under the chosen folder, for searching.
  async function buildIndex() {
    if (kit.index) return kit.index;
    if (kit.indexing) return kit.indexing;
    const root = kit.folder;
    kit.indexing = (async () => {
      const found = [];
      const queue = [{ dir: root, where: "" }];
      while (queue.length && found.length < MOST_INDEXED) {
        const { dir, where } = queue.shift();
        try {
          for await (const [name, handle] of dir.entries()) {
            if (name.startsWith(".")) continue;
            if (handle.kind === "directory") queue.push({ dir: handle, where: where ? `${where}/${name}` : name });
            else if (Samples.isAudio(name)) found.push({ kind: "file", name, handle, where, text: `${where}/${name}`.toLowerCase() });
            else if (isKit(name)) found.push({ kind: "kit", name, handle, dir, where, text: `${where}/${name}`.toLowerCase() });
          }
        } catch {
          // A folder that can't be read is skipped.
        }
        if (kit.folder !== root) return null;
        if (found.length % 500 < 20) renderBrowser(found.length);
      }
      const order = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      found.sort((a, b) => order.compare(a.text, b.text));
      if (kit.folder === root) kit.index = found;
      return found;
    })();
    try {
      return await kit.indexing;
    } finally {
      kit.indexing = null;
    }
  }

  async function runSearch() {
    const words = kit.search.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      await showFolder();
      return;
    }
    if (!kit.folder || kit.folderState !== "ready") return;
    const index = await buildIndex();
    const asked = kit.search;
    if (!index || asked !== el("kit-search").value) return;
    kit.entries = index.filter((entry) => words.every((word) => entry.text.includes(word))).slice(0, MOST_FOUND);
    kit.cursor = kit.entries.length ? 0 : -1;
    renderBrowser();
  }

  function moveCursor(step) {
    if (!kit.entries.length) return;
    kit.cursor = Math.max(0, Math.min(kit.entries.length - 1, kit.cursor + step));
    renderBrowser();
    const entry = kit.entries[kit.cursor];
    if (kit.autoplay && entry?.kind === "file") hearEntry(entry);
  }

  async function activate(entry, { load = false } = {}) {
    if (!entry) return;
    if (entry.kind === "dir") await openFolder(entry);
    else if (entry.kind === "kit") { if (load) await loadKit(entry); }
    else if (load) await loadEntry(entry);
    else hearEntry(entry);
  }

  // Puts this sample and the ones after it on the pads from the selected one, to the end of its bank.
  async function fillFromHere() {
    const files = kit.entries.slice(Math.max(0, kit.cursor)).filter((entry) => entry.kind === "file");
    const room = BANK_SIZE - (kit.selected % BANK_SIZE);
    const picked = files.slice(0, room);
    if (!picked.length) {
      say("Pick a sample in the list first.");
      return;
    }
    try {
      const read = await Promise.all(picked.map((entry) => entry.handle.getFile()));
      snapshot();
      read.forEach((file, i) => loadOnto(kit.selected + i, file, picked[i].where ?? currentWhere()));
      const first = kit.selected;
      renderPads();
      say(`Put ${picked.length} samples on ${padName(first)} to ${padName(first + picked.length - 1)}. Undo (Cmd+Z) takes them off.`);
    } catch (error) {
      say(error.message, true);
    }
  }

  /* ---------- Drawing ---------- */

  function renderFolderButton() {
    const button = el("kit-folder");
    const label = el("kit-folder-name");
    if (!kit.folder) {
      button.textContent = "Choose samples folder";
      label.textContent = "No folder";
      label.className = "pill";
    } else if (kit.folderState === "permission") {
      button.textContent = "Allow samples folder";
      label.textContent = kit.folder.name;
      label.className = "pill warn";
    } else {
      button.textContent = "Change folder";
      label.textContent = kit.folder.name;
      label.className = "pill ok";
    }
    button.title = kit.folderState === "permission" ? "The browser asks again on each visit before reading the folder"
      : "Choose the folder your samples are in. Only this page reads it, and nothing is uploaded.";
  }

  function renderCrumbs() {
    const crumbs = el("kit-crumbs");
    const items = [];
    if (kit.folder) {
      const top = make("button", "crumb", kit.folder.name);
      top.type = "button";
      top.onclick = () => goUp(kit.trail.length);
      items.push(top);
      kit.trail.forEach((item, i) => {
        items.push(make("span", "crumb-gap", "/"));
        const crumb = make("button", "crumb", item.name);
        crumb.type = "button";
        crumb.onclick = () => goUp(kit.trail.length - 1 - i);
        items.push(crumb);
      });
    }
    if (kit.search) items.push(make("span", "crumb-note", `Searching ${kit.folder?.name || ""}`));
    crumbs.replaceChildren(...items);
  }

  function renderBrowser(counting) {
    renderCrumbs();
    const list = el("kit-files");
    if (!kit.folder) {
      list.replaceChildren(make("p", "kit-empty", "Choose the folder your samples are in, above. You can also drop files from the Finder straight onto a pad."));
      return;
    }
    if (kit.folderState === "permission") {
      list.replaceChildren(make("p", "kit-empty", `Click Allow samples folder to browse ${kit.folder.name} again.`));
      return;
    }
    if (counting !== undefined || (kit.search && kit.indexing && !kit.index)) {
      list.replaceChildren(make("p", "kit-empty", `Looking through your samples... ${counting ?? ""}`));
      return;
    }
    const rows = [];
    if (!kit.search && kit.trail.length) {
      const up = make("div", "kit-row up");
      up.append(make("span", "kit-icon", "←"), make("span", "kit-row-name", "Up a folder"));
      up.onclick = () => goUp();
      rows.push(up);
    }
    kit.entries.forEach((entry, i) => {
      const row = make("div", `kit-row ${entry.kind}`);
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === kit.cursor));
      row.dataset.index = i;
      row.append(make("span", "kit-icon", entry.kind === "dir" ? "▸" : entry.kind === "kit" ? "▦" : "♪"));
      const dot = entry.name.lastIndexOf(".");
      const named = entry.kind !== "dir" && dot > 0;
      const label = make("span", "kit-row-name", entry.kind === "kit" ? kitStem(entry.name) : named ? entry.name.slice(0, dot) : entry.name);
      if (named) label.append(make("span", "kit-ext", entry.kind === "kit" ? "kit" : entry.name.slice(dot + 1).toLowerCase()));
      row.append(label);
      if (kit.search && entry.where) row.append(make("span", "kit-where", entry.where));
      if (entry.kind === "file") {
        row.draggable = true;
        row.title = "Click to hear it. Double-click, or press Enter, to put it on the selected pad, or drag it onto any pad.";
      } else if (entry.kind === "kit") row.title = "A kit: a project or a drum program. Double-click, or press Enter, to load its samples onto the pads they're on in it.";
      else row.title = "Open this folder";
      rows.push(row);
    });
    if (!kit.entries.length) {
      rows.push(make("p", "kit-empty", kit.search ? "No samples or kits match." : "No folders, samples or kits here."));
    }
    list.replaceChildren(...rows);
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
    const file = kit.entries[kit.cursor]?.kind === "file";
    const isKitRow = kit.entries[kit.cursor]?.kind === "kit";
    el("kit-load").disabled = !file && !isKitRow;
    el("kit-load").textContent = isKitRow ? "Load kit" : "Load to pad";
    el("kit-load").title = isKitRow
      ? "Puts this project's samples on the pads they're on in it, and empties the others (Enter)"
      : "Puts this sample on the selected pad, then selects the next pad (Enter)";
    el("kit-hear").disabled = !file;
    el("kit-fill").disabled = !file;
  }

  function renderPads() {
    if (!el("kit-pads")) return;
    const banks = [];
    for (let bank = 0; bank < BANK_COUNT; bank += 1) {
      const button = make("button", "bank", "ABCDEFGH"[bank]);
      button.type = "button";
      let used = false;
      let changed = false;
      for (let pad = bank * BANK_SIZE; pad < (bank + 1) * BANK_SIZE; pad += 1) {
        if (padNow(pad).sample) used = true;
        if (kit.changes.has(pad)) changed = true;
      }
      button.classList.toggle("has-notes", used);
      button.classList.toggle("changed", changed);
      button.setAttribute("aria-current", String(bank === kit.bank));
      button.title = `Bank ${"ABCDEFGH"[bank]}${used ? ", with samples" : ""} (Shift+${bank + 1})`;
      button.onclick = () => setBank(bank);
      banks.push(button);
    }
    el("kit-banks").replaceChildren(...banks);

    const pads = [];
    // Pad 13 at the top left, pad 1 at the bottom left, as on the MPC.
    for (let row = 3; row >= 0; row -= 1) {
      for (let column = 0; column < 4; column += 1) {
        const number = row * 4 + column;
        const pad = kit.bank * BANK_SIZE + number;
        const now = padNow(pad);
        const node = make("button", "kit-pad");
        node.type = "button";
        node.dataset.pad = pad;
        node.classList.toggle("has-sample", Boolean(now.sample));
        node.classList.toggle("changed", now.changed);
        node.setAttribute("aria-pressed", String(pad === kit.selected));
        node.draggable = Boolean(now.sample);
        node.append(make("span", "kit-pad-number", `PAD ${number + 1}`), make("span", "kit-pad-key", PAD_KEYS[number].toUpperCase()));
        node.append(make("span", "kit-pad-name", now.sample || ""));
        const fx = Boolean(now.sample) && KnobFx.isOn(pad);
        node.classList.toggle("fx", fx);
        // Beside the number, where it can't cover the sample's name.
        if (fx) node.querySelector(".kit-pad-number").replaceChildren(`${number + 1} `, make("span", "kit-pad-fx", "FX"));
        node.title = `${padName(pad)}${now.sample ? `: ${now.sample}` : ", empty"}. Click to hear it and select it. Drag it onto another pad to swap them, or Alt-drag to copy.`;
        pads.push(node);
      }
    }
    el("kit-pads").replaceChildren(...pads);
    renderPadInfo();
    KnobFx.render();
  }

  function renderPadInfo() {
    const pad = kit.selected;
    const now = padNow(pad);
    const info = el("kit-pad-info");
    const title = make("strong", "", `${padName(pad)}  `);
    let detail;
    if (!now.sample) detail = now.changed ? "Empty (emptied here)" : "Empty";
    else if (now.source) {
      const key = now.change.key;
      const from = key.startsWith("made") ? "made in Sounds" : `new from ${key.startsWith("dropped") ? "a dropped file" : "your samples"}`;
      detail = `${now.sample}, ${from} (${now.source.name})`;
    }
    else if (now.changed) detail = `${now.sample}, copied from ${padName(now.from)}`;
    else detail = `${now.sample}, from the project`;
    info.replaceChildren(title, make("span", "", detail));
    const mode = el("kit-pad-mode");
    if (mode) {
      mode.value = playModeOf(pad);
      mode.disabled = !now.sample;
    }
    el("kit-pad-hear").disabled = !now.sample;
    el("kit-pad-clear").disabled = !now.sample;
    el("kit-pad-fx").disabled = !KnobFx.now();
    el("kit-pad-fx").setAttribute("aria-pressed", String(KnobFx.isOn(pad)));
    el("kit-pad-revert").disabled = !now.changed;
    el("kit-undo").disabled = !kit.history.length;
    const count = kit.changes.size;
    const pill = el("kit-changes");
    const unsaved = [count && `${count} pad(s)`, KnobFx.hasChanges() && "Knob FX"].filter(Boolean).join(" and ");
    pill.textContent = unsaved ? `${unsaved} changed, not saved` : "No changes";
    pill.className = unsaved ? "pill warn" : "pill";
    // The page's Save buttons know about the kit's changes too.
    if (typeof updateFileButtons === "function" && state.view) updateFileButtons();
    const save = el("kit-save");
    const nothing = !count && !KnobFx.hasChanges();
    save.disabled = isBlank() ? nothing : el("project-save").disabled;
    save.title = isBlank() ? "Saves a new project in your library with these pads, your patterns, and the new samples in its folder"
      : `Saves these pads and your patterns into ${state.projectName}, with the new samples in its folder. The previous version is kept as a backup. (Cmd+S)`;
    el("kit-save-as").disabled = isBlank() ? nothing : el("project-save-as").disabled;
  }

  /* ---------- Tabs ---------- */

  const TABS = ["seq", "kit", "sounds"];
  const tabFromHash = (hash) => (hash === "#kit" ? "kit" : hash === "#sounds" ? "sounds" : "seq");

  function setTab(tab) {
    kit.tab = TABS.includes(tab) ? tab : "seq";
    document.body.classList.toggle("kit-mode", kit.tab === "kit");
    document.body.classList.toggle("sounds-mode", kit.tab === "sounds");
    for (const name of TABS) el(`tab-${name}`).setAttribute("aria-selected", String(kit.tab === name));
    remember(TAB_KEY, kit.tab);
    const hash = kit.tab === "seq" ? "" : `#${kit.tab}`;
    if (location.hash !== hash) history.replaceState(null, "", hash || location.pathname + location.search);
    if (kit.tab !== "seq" && typeof closeNoteEditor === "function" && state.editor) closeNoteEditor({ restoreFocus: false });
    if (kit.tab === "kit") {
      renderPads();
      renderBrowser();
    } else {
      silence();
    }
    // The grid measures itself, so it's drawn again now it can be seen.
    if (kit.tab === "seq" && state.view) renderAll();
    Sounds.shown(kit.tab === "sounds");
  }

  /* ---------- Events ---------- */

  const typing = (target) => /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName);

  function onKey(event) {
    if (kit.tab !== "kit" || document.querySelector("dialog[open]")) return;
    const command = event.metaKey || event.ctrlKey;
    const inSearch = event.target.id === "kit-search";
    const handled = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (command && event.key.toLowerCase() === "z" && !typing(event.target)) {
      handled();
      undo(event.shiftKey);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (typing(event.target) && !inSearch) return;
      handled();
      moveCursor(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    const otherButton = event.target.tagName === "BUTTON" && !event.target.classList.contains("kit-pad");
    if (event.key === "Enter" && (inSearch || !typing(event.target)) && !otherButton) {
      const entry = kit.entries[kit.cursor];
      if (!entry) return;
      handled();
      activate(entry, { load: true });
      return;
    }
    if (typing(event.target) || command || event.altKey) return;
    if (event.key === "ArrowRight") {
      const entry = kit.entries[kit.cursor];
      if (entry?.kind === "dir") {
        handled();
        openFolder(entry);
      }
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "Backspace") && !kit.search) {
      handled();
      goUp();
      return;
    }
    if (event.shiftKey && /^Digit[1-8]$/.test(event.code)) {
      handled();
      setBank(Number(event.code.slice(5)) - 1);
      return;
    }
    if (event.key === "Escape") {
      silence();
      return;
    }
    const number = PAD_KEYS.indexOf(event.key.toLowerCase());
    if (number >= 0 && !event.shiftKey) {
      handled();
      if (event.repeat) return;
      const pad = kit.bank * BANK_SIZE + number;
      selectPad(pad, { keepBank: true });
      renderPads();
      hearPad(pad);
    }
  }

  function bindPads() {
    const grid = el("kit-pads");
    grid.addEventListener("pointerdown", (event) => {
      const node = event.target.closest(".kit-pad");
      if (!node || event.button !== 0) return;
      const pad = Number(node.dataset.pad);
      if (KnobFx.isChoosing()) {
        selectPad(pad, { keepBank: true });
        KnobFx.toggle(pad);
        hearPad(pad);
        return;
      }
      // Heard on press, as on the MPC, without waiting for the click.
      hearPad(pad);
      if (pad !== kit.selected) {
        selectPad(pad, { keepBank: true });
        for (const item of grid.querySelectorAll(".kit-pad")) item.setAttribute("aria-pressed", String(item === node));
        renderPadInfo();
      }
    });
    grid.addEventListener("dragstart", (event) => {
      const node = event.target.closest(".kit-pad");
      if (!node) return;
      kit.dragging = { kind: "pad", pad: Number(node.dataset.pad) };
      event.dataTransfer.effectAllowed = "copyMove";
      event.dataTransfer.setData("text/plain", padName(kit.dragging.pad));
    });
    grid.addEventListener("dragover", (event) => {
      const node = event.target.closest(".kit-pad");
      if (!node) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = kit.dragging?.kind === "pad" && !event.altKey ? "move" : "copy";
      for (const item of grid.querySelectorAll(".drop-target")) if (item !== node) item.classList.remove("drop-target");
      node.classList.add("drop-target");
    });
    grid.addEventListener("dragleave", (event) => {
      const node = event.target.closest(".kit-pad");
      if (node && !node.contains(event.relatedTarget)) node.classList.remove("drop-target");
    });
    grid.addEventListener("drop", (event) => {
      const node = event.target.closest(".kit-pad");
      if (!node) return;
      event.preventDefault();
      node.classList.remove("drop-target");
      const pad = Number(node.dataset.pad);
      const dragging = kit.dragging;
      kit.dragging = null;
      if (dragging?.kind === "pad") movePad(dragging.pad, pad, event.altKey);
      else if (dragging?.kind === "file") loadEntry(dragging.entry, pad, { advance: false }).then(() => {
        selectPad(pad, { keepBank: true });
        renderPads();
      });
      else if (event.dataTransfer.files?.length) loadDropped(event.dataTransfer.files, pad);
    });
    document.addEventListener("dragend", () => {
      kit.dragging = null;
      for (const item of grid.querySelectorAll(".drop-target")) item.classList.remove("drop-target");
    });
    // Holding a dragged bank button over the bank row switches banks, to drop on another bank's pads.
    el("kit-banks").addEventListener("dragover", (event) => {
      const button = event.target.closest(".bank");
      if (!button) return;
      const bank = "ABCDEFGH".indexOf(button.textContent);
      if (bank >= 0 && bank !== kit.bank) {
        kit.bank = bank;
        renderPads();
      }
    });
  }

  function bindBrowser() {
    const list = el("kit-files");
    list.addEventListener("click", (event) => {
      const row = event.target.closest(".kit-row[data-index]");
      if (!row) return;
      const index = Number(row.dataset.index);
      const entry = kit.entries[index];
      kit.cursor = index;
      if (entry.kind === "dir") {
        openFolder(entry);
        return;
      }
      renderBrowser();
      if (entry.kind === "file") hearEntry(entry);
    });
    list.addEventListener("dblclick", (event) => {
      const row = event.target.closest(".kit-row.file[data-index], .kit-row.kit[data-index]");
      if (row) activate(kit.entries[Number(row.dataset.index)], { load: true });
    });
    list.addEventListener("dragstart", (event) => {
      const row = event.target.closest(".kit-row.file[data-index]");
      if (!row) return;
      kit.dragging = { kind: "file", entry: kit.entries[Number(row.dataset.index)] };
      event.dataTransfer.effectAllowed = "copy";
      event.dataTransfer.setData("text/plain", kit.dragging.entry.name);
    });
    let searchTimer = null;
    el("kit-search").addEventListener("input", (event) => {
      kit.search = event.target.value.trim();
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => runSearch().catch((error) => say(error.message, true)), 150);
    });
    el("kit-search").addEventListener("keydown", (event) => {
      if (event.key === "Escape" && event.target.value) {
        event.stopPropagation();
        event.target.value = "";
        kit.search = "";
        showFolder();
      }
    });
    el("kit-folder").addEventListener("click", () => chooseFolder().catch((error) => say(error.message, true)));
    el("kit-autoplay").addEventListener("click", () => {
      kit.autoplay = !kit.autoplay;
      el("kit-autoplay").setAttribute("aria-pressed", String(kit.autoplay));
      remember(AUTOPLAY_KEY, kit.autoplay ? "on" : "off");
    });
    el("kit-hear").addEventListener("click", () => hearEntry(kit.entries[kit.cursor]));
    el("kit-load").addEventListener("click", () => {
      const entry = kit.entries[kit.cursor];
      if (entry?.kind === "file" || entry?.kind === "kit") activate(entry, { load: true });
    });
    el("kit-fill").addEventListener("click", fillFromHere);
  }

  function bindPadButtons() {
    el("kit-pad-hear").addEventListener("click", () => hearPad(kit.selected));
    el("kit-pad-mode").addEventListener("change", (event) => {
      setPadPlayMode(kit.selected, event.target.value);
      hearPad(kit.selected);
    });
    el("kit-pad-fx").addEventListener("click", () => {
      KnobFx.toggle(kit.selected);
      hearPad(kit.selected);
    });
    KnobFx.init();
    el("kit-pad-clear").addEventListener("click", () => clearPad());
    el("kit-pad-revert").addEventListener("click", () => revertPad());
    el("kit-undo").addEventListener("click", () => undo());
    el("kit-empty").addEventListener("click", emptyAll);
    el("kit-save").addEventListener("click", () => saveProject());
    el("kit-save-as").addEventListener("click", () => saveProjectAs());
  }

  async function init() {
    el("tab-seq").addEventListener("click", () => setTab("seq"));
    el("tab-kit").addEventListener("click", () => setTab("kit"));
    el("tab-sounds").addEventListener("click", () => setTab("sounds"));
    window.addEventListener("hashchange", () => setTab(tabFromHash(location.hash)));
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("beforeunload", (event) => {
      if ([...kit.changes.values()].some((change) => change.type === "new")) event.preventDefault();
    });
    bindPads();
    bindBrowser();
    bindPadButtons();
    kit.autoplay = recall(AUTOPLAY_KEY) !== "off";
    el("kit-autoplay").setAttribute("aria-pressed", String(kit.autoplay));
    renderFolderButton();
    Sounds.init();
    setTab(location.hash ? tabFromHash(location.hash) : recall(TAB_KEY));
    try {
      const handle = await store.get(FOLDER_KEY);
      if (handle) await useFolder(handle, { restore: true });
    } catch {
      // The folder is chosen again.
    }
  }

  /* When another project opens, copies of its pads no longer mean the same thing, so
     they're dropped. New samples and emptied pads stay, to save into whichever project. */
  function projectChanged() {
    if (kit.projectPath !== null && kit.projectPath !== state.path) {
      for (const [pad, change] of kit.changes) if (change.type === "from" || change.swapped) kit.changes.delete(pad);
      kit.history = [];
      kit.future = [];
      // That project's swapped notes are put back when it's next opened.
      kit.swaps = [];
    }
    kit.projectPath = state.path;
    // Pads swapped here and never saved: the swaps were lost (the page was closed, or
    // another project opened), so their notes go back to the pads they were on.
    const lost = kit.swaps.length ? null : state.lostSwaps;
    state.lostSwaps = [];
    if (Array.isArray(lost) && lost.length) {
      for (const [a, b] of [...lost].reverse()) swapPadNotes(a, b);
      say("Pad swaps from last time weren't saved, so their notes are back on the pads they were on.");
    }
    silence();
    for (const key of kit.buffers.keys()) if (key.startsWith("project:")) kit.buffers.delete(key);
    if (el("kit-pads")) renderPads();
    Sounds.padsChanged();
    if (state.output?.isKit) preload();
  }

  /* Puts a sound from elsewhere (the Sounds tab) on the selected pad, and selects the
     next one. Gives the pad's name. */
  // The first empty pad from this one on, going round to A01 after H16, or -1 if all are full.
  // What a pad plays, so pads playing the same sound can be found. null for an empty pad.
  function soundKey(pad) {
    const now = padNow(pad);
    if (!now.sample) return null;
    if (now.source) return `new:${now.key}`;
    return `project:${now.file || now.sample}:${now.start || 0}:${now.end || 0}`;
  }

  // Copies a pad onto the first empty pad after it. Gives that pad, or -1 if none is empty.
  function copyToSpare(pad) {
    const to = emptyFrom(pad);
    if (to < 0) return -1;
    snapshot();
    setChange(to, changeFor(pad));
    renderPads();
    return to;
  }

  function emptyFrom(start) {
    for (let i = 0; i < PAD_COUNT; i += 1) {
      const pad = (start + i) % PAD_COUNT;
      if (!padNow(pad).sample) return pad;
    }
    return -1;
  }

  /* Puts a sound from elsewhere (the Sounds tab) on the first empty pad from the
     selected one, so no sample is replaced, and selects the next empty pad. Gives the
     pad's name, or null if every pad has a sample. */
  function place(file) {
    const pad = emptyFrom(kit.selected);
    if (pad < 0) return null;
    snapshot();
    loadOnto(pad, file, "made");
    const next = emptyFrom(pad + 1);
    selectPad(next < 0 ? pad : next);
    renderPads();
    return padName(pad);
  }

  // The pad place() would use next, or null if every pad has a sample.
  function nextEmptyPad() {
    const pad = emptyFrom(kit.selected);
    return pad < 0 ? null : padName(pad);
  }

  return {
    discard, init, nextEmptyPad, output, pending, place, unsavedSwaps, preload, projectChanged, sampleLength, sampleOn, saved,
    // The pad whose project settings a pad's sound comes with: itself, or the pad it was copied from.
    soundFrom: (pad) => padNow(pad).from ?? pad,
    refresh: () => { if (el("kit-pads")) renderPads(); },
    refreshInfo: renderPadInfo,
    soundKey,
    copyToSpare,
    hasChanges: () => kit.changes.size > 0,
    isOpen: () => kit.tab === "kit",
  };
})();
