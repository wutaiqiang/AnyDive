const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const { wait } = require("../app/pilot/user-prerequisite");
const { after, before } = require("../app/pilot/copy-material");
const tick = () => new Promise(setImmediate);
test("materials survive revisions/model replacement; timestamps, immutable versions and scopes remain separate", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Collect links and send");
  const first = bus.goalToken();
  const capturedAt = {
    wallTimeMs: 100,
    monotonicMs: 20,
    clockSession: "source-process",
  };
  bus.putTaskMaterial(
    { key: "news", value: "https://example.test/1?lang=zh" },
    { source: "clipboard", frame: 155, capturedAt },
    first,
  );
  bus.pauseGoal("settings", first);
  bus.resumeGoal({ instruction: "continue" });
  const token = bus.goalToken();
  assert.equal(
    bus.taskMaterials(token, "news").items[0].value,
    "https://example.test/1?lang=zh",
  );
  assert.equal(
    bus.putTaskMaterial(
      { key: "late", value: "bad" },
      { source: "clipboard" },
      first,
    ),
    null,
  );
  const updated = bus.putTaskMaterial(
    { key: "news", value: "two selected links" },
    { source: "model-note", frame: 156 },
    token,
  );
  assert.equal(updated.state, "unverified-note");
  assert.deepEqual(updated.versions[0].capturedAt, capturedAt);
  assert.equal(updated.version, 2);
  assert(Number.isFinite(updated.updatedAt.wallTimeMs));
  assert.equal(bus.taskMaterials({ ...token, scope: "call:guest" }), null);
  bus.replaceGoal("different task");
  assert.equal(bus.taskMaterials(bus.goalToken()).total, 0);
});
test("capacity never silently evicts links; note timestamps never certify sending", () => {
  const bus = new HarnessBus();
  bus.beginGoal("collect");
  const token = bus.goalToken();
  for (let i = 0; i < 48; i++)
    bus.putTaskMaterial(
      { key: `item${i}`, value: `link${i}` },
      { source: "clipboard" },
      token,
    );
  assert.throws(
    () =>
      bus.putTaskMaterial(
        { key: "overflow", value: "new" },
        { source: "model-note" },
        token,
      ),
    /full/,
  );
  assert.equal(bus.taskMaterials(token, "item0").items[0].value, "link0");
  assert.equal(bus.taskMaterials(token).total, 48);
  assert.equal(bus.taskMaterials(token).index.length, 48);
  assert.equal(bus.taskMaterials(token).index[0].key, "item0");
  assert.equal(bus.taskMaterials(token).items.length, 8);
  assert(bus.taskMaterials(token).items.every((r) => r.state === "collected"));
});
test("clipboard is sampled only after Copy; no unchanged/stale read may become collected data", async () => {
  let text = "unrelated prior clipboard",
    reads = 0,
    collected = [];
  const ctx = {
    readClipboard: () => (reads++, text),
    collectMaterial: (value, frame) => (
      collected.push({ value, frame }),
      { key: "copy-test" }
    ),
  };
  assert.equal(
    await before({ action: "press", text: "meta+v" }, ctx),
    undefined,
  );
  assert.equal(reads, 0);
  const digest = await before({ action: "press", text: "meta+c" }, ctx);
  text = "https://example.test/news?x=1";
  const receipt = { frame: 156 };
  await after(digest, ctx, receipt, new AbortController().signal);
  assert.deepEqual(collected, [{ value: text, frame: 156 }]);
  assert.deepEqual(receipt.materialKeys, ["copy-test"]);
  const controller = new AbortController();
  const old = await before({ action: "hotkey", text: "meta+c" }, ctx);
  controller.abort();
  await assert.rejects(after(old, ctx, {}, controller.signal), {
    name: "AbortError",
  });
  assert.equal(collected.length, 1);
});
test("user prerequisite: eye handles delayed login/error/noisy frames without planner or input replay", async () => {
  let captures = 0,
    reviews = 0,
    now = 0;
  const states = [];
  const result = await wait({
    signal: new AbortController().signal,
    intervalMs: 1,
    clock: () => now,
    capture: async () => ({
      image: ++captures < 3 ? "qr-static" : "chat-list",
      frame: captures,
    }),
    review: async (sample) => {
      reviews++;
      if (reviews === 1) throw Error("transient observer timeout");
      return { outcome: "verified", evidence: "Logged-in chat list visible" };
    },
    check: () => {
      now += 1700;
    },
    publish: (s) => states.push(s),
  });
  assert.equal(result.outcome, "verified");
  assert(captures >= 3);
  assert.equal(reviews, 2);
  assert.deepEqual(states, ["waiting", "ready"]);
});
test("unchanged QR does not cause planner polling; user cancellation exits the independent eye", async () => {
  const c = new AbortController();
  let captures = 0,
    reviews = 0;
  const job = wait({
    signal: c.signal,
    intervalMs: 1,
    clock: () => 0,
    capture: async () => {
      captures++;
      if (captures === 5) c.abort();
      return { image: "qr", frame: captures };
    },
    review: async () => {
      reviews++;
      return { outcome: "uncertain", evidence: "Still awaiting owner" };
    },
  });
  await assert.rejects(job, { name: "AbortError" });
  assert.equal(reviews, 1);
  await tick();
});
test("pending authentication cannot complete a task or leak into a replacement goal", () => {
  const bus = new HarnessBus();
  bus.beginGoal("task");
  const token = bus.goalToken();
  bus.setTaskPrerequisite(
    { message: "Scan QR", expected: "Chat list", app: "WeChat" },
    token,
  );
  assert.equal(bus.completeGoal("done", token), null);
  bus.updateGoal("new steer", token);
  assert.equal(bus.goalCurrent().pendingPrerequisite, null);
  assert.equal(bus.setTaskPrerequisite({ message: "late" }, token), null);
});

