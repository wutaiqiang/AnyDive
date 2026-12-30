const test = require("node:test");
const assert = require("node:assert/strict");
const { navigate, targetFor } = require("../app/pilot/focus-navigation");
const { StructuredActions } = require("../app/pilot/structured-actions");
const { parse, planBatch } = require("../app/pilot/dsl");
const { compile, tool } = require("../app/pilot/desktop-actions");
const { execute } = require("../app/pilot/execute");
const { EffectLedger } = require("../app/harness/effect-ledger");
const { HarnessBus } = require("../app/harness/bus");
const { InputArbiter } = require("../app/harness/input-arbiter");

function fixture({
  order = ["document", "cancel", "target"],
  role = "textfield",
  name = "搜索",
  start = 0,
} = {}) {
  const events = [],
    reads = [],
    controls = [{ id: "target", role, name }];
  let index = start,
    app = "Mail",
    epoch = 1;
  const f = {
    events,
    reads,
    controls,
    controller: new AbortController(),
    app: (v) => {
      app = v;
    },
    epoch: (v) => {
      epoch = v;
    },
    focus: (id) => {
      index = order.indexOf(id);
    },
    get index() {
      return index;
    },
  };
  f.access = {
    async run(method, request) {
      reads.push(method);
      if (method === "snapshot")
        return { window: "w1", controls: [...controls] };
      if (method === "focusState") {
        if (
          request.window !== "w1" ||
          !controls.some((row) => row.id === request.control.id)
        )
          return null;
        return {
          window: "w1",
          focusedId: order[index],
          targetFocused: order[index] === request.control.id,
          canTab: order[index] !== "editor",
          observedAt: performance.now(),
        };
      }
      throw Error("Unexpected native operation " + method);
    },
  };
  f.press = (key) => {
    events.push(["key", key]);
    index = (index + (key === "tab" ? 1 : -1) + order.length) % order.length;
  };
  f.router = new StructuredActions({
    access: f.access,
    foreground: () => app,
    context: () => epoch,
  });
  f.step = parse(`focus_next ${JSON.stringify(role + ":" + name)}`)[0];
  f.options = { signal: f.controller.signal, check() {}, pressKey: f.press };
  return f;
}

test("typed focus actions compile to the shared executor; raw Tab and activation retain boundaries", () => {
  const args = {
    actions: [
      { action: "focus_next", text: "textfield:Search" },
      { action: "type", text: "北京 新闻" },
      { action: "press", key: "enter", deletion: null },
    ],
    expect: "",
    target: "",
  };
  const text = compile(args);
  assert.equal(planBatch(text).steps.length, 3);
  assert.equal(
    planBatch('focus_previous "button:Next"\npress enter\ntype "new screen"')
      .steps.length,
    2,
  );
  assert.equal(planBatch('press tab\ntype "blind"').steps.length, 1);
  assert.equal(
    planBatch('focus_next "textfield:Search"\npress tab\ntype "blind"').steps
      .length,
    1,
  );
  assert.equal(
    planBatch('activate "button:Search"\ntype "blind"').steps.length,
    1,
  );
  assert.equal(
    planBatch('hotkey meta+f\nfocus_next "textfield:Search"').steps.length,
    1,
  );
  assert(
    tool.parameters.properties.actions.items.anyOf.some((s) =>
      s.properties.action.enum.includes("focus_next"),
    ),
  );
  for (const bad of [
    'focus_next "javascript:bad"',
    'focus_next "textfield:"',
    'focus_next "textfield:Search" 50',
    'keydown shift\nfocus_next "button:Next"\nkeyup shift',
  ])
    assert.throws(() => parse(bad));
  assert.equal(targetFor("button:\nSend"), null);
  const { signature } = require("../app/pilot/action-semantics");
  assert.notEqual(
    signature(parse('focus_next "textfield:Search"')[0]),
    signature(parse('focus_next "textfield:Reply"')[0]),
  );
});

