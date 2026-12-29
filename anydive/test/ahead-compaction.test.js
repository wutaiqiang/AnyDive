const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Conversation } = require("../app/pilot/conversation");
const compact = require("../app/pilot/ahead-compaction");
const { memoryList } = require("../app/pilot/memory-reply");
const epoch = 1700000000000;
const owner = { id: "owner", role: "owner" };
const attribution = {
  speakerIdentity: owner,
  goal: { scope: "desktop", goalId: 1, revision: 1 },
};
const add = (c, text, status = "answered", options = attribution) =>
  c.finish(c.start(), text, "已按这一轮要求回复", status, options);
const answer = (input) => ({
  text: JSON.stringify(
    input.turns.map((row) => ({ id: row.id, text: row.request })),
  ),
});
const wire = {
  summarize: async (_model, _prompt, data) => answer(JSON.parse(data)),
};
function fixture(t, count = 18) {
  let time = epoch;
  const c = new Conversation({ now: () => time });
  t.after(() => c.clear());
  for (let i = 0; i < count; i++) {
    add(c, `历史纠正 ${i}，这一条保留原来的时间`);
    time += 100;
  }
  return {
    c,
    tick: (ms) => {
      time += ms;
    },
  };
}

test("AOT prepares B without changing A, then atomically adopts only covered history with original times", async (t) => {
  const { c, tick } = fixture(t);
  const original = structuredClone(c.turns),
    revision = c.contextRevision;
  await c.prepareCompaction(wire, "fixture");
  assert(c.preparedCompaction);
  assert.equal(c.contextRevision, revision);
  assert.deepEqual(c.turns, original);
  assert.deepEqual(c.notes, []);
  const ids = c.preparedCompaction.rows.map((row) => row.id);
  assert.deepEqual(ids, [1, 2, 3, 4, 5, 6]);
  tick(1000);
  const context = c.context("历史纠正");
  assert.equal(c.contextRevision, revision + 1);
  assert.deepEqual(
    c.notes.map((row) => row.id),
    ids,
  );
  assert.deepEqual(
    c.notes.map((row) => row.time),
    original.slice(0, 6).map((row) => row.time),
  );
  assert.equal(c.turns.length, 12);
  assert.equal(
    context.historySnapshot.preparedAt + 1000,
    context.historySnapshot.adoptedAt,
  );
  assert.deepEqual(context.historySnapshot.sourceIds, ids);
  assert.match(context.timePolicy, /ORIGINAL/);
  assert.equal(c.commitCompaction(), false);
  assert.equal(c.active, null);
});

test("ready compaction preserves new renderer receipts and the next admitted correction verbatim", async (t) => {
  const { c } = fixture(t);
  await c.prepareCompaction(wire, "fixture");
  c.recordEffect("画鸟", "Renderer finished bird on the right", {
    ...attribution,
    generation: c.generation,
  });
  add(c, "不是左边，是鸟的右边写 2027");
  assert.equal(c.notes.length, 6);
  assert(
    c.turns.some(
      (row) => row.effectReceipt && row.answer.includes("bird on the right"),
    ),
  );
  assert.equal(c.turns.at(-1).request, "不是左边，是鸟的右边写 2027");
  assert.equal(c.turns.at(-1).speakerIdentity.id, "owner");
  assert.equal(c.paused, undefined);
});

