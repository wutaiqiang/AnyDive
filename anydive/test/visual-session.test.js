const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { Pilot } = require("../app/pilot/session");
const { parse } = require("../app/pilot/dsl");
const { Capture } = require("../app/pilot/capture");
const { VisualSession, settle } = require("../app/pilot/visual-session");
const {
  recovery,
  retryAfter,
  watch,
  counts,
} = require("../app/pilot/recovery");
const { ControlHistory } = require("../app/control-history");
const { ChatTransport } = require("../app/windows/chat");
const { Transport } = require("../app/pilot/transport");
const gray = (n = 0) => new Uint8Array(5760).fill(n);
function batch(id, input) {
  return {
    status: "completed",
    id: "r" + id,
    output: [
      {
        type: "custom_tool_call",
        name: "desktop",
        call_id: "c" + id,
        status: "completed",
        input,
      },
    ],
  };
}
function setup(...commands) {
  const dialogue =
    commands[0] instanceof require("../app/pilot/conversation").Conversation
      ? commands.shift()
      : undefined;
  let n = 0,
    point = { x: 10, y: 20 };
  const requests = [],
    events = [],
    actions = [],
    driverEvents = [],
    errors = [],
    messages = [],
    saved = [];
  const audit = Object.assign((e) => events.push(e), {
    checkpoint: (s) => saved.push(structuredClone(s)),
  });
  const wire = {
    close() {},
    async send(base, delta, cp, signal, times, status, stream) {
      const frames = cp();
      requests.push({
        base,
        delta,
        info: JSON.parse(frames[0].content),
        meta: JSON.parse(frames[1].content[0].text),
      });
      const command = commands.shift();
      if (typeof command === "function") return command(stream, signal);
      if (command instanceof Error) throw command;
      if (!command) throw Error("Unexpected request");
      return batch(requests.length, command);
    },
  };
  const pilot = new Pilot(
    {
      translate: (t) => t,
      model: "stub",
      preferences: "",
      arm() {},
      status() {},
      done: (t) => messages.push(t),
      fail: (t) => errors.push(t),
    },
    {
      visualSession: true,
      dialogue,
      wire,
      prepare() {},
      disarm() {},
      preview: () => false,
      sample: () => gray(),
      audit: () => audit,
      capture: {
        select() {},
        stop() {},
        fence() {},
        async frame() {
          return {
            images: ["mock-" + ++n],
            meta: { time: n },
            metrics: { encode: 1 },
          };
        },
      },
      controls: () => ({
        point: () => point,
        bounds: { x: 0, y: 0, width: 1000, height: 1000 },
        taken: () => false,
        driver: {
          move: (p) => {
            point = p;
            driverEvents.push(["move", p.x, p.y]);
          },
          scroll: (dy, dx) => driverEvents.push(["scroll", dy, dx]),
          click: (p) => actions.push(p),
          press: (key) => actions.push(key),
          type: (t) => actions.push(t),
        },
        approve: () => assert.fail("no routine prompts"),
      }),
    },
  );
  return {
    pilot,
    requests,
    actions,
    driverEvents,
    errors,
    events,
    messages,
    saved,
  };
}
test("macOS click hints reach both paths before click three and never block input", async () => {
  const t = setup(
    "click 128,967",
    "click 128,970",
    "click 128,970",
    'done "verified"',
  );
  await t.pilot.ask("Open browser");
  assert.deepEqual(t.errors, []);
  assert.equal(t.actions.length, 3);
  const f = t.requests[2].meta.visualFeedback;
  assert.equal(f.similarClicks, 2);
  assert.equal(f.screenChanged, false);
  assert.match(f.hint, /switch visual/);
  assert.equal(
    t.requests[2].delta[1].content[0].text,
    JSON.stringify(t.requests[2].meta),
  );
  assert.equal(
    t.events.find((e) => e.state === "executed").timing.dispatch,
    "sent",
  );
  assert.equal(
    t.events.find((e) => e.timing?.similarClicks === 2).timing.afterFrame,
    2,
  );
  assert.doesNotMatch(JSON.stringify(t.saved), /mock-|128,970/);
});
// Finite failed plans remain active until the owner explicitly stops. This
// helper is installed only by negative fixtures, not by every fake transport.
function ownerStopsAtEnd(f) {
  const diagnose = f.pilot.env.diagnose;
  f.pilot.env.diagnose = (event, row) => {
    diagnose?.(event, row);
    if (row.loopState === "recovery-exhausted") {
      assert.equal(f.pilot.harness.goalCurrent().status, "active");
      f.pilot.pause();
    }
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    try {
      return await send(...args);
    } catch (error) {
      if (error.message !== "Unexpected request") throw error;
      assert.equal(f.pilot.harness.goalCurrent().status, "active");
      f.pilot.pause();
      return batch("owner-stop", "inspect");
    }
  };
}
test("no-progress batches trigger replanning without cancelling the task", async () => {
  const t = setup(
    "click 100,100",
    "click 300,300",
    "click 500,500",
    "click 700,700",
    "click 900,900",
  );
  ownerStopsAtEnd(t);
  await t.pilot.ask("do it");
  assert.deepEqual(t.errors, []);
  assert(t.pilot.pending);
  assert.equal(t.actions.length, 5);
  assert.deepEqual(t.messages, []);
  assert(
    t.requests.some((r) =>
      JSON.stringify(r.info).includes("no-visible-progress"),
    ),
  );
});