test("one local call crosses intermediate controls with fresh focus per key, without clicks or model calls", async () => {
  for (const name of ["Search", "收件人", "联系人查找", "网址", "回复内容"]) {
    const f = fixture({ name });
    const result = await f.router.run(f.step, f.options);
    assert.equal(result.status, "verified");
    assert.deepEqual(f.events, [
      ["key", "tab"],
      ["key", "tab"],
    ]);
    assert.equal(result.keyCount, 2);
    assert.equal(f.reads.filter((v) => v === "snapshot").length, 1);
    assert.deepEqual(
      result.trace.map((r) => r.state),
      ["moved", "target"],
    );
    assert.equal(result.evidence.source, "native-ax-focus");
    assert.equal(
      await f.router.matchesFocus(result.focusBinding, f.options),
      true,
    );
  }
});

test("already-focused targets need no key or preparatory click; reverse traversal uses Shift+Tab", async () => {
  const ready = fixture({ start: 2 });
  const result = await ready.router.run(ready.step, ready.options);
  assert.equal(result.status, "verified");
  assert.equal(result.keyCount, 0);
  assert.deepEqual(ready.events, []);
  const reverse = fixture();
  const back = await reverse.router.run(
    { ...reverse.step, action: "focus_previous" },
    reverse.options,
  );
  assert.equal(back.status, "verified");
  assert.deepEqual(reverse.events, [["key", "shift+tab"]]);
});

test("missing/ambiguous focus targets and unsafe editors return alternate-route results, never activation", async () => {
  for (const setup of [
    (f) => f.controls.splice(0),
    (f) => f.controls.push({ ...f.controls[0], id: "duplicate" }),
  ]) {
    const f = fixture();
    setup(f);
    assert.equal(
      (await f.router.run(f.step, f.options)).status,
      "not-dispatched",
    );
    assert.deepEqual(f.events, []);
  }
  const f = fixture({ order: ["editor", "target"] });
  const result = await f.router.run(f.step, f.options);
  assert.equal(result.failureKind, "unavailable");
  assert.deepEqual(f.events, []);
});

test("delayed focus settles without sending a second Tab; real no-progress returns after one attempt", async () => {
  for (const delayed of [true, false]) {
    let now = 0,
      reads = 0,
      keys = 0;
    const control = { id: "target", role: "button", name: "Next" };
    const result = await navigate(
      { action: "focus_next", text: "button:Next" },
      {
        signal: new AbortController().signal,
        current: () => true,
        clock: () => now,
        wait: async (ms) => {
          now += ms;
        },
        pressKey: async () => {
          keys++;
        },
        access: {
          async run(method) {
            if (method === "snapshot")
              return { window: "w", controls: [control] };
            reads++;
            const done = delayed && reads > 3;
            return {
              window: "w",
              focusedId: done ? "target" : "old",
              targetFocused: done,
              canTab: true,
              observedAt: now,
            };
          },
        },
      },
    );
    assert.equal(keys, 1);
    assert.equal(result.status, delayed ? "verified" : "incomplete");
    assert(reads > 1);
  }
});

test("cycles, local step budgets and elapsed budgets do not refill themselves or pause the goal", async () => {
  const cycle = fixture({ order: ["a", "b"] });
  const result = await cycle.router.run(cycle.step, cycle.options);
  assert.equal(result.status, "incomplete");
  assert.equal(result.keyCount, 2);
  assert.match(result.reason, /previously visited/);
  const many = fixture({
    order: Array.from({ length: 30 }, (_, i) => "c" + i),
  });
  const capped = await many.router.run(many.step, many.options);
  assert.equal(capped.keyCount, 8);
  assert.equal(capped.status, "incomplete");
  assert.equal(
    capped.failureKind,
    "transient",
    "local budget with measured movement is not an excluded interface",
  );
  const long = fixture({
    order: [...Array.from({ length: 10 }, (_, i) => "c" + i), "target"],
  });
  const prefix = await long.router.run(long.step, long.options);
  assert.equal(prefix.status, "incomplete");
  assert.equal(long.index, 8);
  const continued = await long.router.run(long.step, long.options);
  assert.equal(continued.status, "verified");
  assert.equal(
    continued.keyCount,
    2,
    "continue from the measured focus, not the initial control",
  );
  let now = 0;
  const timed = fixture({ order: ["a", "b", "c", "target"] });
  const timedResult = await navigate(timed.step, {
    access: timed.access,
    current: () => true,
    signal: timed.controller.signal,
    clock: () => now,
    pressKey: (key) => {
      now += 1600;
      timed.press(key);
    },
  });
  assert.equal(timedResult.keyCount, 1);
  assert.equal(timedResult.status, "incomplete");
});

