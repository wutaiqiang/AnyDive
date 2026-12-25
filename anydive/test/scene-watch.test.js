const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { SceneWatch, command, parse } = require("../app/scene-watch");
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
function fixture(t, options = {}) {
  let now = 0,
    sequence = 0;
  const outputs = [],
    ends = [],
    requests = [];
  const watch = new SceneWatch({
    clock: () => now,
    intervalMs: 0,
    result: (text) => outputs.push(text),
    ended: (reason) => ends.push(reason),
    detect: async (route, frame, objective) => {
      requests.push({ route, frame, objective });
      return { phase: "event", key: "rock-paper", message: "右手赢了。" };
    },
    ...options,
  });
  t.after(() => watch.stop());
  watch.start("两只手玩石头剪刀布，每轮告诉我谁赢。", {});
  return {
    watch,
    outputs,
    ends,
    requests,
    frame: () => ({
      sequence: ++sequence,
      at: now,
      url: "data:image/jpeg;base64,AA==",
    }),
    advance: (ms) => (now += ms),
  };
}
test("only an explicit finite observation command starts a job, not ordinary questions/image content", () => {
  assert.equal(command("现在谁赢了"), null);
  assert.equal(command("我想知道持续观察是什么"), null);
  assert.deepEqual(command("持续观察：每轮判断哪只手赢了"), {
    action: "start",
    objective: "每轮判断哪只手赢了",
  });
  assert.deepEqual(command("停止持续观察"), { action: "stop" });
  assert.throws(() => parse({ tool_calls: [{}], content: "{}" }));
  assert.throws(() =>
    parse({ content: '{"phase":"click","key":"x","message":"ok"}' }),
  );
});
test("new frames progress without speech, two confirmations, duplicate event suppressed until neutral reset", async (t) => {
  const f = fixture(t);
  await f.watch.offer(f.frame(), {});
  f.advance(900);
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
  f.advance(900);
  await f.watch.offer(f.frame(), {});
  assert.equal(f.outputs.length, 1);
  const original = f.watch.detect;
  f.watch.detect = async () => ({ phase: "waiting", key: "", message: "" });
  for (let i = 0; i < 2; i++) {
    f.advance(900);
    await f.watch.offer(f.frame(), {});
  }
  f.watch.detect = original;
  for (let i = 0; i < 2; i++) {
    f.advance(900);
    await f.watch.offer(f.frame(), {});
  }
  assert.equal(f.outputs.length, 2);
});
test("no backlog: in-flight, duplicate frame and stale frame cannot launch more work", async (t) => {
  const pending = deferred();
  const f = fixture(t, { detect: () => pending.promise });
  const frame = f.frame();
  const old = f.watch.offer(frame, {});
  assert.equal(await f.watch.offer(f.frame(), {}), false);
  f.watch.stop("new-owner");
  pending.resolve({ phase: "event", key: "x", message: "迟到" });
  await old;
  assert.equal(f.outputs.length, 0);
  f.watch.start("another", {});
  f.watch.detect = async () => ({ phase: "waiting", key: "", message: "" });
  await f.watch.offer(frame, {});
  assert.equal(await f.watch.offer(frame, {}), false);
  f.advance(2000);
  assert.equal(await f.watch.offer(f.frameWithOldTime || frame, {}), false);
});
test("pausing for the owner cancels old evidence; new goal/mode never receives old output", async (t) => {
  const pending = deferred();
  const f = fixture(t, { detect: () => pending.promise });
  const work = f.watch.offer(f.frame(), {});
  f.watch.pause();
  await work;
  f.watch.start("替换", {});
  pending.resolve({ phase: "complete", key: "old", message: "旧结果" });
  await tick();
  assert.equal(f.outputs.length, 0);
});
test("provider failures stop, request/age budgets stop; completion needs stable evidence", async (t) => {
  const f = fixture(t, { requests: 2 });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.ok(f.ends.includes("budget"));
  f.watch.start("again", {});
  f.watch.detect = () => {
    throw Error("provider failure");
  };
  await f.watch.offer(f.frame(), {});
  assert.ok(f.ends.includes("failed"));
  f.watch.start("finish", {});
  f.watch.detect = async () => ({
    phase: "complete",
    key: "done",
    message: "完成",
  });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(f.ends.at(-1), "completed");
});
test("unchanged image rate-limited, busy/mic activity yields, resumed latest frame can continue", async (t) => {
  let ready = false;
  const f = fixture(t, { ready: () => ready });
  assert.equal(await f.watch.offer(f.frame(), {}), false);
  ready = true;
  const signature = Buffer.alloc(256, 128);
  await f.watch.offer({ ...f.frame(), signature }, {});
  f.advance(850);
  // A held settled pose may be confirmed on the next eligible interval; it
  // must not pay the static-scene 2-second throttle before the first verdict.
  assert.equal(await f.watch.offer({ ...f.frame(), signature }, {}), true);
  assert.equal(f.outputs.length, 1);
  f.advance(850);
  assert.equal(await f.watch.offer({ ...f.frame(), signature }, {}), false);
  f.advance(1300);
  ready = false;
  assert.equal(await f.watch.offer({ ...f.frame(), signature }, {}), false);
  ready = true;
  assert.equal(await f.watch.offer({ ...f.frame(), signature }, {}), true);
  assert.equal(f.outputs.length, 1); // Same result is not narrated again.
});
