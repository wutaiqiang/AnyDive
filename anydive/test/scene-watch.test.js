const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { SceneWatch, command, parse } = require("../app/scene-watch");
const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};
test("a resident camera goal survives foreground chat and screen opt-out, but camera closure retires it", async (t) => {
  const { HarnessBus } = require("../app/harness/bus");
  const harness = new HarnessBus();
  const scope = "call:observation:owner";
  harness.beginGoal("judge visible rounds", { scope });
  const token = harness.goalToken(scope);
  const outputs = [];
  let now = 100,
    speaking = true;
  const watch = new SceneWatch({
    harness,
    clock: () => now,
    intervalMs: 0,
    current: () =>
      harness.goalCurrent(scope)?.id === token.goalId &&
      harness.goalCurrent(scope)?.status === "active",
    canPublish: () => !speaking,
    detect: async () => ({
      phase: "event",
      key: "settled-round",
      message: "right hand wins",
    }),
    result: (text) => outputs.push(text),
  });
  t.after(() => watch.stop());
  watch.start("judge visible rounds", { goalToken: token });
  await watch.offer({ url: "one", sequence: 1, at: now }, {});
  const chat = harness.intent("short unrelated conversation", {
    scope: "call:1:owner",
  });
  harness.beginGoal(chat.text, { scope: chat.scope, intent: chat });
  harness.cancel("new-turn", { scope: chat.scope });
  harness.invalidateSource("screen");
  now += 200;
  await watch.offer({ url: "two", sequence: 2, at: now }, {});
  assert.ok(watch.goal);
  assert.deepEqual(outputs, []);
  speaking = false;
  assert.equal(watch.flush(), true);
  assert.deepEqual(outputs, ["right hand wins"]);
  const blocked = deferred();
  watch.detect = () => blocked.promise;
  now += 200;
  const request = watch.offer({ url: "three", sequence: 3, at: now }, {});
  await tick();
  harness.invalidateSource("camera");
  assert.equal(await request, false);
  blocked.resolve({ phase: "event", key: "obsolete", message: "late" });
  await tick();
  assert.deepEqual(outputs, ["right hand wins"]);
});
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