test("context replacement, missing readback and cancellation cannot continue an old local loop", async () => {
  for (const kind of ["epoch", "lost", "abort"]) {
    const f = fixture();
    const original = f.access.run;
    f.access.run = async (method, input) => {
      const result = await original(method, input);
      if (method === "focusState" && f.events.length) {
        if (kind === "epoch") f.epoch(2);
        else if (kind === "abort") f.controller.abort();
        else return null;
      }
      return result;
    };
    const pending = f.router.run(f.step, f.options);
    if (kind === "abort") await assert.rejects(pending, { name: "AbortError" });
    else assert.equal((await pending).status, "unknown");
    assert.equal(f.events.length, 1);
  }
});

function executor(f) {
  const bus = new HarnessBus();
  bus.beginGoal("Fill the intended search field and submit");
  const ledger = new EffectLedger(),
    arbiter = new InputArbiter();
  const ctx = {
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => null,
    driver: {
      keyAgeMs: () => Infinity,
      clickAgeMs: () => Infinity,
      press: (key) =>
        ["tab", "shift+tab"].includes(key)
          ? f.press(key)
          : f.events.push(["key", key]),
      type: (text) => f.events.push(["type", text]),
    },
    ensureFocus: async () => true,
    effects: {
      ledger,
      context: { token: bus.goalToken(), app: "Mail", display: 1 },
    },
    acquireInput: (signal) => arbiter.acquire({ source: "pilot", signal }),
    structuredAction: (...args) => f.router.run(...args),
    verifyFocusBinding: (...args) => f.router.matchesFocus(...args),
  };
  return { ctx, bus, ledger, arbiter };
}

test("verified focus, select-all, text and explicit submit execute in one batch under one input lease", async () => {
  const f = fixture(),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  await execute(
    planBatch(
      'focus_next "textfield:搜索"\nhotkey meta+a\ntype "北京新闻"\npress enter',
    ).steps,
    host.ctx,
    f.controller.signal,
    receipt,
  );
  assert.deepEqual(f.events, [
    ["key", "tab"],
    ["key", "tab"],
    ["key", "meta+a"],
    ["type", "北京新闻"],
    ["key", "enter"],
  ]);
  assert.equal(receipt.completed, 4);
  assert.equal(receipt.interfaces[0].keyCount, 2);
  assert.equal(
    receipt.structuredEvidence,
    undefined,
    "focus proof is not proof of typing or submission",
  );
  assert.equal(host.ledger.context()[0].state, "verified");
  assert(
    host.ledger
      .context()
      .slice(1)
      .every((r) => r.state === "dispatched"),
  );
  assert.equal(host.arbiter.active, null);
  assert.equal(host.bus.goalCurrent().status, "active");
});

test("already-focused input skips Tab without manufacturing a dispatched focus effect", async () => {
  const f = fixture({ start: 2 }),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  await execute(
    planBatch('focus_next "textfield:搜索"\ntype "hello"').steps,
    host.ctx,
    f.controller.signal,
    receipt,
  );
  assert.deepEqual(f.events, [["type", "hello"]]);
  assert.equal(receipt.interfaces[0].keyCount, 0);
  assert.equal(host.ledger.context().length, 1);
  assert.match(host.ledger.context()[0].action, /^type /);
});

test("changed native focus blocks only the dependent suffix; earlier focus progress is retained", async () => {
  const f = fixture(),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  let entries = 0;
  host.ctx.ensureFocus = async () => {
    if (++entries === 2) f.focus("cancel");
    return true;
  };
  await assert.rejects(
    execute(
      planBatch('focus_next "textfield:搜索"\ntype "must not type"').steps,
      host.ctx,
      f.controller.signal,
      receipt,
    ),
    /no longer has native focus/,
  );
  assert.equal(receipt.completed, 1);
  assert.equal(host.ledger.context()[0].state, "verified");
  assert(!f.events.some(([op]) => op === "type"));
  assert.equal(host.arbiter.active, null);
});

