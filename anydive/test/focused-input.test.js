const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const {
  preparation,
  verifiedContext,
  omitClick,
  policy,
} = require("../app/pilot/focused-input");
const { StructuredActions } = require("../app/pilot/structured-actions");

test("only explicit named-field focus preparation before a draft can be omitted", () => {
  const input =
    'expect "Draft visible"\ntarget "textfield:Message"\nclick 500,800\npaste "line1\\nline2"\ninspect';
  const steps = parse(input);
  assert.deepEqual(preparation(steps), { role: "textfield", name: "Message" });
  const result = omitClick(input, steps, "darwin");
  assert.deepEqual(
    result.steps.map((s) => s.action),
    ["paste", "inspect"],
  );
  assert.equal(result.steps[0].text, "line1\nline2");
  assert.equal(result.steps.expectation, "Draft visible");
  assert.equal(result.steps.target, "textfield:Message");
  for (const commands of [
    'click 500,800\npaste "text"',
    'target "Place caret at end"\nclick 500,800\npaste "text"',
    'target "button:Send"\nclick 500,800\npaste "text"',
    'target "textfield:Message"\ndouble 500,800\npaste "text"',
    'target "textfield:Message"\nclick 500,800\npaste "text"\npress enter',
    'target "textfield:Message"\ndelete "item"\nclick 500,800\npaste "text"',
    'target "textfield:Message"\nclick 500,800\npress cmd+a\npaste "text"',
  ])
    assert.equal(preparation(parse(commands)), null, commands);
  const relative = parse(input);
  relative[0].relative = true;
  assert.equal(preparation(relative), null);
  const planned = planBatch(
    input.replace("\ninspect", "\npress enter"),
    "darwin",
  );
  assert.equal(
    omitClick(planned.commands, planned.steps, "darwin").steps.some(
      (s) => s.action === "press",
    ),
    false,
    "discarded submission is never restored",
  );
  assert(require("../app/pilot/dsl").tool.description.includes(policy));
  assert(
    require("../app/pilot/desktop-actions").tool.description.includes(policy),
  );
});

test("focus reuse requires an independently verified step on this exact current frame and app", () => {
  const frame = { frame: 2, app: "Chat", displayId: 1, lane: "screen" };
  const row = {
    status: "verified",
    revision: 1,
    observedFrame: 2,
    observedApp: "Chat",
    displayId: 1,
    source: "screen",
  };
  const cycle = {
    token: { revision: 1 },
    memory: { rows: [row] },
    pending: null,
    needsRepair: false,
  };
  assert(verifiedContext(cycle, frame));
  for (const change of [
    { status: "not-achieved" },
    { status: "unverified" },
    { partial: true },
    { observedFrame: 1 },
    { revision: 0 },
    { observedApp: "Other" },
    { displayId: 2 },
    { source: "camera" },
    { observedApp: undefined },
  ])
    assert.equal(
      verifiedContext(
        { ...cycle, memory: { rows: [{ ...row, ...change }] } },
        frame,
      ),
      false,
    );
  assert.equal(verifiedContext({ ...cycle, pending: {} }, frame), false);
  assert.equal(verifiedContext({ ...cycle, needsRepair: true }, frame), false);
  assert.equal(verifiedContext(undefined, frame), false);
});

function fixture() {
  const control = {
    id: "composer",
    role: "textfield",
    name: "Message",
    x: 100,
    y: 700,
    width: 800,
    height: 250,
  };
  let app = "Chat",
    scope = 1;
  const calls = [];
  const access = {
    async run(method) {
      calls.push(method);
      if (method === "snapshot") return { window: "chat", controls: [control] };
      assert.equal(
        method,
        "focusState",
        "the fast path never navigates or activates",
      );
      return {
        window: "chat",
        targetFocused: true,
        focusedId: "composer",
        observedAt: performance.now(),
      };
    },
  };
  const router = new StructuredActions({
    access,
    foreground: () => app,
    context: () => scope,
  });
  const options = {
    app: "Chat",
    point: { x: 500, y: 800 },
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    signal: new AbortController().signal,
    check() {},
  };
  return {
    router,
    access,
    calls,
    control,
    options,
    app: (value) => {
      app = value;
    },
    scope: (value) => {
      scope = value;
    },
  };
}

test("native already-focused textfield returns a live binding without clicking or tabbing", async () => {
  const f = fixture();
  const binding = await f.router.focusedInput(
    { role: "textfield", name: "Message" },
    f.options,
  );
  assert.equal(binding.control.id, "composer");
  assert.deepEqual(f.calls, ["snapshot", "focusState"]);
  assert(await f.router.matchesFocus(binding, f.options));
  f.app("Other");
  assert.equal(await f.router.matchesFocus(binding, f.options), false);
});

for (const change of [
  "unfocused",
  "modal",
  "ambiguous",
  "outside",
  "foreground",
  "scope",
  "missing",
  "wrong-app",
  "unknown-app",
])
  test(`native reuse rejects ${change} instead of assuming auto-focus`, async () => {
    const f = fixture(),
      original = f.access.run;
    if (change === "outside") f.options.point.x = 50;
    if (change === "wrong-app") f.app("Other");
    if (change === "unknown-app") delete f.options.app;
    f.access.run = async (...args) => {
      const result = await original(...args);
      if (args[0] === "snapshot") {
        if (change === "missing") return null;
        if (change === "ambiguous")
          result.controls.push({ ...f.control, id: "other" });
        if (change === "foreground") f.app("Other");
        if (change === "scope") f.scope(2);
      } else {
        if (change === "unfocused") result.targetFocused = false;
        if (change === "modal") result.window = "modal";
      }
      return result;
    };
    assert.equal(
      await f.router.focusedInput(
        { role: "textfield", name: "Message" },
        f.options,
      ),
      null,
    );
  });