test("streamed and final input preserve focus failures while alternative planning remains active", async (t) => {
  for (const streamed of [false, true]) {
    const commands = Array.from({ length: 4 }, (_, i) =>
      streamed
        ? async (stream) => {
            stream.feed(`c${i + 1}`, "scroll 200\n");
            await stream.queue;
            return batch(i + 1, "scroll 200");
          }
        : "press tab",
    );
    const f = setup(...commands, 'done "must not succeed"');
    t.after(() => f.pilot.close());
    f.pilot.env.platform = "darwin";
    const controls = f.pilot.env.controls;
    f.pilot.env.controls = () => ({
      ...controls(),
      ensureFocus: async () => false,
    });
    ownerStopsAtEnd(f);
    await f.pilot.ask("检查当前窗口并操作目标");
    assert.equal(f.requests.length, 4, `streamed=${streamed}`);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.messages, []);
    assert.deepEqual(f.actions, []);
    assert(!f.driverEvents.some(([kind]) => kind === "scroll"));
    assert(f.pilot.pending);
    assert(
      f.requests
        .slice(1)
        .every((row) =>
          JSON.stringify(row.info.history).includes("Could not focus"),
        ),
    );
  }
});

test("a long task recovers from separate transient focus failures when edited results are independently verified", async (t) => {
  const f = setup(
    ...["alpha", "beta", "gamma"].flatMap((text) =>
      Array(3).fill(`type "${text}"`),
    ),
    'done "已检查"',
  );
  t.after(() => f.pilot.close());
  const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");
  const cap = f.pilot.env.capture;
  const capture = cap.frame;
  cap.boundary = { sequence: 0, at: performance.now() };
  cap.fence = () => {
    cap.boundary = {
      sequence: cap.boundary.sequence + 1,
      at: performance.now(),
    };
  };
  cap.frame = async () => ({
    ...(await capture()),
    meta: {
      captureFence: cap.boundary.sequence,
      frameTime: performance.now(),
      displayId: 1,
    },
  });
  f.pilot.env.capture = createCaptureBridge(
    new VisualLanes({
      sources: {
        screen: cap,
        camera: { frame: () => assert.fail("Unexpected camera capture") },
      },
    }),
    () => "screen",
  );
  f.pilot.env.displayRevision = () => 0;
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "The requested field contains the submitted value",
  });
  f.pilot.env.platform = "darwin";
  let focus = 0;
  const controls = f.pilot.env.controls;
  f.pilot.env.controls = () => ({
    ...controls(),
    ensureFocus: async () => ++focus % 3 === 0,
  });
  await f.pilot.ask("检查各步进展后继续处理窗口");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["已检查"]);
  assert.equal(f.requests.length, 10);
  assert.deepEqual(f.actions, ["alpha", "beta", "gamma"]);
});

