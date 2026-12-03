"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const Samples = require("../samples.js");

test("a 24-bit WAV is written and read back, and kept as it is", () => {
  const left = Float32Array.from([0, 0.5, -0.5, 1, -1]);
  const right = Float32Array.from([0.25, -0.25, 0, 0, 0]);
  const bytes = Samples.encodeWav([left, right]);
  const info = Samples.wavInfo(bytes);
  assert.deepEqual({ ...info, dataOffset: undefined }, {
    format: 1, channels: 2, rate: 44100, blockAlign: 6, bits: 24, dataOffset: undefined, dataSize: 30, frames: 5,
  });
  assert.equal(Samples.keepsAsIs(info), true);
  // The third frame's left channel is -0.5.
  const at = info.dataOffset + 2 * 6;
  const whole = bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16);
  assert.equal(whole - 0x1000000, -0x400000);
});

test("other rates and formats are converted", () => {
  const bytes = Samples.encodeWav([new Float32Array(4)], 48000);
  assert.equal(Samples.keepsAsIs(Samples.wavInfo(bytes)), false);
  assert.equal(Samples.wavInfo(new TextEncoder().encode("RIFF....AIFF")), null);
});

function aiff(compression, rate, frames, data) {
  const kind = compression ? "AIFC" : "AIFF";
  const commSize = compression ? 22 : 18;
  const parts = [];
  const head = Buffer.alloc(8 + commSize);
  head.write("COMM", 0);
  head.writeUInt32BE(commSize, 4);
  head.writeUInt16BE(1, 8);
  head.writeUInt32BE(frames, 10);
  head.writeUInt16BE(16, 14);
  // 44100 as an 80-bit extended float.
  const exponent = 16383 + Math.floor(Math.log2(rate));
  head.writeUInt16BE(exponent, 16);
  head.writeUInt32BE(Math.round(rate * 2 ** (31 - Math.floor(Math.log2(rate)))), 18);
  if (compression) head.write(compression, 26);
  parts.push(head);
  const sound = Buffer.alloc(16 + data.length);
  sound.write("SSND", 0);
  sound.writeUInt32BE(8 + data.length, 4);
  data.copy(sound, 16);
  parts.push(sound);
  const body = Buffer.concat(parts);
  const form = Buffer.alloc(12);
  form.write("FORM", 0);
  form.writeUInt32BE(4 + body.length, 4);
  form.write(kind, 8);
  return new Uint8Array(Buffer.concat([form, body]));
}

test("AIFF and little-endian AIFF-C are read", () => {
  const big = Buffer.alloc(4);
  big.writeInt16BE(16384, 0);
  big.writeInt16BE(-32768, 2);
  const read = Samples.readAiff(aiff("", 44100, 2, big));
  assert.equal(read.rate, 44100);
  assert.deepEqual([...read.channels[0]], [0.5, -1]);
  const little = Buffer.alloc(4);
  little.writeInt16LE(-16384, 0);
  little.writeInt16LE(0, 2);
  const sowt = Samples.readAiff(aiff("sowt", 22050, 2, little));
  assert.equal(sowt.rate, 22050);
  assert.deepEqual([...sowt.channels[0]], [-0.5, 0]);
  assert.equal(Samples.readAiff(aiff("ima4", 44100, 2, big)), null);
});

test("names are made safe for the MPC", () => {
  assert.deepEqual(Samples.cleanName("Kick 01 (hard).wav"), { name: "Kick 01 (hard)", file: "Kick 01 (hard).wav" });
  assert.deepEqual(Samples.cleanName("Café/snare:1.aiff"), { name: "Cafe snare 1", file: "Cafe snare 1.wav" });
  assert.equal(Samples.cleanName("x".repeat(80) + ".wav").name.length, 40);
  assert.deepEqual(Samples.cleanName("???.mp3"), { name: "Sample", file: "Sample.wav" });
  assert.equal(Samples.isAudio("a.WAV"), true);
  assert.equal(Samples.isAudio("._a.wav"), false);
  assert.equal(Samples.isAudio("a.txt"), false);
});

