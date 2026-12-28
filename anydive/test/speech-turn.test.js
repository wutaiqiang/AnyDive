const test = require("node:test");
const assert = require("node:assert/strict");
const { SpeechTurn, speechFeedback } = require("../app/speech-turn");
const { shortcutHint } = require("../app/mac-shortcuts");
const { readOnly } = require("../app/interaction");
function setup() {
  let finish;
  const clock = { now: () => clock.time, time: 0 },
    events = [];
  const narrator = {
    say: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    stop: () => finish?.(),
  };
  const t = new SpeechTurn(
    narrator,
    { stop() {} },
    (s) => events.push(s),
    clock,
  );
  return { t, clock, events, finish: () => finish() };
}
test("Narration survives its own VAD onset, partial and final, but a correction interrupts", async () => {
  const { t, events } = setup();
  const speech = t.say("好的，这篇文章的标题是本地语音识别。");
  assert(t.begin());
  assert.equal(t.caption("好的"), false);
  assert.equal(t.final("好的。"), false);
  assert(t.speaking);
  assert(t.begin());
  assert(t.caption("说标题就行"));
  assert(t.speaking);
  assert(t.final("说标题就行"));
  assert(!t.speaking);
  await speech;
  assert.deepEqual(events, [true, false]);
  assert(readOnly("说标题就行"));
  assert(readOnly("只说标题"));
  assert(!readOnly("点击标题"));
});
test("Delayed echo cannot run, explicit stop and subsequent independent instructions pass", async () => {
  const { t, clock, finish } = setup();
  const speaking = t.say("请打开浏览器。");
  finish();
  await speaking;
  assert(t.begin());
  assert.equal(t.final("打开浏览器"), false);
  assert(t.begin());
  assert(t.final("停"));
  clock.time = 600;
  assert(!t.begin());
  assert(t.final("打开浏览器"));
});
test("a single-syllable stop interrupts narration before the transcript finalizes", async () => {
  const { t, finish } = setup();
  const speaking = t.say("这是一段正在播放的翻译字幕。");
  assert(t.begin());
  assert(t.caption("停"));
  assert(!t.speaking);
  finish();
  await speaking;
});
test("Replacing speech does not let the previous completion clear the new state", async () => {
  const { t, events } = setup();
  const a = t.say("A");
  const b = t.say("B");
  await a;
  assert(t.speaking);
  t.clear();
  await b;
  assert(!t.protected);
  assert.deepEqual(events, [true, false, true, false]);
});

test("answering a question retires pending speech, but old question cancellation cannot stop a new result", async () => {
  const { Questions } = require("../app/questions");
  const q = new Questions(() => {});
  const { t, finish } = setup();
  const first = q.ask({ question: "选哪一个？", options: [] });
  const speech = t.say(
    "选哪一个？",
    1,
    "zh",
    undefined,
    undefined,
    undefined,
    first.speechSignal,
  );
  q.answer("第二个");
  assert.equal(t.speaking, false);
  await Promise.all([speech, first]);
  const result = t.say("已经打开了。");
  await t.say(
    "迟到的旧问题",
    1,
    "zh",
    undefined,
    undefined,
    undefined,
    first.speechSignal,
  );
  assert(
    t.speaking,
    "a retired producer must not stop or replace the new reply",
  );
  const second = q.ask({ question: "要选哪里？", options: [] });
  const old = t.say(
    "要选哪里？",
    1,
    "zh",
    undefined,
    undefined,
    undefined,
    second.speechSignal,
  );
  const latest = t.say("正常完成结果。");
  q.cancel();
  assert(t.speaking, "late question cancellation belongs to its own run only");
  await assert.rejects(second, { name: "AbortError" });
  finish();
  await Promise.all([result, old, latest]);
});

test("streamed narration grows the echo reference and can be interrupted mid-answer", async () => {
  const pushed = [];
  let finish;
  const t = new SpeechTurn(
    {
      sayStream: () => ({
        push: (value) => pushed.push(value),
        end: () => new Promise((resolve) => (finish = resolve)),
        cancel: () => finish?.(),
      }),
      stop: () => finish?.(),
    },
    { stop() {} },
    () => {},
    { now: () => 0 },
  );
  const stream = t.sayStream(1.25, "zh-CN");
  stream.push("邵文琪目前在上海。");
  assert(t.speaking);
  assert(t.begin());
  assert.equal(t.caption("邵文琪"), false, "matches the streamed reply");
  stream.push("邵文琪目前在上海。她在上海任教。");
  assert.equal(t.candidate.reply, "邵文琪目前在上海她在上海任教");
  assert.equal(t.caption("打开浏览器"), true);
  assert(t.speaking, "a partial only dims the reply");
  assert(t.final("打开浏览器"));
  assert(!t.speaking);
  await stream.end("邵文琪目前在上海。她在上海任教。");
  assert.deepEqual(pushed, [
    "邵文琪目前在上海。",
    "邵文琪目前在上海。她在上海任教。",
  ]);
});
test("Mac hints use configured bindings, exclude unrelated settings, skip unknown key codes", () => {
  const keys = {
    64: { enabled: true, value: { parameters: [32, 49, 524288] } },
    60: { enabled: false },
    other: "private",
  };
  const result = shortcutHint(keys, "Command-49", "Ctrl + Space");
  assert.match(result, /Spotlight=alt\+space/);
  assert.match(result, /Raycast=cmd\+space/);
  assert.match(result, /AnyDive=ctrl\+space/);
  assert.doesNotMatch(result, /private/);
  assert.equal(
    shortcutHint(
      { 64: { enabled: true, value: { parameters: [0, 1000, 1] } } },
      "not a key",
    ),
    "",
  );
});

test("backchannels keep narration, but corrections and compound instructions do not", async () => {
  const { t, finish } = setup();
  const spoken = t.say("我会继续解释这幅画面。");
  for (const text of [
    "嗯",
    "对",
    "嗯，是的",
    "对，你继续说",
    "继续说",
    "你继续讲吧",
    "go on",
    "别停",
  ]) {
    assert.equal(speechFeedback(text), true);
    t.begin();
    assert.equal(t.caption(text), false);
    assert.equal(t.final(text), false);
    assert.equal(t.speaking, true);
  }
  for (const text of ["嗯，选第二个", "继续发送", "不对", "停止朗读"])
    assert.equal(speechFeedback(text), false);
  finish();
  await spoken;
});

test("short answers to a pending question are not confused with feedback or echo", async () => {
  const { t } = setup();
  const spoken = t.say("好的，要继续吗？");
  const question = { question: "继续吗？", options: ["好的", "取消"] };
  t.begin();
  assert.equal(t.caption("好的", { question }), true);
  assert.equal(t.speaking, true);
  assert.equal(t.final("好的", { question }), true);
  assert.equal(t.speaking, false);
  await spoken;
});

test("SpeechTurn reports completion separately from a stopped/replaced playback", async () => {
  const { t, finish } = setup();
  const one = t.say("第一段");
  finish();
  assert.deepEqual(await one, { completed: true });
  const two = t.say("第二段");
  t.stop();
  assert.deepEqual(await two, { completed: false });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(
    await t.say(
      "取消",
      1,
      "zh",
      undefined,
      undefined,
      undefined,
      controller.signal,
    ),
    { completed: false },
  );
});