test("alternating streamed and final failures retain the same recovery receipts", async (t) => {
  const scroll = (id) => async (stream) => {
    stream.feed(`c${id}`, "scroll 200\n");
    await stream.queue;
    return batch(id, "scroll 200");
  };
  const f = setup(scroll(1), "press tab", scroll(3), 'done "must not succeed"');
  t.after(() => f.pilot.close());
  const controls = f.pilot.env.controls;
  f.pilot.env.controls = () => ({
    ...controls(),
    ensureFocus: async () => false,
  });
  ownerStopsAtEnd(f);
  await f.pilot.ask("检查当前窗口并操作目标");
  assert.equal(f.requests.length, 4);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.actions, []);
  assert(!f.driverEvents.some(([kind]) => kind === "scroll"));
  assert.deepEqual(
    f.pilot.log.map((row) => row.reobserveAttempt).filter(Number.isFinite),
    [1, 2, 3],
  );
});
test("streamed move plus implicit click uses actual landing and preserves prefix", async () => {
  const t = setup(
    "click 128,967",
    async (stream) => {
      const cmd = "move 128,970 fast\nclick";
      stream.feed("c2", cmd + "\n");
      return batch(2, cmd);
    },
    'done "ok"',
  );
  await t.pilot.ask("open");
  assert.deepEqual(t.errors, []);
  assert.equal(t.actions.length, 2);
  assert.equal(t.requests[2].meta.visualFeedback.similarClicks, 2);
});
test("streamed scroll X,Y,DY runs the implicit move once before scrolling", async () => {
  const t = setup(
    "scroll 507,500,-470\nobserve 100",
    async (stream) => {
      stream.feed("c1", "scroll 507,500,-470\n");
      await stream.queue;
      return batch(1, "scroll 507,500,-470\nobserve 100");
    },
    'done "ok"',
  );
  t.pilot.env.sample = () => {
    const offset = t.driverEvents.some(([kind]) => kind === "scroll") ? -5 : 0;
    return Uint8Array.from(
      { length: 5760 },
      (_, i) =>
        ((((Math.floor(i / 96) + offset) * 29 + (i % 96) * 37) % 220) + 220) %
        220,
    );
  };
  await t.pilot.ask("往上滑");
  assert.deepEqual(t.errors, []);
  assert.deepEqual(t.driverEvents.filter(([kind]) => kind === "move").at(-1), [
    "move",
    507,
    500,
  ]);
  assert.deepEqual(
    t.driverEvents.filter(([kind]) => kind === "scroll"),
    [["scroll", -470, 0]],
  );
});
test("streamed horizontal scroll is rejected for a vertical goal", async () => {
  const t = setup(
    async (stream) => {
      stream.feed("c1", "scroll 0,340\n");
      await stream.queue;
      return batch(1, "scroll 0,340\nobserve 100");
    },
    "scroll -340\nobserve 100",
    'done "ok"',
  );
  ownerStopsAtEnd(t);
  await t.pilot.ask("往上滑");
  assert.deepEqual(t.errors, []);
  assert.deepEqual(
    t.driverEvents.filter(([kind]) => kind === "scroll"),
    [["scroll", -340, 0]],
  );
});
test("small changed content resets clicks, overlapping inspections get hints", () => {
  const v = new VisualSession("search");
  for (let n = 1; n <= 2; n++) {
    v.complete({ frame: n, completed: 1 }, parse("click 128,970"), gray());
    const f = v.feedback(n === 1 ? gray() : gray().fill(200, 12, 18));
    assert.equal(f.screenChanged, n === 2);
    assert.equal(f.similarClicks, undefined);
  }
  for (const cmd of ["inspect 650,940,180,55", "inspect 650,930,180,70"])
    v.complete({ frame: 4, completed: 1 }, parse(cmd), gray());
  assert.equal(v.feedback(gray()).overlappingCrops, 2);
  v.correct("switch");
  assert.equal(v.feedback(gray()), undefined);
});
test("superseded version cannot send old actions, repeat history or commit twice", async () => {
  const start = Promise.withResolvers(),
    old = Promise.withResolvers();
  const t = setup(() => {
    start.resolve();
    return old.promise;
  }, 'done "updated"');
  const original = t.pilot.ask("Safari");
  await start.promise;
  await t.pilot.ask("Chrome instead");
  old.resolve(batch(1, "press enter"));
  await original;
  assert.equal(t.requests[1].info.task.revision, 2);
  assert.equal(
    t.requests[1].info.request,
    "Safari\nUser update: Chrome instead",
  );
  assert.equal(
    t.requests[1].info.conversation.previousTurns[0].request,
    "Safari",
  );
  assert.equal(
    t.requests[1].info.conversation.previousTurns[0].status,
    "paused",
  );
  assert.deepEqual(t.actions, []);
  assert.deepEqual(t.messages, ["updated"]);
});
test("cancel during an in-flight batch saves only dispatched progress and no suffix", async () => {
  const t = setup("press right\npress enter", 'done "ok"');
  const entered = Promise.withResolvers();
  t.pilot.env.execute = async (steps, ctx, signal, receipt) => {
    receipt.completed++;
    entered.resolve();
    await delay(500, null, { signal });
  };
  const before = t.pilot.ask("focus");
  await entered.promise;
  t.pilot.pause();
  await t.pilot.ask("now stop typing");
  await before;
  assert.deepEqual(t.requests[1].info.task.priorInputs[0].actions, ["press"]);
  assert.equal(t.requests[1].info.task.priorInputs[0].effect, "unknown");
  assert.equal(t.requests[1].info.history[0].remaining, 1);
  assert.deepEqual(t.messages, ["ok"]);
});
test("retry budgets and cancellation keep a new frame without duplicate submission", async () => {
  const error = Object.assign(Error("busy"), { status: 503 });
  const t = setup("press enter", error, 'done "ok"');
  await t.pilot.ask("submit");
  assert.deepEqual(t.actions, ["enter"]);
  assert.equal(t.requests[2].meta.time, 3);
  assert.equal(t.events.find((e) => e.state === "answer").timing.attempt, 2);
  assert.deepEqual(t.requests[2].delta, []);
  const u = setup(error, error, 'done "unreachable"');
  await u.pilot.ask("find");
  assert.equal(u.requests.length, 2);
  assert.equal(u.errors.length, 1);
  for (const e of [
    { status: 429, retryMs: 5000 },
    { status: 401 },
    { code: "ERR_TLS_CERT_ALTNAME_INVALID" },
  ])
    assert.equal(recovery(e, {}, {}), undefined);
  assert.equal(retryAfter("12"), 12000);
  assert.equal(
    recovery(
      error,
      { started: true, receipt: { completed: 1, remaining: 1 } },
      {},
    ),
    undefined,
  );
  assert.equal(recovery(error, {}, { aborted: true }), undefined);
});
test("no model replay if abort happens while waiting for another attempt", async () => {
  const t = setup(
    Object.assign(Error("busy"), { status: 429, retryMs: 500 }),
    "press enter",
  );
  const p = t.pilot.ask("go");
  await delay(20);
  t.pilot.pause();
  await p;
  assert.equal(t.requests.length, 1);
  assert.deepEqual(t.actions, []);
});
test("stream timeout re-arms on packets and never leaks timers after completion", async () => {
  const times = {},
    signal = new AbortController().signal,
    w = watch(signal, times, 500, 25);
  times.received();
  await delay(45);
  assert.equal(w.signal.reason.code, "PILOT_IDLE");
  w.close();
  const clean = watch(signal, times, 10, 10);
  clean.close();
  await delay(20);
  assert(!clean.signal.aborted);
});
test("recovery is scoped, encrypted, explicit and never stores screen or typed body", async (t) => {
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilot-checkpoint-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "history");
  const storage = {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => Buffer.from(s).reverse(),
    decryptStringAsync: async (b) => ({
      result: Buffer.from(b).reverse().toString(),
    }),
  };
  const h = new ControlHistory(file, storage);
  await h.ready;
  const row = h.start("find", "model"),
    v = new VisualSession("find");
  v.correct("search in Chrome");
  v.complete({ frame: 2, completed: 1 }, parse('type "secretxyz"'), gray());
  h.remember(row, { ...v.snapshot(), progress: 1, frame: 2 }, "a");
  await h.flush();
  assert(!fs.readFileSync(file).includes("Chrome"));
  const other = new ControlHistory(file, storage);
  await other.ready;
  assert.equal(other.recovery("b"), undefined);
  const saved = other.recovery("a");
  assert.doesNotMatch(JSON.stringify(saved), /secretxyz|mock-|image_url/);
  const f = setup('done "ok"');
  assert(f.pilot.restore(saved));
  assert.equal(f.requests.length, 0);
  await f.pilot.ask("resume");
  assert.match(f.requests[0].info.request, /Chrome/);
  assert.match(f.requests[0].info.task.restored, /Verify/);
  assert.deepEqual(f.actions, []);
  other.forget();
  assert.equal(other.recovery("a"), undefined);
  h.remember(
    row,
    new VisualSession("open https://private.example").snapshot(),
    "a",
  );
  assert(!row.recovery);
  h.clear();
  other.clear();
});
test("WS continuation requires matching tool, options, screen and task", async () => {
  const t = new Transport("test");
  const calls = [];
  t.connect = async () => {};
  t.exchange = async (body) => {
    calls.push(body);
    return batch(calls.length, "inspect");
  };
  for (const [i, revision] of [1, 1, 2, 2, 2].entries()) {
    const times = { taskId: "abc", revision, screen: i === 4 ? 2 : 1 };
    await t.send(
      { model: i < 3 ? "a" : "b" },
      i ? [{ call_id: "c" + i }] : [],
      () => ["full"],
      new AbortController().signal,
      times,
    );
  }
  assert.equal(calls[1].previous_response_id, "r1");
  for (const index of [0, 2, 3, 4])
    assert.deepEqual(calls[index].input, ["full"]);
  assert.equal(new Set(calls.map((c) => c.prompt_cache_key)).size, 1);
});
test("Chat usage distinguishes zero, absent, reasoning and cached counts", async () => {
  const wire = new ChatTransport("https://example.org/v1", "", async () =>
    Response.json({
      choices: [{ message: { content: "verified" } }],
      usage: {
        prompt_tokens: 300,
        completion_tokens: 100,
        prompt_cache_hit_tokens: 200,
        completion_tokens_details: { reasoning_tokens: 9 },
      },
    }),
  );
  const r = await wire.send(
    { model: "demo", instructions: "ok" },
    [],
    () => [],
    new AbortController().signal,
    {},
  );
  assert.equal(counts(r.usage).cachedTokens, 200);
  assert.equal(counts(r.usage).reasoningTokens, 9);
  assert.equal(r.usage.total_tokens, 400);
  assert.equal(
    counts({ input_tokens: 5, input_tokens_details: { cached_tokens: 0 } })
      .cachedTokens,
    0,
  );
  assert.equal(
    counts({ input_tokens: 5, input_tokens_details: { cached_tokens: 6 } })
      .cachedTokens,
    undefined,
  );
});
test("adaptive capture ends on stable changed frames and obeys cancellation", async () => {
  const cap = {
    fence() {},
    async frame() {
      return { images: [gray(90)], metrics: { encode: 4 } };
    },
  };
  const signal = new AbortController(),
    start = { images: [gray(90)], metrics: { encode: 3 } };
  const got = await settle(
    cap,
    start,
    gray(),
    (v) => v,
    performance.now() + 1000,
    signal.signal,
    () => true,
  );
  assert.equal(got.frame.metrics.probes, 1);
  assert.equal(got.frame.metrics.encode, 7);
  signal.abort();
  await assert.rejects(
    settle(
      cap,
      start,
      gray(),
      (v) => v,
      performance.now() + 900,
      signal.signal,
      () => true,
    ),
    /abort/i,
  );
  assert.equal(parse("observe 1500")[0].ms, 1500);
  assert.equal(parse("click 30,50\nobserve 1500")[1].observeBudget, 1500);
});
test(
  "native overview and detail share one timestamp and one read",
  { skip: process.platform !== "darwin" },
  async () => {
    let calls = 0;
    const display = {
      id: 1,
      bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    };
    const cap = new Capture({
      screen: {
        getPrimaryDisplay: () => display,
        getAllDisplays: () => [display],
        getCursorScreenPoint: () => ({ x: 0, y: 0 }),
      },
      api: {
        start() {},
        time: () => 100,
        pair: {
          async: (id, fence, x, y, w, h, buf, size, cb) => {
            calls++;
            buf.writeDoubleLE(100);
            buf.writeDoubleLE(1, 8);
            buf.writeUInt32LE(2, 16);
            buf.write("abcd", 20);
            cb(null, 4);
          },
        },
      },
    });
    cap.select();
    const result = await cap.frame(
      { x: 1, y: 2, w: 300, h: 300 },
      new AbortController().signal,
    );
    assert.equal(calls, 1);
    assert.deepEqual(
      result.images.map((v) =>
        Buffer.from(v.split(",")[1], "base64").toString(),
      ),
      ["ab", "cd"],
    );
  },
);