test("native generation admits copying the same value and waits for late text, without a mandatory delay", async () => {
  let generation = 20,
    text = "https://example.test/same",
    now = 0;
  const values = [];
  const ctx = {
    readClipboardSnapshot: () => ({ text, generation }),
    collectMaterial: (v) => (values.push(v), { key: "copy" }),
  };
  const prior = await before({ action: "press", text: "meta+c" }, ctx);
  generation++;
  const receipt = {};
  await after(prior, ctx, receipt, new AbortController().signal, {
    clock: () => now,
    wait: assert.fail,
  });
  assert.deepEqual(values, [text]);
  assert.equal(receipt.materialCapture.evidence, "clipboard-generation");
  const pending = await before({ action: "press", text: "meta+c" }, ctx);
  text = "";
  generation++;
  await after(pending, ctx, {}, new AbortController().signal, {
    clock: () => now,
    wait: async (ms) => {
      now += ms;
      if (now >= 330) text = "late source";
    },
  });
  assert.equal(values[1], "late source");
  assert(now >= 330);
});
test("unchanged clipboard, raced snapshots and capacity failures never certify collection or replay Copy", async () => {
  const { snapshot } = require("../app/desktop-clipboard");
  let n = 0;
  assert.equal(
    await snapshot(
      () => "racing text",
      () => ++n,
    ),
    null,
  );
  for (const native of [true, false]) {
    let now = 0;
    const ctx = {
      readClipboardSnapshot: () => ({
        text: "existing",
        generation: native ? 10 : undefined,
      }),
      collectMaterial: assert.fail,
    };
    const prior = await before({ action: "press", text: "meta+c" }, ctx);
    const receipt = {};
    await after(prior, ctx, receipt, new AbortController().signal, {
      clock: () => now,
      wait: async (ms) => {
        now += ms;
      },
    });
    assert.equal(receipt.materialCapture.state, "unconfirmed");
    assert.equal(receipt.materialKeys, undefined);
    assert.equal(now, 900);
  }
  let text = "old";
  const ctx = {
    readClipboard: () => text,
    collectMaterial: () => {
      throw Error("full");
    },
  };
  const prior = await before({ action: "press", text: "meta+c" }, ctx);
  text = "new";
  const receipt = {};
  await after(prior, ctx, receipt, new AbortController().signal);
  assert.equal(receipt.materialCapture.state, "unavailable");
});
test("new data versions invalidate earlier collection advice without certifying task completion", () => {
  const { decisionState } = require("../app/pilot/decision-state");
  const bus = new HarnessBus();
  bus.beginGoal("Collect then deliver");
  const token = bus.goalToken();
  const contract = bus.updateTaskContract({}, token);
  const assessment = {
    outcome: "continue",
    evidence: "Need data",
    obligations: [
      {
        id: "collect",
        description: "Collect",
        state: "pending",
        evidence: "Missing",
      },
    ],
    remaining: ["Acquire data"],
    proposalDecisions: [],
  };
  assert(
    bus.recordTaskAssessment(assessment, { ...contract, frame: 1 }, token),
  );
  bus.putTaskMaterial(
    { key: "first", value: "https://example.test/1" },
    { source: "clipboard" },
    token,
  );
  const state = decisionState(
    bus.goalCurrent(),
    null,
    bus.taskMaterials(token),
  );
  assert.equal(state.backgroundPlan.state, "historical");
  assert.equal(state.availableResults.materialVersion, 1);
  assert.equal(state.availableResults.keys[0].key, "first");
  assert.equal(
    bus.recordTaskAssessment(assessment, { ...contract, frame: 2 }, token),
    null,
  );
  const stored = bus.taskMaterials(token);
  assert.equal(stored.index[0].preview, "https://example.test/1");
  assert.equal(stored.version, 1);
  bus.putTaskMaterial(
    { key: "first", value: "https://example.test/1" },
    { source: "clipboard" },
    token,
  );
  assert.equal(
    bus.taskMaterials(token).version,
    1,
    "recopy is not new content or a refreshed source timestamp",
  );
  assert.equal(bus.goalCurrent().status, "active");
});