test("resident scene and game observers share the one-second cadence, not the old 350 ms game poll", async (t) => {
  for (const mode of ["scene", "rps"]) {
    let now = 1000,
      requests = 0;
    const watch = new SceneWatch({
      clock: () => now,
      intervalMs: 1000,
      detect: async () => {
        requests++;
        return { phase: "waiting", key: "", message: "", resetConfirmed: true };
      },
    });
    t.after(() => watch.stop());
    watch.start("Observe current conversation", {}, { mode, resident: true });
    assert.equal(watch.interval(), 1000);
    const offer = (sequence) =>
      watch.offer(
        {
          sequence,
          at: now,
          url: "current",
          previous: { sequence: sequence - 1, at: now - 150, url: "previous" },
        },
        {},
      );
    await offer(2);
    now = 1500;
    await offer(4);
    assert.equal(requests, 1);
    assert.equal(watch.queued.frame.sequence, 4);
    now = 1800;
    await offer(6);
    assert.equal(requests, 1);
    assert.equal(
      watch.queued.frame.sequence,
      6,
      "newest frame replaces waiting frame",
    );
    now = 2000;
    await offer(8);
    assert.equal(requests, 2);
  }
});
test("a slow visual request is diagnosed and the next fresh frame can recover without speech", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = deferred(),
    reports = [];
  const f = fixture(t, {
    timeoutMs: 100,
    detect: () => pending.promise,
    report: (state, attempt, fields) =>
      reports.push({ state, attempt, ...fields }),
  });
  const first = f.watch.offer(f.frame(), {});
  await tick();
  f.advance(101);
  t.mock.timers.tick(101);
  assert.equal(await first, false);
  assert.equal(f.watch.snapshot().state, "waiting-model");
  assert(reports.some((r) => r.reason === "scene-timeout" && r.frame === 1));
  pending.resolve({ phase: "event", key: "obsolete", message: "late" });
  f.watch.detect = async () => ({
    phase: "event",
    key: "new-round",
    message: "布赢了。",
  });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["布赢了。"]);
});
test("missing a frame pair is observable without logging each camera frame", async (t) => {
  const reports = [];
  const f = fixture(t, {
    report: (state, attempt, fields) =>
      reports.push({ state, attempt, ...fields }),
  });
  f.watch.start("裁判", {}, { mode: "rps" });
  await f.watch.offer(f.frame(), {});
  f.advance(1100);
  await f.watch.offer(f.frame(), {});
  assert.equal(f.requests.length, 0);
  assert.equal(f.watch.snapshot().state, "waiting-frame-pair");
  assert.equal(
    reports.filter((r) => r.reason === "scene-frame-pair").length,
    1,
  );
});
test("only exact stop bypasses the decision model; starting must preserve semantic feedback and negation", () => {
  assert.equal(command("现在谁赢了"), null);
  assert.equal(command("我想知道持续观察是什么"), null);
  assert.equal(command("持续观察：每轮判断哪只手赢了"), null);
  assert.equal(command("请你当石头剪刀布裁判，只框赢家不要说话"), null);
  assert.equal(command("不用你来当石头剪刀布裁判"), null);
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

test("observation continues while speech is busy; one fresh result waits to publish", async (t) => {
  let maySpeak = false;
  const f = fixture(t, { canPublish: () => maySpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.outputs, []);
  assert(f.watch.pending);
  maySpeak = true;
  assert.equal(f.watch.flush(), true);
  assert.deepEqual(f.outputs, ["右手赢了。"]);
  assert.equal(f.watch.flush(), false);
  await f.watch.offer(f.frame(), {});
  assert.equal(f.outputs.length, 1);
});

test("pending speech is latest-only and old evidence expires without replay", async (t) => {
  let maySpeak = false;
  const f = fixture(t, { canPublish: () => maySpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.watch.detect = async () => ({
    phase: "event",
    key: "new",
    message: "新结果",
  });
  f.advance(100);
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.pending.value.message, "新结果");
  f.advance(1501);
  maySpeak = true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
  assert.equal(f.watch.pending, null);
});

test("owner pause and a superseding observation discard held speech", async (t) => {
  let maySpeak = false;
  const f = fixture(t, { canPublish: () => maySpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.watch.pause();
  maySpeak = true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
  maySpeak = false;
  f.watch.start("another round", {});
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.watch.start("new goal", {});
  maySpeak = true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
});

test("a neutral transition clears an undelivered event and rearms the same pose", async (t) => {
  let maySpeak = false;
  const f = fixture(t, { canPublish: () => maySpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  const detect = f.watch.detect;
  f.watch.detect = async () => ({ phase: "waiting", key: "", message: "" });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.pending, null);
  maySpeak = true;
  f.watch.detect = detect;
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
});

test("an expired completion ends the goal without narrating obsolete evidence", async (t) => {
  const f = fixture(t, {
    canPublish: () => false,
    detect: async () => ({ phase: "complete", key: "done", message: "完成" }),
  });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.advance(1501);
  f.watch.flush();
  assert.equal(f.watch.goal, null);
  assert.equal(f.ends.at(-1), "completed");
  assert.deepEqual(f.outputs, []);
});

test("scheduler preemption or queue overload does not destroy the observation goal", async (t) => {
  const f = fixture(t);
  const detect = f.watch.detect;
  for (const error of [
    new DOMException("Preempted", "AbortError"),
    Object.assign(Error("Busy"), { code: "HARNESS_QUEUE_FULL" }),
  ]) {
    f.watch.detect = async () => {
      throw error;
    };
    assert.equal(await f.watch.offer(f.frame(), {}), false);
    assert(f.watch.goal);
  }
  f.watch.detect = detect;
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
});

test("publication rechecks the original goal authority", async (t) => {
  let current = true;
  let maySpeak = false;
  const f = fixture(t, {
    current: () => current,
    canPublish: () => maySpeak,
  });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  current = false;
  maySpeak = true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
});

test("camera analysis is registered read-only work; source closure fences its late result only", async (t) => {
  const { HarnessBus } = require("../app/harness/bus");
  const harness = new HarnessBus();
  harness.beginGoal("桌面编辑");
  const desktop = harness.beginWork({
    kind: "planner",
    authority: "control",
    sources: ["screen"],
  });
  harness.beginGoal("观察手势", { scope: "call:observation:owner" });
  const late = deferred(),
    started = deferred();
  const f = fixture(t, {
    harness,
    detect: async () => {
      started.resolve();
      return late.promise;
    },
  });
  f.watch.start("观察手势", {
    goalToken: harness.goalToken("call:observation:owner"),
  });
  const pending = f.watch.offer(f.frame(), {});
  await started.promise;
  assert.equal(harness.work.active.size, 2);
  harness.invalidateSource("camera", "camera disabled");
  await pending;
  late.resolve({ phase: "event", key: "old", message: "旧画面" });
  await tick();
  assert.equal(desktop.current(), true);
  assert.equal(harness.work.active.size, 1);
  assert.deepEqual(f.outputs, []);
  desktop.close();
});

test("an active observation keeps only the newest waiting frame and drains without speech", async (t) => {
  const active = deferred();
  const seen = [];
  const f = fixture(t, {
    detect: async (_route, frame) => {
      seen.push(frame.sequence);
      if (seen.length === 1) return active.promise;
      return { phase: "event", key: "rock-paper", message: "右手赢了。" };
    },
  });
  const first = f.watch.offer(f.frame(), {});
  await tick();
  for (let i = 0; i < 100; i++) {
    f.advance(1);
    assert.equal(await f.watch.offer(f.frame(), {}), false);
  }
  assert.equal(f.watch.queued.frame.sequence, 101);
  assert.deepEqual(seen, [1]);
  active.resolve({ phase: "event", key: "rock-paper", message: "右手赢了。" });
  await first;
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(seen, [1, 101]);
  assert.deepEqual(f.outputs, ["右手赢了。"]);
  assert.equal(f.watch.queued, null);
});

test("a rate-limited latest sample runs once after the interval, not on every camera frame", async (t) => {
  const f = fixture(t, { intervalMs: 10 });
  await f.watch.offer(f.frame(), {});
  f.advance(1);
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(f.requests.length, 1);
  f.advance(9);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(
    f.requests.map(({ frame }) => frame.sequence),
    [1, 3],
  );
  assert.equal(f.outputs.length, 1);
});

test("paused or replaced observation never drains its old waiting sample", async (t) => {
  const active = deferred();
  const seen = [];
  const f = fixture(t, {
    detect: (_route, frame) => {
      seen.push(frame.sequence);
      return active.promise;
    },
  });
  const first = f.watch.offer(f.frame(), {});
  await tick();
  await f.watch.offer(f.frame(), {});
  f.watch.pause();
  await first;
  f.watch.start("new observation", {});
  active.resolve({ phase: "event", key: "old", message: "旧结果" });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.deepEqual(seen, [1]);
  assert.equal(f.watch.queued, null);
  assert.deepEqual(f.outputs, []);
});

test("expired waiting frames and malformed/future metadata never start model work", async (t) => {
  const active = deferred();
  const f = fixture(t, { detect: () => active.promise });
  const valid = f.frame();
  for (const frame of [
    { ...valid, at: NaN },
    { ...valid, at: 1 },
    { ...valid, sequence: NaN },
    { ...valid, sequence: 1.5 },
    { ...valid, sequence: 0 },
    { ...valid, url: "" },
  ])
    assert.equal(await f.watch.offer(frame, {}), false);
  assert.equal(f.watch.goal.requests, 0);
  const first = f.watch.offer(valid, {});
  await tick();
  await f.watch.offer(f.frame(), {});
  f.advance(1501);
  active.resolve({ phase: "waiting", key: "", message: "" });
  await first;
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(f.watch.goal.requests, 1);
  assert.equal(f.watch.queued, null);
});

test("yielding cannot join confirmations across an unobserved interval", async (t) => {
  const f = fixture(t);
  const detect = f.watch.detect;
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.evidence.count, 1);
  f.watch.detect = async () => {
    throw Object.assign(Error("Busy"), { code: "HARNESS_QUEUE_FULL" });
  };
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.evidence, null);
  f.watch.detect = detect;
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, []);
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
});

test("closing a source discards queued observation without cancelling an unrelated planner", async (t) => {
  const { HarnessBus } = require("../app/harness/bus");
  const harness = new HarnessBus();
  harness.beginGoal("desktop");
  const desktop = harness.beginWork({ kind: "planner", sources: ["screen"] });
  t.after(() => desktop.close());
  harness.beginGoal("watch", { scope: "call:observation:owner" });
  const active = deferred();
  let calls = 0;
  const f = fixture(t, {
    harness,
    detect: () => {
      calls++;
      return active.promise;
    },
  });
  f.watch.start("watch", {
    goalToken: harness.goalToken("call:observation:owner"),
  });
  const first = f.watch.offer(f.frame(), {});
  await tick();
  await f.watch.offer(f.frame(), {});
  harness.invalidateSource("camera", "closed");
  await first;
  active.resolve({ phase: "event", key: "old", message: "旧画面" });
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(calls, 1);
  assert.equal(f.watch.queued, null);
  assert.equal(desktop.current(), true);
  assert.deepEqual(f.outputs, []);
});

test("an observation becoming unavailable drops held speech and partial confirmations", async (t) => {
  let ready = true;
  const f = fixture(t, { ready: () => ready, canPublish: () => false });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert(f.watch.pending);
  ready = false;
  assert.equal(f.watch.flush(), false);
  assert.equal(f.watch.pending, null);
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.evidence, null);
});

test("source revisions fence waiting samples and held replies even with no active work", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { HarnessBus } = require("../app/harness/bus");
  const harness = new HarnessBus();
  const f = fixture(t, { harness, intervalMs: 10, canPublish: () => false });
  await f.watch.offer(f.frame(), {});
  f.advance(1);
  await f.watch.offer(f.frame(), {});
  assert(f.watch.queued);
  assert.equal(harness.work.active.size, 0);
  harness.invalidateSource("camera", "closed while waiting");
  f.advance(10);
  t.mock.timers.tick(10);
  await tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.watch.queued, null);
  assert.equal(f.watch.evidence, null);
  f.watch.intervalMs = 0;
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert(f.watch.pending);
  harness.invalidateSource("call", "changed before narration");
  f.watch.canPublish = () => true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
});

test("the waiting slot owns its metadata and not the native preview or caller buffer", async (t) => {
  const active = deferred();
  const f = fixture(t, { detect: () => active.promise });
  const first = f.watch.offer(f.frame(), {});
  await tick();
  const frame = {
    ...f.frame(),
    image: { native: true },
    signature: Buffer.from([1, 2]),
  };
  await f.watch.offer(frame, {});
  frame.url = "changed";
  frame.signature[0] = 200;
  assert.equal(f.watch.queued.frame.image, undefined);
  assert.equal(f.watch.queued.frame.signature[0], 1);
  assert.notEqual(f.watch.queued.frame.url, "changed");
  f.watch.stop();
  active.resolve({ phase: "waiting", key: "", message: "" });
  await first;
});

test("a result discarded while observation is unavailable cannot bridge two confirmations", async (t) => {
  let ready = true;
  const f = fixture(t, { ready: () => ready });
  const detect = f.watch.detect;
  await f.watch.offer(f.frame(), {});
  const active = deferred();
  f.watch.detect = () => active.promise;
  const second = f.watch.offer(f.frame(), {});
  await tick();
  ready = false;
  active.resolve({ phase: "event", key: "rock-paper", message: "右手赢了。" });
  assert.equal(await second, false);
  assert.equal(f.watch.evidence, null);
  ready = true;
  f.watch.detect = detect;
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, []);
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
});
test("camera detections and spoken results retain their observation goal trace across later input", async (t) => {
  const trace = require("../app/interaction-trace"),
    seen = [];
  const f = fixture(t, {
    detect: async () => {
      seen.push(trace.current());
      return { phase: "event", key: "r", message: "右手赢了。" };
    },
  });
  const original = trace.create("text");
  trace.run(original, () =>
    f.watch.start("观察", { goalToken: { goalId: 8, revision: 2 } }),
  );
  const other = trace.create("voice");
  await trace.run(other, () => f.watch.offer(f.frame(), {}));
  f.advance(900);
  await trace.run(other, () => f.watch.offer(f.frame(), {}));
  assert.equal(seen.length, 2);
  assert(
    seen.every(
      (s) =>
        s.interactionId === original.interactionId &&
        s.goalId === 8 &&
        s.goalRevision === 2,
    ),
  );
});