test("Pilot reconnects without replay, accepts a fresh goal and retains earlier dialogue for questions", async () => {
  const { Conversation } = require("../app/pilot/conversation");
  let time = 1700000000000;
  const memory = new Conversation({ now: () => time });
  const entered = Promise.withResolvers();
  const a = setup(memory, "click 119,968", (_, signal) => {
    entered.resolve();
    return delay(2000, null, { signal });
  });
  const asking = a.pilot.ask("打开 Safari");
  await entered.promise;
  a.pilot.close();
  await asking;
  assert.equal(memory.paused.progress, 1);
  assert.equal(memory.turns.length, 1);
  assert.equal(memory.turns[0].status, "paused");
  time += 20 * 60 * 1000;
  const b = setup(memory, 'done "微信已打开"', 'done "Safari 未核实"');
  b.pilot.c.askUser = () => assert.fail();
  await b.pilot.ask("打开微信");
  const info = b.requests[0].info;
  assert.equal(info.request, "打开微信");
  assert.deepEqual(info.history, []);
  assert.doesNotMatch(JSON.stringify(info), /119,968/);
  assert.equal(info.conversation.previousTurns[0].request, "打开 Safari");
  assert.equal(memory.paused, undefined);
  await b.pilot.ask("为什么刚才 Safari 没打开");
  assert.equal(b.requests[1].base.tool_choice, "none");
  assert.equal(b.requests[1].info.conversation.previousTurns.length, 2);
  assert.equal(b.actions.length, 0);
  assert.equal(memory.turns.length, 3);
  b.pilot.close();
  memory.clear();
});
test("resume checks a new screen after closing the client, cancellation keeps text but revokes progress", async () => {
  const { Conversation } = require("../app/pilot/conversation");
  const memory = new Conversation();
  const a = setup(memory, "press enter");
  a.pilot.env.execute = async (_, ctx, signal, receipt) => {
    receipt.completed++;
    throw new (require("../app/input-guard").Takeover)(
      "Paused · Keyboard input detected",
    );
  };
  await a.pilot.ask("search");
  a.pilot.close();
  assert(memory.paused.uncertain);
  const b = setup(memory, "observe 40", new Error("offline"));
  await b.pilot.ask("继续");
  assert.equal(b.requests[0].info.request, "search");
  assert.match(b.requests[0].info.task.inFlight, /unknown/);
  assert.equal(b.requests[0].meta.time, 1);
  assert.equal(b.actions.length, 0);
  await b.pilot.ask("取消");
  assert.equal(memory.turns.at(-1).status, "cancelled");
  assert.equal(memory.paused, undefined);
  assert.equal(memory.turns[0].request, "search");
  const c = setup(memory);
  await c.pilot.ask("继续");
  assert.equal(c.requests.length, 0);
  memory.clear();
});
test("Chat screen observations only create coarse hints for the confirmed app after a changed frame", async () => {
  const { Conversation } = require("../app/pilot/conversation");
  const memory = new Conversation();
  const t = setup(memory);
  t.pilot.env.capture.display = {
    id: 1,
    bounds: { width: 1000, height: 1000 },
  };
  t.pilot.env.sample = (image) => gray(image === "mock-1" ? 0 : 90);
  let calls = 0;
  t.pilot.wire = new (require("../app/deepseek").DeepSeekTransport)(
    "mock",
    async (_, opts) => {
      const body = JSON.parse(opts.body);
      assert(body.tools[0].function.parameters.properties.focusedApp);
      calls++;
      const args =
        calls === 1
          ? { commands: "click 685,965" }
          : {
              commands: 'done "ok"',
              focusedApp: "Chrome",
              observation: "Chrome is in front",
            };
      return Response.json({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "id" + calls,
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify(args),
                  },
                },
              ],
            },
          },
        ],
      });
    },
  );
  t.pilot.env.foregroundApp = () => (t.actions.length ? "Chrome" : "Notes");
  await t.pilot.ask("打开 Chrome，然后检查窗口");
  assert.deepEqual(t.errors, []);
  assert.equal(calls, 2);
  assert.equal(memory.experience.length, 1);
  assert.equal(memory.turns[0].observations[0], "Chrome is in front");
  assert.deepEqual(t.actions, [{ x: 685, y: 965 }]);
  memory.clear();
});
test("repeated compound attempts across changed screens survive Esc and key input, but never retain text", () => {
  const session = new VisualSession("lookup");
  let n = 0,
    feedback;
  for (let i = 0; i < 3; i++) {
    for (const step of [
      "click " + (120 + i) + ",800",
      "hotkey cmd+a",
      'type "sensitive text"',
      "press escape",
    ]) {
      session.complete({ frame: ++n, completed: 1 }, parse(step), gray());
      feedback = session.feedback(gray(70));
      assert.equal(feedback.screenChanged, true);
    }
    assert.equal(feedback.repeatedCycles, i ? i + 1 : undefined);
  }
  assert.match(feedback.hint, /full screen/);
  assert(!JSON.stringify(session.sequence).includes("sensitive"));
  session.correct("switch");
  assert(!session.feedback(gray()));
  for (let i = 0; i < 5; i++)
    session.complete({ frame: ++n, completed: 1 }, parse("scroll -4"), gray());
  assert.equal(session.feedback(gray()).repeatedCycles, undefined);
});
test("a separate post-turn extraction informs a follow-up without changing its instruction or dispatching any action", async () => {
  // Exercise memory with a read-only answer; model prose is not proof that
  // a native Calendar launch succeeded.
  const t = setup('done "日历可安排会议"', 'done "已找到会议"');
  let request;
  t.pilot.wire.summarize = async (_, r, d) => {
    request = JSON.parse(d);
    return { text: '[{"id":1,"field":"request","kind":"app","quote":"日历"}]' };
  };
  await t.pilot.ask("介绍日历");
  await delay(0);
  assert.equal(request.turns[0].request, "介绍日历");
  await t.pilot.ask("找明天上午的会议");
  const cp = t.requests[1].info;
  assert.equal(cp.request, "找明天上午的会议");
  assert.equal(cp.conversation.workingContext.references[0].quote, "日历");
  assert.equal(t.actions.length, 0);
  assert.deepEqual(t.errors, []);
  t.pilot.close();
});
test("continuous listening yields queued and running memory to speech without waiting for a provider", async (t) => {
  const { pilot, requests, errors, messages } = setup(
    'done "ok"',
    'done "ready"',
    'done "yes"',
    'done "done"',
  );
  const calls = [],
    states = [];
  const late = Promise.withResolvers();
  pilot.env.audit().memory = (kind, stats) => states.push([kind, stats.status]);
  pilot.wire.summarize = async (model, r, d, signal) => {
    calls.push(signal);
    return late.promise;
  };
  pilot.listen();
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await pilot.ask("first");
  t.mock.timers.tick(599);
  pilot.candidate(0.6, false);
  assert(!pilot.holdUntil);
  t.mock.timers.tick(601);
  assert.equal(calls.length, 0);
  assert.deepEqual(states.at(-1), ["references", "preempted"]);
  await pilot.ask("second");
  pilot.candidate(0.1);
  t.mock.timers.tick(600);
  assert.equal(calls.length, 1);
  pilot.speaking();
  assert(calls[0].aborted);
  assert.deepEqual(states.at(-1), ["references", "preempted"]);
  await pilot.ask("third");
  assert.equal(
    requests[2].info.conversation.workingContext.priorRequest,
    "second",
  );
  t.mock.timers.tick(600);
  assert.equal(calls.length, 2);
  pilot.candidate(0.92);
  assert(calls[1].aborted);
  pilot.env.transcribing = () => true;
  await pilot.ask("fourth");
  t.mock.timers.tick(1000);
  assert.equal(calls.length, 2);
  assert.equal(messages.length, 4);
  assert.deepEqual(errors, []);
  late.resolve({
    text: '[{"id":2,"field":"request","kind":"topic","quote":"second"}]',
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(pilot.dialogue.info().references, 0);
  assert(!states.some(([, status]) => status === "success"));
  pilot.close();
});

test("a long task sees asynchronous effect memory without mutating prior packets or losing the user's correction", async (t) => {
  const { Conversation } = require("../app/pilot/conversation");
  const dialogue = new Conversation();
  dialogue.finish(
    dialogue.start(),
    "在图案右边写一行",
    "先确认空位",
    "answered",
  );
  dialogue.finish(
    dialogue.start(),
    "不，文字改成 2027 年新年快乐",
    "已更正",
    "answered",
  );
  const f = setup(
    dialogue,
    "press meta+l",
    ...Array(14).fill("inspect"),
    "press escape",
    'done "已检查"',
  );
  t.after(() => {
    f.pilot.close();
    dialogue.clear();
  });
  const controls = f.pilot.env.controls;
  f.pilot.env.controls = () => {
    const ctx = controls();
    const press = ctx.driver.press;
    ctx.driver.press = (key) => {
      press(key);
      if (key === "meta+l")
        for (let i = 0; i < 35; i++)
          dialogue.recordEffect(
            "新增绘画",
            `Renderer confirmed a bird on the left, receipt ${i}`,
            { generation: dialogue.generation },
          );
    };
    return ctx;
  };
  await f.pilot.ask("处理界面任务");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 17);
  assert.deepEqual(f.actions, ["meta+l", "escape"]);
  assert(
    !JSON.stringify(f.requests[0].info.conversation).includes(
      "Renderer confirmed",
    ),
  );
  assert(
    JSON.stringify(f.requests[1].info.conversation).includes(
      "Renderer confirmed",
    ),
  );
  for (const row of f.requests.slice(1)) {
    const context = JSON.stringify(row.info.conversation);
    assert(context.includes("Renderer confirmed"));
    assert(context.includes("2027 年新年快乐"));
  }
  assert(
    !JSON.stringify(f.requests.at(-1).info.history).includes("meta+l"),
    "first action has left the bounded raw log",
  );
});
