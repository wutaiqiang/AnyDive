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
  assert.equal(before({ action: "press", text: "meta+v" }, ctx), undefined);
  assert.equal(reads, 0);
  const digest = before({ action: "press", text: "meta+c" }, ctx);
  text = "https://example.test/news?x=1";
  const receipt = { frame: 156 };
  await after(digest, ctx, receipt, new AbortController().signal);
  assert.deepEqual(collected, [{ value: text, frame: 156 }]);
  assert.deepEqual(receipt.materialKeys, ["copy-test"]);
  const controller = new AbortController();
  const old = before({ action: "hotkey", text: "meta+c" }, ctx);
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