test("continuous camera model receives the same viewpoint contract; queued frames freeze metadata", async (t) => {
  const {
    cameraOrientation,
    instructions,
  } = require("../app/camera-orientation");
  const bodies = [];
  t.mock.method(global, "fetch", async (_, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({ phase: "waiting", key: "", message: "" }),
          },
        },
      ],
    });
  });
  const watch = new SceneWatch({ clock: () => 100, intervalMs: 0 });
  t.after(() => watch.stop());
  watch.start("持续观察画面左边的笔", {});
  const frame = {
    url: "data:image/jpeg;base64,YQ==",
    sequence: 1,
    at: 100,
    meta: { cameraOrientation: cameraOrientation(true) },
  };
  const route = {
    host: "ollama",
    base: "http://localhost:11434/v1",
    model: "fixture",
  };
  await watch.offer(frame, route);
  assert(bodies[0].messages[0].content.includes(instructions));
  assert.equal(
    JSON.parse(bodies[0].messages[1].content[0].text).cameraOrientation
      .previewMirrored,
    true,
  );
  assert.equal(bodies[0].tools, undefined);
  watch.job = new AbortController();
  watch.queue({ ...frame, sequence: 2 }, route, watch.goal);
  frame.meta.cameraOrientation.previewMirrored = false;
  assert.equal(watch.queued.frame.meta.cameraOrientation.previewMirrored, true);
});

