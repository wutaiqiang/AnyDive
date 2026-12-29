const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { Conversation } = require("../app/pilot/conversation");
const { size } = require("../app/pilot/memory");
const { DeepSeekTransport } = require("../app/deepseek");
const { Transport } = require("../app/pilot/transport");
const now = 1700000000000;
const add = (c, q, a = "answer", params = {}) =>
  c.finish(c.start(), q, a, "answered", params);

test("renderer history uses the existing encrypted restore and redaction policy, never resurrects a task", async (t) => {
  const args = disk(t);
  const c = new Conversation({ ...args, now: () => now });
  c.recordEffect(
    "在屏幕上写字",
    "Screen renderer confirmed letters: ABC test-secret",
    {
      generation: c.generation,
      key: "test-secret",
      speakerIdentity: { id: "owner", role: "owner" },
      goal: { scope: "desktop", goalId: 1, revision: 1 },
    },
  );
  await c.writing;
  assert(!fs.readFileSync(args.file).includes(Buffer.from("ABC")));
  const restored = new Conversation({ ...args, now: () => now + 150000 });
  await restored.ready;
  const context = restored.context("写字");
  assert(context.previousTurns[0].answer.includes("ABC"));
  assert(!context.previousTurns[0].answer.includes("test-secret"));
  assert.equal(restored.active, null);
  assert.equal(restored.paused, undefined);
  c.clear();
  restored.clear();
});

test("cancelled instructions stay retired across encrypted restore; confirmed effects remain reference data", async (t) => {
  const args = disk(t);
  const c = new Conversation({ ...args, now: () => now });
  const owner = { id: "owner", role: "owner" },
    goal = { scope: "desktop", goalId: 1, revision: 1 },
    attribution = { speakerIdentity: owner, goal };
  t.after(() => c.clear());
  c.recordEffect("画兔子", "Rabbit renderer completed at left", {
    ...attribution,
    generation: c.generation,
  });
  add(c, "下一步打开邮件", "I will open mail", {
    ...attribution,
    effectReceipt: true, // Model/turn options cannot forge renderer provenance.
  });
  c.finish(c.start(), "停止", "Stopped", "cancelled", attribution);
  await c.writing;
  const restored = new Conversation({ ...args, now: () => now + 1000 });
  t.after(() => restored.clear());
  await restored.ready;
  const ctx = restored.context("刚刚画了什么", undefined, {
    scope: goal.scope,
    speaker: owner,
  });
  assert.equal(ctx.previousTurns.length, 1);
  assert.equal(ctx.previousTurns[0].effectReceipt, true);
  assert.match(ctx.previousTurns[0].answer, /Rabbit/);
  assert.doesNotMatch(JSON.stringify(ctx), /open mail|下一步打开邮件/);
  assert.equal(restored.active, null);
  assert.equal(restored.paused, undefined);
});

