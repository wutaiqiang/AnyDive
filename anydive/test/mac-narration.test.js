const clauseChunks = Object.freeze({
  firstLimit: 24,
  limit: 48,
  firstWordLimit: 72,
  wordLimit: 120,
});
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const {
  decodeWave,
  speechRate,
  chunks,
  takeChunk,
  synthesize,
  parseVoices,
  narrationLanguage,
  selectVoice,
  listVoices,
  spokenText,
  mergeVoices,
} = require("../app/mac-narration");
const { Narrator } = require("../app/narrator");
const observation = require("../app/runtime-diagnostics");

function wave() {
  const data = Buffer.alloc(44 + 4800);
  data.write("RIFF");
  data.writeUInt32LE(data.length - 8, 4);
  data.write("WAVEfmt ", 8);
  data.writeUInt32LE(16, 16);
  data.writeUInt16LE(1, 20);
  data.writeUInt16LE(1, 22);
  data.writeUInt32LE(24000, 24);
  data.writeUInt32LE(48000, 28);
  data.writeUInt16LE(2, 32);
  data.writeUInt16LE(16, 34);
  data.write("data", 36);
  data.writeUInt32LE(4800, 40);
  data.writeInt16LE(16384, 44);
  data.writeInt16LE(-16384, 46);
  return data;
}
const installedVoices = [
  "Samantha          en_US    # Hello! My name is Samantha.",
  "Eddy (Chinese (China mainland)) zh_CN # 你好！",
  "Tingting          zh_CN    # 你好！我叫婷婷。",
  "Tingting (Enhanced) zh_CN   # 你好！",
  "Meijia            zh_TW    # 你好！",
  "Sinji             zh_HK    # 你好！",
].join("\n");
function fixture(voices = installedVoices) {
  const calls = [];
  const spawn = (file, args) => {
    const child = new EventEmitter();
    const call = { file, args, output: args[args.indexOf("-o") + 1], child };
    calls.push(call);
    child.stdin = new EventEmitter();
    child.kill = () => {
      call.killed = true;
      queueMicrotask(() => child.emit("close", 1));
    };
    if (args[1] === "?") {
      child.stdout = new EventEmitter();
      child.stdout.setEncoding = () => {};
      queueMicrotask(() => {
        child.stdout.emit("data", voices);
        child.emit("close", call.killed ? 1 : 0);
      });
      return child;
    }
    child.stdin.end = (text) => {
      call.text = text;
      fs.writeFileSync(call.output, wave(), { mode: 0o600 });
      queueMicrotask(() => child.emit("close", 0));
    };
    return child;
  };
  return { calls, spawn };
}

test("narration diagnostics follow voice selection, synthesis and actual playback with one speech ID", async (t) => {
  const rows = [];
  observation.configure((event, row) => rows.push({ event, ...row }));
  t.after(() => observation.configure(null));
  const f = fixture();
  const { NarrationPlayback } = require("../app/narration-playback");
  const playback = new NarrationPlayback((value) => {
    if (!value.samples) return;
    queueMicrotask(() => {
      playback.receive({
        id: value.id,
        state: "playing",
        echoControlled: true,
      });
      playback.receive({ id: value.id, state: "ended" });
    });
  });
  const narrator = new Narrator(f.spawn, "darwin", (audio, signal) =>
    playback.play(audio, signal),
  );
  const stream = narrator.sayStream(1, { language: "zh-CN" });
  stream.push("PRIVATE_TEXT 第一段结束。第二段继续。");
  await stream.end();
  assert(
    rows.some(
      (r) => r.audioPhase === "voice-selection" && r.state === "completed",
    ),
  );
  assert(
    rows.some((r) => r.audioPhase === "synthesis" && r.state === "completed"),
  );
  assert(
    rows.some((r) => r.event === "voice-playback" && r.state === "playing"),
  );
  assert.equal(rows.at(-1).state, "completed");
  assert.equal(new Set(rows.map((r) => r.speechId)).size, 1);
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE_TEXT|Tingting|samples/);
});

