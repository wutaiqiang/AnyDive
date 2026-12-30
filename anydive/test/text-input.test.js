const test = require("node:test");
const assert = require("node:assert/strict");
const { paste, needsClipboard } = require("../app/pilot/text-input");
const { parse, planBatch } = require("../app/pilot/dsl");
const { compile } = require("../app/pilot/desktop-actions");
const { execute } = require("../app/pilot/execute");
function fixture() {
  let text = "old clipboard",
    generation = 1,
    draft = "";
  const events = [],
    sent = [];
  const controller = new AbortController();
  const f = {
    events,
    sent,
    controller,
    signal: controller.signal,
    clipboard: {
      writeText(value) {
        text = value;
        generation++;
      },
      snapshot() {
        return { text, generation };
      },
    },
    driver: {
      press(key) {
        events.push(key);
        if (key === "primary+v") draft += text;
        if (key === "enter") {
          sent.push(draft);
          draft = "";
        }
      },
      type() {
        assert.fail("literal text must not use key chunks");
      },
    },
    check: async () => {},
    dispatch() {},
    get draft() {
      return draft;
    },
  };
  return f;
}
test("Mac literal typing preserves short ASCII queries under an IME without simulating composition keys", async () => {
  for (const text of ["GPU", "abc", "中文 GPU", "123", "👩🏽‍💻"]) {
    const f = fixture();
    const receipt = { completed: 0 };
    assert(needsClipboard({ action: "type", text }, { literalTyping: true }));
    await execute(
      parse(`type ${JSON.stringify(text)}`, "darwin"),
      {
        ...f,
        literalTyping: true,
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        point: () => ({ x: 0, y: 0 }),
        taken: () => false,
      },
      f.signal,
      receipt,
    );
    assert.deepEqual(f.events, ["primary+v"]);
    assert.equal(f.draft, text);
    assert.deepEqual(f.sent, []);
    assert.equal(receipt.completed, 1);
  }
});

test("literal-typing clipboard failure never falls back to IME keystrokes or submits the batch tail", async () => {
  const f = fixture();
  f.clipboard.snapshot = async () => ({ text: "wrong", generation: 1 });
  await assert.rejects(
    execute(
      parse('type "GPU"\npress enter', "darwin"),
      {
        ...f,
        literalTyping: true,
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        point: () => ({ x: 0, y: 0 }),
        taken: () => false,
      },
      f.signal,
      { completed: 0 },
    ),
    /No paste was sent/,
  );
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.sent, []);
});
test("literal paste preserves historical chunk boundary, emoji and all line breaks with zero sends", async () => {
  for (const text of [
    "first\n\n2️⃣《英伟达只投不做的生意，这家中国公司想接住》\nhttps://example.test/second",
    "a\r\nb\tc\u2028d\u2029e👨‍👩‍👧‍👦e\u0301",
    "第一段\n".repeat(1000),
  ]) {
    const f = fixture();
    await paste(text, f);
    assert.deepEqual(f.events, ["primary+v"]);
    assert.equal(f.draft, text);
    assert.deepEqual(f.sent, []);
    assert.equal(
      f.clipboard.snapshot().text,
      text,
      "no premature timer restoration",
    );
    f.driver.press("enter");
    assert.deepEqual(f.sent, [text]);
  }
  assert(needsClipboard({ action: "paste", text: "single" }));
  assert(needsClipboard({ action: "type", text: "a\nb" }));
  assert(!needsClipboard({ action: "type", text: "single" }));
});
test("clipboard missing, mismatch, write/read error and cancellation send no keys", async () => {
  for (const mode of [
    "missing",
    "write",
    "read",
    "mismatch",
    "abort-before",
    "abort-check",
  ]) {
    const f = fixture();
    if (mode === "missing") f.clipboard = undefined;
    if (mode === "write")
      f.clipboard.writeText = () => {
        throw Error("denied");
      };
    if (mode === "read")
      f.clipboard.snapshot = () => {
        throw Error("unavailable");
      };
    if (mode === "mismatch")
      f.clipboard.snapshot = () => ({ text: "partial", generation: 1 });
    if (mode === "abort-before") f.controller.abort();
    if (mode === "abort-check") f.check = async () => f.controller.abort();
    await assert.rejects(paste("full\ntext", f));
    assert.deepEqual(f.events, []);
  }
});
test("a user's intervening copy, even of identical text, and focus change veto the paste", async () => {
  for (const change of ["same", "other", "focus"]) {
    const f = fixture();
    let checks = 0;
    f.check = async () => {
      if (++checks !== 2) return;
      if (change === "focus") throw Error("focus changed");
      f.clipboard.writeText(change === "same" ? "full\ntext" : "user's copy");
    };
    await assert.rejects(paste("full\ntext", f));
    assert.deepEqual(f.events, []);
  }
});
test("a dispatch error/cancellation after OS input is never retried or restored", async () => {
  for (const cancel of [false, true]) {
    const f = fixture();
    const press = f.driver.press;
    f.driver.press = async (key) => {
      press(key);
      if (cancel) f.controller.abort();
      throw Error("native outcome unknown");
    };
    await assert.rejects(paste("literal\ntext", f));
    assert.deepEqual(f.events, ["primary+v"]);
    assert.equal(f.draft, "literal\ntext");
    assert.equal(f.clipboard.snapshot().text, "literal\ntext");
  }
});
test("both protocols cut multiline input before submit; invalid tail still executes nothing", async () => {
  const draft = "line1\nline2";
  const legacy = `expect "Message sent"\npaste ${JSON.stringify(draft)}\npress enter`;
  const typed = compile({
    expect: "Message sent",
    target: "",
    actions: [
      { action: "paste", text: draft },
      { action: "press", key: "enter", deletion: null },
    ],
  });
  for (const input of [legacy, typed]) {
    const batch = planBatch(input, "darwin");
    assert.equal(batch.steps.length, 1);
    assert(
      !batch.steps.expectation,
      "discarded send cannot define draft verification",
    );
    assert.match(batch.discarded, /press enter/);
    const f = fixture();
    const receipt = { completed: 0 };
    await execute(
      batch.steps,
      {
        ...f,
        point: () => ({ x: 0, y: 0 }),
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        taken: () => false,
        mode: "standard",
      },
      f.signal,
      receipt,
    );
    assert.deepEqual(f.sent, []);
    assert.equal(f.draft, draft);
    assert.equal(receipt.completed, 1);
    assert(!JSON.stringify(receipt).includes(draft));
    assert(!receipt.structuredEvidence, "key return is not draft verification");
  }
  assert.throws(() => planBatch(`${legacy}\nclick 2000,1`, "darwin"));
  assert.equal(
    planBatch('paste "https://example.test/"\npress enter', "darwin").steps
      .length,
    2,
  );
  assert.equal(parse('paste "one\\ntwo"')[0].text, "one\ntwo");
});