test("request scheduler preemption preserves memory and does not chain more background work", async () => {
  for (const error of [
    new DOMException("Preempted", "AbortError"),
    Object.assign(Error("Queue full"), { code: "HARNESS_QUEUE_FULL" }),
  ]) {
    const c = new Conversation();
    add(c, "Keep this context", "The last accepted answer");
    const before = structuredClone(c.context());
    const events = [];
    await c.maintain(
      {
        summarize: async () => {
          throw error;
        },
      },
      "fixture",
      (_kind, status) => events.push(status),
      () => assert.fail("Preemption started more background work."),
    );
    assert.equal(events.at(-1).status, "preempted");
    assert.equal(c.background, undefined);
    assert.deepEqual(c.context(), before);
    c.clear();
  }
});
function disk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-memory-"));
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
  return {
    file: path.join(dir, "memory.bin"),
    settings: { restore: true },
    scope: "a",
    storage: {
      async isAsyncEncryptionAvailable() {
        return true;
      },
      async encryptStringAsync(v) {
        return Buffer.from(v).reverse();
      },
      async decryptStringAsync(b) {
        return { result: Buffer.from(b).reverse().toString() };
      },
    },
  };
}
test("thirty bounded exchanges survive long Chinese messages; old references can be recovered", () => {
  const c = new Conversation();
  add(c, "查一下创智学院", "招生活动");
  for (let i = 0; i < 29; i++)
    add(c, "问题" + i + "中文".repeat(1300), "长文本".repeat(800));
  assert.equal(c.info().count, 30);
  assert.equal(c.context("打开微信").previousTurns.length, 4);
  const ctx = c.context("之前说的创智学院怎么样");
  assert.equal(ctx.previousTurns[0].answer, "招生活动");
  assert(size(ctx) <= 16000);
  add(c, "第31次");
  assert.equal(c.info().count, 30);
  assert.equal(c.info().queued, 1);
  assert.equal(c.context().earlierExcerpts[0].answer, "招生活动");
  c.clear();
});
test("idle retention checks elapsed time on wake, never expires active input", () => {
  for (const minutes of [30, 60]) {
    let time = now;
    const c = new Conversation({ now: () => time, settings: { minutes } });
    add(c, "first");
    for (const secs of [89, 91, 1200, minutes * 60 - 1]) {
      time = now + secs * 1000;
      assert.equal(c.context().previousTurns[0].request, "first");
    }
    time += 1000;
    assert.equal(c.context(), undefined);
    add(c, "active");
    const turn = c.start();
    time += 2 * 60 * 60 * 1000;
    assert(c.context());
    c.finish(turn, "long", "ok", "answered");
    assert.equal(c.info().count, 2);
    c.clear();
  }
});
test("encrypted, scoped restart does not renew TTL or preserve commands, images or injected credentials", async (t) => {
  const args = disk(t);
  let time = now;
  args.now = () => time;
  const c = new Conversation(args);
  const paused = {
    id: "test",
    frame: 5,
    round: 3,
    progress: 1,
    revision: 4,
    uncertain: true,
    updates: [{ revision: 4, text: "use Chrome" }],
    milestones: [
      {
        frame: 3,
        actions: ["press", "type", "command"],
        effect: "unknown",
        secret: "hidden",
      },
    ],
    images: ["fake-image"],
    clickPoint: [128, 970],
  };
  c.finish(
    c.start(),
    "use Chrome",
    'type "secrettext"\nclick 128,970\nkey-MOCK123',
    "paused",
    { paused, key: "key-MOCK123" },
  );
  await c.writing;
  const bytes = fs.readFileSync(args.file);
  assert(!bytes.includes("Chrome"));
  const decoded = (await args.storage.decryptStringAsync(bytes)).result;
  assert.doesNotMatch(
    decoded,
    /secrettext|128,970|key-MOCK123|fake-image|hidden/,
  );
  time += 20 * 60000;
  const reload = new Conversation(args);
  await reload.ready;
  assert.equal(reload.paused.updates[0].text, "use Chrome");
  assert.equal(reload.context().previousTurns[0].status, "paused");
  assert.deepEqual(reload.paused.milestones[0].actions, ["press", "type"]);
  const other = new Conversation({ ...args, scope: "b" });
  await other.ready;
  assert.equal(other.context(), undefined);
  time = now + 3600000;
  assert.equal(reload.context(), undefined);
  assert.equal(reload.paused, undefined);
  c.clear();
});
test("no plaintext fallback, no late encrypted writes after clearing or opting out", async (t) => {
  const args = disk(t);
  const blocked = new Conversation({
    ...args,
    storage: { isAsyncEncryptionAvailable: async () => false },
  });
  add(blocked, "private");
  await blocked.writing;
  assert(!fs.existsSync(args.file));
  assert(blocked.context());
  assert(blocked.info().unavailable);
  for (const clear of [true, false]) {
    const gate = Promise.withResolvers();
    const c = new Conversation({
      ...args,
      storage: { ...args.storage, encryptStringAsync: () => gate.promise },
    });
    add(c, "private");
    await Promise.resolve();
    if (clear) c.clear();
    else c.configure({ restore: false });
    gate.resolve(Buffer.from("ciphertext"));
    await c.writing;
    assert(!fs.existsSync(args.file));
    assert.equal(!!c.context(), !clear);
    c.clear();
  }
  fs.writeFileSync(args.file, "bad");
  const corrupt = new Conversation(args);
  await corrupt.ready;
  assert(!corrupt.context());
  assert(corrupt.info().unavailable);
});
test("summary accepts only sourced notes, survives invalid output, abort and clearing", async () => {
  const c = new Conversation();
  for (let i = 0; i < 34; i++) add(c, "用户偏好 " + i, "api_key=private-123");
  const run = async (text) =>
    c.summarize(
      {
        summarize: async (model, rules, data) => {
          assert(!data.includes("private-123"));
          return { tokens: 41, text };
        },
      },
      "fixture",
    );
  await run('[{"id":999,"text":"not real"}]');
  assert.equal(c.info().queued, 4);
  await run('[{"id":4,"text":"最新偏好"}]');
  assert.equal(c.info().queued, 0);
  assert.equal(c.info().tokens, 82);
  assert.equal(c.context().earlierNotes[0].id, 4);
  add(c, "new");
  const gate = Promise.withResolvers();
  const r = c.summarize({ summarize: () => gate.promise }, "fixture");
  c.clear();
  gate.resolve({ text: '[{"id":5,"text":"stale"}]' });
  await r;
  assert.equal(c.info().notes, 0);
  assert.equal(c.context(), undefined);
});
test("provider summaries are isolated, text-only, tool-free and keep the online response chain", async () => {
  const route = {
    host: "compatible",
    model: "thinkingmachines/Inkling-2-Small",
    base: "https://example.org/v1",
  };
  const req = async (url, o) => {
    const body = JSON.parse(o.body);
    assert.equal(o.redirect, "error");
    assert(!body.tools);
    assert(!body.previous_response_id);
    assert(!o.body.includes("desktop"));
    if (body.messages) {
      assert.equal(body.stream, false);
      assert.equal(body.messages[1].content, "fixture");
      return Response.json({
        choices: [{ message: { content: "[]" } }],
        usage: { total_tokens: 7 },
      });
    }
    assert.equal(body.store, false);
    return Response.json({
      status: "completed",
      output: [
        { type: "message", content: [{ type: "output_text", text: "[]" }] },
      ],
      usage: { total_tokens: 7 },
    });
  };
  for (const wire of [
    new DeepSeekTransport("key", req, false, null, route),
    new Transport("key", { request: req }),
  ]) {
    wire.previous = "keep-me";
    const result = await wire.summarize(
      "test",
      "summarize",
      "fixture",
      new AbortController().signal,
    );
    assert.equal(result.text, "[]");
    assert.equal(wire.previous, "keep-me");
  }
});
test("display and target scope hints; saved text never contains raw click coordinates", () => {
  // Keep timestamps from accidentally matching the forbidden coordinates.
  const c = new Conversation({ now: () => now });
  add(c, "Chrome");
  c.rememberApp("Chrome", [685, 965], "display-A");
  assert.equal(c.context("Safari", "display-A").visualHints, undefined);
  assert.equal(c.context("Chrome", "display-B").visualHints, undefined);
  const view = c.context("Chrome", "display-A");
  assert.equal(view.visualHints[0].hits, 1);
  assert.doesNotMatch(JSON.stringify(view), /685|965/);
  c.clear();
});
test("history UI updates only conversation settings and disables disk recovery with paused logging", async () => {
  const vm = require("node:vm");
  const elements = new Map();
  const rendered = [];
  const item = () => ({
    setAttribute() {},
    append(el) {
      rendered.push(el.textContent);
    },
    replaceChildren() {},
  });
  const $ = (k) => {
    if (!elements.has(k)) elements.set(k, item());
    return elements.get(k);
  };
  let saved;
  const render = vm.runInNewContext(
    fs.readFileSync(require.resolve("../app/history-view"), "utf8") +
      "\nshowControlHistory",
    {
      $,
      document: { createElement: item },
      uiLanguage: "zh-Hans",
      resizeBar() {},
      page: "History",
      anydive: {
        invoke: async (name, op) => {
          assert.equal(name, "history");
          saved = op?.memory;
          return {
            enabled: op !== false,
            durable: true,
            rows: [
              {
                input: "fixture",
                time: now,
                events: [],
                state: "done",
                memory: {
                  context: { references: 1, notes: 0 },
                  references: {
                    status: "success",
                    count: 3,
                    elapsed: 85,
                    tokens: 150,
                    estimated: true,
                  },
                  summary: { status: "preempted" },
                },
              },
            ],
            memory: {
              minutes: 60,
              summarize: true,
              restore: false,
              count: 7,
              ...saved,
            },
          };
        },
      },
    },
  );
  await render();
  assert.match(rendered.join(" "), /本轮注入指代 1 · 注入摘要 0/);
  assert.match(
    rendered.join(" "),
    /后台指代整理 · 成功 · 85 ms · 保留 3 · ≈150 tokens/,
  );
  assert.match(rendered.join(" "), /旧对话摘要 · 已让位给前台/);
  assert.equal($("memoryMinutes").value, "60");
  assert.equal($("memoryRestore").disabled, false);
  assert.match($("memoryCount").textContent, /7\/30/);
  $("memoryMinutes").value = "30";
  $("memorySummary").checked = false;
  $("memoryRestore").checked = true;
  $("memoryRestore").onchange();
  await Promise.resolve();
  assert.deepEqual(
    { ...saved },
    { minutes: 30, summarize: false, restore: true },
  );
  await render(false);
  assert($("memoryRestore").disabled);
});
test("summary jobs yield to a new turn and do not extend its lifetime", async () => {
  const c = new Conversation();
  for (let n = 0; n < 31; n++) add(c, "item" + n);
  const done = Promise.withResolvers();
  let signal;
  const pending = c.summarize(
    {
      summarize: async (_, r, d, s) => {
        signal = s;
        return done.promise;
      },
    },
    "stub",
  );
  const next = c.start();
  assert(signal.aborted);
  done.resolve({ text: '[{"id":1,"text":"stale"}]' });
  await pending;
  assert.equal(c.info().notes, 0);
  assert.equal(c.info().queued, 1);
  c.finish(next, "new", "yes", "answered");
  c.clear();
});
test("working references are selected from redacted source spans only; transient display evidence expires separately", async () => {
  let time = now;
  const c = new Conversation({ now: () => time });
  add(c, "打开笔记，查期刊，只看标题", "期刊列表", {
    dispatched: true,
    screen: { app: "笔记", display: "A", time },
    observations: ["已选中论文A", "期刊列表"],
  });
  const app = { id: 1, field: "request", kind: "app", quote: "笔记" };
  const fact = {
    id: 1,
    field: "observation",
    kind: "object",
    quote: "期刊列表",
  };
  const rule = {
    id: 1,
    field: "request",
    kind: "constraint",
    quote: "只看标题",
  };
  let passed;
  await c.maintain(
    {
      summarize: async (m, r, d) => {
        passed = JSON.parse(d);
        return {
          tokens: 18,
          text: JSON.stringify([
            app,
            fact,
            rule,
            { ...rule, id: 9 },
            { ...app, quote: "伪造" },
            { ...fact, kind: "constraint" },
            { ...app, kind: "command" },
            { ...app, quote: "click 2,3" },
          ]),
        };
      },
    },
    "test",
  );
  assert.equal(passed.turns.length, 1);
  const ctx = c.context("把它整理一下", "A").workingContext;
  assert.deepEqual(
    ctx.references,
    [app, fact, rule].map((row) => ({ ...row, time: now })),
  );
  assert.deepEqual(ctx.lastSeen, { app: "笔记", secondsAgo: 0 });
  assert.match(ctx.receipt, /unverified/);
  assert(!c.context("把它整理一下", "B").workingContext.lastSeen);
  time += 46000;
  assert(!c.context("把它整理一下", "A").workingContext.lastSeen);
  assert.deepEqual(
    c.context().workingContext.references,
    [app, fact, rule].map((row) => ({ ...row, time: now })),
  );
  assert.equal(c.info().tokens, 18);
  c.clear();
});
test("fast follow-ups, timeout and opt-out do not block or inject stale references", async () => {
  const c = new Conversation();
  add(c, "打开日历", "未完成");
  const gate = Promise.withResolvers();
  let signal,
    requests = 0;
  const w = {
    summarize: async (m, r, d, s) => {
      requests++;
      signal = s;
      return gate.promise;
    },
  };
  const p = c.maintain(w, "fixture");
  const next = c.start();
  assert(signal.aborted);
  assert.equal(
    c.context("找明天的会议").workingContext.priorRequest,
    "打开日历",
  );
  gate.resolve({
    text: '[{"id":1,"field":"request","kind":"app","quote":"日历"}]',
  });
  await p;
  assert.equal(c.info().references, 0);
  c.finish(next, "去邮箱找发件人", "未完成", "answered");
  await c.maintain(
    {
      summarize: async () => {
        throw Error("timeout");
      },
    },
    "fixture",
  );
  assert.equal(c.context().workingContext.priorRequest, "去邮箱找发件人");
  c.configure({ summarize: false });
  await c.maintain(w, "fixture");
  assert.equal(requests, 1);
  c.clear();
});
test("working references persist only with opted-in encrypted restore, last seen focus never does", async (t) => {
  let args = disk(t);
  const c = new Conversation(args);
  add(c, "打开实验报告", "ok", {
    screen: { app: "文档", display: "A", time: Date.now() },
  });
  const ref = { id: 1, field: "request", kind: "object", quote: "实验报告" };
  await c.maintain(
    { summarize: async () => ({ text: JSON.stringify([ref]) }) },
    "test",
  );
  await c.writing;
  const restarted = new Conversation(args);
  await restarted.ready;
  assert.deepEqual(restarted.context("继续", "A").workingContext.references, [
    { ...ref, time: c.turns[0].time },
  ]);
  assert(!restarted.context("继续", "A").workingContext.lastSeen);
  restarted.configure({ summarize: false, restore: true });
  assert.equal(restarted.info().references, 0);
  restarted.clear();
  c.clear();
});
test("untrusted text-only memory on the configured chat route never gets tools, screenshots or typed content", async () => {
  let body;
  const wire = new DeepSeekTransport(
    "fixture",
    async (url, ops) => {
      body = JSON.parse(ops.body);
      return Response.json({
        choices: [
          {
            message: {
              content:
                '[{"id":1,"field":"request","kind":"app","quote":"日历"}]',
            },
          },
        ],
        usage: { total_tokens: 9 },
      });
    },
    false,
    null,
    {
      host: "compatible",
      model: "thinkingmachines/Inkling-2-Small",
      base: "https://unit.invalid/v1",
    },
  );
  const c = new Conversation();
  add(c, "打开日历", "密码：DO_NOT_EXPOSE", {
    observations: [
      'type "HIDDEN_TEXT"',
      "click 20,30",
      "data:image/png;base64,IMAGE_BYTES",
    ],
  });
  await c.maintain(wire, "fixture");
  assert.equal(c.info().references, 1);
  assert.equal(body.tools, undefined);
  assert.equal(body.stream, false);
  assert.equal(body.previous_response_id, undefined);
  assert.doesNotMatch(
    JSON.stringify(body),
    /DO_NOT_EXPOSE|HIDDEN_TEXT|20,30|IMAGE_BYTES|image_url/,
  );
  c.clear();
});
test("reference extraction survives summary scheduling after turn 30 and respects corrections", async () => {
  const c = new Conversation();
  for (let n = 0; n < 30; n++) add(c, "history " + n);
  add(c, "打开日历");
  const updated = Promise.withResolvers();
  let signal;
  c.schedule(
    {
      summarize: async (_, r, d, s) => {
        signal = s;
        return updated.promise;
      },
    },
    "test",
  );
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert(!signal.aborted);
  updated.resolve({
    text: '[{"id":31,"field":"request","kind":"app","quote":"日历"}]',
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(c.context().workingContext.references[0].quote, "日历");
  add(c, "改用邮件");
  assert.equal(c.context().workingContext.references, undefined);
  c.clear();
});
test("memory updates share one slot, preserve excerpts, and yield a running summary to speech", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = new Conversation();
  for (let i = 0; i < 31; i++) add(c, "turn " + i);
  const gate = Promise.withResolvers();
  const jobs = [],
    events = [];
  const report = (kind, stats) => events.push({ kind, ...stats });
  c.schedule(
    {
      summarize: (model, r, d, signal) => {
        jobs.push({ model, signal, body: JSON.parse(d) });
        return jobs.length === 1 ? gate.promise : new Promise(() => {});
      },
    },
    "selected",
    { voice: true, report },
  );
  t.mock.timers.tick(600);
  t.mock.timers.tick(5000);
  assert.equal(jobs.length, 1);
  gate.resolve({ text: "```json\n[]\n```", tokens: 7 });
  await new Promise((r) => setImmediate(r));
  assert.equal(events.at(-2).status, "success");
  assert.equal(events.at(-2).count, 0);
  t.mock.timers.tick(2500);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[1].model, "selected");
  assert.equal(jobs[1].body.turns[0].id, 1);
  c.cancelBackground("preempted");
  assert(jobs[1].signal.aborted);
  assert.equal(events.at(-1).kind, "summary");
  assert.equal(events.at(-1).status, "preempted");
  assert.equal(c.info().queued, 1);
  c.clear();
});