test("a missing voice is recorded before a streaming producer calls end", async (t) => {
  const rows = [];
  observation.configure((event, row) => rows.push({ event, ...row }));
  t.after(() => observation.configure(null));
  const f = fixture("");
  const narrator = new Narrator(f.spawn, "darwin", () => {
    throw Error("must not play");
  });
  const stream = narrator.sayStream(1, { language: "zh-CN" });
  stream.push("这是一段足够合成的完整句子。");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rows.at(-1).state, "failed");
  assert.equal(rows.at(-1).reason, "voice-missing");
  await assert.rejects(stream.end(), /No installed system voice/);
  assert.equal(rows.filter((r) => r.state === "failed").length, 1);
});

test("Mac system synthesis produces private PCM audio at the selected rate without putting words in argv", async () => {
  const f = fixture();
  const text = "你好 ' \" & [[slnc 3000]] test";
  const audio = await synthesize(
    text,
    1.5,
    new AbortController().signal,
    f.spawn,
    { name: "Tingting (Enhanced)", locale: "zh-CN" },
  );
  assert.equal(audio.sampleRate, 24000);
  assert.equal(audio.samples[0], 0.5);
  assert.equal(audio.samples[1], -0.5);
  assert.equal(f.calls[0].file, "/usr/bin/say");
  assert.equal(f.calls[0].args.at(-1), "263");
  assert.deepEqual(f.calls[0].args.slice(0, 2), ["-v", "Tingting (Enhanced)"]);
  assert(!f.calls[0].args.join(" ").includes("你好"));
  assert(!f.calls[0].text.includes("[["));
  assert.equal(fs.existsSync(f.calls[0].output), false);
});

test("invalid system audio and invalid speed preferences cannot reach playback", () => {
  assert.throws(() => decodeWave(Buffer.alloc(44)), /Invalid/);
  const invalid = wave();
  invalid.writeUInt32LE(900000, 40);
  assert.throws(() => decodeWave(invalid), /Invalid/);
  assert.equal(speechRate(undefined), 1.25);
  assert.equal(speechRate(NaN), 1.25);
  assert.equal(speechRate(99), 2);
  assert.equal(speechRate(-1), 0.75);
});