test("typing chunks recheck focus; button focus cannot authorize text replacement", async () => {
  const f = fixture(),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  host.ctx.driver.type = (text) => {
    f.events.push(["type", text]);
    f.focus("cancel");
  };
  await assert.rejects(
    execute(
      planBatch(
        `focus_next "textfield:搜索"\ntype ${JSON.stringify("x".repeat(121))}`,
      ).steps,
      host.ctx,
      f.controller.signal,
      receipt,
    ),
    /native focus/,
  );
  assert.equal(receipt.partialCharacters, 60);
  assert.equal(f.events.filter(([op]) => op === "type").length, 1);
  const b = fixture({ role: "button", start: 2 }),
    bound = executor(b);
  await assert.rejects(
    execute(
      planBatch('focus_next "button:搜索"\ntype "not a field"').steps,
      bound.ctx,
      b.controller.signal,
      { frame: 1, completed: 0 },
    ),
    /editable control/,
  );
  assert.deepEqual(b.events, []);
});

test("confirmed cyclic navigation yields failed local evidence and a new route, not unknown-success or a paused goal", async () => {
  const f = fixture({ order: ["a", "b"] }),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  await execute(
    parse('focus_next "textfield:搜索"'),
    host.ctx,
    f.controller.signal,
    receipt,
  );
  assert.equal(receipt.completed, 0);
  assert.equal(receipt.notDispatched, false);
  assert.equal(receipt.interfaces[0].keyCount, 2);
  assert.equal(host.ledger.context()[0].state, "failed");
  assert.equal(host.bus.goalCurrent().status, "active");
  assert.equal(host.arbiter.active, null);
});

test("manual takeover between local Tabs and goal cancellation stop further input and release the lease", async () => {
  for (const cancel of [false, true]) {
    const f = fixture(),
      host = executor(f);
    host.ctx.taken = () => (f.events.length ? "Paused · Pointer moved" : null);
    if (cancel) {
      host.ctx.taken = () => null;
      host.ctx.driver.press = (key) => {
        f.press(key);
        f.controller.abort();
      };
    }
    await assert.rejects(
      execute(
        parse('focus_next "textfield:搜索"'),
        host.ctx,
        f.controller.signal,
        { frame: 1, completed: 0 },
      ),
    );
    assert.equal(f.events.length, 1);
    assert.equal(host.arbiter.active, null);
  }
});

test("an app/context change after success invalidates the ephemeral focus binding", async () => {
  for (const kind of ["app", "epoch"]) {
    const f = fixture({ start: 2 });
    const result = await f.router.run(f.step, f.options);
    if (kind === "app") f.app("Other app");
    else f.epoch(5);
    assert.equal(
      await f.router.matchesFocus(result.focusBinding, f.options),
      false,
    );
  }
});

function formFixture() {
  const f = fixture({ order: ["document", "first", "help", "second", "save"] });
  f.controls.splice(
    0,
    f.controls.length,
    { id: "first", role: "textfield", name: "First" },
    { id: "second", role: "textfield", name: "Second" },
    { id: "save", role: "button", name: "Save draft" },
  );
  return f;
}

test("multiple bound fields share one batch in both protocols, stopping after activation", async () => {
  const actions = [
    { action: "focus_next", text: "textfield:First" },
    { action: "type", text: "alpha" },
    { action: "focus_next", text: "textfield:Second" },
    { action: "hotkey", key: "meta+a" },
    { action: "type", text: "beta" },
    { action: "focus_next", text: "button:Save draft" },
    { action: "press", key: "enter" },
  ];
  const legacy =
    'focus_next "textfield:First"\ntype "alpha"\nfocus_next "textfield:Second"\nhotkey meta+a\ntype "beta"\nfocus_next "button:Save draft"\npress enter';
  for (const commands of [legacy, compile({ actions })]) {
    const f = formFixture(),
      host = executor(f),
      receipt = { frame: 1, completed: 0 };
    const plan = planBatch(commands);
    assert.equal(plan.steps.length, 7);
    await execute(plan.steps, host.ctx, f.controller.signal, receipt);
    assert.deepEqual(f.events, [
      ["key", "tab"],
      ["type", "alpha"],
      ["key", "tab"],
      ["key", "tab"],
      ["key", "meta+a"],
      ["type", "beta"],
      ["key", "tab"],
      ["key", "enter"],
    ]);
    assert.equal(receipt.completed, 7);
    assert.deepEqual(
      receipt.interfaces.map((row) => [row.stepIndex, row.keyCount]),
      [
        [0, 1],
        [2, 2],
        [5, 1],
      ],
    );
    assert.equal(f.reads.filter((op) => op === "snapshot").length, 3);
    assert.equal(receipt.structuredEvidence, undefined);
    assert.equal(
      host.ledger.context().filter((row) => row.state === "verified").length,
      3,
    );
    assert.equal(host.arbiter.active, null);
    assert.equal(
      planBatch(commands + '\nfocus_next "textfield:First"\ntype "unseen page"')
        .steps.length,
      7,
    );
  }
});