test("every speaker/scope keeps recent raw turns; unresolved rows, receipts and references are not compacted", async (t) => {
  const { c } = fixture(t, 0);
  add(c, "需要你确认", "clarification");
  add(c, "目标暂停", "paused");
  add(c, "未知结果", "answered", { ...attribution, uncertain: true });
  add(c, "旧预览", "preview");
  add(c, "取消了", "cancelled");
  add(c, "长期指代");
  c.references = [
    { id: 6, field: "request", kind: "object", quote: "长期指代" },
  ];
  for (let i = 0; i < 10; i++) add(c, `主人桌面 ${i}`);
  for (let i = 0; i < 5; i++)
    add(c, `来宾聊天 ${i}`, "answered", {
      speakerIdentity: { id: "guest", role: "guest" },
      goal: { scope: "call:guest", goalId: 2, revision: 1 },
    });
  for (let i = 0; i < 8; i++)
    c.recordEffect("render", "completed", {
      ...attribution,
      generation: c.generation,
    });
  const candidate = compact.plan(c);
  assert(candidate);
  assert.deepEqual(
    candidate.rows.map((row) => row.id),
    [7, 8, 9, 10],
  );
  await c.prepareCompaction(wire, "fixture");
  c.commitCompaction();
  assert.equal(
    c.turns.filter((row) => row.speakerIdentity?.id === "guest").length,
    5,
  );
  assert.equal(c.turns.filter((row) => row.effectReceipt).length, 8);
  assert(c.turns.some((row) => row.status === "clarification"));
  assert(c.turns.some((row) => row.uncertain));
});

test("missing, repeated or unknown coverage never deletes original history", async (t) => {
  for (const change of [
    (rows) => rows.slice(1),
    (rows) => [...rows.slice(1), rows[1]],
    (rows) => [...rows.slice(1), { id: 999, text: "fabricated" }],
    (rows) => rows.map((row) => ({ ...row, text: "" })),
  ]) {
    const { c } = fixture(t),
      before = structuredClone(c.turns),
      events = [];
    await c.prepareCompaction(
      {
        summarize: async (_m, _p, data) => ({
          text: JSON.stringify(
            change(JSON.parse(answer(JSON.parse(data)).text)),
          ),
        }),
      },
      "fixture",
      (_kind, event) => events.push(event),
    );
    assert.equal(c.preparedCompaction, null);
    assert.equal(events.at(-1).status, "invalid");
    assert.deepEqual(c.turns, before);
    assert.deepEqual(c.notes, []);
  }
});

test("clear, opt-out, expiration, new references or edited source rows invalidate prepared candidates", async (t) => {
  for (const mutate of [
    ({ c }) => c.clear(),
    ({ c }) => c.configure({ summarize: false }),
    ({ tick }) => tick(61 * 60000),
    ({ c }) => {
      c.turns[0].answer = "new outcome";
    },
    ({ c }) => {
      c.references = [{ id: 1 }];
    },
    ({ c }) => {
      c.notes = [{ id: 999, text: "new notes" }];
    },
  ]) {
    const f = fixture(t);
    await f.c.prepareCompaction(wire, "fixture");
    mutate(f);
    assert.equal(f.c.commitCompaction(), false);
    assert(!f.c.notes.some((row) => row.id === 1));
  }
});

test("foreground preempts noncooperative compaction promptly; late output cannot publish or clear a new worker", async (t) => {
  const { c } = fixture(t),
    late = Promise.withResolvers(),
    started = Promise.withResolvers();
  let signal;
  const work = c.prepareCompaction(
    {
      summarize: (_m, _p, data, s) => {
        signal = s;
        started.resolve(data);
        return late.promise;
      },
    },
    "fixture",
  );
  const data = await started.promise;
  const foreground = c.start();
  assert(signal.aborted);
  await work;
  assert.equal(c.preparedCompaction, null);
  c.finish(foreground, "纠正成 2027", "好的", "answered", attribution);
  const next = Promise.withResolvers();
  const newer = c.prepareCompaction(
    { summarize: () => next.promise },
    "fixture",
  );
  const job = c.background;
  late.resolve(answer(JSON.parse(data)));
  await new Promise(setImmediate);
  assert.equal(c.background, job);
  assert.equal(c.preparedCompaction, null);
  c.cancelBackground("preempted");
  next.resolve({ text: "[]" });
  await newer;
  assert.equal(c.turns.at(-1).request, "纠正成 2027");
});