test("browser and derived provenance cannot be interchanged or asserted by model notes", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Collect");
  const token = bus.goalToken();
  assert.throws(
    () =>
      bus.putTaskMaterial(
        { key: "a", value: "text" },
        {
          source: "browser-dom",
          provenance: { inputs: [{ key: "one", version: 1 }] },
        },
        token,
      ),
    /Invalid task material/,
  );
  assert.throws(
    () =>
      bus.putTaskMaterial(
        { key: "a", value: "text" },
        { source: "derived", provenance: { bindingId: "a".repeat(32) } },
        token,
      ),
    /Invalid task material/,
  );
  const note = bus.putTaskMaterial(
    { key: "a", value: "text" },
    { source: "model-note", provenance: { bindingId: "a".repeat(32) } },
    token,
  );
  assert.equal(note.provenance, undefined);
  assert.equal(note.state, "unverified-note");
});

test("asynchronous clipboard snapshots bind text to one native generation across readback", async () => {
  const { snapshot } = require("../app/desktop-clipboard");
  let generation = 4;
  assert.deepEqual(
    await snapshot(
      async () => "正文",
      () => generation,
    ),
    { text: "正文", generation: 4 },
  );
  const pending = Promise.withResolvers();
  const reading = snapshot(
    () => pending.promise,
    () => generation,
  );
  generation++;
  pending.resolve("new text");
  assert.equal(await reading, null, "cannot pair old generation with new text");
});

test("Copy collects asynchronous readText results and not Promise placeholders", async () => {
  let value = "old";
  const collected = [];
  const ctx = {
    readClipboard: async () => value,
    collectMaterial: (text) => (collected.push(text), { key: "async-copy" }),
  };
  const signal = new AbortController().signal;
  const prior = await before({ action: "hotkey", text: "meta+c" }, ctx, signal);
  value = "https://example.test/source";
  const receipt = {};
  await after(prior, ctx, receipt, signal);
  assert.deepEqual(collected, [value]);
  assert.deepEqual(receipt.materialKeys, ["async-copy"]);
  assert.equal(receipt.materialCapture.state, "collected");
});

test("cancelled or timed-out asynchronous Copy reads never write materials later", async () => {
  for (const cancel of [true, false]) {
    const controller = new AbortController();
    const pending = Promise.withResolvers();
    const ctx = {
      readClipboard: async () => "old",
      collectMaterial: assert.fail,
    };
    const prior = await before(
      { action: "hotkey", text: "meta+c" },
      ctx,
      controller.signal,
    );
    ctx.readClipboard = () => pending.promise;
    const receipt = {};
    const running = after(prior, ctx, receipt, controller.signal, {
      timeoutMs: 10,
    });
    const rejected = cancel
      ? assert.rejects(running, { name: "AbortError" })
      : running;
    if (cancel) controller.abort();
    // Keep the test event loop alive while the unref'ed AbortSignal timer fires.
    await new Promise((r) => setTimeout(r, 20));
    await rejected;
    pending.resolve("late clipboard");
    await new Promise(setImmediate);
    if (!cancel) assert.equal(receipt.materialCapture.state, "unconfirmed");
    assert.equal(receipt.materialKeys, undefined);
  }
});