test("RPS uses two distinct timestamped frames in ONE model request, with deterministic pair judgement", async (t) => {
  const bodies = [],
    outputs = [];
  let now = 100;
  const pose = {
    settled: true,
    hands: [
      { side: "left", gesture: "rock", confidence: 0.9 },
      { side: "right", gesture: "paper", confidence: 0.9 },
    ],
  };
  t.mock.method(global, "fetch", async (_, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        { message: { content: JSON.stringify({ samples: [pose, pose] }) } },
      ],
    });
  });
  const watch = new SceneWatch({
    clock: () => now,
    intervalMs: 0,
    result: (x) => outputs.push(x),
  });
  t.after(() => watch.stop());
  watch.start("两手玩剪刀石头布，每轮只报结果", {}, { mode: "rps" });
  const route = {
    host: "deepseek",
    base: "https://example.test/v1",
    model: "fixture",
    key: "fixture",
  };
  await watch.offer(
    { url: "data:image/jpeg;base64,YQ==", sequence: 1, at: now },
    route,
  );
  assert.equal(bodies.length, 0);
  now += 180;
  await watch.offer(
    { url: "data:image/jpeg;base64,Yg==", sequence: 2, at: now },
    route,
  );
  assert.equal(bodies.length, 1);
  const images = bodies[0].messages[1].content.filter(
    (x) => x.type === "image_url",
  );
  assert.equal(images.length, 2);
  assert.notEqual(images[0].image_url.url, images[1].image_url.url);
  assert.deepEqual(outputs, ["布赢了。"]);
});

