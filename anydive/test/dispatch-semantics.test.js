const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");
const { execute } = require("../app/pilot/execute");
const { EffectLedger } = require("../app/harness/effect-ledger");

test("predicted repeated navigation is cut into one observed step, not rejected as a whole", () => {
  for (const platform of ["darwin", "win32", "linux"]) {
    for (const line of ["press tab", "hotkey shift+tab", "scroll 400"]) {
      const command = Array(8).fill(line).join("\n");
      assert.throws(() => parse(command, platform), /Invalid command/);
      const batch = planBatch(command, platform);
      assert.equal(batch.commands, line);
      assert.equal(batch.steps.length, 1);
      assert.equal(batch.discarded, Array(7).fill(line).join("\n"));
      assert(batch.barrier);
    }
    assert.throws(() =>
      planBatch(Array(4).fill("press left").join("\n"), platform),
    );
    // Deferral applies only to repeated discarded work, never syntax,
    // unsafe shell input, held state or an explicit deletion marker.
    for (const tail of [
      'type "sudo ls"',
      "keydown shift",
      'delete "file"',
      "nonsense",
    ]) {
      assert.throws(() => planBatch("press tab\n" + tail, platform));
    }
  }
});

function fixture() {
  const sent = [],
    approvals = [],
    ledger = new EffectLedger();
  let editable = true;
  const ctx = {
    driver: { press: (key) => sent.push(key) },
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    point: () => ({ x: 10, y: 10 }),
    taken: () => false,
    ensureFocus: async () => true,
    editableFocus: () => editable,
    approve: async (label) => {
      approvals.push(label);
      return false;
    },
    effects: {
      ledger,
      context: {
        token: { scope: "desktop", goalId: 1, revision: 1 },
        app: "Editor",
        display: 1,
      },
    },
  };
  return {
    ctx,
    sent,
    approvals,
    ledger,
    setEditable: (value) => {
      editable = value;
    },
  };
}

test("the real select-delete-escape batch edits a proven field without a destructive confirmation", async () => {
  const f = fixture();
  const steps = parse(
    "hotkey cmd+a\npress delete\npress escape\nobserve 250",
    "darwin",
  );
  const receipt = { completed: 0, frame: 15 };
  await execute(steps, f.ctx, new AbortController().signal, receipt);
  assert.deepEqual(f.sent, ["meta+a", "delete", "escape"]);
  assert.deepEqual(f.approvals, []);
  assert.equal(receipt.completed, 4);
  assert.equal(
    steps[1].deletion,
    "delete",
    "proof must not persist by modifying the stored prediction",
  );
  assert.equal(f.ledger.rows.get(receipt.effectIds[1]).action, "press delete");
});

test("editable proof can arrive asynchronously from the isolated AX process", async () => {
  const f = fixture();
  let reads = 0;
  f.ctx.editableFocus = async () => {
    reads++;
    return true;
  };
  await execute(
    parse("press delete", "darwin"),
    f.ctx,
    new AbortController().signal,
    { completed: 0 },
  );
  assert.equal(reads, 2);
  assert.deepEqual(f.sent, ["delete"]);
  assert.deepEqual(f.approvals, []);
});

test("cancellation during async editable proof cannot dispatch Delete or ask stale approval", async () => {
  const f = fixture(),
    controller = new AbortController();
  f.ctx.editableFocus = async () => {
    controller.abort();
    return true;
  };
  await assert.rejects(
    execute(parse("press delete"), f.ctx, controller.signal, { completed: 0 }),
    { name: "AbortError" },
  );
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.approvals, []);
});

test("explicit deletion and modified keys still need approval even in a field", async () => {
  for (const command of [
    'delete "file"\npress delete',
    "hotkey cmd+delete",
    "hotkey cmd+backspace",
  ]) {
    const f = fixture();
    await assert.rejects(
      execute(parse(command, "darwin"), f.ctx, new AbortController().signal, {
        completed: 0,
      }),
      /Deletion cancelled/,
    );
    assert.equal(f.approvals.length, 1);
    assert.deepEqual(f.sent, []);
  }
});

test("missing or noneditable native focus cannot waive the Delete confirmation", async () => {
  for (const state of [false, undefined]) {
    const f = fixture();
    if (state === undefined) delete f.ctx.editableFocus;
    else f.setEditable(false);
    await assert.rejects(
      execute(parse("press delete"), f.ctx, new AbortController().signal, {
        completed: 0,
      }),
      /Deletion cancelled/,
    );
    assert.equal(f.approvals.length, 1);
    assert.deepEqual(f.sent, []);
  }
});

test("a focus change across an awaited pre-dispatch hook sends no Delete and asks no stale question", async () => {
  const f = fixture();
  f.ctx.beforeScroll = async () => {
    f.setEditable(false);
  };
  await assert.rejects(
    execute(parse("press delete"), f.ctx, new AbortController().signal, {
      completed: 0,
    }),
    /Editable focus changed/,
  );
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.approvals, []);
});

test("editable context does not permit replaying an unknown text edit", async () => {
  const f = fixture();
  f.ctx.driver.press = (key) => {
    f.sent.push(key);
    throw Error("native reply lost");
  };
  const run = () =>
    execute(parse("press delete"), f.ctx, new AbortController().signal, {
      completed: 0,
    });
  await assert.rejects(run(), /native reply lost/);
  await assert.rejects(run(), /previous matching input/);
  f.setEditable(false);
  await assert.rejects(run(), /previous matching input/);
  await assert.rejects(
    execute(
      parse('delete "record"\npress delete'),
      f.ctx,
      new AbortController().signal,
      { completed: 0 },
    ),
    /previous matching input/,
  );
  assert.deepEqual(f.sent, ["delete"]);
  assert.deepEqual(f.approvals, []);
});

test("unknown clipboard dispatch is retained and cannot be blindly replayed", async () => {
  const f = fixture();
  let value = "",
    generation = 0;
  f.ctx.clipboard = {
    writeText(text) {
      value = text;
      generation++;
    },
    snapshot() {
      return { text: value, generation };
    },
  };
  f.ctx.driver.press = (key) => {
    f.sent.push(key);
    throw Error("native paste receipt lost");
  };
  const receipt = { completed: 0, frame: 1 };
  const steps = parse('paste "first\\nsecond"');
  await assert.rejects(
    execute(steps, f.ctx, new AbortController().signal, receipt),
    /receipt lost/,
  );
  assert.equal(f.ledger.get(receipt.effectIds[0]).state, "unknown");
  assert(!JSON.stringify(f.ledger.context()).includes("first"));
  await assert.rejects(
    execute(steps, f.ctx, new AbortController().signal, { completed: 0 }),
    /previous matching input/,
  );
  assert.deepEqual(f.sent, ["primary+v"]);
});
