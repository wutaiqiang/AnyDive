const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { replyKind, spokenReply } = require("../app/interaction");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");

function fixture(callMode, supportsPilot) {
  const visible = [],
    spoken = [],
    streamed = [],
    reports = [],
    omitted = [],
    cancelled = [];
  const client = {};
  const c = vm.createContext({
    client,
    live: client,
    callMode,
    supportsPilot,
    replyKind,
    spokenReply,
    performance,
    taskStartedAt: performance.now(),
    provider: () => "fixture",
    visualInput: () => "screen",
    previewing: () => false,
    diagnose: (event, row) => reports.push({ event, ...row }),
    finish: (text) => visible.push(text),
    recordSpeechOmission: (reason) => omitted.push(reason),
    cancelReplyStream: () => cancelled.push(true),
    finishReplyStream: (...args) => streamed.push(args),
    readReply: (text) => spoken.push(text),
    voice: true,
    dictation: {},
    config: { speakReplies: true },
    narrator: {
      say: async (text) => {
        spoken.push(text);
      },
    },
  });
  const start = source.indexOf("    done(message, details) {");
  const end = source.indexOf("\n    preview:", start);
  assert(start >= 0 && end > start);
  vm.runInContext(
    "globalThis.callbacks = {" + source.slice(start, end) + "};",
    c,
  );
  return { c, visible, spoken, streamed, reports, omitted, cancelled };
}

test("actual main done keeps internal pause visible and logged but silent on every speech path", () => {
  const message = "尚未确认上一步的结果";
  for (const callMode of [false, true])
    for (const supportsPilot of [false, true])
      for (const streamed of [false, true]) {
        const f = fixture(callMode, supportsPilot);
        f.c.callbacks.done(message, {
          kind: "status",
          state: "paused",
          streamed,
        });
        assert.deepEqual(f.visible, [message]);
        assert.deepEqual(f.spoken, []);
        assert.deepEqual(f.streamed, []);
        assert.deepEqual(f.omitted, ["internal-status"]);
        assert.equal(f.cancelled.length, 1);
        assert.equal(f.reports[0].state, "paused");
        assert.equal(f.reports[0].replyKind, "status");
        assert.equal(f.c.config.speakReplies, true);
        // A deliberate read-aloud answer with identical wording is valid.
        f.c.callbacks.done(message, { kind: "answer" });
        assert.deepEqual(
          f.spoken,
          [message],
          "not a text blacklist or persistent mute",
        );
      }
});

test("actual main done ignores obsolete clients and still closes ordinary streamed answers with their token", () => {
  const f = fixture(true, true);
  const token = {};
  f.c.callbacks.done("普通回答", {
    kind: "answer",
    streamed: true,
    replyToken: token,
  });
  assert.equal(f.streamed[0][1], token);
  f.c.live = {};
  f.c.callbacks.done("旧任务暂停", { kind: "status", state: "paused" });
  assert.deepEqual(f.visible, ["普通回答"]);
  assert.deepEqual(f.cancelled, []);
});