test("slow RPS response cannot publish over a newer changed frame, and the waiting slot stays bounded", async (t) => {
  let now = 100;
  const response = deferred(),
    outputs = [],
    frames = [],
    reports = [];
  const watch = new SceneWatch({
    clock: () => now,
    intervalMs: 0,
    result: (x) => outputs.push(x),
    report: (...x) => reports.push(x),
    detect: (_r, frame) => {
      frames.push(frame);
      return response.promise;
    },
  });
  t.after(() => watch.stop());
  watch.start("judge", {}, { mode: "rps" });
  const frame = (sequence, color) => ({
    url: `frame-${sequence}`,
    sequence,
    at: now,
    signature: Buffer.alloc(256, color),
  });
  await watch.offer(frame(1, 10), {});
  now += 160;
  const old = watch.offer(frame(2, 10), {});
  await tick();
  for (let i = 3; i <= 9; i++) {
    now += 160;
    await watch.offer(frame(i, 120), {});
  }
  assert.equal(frames.length, 1);
  assert.equal(watch.queued.frame.sequence, 9);
  response.resolve({
    phase: "event",
    key: "rps:rock:paper",
    message: "旧一轮",
    confirmations: 2,
  });
  assert.equal(await old, false);
  assert.deepEqual(outputs, []);
  assert(reports.some(([, , x]) => x.reason === "scene-newer-frame"));
  watch.stop();
});

