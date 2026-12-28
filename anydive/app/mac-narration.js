const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");

function parseVoices(output) {
  return output.split(/\r?\n/).flatMap((line) => {
    // Voice names may contain spaces and a parenthesized language/quality.
    const match = line.match(/^(.+?)\s+([a-z]{2,3}_[A-Za-z0-9_]+)\s+#/);
    return match
      ? [{ name: match[1].trim(), locale: match[2].replaceAll("_", "-") }]
      : [];
  });
}

function narrationLanguage(text, preferred = "auto") {
  const locale = preferred.replaceAll("_", "-");
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return "ja-JP";
  if (/\p{Script=Hangul}/u.test(text)) return "ko-KR";
  if (/\p{Script=Han}/u.test(text))
    return /^zh(?:-|$)/.test(locale) ? locale : "zh-CN";
  // An English sentence in a Chinese conversation still needs an English voice.
  if (locale === "auto" || /^zh(?:-|$)/.test(locale)) return "en-US";
  return locale;
}

function voiceName(value) {
  return typeof value === "string" &&
    value.trim().length <= 160 &&
    !/[\p{Cc}]/u.test(value)
    ? value.trim()
    : "";
}

const voiceKey = (voice) => voice.identifier || voice.name;
const matchesVoice = (voice, key) =>
  voiceKey(voice) === key || voice.name === key || voice.cliName === key;

function mergeVoices(native, cli) {
  const used = new Set();
  const named = native.map((voice) => ({
    ...voice,
    name:
      voice.name +
      (voice.quality === 3
        ? " (Premium)"
        : voice.quality === 2
          ? " (Enhanced)"
          : ""),
  }));
  const result = named.map((voice) => {
    const alias = cli.find(
      (v) => v.name === voice.name && v.locale === voice.locale,
    );
    // Name collisions cannot prove that the CLI exposes this exact voice.
    if (
      alias &&
      named.filter((v) => v.name === voice.name && v.locale === voice.locale)
        .length === 1
    ) {
      used.add(alias);
      return { ...voice, cliName: alias.name };
    }
    return voice;
  });
  return [...result, ...cli.filter((voice) => !used.has(voice))];
}

function selectVoice(voices, locale, preferred = "") {
  const language = locale.split("-")[0];
  const match = voices.filter((voice) => {
    if (voice.locale === locale) return true;
    if (voice.locale.split("-")[0] !== language) return false;
    // Cantonese and Mandarin are distinct: do not silently swap dialects.
    return (
      language !== "zh" || (locale !== "zh-HK" && voice.locale !== "zh-HK")
    );
  });
  const score = (voice) =>
    (voice.locale === locale ? 100 : 0) +
    (/\bPremium\b/i.test(voice.name)
      ? 20
      : /\bEnhanced\b/i.test(voice.name)
        ? 10
        : 0) +
    (/^(Tingting|Meijia|Sinji|Samantha)(?:\s|$)/.test(voice.name) ? 5 : 0);
  // Expanding the catalog must not silently change Automatic to a native-only
  // voice which the user's OS may enumerate but be unable to render as PCM.
  const cliCompatible = match.filter(
    (voice) => !voice.identifier || voice.cliName,
  );
  const automatic = cliCompatible.length ? cliCompatible : match;
  return (
    match.find((voice) => voiceKey(voice) === voiceName(preferred)) ||
    match.find((voice) => matchesVoice(voice, voiceName(preferred))) ||
    automatic.sort((a, b) => score(b) - score(a))[0]
  );
}

async function listVoices(
  signal,
  spawn = require("node:child_process").spawn,
  resident = spawn === require("node:child_process").spawn
    ? require("./mac-native-narration").systemNarration()
    : null,
) {
  signal.throwIfAborted();
  let native = [];
  try {
    native = resident?.voices?.() || [];
  } catch {
    // An old dylib or invalid catalog must not disable CLI-installed voices.
  }
  try {
    return mergeVoices(native, await listCliVoices(signal, spawn));
  } catch (error) {
    signal.throwIfAborted();
    if (native.length) return mergeVoices(native, []);
    throw error;
  }
}

function listCliVoices(signal, spawn) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn("/usr/bin/say", ["-v", "?"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    let output = "";
    let settled = false;
    const abort = () => child.kill();
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else if (error) reject(error);
      else resolve(parseVoices(output));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(Error("System speech voice discovery timed out."));
    }, 5000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (data) => {
      output += data;
      if (output.length > 256 * 1024) {
        child.kill();
        finish(Error("Invalid system speech voice list."));
      }
    });
    child.once("error", () =>
      finish(Error("System speech voice discovery failed.")),
    );
    child.once("close", (code) =>
      finish(
        code === 0 ? null : Error("System speech voice discovery failed."),
      ),
    );
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

function speechRate(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.round(Math.min(2, Math.max(0.75, value)) * 100) / 100
    : 1.25;
}

// True at a sentence boundary. A decimal point or domain name is not a break.
function boundary(text, i) {
  const character = text[i];
  if (character === "。") return true;
  if (/[！？!?]/u.test(character)) return true;
  // Soft layout wraps are not utterances. Only a blank paragraph is a break.
  if (/[\r\n\u2028\u2029]/u.test(character))
    return (
      !(character === "\n" && text[i - 1] === "\r") &&
      /^[\t ]*[\r\n\u2028\u2029]/u.test(
        text.slice(i + (character === "\r" && text[i + 1] === "\n" ? 2 : 1)),
      )
    );
  if (character !== ".") return false;
  const next = text[i + 1];
  return next === undefined || !/[\p{L}\p{N}]/u.test(next);
}

// Take the next spoken chunk. With `complete` false, returns null until enough
// text has arrived to choose a boundary; this lets streamed replies start
// speaking after the first short sentence instead of a full block.
function takeChunk(text, first = true, complete = true, policy) {
  if (typeof text !== "string" || !text) return null;
  const han = /\p{Script=Han}/u.test(text);
  const limit = policy
    ? han
      ? first
        ? policy.firstLimit
        : policy.limit
      : first
        ? policy.firstWordLimit
        : policy.wordLimit
    : first
      ? 100
      : 180;
  const min = first
    ? /^\s*\p{Script=Han}/u.test(text)
      ? 2
      : 6
    : policy
      ? han
        ? 8
        : 16
      : 24;
  const clauseMin = han ? (first ? 8 : 16) : first ? 24 : 40;
  let end = 0;
  for (let i = min; i < text.length && i < limit; i++) {
    // A streamed trailing dot is not yet known to be a sentence end: the
    // next delta may turn "1." into "1.7" or a hostname. Wait one token,
    // not another whole sentence. A final buffer may flush the dot.
    if (!complete && text[i] === "." && i === text.length - 1) continue;
    const clause =
      policy &&
      i >= clauseMin &&
      /[，,；;]/u.test(text[i]) &&
      !(/\d/u.test(text[i - 1]) && /\d/u.test(text[i + 1] || ""));
    if (!boundary(text, i) && !clause) continue;
    end = i + 1;
    while (
      end < text.length &&
      end < limit &&
      /[。！？.!?\n”’"'）)】」』\]]/u.test(text[end])
    )
      end++;
    break;
  }
  if (!end) {
    if (text.length >= limit) {
      end = limit;
      // Prefer a whole word when a Latin phrase hits the latency cap.
      if (
        /[\p{Script=Latin}\p{N}]/u.test(text[end - 1]) &&
        /[\p{Script=Latin}\p{N}]/u.test(text[end] || "")
      ) {
        for (let i = end - 1; i >= Math.floor(limit / 2); i--)
          if (/\s/u.test(text[i])) {
            end = i + 1;
            break;
          }
      }
    } else if (!complete) return null;
    else end = text.length;
  }
  // Never split a UTF-16 surrogate pair between two synthesis requests.
  if (end > 1 && end < text.length) {
    const code = text.charCodeAt(end - 1);
    if (code >= 0xd800 && code <= 0xdbff) end--;
  }
  return { chunk: text.slice(0, end).trim(), rest: text.slice(end) };
}

function chunks(text, policy) {
  const parts = [];
  let rest = String(text || "");
  let first = true;
  while (rest) {
    const next = takeChunk(rest, first, true, policy);
    if (!next) break;
    rest = next.rest;
    if (next.chunk) parts.push(next.chunk);
    first = false;
  }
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

// Normalize only the spoken copy. Paths, options, dates, ranges and list
// markers retain their meaning; never rewrite model/tool text or UI answers.
function spokenSymbols(text, locale = "") {
  const zh = /^zh/i.test(locale) || /\p{Script=Han}/u.test(text);
  const minus = zh ? "减号" : "minus";
  const subtract = zh ? "减" : " minus ";
  const negative = zh ? "负" : "negative ";
  let value = text.replace(
    /([「『“”"'])[-−]([」』“”"'])/gu,
    "$1" + minus + "$2",
  );
  if (/^\s*[-−]\s*[。.!！]?\s*$/u.test(value))
    return value.replace(/[-−]/u, minus);
  // An isolated ASCII sign inside prose, but not a Markdown bullet.
  value = value.replace(
    /(?<=[^\n]\s)[-−](?=\s*[,，。.!！?？]|\s+(?:表示|是|叫|means|sign))/gu,
    minus,
  );
  // Explicit equations and standalone arithmetic. 3-5 in prose stays a range.
  value = value.replace(
    /(?<![\w/.-])\d+(?:\.\d+)?\s*[-−]\s*\d+(?:\.\d+)?\s*=\s*[-−]?\d+(?:\.\d+)?(?![\w/.-])/gu,
    (part) =>
      part.replace(/[-−]/u, subtract).replace(/(?<==\s*)[-−](?=\d)/u, negative),
  );
  if (/^\s*\d+(?:\.\d+)?\s*[-−]\s*\d+(?:\.\d+)?\s*[。.!！]?\s*$/u.test(value))
    value = value.replace(/[-−]/u, subtract);
  if (/^\s*[-−]\d+(?:\.\d+)?\s*[。.!！]?\s*$/u.test(value))
    value = value.replace(/[-−]/u, negative);
  return value;
}

function spokenText(text, locale = "") {
  // Run symbol handling BEFORE removing layout, so a Markdown bullet cannot
  // turn into an inline minus sign. The UI/caption source stays untouched.
  return spokenSymbols(text, locale)
    .replace(/[\[\]]/g, " ")
    .replace(/\s+/gu, " ")
    .replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu, "")
    .trim();
}

async function synthesize(
  text,
  rate,
  signal,
  spawn = require("node:child_process").spawn,
  voice,
  stream = false,
) {
  signal.throwIfAborted();
  if (spawn === require("node:child_process").spawn) {
    const resident = require("./mac-native-narration").systemNarration();
    if (resident) {
      try {
        return await resident[
          stream && resident.streaming ? "stream" : "synthesize"
        ](spokenText(text, voice?.locale), speechRate(rate), signal, voice);
      } catch (error) {
        // No audio has been played at this boundary. Keep old dylibs and
        // voices absent from AVFoundation usable, without replaying speech.
        signal.throwIfAborted();
        if (voice?.identifier && !voice.cliName) throw error;
      }
    }
  }
  if (voice?.identifier && !voice.cliName)
    throw Error(
      "Selected system voice is unavailable through the native speech engine.",
    );
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "anydive-speech-"));
  try {
    signal.throwIfAborted();
    const output = path.join(directory, "speech.wav");
    await new Promise((resolve, reject) => {
      const child = spawn(
        "/usr/bin/say",
        [
          ...(voice ? ["-v", voice.cliName || voice.name] : []),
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
      else child.stdin.end(spokenText(text, voice?.locale));
    });
    signal.throwIfAborted();
    return { ...decodeWave(await fs.readFile(output)), backend: "system-cli" };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

function synthesizeStream(text, rate, signal, spawn, voice) {
  return synthesize(text, rate, signal, spawn, voice, true);
}

module.exports = {
  spokenSymbols,
  spokenText,
  speechRate,
  chunks,
  takeChunk,
  decodeWave,
  synthesize,
  synthesizeStream,
  parseVoices,
  narrationLanguage,
  selectVoice,
  voiceKey,
  matchesVoice,
  mergeVoices,
  voiceName,
  listVoices,
};