test("reverse multi-field navigation retains input receipts without certifying earlier edits", async () => {
  const f = formFixture(),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  f.focus("second");
  await execute(
    planBatch(
      'focus_next "textfield:Second"\ntype "beta"\nfocus_previous "textfield:First"',
    ).steps,
    host.ctx,
    f.controller.signal,
    receipt,
  );
  assert.deepEqual(f.events, [
    ["type", "beta"],
    ["key", "shift+tab"],
    ["key", "shift+tab"],
  ]);
  assert.equal(receipt.completed, 3);
  assert.equal(
    receipt.structuredEvidence,
    undefined,
    "last focus cannot verify preceding input",
  );
  assert.deepEqual(
    host.ledger.context().map((row) => row.state),
    ["dispatched", "verified"],
  );
});

test("changed window/context or replaced controls between stages leave completed input intact", async () => {
  for (const change of ["window", "control", "app", "epoch"]) {
    const f = formFixture(),
      host = executor(f),
      receipt = { frame: 1, completed: 0 };
    const original = f.access.run;
    f.access.run = async (method, request) => {
      const row = await original(method, request);
      if (method === "snapshot" && f.events.some(([op]) => op === "type")) {
        if (change === "window") return { ...row, window: "modal" };
        if (change === "control")
          return {
            ...row,
            controls: row.controls.map((c) =>
              c.id === "first" ? { ...c, id: "replacement" } : c,
            ),
          };
      }
      return row;
    };
    host.ctx.driver.type = (text) => {
      f.events.push(["type", text]);
      if (change === "app") f.app("Other");
      if (change === "epoch") f.epoch(2);
    };
    await execute(
      planBatch(
        'focus_next "textfield:First"\ntype "alpha"\nfocus_next "textfield:Second"\ntype "must not type"',
      ).steps,
      host.ctx,
      f.controller.signal,
      receipt,
    );
    assert.deepEqual(
      f.events,
      [
        ["key", "tab"],
        ["type", "alpha"],
      ],
      change,
    );
    assert.equal(receipt.completed, 2);
    assert.equal(receipt.failedIndex, 2);
    assert.equal(receipt.failureKind, "stale-context");
    assert.equal(receipt.structuredEvidence, undefined);
    assert.equal(host.bus.goalCurrent().status, "active");
    assert.equal(host.arbiter.active, null);
  }
});

test("multi-stage batches are fully parsed before any execution and cannot cross submission directly", async () => {
  const f = formFixture(),
    host = executor(f),
    receipt = { frame: 1, completed: 0 };
  assert.throws(() =>
    planBatch(
      'focus_next "textfield:First"\ntype "alpha"\nfocus_next "textfield:Second"\npress unsupported_key',
    ),
  );
  assert.deepEqual(f.events, []);
  await assert.rejects(
    execute(
      parse(
        'focus_next "textfield:First"\npress enter\nfocus_next "textfield:Second"\ntype "unseen"',
      ),
      host.ctx,
      f.controller.signal,
      receipt,
    ),
    /submitted\/activated/,
  );
  assert.deepEqual(f.events, [
    ["key", "tab"],
    ["key", "enter"],
  ]);
  assert.equal(receipt.completed, 2);
  assert.equal(host.arbiter.active, null);
});