test("an expired unspoken result does not consume the round; a later fresh result may publish", async (t) => {
  let canSpeak = false;
  const f = fixture(t, { canPublish: () => canSpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.advance(1600);
  assert.equal(f.watch.flush(), false);
  assert.equal(f.watch.receipt, "");
  canSpeak = true;
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["右手赢了。"]);
});

test("a new unclear observation discards held speech immediately, without rearming duplicate rounds early", async (t) => {
  let canSpeak = false;
  const f = fixture(t, { canPublish: () => canSpeak });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  f.watch.detect = async () => ({ phase: "waiting", key: "", message: "" });
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.pending, null);
  canSpeak = true;
  assert.equal(f.watch.flush(), false);
  assert.deepEqual(f.outputs, []);
});

test("one ambiguous member of a temporal pair does not rearm a held RPS result", async (t) => {
  const { judgePair } = require("../app/rps-judge");
  let now = 100;
  const outputs = [];
  const pose = {
    settled: true,
    hands: [
      { side: "left", gesture: "rock", confidence: 0.9 },
      { side: "right", gesture: "paper", confidence: 0.9 },
    ],
  };
  let samples = [pose, pose];
  const watch = new SceneWatch({
    clock: () => now,
    intervalMs: 0,
    result: (x) => outputs.push(x),
    detect: async () => judgePair({ content: JSON.stringify({ samples }) }),
  });
  t.after(() => watch.stop());
  watch.start("rps", {}, { mode: "rps" });
  let sequence = 0;
  const frame = async () => {
    now += 180;
    return watch.offer({ url: "frame", sequence: ++sequence, at: now }, {});
  };
  await frame();
  await frame();
  assert.equal(outputs.length, 1);
  samples = [pose, { settled: false, hands: [] }];
  await frame();
  samples = [pose, pose];
  await frame();
  assert.equal(outputs.length, 1);
  samples = [
    { settled: false, hands: [] },
    { settled: false, hands: [] },
  ];
  await frame();
  samples = [pose, pose];
  await frame();
  assert.equal(outputs.length, 2);
});

