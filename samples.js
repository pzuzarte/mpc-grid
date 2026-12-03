"use strict";
/* Sample files for the kit builder: reading WAV and AIFF, writing WAV, and names the
   MPC Sample is happy with. Nothing here touches the page, so it can be tested alone.

   The MPC Sample's own samples are 44.1 kHz WAVs: 24-bit from its library, 32-bit float
   when it records. A WAV like that is copied as it is. Anything else (another rate, an
   AIFF, an MP3) is converted to a 24-bit 44.1 kHz WAV when the kit is saved. */
const Samples = (() => {
  const RATE = 44100;
  const AUDIO = /\.(wav|wave|aif|aiff|aifc|mp3|flac|ogg|m4a)$/i;
  const LONGEST_NAME = 40;

  const isAudio = (name) => AUDIO.test(name) && !name.startsWith("._");
  const isAiff = (name) => /\.(aif|aiff|aifc)$/i.test(name);
  const isWav = (name) => /\.(wav|wave)$/i.test(name);

  const ascii = (bytes, at, length) => String.fromCharCode(...bytes.subarray(at, at + length));

  // The format of a WAV, or null if it isn't one this can read.
  function wavInfo(bytes) {
    if (bytes.length < 12 || ascii(bytes, 0, 4) !== "RIFF" || ascii(bytes, 8, 4) !== "WAVE") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let format = null;
    for (let at = 12; at + 8 <= bytes.length;) {
      const id = ascii(bytes, at, 4);
      const size = view.getUint32(at + 4, true);
      if (id === "fmt " && size >= 16) {
        format = {
          format: view.getUint16(at + 8, true),
          channels: view.getUint16(at + 10, true),
          rate: view.getUint32(at + 12, true),
          blockAlign: view.getUint16(at + 20, true),
          bits: view.getUint16(at + 22, true),
        };
      } else if (id === "data" && format) {
        const dataSize = Math.min(size, bytes.length - at - 8);
        return { ...format, dataOffset: at + 8, dataSize, frames: format.blockAlign ? Math.floor(dataSize / format.blockAlign) : 0 };
      }
      at += 8 + size + (size & 1);
    }
    return null;
  }

  // Whether a WAV can go to the MPC as it is.
  const keepsAsIs = (info) => Boolean(info) && info.rate === RATE && info.frames > 0
    && (info.channels === 1 || info.channels === 2)
    && ((info.format === 1 && (info.bits === 16 || info.bits === 24)) || (info.format === 3 && info.bits === 32));

  // A 24-bit PCM WAV of one or two channels of samples from -1 to 1.
  function encodeWav(channels, rate = RATE) {
    const count = channels.length;
    const frames = channels[0]?.length || 0;
    const blockAlign = count * 3;
    const dataSize = frames * blockAlign;
    const bytes = new Uint8Array(44 + dataSize + (dataSize & 1));
    const view = new DataView(bytes.buffer);
    const text = (at, value) => { for (let i = 0; i < value.length; i += 1) bytes[at + i] = value.charCodeAt(i); };
    text(0, "RIFF");
    view.setUint32(4, bytes.length - 8, true);
    text(8, "WAVE");
    text(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, count, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * blockAlign, true);
    view.setUint16(32, blockAlign, true);
    view.setUint16(34, 24, true);
    text(36, "data");
    view.setUint32(40, dataSize, true);
    let at = 44;
    for (let frame = 0; frame < frames; frame += 1) {
      for (let channel = 0; channel < count; channel += 1) {
        const value = Math.max(-1, Math.min(1, channels[channel][frame] || 0));
        const whole = Math.round(value < 0 ? value * 0x800000 : value * 0x7fffff);
        bytes[at] = whole & 0xff;
        bytes[at + 1] = (whole >> 8) & 0xff;
        bytes[at + 2] = (whole >> 16) & 0xff;
        at += 3;
      }
    }
    return bytes;
  }

  // An 80-bit extended float, as AIFF gives its sample rate.
  function extended(view, at) {
    const exponent = view.getUint16(at) & 0x7fff;
    const sign = view.getUint16(at) & 0x8000 ? -1 : 1;
    const high = view.getUint32(at + 2);
    const low = view.getUint32(at + 6);
    if (!exponent && !high && !low) return 0;
    return sign * (high * 2 ** (exponent - 16383 - 31) + low * 2 ** (exponent - 16383 - 63));
  }

  // The samples in an AIFF or AIFF-C, as {rate, channels}, or null if it can't be read.
  function readAiff(bytes) {
    if (bytes.length < 12 || ascii(bytes, 0, 4) !== "FORM") return null;
    const kind = ascii(bytes, 8, 4);
    if (kind !== "AIFF" && kind !== "AIFC") return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let common = null;
    let sound = null;
    for (let at = 12; at + 8 <= bytes.length;) {
      const id = ascii(bytes, at, 4);
      const size = view.getUint32(at + 4);
      if (id === "COMM") {
        common = {
          channels: view.getUint16(at + 8),
          frames: view.getUint32(at + 10),
          bits: view.getUint16(at + 14),
          rate: extended(view, at + 16),
          compression: kind === "AIFC" && size >= 22 ? ascii(bytes, at + 26, 4) : "NONE",
        };
      } else if (id === "SSND") {
        sound = at + 16 + view.getUint32(at + 8);
      }
      at += 8 + size + (size & 1);
    }
    if (!common || sound === null || !common.channels || !common.rate) return null;
    const { channels: count, bits, compression } = common;
    const float = compression === "fl32" || compression === "FL32";
    const little = compression === "sowt";
    if (!float && !little && compression !== "NONE" && compression !== "twos") return null;
    const width = float ? 4 : Math.ceil(bits / 8);
    if (!float && (width < 1 || width > 4)) return null;
    const frames = Math.min(common.frames, Math.floor((bytes.length - sound) / (width * count)));
    const channels = Array.from({ length: count }, () => new Float32Array(frames));
    const scale = 2 ** (width * 8 - 1);
    let at = sound;
    for (let frame = 0; frame < frames; frame += 1) {
      for (let channel = 0; channel < count; channel += 1) {
        let value;
        if (float) value = view.getFloat32(at);
        else {
          let whole = 0;
          for (let i = 0; i < width; i += 1) {
            const byte = bytes[at + (little ? width - 1 - i : i)];
            whole = whole * 256 + byte;
          }
          if (whole >= scale) whole -= scale * 2;
          value = whole / scale;
        }
        channels[channel][frame] = value;
        at += width;
      }
    }
    return { rate: common.rate, channels };
  }

  /* A name for the sample on the MPC, from the file's name: letters, numbers, spaces and
     a few marks, not too long, ending .wav. Gives { name, file }. */
  function cleanName(fileName) {
    const stem = String(fileName ?? "").replace(/\.[^.]*$/, "");
    let name = stem.normalize("NFKD").replace(/[̀-ͯ]/g, "")
      .replace(/[^A-Za-z0-9 _\-.()#&+]/g, " ").replace(/\s+/g, " ").trim()
      .slice(0, LONGEST_NAME).trim().replace(/^[.\s]+/, "");
    if (!name) name = "Sample";
    return { name, file: `${name}.wav` };
  }

  return { RATE, cleanName, encodeWav, isAiff, isAudio, isWav, keepsAsIs, readAiff, wavInfo };
})();

if (typeof module !== "undefined") module.exports = Samples;
