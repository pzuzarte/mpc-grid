"use strict";
/* The Sounds tab: make drum hits and ambient sounds from scratch, try variations of
   them, keep the ones you like, and put them on the Kit tab's pads or save them as WAVs.

   A sound is a type, its settings and a seed (see synth.js), so the same three always
   make the same sound. The current sound and the kept ones are remembered in this
   browser as just those, and made again when they're needed.

   It uses Kit (kit.js) for the pads, Samples for writing WAVs, LibraryTags for
   favourites and tags, and setStatus from app.js. */
const Sounds = (() => {
  const STORE_KEY = "mpc-grid-sounds";
  const VARIATIONS = 8;
  const HISTORY_KEPT = 60;
  const RENDER_DELAY = 140;

  const snd = {
    ready: false,
    open: false,
    current: { type: "kick", values: Synth.defaults("kick"), seed: 1, name: "", keptId: null },
    sound: null, // { key, result, buffer } for the current sound once made.
    rendering: 0,
    timer: null,
    variations: [], // Each { type, values, seed, result, buffer }.
    picked: -1,
    amount: 0.2,
    kept: [], // Each { id, name, type, values, seed, favourite, tags }.
    filter: LibraryTags.filter(),
    history: [],
    future: [],
    before: null, // The sound as it was when a slider drag began.
    ctx: null,
    voice: null,
  };

  const el = (id) => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const say = (message, isError) => setStatus(message, isError);
  const copy = (sound) => ({ ...sound, values: { ...sound.values } });
  const keyOf = (sound) => JSON.stringify([sound.type, sound.values, sound.seed]);
  const label = (type) => Synth.TYPES[type]?.label || type;
  const nameOf = (sound) => sound.name || `${label(sound.type)} ${sound.seed}`;

  /* ---------- Remembering ---------- */

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify({ current: snd.current, kept: snd.kept, amount: snd.amount }));
    } catch {
      // Not remembered; the sounds still work.
    }
  }

  function load() {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null"); } catch { saved = null; }
    if (!saved) return;
    const valid = (sound) => sound && Synth.TYPES[sound.type] && Number.isFinite(sound.seed);
    if (valid(saved.current)) snd.current = { ...saved.current, values: { ...Synth.defaults(saved.current.type), ...saved.current.values } };
    if (Array.isArray(saved.kept)) snd.kept = saved.kept.filter(valid);
    if (Number.isFinite(saved.amount)) snd.amount = saved.amount;
  }

  /* ---------- Sound ---------- */

  function audio() {
    if (!snd.ctx) snd.ctx = new AudioContext({ sampleRate: Synth.RATE, latencyHint: "interactive" });
    if (snd.ctx.state === "suspended") snd.ctx.resume().catch(() => {});
    return snd.ctx;
  }

  function bufferOf(result) {
    const ctx = audio();
    const buffer = ctx.createBuffer(result.channels.length, result.channels[0].length, result.rate);
    result.channels.forEach((data, i) => buffer.copyToChannel(data, i));
    return buffer;
  }

  function silence() {
    if (!snd.voice) return;
    try { snd.voice.stop(); } catch { /* Already stopped. */ }
    snd.voice = null;
  }

  function play(buffer) {
    if (!buffer) return;
    const ctx = audio();
    silence();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.onended = () => { if (snd.voice === source) snd.voice = null; };
    source.start();
    snd.voice = source;
  }

  // The current sound, made if it isn't already. Gives null if a newer one came along meanwhile.
  async function current() {
    const key = keyOf(snd.current);
    if (snd.sound?.key === key) return snd.sound;
    const ticket = ++snd.rendering;
    renderBusy(true);
    try {
      const result = await Synth.render(snd.current.type, snd.current.values, snd.current.seed);
      if (ticket !== snd.rendering) return null;
      snd.sound = { key, result, buffer: bufferOf(result) };
      drawWave();
      return snd.sound;
    } finally {
      if (ticket === snd.rendering) renderBusy(false);
    }
  }

  async function hear() {
    try {
      const sound = await current();
      if (sound) play(sound.buffer);
    } catch (error) {
      say(`Could not make the sound: ${error.message}`, true);
    }
  }

  // Makes the sound again after the settings change, then plays it.
  function changed({ now = false } = {}) {
    save();
    renderHead();
    clearTimeout(snd.timer);
    snd.timer = setTimeout(hear, now ? 0 : RENDER_DELAY);
  }

  /* ---------- Changing the sound ---------- */

  function remember() {
    snd.history.push(copy(snd.current));
    if (snd.history.length > HISTORY_KEPT) snd.history.shift();
    snd.future = [];
  }

  function undo(redo = false) {
    const from = redo ? snd.future : snd.history;
    const to = redo ? snd.history : snd.future;
    if (!from.length) return;
    to.push(copy(snd.current));
    snd.current = from.pop();
    renderControls();
    changed({ now: true });
  }

  // A different sound from here on: no longer the kept one it came from.
  function becomes(sound) {
    remember();
    snd.current = { ...copy(sound), name: sound.name || "", keptId: sound.keptId ?? null };
    renderControls();
    renderKept();
    changed({ now: true });
  }

  function setType(type) {
    if (type === snd.current.type) return;
    becomes({ type, values: Synth.defaults(type), seed: snd.current.seed });
    clearVariations();
  }

  function setValue(key, value) {
    if (!snd.before) snd.before = copy(snd.current);
    snd.current.values[key] = value;
    snd.current.name = "";
    snd.current.keptId = null;
    changed();
  }

  function settled() {
    if (!snd.before) return;
    snd.history.push(snd.before);
    if (snd.history.length > HISTORY_KEPT) snd.history.shift();
    snd.future = [];
    snd.before = null;
    renderKept();
  }

  const reseed = () => becomes({ ...snd.current, seed: Synth.newSeed(), name: "", keptId: null });
  const reset = () => becomes({ type: snd.current.type, values: Synth.defaults(snd.current.type), seed: snd.current.seed });

  function randomise() {
    const seed = Synth.newSeed();
    becomes({ type: snd.current.type, values: Synth.randomSettings(snd.current.type, Synth.random(seed)), seed });
  }

  /* ---------- Variations ---------- */

  function clearVariations() {
    snd.variations = [];
    snd.picked = -1;
    renderVariations();
  }

  async function makeVariations() {
    const base = copy(snd.current);
    const rand = Synth.random(Synth.newSeed());
    const made = Array.from({ length: VARIATIONS }, () => ({
      type: base.type,
      values: Synth.vary(base.type, base.values, snd.amount, rand),
      seed: Math.floor(rand() * 1000000),
      result: null,
    }));
    snd.variations = made;
    snd.picked = -1;
    renderVariations();
    const button = el("snd-vary");
    button.disabled = true;
    try {
      for (const variation of made) {
        variation.result = await Synth.render(variation.type, variation.values, variation.seed);
        variation.buffer = bufferOf(variation.result);
        if (snd.variations !== made) return;
        renderVariations();
      }
      say(`${VARIATIONS} variations of ${nameOf(base)}. Press 1-8 to hear them, and click one to carry on from it.`);
    } catch (error) {
      say(`Could not make the variations: ${error.message}`, true);
    } finally {
      button.disabled = false;
    }
  }

  function pickVariation(index) {
    const variation = snd.variations[index];
    if (!variation?.buffer) return;
    play(variation.buffer);
    snd.picked = index;
    remember();
    snd.current = { type: variation.type, values: { ...variation.values }, seed: variation.seed, name: "", keptId: null };
    snd.sound = { key: keyOf(snd.current), result: variation.result, buffer: variation.buffer };
    save();
    renderControls();
    renderVariations();
    renderKept();
    drawWave();
  }

  /* ---------- Kept sounds ---------- */

  function keep() {
    const existing = snd.kept.find((item) => keyOf(item) === keyOf(snd.current));
    if (existing) {
      say(`Already kept as "${existing.name}".`);
      return;
    }
    const count = snd.kept.filter((item) => item.type === snd.current.type).length + 1;
    const suggested = `${label(snd.current.type)} ${count}`;
    const answer = window.prompt("A name for this sound:", suggested);
    if (answer === null) return;
    const name = Samples.cleanName(answer.trim() || suggested).name;
    const item = { id: `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`, name, type: snd.current.type, values: { ...snd.current.values }, seed: snd.current.seed };
    snd.kept.unshift(item);
    snd.current.name = name;
    snd.current.keptId = item.id;
    save();
    renderHead();
    renderKept();
    say(`Kept "${name}".`);
  }

  function useKept(item) {
    becomes({ type: item.type, values: { ...Synth.defaults(item.type), ...item.values }, seed: item.seed, name: item.name, keptId: item.id });
    clearVariations();
  }

  function updateKept(item, change) {
    Object.assign(item, change);
    const tidy = LibraryTags.tidy({ favourite: item.favourite, tags: item.tags }) || {};
    item.favourite = Boolean(tidy.favourite);
    item.tags = tidy.tags || "";
    save();
    renderKept();
  }

  function renameKept(item) {
    const answer = window.prompt("A new name for this sound:", item.name);
    if (answer === null || !answer.trim()) return;
    const name = Samples.cleanName(answer.trim()).name;
    updateKept(item, { name });
    if (snd.current.keptId === item.id) {
      snd.current.name = name;
      save();
      renderHead();
    }
  }

  function forget(item) {
    if (!window.confirm(`Forget "${item.name}"? It can't be made again unless you note its settings.`)) return;
    snd.kept = snd.kept.filter((other) => other !== item);
    if (snd.current.keptId === item.id) {
      snd.current.keptId = null;
      snd.current.name = "";
    }
    save();
    renderHead();
    renderKept();
  }

  /* ---------- Out: pads and files ---------- */

  async function wavFile() {
    const sound = await current();
    if (!sound) return null;
    const { name, file } = Samples.cleanName(nameOf(snd.current));
    const bytes = Samples.encodeWav(sound.result.channels, sound.result.rate);
    return { name, file: new File([bytes], file, { type: "audio/wav", lastModified: Date.now() }) };
  }

  async function putOnPad() {
    try {
      const made = await wavFile();
      if (!made) return;
      const pad = Kit.place(made.file);
      if (!pad) {
        say("Every pad has a sample. Empty one in the Kit tab first.", true);
        renderHead();
        return;
      }
      say(`Put "${made.name}" on pad ${pad}. Save (Cmd+S) to keep it in the project.`);
      renderHead();
    } catch (error) {
      say(`Could not put it on a pad: ${error.message}`, true);
    }
  }

  async function saveWav() {
    let made;
    try {
      made = await wavFile();
    } catch (error) {
      say(`Could not make the WAV: ${error.message}`, true);
      return;
    }
    if (!made) return;
    if ("showSaveFilePicker" in window) {
      try {
        const handle = await window.showSaveFilePicker({ suggestedName: made.file.name, types: [{ description: "WAV audio", accept: { "audio/wav": [".wav"] } }] });
        const writable = await handle.createWritable();
        await writable.write(made.file);
        await writable.close();
        say(`Saved ${handle.name}.`);
      } catch (error) {
        if (error.name !== "AbortError") say(`Could not save the WAV: ${error.message}`, true);
      }
      return;
    }
    const link = make("a");
    link.href = URL.createObjectURL(made.file);
    link.download = made.file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    say(`Saved ${made.file.name} to your downloads.`);
  }

  /* ---------- Drawing ---------- */

  function renderBusy(busy) {
    el("snd-wave-box").classList.toggle("busy", busy);
  }

  const GROUPS = [["drums", "Drums"], ["bass", "Bass"], ["stabs", "Stabs"], ["ambient", "Ambient"]];

  function renderTypes() {
    const items = [];
    for (const [group, title] of GROUPS) {
      const row = make("div", "snd-type-row");
      for (const [key, type] of Object.entries(Synth.TYPES)) {
        if (type.group !== group) continue;
        const button = make("button", "snd-type", type.label);
        button.type = "button";
        button.setAttribute("aria-pressed", String(key === snd.current.type));
        button.addEventListener("click", () => setType(key));
        row.append(button);
      }
      items.push(make("span", "group-label", title), row);
    }
    el("snd-types").replaceChildren(...items);
  }

  function renderControls() {
    renderTypes();
    const { type, values } = snd.current;
    const rows = Synth.TYPES[type].settings.map((item) => {
      const row = make("label", "snd-control");
      if (item.hint) row.title = item.hint;
      const name = make("span", "snd-control-name", item.label);
      const shown = make("span", "snd-control-value", Synth.format(item, values[item.key]));
      const slider = make("input");
      slider.type = "range";
      slider.min = 0;
      slider.max = 1000;
      slider.step = 1;
      slider.value = Math.round(Synth.toUnit(item, values[item.key]) * 1000);
      slider.setAttribute("aria-label", item.label);
      slider.addEventListener("input", () => {
        const value = Synth.fromUnit(item, slider.value / 1000);
        shown.textContent = Synth.format(item, value);
        if (value !== snd.current.values[item.key]) setValue(item.key, value);
      });
      slider.addEventListener("change", settled);
      row.append(name, slider, shown);
      return row;
    });
    el("snd-controls").replaceChildren(...rows);
    renderHead();
  }

  function renderHead() {
    const sound = snd.current;
    el("snd-name").textContent = nameOf(sound);
    el("snd-seed").textContent = `Seed ${sound.seed}`;
    el("snd-keep").disabled = Boolean(sound.keptId);
    el("snd-keep").textContent = sound.keptId ? "Kept" : "Keep";
    const pad = Kit.nextEmptyPad();
    const place = el("snd-place");
    place.textContent = pad ? `Put on pad ${pad}` : "All pads full";
    place.disabled = !pad;
    place.title = pad ? `Puts the sound on ${pad}, the first empty pad from the one selected in the Kit tab, so no sample is replaced`
      : "Every pad has a sample. Empty one in the Kit tab first.";
    el("snd-undo").disabled = !snd.history.length;
  }

  function drawWave() {
    const canvas = el("snd-wave");
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const g = canvas.getContext("2d");
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    const styles = getComputedStyle(document.body);
    g.fillStyle = styles.getPropertyValue("--line");
    g.fillRect(0, height / 2, width, 1);
    const result = snd.sound?.key === keyOf(snd.current) ? snd.sound.result : null;
    if (!result) return;
    const [left, right] = result.channels;
    const frames = left.length;
    const middle = height / 2;
    g.fillStyle = styles.getPropertyValue("--accent");
    for (let x = 0; x < width; x += 1) {
      const from = Math.floor((x / width) * frames);
      const to = Math.max(from + 1, Math.floor(((x + 1) / width) * frames));
      let low = 0;
      let high = 0;
      for (let i = from; i < to; i += 1) {
        const value = right ? (left[i] + right[i]) / 2 : left[i];
        if (value < low) low = value;
        if (value > high) high = value;
      }
      g.fillRect(x, middle - high * middle * 0.95, 1, Math.max(1, (high - low) * middle * 0.95));
    }
    const seconds = frames / result.rate;
    el("snd-length").textContent = `${seconds < 1 ? `${Math.round(seconds * 1000)} ms` : `${seconds.toFixed(2)} s`}${right ? ", stereo" : ", mono"}`;
  }

  function renderVariations() {
    const grid = el("snd-variations");
    const pads = [];
    for (let i = 0; i < VARIATIONS; i += 1) {
      const variation = snd.variations[i];
      const pad = make("button", "kit-pad snd-variation");
      pad.type = "button";
      pad.dataset.index = i;
      pad.disabled = !variation?.buffer;
      pad.classList.toggle("has-sample", Boolean(variation?.buffer));
      pad.setAttribute("aria-pressed", String(i === snd.picked));
      pad.title = variation ? `Variation ${i + 1}: click to hear it and carry on from it (${i + 1})` : "Make variations to fill these";
      pad.append(make("span", "kit-pad-number", String(i + 1)), make("span", "kit-pad-name", variation ? (variation.buffer ? label(variation.type) : "...") : ""));
      pads.push(pad);
    }
    grid.replaceChildren(...pads);
    el("snd-amount-value").textContent = `${Math.round(snd.amount * 100)}%`;
  }

  function renderKept() {
    const infos = snd.kept.map((item) => ({ favourite: item.favourite, tags: item.tags }));
    LibraryTags.bar(el("snd-tags"), snd.filter, infos, renderKept);
    snd.filter.words = el("snd-search").value;
    const shown = snd.kept.filter((item) => LibraryTags.matches(snd.filter, item.name, item, label(item.type)));
    const list = el("snd-kept");
    if (!snd.kept.length) {
      list.replaceChildren(make("p", "kit-empty", "Sounds you keep are listed here, with their settings, to make again or put on pads."));
      return;
    }
    if (!shown.length) {
      list.replaceChildren(make("p", "kit-empty", "No kept sounds match."));
      return;
    }
    list.replaceChildren(...shown.map((item) => {
      const row = make("div", "snd-kept-row");
      row.classList.toggle("current", snd.current.keptId === item.id);
      row.append(LibraryTags.star(Boolean(item.favourite), item.name, () => updateKept(item, { favourite: !item.favourite })));
      const open = make("button", "snd-kept-name");
      open.type = "button";
      open.title = "Hear it and make it the current sound";
      open.append(make("span", "", item.name), make("span", "kit-ext", label(item.type)));
      const pills = LibraryTags.pills(item);
      if (pills) open.append(pills);
      open.addEventListener("click", () => useKept(item));
      const tags = make("button", "snd-small", "Tags");
      tags.type = "button";
      tags.title = "Tag this sound";
      tags.addEventListener("click", () => {
        const known = LibraryTags.counts(infos).map((entry) => entry.tag);
        const answer = LibraryTags.ask(item.name, item, known);
        if (answer !== null) updateKept(item, { tags: answer });
      });
      const rename = make("button", "snd-small", "Rename");
      rename.type = "button";
      rename.addEventListener("click", () => renameKept(item));
      const remove = make("button", "snd-small", "Forget");
      remove.type = "button";
      remove.title = "Takes this sound off the list";
      remove.addEventListener("click", () => forget(item));
      row.append(open, tags, rename, remove);
      return row;
    }));
  }

  /* ---------- Events ---------- */

  const typing = (target) => /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) && target.type !== "range";

  function onKey(event) {
    if (!snd.open || document.querySelector("dialog[open]")) return;
    const command = event.metaKey || event.ctrlKey;
    const handled = () => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    if (typing(event.target)) return;
    if (command && event.key.toLowerCase() === "z") {
      handled();
      undo(event.shiftKey);
      return;
    }
    if (command || event.altKey) return;
    if (/^[1-8]$/.test(event.key)) {
      handled();
      if (!event.repeat) pickVariation(Number(event.key) - 1);
      return;
    }
    if (event.key === "Enter" && event.target.tagName !== "BUTTON") {
      handled();
      hear();
      return;
    }
    if (event.key === "Escape") {
      silence();
      return;
    }
    // Keys the sequencer would take while it can't be seen.
    if (event.key === "t") handled();
  }

  function init() {
    if (snd.ready) return;
    snd.ready = true;
    load();
    el("snd-hear").addEventListener("click", hear);
    el("snd-reseed").addEventListener("click", reseed);
    el("snd-random").addEventListener("click", randomise);
    el("snd-reset").addEventListener("click", reset);
    el("snd-undo").addEventListener("click", () => undo());
    el("snd-keep").addEventListener("click", keep);
    el("snd-place").addEventListener("click", putOnPad);
    el("snd-save").addEventListener("click", saveWav);
    el("snd-vary").addEventListener("click", makeVariations);
    el("snd-wave").addEventListener("click", hear);
    el("snd-search").addEventListener("input", renderKept);
    const amount = el("snd-amount");
    amount.value = snd.amount;
    amount.addEventListener("input", () => {
      snd.amount = Number(amount.value);
      el("snd-amount-value").textContent = `${Math.round(snd.amount * 100)}%`;
    });
    amount.addEventListener("change", save);
    el("snd-variations").addEventListener("click", (event) => {
      const pad = event.target.closest(".snd-variation");
      if (pad) pickVariation(Number(pad.dataset.index));
    });
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("resize", () => { if (snd.open) drawWave(); });
    renderControls();
    renderVariations();
    renderKept();
  }

  // Called by the tabs when this one is shown or hidden.
  function shown(open) {
    snd.open = open;
    if (!snd.ready) return;
    if (!open) {
      silence();
      return;
    }
    renderHead();
    drawWave();
    // Made in advance, so the first Hear is instant; not played until asked.
    current().catch(() => {});
  }

  // The pads changed (another project opened): the Put on pad button names the pad it'll use.
  function padsChanged() {
    if (snd.ready) renderHead();
  }

  return { init, padsChanged, shown };
})();
