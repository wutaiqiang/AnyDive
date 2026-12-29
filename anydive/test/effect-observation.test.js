const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const {
  foregroundApplication,
  reconcileForeground,
  foregroundStepEvidence,
} = require("../app/pilot/effect-observation");
const { UncertainEffect } = require("../app/harness/effect-ledger");

function setup() {
  const bus = new HarnessBus();
  bus.beginGoal("open Mail");
  const token = bus.goalToken();
  const prepare = (step) => {
    const id = bus.effects.prepare(step, { token, app: "Safari", display: 1 });
    bus.effects.transition(id, "dispatched");
    return id;
  };
  return { bus, token, prepare };
}

test("cheap foreground proof is bound to one current step and cannot verify an old/unknown/mixed effect", () => {
  const { bus, token } = setup();
  const id = bus.effects.prepare(
    { action: "switch", text: "邮件" },
    { token, frame: 4 },
  );
  const sample = { ids: [id], frame: 4, target: "邮件", app: "Mail" };
  const proof = (data = {}, owner = token) =>
    foregroundStepEvidence(bus, owner, { ...sample, ...data });
  assert.equal(proof(), null, "prepared is not proof");
  bus.effects.transition(id, "dispatched");
  assert.equal(proof(), null, "dispatched is not proof");
  reconcileForeground(bus, token, "Mail");
  assert.equal(proof().evidenceSource, "native-foreground");
  for (const change of [
    { frame: 5 },
    { frame: undefined },
    { app: "Safari" },
    { target: "Safari" },
    { ids: [] },
    { ids: [id, id] },
    { ids: [999] },
  ])
    assert.equal(proof(change), null);
  assert.equal(proof({}, { ...token, revision: token.revision + 1 }), null);
  const unknown = bus.effects.prepare(
    { action: "open", text: "Mail" },
    { token, frame: 4 },
  );
  bus.effects.transition(unknown, "dispatched");
  bus.effects.transition(unknown, "unknown");
  reconcileForeground(bus, token, "Mail");
  assert.equal(proof({ ids: [unknown], target: "Mail" }), null);
  bus.pauseGoal();
  assert.equal(proof(), null, "paused owner cannot release a new draft");
});

test("native foreground requires an external current PID, not a remembered app", () => {
  let pid = 200;
  const probes = [];
  const driver = {
    active: () => pid,
    bundlePath: (value) => {
      probes.push(value);
      return "/Applications/Mail.app";
    },
  };
  assert.equal(foregroundApplication(driver, 100), "Mail");
  for (pid of [100, 0, -1, undefined, "200", NaN])
    assert.equal(foregroundApplication(driver, 100), null);
  assert.deepEqual(probes, [200]);
  pid = 200;
  driver.bundlePath = () => {
    throw Error("probe unavailable");
  };
  assert.equal(foregroundApplication(driver, 100), null);
  driver.bundlePath = () => {
    pid = 300;
    return "/Applications/Mail.app";
  };
  assert.equal(foregroundApplication(driver, 100), null);
});

test("only exact dispatched app postconditions can be verified by foreground evidence", () => {
  const { bus, token, prepare } = setup();
  const open = prepare({ action: "open", text: "邮件" });
  const click = prepare({ action: "click", x: 10, y: 20 });
  const type = prepare({ action: "type", text: "private message" });
  const url = prepare({ action: "open_url", text: "https://example.com" });
  assert.deepEqual(reconcileForeground(bus, token, ""), []);
  assert.deepEqual(reconcileForeground(bus, token, "Safari"), []);
  assert.deepEqual(
    reconcileForeground(bus, token, "Mail").map((row) => row.id),
    [open],
  );
  assert.equal(bus.effects.get(open).evidence.type, "observation");
  for (const id of [click, type, url])
    assert.equal(bus.effects.get(id).state, "dispatched");
  assert.deepEqual(reconcileForeground(bus, token, "Mail"), []);
  assert(!JSON.stringify(bus.effects.context()).includes("private message"));
});

test("delayed foreground evidence still finds a retained launch outside the model-context window", () => {
  const { bus, token, prepare } = setup();
  const open = prepare({ action: "open", text: "Mail" });
  for (let i = 0; i < 30; i++) prepare({ action: "scroll", dy: i });
  assert(!bus.effects.context().some((row) => row.id === open));
  assert.deepEqual(
    reconcileForeground(bus, token, "Mail").map((row) => row.id),
    [open],
  );
});

test("foreground evidence cannot clear an unknown launch, another scope, or an obsolete Goal revision", () => {
  const { bus, token, prepare } = setup();
  const pending = prepare({ action: "switch", text: "Mail" });
  const interrupted = prepare({ action: "open", text: "Mail" });
  bus.effects.transition(interrupted, "unknown");
  bus.beginGoal("chat", { scope: "call:guest" });
  assert.deepEqual(
    reconcileForeground(bus, bus.goalToken("call:guest"), "Mail", [pending]),
    [],
  );
  assert.deepEqual(reconcileForeground(bus, token, "Mail", [interrupted]), []);
  bus.pauseGoal();
  assert.deepEqual(reconcileForeground(bus, token, "Mail", [pending]), []);
  bus.resumeGoal();
  assert.deepEqual(reconcileForeground(bus, token, "Mail", [pending]), []);
  assert.deepEqual(
    reconcileForeground(bus, bus.goalToken(), "Mail", [pending]),
    [],
  );
  bus.replaceGoal("open Mail again");
  assert.deepEqual(
    reconcileForeground(bus, bus.goalToken(), "Mail", [pending]),
    [],
  );
  assert.equal(bus.effects.get(pending).state, "dispatched");
  assert.equal(bus.effects.get(interrupted).state, "unknown");
});