test("timeouts, invalid source spans, provider failure and opt-out never inject stale results", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const c = new Conversation();
  add(c, "open Calendar");
  const events = [];
  const report = (kind, stats) => events.push(stats);
  const late = Promise.withResolvers();
  let signal;
  const p = c.maintain(
    {
      summarize: (_, r, d, s) => {
        signal = s;
        return late.promise;
      },
    },
    "model",
    report,
  );
  t.mock.timers.tick(12000);
  assert(signal.aborted);
  assert.equal(events.at(-1).status, "timeout");
  late.resolve({
    text: '[{"id":1,"field":"request","kind":"app","quote":"Calendar"}]',
  });
  await p;
  assert.equal(events.at(-1).status, "timeout");
  await c.maintain(
    {
      summarize: async () => ({
        text: '[{"id":1,"field":"request","kind":"app","quote":"Invented"}]',
        tokens: 23,
      }),
    },
    "model",
    report,
  );
  assert.equal(events.at(-1).status, "invalid");
  assert.equal(events.at(-1).tokens, 23);
  await c.maintain(
    {
      summarize: async () => {
        throw Error("private provider details");
      },
    },
    "model",
    report,
  );
  assert.equal(events.at(-1).status, "failed");
  assert.doesNotMatch(JSON.stringify(events), /private|Calendar|Invented/);
  assert.equal(c.context().workingContext.references, undefined);
  let calls = 0;
  c.schedule(
    {
      summarize: async () => {
        calls++;
      },
    },
    "model",
    { voice: true, report },
  );
  c.configure({ summarize: false });
  t.mock.timers.tick(1000);
  assert.equal(events.at(-1).status, "cancelled");
  assert.equal(calls, 0);
  c.clear();
});