test("idle scheduling compacts before overflow, uses the existing single slot and does not spin", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { c } = fixture(t);
  const calls = [];
  const adapter = {
    summarize: async (_m, _p, data) => {
      const input = JSON.parse(data);
      calls.push(input);
      return input.snapshot ? answer(input) : { text: "[]" };
    },
  };
  c.schedule(adapter, "fixture");
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert(c.background);
  t.mock.timers.tick(300);
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
  assert(c.preparedCompaction);
  assert.equal(c.turns.length, 18);
  assert.equal(c.pending.length, 0);
  assert.equal(c.background, undefined);
  t.mock.timers.tick(20000);
  await new Promise(setImmediate);
  assert.equal(calls.length, 2);
});

test("compaction yields to unknown foreground/effect work without queuing more work", async (t) => {
  for (const event of ["effect", "speaking", "timeout"]) {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const { c } = fixture(t),
      gate = Promise.withResolvers();
    const task = c.prepareCompaction(
      { summarize: () => gate.promise },
      "fixture",
    );
    if (event === "effect")
      c.recordEffect("renderer", "receipt", { generation: c.generation });
    else if (event === "speaking") c.cancelBackground("preempted");
    else t.mock.timers.tick(16000);
    await task;
    gate.resolve({ text: "[]" });
    await new Promise(setImmediate);
    assert.equal(c.preparedCompaction, null);
    assert.equal(c.background, undefined);
    assert.equal(c.notes.length, 0);
    t.mock.timers.reset();
  }
});

test("bounded structured notes restore with original times even over 5k; model reply cap stays unchanged", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ahead-history-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const args = {
    file: path.join(dir, "history.bin"),
    settings: { restore: true },
    now: () => epoch,
    storage: {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (value) => Buffer.from(value).reverse(),
      decryptStringAsync: async (value) => ({
        result: Buffer.from(value).reverse().toString(),
      }),
    },
  };
  const c = new Conversation(args);
  t.after(() => c.clear());
  for (let round = 0; round < 4; round++) {
    while (c.turns.length < 18)
      add(c, `${c.serial} 中文历史背景`.repeat(18), "answered", {
        ...attribution,
        speaker: "主人昵称".repeat(18),
      });
    await c.prepareCompaction(wire, "fixture");
    assert(c.commitCompaction());
  }
  assert.equal(c.notes.length, 24);
  assert.equal(compact.plan(c), null);
  assert(JSON.stringify(c.notes).length > 5000);
  assert.throws(() => memoryList(JSON.stringify(c.notes)));
  assert.throws(() => memoryList("[]", 65537));
  await c.writing;
  assert(!fs.readFileSync(args.file).includes(Buffer.from("中文历史背景")));
  const restored = new Conversation(args);
  t.after(() => restored.clear());
  await restored.ready;
  assert.equal(restored.readFailed, undefined);
  assert.deepEqual(restored.notes, c.notes);
  assert(restored.notes.every((row) => row.time === epoch));
  assert.equal(restored.active, null);
  assert.equal(restored.preparedCompaction, null);
  assert.equal(restored.compactionSnapshot, null);
});

test("overflow re-summarization retires the previous candidate coverage without renewing source time", async (t) => {
  const { c } = fixture(t);
  await c.prepareCompaction(wire, "fixture");
  c.commitCompaction();
  assert(c.compactionSnapshot);
  while (c.turns.length < 30) add(c, "later conversation");
  add(c, "one more completed turn");
  assert(c.pending.length);
  await c.summarize(
    {
      summarize: async (_m, _p, raw) => {
        const source = JSON.parse(raw).earlier[0];
        return {
          text: JSON.stringify([
            {
              id: source.id,
              text: "merged historical reference",
              time: Date.now(),
            },
          ]),
        };
      },
    },
    "fixture",
  );
  assert.equal(c.compactionSnapshot, null);
  assert.equal(c.notes[0].time, epoch);
  assert.equal(c.context().historySnapshot, undefined);
  assert.equal(c.pending.length, 0);
});
