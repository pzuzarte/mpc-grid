"use strict";
/* The sound maker's engine: drum hits and ambient sounds made from scratch with the
   browser's audio engine, faster than real time, as 44.1 kHz stereo.

   Each sound is a type, its settings and a seed. The seed drives everything random in
   it (noise, small detunings, where voices sit in the stereo field), so the same three
   always make the same sound, and a kept sound needs only those to be made again.

   types, randomSettings() and vary() work anywhere; render() needs a browser. */
const Synth = (() => {
  const RATE = 44100;
  const PEAK = 0.89; // About -1 dB, so a sound is loud without clipping.

  // A small, fast random number source that always gives the same numbers for a seed.
  function random(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const newSeed = () => Math.floor(Math.random() * 1000000);

  /* A setting: from min to max, starting at value. log spreads it like the ear hears
     pitch and time; choices names the steps of a setting that picks one of several. */
  const setting = (key, label, min, max, value, more = {}) => ({
    key, label, min, max, value, unit: more.unit || "", log: Boolean(more.log), choices: more.choices || null,
    step: more.step ?? (more.choices ? 1 : null), hint: more.hint || "",
  });
  const space = (value = 0) => setting("space", "Space", 0, 1, value, { hint: "Reverb: from dry to a big room" });
  const drive = (value = 0.2) => setting("drive", "Drive", 0, 1, value, { hint: "Saturation, for weight and grit" });
  const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
  const noteName = (midi) => `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`;
  const CHORDS = {
    Single: [0], Fifth: [0, 7, 12], Minor: [0, 3, 7, 12], Major: [0, 4, 7, 12],
    "Min 7": [0, 3, 7, 10], "Maj 7": [0, 4, 7, 11], "Sus 2": [0, 2, 7, 14], Open: [0, 7, 14, 16],
    // Added later, at the end, so a kept sound's chord number still means the same chord.
    "Dom 7": [0, 4, 7, 10], "Min 9": [0, 3, 7, 10, 14], "Maj 9": [0, 4, 7, 11, 14], "Min 11": [0, 3, 7, 10, 14, 17],
    "Sus 4": [0, 5, 7, 12], Power: [0, 7, 12, 19],
  };
  const CHORD_NAMES = Object.keys(CHORDS);
  const chordIndex = (name) => CHORD_NAMES.indexOf(name);
  const root = (value, min = 36, max = 72) => setting("root", "Root", min, max, value, { step: 1, unit: "note" });
  const chord = (name) => setting("chord", "Chord", 0, CHORD_NAMES.length - 1, chordIndex(name), { choices: CHORD_NAMES });
  const wave = (value = 0) => setting("wave", "Wave", 0, 3, value, { choices: ["Saw", "Square", "Triangle", "Sine"] });
  const VOWELS = {
    Ah: [[800, 1], [1150, 0.6], [2900, 0.3]],
    Eh: [[400, 1], [1700, 0.55], [2600, 0.3]],
    Ee: [[300, 1], [2200, 0.45], [2950, 0.3]],
    Oh: [[450, 1], [800, 0.6], [2830, 0.2]],
    Oo: [[325, 1], [700, 0.5], [2530, 0.15]],
  };
  const WAVES = ["sawtooth", "square", "triangle", "sine"];

  const TYPES = {
    kick: {
      label: "Kick", group: "drums",
      settings: [
        setting("pitch", "Pitch", 30, 120, 50, { unit: "Hz", log: true }),
        setting("sweep", "Sweep", 0, 48, 30, { unit: "st", step: 1, hint: "How far the pitch falls at the start" }),
        setting("sweepTime", "Sweep time", 5, 250, 45, { unit: "ms", log: true }),
        setting("decay", "Decay", 80, 2500, 450, { unit: "ms", log: true }),
        setting("click", "Click", 0, 1, 0.3, { hint: "The attack's click" }),
        drive(0.25), space(0),
      ],
    },
    snare: {
      label: "Snare", group: "drums",
      settings: [
        setting("pitch", "Tone", 120, 420, 190, { unit: "Hz", log: true }),
        setting("toneDecay", "Tone decay", 30, 500, 120, { unit: "ms", log: true }),
        setting("noise", "Snares", 0, 1, 0.7, { hint: "How much rattle" }),
        setting("noiseDecay", "Snare decay", 40, 800, 180, { unit: "ms", log: true }),
        setting("snap", "Brightness", 800, 10000, 3500, { unit: "Hz", log: true }),
        drive(0.2), space(0.1),
      ],
    },
    clap: {
      label: "Clap", group: "drums",
      settings: [
        setting("bursts", "Hands", 1, 6, 3, { step: 1 }),
        setting("spread", "Spread", 4, 35, 11, { unit: "ms" }),
        setting("decay", "Decay", 50, 900, 220, { unit: "ms", log: true }),
        setting("tone", "Tone", 500, 4000, 1300, { unit: "Hz", log: true }),
        setting("width", "Focus", 0.4, 6, 1.4, { log: true, hint: "Low is airy, high is nasal" }),
        space(0.2),
      ],
    },
    hat: {
      label: "Hat", group: "drums",
      settings: [
        setting("pitch", "Metal", 150, 900, 400, { unit: "Hz", log: true }),
        setting("decay", "Decay", 15, 2000, 70, { unit: "ms", log: true, hint: "Short for closed, long for open or cymbal" }),
        setting("tone", "Tone", 2500, 13000, 7000, { unit: "Hz", log: true }),
        setting("ring", "Ring", 0.5, 12, 1.5, { log: true }),
        setting("noise", "Noise", 0, 1, 0.3),
        space(0),
      ],
    },
    tom: {
      label: "Tom", group: "drums",
      settings: [
        setting("pitch", "Pitch", 50, 600, 140, { unit: "Hz", log: true }),
        setting("bend", "Bend", 0, 24, 7, { unit: "st", step: 1 }),
        setting("decay", "Decay", 60, 2000, 350, { unit: "ms", log: true }),
        setting("noise", "Stick", 0, 1, 0.25, { hint: "The stick's attack" }),
        setting("body", "Body", 0, 1, 0.35, { hint: "A second, higher mode" }),
        drive(0.1), space(0.15),
      ],
    },
    block: {
      label: "Block", group: "drums",
      settings: [
        setting("pitch", "Pitch", 300, 4000, 1100, { unit: "Hz", log: true }),
        setting("ratio", "Second mode", 1.2, 4, 2.7, { hint: "Where the second ring sits" }),
        setting("q", "Hardness", 4, 80, 25, { log: true, hint: "Wood, then glass, then bell" }),
        setting("decay", "Decay", 20, 800, 90, { unit: "ms", log: true }),
        space(0.1),
      ],
    },
    metal: {
      label: "Metal", group: "drums",
      settings: [
        setting("pitch", "Pitch", 60, 2000, 330, { unit: "Hz", log: true }),
        setting("ratio", "Ratio", 0.5, 8, 1.41, { log: true, hint: "Simple ratios ring, odd ones clang" }),
        setting("index", "Brightness", 0, 20, 6),
        setting("indexDecay", "Bright decay", 10, 2000, 180, { unit: "ms", log: true }),
        setting("decay", "Decay", 50, 5000, 900, { unit: "ms", log: true }),
        drive(0), space(0.2),
      ],
    },
    pad: {
      label: "Pad", group: "ambient",
      settings: [
        setting("root", "Root", 33, 72, 48, { step: 1, unit: "note" }),
        setting("chord", "Chord", 0, Object.keys(CHORDS).length - 1, 2, { choices: Object.keys(CHORDS) }),
        setting("wave", "Wave", 0, 3, 0, { choices: ["Saw", "Square", "Triangle", "Sine"] }),
        setting("detune", "Detune", 0, 40, 12, { unit: "cents" }),
        setting("bright", "Brightness", 200, 8000, 1400, { unit: "Hz", log: true }),
        setting("move", "Movement", 0, 1, 0.45, { hint: "How far the filter sweeps" }),
        setting("rate", "Speed", 0.02, 1.5, 0.12, { unit: "Hz", log: true }),
        setting("attack", "Fade in", 0.01, 4, 1.2, { unit: "s", log: true }),
        setting("length", "Length", 1, 14, 6, { unit: "s" }),
        setting("release", "Fade out", 0.1, 6, 2, { unit: "s", log: true }),
        space(0.5),
      ],
    },
    drone: {
      label: "Drone", group: "ambient",
      settings: [
        setting("root", "Root", 24, 60, 36, { step: 1, unit: "note" }),
        setting("layers", "Layers", 2, 7, 4, { step: 1 }),
        setting("drift", "Drift", 0, 40, 10, { unit: "cents", hint: "How far the layers wander in pitch" }),
        setting("pulse", "Pulse", 0, 1, 0.4, { hint: "How much the layers swell and fade" }),
        setting("bright", "Brightness", 150, 6000, 1100, { unit: "Hz", log: true }),
        setting("length", "Length", 3, 20, 10, { unit: "s" }),
        space(0.6),
      ],
    },
    texture: {
      label: "Texture", group: "ambient",
      settings: [
        setting("colour", "Colour", 100, 8000, 700, { unit: "Hz", log: true }),
        setting("res", "Resonance", 0.5, 25, 3, { log: true, hint: "Low is wind, high is whistling" }),
        setting("sweep", "Sweep", 0, 1, 0.6),
        setting("rate", "Speed", 0.02, 2, 0.15, { unit: "Hz", log: true }),
        setting("gusts", "Gusts", 0, 1, 0.5, { hint: "Swells in loudness, like waves or wind" }),
        setting("length", "Length", 2, 16, 8, { unit: "s" }),
        space(0.4),
      ],
    },
    shimmer: {
      label: "Shimmer", group: "ambient",
      settings: [
        root(60, 36, 84), chord("Maj 9"),
        setting("sparkle", "Sparkle", 0.3, 6, 1.5, { unit: "/s", log: true, hint: "How many bell notes ring out each second" }),
        setting("bright", "Brightness", 0, 8, 2.5, { hint: "Soft glass to bright bells" }),
        setting("ring", "Ring", 0.5, 6, 2.5, { unit: "s", log: true, hint: "How long each bell rings" }),
        setting("high", "Octaves up", 0, 1, 0.35, { hint: "How often a note rings an octave or two higher" }),
        setting("length", "Length", 2, 16, 7, { unit: "s" }),
        space(0.75),
      ],
    },
    choir: {
      label: "Choir", group: "ambient",
      settings: [
        root(52, 36, 72), chord("Min 7"),
        setting("vowel", "Vowel", 0, 4, 0, { choices: Object.keys(VOWELS) }),
        setting("detune", "Voices", 0, 40, 14, { unit: "cents", hint: "How far apart the singers are" }),
        setting("breath", "Breath", 0, 1, 0.25),
        setting("move", "Movement", 0, 1, 0.3, { hint: "How much the vowel drifts" }),
        setting("attack", "Fade in", 0.05, 4, 1, { unit: "s", log: true }),
        setting("length", "Length", 1, 14, 6, { unit: "s" }),
        setting("release", "Fade out", 0.1, 6, 2, { unit: "s", log: true }),
        space(0.6),
      ],
    },
    swell: {
      label: "Swell", group: "ambient",
      settings: [
        root(48, 33, 72), chord("Sus 2"),
        setting("tone", "Tone", 0, 1, 0.6, { hint: "From all noise to all notes" }),
        setting("rise", "Rise", 0.5, 10, 3, { unit: "s", log: true }),
        setting("bright", "Brightness", 400, 14000, 5000, { unit: "Hz", log: true, hint: "How bright it gets by the end" }),
        setting("curve", "Curve", 0, 1, 0.6, { hint: "Low rises steadily, high saves it for the end" }),
        space(0.4),
      ],
    },
    tape: {
      label: "Tape", group: "ambient",
      settings: [
        root(48, 33, 72), chord("Maj 7"), wave(2),
        setting("wow", "Wow", 0, 60, 18, { unit: "cents", hint: "Slow wobble in pitch, like a worn tape" }),
        setting("flutter", "Flutter", 0, 1, 0.3, { hint: "Fast wobble in pitch" }),
        setting("hiss", "Hiss", 0, 1, 0.35),
        setting("tone", "Tone", 400, 9000, 2200, { unit: "Hz", log: true }),
        drive(0.35),
        setting("length", "Length", 1, 14, 6, { unit: "s" }),
        space(0.35),
      ],
    },
    house: {
      label: "House", group: "stabs",
      settings: [
        root(57), chord("Min 7"), wave(0),
        setting("detune", "Detune", 0, 30, 8, { unit: "cents" }),
        setting("cutoff", "Cutoff", 200, 8000, 900, { unit: "Hz", log: true }),
        setting("env", "Filter env", 0, 1, 0.6, { hint: "How far the filter opens at the start" }),
        setting("res", "Resonance", 0.5, 20, 4, { log: true }),
        setting("decay", "Decay", 60, 1500, 260, { unit: "ms", log: true }),
        space(0.2),
      ],
    },
    organ: {
      label: "Organ", group: "stabs",
      settings: [
        root(60), chord("Min 7"),
        setting("bright", "Drawbars", 0, 1, 0.6, { hint: "Few harmonics to all of them" }),
        setting("perc", "Percussion", 0, 1, 0.5, { hint: "The quick ping at the start" }),
        setting("click", "Key click", 0, 1, 0.3),
        setting("decay", "Decay", 80, 2500, 400, { unit: "ms", log: true }),
        drive(0.3), space(0.2),
      ],
    },
    brass: {
      label: "Brass", group: "stabs",
      settings: [
        root(55), chord("Major"),
        setting("bloom", "Bloom", 10, 300, 60, { unit: "ms", log: true, hint: "How quickly it opens up" }),
        setting("bright", "Brightness", 600, 9000, 2600, { unit: "Hz", log: true }),
        setting("scoop", "Scoop", 0, 200, 40, { unit: "cents", hint: "How far it slides up into the note" }),
        setting("detune", "Detune", 0, 30, 10, { unit: "cents" }),
        setting("decay", "Decay", 100, 2500, 450, { unit: "ms", log: true }),
        space(0.3),
      ],
    },
    dub: {
      label: "Dub", group: "stabs",
      settings: [
        root(50), chord("Min 7"), wave(0),
        setting("cutoff", "Cutoff", 150, 5000, 800, { unit: "Hz", log: true }),
        setting("res", "Resonance", 0.5, 20, 6, { log: true }),
        setting("decay", "Decay", 50, 1000, 170, { unit: "ms", log: true }),
        setting("echo", "Echo time", 60, 900, 375, { unit: "ms", log: true }),
        setting("feedback", "Echoes", 0, 0.85, 0.55, { hint: "How long the echoes go on" }),
        space(0.3),
      ],
    },
    orch: {
      label: "Orch hit", group: "stabs",
      settings: [
        root(55), chord("Major"),
        setting("bright", "Brightness", 800, 12000, 4500, { unit: "Hz", log: true }),
        setting("body", "Timpani", 0, 1, 0.6, { hint: "The low drum underneath" }),
        setting("noise", "Attack", 0, 1, 0.4, { hint: "The burst of noise at the start" }),
        setting("decay", "Decay", 100, 2500, 500, { unit: "ms", log: true }),
        space(0.5),
      ],
    },
    sub: {
      label: "Sub", group: "bass",
      settings: [
        root(31, 21, 48),
        setting("harmonics", "Harmonics", 0, 1, 0.3, { hint: "Overtones, so it's heard on small speakers too" }),
        setting("click", "Click", 0, 1, 0.2),
        setting("attack", "Attack", 1, 200, 5, { unit: "ms", log: true }),
        setting("decay", "Length", 200, 6000, 1500, { unit: "ms", log: true }),
        drive(0.15),
      ],
    },
    eight: {
      label: "808", group: "bass",
      settings: [
        root(33, 21, 48),
        setting("glide", "Glide", 0, 24, 7, { unit: "st", step: 1, hint: "How far the pitch drops at the start" }),
        setting("glideTime", "Glide time", 5, 400, 60, { unit: "ms", log: true }),
        setting("punch", "Punch", 0, 1, 0.4, { hint: "The attack's click" }),
        setting("decay", "Decay", 200, 6000, 1800, { unit: "ms", log: true }),
        drive(0.35),
        setting("tone", "Tone", 200, 12000, 4000, { unit: "Hz", log: true, hint: "Takes the edge off the distortion" }),
      ],
    },
    reese: {
      label: "Reese", group: "bass",
      settings: [
        root(36, 21, 52),
        setting("detune", "Detune", 2, 60, 18, { unit: "cents", log: true, hint: "How fast the saws phase against each other" }),
        setting("sub", "Sub", 0, 1, 0.5),
        setting("cutoff", "Cutoff", 120, 5000, 700, { unit: "Hz", log: true }),
        setting("move", "Movement", 0, 1, 0.4, { hint: "How far the filter sweeps" }),
        setting("rate", "Speed", 0.05, 4, 0.3, { unit: "Hz", log: true }),
        setting("length", "Length", 0.3, 8, 2, { unit: "s", log: true }),
        setting("width", "Width", 0, 1, 0.3),
        drive(0.3),
      ],
    },
    acid: {
      label: "Acid", group: "bass",
      settings: [
        root(36, 24, 60),
        setting("wave", "Wave", 0, 1, 0, { choices: ["Saw", "Square"] }),
        setting("cutoff", "Cutoff", 80, 3000, 350, { unit: "Hz", log: true }),
        setting("res", "Resonance", 1, 25, 12, { log: true, hint: "The squelch" }),
        setting("env", "Env mod", 0, 1, 0.6),
        setting("fdecay", "Env decay", 40, 1500, 220, { unit: "ms", log: true }),
        setting("accent", "Accent", 0, 1, 0.3, { hint: "Louder and brighter, as an accented step" }),
        setting("length", "Note length", 80, 2000, 300, { unit: "ms", log: true }),
        drive(0.4),
      ],
    },
    wobble: {
      label: "Wobble", group: "bass",
      settings: [
        root(36, 21, 52),
        setting("rate", "Wobble", 0.5, 12, 3, { unit: "Hz", log: true, hint: "How fast the filter opens and closes" }),
        setting("depth", "Depth", 0, 1, 0.8),
        setting("cutoff", "Cutoff", 150, 4000, 900, { unit: "Hz", log: true }),
        setting("res", "Resonance", 0.5, 15, 5, { log: true }),
        setting("detune", "Detune", 0, 30, 10, { unit: "cents" }),
        setting("length", "Length", 0.5, 8, 2, { unit: "s", log: true }),
        drive(0.45),
      ],
    },
    growl: {
      label: "Growl", group: "bass",
      settings: [
        root(36, 21, 52),
        setting("ratio", "Ratio", 0.5, 4, 1, { log: true, hint: "Whole numbers sound tuned, others gnarly" }),
        setting("index", "Growl", 0, 12, 4, { hint: "How much the tone is bent" }),
        setting("move", "Movement", 0, 1, 0.5),
        setting("rate", "Speed", 0.2, 10, 2, { unit: "Hz", log: true }),
        setting("tone", "Tone", 300, 10000, 3000, { unit: "Hz", log: true }),
        setting("length", "Length", 0.3, 8, 1.5, { unit: "s", log: true }),
        drive(0.5),
      ],
    },
  };

  const defaults = (type) => Object.fromEntries(TYPES[type].settings.map((item) => [item.key, item.value]));

  // A setting's value as 0-1 along its slider, and back.
  function toUnit(item, value) {
    if (item.log) return Math.log(value / item.min) / Math.log(item.max / item.min);
    return (value - item.min) / (item.max - item.min);
  }
  function fromUnit(item, unit) {
    const clamped = Math.max(0, Math.min(1, unit));
    let value = item.log ? item.min * (item.max / item.min) ** clamped : item.min + clamped * (item.max - item.min);
    if (item.step) value = Math.round(value / item.step) * item.step;
    return Math.max(item.min, Math.min(item.max, Number(value.toPrecision(4))));
  }

  function format(item, value) {
    if (item.choices) return item.choices[Math.round(value)] ?? "";
    if (item.unit === "note") return noteName(Math.round(value));
    if (item.unit === "ms" && value >= 1000) return `${(value / 1000).toFixed(2)} s`;
    if (!item.unit) {
      if (item.step) return String(Math.round(value));
      if (item.max <= 1) return `${Math.round(value * 100)}%`;
      return value >= 10 ? String(Math.round(value)) : value.toFixed(2);
    }
    const shown = value >= 100 ? Math.round(value) : value >= 10 ? Math.round(value * 10) / 10 : Math.round(value * 100) / 100;
    return `${shown} ${item.unit}`;
  }

  // Settings found anywhere along their range, leaning towards the usual ones.
  function randomSettings(type, rand) {
    const values = {};
    for (const item of TYPES[type].settings) {
      if (item.choices) values[item.key] = Math.floor(rand() * item.choices.length);
      else values[item.key] = fromUnit(item, toUnit(item, item.value) * 0.35 + rand() * 0.65);
    }
    return values;
  }

  // Settings near these: amount is how far each may move, as part of its range.
  function vary(type, values, amount, rand) {
    const next = {};
    for (const item of TYPES[type].settings) {
      const value = values[item.key] ?? item.value;
      if (item.choices) {
        next[item.key] = rand() < amount * 0.5 ? Math.floor(rand() * item.choices.length) : value;
      } else {
        next[item.key] = fromUnit(item, toUnit(item, value) + (rand() * 2 - 1) * amount);
      }
    }
    return next;
  }

  /* ---------- Making the sound ---------- */

  function noise(ctx, rand, seconds, channels = 1) {
    const length = Math.max(1, Math.ceil(seconds * RATE));
    const buffer = ctx.createBuffer(channels, length, RATE);
    for (let channel = 0; channel < channels; channel += 1) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < length; i += 1) data[i] = rand() * 2 - 1;
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    return source;
  }

  // A gain that jumps up and dies away, as a hit does.
  function hit(ctx, at, decay, peak = 1, attack = 0.001) {
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + attack);
    gain.gain.exponentialRampToValueAtTime(Math.max(peak, 1e-4) * 1e-4, at + attack + decay);
    return gain;
  }

  function saturate(ctx, amount) {
    const shaper = ctx.createWaveShaper();
    const k = 1 + amount * 12;
    const curve = new Float32Array(1024);
    for (let i = 0; i < curve.length; i += 1) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(k * x) / Math.tanh(k);
    }
    shaper.curve = curve;
    return shaper;
  }

  function filter(ctx, type, frequency, q = 0.7) {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = Math.min(frequency, RATE / 2 - 100);
    node.Q.value = q;
    return node;
  }

  function lfo(ctx, rate, depth, target, start, end) {
    const osc = ctx.createOscillator();
    osc.frequency.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = depth;
    osc.connect(gain).connect(target);
    osc.start(start);
    osc.stop(end);
    return osc;
  }

  // A room made from the seed: a burst of stereo noise dying away.
  function reverb(ctx, rand, seconds) {
    const length = Math.ceil(seconds * RATE);
    const impulse = ctx.createBuffer(2, length, RATE);
    for (let channel = 0; channel < 2; channel += 1) {
      const data = impulse.getChannelData(channel);
      for (let i = 0; i < length; i += 1) {
        const t = i / length;
        data[i] = (rand() * 2 - 1) * Math.exp(-6 * t) * (1 - t);
      }
    }
    const node = ctx.createConvolver();
    node.buffer = impulse;
    return node;
  }

  const tailFor = (amount) => (amount > 0 ? 0.4 + amount * 3 : 0);

  // The last stage: the sound, and some of it through the room.
  function output(ctx, node, amount, rand) {
    const dry = ctx.createGain();
    dry.gain.value = 1 - amount * 0.45;
    node.connect(dry).connect(ctx.destination);
    if (amount > 0) {
      const room = reverb(ctx, rand, tailFor(amount));
      const wet = ctx.createGain();
      wet.gain.value = amount * 0.9;
      node.connect(room).connect(wet).connect(ctx.destination);
    }
  }

  const ms = (value) => value / 1000;
  const T0 = 0.002;

  // Each type: how long it lasts, and how to build it.
  const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);
  const chordNotes = (v) => Object.values(CHORDS)[Math.round(v.chord)] || [0];
  // How long a dub stab's echoes take to die away.
  const echoTail = (v) => (v.feedback > 0 ? Math.min(12, ms(v.echo) * 1.5 * (Math.log(0.005) / Math.log(v.feedback) + 1)) : 0);

  /* The chord's notes, each played by spread oscillators detuned apart and spread
     across the stereo field, in each octave given. Gives a gain with them all, and
     the oscillators as .oscillators, to wobble or bend. */
  function voices(ctx, v, rand, { wave = "sawtooth", spread = 2, start = 0, end, octaves = [0], each } = {}) {
    const notes = chordNotes(v);
    const mix = ctx.createGain();
    mix.gain.value = 0.6 / Math.sqrt(notes.length * spread * octaves.length);
    mix.oscillators = [];
    const detune = v.detune || 0;
    for (const octave of octaves) {
      for (const step of notes) {
        for (let i = 0; i < spread; i += 1) {
          const osc = ctx.createOscillator();
          osc.type = wave;
          osc.frequency.value = hz(v.root + step + octave);
          const offset = spread === 1 ? 0 : (i / (spread - 1)) * 2 - 1;
          osc.detune.value = offset * detune + (rand() - 0.5) * detune * 0.3;
          const pan = ctx.createStereoPanner();
          pan.pan.value = offset * 0.45 + (rand() - 0.5) * 0.2;
          if (each) each(osc);
          osc.connect(pan).connect(mix);
          osc.start(start);
          if (end !== undefined) osc.stop(end);
          mix.oscillators.push(osc);
        }
      }
    }
    return mix;
  }

  const BUILD = {
    kick: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const osc = ctx.createOscillator();
        osc.frequency.setValueAtTime(v.pitch * 2 ** (v.sweep / 12), T0);
        osc.frequency.exponentialRampToValueAtTime(v.pitch, T0 + ms(v.sweepTime));
        const body = hit(ctx, T0, ms(v.decay));
        const mix = ctx.createGain();
        osc.connect(body).connect(mix);
        osc.start(T0);
        if (v.click > 0) {
          const click = noise(ctx, rand, 0.02);
          click.connect(filter(ctx, "highpass", 1800)).connect(hit(ctx, T0, 0.008, v.click)).connect(mix);
          click.start(T0);
        }
        const shaped = saturate(ctx, v.drive);
        mix.connect(shaped);
        return shaped;
      },
    },
    snare: {
      seconds: (v) => Math.max(ms(v.toneDecay), ms(v.noiseDecay)) + 0.05,
      build(ctx, v, rand) {
        const mix = ctx.createGain();
        for (const [ratio, level] of [[1, 1], [1.62, 0.5]]) {
          const osc = ctx.createOscillator();
          osc.frequency.setValueAtTime(v.pitch * ratio * 1.4, T0);
          osc.frequency.exponentialRampToValueAtTime(v.pitch * ratio, T0 + 0.02);
          osc.connect(hit(ctx, T0, ms(v.toneDecay), level * (1 - v.noise * 0.4))).connect(mix);
          osc.start(T0);
        }
        const rattle = noise(ctx, rand, ms(v.noiseDecay) + 0.05);
        rattle.connect(filter(ctx, "highpass", v.snap * 0.35)).connect(filter(ctx, "lowpass", Math.min(16000, v.snap * 3)))
          .connect(hit(ctx, T0, ms(v.noiseDecay), v.noise * 1.2)).connect(mix);
        rattle.start(T0);
        const shaped = saturate(ctx, v.drive);
        mix.connect(shaped);
        return shaped;
      },
    },
    clap: {
      seconds: (v) => ms(v.spread * v.bursts + v.decay) + 0.05,
      build(ctx, v, rand) {
        const source = noise(ctx, rand, ms(v.spread * v.bursts + v.decay) + 0.1);
        const band = filter(ctx, "bandpass", v.tone, v.width);
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, 0);
        let at = T0;
        const hands = Math.round(v.bursts);
        for (let i = 0; i < hands; i += 1) {
          const gap = ms(v.spread) * (0.7 + rand() * 0.6);
          gain.gain.setValueAtTime(1, at);
          if (i < hands - 1) gain.gain.exponentialRampToValueAtTime(0.08, at + gap * 0.95);
          else gain.gain.exponentialRampToValueAtTime(1e-4, at + ms(v.decay));
          at += gap;
        }
        source.connect(band).connect(gain);
        source.start(0);
        const lift = filter(ctx, "highshelf", 3000, 0.7);
        lift.gain.value = 4;
        gain.connect(lift);
        return lift;
      },
    },
    hat: {
      seconds: (v) => ms(v.decay) + 0.03,
      build(ctx, v, rand) {
        // Six square waves at a classic drum machine's odd ratios.
        const ratios = [1, 1.4826, 1.8003, 2.5461, 2.6303, 3.8968];
        const metal = ctx.createGain();
        metal.gain.value = 1 / 6;
        for (const ratio of ratios) {
          const osc = ctx.createOscillator();
          osc.type = "square";
          osc.frequency.value = v.pitch * ratio * (1 + (rand() - 0.5) * 0.02);
          osc.connect(metal);
          osc.start(T0);
        }
        const band = filter(ctx, "bandpass", 10000, v.ring);
        const mix = ctx.createGain();
        metal.connect(band).connect(mix);
        if (v.noise > 0) {
          const hiss = noise(ctx, rand, ms(v.decay) + 0.05);
          const level = ctx.createGain();
          level.gain.value = v.noise;
          hiss.connect(level).connect(mix);
          hiss.start(T0);
        }
        const top = filter(ctx, "highpass", v.tone, 0.8);
        const env = hit(ctx, T0, ms(v.decay));
        mix.connect(top).connect(env);
        return env;
      },
    },
    tom: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const mix = ctx.createGain();
        const modes = [[1, 1, ms(v.decay)], [1.5 + rand() * 0.1, v.body * 0.6, ms(v.decay) * 0.5]];
        for (const [ratio, level, decay] of modes) {
          if (level <= 0) continue;
          const osc = ctx.createOscillator();
          osc.type = ratio === 1 ? "sine" : "triangle";
          osc.frequency.setValueAtTime(v.pitch * ratio * 2 ** (v.bend / 12), T0);
          osc.frequency.exponentialRampToValueAtTime(v.pitch * ratio, T0 + ms(v.decay) * 0.4);
          osc.connect(hit(ctx, T0, decay, level)).connect(mix);
          osc.start(T0);
        }
        if (v.noise > 0) {
          const stick = noise(ctx, rand, 0.05);
          stick.connect(filter(ctx, "bandpass", Math.min(12000, v.pitch * 6), 1)).connect(hit(ctx, T0, 0.03, v.noise)).connect(mix);
          stick.start(T0);
        }
        const shaped = saturate(ctx, v.drive);
        mix.connect(shaped);
        return shaped;
      },
    },
    block: {
      seconds: (v) => ms(v.decay) * 1.5 + 0.05,
      build(ctx, v, rand) {
        const strike = noise(ctx, rand, 0.004);
        const mix = ctx.createGain();
        for (const [ratio, level] of [[1, 1], [v.ratio, 0.5]]) {
          const ring = filter(ctx, "bandpass", v.pitch * ratio, v.q);
          const gain = ctx.createGain();
          gain.gain.value = level * Math.sqrt(v.q) * 2;
          strike.connect(ring).connect(gain).connect(mix);
        }
        strike.start(T0);
        const env = hit(ctx, T0, ms(v.decay) * 1.5);
        mix.connect(env);
        return env;
      },
    },
    metal: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const mix = ctx.createGain();
        for (const detune of [0, 0.004 + rand() * 0.006]) {
          const carrier = ctx.createOscillator();
          carrier.frequency.value = v.pitch * (1 + detune);
          const mod = ctx.createOscillator();
          mod.frequency.value = v.pitch * v.ratio * (1 + detune);
          const depth = ctx.createGain();
          const peak = v.index * v.pitch * v.ratio;
          depth.gain.setValueAtTime(Math.max(peak, 0.001), T0);
          depth.gain.exponentialRampToValueAtTime(Math.max(peak, 0.001) * 0.02, T0 + ms(v.indexDecay));
          mod.connect(depth).connect(carrier.frequency);
          carrier.connect(hit(ctx, T0, ms(v.decay), detune ? 0.5 : 1)).connect(mix);
          carrier.start(T0);
          mod.start(T0);
        }
        const shaped = saturate(ctx, v.drive);
        mix.connect(shaped);
        return shaped;
      },
    },
    pad: {
      seconds: (v) => v.length + v.release,
      build(ctx, v, rand) {
        const end = v.length + v.release;
        const notes = Object.values(CHORDS)[Math.round(v.chord)] || [0];
        const mix = ctx.createGain();
        mix.gain.value = 0.5 / Math.sqrt(notes.length * 3);
        for (const step of notes) {
          const frequency = 440 * 2 ** ((v.root + step - 69) / 12);
          for (const spread of [-1, 0, 1]) {
            const osc = ctx.createOscillator();
            osc.type = WAVES[Math.round(v.wave)] || "sawtooth";
            osc.frequency.value = frequency;
            osc.detune.value = spread * v.detune + (rand() - 0.5) * v.detune * 0.5;
            const pan = ctx.createStereoPanner();
            pan.pan.value = spread * 0.5 + (rand() - 0.5) * 0.4;
            osc.connect(pan).connect(mix);
            osc.start(0);
            osc.stop(end);
          }
        }
        const low = filter(ctx, "lowpass", v.bright, 0.9);
        lfo(ctx, v.rate * (0.9 + rand() * 0.2), v.bright * v.move * 0.85, low.frequency, 0, end);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, v.attack);
        env.gain.setValueAtTime(1, Math.max(v.attack, v.length));
        env.gain.exponentialRampToValueAtTime(1e-4, Math.max(v.attack, v.length) + v.release);
        mix.connect(low).connect(env);
        return env;
      },
    },
    drone: {
      seconds: (v) => v.length,
      build(ctx, v, rand) {
        const end = v.length;
        const intervals = [0, 12, 7, 19, 24, -12, 5, 14, 16];
        const mix = ctx.createGain();
        const layers = Math.round(v.layers);
        mix.gain.value = 0.6 / Math.sqrt(layers);
        for (let i = 0; i < layers; i += 1) {
          const step = i === 0 ? 0 : intervals[1 + Math.floor(rand() * (intervals.length - 1))];
          const osc = ctx.createOscillator();
          osc.type = i % 2 ? "triangle" : "sine";
          osc.frequency.value = 440 * 2 ** ((v.root + step - 69) / 12);
          lfo(ctx, 0.03 + rand() * 0.12, v.drift, osc.detune, 0, end);
          const swell = ctx.createGain();
          swell.gain.value = 1 - v.pulse * 0.5;
          lfo(ctx, 0.05 + rand() * 0.25, v.pulse * 0.5, swell.gain, 0, end);
          const pan = ctx.createStereoPanner();
          pan.pan.value = (rand() - 0.5) * 1.2;
          osc.connect(swell).connect(pan).connect(mix);
          osc.start(0);
          osc.stop(end);
        }
        const low = filter(ctx, "lowpass", v.bright, 0.7);
        const env = ctx.createGain();
        const fade = Math.min(2, end / 3);
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, fade);
        env.gain.setValueAtTime(1, end - fade);
        env.gain.linearRampToValueAtTime(0, end);
        mix.connect(low).connect(env);
        return env;
      },
    },
    texture: {
      seconds: (v) => v.length,
      build(ctx, v, rand) {
        const end = v.length;
        const source = noise(ctx, rand, end, 2);
        const band = filter(ctx, "bandpass", v.colour, v.res);
        lfo(ctx, v.rate * (0.85 + rand() * 0.3), v.colour * v.sweep * 0.85, band.frequency, 0, end);
        const gusts = ctx.createGain();
        gusts.gain.value = 1 - v.gusts * 0.5;
        lfo(ctx, v.rate * (0.5 + rand() * 0.5), v.gusts * 0.5, gusts.gain, 0, end);
        const env = ctx.createGain();
        const fade = Math.min(1.5, end / 3);
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, fade);
        env.gain.setValueAtTime(1, end - fade);
        env.gain.linearRampToValueAtTime(0, end);
        source.connect(band).connect(gusts).connect(env);
        source.start(0);
        return env;
      },
    },
    shimmer: {
      seconds: (v) => v.length + v.ring,
      build(ctx, v, rand) {
        const notes = chordNotes(v);
        const mix = ctx.createGain();
        mix.gain.value = 0.4;
        const strikes = Math.max(1, Math.round(v.length * v.sparkle));
        for (let i = 0; i < strikes; i += 1) {
          const at = i === 0 ? 0.01 : rand() * v.length;
          const up = rand() < v.high ? (rand() < 0.5 ? 12 : 24) : 0;
          const frequency = hz(v.root + notes[Math.floor(rand() * notes.length)] + up);
          const carrier = ctx.createOscillator();
          carrier.frequency.value = frequency;
          const mod = ctx.createOscillator();
          mod.frequency.value = frequency * 3.5;
          const depth = ctx.createGain();
          const peak = Math.max(0.001, v.bright * frequency);
          depth.gain.setValueAtTime(peak, at);
          depth.gain.exponentialRampToValueAtTime(peak * 0.01, at + v.ring * 0.7);
          mod.connect(depth).connect(carrier.frequency);
          const pan = ctx.createStereoPanner();
          pan.pan.value = (rand() - 0.5) * 1.4;
          carrier.connect(hit(ctx, at, v.ring, 0.4 + rand() * 0.6, 0.004)).connect(pan).connect(mix);
          carrier.start(at);
          mod.start(at);
          carrier.stop(at + v.ring + 0.1);
          mod.stop(at + v.ring + 0.1);
        }
        return mix;
      },
    },
    choir: {
      seconds: (v) => v.length + v.release,
      build(ctx, v, rand) {
        const end = v.length + v.release;
        const singers = voices(ctx, v, rand, { wave: "sawtooth", spread: 3, end });
        // A gentle vibrato, shared by every singer.
        const vibrato = ctx.createOscillator();
        vibrato.frequency.value = 4.5 + rand();
        const vibratoDepth = ctx.createGain();
        vibratoDepth.gain.value = 6;
        vibrato.connect(vibratoDepth);
        vibrato.start(0);
        vibrato.stop(end);
        for (const osc of singers.oscillators) vibratoDepth.connect(osc.detune);
        const source = ctx.createGain();
        singers.connect(source);
        if (v.breath > 0) {
          const air = noise(ctx, rand, end, 2);
          const level = ctx.createGain();
          level.gain.value = v.breath * 0.5;
          air.connect(level).connect(source);
          air.start(0);
        }
        const formants = ctx.createGain();
        for (const [frequency, level] of Object.values(VOWELS)[Math.round(v.vowel)] || VOWELS.Ah) {
          const band = filter(ctx, "bandpass", frequency, 9);
          if (v.move > 0) lfo(ctx, 0.08 + rand() * 0.2, frequency * v.move * 0.15, band.frequency, 0, end);
          const gain = ctx.createGain();
          gain.gain.value = level * 4;
          source.connect(band).connect(gain).connect(formants);
        }
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, v.attack);
        env.gain.setValueAtTime(1, Math.max(v.attack, v.length));
        env.gain.exponentialRampToValueAtTime(1e-4, Math.max(v.attack, v.length) + v.release);
        formants.connect(env);
        return env;
      },
    },
    swell: {
      seconds: (v) => v.rise + 0.03,
      build(ctx, v, rand) {
        const end = v.rise + 0.03;
        const low = filter(ctx, "lowpass", 150, 1.2);
        // The curve bends the rise: steady at 0, held back for the end at 1.
        const steps = 32;
        const path = new Float32Array(steps);
        const level = new Float32Array(steps);
        for (let i = 0; i < steps; i += 1) {
          const t = (i / (steps - 1)) ** (1 + v.curve * 3);
          path[i] = 150 * (v.bright / 150) ** t;
          level[i] = 0.001 + 0.999 * t;
        }
        low.frequency.setValueCurveAtTime(path, 0, v.rise);
        if (v.tone > 0) {
          const tones = voices(ctx, v, rand, { wave: "sawtooth", spread: 2, end });
          const gain = ctx.createGain();
          gain.gain.value = v.tone;
          tones.connect(gain).connect(low);
        }
        if (v.tone < 1) {
          const hiss = noise(ctx, rand, end, 2);
          const gain = ctx.createGain();
          gain.gain.value = (1 - v.tone) * 0.6;
          hiss.connect(gain).connect(low);
          hiss.start(0);
        }
        const env = ctx.createGain();
        env.gain.setValueCurveAtTime(level, 0, v.rise);
        env.gain.linearRampToValueAtTime(0, v.rise + 0.012);
        low.connect(env);
        return env;
      },
    },
    tape: {
      seconds: (v) => v.length + 1.5,
      build(ctx, v, rand) {
        const end = v.length + 1.5;
        const notes = voices(ctx, v, rand, { wave: WAVES[Math.round(v.wave)], spread: 2, end });
        const wobbles = [[0.35 + rand() * 0.5, v.wow], [6 + rand() * 3, v.flutter * 10]];
        for (const [rate, depth] of wobbles) {
          if (depth <= 0) continue;
          const osc = ctx.createOscillator();
          osc.frequency.value = rate;
          const gain = ctx.createGain();
          gain.gain.value = depth;
          osc.connect(gain);
          for (const voice of notes.oscillators) gain.connect(voice.detune);
          osc.start(0);
          osc.stop(end);
        }
        const mix = ctx.createGain();
        notes.connect(filter(ctx, "lowpass", v.tone, 0.6)).connect(saturate(ctx, v.drive)).connect(mix);
        if (v.hiss > 0) {
          const hiss = noise(ctx, rand, end, 2);
          const gain = ctx.createGain();
          gain.gain.value = v.hiss * 0.12;
          hiss.connect(filter(ctx, "highpass", 2500, 0.7)).connect(gain).connect(mix);
          hiss.start(0);
        }
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, 0.3);
        env.gain.setValueAtTime(1, v.length);
        env.gain.exponentialRampToValueAtTime(1e-4, end);
        mix.connect(env);
        return env;
      },
    },
    house: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.decay) + 0.05;
        const notes = voices(ctx, v, rand, { wave: WAVES[Math.round(v.wave)], spread: 2, start: T0, end });
        const low = filter(ctx, "lowpass", v.cutoff, v.res);
        const top = Math.min(18000, v.cutoff * 2 ** (v.env * 5));
        low.frequency.setValueAtTime(top, T0);
        low.frequency.exponentialRampToValueAtTime(v.cutoff, T0 + ms(v.decay) * 0.5);
        const env = hit(ctx, T0, ms(v.decay), 1, 0.002);
        notes.connect(low).connect(env);
        return env;
      },
    },
    organ: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.decay) + 0.05;
        const b = v.bright;
        const bars = [[0.5, 0.6], [1, 1], [2, b], [3, b * 0.8], [4, b * 0.6], [6, b * b * 0.5], [8, b * b * 0.4]];
        const mix = ctx.createGain();
        const notes = chordNotes(v);
        mix.gain.value = 0.5 / Math.sqrt(notes.length * 3);
        for (const step of notes) {
          const frequency = hz(v.root + step);
          for (const [ratio, level] of bars) {
            if (level <= 0.01 || frequency * ratio > RATE / 2.2) continue;
            const osc = ctx.createOscillator();
            osc.frequency.value = frequency * ratio * (1 + (rand() - 0.5) * 0.001);
            const gain = ctx.createGain();
            gain.gain.value = level;
            osc.connect(gain).connect(mix);
            osc.start(T0);
            osc.stop(end);
          }
          if (v.perc > 0) {
            const ping = ctx.createOscillator();
            ping.frequency.value = frequency * 3;
            ping.connect(hit(ctx, T0, 0.12, v.perc * 1.2)).connect(mix);
            ping.start(T0);
            ping.stop(end);
          }
        }
        if (v.click > 0) {
          const click = noise(ctx, rand, 0.02);
          click.connect(filter(ctx, "bandpass", 2500, 1.5)).connect(hit(ctx, T0, 0.006, v.click * 1.5)).connect(mix);
          click.start(T0);
        }
        const env = hit(ctx, T0, ms(v.decay), 1, 0.003);
        mix.connect(saturate(ctx, v.drive)).connect(env);
        return env;
      },
    },
    brass: {
      seconds: (v) => ms(v.bloom) + ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.bloom) + ms(v.decay) + 0.05;
        const notes = voices(ctx, v, rand, {
          wave: "sawtooth", spread: 2, start: T0, end,
          each(osc) {
            const settled = osc.detune.value;
            osc.detune.setValueAtTime(settled - v.scoop, T0);
            osc.detune.linearRampToValueAtTime(settled, T0 + 0.07);
          },
        });
        const low = filter(ctx, "lowpass", 200, 1.5);
        low.frequency.setValueAtTime(200, T0);
        low.frequency.exponentialRampToValueAtTime(v.bright, T0 + ms(v.bloom));
        low.frequency.exponentialRampToValueAtTime(Math.max(200, v.bright * 0.4), T0 + ms(v.bloom) + ms(v.decay));
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, T0);
        env.gain.linearRampToValueAtTime(1, T0 + Math.min(0.03, ms(v.bloom)));
        env.gain.setValueAtTime(1, T0 + ms(v.bloom));
        env.gain.exponentialRampToValueAtTime(1e-4, T0 + ms(v.bloom) + ms(v.decay));
        notes.connect(low).connect(env);
        return env;
      },
    },
    dub: {
      seconds: (v) => ms(v.decay) + echoTail(v) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.decay) + 0.05;
        const notes = voices(ctx, v, rand, { wave: WAVES[Math.round(v.wave)], spread: 1, start: T0, end });
        const low = filter(ctx, "lowpass", v.cutoff, v.res);
        const stab = hit(ctx, T0, ms(v.decay), 1, 0.002);
        notes.connect(low).connect(stab);
        const out = ctx.createGain();
        stab.connect(out);
        if (v.feedback > 0) {
          // Echoes on each side, slightly apart, each darker than the last.
          for (const [side, stretch] of [[-0.7, 1], [0.7, 1.5]]) {
            const delay = ctx.createDelay(2);
            delay.delayTime.value = ms(v.echo) * stretch;
            const loop = ctx.createGain();
            loop.gain.value = v.feedback;
            const dark = filter(ctx, "lowpass", 2400, 0.5);
            stab.connect(delay);
            delay.connect(dark).connect(loop).connect(delay);
            const pan = ctx.createStereoPanner();
            pan.pan.value = side;
            const wet = ctx.createGain();
            wet.gain.value = 0.6;
            dark.connect(wet).connect(pan).connect(out);
          }
        }
        return out;
      },
    },
    orch: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.decay) + 0.05;
        const mix = ctx.createGain();
        const section = voices(ctx, v, rand, { wave: "sawtooth", spread: 3, octaves: [0, 12, -12], start: T0, end });
        const low = filter(ctx, "lowpass", v.bright, 0.8);
        low.frequency.setValueAtTime(Math.min(18000, v.bright * 2), T0);
        low.frequency.exponentialRampToValueAtTime(v.bright * 0.5, T0 + ms(v.decay));
        section.connect(low).connect(mix);
        if (v.body > 0) {
          const drum = ctx.createOscillator();
          drum.frequency.setValueAtTime(hz(v.root - 24) * 1.6, T0);
          drum.frequency.exponentialRampToValueAtTime(hz(v.root - 24), T0 + 0.08);
          drum.connect(hit(ctx, T0, ms(v.decay) * 0.8, v.body * 1.4)).connect(mix);
          drum.start(T0);
          drum.stop(end);
        }
        if (v.noise > 0) {
          const burst = noise(ctx, rand, 0.15, 2);
          burst.connect(filter(ctx, "bandpass", 1800, 0.8)).connect(hit(ctx, T0, 0.09, v.noise * 1.2)).connect(mix);
          burst.start(T0);
        }
        const env = hit(ctx, T0, ms(v.decay), 1, 0.002);
        mix.connect(env);
        return env;
      },
    },
    sub: {
      seconds: (v) => ms(v.attack) + ms(v.decay) + 0.02,
      build(ctx, v, rand) {
        const end = ms(v.attack) + ms(v.decay) + 0.02;
        const frequency = hz(v.root);
        const mix = ctx.createGain();
        for (const [ratio, level] of [[1, 1], [2, v.harmonics * 0.35], [3, v.harmonics * 0.15]]) {
          if (level <= 0) continue;
          const osc = ctx.createOscillator();
          osc.frequency.value = frequency * ratio;
          const gain = ctx.createGain();
          gain.gain.value = level;
          osc.connect(gain).connect(mix);
          osc.start(T0);
          osc.stop(end);
        }
        if (v.click > 0) {
          const click = ctx.createOscillator();
          click.frequency.setValueAtTime(frequency * 8, T0);
          click.frequency.exponentialRampToValueAtTime(frequency * 2, T0 + 0.015);
          click.connect(hit(ctx, T0, 0.02, v.click * 0.8)).connect(mix);
          click.start(T0);
          click.stop(T0 + 0.05);
        }
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, T0);
        env.gain.linearRampToValueAtTime(1, T0 + ms(v.attack));
        env.gain.exponentialRampToValueAtTime(1e-4, T0 + ms(v.attack) + ms(v.decay));
        mix.connect(saturate(ctx, v.drive + v.harmonics * 0.2)).connect(env);
        return env;
      },
    },
    eight: {
      seconds: (v) => ms(v.decay) + 0.05,
      build(ctx, v, rand) {
        const end = ms(v.decay) + 0.05;
        const osc = ctx.createOscillator();
        osc.frequency.setValueAtTime(hz(v.root + v.glide), T0);
        osc.frequency.exponentialRampToValueAtTime(hz(v.root), T0 + ms(v.glideTime));
        osc.start(T0);
        osc.stop(end);
        const mix = ctx.createGain();
        osc.connect(hit(ctx, T0, ms(v.decay), 1, 0.002)).connect(mix);
        if (v.punch > 0) {
          const click = noise(ctx, rand, 0.02);
          click.connect(filter(ctx, "bandpass", 1500, 0.8)).connect(hit(ctx, T0, 0.01, v.punch * 0.8)).connect(mix);
          click.start(T0);
        }
        const tone = filter(ctx, "lowpass", v.tone, 0.7);
        mix.connect(saturate(ctx, v.drive)).connect(tone);
        return tone;
      },
    },
    reese: {
      seconds: (v) => v.length + 0.2,
      build(ctx, v, rand) {
        const end = v.length + 0.2;
        const frequency = hz(v.root);
        const saws = ctx.createGain();
        saws.gain.value = 0.35;
        for (const [offset, side] of [[-1, -1], [-0.35, 1], [0.35, -1], [1, 1]]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.frequency.value = frequency;
          osc.detune.value = offset * v.detune + (rand() - 0.5) * 2;
          const pan = ctx.createStereoPanner();
          pan.pan.value = side * v.width * 0.6;
          osc.connect(pan).connect(saws);
          osc.start(0);
          osc.stop(end);
        }
        const low = filter(ctx, "lowpass", v.cutoff, 1.2);
        if (v.move > 0) lfo(ctx, v.rate * (0.9 + rand() * 0.2), v.cutoff * v.move * 0.8, low.frequency, 0, end);
        const mix = ctx.createGain();
        saws.connect(low).connect(saturate(ctx, v.drive)).connect(mix);
        if (v.sub > 0) {
          const sub = ctx.createOscillator();
          sub.frequency.value = frequency / 2 < 25 ? frequency : frequency / 2;
          const gain = ctx.createGain();
          gain.gain.value = v.sub * 0.7;
          sub.connect(gain).connect(mix);
          sub.start(0);
          sub.stop(end);
        }
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, 0.01);
        env.gain.setValueAtTime(1, v.length);
        env.gain.linearRampToValueAtTime(0, v.length + 0.15);
        mix.connect(env);
        return env;
      },
    },
    acid: {
      seconds: (v) => ms(v.length) + 0.06,
      build(ctx, v, rand) {
        const end = ms(v.length) + 0.06;
        const osc = ctx.createOscillator();
        osc.type = Math.round(v.wave) ? "square" : "sawtooth";
        osc.frequency.value = hz(v.root);
        osc.start(T0);
        osc.stop(end);
        const low = filter(ctx, "lowpass", v.cutoff, v.res);
        const amount = Math.min(1, v.env + v.accent * 0.4);
        low.frequency.setValueAtTime(Math.min(16000, v.cutoff * 2 ** (amount * 5)), T0);
        low.frequency.exponentialRampToValueAtTime(v.cutoff, T0 + ms(v.fdecay) * (1 - v.accent * 0.5));
        const env = ctx.createGain();
        const level = 0.75 + v.accent * 0.25;
        env.gain.setValueAtTime(0, T0);
        env.gain.linearRampToValueAtTime(level, T0 + 0.003);
        env.gain.setValueAtTime(level, T0 + ms(v.length));
        env.gain.linearRampToValueAtTime(0, T0 + ms(v.length) + 0.03);
        osc.connect(low).connect(saturate(ctx, v.drive)).connect(env);
        return env;
      },
    },
    wobble: {
      seconds: (v) => v.length + 0.1,
      build(ctx, v, rand) {
        const end = v.length + 0.1;
        const frequency = hz(v.root);
        const mix = ctx.createGain();
        mix.gain.value = 0.4;
        for (const offset of [-1, 1]) {
          const osc = ctx.createOscillator();
          osc.type = "sawtooth";
          osc.frequency.value = frequency;
          osc.detune.value = offset * v.detune;
          osc.connect(mix);
          osc.start(0);
          osc.stop(end);
        }
        const square = ctx.createOscillator();
        square.type = "square";
        square.frequency.value = frequency / 2 < 25 ? frequency : frequency / 2;
        square.connect(mix);
        square.start(0);
        square.stop(end);
        const low = filter(ctx, "lowpass", v.cutoff, v.res);
        // The wobble starts closed, as a bass wobble does.
        const wob = ctx.createOscillator();
        wob.frequency.value = v.rate;
        const depth = ctx.createGain();
        depth.gain.value = v.cutoff * v.depth * 0.9;
        wob.connect(depth).connect(low.frequency);
        wob.start(0, 0.75 / v.rate);
        wob.stop(end);
        const sub = ctx.createOscillator();
        sub.frequency.value = frequency / 2 < 25 ? frequency : frequency / 2;
        const subLevel = ctx.createGain();
        subLevel.gain.value = 0.5;
        sub.connect(subLevel);
        sub.start(0);
        sub.stop(end);
        const out = ctx.createGain();
        mix.connect(low).connect(saturate(ctx, v.drive)).connect(out);
        subLevel.connect(out);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, 0.008);
        env.gain.setValueAtTime(1, v.length);
        env.gain.linearRampToValueAtTime(0, v.length + 0.08);
        out.connect(env);
        return env;
      },
    },
    growl: {
      seconds: (v) => v.length + 0.1,
      build(ctx, v, rand) {
        const end = v.length + 0.1;
        const frequency = hz(v.root);
        const carrier = ctx.createOscillator();
        carrier.frequency.value = frequency;
        const mod = ctx.createOscillator();
        mod.frequency.value = frequency * v.ratio;
        const depth = ctx.createGain();
        depth.gain.value = v.index * frequency * v.ratio * (1 - v.move * 0.5);
        if (v.move > 0) lfo(ctx, v.rate, v.index * frequency * v.ratio * v.move * 0.5, depth.gain, 0, end);
        mod.connect(depth).connect(carrier.frequency);
        carrier.start(0);
        mod.start(0);
        carrier.stop(end);
        mod.stop(end);
        const tone = filter(ctx, "lowpass", v.tone, 0.9);
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, 0);
        env.gain.linearRampToValueAtTime(1, 0.006);
        env.gain.setValueAtTime(1, v.length);
        env.gain.linearRampToValueAtTime(0, v.length + 0.08);
        carrier.connect(saturate(ctx, v.drive)).connect(tone).connect(env);
        return env;
      },
    },
  };

  /* Makes a sound. Gives { channels: [left, right] or [mono], rate }: trimmed of
     silence at the end, faded out, and brought up to a steady level. */
  async function render(type, values, seed) {
    const recipe = BUILD[type];
    if (!recipe) throw new Error(`No sound type called ${type}.`);
    const v = { ...defaults(type), ...values };
    const rand = random(seed);
    const seconds = Math.min(30, recipe.seconds(v) + tailFor(v.space || 0) + 0.05);
    const ctx = new OfflineAudioContext(2, Math.ceil(seconds * RATE), RATE);
    output(ctx, recipe.build(ctx, v, rand), v.space || 0, rand);
    const rendered = await ctx.startRendering();
    return finish([rendered.getChannelData(0), rendered.getChannelData(1)]);
  }

  // Trims, fades and levels a rendered sound, and makes it mono when both sides match.
  function finish(channels) {
    let peak = 0;
    for (const data of channels) for (let i = 0; i < data.length; i += 1) peak = Math.max(peak, Math.abs(data[i]));
    if (peak === 0) return { channels: [new Float32Array(Math.round(RATE * 0.05))], rate: RATE };
    const quiet = peak * 3e-4;
    let last = 0;
    for (const data of channels) for (let i = data.length - 1; i > last; i -= 1) if (Math.abs(data[i]) > quiet) { last = i; break; }
    const length = Math.max(Math.round(RATE * 0.05), last + 1);
    const fade = Math.min(length, Math.round(RATE * 0.005));
    const gain = PEAK / peak;
    const out = channels.map((data) => {
      const trimmed = data.slice(0, length);
      for (let i = 0; i < length; i += 1) {
        const tail = length - 1 - i;
        trimmed[i] *= gain * (tail < fade ? tail / fade : 1);
      }
      return trimmed;
    });
    const same = out[1] && out[0].every((value, i) => Math.abs(value - out[1][i]) < 1e-6);
    return { channels: same ? [out[0]] : out, rate: RATE };
  }

  return { RATE, TYPES, defaults, finish, format, fromUnit, newSeed, noteName, random, randomSettings, render, toUnit, vary };
})();

if (typeof module !== "undefined") module.exports = Synth;
