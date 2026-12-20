const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function speechRate(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(2, Math.max(0.75, value)) * 100) / 100
    : 1.25;
}

function chunks(text) {
  const parts = [];
  let current = "";
  for (const sentence of text.match(/[^。！？.!?\n]+[。！？.!?\n]*/gu) || []) {
    if (current.length + sentence.length > 180 && current.trim()) {
      parts.push(current.trim());
      current = "";
    }
    for (const character of sentence) {
      current += character;
      if (current.length >= 180) {
        parts.push(current.trim());
        current = "";
      }
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function decodeWave(bytes) {
  const invalid = () => Error("Invalid system speech audio.");
  if (
    bytes.length < 44 ||
    bytes.toString("ascii", 0, 4) !== "RIFF" ||
    bytes.toString("ascii", 8, 12) !== "WAVE"
  )
    throw invalid();
  let format, channels, sampleRate, bits, data;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const name = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + size > bytes.length) throw invalid();
    if (name === "fmt ") {
      if (size < 16) throw invalid();
      format = bytes.readUInt16LE(start);
      channels = bytes.readUInt16LE(start + 2);
      sampleRate = bytes.readUInt32LE(start + 4);
      bits = bytes.readUInt16LE(start + 14);
    } else if (name === "data") data = bytes.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  if (
    !data?.length ||
    ![1, 2].includes(channels) ||
    ![16000, 22050, 24000, 44100, 48000].includes(sampleRate) ||
    !((format === 1 && bits === 16) || (format === 3 && bits === 32))
  )
    throw invalid();
  const stride = (bits / 8) * channels;
  if (data.length % stride || data.length / stride > sampleRate * 120)
    throw invalid();
  const samples = new Float32Array(data.length / stride);
  for (let i = 0; i < samples.length; i++) {
    let value = 0;
    for (let channel = 0; channel < channels; channel++) {
      const offset = i * stride + channel * (bits / 8);
      value +=
        bits === 16
          ? data.readInt16LE(offset) / 32768
          : data.readFloatLE(offset);
    }
    if (!Number.isFinite(value)) throw invalid();
    samples[i] = Math.max(-1, Math.min(1, value / channels));
  }
  return { samples, sampleRate };
}

async function synthesize(
  text,
  rate,
  signal,
  spawn = require("node:child_process").spawn,
) {
  signal.throwIfAborted();
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "anydive-speech-"));
  try {
    signal.throwIfAborted();
    const output = path.join(directory, "speech.wav");
    await new Promise((resolve, reject) => {
      const child = spawn(
        "/usr/bin/say",
        [
          "-o",
          output,
          "--file-format=WAVE",
          "--data-format=LEI16@24000",
          "-r",
          String(Math.round(175 * speechRate(rate))),
        ],
        { stdio: ["pipe", "ignore", "ignore"] },
      );
      const abort = () => child.kill();
      const timer = setTimeout(() => {
        child.kill();
        reject(Error("System speech synthesis timed out."));
      }, 15000);
      const clear = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
      };
      child.once("error", () => {
        clear();
        reject(Error("System speech synthesis failed."));
      });
      child.once("close", (code) => {
        clear();
        if (signal.aborted) reject(signal.reason);
        else if (code !== 0) reject(Error("System speech synthesis failed."));
        else resolve();
      });
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.on("error", () => {});
      if (signal.aborted) abort();
      else child.stdin.end(text.replace(/[\[\]]/g, " "));
    });
    signal.throwIfAborted();
    return decodeWave(await fs.readFile(output));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = { speechRate, chunks, decodeWave, synthesize };