test("compression is a read-only Harness worker and late summaries cannot modify a replacement goal", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("desktop objective");
  const token = bus.goalToken();
  const c = new Conversation({ harness: bus });
  add(c, "guest preference", "likes tea", {
    speaker: "visitor",
    goal: { scope: "call:1:guest", goalId: 2, revision: 1 },
  });
  const late = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const pending = c.maintain(
    {
      summarize: async () => {
        entered.resolve();
        return late.promise;
      },
    },
    "fixture",
  );
  await entered.promise;
  const workers = [...bus.work.active.values()];
  assert.equal(workers.length, 1);
  assert.equal(workers[0].work.kind, "memory");
  assert.equal(workers[0].work.authority, "observe");
  assert.equal(workers[0].work.token, null);
  c.cancelBackground("preempted");
  bus.replaceGoal("new task");
  late.resolve({ text: "[]" });
  await pending;
  assert.equal(bus.work.active.size, 0);
  assert.deepEqual(bus.goalCurrent().notes, []);
  assert.notEqual(bus.goalCurrent().id, token.goalId);
  assert.equal(c.context().previousTurns[0].goal.scope, "call:1:guest");
  c.clear();
});

test("encrypted memory retains speaker and goal provenance without reviving an executable task", async (t) => {
  const args = disk(t);
  const c = new Conversation(args);
  add(c, "what should we do", "talk about books", {
    speaker: "visitor",
    goal: { scope: "call:1:guest", goalId: 7, revision: 3 },
  });
  await c.writing;
  const restored = new Conversation(args);
  await restored.ready;
  const row = restored.context().previousTurns[0];
  assert.equal(row.speaker, "visitor");
  assert.deepEqual(row.goal, { scope: "call:1:guest", goalId: 7, revision: 3 });
  assert.equal(restored.active, null);
  assert.equal(restored.paused, undefined);
  c.clear();
  restored.clear();
});