test("unknown explicit launches cannot be repeated by changing frame, app, display or Goal", () => {
  for (const step of [
    { action: "open", text: "Mail" },
    { action: "switch", text: "Mail" },
    { action: "open_url", text: "https://example.com/new" },
  ]) {
    const { bus, prepare } = setup();
    const id = prepare(step);
    bus.effects.transition(id, "unknown");
    bus.replaceGoal("try another route");
    assert.throws(
      () =>
        bus.effects.prepare(step, {
          token: bus.goalToken(),
          app: "Mail",
          display: 2,
          frame: 99,
        }),
      UncertainEffect,
    );
  }
});

test("changing between open and switch cannot bypass an unknown app effect", () => {
  for (const action of ["open", "switch"]) {
    const { bus, token, prepare } = setup();
    const id = prepare({ action, text: "Mail" });
    bus.effects.transition(id, "unknown");
    assert.throws(
      () =>
        bus.effects.prepare(
          { action: action === "open" ? "switch" : "open", text: "Mail" },
          { token, app: "Mail", display: 2 },
        ),
      UncertainEffect,
    );
  }
});

test("effect evidence timestamps use the ledger clock and cannot be in the future", () => {
  let now = 100;
  const bus = new HarnessBus({ clock: () => now });
  bus.beginGoal("test");
  const id = bus.effects.prepare(
    { action: "press", text: "enter" },
    { token: bus.goalToken() },
  );
  bus.effects.transition(id, "dispatched");
  for (const at of [99, 101, Infinity, NaN, Date.now()])
    assert.equal(
      bus.effects.reconcile(id, {
        state: "verified",
        evidence: { type: "user", effectId: id, at, detail: "confirmed" },
      }),
      null,
    );
  now = 101;
  assert.equal(
    bus.effects.reconcile(id, {
      state: "verified",
      evidence: { type: "user", effectId: id, at: 101, detail: "confirmed" },
    }).state,
    "verified",
  );
});

test("foreground page evidence is scoped to the same current native browser", async () => {
  const { foregroundPage } = require("../app/pilot/effect-observation");
  let pid = 22,
    bundle = "/Applications/Safari.app",
    change = false;
  const driver = { active: () => pid, bundlePath: () => bundle };
  const read = async (options) => {
    assert.equal(options.preserveFragment, true);
    assert.equal(options.timeout, 350);
    if (change) pid = 33;
    return { url: "https://example.com/page?v=1#item" };
  };
  assert.deepEqual(await foregroundPage(driver, 1, { read }), {
    pid: 22,
    bundle,
    name: "Safari",
    url: "https://example.com/page?v=1#item",
  });
  change = true;
  assert.equal(await foregroundPage(driver, 1, { read }), null);
  bundle = "/Applications/Mail.app";
  assert.equal(
    await foregroundPage(driver, 1, {
      read: () => {
        throw Error("must not read");
      },
    }),
    null,
  );
  pid = 1;
  assert.equal(await foregroundPage(driver, 1, { read }), null);
});

test("noncooperative active-tab reads are cancelled without reviving a stale page", async () => {
  const { foregroundPage } = require("../app/pilot/effect-observation");
  const driver = {
    active: () => 22,
    bundlePath: () => "/Applications/Safari.app",
  };
  const controller = new AbortController();
  let started = false,
    release;
  const pending = foregroundPage(driver, 1, {
    signal: controller.signal,
    read: () => {
      started = true;
      return new Promise((r) => {
        release = r;
      });
    },
  });
  while (!started) await new Promise((r) => setImmediate(r));
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  release({ url: "https://example.com" });
});

test("URL effect verification requires exact path/query/fragment and cannot clear unknown or stale effects", () => {
  const { reconcilePage } = require("../app/pilot/effect-observation");
  const { bus, token, prepare } = setup();
  const url = "https://example.com/article?id=2#comments";
  const id = prepare({ action: "open_url", text: url });
  const page = { pid: 22, bundle: "/Applications/Safari.app", url };
  for (const other of [
    "https://example.com/article?id=3#comments",
    "https://example.com/article?id=2#top",
    "https://example.com.evil.test/article?id=2#comments",
  ])
    assert.deepEqual(reconcilePage(bus, token, { ...page, url: other }), []);
  assert.deepEqual(reconcilePage(bus, token, { url }), []);
  assert.deepEqual(
    reconcilePage(bus, token, page).map((r) => r.id),
    [id],
  );
  assert.equal(bus.effects.get(id).state, "verified");
  const uncertain = prepare({ action: "open_url", text: url });
  bus.effects.transition(uncertain, "unknown");
  assert.deepEqual(reconcilePage(bus, token, page), []);
  const old = prepare({ action: "open_url", text: "https://example.com/next" });
  bus.replaceGoal("new task");
  assert.deepEqual(
    reconcilePage(bus, token, { ...page, url: "https://example.com/next" }),
    [],
  );
  assert.deepEqual(
    reconcilePage(bus, bus.goalToken(), {
      ...page,
      url: "https://example.com/next",
    }),
    [],
  );
  assert.equal(bus.effects.get(old).state, "dispatched");
});