test("speaking during system narration aborts playback and all prefetched sentences", async () => {
  const f = fixture();
  let played;
  const started = new Promise((resolve) => {
    played = resolve;
  });
  let count = 0;
  const narrator = new Narrator(
    f.spawn,
    "darwin",
    (audio, signal) =>
      new Promise((resolve, reject) => {
        count++;
        played();
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const reading = narrator.say("第一段。".repeat(60), 1.25);
  await started;
  assert.equal(narrator.speaking, true);
  assert.equal(narrator.blocksMicrophone, false);
  narrator.stop();
  await reading;
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(count, 1);
  assert.equal(narrator.speaking, false);
  assert(
    f.calls
      .filter((call) => call.args.includes("-o"))
      .every((call) => !fs.existsSync(call.output)),
  );
});

test("voice discovery parses names with spaces and language labels without reading sample text", async () => {
  const f = fixture();
  const voices = await listVoices(new AbortController().signal, f.spawn);
  assert.equal(voices.length, 6);
  assert.deepEqual(voices[1], {
    name: "Eddy (Chinese (China mainland))",
    locale: "zh-CN",
  });
  assert.deepEqual(voices[3], { name: "Tingting (Enhanced)", locale: "zh-CN" });
  assert.deepEqual(f.calls[0].args, ["-v", "?"]);
  assert.equal(f.calls[0].text, undefined);
});

test("Chinese narration chooses an installed Mandarin voice even when macOS defaults to English", () => {
  const voices = parseVoices(installedVoices);
  assert.equal(
    narrationLanguage("这位作者的论文可以按 Year 筛选，你想选哪种？", "en-US"),
    "zh-CN",
  );
  assert.equal(selectVoice(voices, "zh-CN").name, "Tingting (Enhanced)");
  assert.equal(selectVoice(voices, "zh-TW").name, "Meijia");
  assert.equal(selectVoice(voices, "zh-HK").name, "Sinji");
  assert.equal(narrationLanguage("你想用哪種方式？", "zh-TW"), "zh-TW");
  assert.equal(
    narrationLanguage("Which papers should I open?", "zh-CN"),
    "en-US",
  );
  assert.equal(narrationLanguage("論文を開きますか？", "zh-CN"), "ja-JP");
  assert.equal(narrationLanguage("논문을 열까요？", "zh-CN"), "ko-KR");
  assert.equal(selectVoice(voices, "en-US").name, "Samantha");
  assert.equal(
    selectVoice(
      voices.filter((v) => ["en-US", "zh-HK"].includes(v.locale)),
      "zh-CN",
    ),
    undefined,
  );
});

test("selected installed voice is honored only for a compatible reply language", async () => {
  const voices = parseVoices(installedVoices);
  assert.equal(selectVoice(voices, "zh-CN", "Tingting").name, "Tingting");
  assert.equal(
    selectVoice(voices, "zh-CN", "Samantha").name,
    "Tingting (Enhanced)",
  );
  assert.equal(
    selectVoice(voices, "zh-CN", "Sinji").name,
    "Tingting (Enhanced)",
  );
  assert.equal(
    selectVoice(voices, "zh-CN", "removed voice").name,
    "Tingting (Enhanced)",
  );
  assert.equal(require("../app/mac-narration").voiceName("evil\nvoice"), "");
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", async () => {});
  narrator.voicePreference = () => "Tingting";
  await narrator.say("你好，我们开始。", 1);
  assert.equal(f.calls.at(-1).args[1], "Tingting");
  const streamed = narrator.sayStream(1);
  streamed.push("好的。后面我们再继续。");
  await streamed.end();
  assert.equal(f.calls.at(-1).args[1], "Tingting");
});

test("warm-up and voice selection share one discovery without sharing cancellation", async () => {
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", async () => {});
  const controller = new AbortController();
  const warm = narrator.availableVoices();
  const cancelled = narrator.availableVoices(controller.signal);
  controller.abort();
  await assert.rejects(cancelled);
  assert.equal((await warm).length, 6);
  assert.equal(f.calls.length, 1);
});

test("a complete short Chinese opening sentence can stream without waiting for a longer block", () => {
  assert.deepEqual(takeChunk("好的。", true, false), {
    chunk: "好的。",
    rest: "",
  });
  assert.equal(takeChunk("你好", true, false), null);
});

test("long mixed replies keep one Chinese voice across chunks and refresh voice discovery", async () => {
  const f = fixture();
  const reports = [];
  const narrator = new Narrator(f.spawn, "darwin", async () => {});
  await narrator.say("你想用哪种方式？" + "English title. ".repeat(30), 1.25, {
    language: "en-US",
    onVoice: (value) => reports.push(value),
  });
  const synthesized = f.calls.filter((call) => call.args.includes("-o"));
  assert(synthesized.length > 1);
  assert(synthesized.every((call) => call.args[1] === "Tingting (Enhanced)"));
  assert.deepEqual(reports, [{ locale: "zh-CN", supported: true }]);
  await narrator.say("What next?", 1.25, { language: "zh-CN" });
  assert.equal(f.calls.filter((call) => call.args[1] === "?").length, 1);
  assert.equal(f.calls.at(-1).args[1], "Samantha");
  narrator.voicesAt = 0;
  await narrator.say("现在继续。", 1.25);
  assert.equal(f.calls.filter((call) => call.args[1] === "?").length, 2);
});

test("missing Chinese voice never falls back to English and can be retried after installing it", async () => {
  const f = fixture("Samantha en_US # Hello.");
  const narrator = new Narrator(f.spawn, "darwin", assert.fail);
  const reports = [];
  await assert.rejects(
    narrator.say("你好。", 1.25, { onVoice: (value) => reports.push(value) }),
    {
      code: "SPEECH_VOICE_MISSING",
      locale: "zh-CN",
    },
  );
  assert.deepEqual(reports, [{ locale: "zh-CN", supported: false }]);
  assert.equal(narrator.speaking, false);
  assert.equal(f.calls.length, 1);
  narrator.spawn = fixture().spawn;
  let played = false;
  narrator.playback = async () => {
    played = true;
  };
  await narrator.say("你好。", 1.25);
  assert(played);
});

test("interrupting while voices are being discovered cannot start stale playback", async () => {
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", assert.fail);
  const reading = narrator.say("请选 A 或 B。", 1.25);
  narrator.stop();
  await reading;
  assert.equal(f.calls.length, 1);
  assert.equal(
    f.calls[0].killed,
    undefined,
    "shared discovery survives a cancelled speaker",
  );
  assert.equal(narrator.speaking, false);
  assert.equal((await narrator.availableVoices()).length, 6);
  assert.equal(f.calls.length, 1, "warm-up result is reused");
});

test("system narration starts with a short opening chunk and bounds later chunks", () => {
  const text =
    "邵文琪目前的任教城市是上海。" +
    "这段说明会分成多段朗读，后面还有补充内容。".repeat(15) +
    "最后一句。";
  const parts = chunks(text);
  assert(parts.length > 2);
  assert(parts[0].length <= 100);
  assert(parts.every((part) => part.length > 0 && part.length <= 180));
  assert.equal(parts.join(""), text);
  const long = "长".repeat(250) + "。尾巴。";
  const split = chunks(long);
  assert.equal(split[0].length, 100);
  assert(split.every((part) => part.length <= 180));
  assert.equal(split.join(""), long);
});

test("streamed chunks flush on the first sentence and ignore decimals or domains", () => {
  assert.equal(takeChunk("She works at example.com", true, false), null);
  assert.deepEqual(takeChunk("3.14 is pi. Next", true, false), {
    chunk: "3.14 is pi.",
    rest: " Next",
  });
  assert.deepEqual(takeChunk("邵文琪目前在上海。她在上海任教", true, false), {
    chunk: "邵文琪目前在上海。",
    rest: "她在上海任教",
  });
});

test("streaming narration starts speaking before the full answer arrives", async () => {
  const f = fixture();
  const played = [];
  let firstPlayed;
  const started = new Promise((resolve) => (firstPlayed = resolve));
  const narrator = new Narrator(f.spawn, "darwin", async (audio) => {
    played.push(audio.samples.length);
    firstPlayed();
    await new Promise((resolve) => setTimeout(resolve, 5));
  });
  const stream = narrator.sayStream(1.25, { language: "zh-CN" });
  stream.push("邵文琪目前");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    f.calls.filter((call) => call.args.includes("-o")).length,
    0,
    "a partial phrase waits for a sentence boundary",
  );
  stream.push("邵文琪目前在上海。");
  await started;
  const synthesized = () =>
    f.calls.filter((call) => call.args.includes("-o")).map((call) => call.text);
  assert.deepEqual(synthesized(), ["邵文琪目前在上海。"]);
  stream.push("邵文琪目前在上海。她在上海任教。");
  await stream.end();
  assert.deepEqual(synthesized(), ["邵文琪目前在上海。", "她在上海任教。"]);
  assert.equal(played.length, 2);
  assert.equal(narrator.speaking, false);
});

test("stopping a streamed narration aborts pending synthesis and playback", async () => {
  const f = fixture();
  const narrator = new Narrator(
    f.spawn,
    "darwin",
    (audio, signal) =>
      new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const stream = narrator.sayStream(1.25, { language: "zh-CN" });
  stream.push("第一句话已经准备好了。");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(narrator.speaking, true);
  narrator.stop();
  await stream.end();
  assert.equal(narrator.speaking, false);
});

test("voice discovery stays cached and survives a transient refresh failure", async () => {
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", async () => {});
  await narrator.say("你好。", 1.25);
  assert.equal(f.calls.filter((call) => call.args[1] === "?").length, 1);
  narrator.voicesAt = Date.now() - 5 * 60 * 1000;
  await narrator.say("现在继续。", 1.25);
  assert.equal(f.calls.filter((call) => call.args[1] === "?").length, 1);
  narrator.voicesAt = Date.now() - 11 * 60 * 1000;
  const inner = narrator.spawn;
  narrator.spawn = (file, args) => {
    if (args[1] !== "?") return inner(file, args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.kill = () => {};
    queueMicrotask(() => child.emit("error", Error("discovery failed")));
    return child;
  };
  await narrator.say("还能继续吗？", 1.25);
  assert.equal(narrator.voices.length, 6);
  assert(narrator.voicesAt > Date.now() - 5000);
});

test("a failed system synthesis is retried once", async () => {
  const f = fixture();
  let failures = 1;
  const narrator = new Narrator(
    (file, args) => {
      if (args.includes("-o") && failures > 0) {
        failures--;
        const child = new EventEmitter();
        child.stdin = new EventEmitter();
        child.stdin.end = () => queueMicrotask(() => child.emit("close", 1));
        child.kill = () => {};
        return child;
      }
      return f.spawn(file, args);
    },
    "darwin",
    async () => {},
  );
  await narrator.say("你好。", 1.25);
  assert.equal(failures, 0);
  assert.equal(f.calls.filter((call) => call.args.includes("-o")).length, 1);
});

test("local TTS speaks minus symbols without rewriting paths, dates or prose ranges", () => {
  const { spokenSymbols } = require("../app/mac-narration");
  for (const [text, expected] of [
    ["-", "减号"],
    ["−", "减号"],
    ["「-」表示减号", "「减号」表示减号"],
    ["3-5=-2", "3减5=负2"],
    ["-12", "负12"],
  ])
    assert.equal(spokenSymbols(text, "zh-CN"), expected);
  assert.equal(spokenSymbols("-", "en-US"), "minus");
  assert.equal(spokenSymbols("3 − 2", "en-US"), "3  minus  2");
  for (const text of [
    "- 第一项",
    "2026-12-25",
    "大概 3-5 分钟",
    "foo-bar/path",
    "运行 --help",
  ])
    assert.equal(spokenSymbols(text, "zh-CN"), text);
});
test("minus normalization is applied to say stdin, not the display text", async () => {
  const f = fixture();
  const text = "「-」";
  await synthesize(text, 1, new AbortController().signal, f.spawn, {
    name: "Tingting",
    locale: "zh-CN",
  });
  assert.equal(f.calls[0].text, "「减号」");
  assert.equal(text, "「-」");
});

test("system narration uses resident PCM without a CLI child, but falls back before playback if unavailable", async (t) => {
  const native = require("../app/mac-native-narration");
  const childProcess = require("node:child_process");
  const originalNative = native.systemNarration,
    originalSpawn = childProcess.spawn;
  t.after(() => {
    native.systemNarration = originalNative;
    childProcess.spawn = originalSpawn;
  });
  const pcm = {
    samples: new Float32Array([0, 0.2]),
    sampleRate: 24000,
    backend: "system-resident",
  };
  native.systemNarration = () => ({
    synthesize: async (_text, _rate, signal) => {
      signal.throwIfAborted();
      return pcm;
    },
  });
  childProcess.spawn = assert.fail;
  assert.equal(
    await synthesize(
      "你好",
      1,
      new AbortController().signal,
      childProcess.spawn,
      { name: "fixture", locale: "zh-CN" },
    ),
    pcm,
  );
  const f = fixture();
  childProcess.spawn = f.spawn;
  native.systemNarration = () => ({
    synthesize: async () => {
      throw Error("older voice");
    },
  });
  const audio = await synthesize(
    "你好",
    1,
    new AbortController().signal,
    childProcess.spawn,
    { name: "fixture", locale: "zh-CN" },
  );
  assert.equal(audio.backend, "system-cli");
  assert.equal(f.calls.length, 1);
  const controller = new AbortController();
  native.systemNarration = () => ({
    synthesize: async () => {
      controller.abort();
      throw controller.signal.reason;
    },
  });
  await assert.rejects(
    synthesize("旧回复", 1, controller.signal, childProcess.spawn),
    { name: "AbortError" },
  );
  assert.equal(
    f.calls.length,
    1,
    "cancel must never fall back and speak again",
  );
});

test("spoken layout removes soft wrapping, not punctuation, word spacing, signs or source text", () => {
  const raw =
    "你好\r\n  世界。\n\nHello\n world!\u2028  下一项：\n- 第一项\n- 第二项\n「-」表示减号。";
  assert.equal(
    spokenText(raw, "zh-CN"),
    "你好世界。 Hello world! 下一项： - 第一项 - 第二项 「减号」表示减号。",
  );
  assert.match(raw, /\r\n/);
  for (const nl of ["\n", "\r\n", "\r", "\u2028"]) {
    assert.equal(takeChunk(`Hello${nl} world`, true, false), null);
    assert.equal(chunks(`Hello${nl} world.`).length, 1);
    assert.equal(
      takeChunk(`Hello there${nl}${nl}world`, true, false)?.chunk,
      "Hello there",
    );
  }
  assert.equal(
    spokenText("2026-12-27\nfoo-bar/path\n--help\n大概 3-5 分钟"),
    "2026-12-27 foo-bar/path --help 大概 3-5 分钟",
  );
});

test("An optional chunk policy uses bounded early clauses without waiting for a complete long reply", () => {
  const text = "这是没有标点的较长中文回答".repeat(3);
  const first = takeChunk(text, true, false, clauseChunks);
  assert.equal(first.chunk.length, clauseChunks.firstLimit);
  assert.equal(first.chunk + first.rest, text);
  assert.equal(
    takeChunk("今天可以先检查这里，然后再继续操作", true, false, clauseChunks)
      .chunk,
    "今天可以先检查这里，",
  );
  const parts = chunks(text.repeat(4), clauseChunks);
  assert.equal(parts.join(""), text.repeat(4));
  assert(parts.slice(1).every((v) => v.length <= clauseChunks.limit));
  const english =
    "This is a long sentence with enough separate words to reach the chunk limit without cutting any English words in half.";
  assert.equal(
    takeChunk(english, true, false, clauseChunks).chunk,
    "This is a long sentence with enough separate words to reach the chunk",
  );
  assert.equal(
    takeChunk("It costs about 123,456.00 dollars.", true, true, clauseChunks)
      .chunk,
    "It costs about 123,456.00 dollars.",
  );
  const unicode = chunks("中".repeat(23) + "😀" + "文".repeat(80));
  assert(
    unicode.every(
      (v) => !/[\uD800-\uDBFF]$/u.test(v) && !/^[\uDC00-\uDFFF]/u.test(v),
    ),
  );
});

test("complete and streamed local speech normalize only the spoken copy and keep raw caption cursors", async () => {
  for (const streamed of [false, true]) {
    const raw =
      "第一行\n第二行。\nEnglish words\r\ncontinue.\n\n这是最后一句。";
    const spoken = [],
      played = [];
    const narrator = new Narrator(assert.fail, "darwin", async (audio) =>
      played.push(audio.captionEnd),
    );
    const engine = {
      voice: "zf_001",
      chunkPolicy: clauseChunks,
      voices: async () => [{ name: "zf_001", locale: "zh-CN" }],
      synthesize: async (text) => {
        spoken.push(text);
        return { samples: new Float32Array([0]), sampleRate: 24000 };
      },
    };
    narrator.enginePreference = () => engine;
    if (streamed) {
      const stream = narrator.sayStream(1);
      stream.push(raw);
      await stream.end();
    } else await narrator.say(raw, 1);
    const expectedEnds = [];
    let rest = raw,
      first = true;
    while (rest) {
      const next = takeChunk(rest, first, true, clauseChunks);
      rest = next.rest;
      if (next.chunk) expectedEnds.push(raw.length - rest.length);
      first = false;
    }
    // A final punctuation chunk may consume following layout whitespace.
    assert.equal(played.at(-1), raw.length);
    assert(
      played.every((v, i) => v >= (played[i - 1] || 0) && v <= raw.length),
    );
    if (streamed) assert.deepEqual(played, expectedEnds);
    assert(spoken.every((v) => !/[\r\n]/u.test(v)));
    assert.equal(spoken[0], "第一行第二行。");
    assert.match(raw, /第一行\n第二行/);
  }
});

test("A short first clause reaches playback while the producer is still sending, with no timer delay", async () => {
  let started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const spoken = [];
  const playback = async () => started();
  const narrator = new Narrator(assert.fail, "darwin", playback);
  narrator.enginePreference = () => ({
    voice: "zf_001",
    chunkPolicy: clauseChunks,
    voices: async () => [{ name: "zf_001", locale: "zh-CN" }],
    synthesize: async (text) => {
      spoken.push(text);
      return { samples: new Float32Array([0]), sampleRate: 24000 };
    },
  });
  const stream = narrator.sayStream(1);
  const clause = "今天可以先检查这里，然后再继续操作";
  stream.push(clause);
  await ready;
  assert.deepEqual(spoken, ["今天可以先检查这里，"]);
  stream.push(clause + "。下一步再打开网页。");
  await stream.end();
  assert.equal(spoken.join(""), clause + "。下一步再打开网页。");
});

test("native voice IDs distinguish duplicate names; legacy names and CLI-only voices remain usable", async () => {
  const native = [
    {
      identifier: "com.apple.voice.one",
      name: "Voice",
      locale: "zh-CN",
      quality: 2,
    },
    {
      identifier: "com.apple.voice.two",
      name: "Voice",
      locale: "zh-CN",
      quality: 2,
    },
    {
      identifier: "com.apple.voice.tingting",
      name: "Tingting",
      locale: "zh-CN",
      quality: 2,
    },
  ];
  const voices = mergeVoices(native, [
    { name: "Voice (Enhanced)", locale: "zh-CN" },
    { name: "Tingting (Enhanced)", locale: "zh-CN" },
    { name: "CLI only", locale: "en-US" },
  ]);
  assert.equal(voices.length, 5);
  assert.equal(
    selectVoice(voices, "zh-CN", native[1].identifier).identifier,
    native[1].identifier,
  );
  assert.equal(
    voices[1].cliName,
    undefined,
    "ambiguous alias must not silently choose another speaker",
  );
  assert.equal(
    selectVoice(voices, "zh-CN", "Tingting (Enhanced)").identifier,
    native[2].identifier,
  );
  assert.equal(voices[2].cliName, "Tingting (Enhanced)");
  const f = fixture();
  const merged = await listVoices(new AbortController().signal, f.spawn, {
    voices: () => native,
  });
  assert.equal(
    merged.filter((v) => v.name === "Tingting (Enhanced)").length,
    1,
  );
  assert.equal(
    merged.find((v) => v.identifier === native[1].identifier).name,
    "Voice (Enhanced)",
  );
  const old = await listVoices(new AbortController().signal, f.spawn, {});
  assert.equal(old.length, 6);
  const broken = await listVoices(new AbortController().signal, f.spawn, {
    voices: () => {
      throw Error("invalid");
    },
  });
  assert.deepEqual(broken, old);
});

test("native catalog survives CLI discovery failure but respects cancellation", async () => {
  const voices = [
    { identifier: "native.one", name: "Voice", locale: "zh-CN", quality: 1 },
  ];
  const broken = () => {
    throw Error("CLI unavailable");
  };
  assert.equal(
    (
      await listVoices(new AbortController().signal, broken, {
        voices: () => voices,
      })
    )[0].identifier,
    "native.one",
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    listVoices(controller.signal, broken, { voices: () => voices }),
    { name: "AbortError" },
  );
});

test("a native-only voice cannot silently fall back to say by its display name", async (t) => {
  const native = require("../app/mac-native-narration"),
    cp = require("node:child_process");
  const previous = native.systemNarration,
    spawn = cp.spawn;
  t.after(() => {
    native.systemNarration = previous;
    cp.spawn = spawn;
  });
  const f = fixture();
  cp.spawn = f.spawn;
  native.systemNarration = () => ({
    synthesize: async () => {
      throw Error("native-only unavailable");
    },
  });
  const voice = {
    identifier: "com.apple.voice.unique",
    name: "Voice",
    locale: "zh-CN",
  };
  await assert.rejects(
    synthesize("你好", 1, new AbortController().signal, cp.spawn, voice),
    /native-only unavailable/,
  );
  assert.equal(f.calls.length, 0);
  await synthesize("你好", 1, new AbortController().signal, cp.spawn, {
    ...voice,
    cliName: "CLI Alias",
  });
  assert.equal(f.calls[0].args[1], "CLI Alias");
  native.systemNarration = () => null;
  await assert.rejects(
    synthesize("你好", 1, new AbortController().signal, cp.spawn, voice),
    /native speech engine/,
  );
  assert.equal(f.calls.length, 1);
});

test("Automatic keeps a CLI-compatible voice when new native-only premium voices appear", () => {
  const voices = mergeVoices(
    [
      {
        identifier: "native.premium",
        name: "Siri voice",
        locale: "zh-CN",
        quality: 3,
      },
      {
        identifier: "native.tingting",
        name: "Tingting",
        locale: "zh-CN",
        quality: 2,
      },
    ],
    [{ name: "Tingting (Enhanced)", locale: "zh-CN" }],
  );
  assert.equal(selectVoice(voices, "zh-CN").identifier, "native.tingting");
  assert.equal(
    selectVoice(voices, "zh-CN", "native.premium").identifier,
    "native.premium",
  );
  assert.equal(
    selectVoice(voices.slice(0, 1), "zh-CN").identifier,
    "native.premium",
  );
});

test("native reading preserves text beyond the old 3000-character cutoff in complete and streamed replies", async () => {
  const text = "这是一篇用户要求从头念到尾的新闻。".repeat(180) + "全文末句。";
  assert(text.length > 3000);
  for (const streamed of [false, true]) {
    const f = fixture();
    const narrator = new Narrator(f.spawn, "darwin", async () => {});
    if (streamed) {
      const stream = narrator.sayStream(1, { language: "zh-CN" });
      stream.push(text);
      await stream.end();
    } else await narrator.say(text, 1, { language: "zh-CN" });
    const delivered = f.calls
      .filter((row) => row.text)
      .map((row) => row.text)
      .join("");
    assert.equal(delivered.replace(/\s/g, ""), text.replace(/\s/g, ""));
  }
});

test("English reply selects an English system voice even with a Chinese input locale", async () => {
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", async () => {});
  await narrator.say("See you tomorrow.", 1, { language: "zh-CN" });
  const synthesis = f.calls.find((row) => row.text);
  assert.equal(synthesis.args[synthesis.args.indexOf("-v") + 1], "Samantha");
  assert.equal(synthesis.text, "See you tomorrow.");
});

test("partial decimal endings wait for the next delta rather than speaking two unrelated numbers", () => {
  assert.equal(takeChunk("现在是 1.", true, false), null);
  assert.equal(takeChunk("现在是 1.7 乘 3.", true, false), null);
  assert.equal(
    takeChunk("现在是 1.7 乘 3.8，答案是 6.46。", true, false).chunk,
    "现在是 1.7 乘 3.8，答案是 6.46。",
  );
  assert.equal(
    takeChunk("The answer is 6.", true, true).chunk,
    "The answer is 6.",
  );
});

test("stream diagnostics account for final text and every synthesis range without logging reply contents", async (t) => {
  const rows = [];
  observation.configure((event, row) => rows.push({ event, ...row }));
  t.after(() => observation.configure(null));
  const f = fixture();
  const narrator = new Narrator(f.spawn, "darwin", async (audio) =>
    audio.onProgress?.(audio.captionEnd),
  );
  const stream = narrator.sayStream(1, { language: "zh-CN" });
  const text = "第一句。第二句没有标点";
  stream.push(text);
  await stream.end();
  const parts = rows.filter(
    (r) => r.audioPhase === "synthesis" && r.state === "started",
  );
  assert.equal(parts.length, 2);
  assert.equal(parts[0].textStart, 0);
  assert.equal(parts[0].textEnd, parts[1].textStart);
  assert.equal(parts[1].textEnd, text.length);
  const end = rows.at(-1);
  assert.equal(end.textLength, text.length);
  assert.equal(end.scheduledTextEnd, text.length);
  assert.equal(end.captionTextEnd, text.length);
  assert.doesNotMatch(JSON.stringify(rows), /第一句|第二句/);
});