test("marker delivery failure releases duplicate suppression, without blocking a newer judgement", async (t) => {
  const rendering = deferred();
  let offered = 0;
  const f = fixture(t, {
    result: () => {
      offered++;
      return rendering.promise;
    },
  });
  await f.watch.offer(f.frame(), {});
  await f.watch.offer(f.frame(), {});
  assert.equal(offered, 1);
  await f.watch.offer(f.frame(), {});
  assert.equal(offered, 1);
  rendering.resolve(false);
  await tick();
  assert.equal(f.watch.receipt, "");
  await f.watch.offer(f.frame(), {});
  assert.equal(offered, 2);
});

test("generic resident detector uses both frames and current dialogue, not a negated RPS name", async (t) => {
  const { observe } = require("../app/scene-watch");
  const requests = [];
  let samples = [1, 2].map(() => ({
    phase: "event",
    key: "finger-count:4",
    message: "一共四根。",
  }));
  t.mock.method(global, "fetch", async (_, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({
      choices: [{ message: { content: JSON.stringify({ samples }) } }],
    });
  });
  const route = { base: "https://example.test/v1", key: "test", model: "test" };
  const frame = {
    url: "data:image/jpeg;base64,YQ==",
    at: 600,
    previous: { url: "data:image/jpeg;base64,Yg==", at: 200 },
  };
  const context = {
    latestInput: { text: "不玩石头剪刀布，换成数手指" },
    history: "刚才聊过游戏规则",
  };
  const detect = () =>
    observe(
      route,
      frame,
      context.latestInput.text,
      new AbortController().signal,
      { mode: "scene", resident: true, context },
    );
  const result = await detect();
  assert.equal(result.key, "finger-count:4");
  assert.equal(result.confirmations, 2);
  const body = requests[0];
  assert.match(body.messages[0].content, /Resident video conversation/);
  assert.equal(
    body.messages[1].content.filter((c) => c.type === "image_url").length,
    2,
  );
  assert.deepEqual(
    JSON.parse(body.messages[1].content[0].text).context,
    context,
  );
  samples[1] = { phase: "event", key: "finger-count:5", message: "五根。" };
  assert.equal(
    (await detect()).phase,
    "waiting",
    "disagreeing frames must not announce a guessed count",
  );
  samples = samples.map(() => ({ phase: "waiting", key: "", message: "" }));
  assert.equal((await detect()).resetConfirmed, true);
});

test("resident service survives duration budget, rate-limits without stopping, and retires late events on context revision", async (t) => {
  let now = 0;
  const output = [],
    requests = [];
  const watch = new SceneWatch({
    clock: () => now,
    intervalMs: 0,
    requests: 1,
    residentWindowMs: 1000,
    durationMs: 10,
    result: (text) => output.push(text),
    detect: async (...args) => {
      requests.push(args);
      return {
        phase: "event",
        key: "ack",
        message: "收到啦。",
        confirmations: 2,
      };
    },
  });
  t.after(() => watch.stop());
  watch.start("follow-up", {}, { resident: true });
  let seq = 0;
  const frame = () => ({
    sequence: ++seq,
    at: now,
    url: "data:image/jpeg;base64,YQ==",
  });
  await watch.offer(frame(), {});
  now = 400;
  await watch.offer(frame(), {});
  assert.deepEqual(output, ["收到啦。"]);
  now = 700;
  await watch.offer(frame(), {});
  assert.equal(watch.snapshot().state, "rate-limited");
  assert(watch.goal, "rate budget must not end the service");
  now = 1100;
  await watch.offer(frame(), {});
  assert.equal(requests.length, 2);
  assert.equal(
    output.length,
    1,
    "held thumbs-up must not repeat after budget rotation",
  );
  const old = deferred();
  watch.requests = 90;
  watch.detect = () => old.promise;
  now = 1500;
  const pending = watch.offer(frame(), {});
  await tick();
  watch.revise("new object task", { objective: "new task" });
  old.resolve({
    phase: "event",
    key: "old-game",
    message: "旧游戏结果",
    confirmations: 2,
  });
  await pending;
  assert.equal(output.length, 1);
  assert.equal(watch.goal.mode, "scene");
  assert.equal(watch.goal.resident, true);
});