test("a refused paste never turns a settled Cmd+L prefix into an unknown effect", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("prepare an address");
  const f = fixture();
  f.clipboard.snapshot = () => ({ text: "different clipboard", generation: 1 });
  const receipt = { completed: 0 };
  await assert.rejects(
    execute(
      parse('hotkey cmd+l\npaste "target"\npress enter'),
      {
        ...f,
        point: () => ({ x: 0, y: 0 }),
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        taken: () => false,
        mode: "standard",
        effects: { ledger: bus.effects, context: { token: bus.goalToken() } },
      },
      f.signal,
      receipt,
    ),
    /No paste was sent/,
  );
  assert.deepEqual(f.events, ["meta+l"]);
  assert.equal(receipt.completed, 1);
  assert.equal(receipt.effects.length, 1);
  assert.equal(
    receipt.effects[0].state,
    "dispatched",
    "dispatch is not verified either",
  );
  assert.deepEqual(
    bus.effects.unresolved("desktop", bus.goalToken().goalId),
    [],
  );
});

test("a later native throw makes only its own effect unknown, not the settled prefix", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("prepare a draft");
  const f = fixture();
  const press = f.driver.press;
  f.driver.press = (key) => {
    press(key);
    if (key === "primary+v") throw Error("native result unknown");
  };
  const receipt = { completed: 0 };
  await assert.rejects(
    execute(
      parse('hotkey cmd+l\npaste "target"'),
      {
        ...f,
        point: () => ({ x: 0, y: 0 }),
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        taken: () => false,
        mode: "standard",
        effects: { ledger: bus.effects, context: { token: bus.goalToken() } },
      },
      f.signal,
      receipt,
    ),
    /native result unknown/,
  );
  assert.deepEqual(
    receipt.effects.map((r) => r.state),
    ["dispatched", "unknown"],
  );
  assert.equal(f.events.filter((e) => e === "primary+v").length, 1);
  assert.equal(
    bus.effects.unresolved("desktop", bus.goalToken().goalId).length,
    1,
  );
});

test("asynchronous Electron write/read APIs yield literal text, never a Promise comparison or early Paste", async () => {
  const f = fixture();
  const { snapshot } = require("../app/desktop-clipboard");
  const written = Promise.withResolvers();
  const writes = [];
  let nativeText = "old",
    generation = 1;
  f.clipboard = {
    async writeText(text) {
      writes.push(text);
      await written.promise;
      nativeText = text;
      generation++;
    },
    generation: () => generation,
    snapshot: () =>
      snapshot(
        async () => {
          await new Promise(setImmediate);
          return nativeText;
        },
        () => generation,
      ),
  };
  f.driver.press = (key) => {
    assert.equal(nativeText, "full\n正文");
    f.events.push(key);
  };
  const running = paste("full\n正文", f);
  await new Promise(setImmediate);
  assert.deepEqual(writes, ["full\n正文"]);
  assert.deepEqual(f.events, []);
  written.resolve();
  await running;
  assert.deepEqual(f.events, ["primary+v"]);
});

for (const phase of ["write", "first-read", "final-read"])
  test(`cancel during asynchronous clipboard ${phase} sends no late Paste`, async () => {
    const f = fixture();
    const pending = Promise.withResolvers();
    let reads = 0;
    f.clipboard.writeText =
      phase === "write" ? () => pending.promise : async () => {};
    f.clipboard.snapshot = async () => {
      if (++reads === (phase === "first-read" ? 1 : 2)) await pending.promise;
      return { text: "full", generation: 1 };
    };
    const running = paste("full", f);
    const rejected = assert.rejects(running, { name: "AbortError" });
    await new Promise(setImmediate);
    f.controller.abort();
    await rejected;
    pending.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(f.events, []);
  });

test("async clipboard read failures do not dispatch; focus/generation changes across readback remain guarded", async () => {
  for (const mode of [
    "write-reject",
    "read-reject",
    "focus",
    "final-generation",
  ]) {
    const f = fixture();
    let reads = 0,
      checks = 0,
      generation = 1;
    f.clipboard.writeText = async () => {
      if (mode === "write-reject") throw Error("permission");
    };
    f.clipboard.snapshot = async () => {
      if (mode === "read-reject") throw Error("permission");
      reads++;
      return { text: "full", generation };
    };
    f.clipboard.generation = () => generation;
    f.check = async () => {
      checks++;
      if (reads === 2 && mode === "focus")
        throw Error("focus changed during read");
      if (checks === 3 && mode === "final-generation") generation++;
    };
    await assert.rejects(paste("full", f));
    assert.deepEqual(f.events, []);
  }
});
