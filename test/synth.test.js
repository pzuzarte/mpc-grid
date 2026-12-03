"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const Synth = require("../synth.js");

test("the same seed gives the same random numbers", () => {
  const a = Synth.random(42);
  const b = Synth.random(42);
  const c = Synth.random(43);
  const first = [a(), a(), a()];
  assert.deepEqual(first, [b(), b(), b()]);
  assert.notDeepEqual(first, [c(), c(), c()]);
  for (const value of first) assert.ok(value >= 0 && value < 1);
});

test("every type has settings that start inside their range", () => {
  for (const [type, info] of Object.entries(Synth.TYPES)) {
    assert.ok(["drums", "bass", "stabs", "ambient"].includes(info.group), type);
    for (const item of info.settings) {
      assert.ok(item.value >= item.min && item.value <= item.max, `${type} ${item.key}`);
      if (!item.choices) assert.ok(Math.abs(Synth.fromUnit(item, Synth.toUnit(item, item.value)) - item.value) <= (item.step || item.value * 0.002), `${type} ${item.key}`);
    }
  }
});

test("random settings and variations stay inside each range, and repeat with the seed", () => {
  for (const type of Object.keys(Synth.TYPES)) {
    const random = Synth.randomSettings(type, Synth.random(7));
    assert.deepEqual(random, Synth.randomSettings(type, Synth.random(7)));
    const varied = Synth.vary(type, random, 0.6, Synth.random(9));
    for (const values of [random, varied]) {
      for (const item of Synth.TYPES[type].settings) {
        const value = values[item.key];
        assert.ok(Number.isFinite(value) && value >= item.min && value <= item.max, `${type} ${item.key} ${value}`);
        if (item.step) assert.equal(value % item.step, 0, `${type} ${item.key} steps`);
      }
    }
  }
});

test("a small variation stays near the sound", () => {
  const values = Synth.defaults("kick");
  const varied = Synth.vary("kick", values, 0.05, Synth.random(3));
  for (const item of Synth.TYPES.kick.settings) {
    assert.ok(Math.abs(Synth.toUnit(item, varied[item.key]) - Synth.toUnit(item, values[item.key])) <= 0.06, item.key);
  }
});

test("settings are shown with their units", () => {
  const find = (type, key) => Synth.TYPES[type].settings.find((item) => item.key === key);
  assert.equal(Synth.format(find("kick", "pitch"), 50), "50 Hz");
  assert.equal(Synth.format(find("kick", "decay"), 1500), "1.50 s");
  assert.equal(Synth.format(find("kick", "click"), 0.3), "30%");
  assert.equal(Synth.format(find("clap", "bursts"), 3), "3");
  assert.equal(Synth.format(find("pad", "root"), 48), "C3");
  assert.equal(Synth.format(find("pad", "chord"), 2), "Minor");
});

test("a made sound is trimmed, faded, levelled, and mono when both sides match", () => {
  const left = new Float32Array(44100);
  for (let i = 0; i < 4410; i += 1) left[i] = Math.sin(i / 10) * 0.25;
  const { channels, rate } = Synth.finish([left, left.slice()]);
  assert.equal(rate, 44100);
  assert.equal(channels.length, 1);
  assert.ok(channels[0].length < 5000);
  const peak = Math.max(...channels[0].map(Math.abs));
  assert.ok(Math.abs(peak - 0.89) < 0.01);
  assert.equal(channels[0][channels[0].length - 1], 0);
  const right = left.slice();
  right[5] = 0.1;
  assert.equal(Synth.finish([left, right]).channels.length, 2);
  assert.equal(Synth.finish([new Float32Array(100), new Float32Array(100)]).channels.length, 1);
});