test("resident observation recovers malformed/temporary failures on fresh frames without a new speech trigger", async (t) => {
  const f = fixture(t, { retryBaseMs: 100, retryMaxMs: 1000 });
  f.watch.start("watch any requested visible task", {}, { resident: true });
  let fail = true,
    calls = 0;
  f.watch.detect = async () => {
    calls++;
    if (fail) throw new SyntaxError("malformed JSON");
    return {
      phase: "event",
      key: "object:presented",
      message: "看到了。",
      confirmations: 2,
    };
  };
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  assert(f.watch.goal);
  assert.equal(f.watch.snapshot().state, "recovering");
  f.advance(50);
  await f.watch.offer(f.frame(), {});
  assert.equal(calls, 1);
  fail = false;
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  assert.deepEqual(f.outputs, ["看到了。"]);
  assert.equal(f.watch.failures, 0);
  assert(!f.ends.includes("failed"));
});
test("resident configuration failures stop instead of endlessly spending on retries", async (t) => {
  const f = fixture(t);
  f.watch.start("any observation", {}, { resident: true });
  f.watch.detect = async () => {
    throw Object.assign(Error("invalid key"), { status: 401 });
  };
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  assert.equal(f.watch.goal, null);
  assert(f.ends.includes("failed"));
});

test("generic camera wire selects only admitted task references and validates raw-frame boxes", async (t) => {
  const { observe } = require("../app/scene-watch");
  let response, sent;
  t.mock.method(global, "fetch", async (_, init) => {
    sent = JSON.parse(init.body);
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify(response) },
        },
      ],
    });
  });
  const context = {
    observationTask: {
      updates: [{ revision: 8, text: "换一个比较颜色的游戏" }],
      feedback: "marker",
    },
  };
  const frame = {
    url: "data:image/jpeg;base64,Yg==",
    at: 400,
    previous: { url: "data:image/jpeg;base64,YQ==", at: 200 },
  };
  const sample = {
    phase: "event",
    key: "color:blue",
    message: "左边是蓝色。",
    box: [20, 30, 100, 200],
  };
  response = { focusRevision: 8, samples: [sample, sample] };
  const run = () =>
    observe(
      { base: "https://example.test/v1", model: "fixture", key: "fixture" },
      frame,
      "observe",
      new AbortController().signal,
      { resident: true, mode: "scene", context },
    );
  const result = await run();
  assert.deepEqual(result.focus, { revision: 8, text: "换一个比较颜色的游戏" });
  assert.deepEqual(result.box, sample.box);
  assert.equal(sent.tools, undefined);
  assert.equal(
    sent.messages[1].content.filter((x) => x.type === "image_url").length,
    2,
  );
  response.focusRevision = 99;
  assert.equal((await run()).focus, null);
  response.samples[1] = { ...sample, box: [999, 30, 100, 200] };
  await assert.rejects(run(), /Invalid observation result/);
});

test("motion invalidates visual output but cannot erase a source-bound task reference", async (t) => {
  const wait = deferred();
  const f = fixture(t, {
    context: () => ({
      observationTask: { updates: [{ revision: 2, text: "观察新的可见事件" }] },
    }),
  });
  f.watch.start("read-only", {}, { resident: true });
  f.watch.detect = () => wait.promise;
  f.advance(200);
  await f.watch.offer(f.frame(), {});
  f.advance(200);
  const running = f.watch.offer(f.frame(), {});
  await tick();
  f.watch.motionRevision++;
  wait.resolve({
    phase: "event",
    key: "old",
    message: "obsolete pose",
    confirmations: 2,
    focus: { revision: 2 },
  });
  await running;
  assert.deepEqual(f.outputs, []);
  assert.equal(f.watch.goal.focus.text, "观察新的可见事件");
});
