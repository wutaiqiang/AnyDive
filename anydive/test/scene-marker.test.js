const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { createRequire } = require("node:module");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
function fixture(t, receive = true) {
  const ownerGoal = {
    goalToken: { goalId: 1, revision: 2, scope: "call:observation:owner" },
  };
  const sent = [],
    reports = [];
  const sender = {},
    senderFrame = {},
    event = { sender, senderFrame };
  const c = vm.createContext({
    require: createRequire(require.resolve("../app/main")),
    sceneWatch: { goal: { context: ownerGoal }, current: () => true },
    performance: { now: () => 1000 },
    AbortController,
    setTimeout,
    clearTimeout,
    locationHint: null,
    locationMarkerSequence: 0,
    bar: {
      isDestroyed: () => false,
      webContents: Object.assign(sender, { mainFrame: senderFrame }),
    },
    cameraPip: { owns: () => false, hint() {} },
    mark() {},
    diagnose: (name, values) => reports.push({ name, ...values }),
    ui: (name, value) => {
      sent.push({ name, value });
      if (value) {
        if (receive)
          c.acceptLocationHintReceipt(event, {
            markerId: value.markerId,
            revision: value.revision,
            state: "rendered",
          });
        else c.clearLocationHint();
      }
    },
  });
  for (const [start, end] of [
    ["function clearLocationHint()", 'ipcMain.on("locationHintReceipt"'],
    ["async function publishSceneMarker(", "function sceneObservationToken("],
  ])
    vm.runInContext(
      source.slice(
        source.indexOf(start),
        source.indexOf(end, source.indexOf(start)),
      ),
      c,
    );
  t.after(() => c.clearLocationHint());
  const evidence = { capturedAt: 800, box: [510, 310, 140, 160] };
  const frame = { url: "data:image/jpeg;base64,YQ==", width: 640, height: 480 };
  return { c, ownerGoal, sent, reports, evidence, frame };
}

test("winner mark uses the judged raw-camera box and actual renderer receipt, not another model request", async (t) => {
  const f = fixture(t);
  assert.equal(
    await f.c.publishSceneMarker(f.ownerGoal, f.evidence, f.frame),
    true,
  );
  const hint = f.sent.find((x) => x.value)?.value;
  assert.deepEqual([...hint.box], f.evidence.box);
  assert.equal(hint.image, f.frame.url);
  assert.equal(hint.ttl, 2000);
  assert(f.reports.some((x) => x.state === "shown"));
});

test("retired renderer / stale frame / invalid box never fabricate a successful game marker", async (t) => {
  const f = fixture(t, false);
  assert.equal(
    await f.c.publishSceneMarker(f.ownerGoal, f.evidence, f.frame),
    false,
  );
  const sent = f.sent.length;
  assert.equal(
    await f.c.publishSceneMarker(
      f.ownerGoal,
      { ...f.evidence, capturedAt: -2000 },
      f.frame,
    ),
    false,
  );
  assert.equal(
    await f.c.publishSceneMarker(
      f.ownerGoal,
      { ...f.evidence, box: [-1, 0, 5, 5] },
      f.frame,
    ),
    false,
  );
  assert.equal(f.sent.length, sent);
  assert(f.reports.some((x) => x.reason === "invalid-box"));
});

test("subscription marker cannot erase a foreground marker or publish into another Goal", async (t) => {
  const f = fixture(t);
  const foreground = (f.c.locationHint = {
    markerId: 900,
    controller: new AbortController(),
  });
  assert.equal(
    await f.c.publishSceneMarker(f.ownerGoal, f.evidence, f.frame),
    false,
  );
  assert.equal(f.c.locationHint, foreground);
  f.c.sceneWatch.goal = { context: {} };
  assert.equal(
    await f.c.publishSceneMarker(f.ownerGoal, f.evidence, f.frame),
    false,
  );
  assert.equal(f.sent.length, 0);
});