test("reference selection inherits exact speaker and Goal provenance, not model-supplied authority", () => {
  const refs = require("../app/pilot/references");
  const rows = refs.sources(
    [
      {
        id: 1,
        status: "answered",
        request: "我的名字叫林",
        answer: "你好",
        speaker: "林",
        goal: { scope: "call:1:guest-a", goalId: 4, revision: 2 },
      },
      {
        id: 2,
        status: "answered",
        request: "我的名字叫林",
        answer: "你好",
        speaker: "另一个林",
        goal: { scope: "call:1:guest-b", goalId: 5, revision: 1 },
      },
    ],
    [],
  );
  const selected = refs.parse(
    JSON.stringify(
      [1, 2].map((id) => ({
        id,
        field: "request",
        kind: "person",
        quote: "林",
        speaker: "owner",
        goal: { scope: "desktop", goalId: 999, revision: 99 },
      })),
    ),
    rows,
  );
  assert.equal(selected.length, 2);
  assert.equal(selected[0].speaker, "林");
  assert.equal(selected[1].goal.scope, "call:1:guest-b");
  assert.equal(selected[0].goal.goalId, 4);
});

test(
  "memory cancellation settles a hung adapter locally and a late failure cannot clear the new memory job",
  { timeout: 1500 },
  async () => {
    const { HarnessBus } = require("../app/harness/bus");
    const bus = new HarnessBus();
    const c = new Conversation({ harness: bus });
    add(c, "retain this source");
    const old = Promise.withResolvers();
    const pending = c.maintain({ summarize: () => old.promise }, "fixture");
    c.cancelBackground("preempted");
    await pending;
    assert.equal(bus.work.active.size, 0);
    const next = Promise.withResolvers();
    const fresh = c.maintain({ summarize: () => next.promise }, "fixture");
    const job = c.background;
    old.reject(Error("old provider response"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(c.background, job);
    assert.equal(bus.work.active.size, 1);
    next.resolve({ text: "[]" });
    await fresh;
    assert.equal(bus.work.active.size, 0);
    assert.equal(c.turns.length, 1);
    c.clear();
  },
);

test("encrypted history restores same-nickname speaker provenance only as reference, not a control token", async (t) => {
  const args = disk(t);
  const c = new Conversation(args);
  const goal = {
    scope: "text:visitor",
    goalId: 5,
    revision: 3,
    authority: "control",
  };
  add(c, "日历", "参考", {
    speaker: "Alex",
    speakerIdentity: {
      id: "visitor",
      name: "Alex",
      role: "guest",
      control: true,
    },
    goal,
  });
  await c.writing;
  const restored = new Conversation(args);
  await restored.ready;
  const ctx = restored.context();
  assert(ctx.referenceOnly);
  assert.deepEqual(ctx.previousTurns[0].speakerIdentity, {
    id: "visitor",
    name: "Alex",
    role: "guest",
  });
  assert.deepEqual(ctx.previousTurns[0].goal, {
    scope: "text:visitor",
    goalId: 5,
    revision: 3,
  });
  assert(!JSON.stringify(ctx).includes('"control":true'));
  assert.equal(restored.paused, undefined);
  c.clear();
  restored.clear();
});

test("scoped retrieval reserves owner context before unrelated call traffic consumes recent slots", () => {
  const c = new Conversation({ now: () => now });
  const owner = { id: "owner", role: "owner" };
  const guest = { id: "guest", role: "guest" };
  const source = { scope: "desktop", speaker: owner };
  add(c, "搜索示例学者", "示例学者的主页已显示", {
    speakerIdentity: owner,
    goal: { scope: "desktop", goalId: 1, revision: 1 },
  });
  const ownId = c.turns.at(-1).id;
  for (let i = 0; i < 5; i++)
    add(c, "来宾闲聊" + i, "我叫小夏", {
      speakerIdentity: guest,
      goal: { scope: "call:1:guest", goalId: 2, revision: 1 },
      dispatched: true,
      screen: { display: "screen", app: "Guest App", time: now },
    });
  const text = "他引用最高的论文是哪一篇";
  const scoped = c.context(text, "screen", source);
  assert.deepEqual(
    scoped.previousTurns.map((v) => v.id),
    [ownId],
  );
  assert.equal(scoped.workingContext.priorTurn, ownId);
  assert.equal(scoped.workingContext.lastSeen, undefined);
  assert.equal(scoped.workingContext.receipt, undefined);
  assert.deepEqual(scoped.referenceFocus.speakerIdentity.id, "owner");
  const shared = c.context(text, "screen", { ...source, includeOthers: true });
  assert(shared.previousTurns.some((v) => v.id === ownId));
  assert(shared.previousTurns.some((v) => v.speakerIdentity.id === "guest"));
  assert.equal(shared.workingContext.priorTurn, ownId);
  // Pure group conversations still see other participants, not only owner.
  assert(
    c
      .context(text)
      .previousTurns.every((v) => v.speakerIdentity.id === "guest"),
  );
  c.clear();
});

test("a scoped cancel boundary precedes relevance retrieval and does not erase another scope", () => {
  const c = new Conversation({ now: () => now });
  const owner = { id: "owner", role: "owner" };
  const goal = { scope: "desktop", goalId: 1, revision: 1 };
  add(c, "旧学者资料", "旧的结果", { speakerIdentity: owner, goal });
  const old = c.turns.at(-1);
  c.notes = [
    {
      id: old.id,
      status: "answered",
      text: "旧学者资料",
      goal,
      speakerIdentity: owner,
    },
  ];
  c.pending = [{ ...old }];
  c.finish(c.start(), "取消", "", "cancelled", {
    speakerIdentity: owner,
    goal,
  });
  for (let i = 0; i < 5; i++)
    add(c, "当前阅读" + i, "新话题", {
      speakerIdentity: owner,
      goal: { ...goal, goalId: 2 },
    });
  c.finish(c.start(), "结束聊天", "", "cancelled", {
    speakerIdentity: { id: "guest", role: "guest" },
    goal: { scope: "call:1:guest", goalId: 3, revision: 1 },
  });
  const ctx = c.context("旧学者资料", undefined, {
    scope: "desktop",
    speaker: owner,
  });
  assert.equal(ctx.previousTurns.length, 4);
  assert(ctx.previousTurns.every((v) => v.id > old.id));
  assert.equal(ctx.earlierNotes, undefined);
  assert.equal(ctx.earlierExcerpts, undefined);
  assert.doesNotMatch(JSON.stringify(ctx), /旧学者/);
  assert.equal(
    c.notes.length,
    1,
    "reading context does not mutate stored memory",
  );
  c.clear();
});

test("noisy shared history cannot evict primary speaker context or exceed the token budget", () => {
  const c = new Conversation({ now: () => now });
  const owner = { id: "owner", role: "owner" };
  for (let i = 0; i < 4; i++)
    add(c, "主人话题" + i + "中".repeat(1500), "主".repeat(1500), {
      speakerIdentity: owner,
      goal: { scope: "desktop", goalId: 1, revision: 1 },
    });
  const ownId = c.turns.at(-1).id;
  for (let i = 0; i < 20; i++)
    add(c, "来宾话题" + i + "中".repeat(1500), "客".repeat(1500), {
      speakerIdentity: { id: "guest", role: "guest" },
      goal: { scope: "call:1:guest", goalId: 2, revision: 1 },
    });
  const ctx = c.context("他是哪一位", undefined, {
    scope: "desktop",
    speaker: owner,
    includeOthers: true,
  });
  assert(size(ctx) <= 16000);
  assert(ctx.previousTurns.some((v) => v.id === ownId));
  assert.equal(ctx.workingContext.priorTurn, ownId);
  assert.equal(ctx.workingContext.lastSeen, undefined);
  c.clear();
});

test("renderer receipt traffic cannot evict the user's recent correction or become the dialogue anchor", (t) => {
  const c = new Conversation({ now: () => now });
  t.after(() => c.clear());
  const owner = { id: "owner", role: "owner" },
    goal = { scope: "desktop", goalId: 1, revision: 1 },
    attribution = { speakerIdentity: owner, goal };
  add(c, "先画一只鸟，再在右边写字", "想写什么？", attribution);
  add(c, "新年快乐", "写在鸟的右边", attribution);
  add(c, "不，写 2027 年新年快乐，深红色", "按最新文字排版", {
    ...attribution,
    screen: { app: "Safari", display: "A", time: now },
  });
  const anchor = c.turns.at(-1).id;
  // More renderer completions than both the recent-turn window and the
  // retained transcript cap. This is asynchronous evidence, not 35 new turns.
  for (let i = 0; i < 35; i++)
    c.recordEffect("绘画片段", `Renderer receipt ${i}`, {
      ...attribution,
      generation: c.generation,
    });
  const ctx = c.context("在它下面再加一行", "A", {
    scope: "desktop",
    speaker: owner,
  });
  assert(
    ctx.previousTurns.some((row) => row.request.includes("2027 年新年快乐")),
  );
  assert(ctx.previousTurns.some((row) => row.request.includes("先画一只鸟")));
  assert(ctx.previousTurns.some((row) => row.effectReceipt === true));
  assert.equal(ctx.workingContext.priorTurn, anchor);
  assert.equal(ctx.workingContext.lastSeen.app, "Safari");
  assert(c.turns.length <= 30);
  assert(size(ctx) <= 16000);
});

test("recent dialogue keeps its budget when verbose attributed renderer receipts arrive", (t) => {
  const c = new Conversation();
  t.after(() => c.clear());
  for (const request of [
    "查询示例文章",
    "第二篇",
    "不要发出，先写草稿",
    "接着处理",
  ])
    add(c, request, "短答");
  const ids = c.turns.map((row) => row.id);
  for (let i = 0; i < 6; i++)
    c.recordEffect("屏幕上画画" + "噪".repeat(1800), "回执".repeat(900), {
      generation: c.generation,
    });
  const ctx = c.context("然后呢");
  assert(ids.every((id) => ctx.previousTurns.some((row) => row.id === id)));
  assert(size(ctx) <= 16000);
});

test("preferential effect retirement keeps older excerpts in source order", async (t) => {
  const c = new Conversation();
  t.after(() => c.clear());
  for (let i = 0; i < 20; i++) add(c, `对话 ${i}`, "已记录");
  for (let i = 0; i < 9; i++)
    c.recordEffect(`图案 ${i}`, "绘制回执", { generation: c.generation });
  for (let i = 20; i < 30; i++) add(c, `对话 ${i}`, "已记录");
  const ids = c.pending.map((row) => row.id);
  assert(ids.length > 1);
  assert.deepEqual(
    ids,
    [...ids].sort((a, b) => a - b),
  );
  let packet;
  await c.summarize(
    {
      summarize: async (_, __, data) => {
        packet = JSON.parse(data);
        return {
          text: JSON.stringify([{ id: ids.at(-1), text: "历史绘制记录" }]),
        };
      },
    },
    "fixture",
  );
  assert.deepEqual(
    packet.turns.map((row) => row.id),
    ids,
  );
  assert.equal(c.pending.length, 0);
});

test("background references retain the dialogue anchor across effect traffic and encrypted restore", async (t) => {
  const args = disk(t);
  const c = new Conversation(args);
  t.after(() => c.clear());
  add(c, "在鸟的右边写 2027 年新年快乐", "等绘制确认");
  const anchor = c.turns[0].id;
  for (let i = 0; i < 8; i++)
    c.recordEffect("绘画片段", "bird renderer receipt", {
      generation: c.generation,
    });
  const refs = [
    { id: anchor, field: "request", kind: "object", quote: "2027 年新年快乐" },
  ];
  let packet;
  await c.maintain(
    {
      summarize: async (_, __, data) => {
        packet = JSON.parse(data);
        return {
          text: JSON.stringify([
            ...refs,
            {
              id: c.turns.at(-1).id,
              field: "request",
              kind: "constraint",
              quote: "绘画片段",
            },
          ]),
        };
      },
    },
    "fixture",
  );
  assert(packet.turns.some((row) => row.id === anchor));
  assert.equal(packet.turns.filter((row) => row.effectReceipt).length, 2);
  assert.equal(c.context().workingContext.priorTurn, anchor);
  assert.deepEqual(
    c.context().workingContext.references,
    refs.map((row) => ({ ...row, time: c.turns[0].time })),
  );
  await c.writing;
  const restored = new Conversation(args);
  t.after(() => restored.clear());
  await restored.ready;
  assert.deepEqual(
    restored.context().workingContext.references,
    refs.map((row) => ({ ...row, time: c.turns[0].time })),
  );
});
