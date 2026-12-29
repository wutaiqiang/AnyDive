const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { Questions } = require("../app/questions");
const { SpeechTurn } = require("../app/speech-turn");
const { ReplyCaptionStream } = require("../app/reply-caption-stream");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");

function fixture() {
  let finish;
  const spoken = [];
  const narrator = {
    say(text) {
      spoken.push(text);
      return new Promise((resolve) => {
        finish = resolve;
      });
    },
    stop() {
      finish?.();
    },
  };
  const captions = new ReplyCaptionStream({ show() {}, clear() {} });
  const context = vm.createContext({
    supportsPilot: true,
    config: { speakReplies: true },
    performance,
    questionId: 1,
    questions: new Questions(() => {}),
    speechTurn: new SpeechTurn(narrator, { stop() {} }, () => {}),
    captionStream: () => captions,
    replyCaptionStream: captions,
    replyGeneration: 0,
    recordSpeechOmission() {},
    cancelReplyStream() {},
    clearCaptionSpeech() {},
    diagnose() {},
    diagnosticError: assert.fail,
    ui() {},
    tr: (s) => s,
  });
  for (const [start, end] of [
    ["function readReply(", "async function prepareScreenSnapshot("],
    ["async function askUser(", "async function answerQuestion("],
  ])
    vm.runInContext(
      source.slice(source.indexOf(start), source.indexOf(end)),
      context,
    );
  return { context, spoken, captions };
}

test("actual main question narration retires on answer without suppressing the following result", async () => {
  const { context: c, spoken, captions } = fixture();
  const answer = c.askUser(
    { question: "选哪里？", options: [] },
    new AbortController().signal,
  );
  const token = captions.token;
  assert.equal(c.speechTurn.speaking, true);
  c.questions.answer("下载");
  assert.equal(token.signal.aborted, true);
  assert.equal(c.speechTurn.speaking, false);
  assert.equal(captions.token, null);
  assert.equal(await answer, "下载");
  c.readReply("已完成。");
  c.readReply("迟到的旧问题", { signal: token.signal });
  assert.deepEqual(spoken, ["选哪里？", "已完成。"]);
  assert.equal(c.speechTurn.speaking, true);
  c.speechTurn.stop();
});

test("a rejected overlapping question cannot narrate or retire the current one", async () => {
  const { context: c, spoken } = fixture();
  const first = c.askUser(
    { question: "选哪里？", options: [] },
    new AbortController().signal,
  );
  await assert.rejects(
    c.askUser(
      { question: "错误的第二问？", options: [] },
      new AbortController().signal,
    ),
    /already pending/,
  );
  assert.deepEqual(spoken, ["选哪里？"]);
  assert.equal(c.speechTurn.speaking, true);
  c.questions.cancel();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(c.speechTurn.speaking, false);
});
