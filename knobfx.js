"use strict";
/* Knob FX, in the Kit tab: the MPC Sample's one insert effect, its settings, and which
   pads play through it. Changes are kept here until saved into the project, as play modes
   are. See xpj.js for how the project keeps them.

   Pads played from this computer go through a stand-in for the effect: close enough to
   set it by, but not the MPC's own sound. */
const KnobFx = (() => {
  const percent = (value) => `${Math.round(value * 100)}%`;
  // Tape Delay's times in the order Akai's guide lists them, and how many beats each lasts.
  const TAPE_TIMES = [["1", 4], ["1/2", 2], ["1/2.", 3], ["1/4", 1], ["1/4.", 1.5], ["1/8", 0.5], ["1/8.", 0.75], ["1/16", 0.25], ["1/16.", 0.375]];
  const tapeTime = (value) => TAPE_TIMES[Math.round(value * (TAPE_TIMES.length - 1))];

  // The names and controls the MPC shows for each effect, in its K1-K3 order.
  const EFFECTS = {
    "LP Filter": {
      label: "LP Filter",
      controls: [{ name: "Freq", label: "Frequency" }, { name: "Res", label: "Resonance" }],
    },
    "Delay Tape Sync": {
      label: "Tape Delay",
      controls: [
        { name: "Time", label: "Time", steps: TAPE_TIMES.length - 1, show: (value) => tapeTime(value)[0] },
        { name: "Feedbk", label: "Feedback" },
        { name: "DryWet", label: "Mix" },
        { name: "WowFlut", label: "Wow/Flutter" },
        { name: "Ramp", label: "Ramp" },
        { name: "Spread", label: "Spread" },
      ],
    },
  };
  const labelOf = (name) => EFFECTS[name]?.label || name;
  const startOf = (name) => Object.fromEntries(Xpj.KNOB_FX.find((item) => item.name === name)?.settings || []);

  let choosing = false; // Clicking pads turns the effect on and off for them.

  const el = (id) => document.getElementById(id);
  const trackPads = () => track()?.pads || [];
  const saved = () => state.view?.knobFx || null;

  /* ---------- What's set ---------- */

  // The effect now, with changes made here: { name, enabled, settings }, or null if the project has none.
  function now() {
    const project = saved();
    if (!project) return null;
    const change = state.knobFx;
    if (!change) return project;
    const base = change.name === project.name ? project.settings : startOf(change.name);
    return { name: change.name, enabled: project.enabled, settings: base && { ...base, ...change.settings } };
  }

  // Whether the project sends a pad's sound through the effect: a copied pad does as the pad it came from.
  const projectOn = (pad) => trackPads().find((item) => item.pad === Kit.soundFrom(pad))?.fx === true;
  const isOn = (pad) => Boolean(saved()) && (state.padFx[track()?.name]?.[pad] ?? projectOn(pad));
  const hasChanges = () => Boolean(state.knobFx) || Object.values(state.padFx || {}).some((pads) => Object.keys(pads).length);

  // Changes kept in a draft, or none if they're missing or not as expected.
  function restore(draft) {
    const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
    state.padFx = isObject(draft?.padFx) ? draft.padFx : {};
    state.knobFx = isObject(draft?.knobFx) && isObject(draft.knobFx.settings) && saved() ? draft.knobFx : null;
    choosing = false;
  }

  function clear() {
    state.padFx = {};
    state.knobFx = null;
  }

  // After a save, the open project has these changes.
  function keep() {
    if (saved()) state.view.knobFx = now();
    for (const item of state.view.tracks || []) {
      for (const pad of item.pads) pad.fx = state.padFx[item.name]?.[pad.pad] ?? pad.fx;
    }
    clear();
  }

  // The changes as an edit to save, or null.
  function edit() {
    if (!hasChanges()) return null;
    const pads = Object.entries(state.padFx[track().name] || {}).map(([pad, on]) => ({ pad: Number(pad), on }));
    return { track: track().name, ...(pads.length && { padFx: pads }), ...(state.knobFx && { knobFx: state.knobFx }) };
  }

  function changed() {
    scheduleDraft();
    applySound();
    Kit.refresh();
  }

  function setPads(pads, on) {
    const name = track().name;
    state.padFx[name] ??= {};
    for (const pad of pads) {
      if (on === projectOn(pad)) delete state.padFx[name][pad];
      else state.padFx[name][pad] = on;
    }
    changed();
  }

  function setEffect(name) {
    state.knobFx = name === saved().name ? null : { name, settings: {} };
    changed();
    setStatus(`Knob FX is now ${labelOf(name)}. Save keeps it in the project.`);
  }

  function setSetting(name, value) {
    const effect = now();
    const settings = { ...state.knobFx?.settings, [name]: value };
    // A setting back where the project has it isn't a change.
    if (effect.name === saved().name && Math.abs(value - saved().settings[name]) < 1e-6) delete settings[name];
    state.knobFx = effect.name === saved().name && !Object.keys(settings).length ? null : { name: effect.name, settings };
    scheduleDraft();
    applySound();
    Kit.refreshInfo();
    renderHead();
  }

  /* ---------- Sound on this computer ---------- */

  let bus = null; // { ctx, name, input, update }

  function lowPass(ctx) {
    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.connect(ctx.destination);
    return {
      input: filter,
      update({ Freq, Res }) {
        filter.frequency.setTargetAtTime(Math.min(22 * (19999 / 22) ** Freq, ctx.sampleRate / 2), ctx.currentTime, 0.01);
        filter.Q.setTargetAtTime(Res * 24, ctx.currentTime, 0.01);
      },
    };
  }

  function tapeDelay(ctx) {
    const input = ctx.createGain();
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const delay = ctx.createDelay(12);
    const tone = ctx.createBiquadFilter();
    const feedback = ctx.createGain();
    tone.type = "lowpass";
    tone.frequency.value = 5000;
    input.connect(dry).connect(ctx.destination);
    input.connect(delay).connect(tone).connect(wet).connect(ctx.destination);
    tone.connect(feedback).connect(delay);
    let seconds = null;
    return {
      input,
      update({ Time, Feedbk, DryWet }) {
        const at = ctx.currentTime;
        const bpm = Number(el("bpm").value) || 120;
        const next = Math.min(12, tapeTime(Time)[1] * 60 / bpm);
        if (next !== seconds) delay.delayTime.setValueAtTime(next, at);
        seconds = next;
        feedback.gain.setTargetAtTime(Feedbk * 0.95, at, 0.01);
        wet.gain.setTargetAtTime(DryWet, at, 0.01);
        dry.gain.setTargetAtTime(1 - DryWet, at, 0.01);
      },
    };
  }

  const SOUNDS = { "LP Filter": lowPass, "Delay Tape Sync": tapeDelay };

  function applySound() {
    const effect = now();
    if (bus && effect && bus.name === effect.name) bus.update(effect.settings);
  }

  // Where a pad's sound goes: through the effect, or straight out.
  function outputFor(ctx, pad) {
    const effect = now();
    const make = effect?.enabled && effect.settings && SOUNDS[effect.name];
    if (!make || !isOn(pad)) return ctx.destination;
    if (bus?.ctx !== ctx || bus.name !== effect.name) bus = { ctx, name: effect.name, ...make(ctx) };
    bus.update(effect.settings);
    return bus.input;
  }

  /* ---------- Showing it ---------- */

  function renderHead() {
    const effect = now();
    const used = trackPads().filter((item) => isOn(item.pad)).length;
    const all = trackPads().length;
    el("fx-pads").textContent = used === all ? "On all pads" : used ? `On ${used} pad(s)` : "Not on any pad";
    el("fx-put-back").disabled = !hasChanges();
    el("fx-all").disabled = used === all;
    el("fx-none").disabled = used === 0;
    el("fx-choose").setAttribute("aria-pressed", String(choosing));
    el("kit-pads").classList.toggle("choosing-fx", choosing);
    const notes = [];
    if (!effect.enabled) notes.push("Bypassed on the MPC.");
    if (!effect.settings) notes.push("MPC Grid can't read this effect's settings, but you can choose its pads.");
    el("fx-note").textContent = notes.join(" ");
  }

  function controlRow({ name, label, steps = 100, show = percent }, value) {
    const row = document.createElement("label");
    row.className = "snd-control";
    const title = document.createElement("span");
    title.className = "snd-control-name";
    title.textContent = label;
    const slider = document.createElement("input");
    slider.type = "range";
    slider.min = 0;
    slider.max = steps;
    slider.step = 1;
    slider.value = Math.round(value * steps);
    const text = document.createElement("span");
    text.className = "snd-control-value";
    const showValue = (current) => {
      text.textContent = show(current);
      slider.setAttribute("aria-valuetext", show(current));
    };
    showValue(value);
    slider.addEventListener("input", () => {
      const next = Number(slider.value) / steps;
      showValue(next);
      setSetting(name, next);
    });
    row.append(title, slider, text);
    return row;
  }

  function render() {
    const effect = now();
    el("kit-fx").hidden = !effect;
    if (!effect) return;
    const names = [...new Set([saved().name, ...Object.keys(EFFECTS)])];
    el("fx-effect").replaceChildren(...names.map((name) => new Option(labelOf(name), name, false, name === effect.name)));
    // An effect not seen before shows every setting, by the name the project has for it.
    const controls = EFFECTS[effect.name]?.controls || Object.keys(effect.settings || {}).map((name) => ({ name, label: name }));
    // Sliders are only made again when they'd differ, so one being dragged isn't replaced.
    const wanted = JSON.stringify([effect.name, effect.settings]);
    if (el("fx-controls").dataset.shows !== wanted) {
      el("fx-controls").dataset.shows = wanted;
      el("fx-controls").replaceChildren(...(effect.settings ? controls : [])
        .filter(({ name }) => name in effect.settings).map((control) => controlRow(control, effect.settings[control.name])));
    }
    renderHead();
  }

  function init() {
    el("fx-effect").addEventListener("change", (event) => setEffect(event.target.value));
    el("fx-all").addEventListener("click", () => setPads(trackPads().map((item) => item.pad), true));
    el("fx-none").addEventListener("click", () => setPads(trackPads().map((item) => item.pad), false));
    el("fx-choose").addEventListener("click", () => {
      choosing = !choosing;
      renderHead();
      // Said at the foot of the page: a line here would move the pads as they're about to be clicked.
      setStatus(choosing ? "Click pads to turn the effect on or off for them. Press Choose pads again when you're done." : "Clicking pads plays them again.");
    });
    el("fx-put-back").addEventListener("click", () => {
      clear();
      changed();
      setStatus("Knob FX is back as the project has it.");
    });
    el("bpm").addEventListener("input", applySound);
  }

  return {
    edit, hasChanges, init, isOn, keep, now, outputFor, render, restore,
    toggle: (pad) => setPads([pad], !isOn(pad)),
    isChoosing: () => choosing,
  };
})();
