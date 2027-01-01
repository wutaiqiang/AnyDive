const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { parse } = require("../app/pilot/dsl");
const { execute, location, duration } = require("../app/pilot/execute");
const { Pilot, summary } = require("../app/pilot/session");
const { Capture } = require("../app/pilot/capture");
const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");
const { ChatTransport } = require("../app/windows/chat");
const {
  PointerAlignmentError,
  WindowsInputError,
} = require("../app/input-guard");
const { endpoint } = require("../app/local-services");
const { OpenAIResponses } = require("../app/vercel");
const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
function parseDescription(parts, type) {
  for (const part of parts) {
    if (part.type !== type) continue;
    try {
      const value = JSON.parse(part.text);
      if (value && typeof value === "object" && !value.referenceOnly)
        return value;
    } catch {}
  }
}
const checkpointContext = (checkpoint) => JSON.parse(checkpoint[0].content);
const checkpointView = (checkpoint) =>
  parseDescription(checkpoint[1].content, "input_text");
const checkpointScreen = (checkpoint) =>
  checkpoint[1].content.filter((part) => part.type === "input_image").at(-1)
    .image_url;
const chatContext = (messages) => JSON.parse(messages[1].content);
const chatView = (messages) => parseDescription(messages[2].content, "text");
const chatScreen = (messages) =>
  messages[2].content.filter((part) => part.type === "image_url").at(-1)
    .image_url.url;
const chatText = (messages) => JSON.stringify(messages.slice(1));
function env() {
  let pointer = { x: 20, y: 20 };
  const events = [];
  let clipboardText = "",
    clipboardGeneration = 0;
  const clipboard = {
    writeText(text) {
      clipboardText = text;
      clipboardGeneration++;
    },
    snapshot() {
      return { text: clipboardText, generation: clipboardGeneration };
    },
  };
  const driver = {
    move: (p, d) => {
      pointer = p;
      events.push(["move", p.x, p.y, d]);
    },
    click: (p, b, n) => events.push(["click", p.x, p.y, b, n]),
    type: (t) => events.push(["type", t]),
    press: (k) =>
      events.push(k === "primary+v" ? ["paste", clipboardText] : ["key", k]),
    modifier: (k, d) => events.push([k, d]),
    mouseButton: (p, d) => events.push(["down", d]),
    scroll: (dy, dx) => events.push(["scroll", dy, dx]),
  };
  return {
    point: () => pointer,
    clipboard,
    driver,
    events,
    bounds,
    mode: "standard",
    speed: "fast",
    taken: () => false,
    approve: async (d) => {
      events.push(["approve", d]);
      return true;
    },
    mark: (s) => events.push([s.action]),
  };
}
async function run(
  text,
  ctx,
  control = new AbortController(),
  receipt = { completed: 0 },
) {
  await execute(parse(text), ctx, control.signal, receipt);
  return receipt;
}

test("URL navigation is blocked at dispatch in WeChat, including a foreground change after Cmd+T", async () => {
  const commands =
    'press esc\nhotkey cmd+t\npaste "https://example.test/"\npress enter';
  const ctx = env();
  ctx.foregroundIdentity = () => ({ name: "WeChat" });
  const receipt = { completed: 0 };
  await assert.rejects(
    run(commands, ctx, new AbortController(), receipt),
    /measured foreground is WeChat/,
  );
  assert.deepEqual(
    ctx.events,
    [],
    "not even Escape or clipboard input is posted to the chat",
  );
  assert.equal(receipt.completed, 0);

  let app = "Safari";
  const moving = env();
  moving.foregroundIdentity = () => ({ name: app });
  const press = moving.driver.press;
  moving.driver.press = (key) => {
    press(key);
    if (key === "meta+t") app = "WeChat";
  };
  await assert.rejects(run(commands, moving), /measured foreground is WeChat/);
  assert.deepEqual(moving.events, [
    ["key", "escape"],
    ["key", "meta+t"],
  ]);
  assert(!moving.events.some(([kind]) => kind === "paste"));
});

test("the scheduler rejects the historical wrong-app batch, then admits native browser activation and navigation", async (t) => {
  const f = setup([
    batch(
      1,
      'press esc\nhotkey cmd+t\npaste "https://example.test/"\npress enter',
    ),
    batch(2, "focus Safari"),
    batch(3, 'hotkey cmd+t\npaste "https://example.test/"\npress enter'),
    batch(4, 'done "mock website opened"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let app = "WeChat";
  f.pilot.env.foregroundIdentity = () => ({
    name: app,
    pid: app === "Safari" ? 2 : 1,
  });
  f.pilot.env.app = () => app;
  f.ctx.focusApp = async (name) => {
    assert.deepEqual(
      f.ctx.events,
      [],
      "unsafe original URL batch must have zero OS events",
    );
    assert.equal(name, "Safari");
    app = name;
    f.ctx.events.push(["focus", name]);
  };
  await f.pilot.ask("在指定网页查看标题，保留其他聊天内容");
  assert.deepEqual(
    f.errors,
    [],
    JSON.stringify({ events: f.ctx.events, log: f.pilot.log }),
  );
  assert.deepEqual(f.ctx.events, [
    ["focus", "Safari"],
    ["key", "meta+t"],
    ["paste", "https://example.test/"],
    ["key", "enter"],
  ]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("recovery continues beyond four verified preparations through two separately verified sends", async (t) => {
  const outputs = [
    batch(1, 'expect "missing executable action"'),
    batch(2, 'expect "still missing executable action"'),
    ...Array.from({ length: 6 }, (_, i) =>
      batch(
        3 + i,
        `expect "News page ${i + 1} visible"\nopen_url "https://example.test/news/${i + 1}"`,
      ),
    ),
    batch(9, 'expect "bad protocol at a new step"'),
    batch(10, 'expect "WeChat is foreground"\nfocus WeChat'),
    batch(
      11,
      'expect "First complete draft visible"\ntype "First headline and link"',
    ),
    batch(12, 'expect "First message sent"\npress enter'),
    batch(
      13,
      'expect "Second complete draft visible"\ntype "Second headline and link"',
    ),
    batch(14, 'expect "Second message sent"\npress enter'),
    batch(15, 'done "两条消息均已核对发送"'),
  ];
  const f = setup(outputs);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let app = "Google Chrome";
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.openUrl = async (url) => f.ctx.events.push(["url", url]);
  f.ctx.focusApp = async (name) => {
    app = name;
    f.ctx.events.push(["focus", name]);
  };
  const states = [];
  const verified = [];
  f.pilot.env.diagnose = (_, row) => states.push(row);
  f.pilot.env.superviseTask = async () => ({
    outcome: "continue",
    evidence: "News collection and both deliveries are still unfinished",
    remaining: ["Collect news and verify both messages"],
    proposalDecisions: [],
  });
  f.pilot.env.verifyStep = async ({ expectation }) => {
    verified.push(expectation);
    return {
      outcome: "verified",
      evidence: expectation || "Current step visible",
    };
  };
  await f.pilot.ask("收集两条新闻，核对每条草稿后分别发送到目标群");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.ctx.events.filter(([kind]) => kind === "url").length,
    6,
    JSON.stringify({ events: f.ctx.events, messages: f.messages, states }),
  );
  assert.deepEqual(
    f.ctx.events.filter(([kind]) => kind === "type"),
    [
      ["type", "First headline and link"],
      ["type", "Second headline and link"],
    ],
  );
  assert.equal(
    f.ctx.events.filter(([kind, key]) => kind === "key" && key === "enter")
      .length,
    2,
  );
  assert(verified.includes("First message sent"));
  assert(verified.includes("Second message sent"));
  assert(!states.some((row) => row.loopState === "recovery-exhausted"));
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("fast planning receives the native running-browser preference without acquiring app focus", (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  const native = require("../app/running-apps").context(
    [
      {
        pid: 321,
        name: "Google Chrome",
        bundlePath: "/Applications/Google Chrome.app",
      },
    ],
    321,
  );
  f.pilot.env.runningApplications = () => native;
  const current = checkpointContext(
    f.pilot.checkpointFor("打开网站", false, null)(),
  );
  assert.deepEqual(current.runningApplications, native);
  assert.deepEqual(f.ctx.events, []);
});

test("a reserved format correction reaches the planner instead of being consumed by old content reinspection", async (t) => {
  const { ExecutionRecovery } = require("../app/pilot/response-loops");
  const formatRetry = ExecutionRecovery.prototype.formatRetry;
  t.mock.method(ExecutionRecovery.prototype, "formatRetry", function (...args) {
    const result = formatRetry.apply(this, args);
    // Reproduce exhausted recovery after a verified preparation, without
    // inventing fresh dispatch evidence or replenishing method attempts.
    this.state.mode = "recovery";
    this.state.rounds = this.limit;
    return result;
  });
  const f = setup([
    batch(1, 'type "draft"'),
    batch(2, 'expect "Close the Favorites panel"'),
    batch(3, "press escape"),
    batch(4, "inspect"),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.c.askUser = () =>
    assert.fail(
      "zero-dispatch format repair must not ask the owner to describe the screen",
    );
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "The draft is visible",
    effect: {
      outcome: "verified",
      kind: "state-change",
      target: "matched",
      observation: "new-result",
    },
    content: {
      outcome: "incomplete",
      evidence: "Draft still requires a content correction",
    },
  });
  f.pilot.env.execute = async (steps, ctx, signal, receipt) => {
    await execute(steps, ctx, signal, receipt);
    if (steps.some((s) => s.text === "escape"))
      setImmediate(() => f.pilot.pause());
  };
  await f.pilot.ask("准备草稿并检查面板");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["type", "draft"],
    ["key", "escape"],
  ]);
  assert.equal(
    f.pilot.taskMemory.executionCycle.rows[0].reinspectedAt,
    undefined,
  );
  assert.equal(
    f.pilot.taskMemory.executionCycle.rows[0].content.outcome,
    "incomplete",
    "repair does not erase real draft defects",
  );
});
test("quoted input is inert, complete batches are validated before dispatch", async () => {
  const ctx = env();
  await run(
    'type "hello\\nclick 2,1"\nhotkey cmd+space\npress enter\nscroll -25,10',
    ctx,
  );
  assert.deepEqual(ctx.events, [
    ["paste", "hello\nclick 2,1"],
    ["key", "meta+space"],
    ["key", "enter"],
    ["scroll", -25, 10],
  ]);
  assert.equal(ctx.clipboard.snapshot().text, "hello\nclick 2,1");
  for (const row of [
    "type hi",
    "down",
    "inspect 990,0,11,10",
    "keydown cmd",
    "up",
    "sleep 6000",
    "click 1001,1",
    "press cmd+",
    "move 100,50 instantly",
    'paste "sudo ls"',
    'type "su"\ntype "do ls"',
    'delete "x"',
    "inspect\nclick",
    'done "bad"',
  ]) {
    const ctx = env();
    await assert.rejects(run("click 5,5\n" + row, ctx));
    assert.equal(ctx.events.length, 0);
  }
});
test("switch and open commands go through the app channel; repeated commands are capped", async () => {
  assert.deepEqual(parse("switch 微信"), [{ action: "switch", text: "微信" }]);
  assert.deepEqual(parse('open "Visual Studio Code"'), [
    { action: "open", text: "Visual Studio Code" },
  ]);
  assert.throws(() => parse("press left\npress left\npress left\npress left"));
  const ctx = env();
  const calls = [];
  ctx.switchApp = async (name, open) => calls.push([name, open]);
  await run("switch 微信\nopen Calculator", ctx);
  assert.deepEqual(calls, [
    ["微信", false],
    ["Calculator", true],
  ]);
});
test("scroll with a pointer position moves there first instead of failing the batch", () => {
  assert.deepEqual(parse("scroll 170,539 -340"), [
    { action: "move", x: 170, y: 539 },
    { action: "scroll", dy: -340, dx: 0 },
  ]);
  assert.deepEqual(parse("scroll -25,10"), [
    { action: "scroll", dy: -25, dx: 10 },
  ]);
});
test("legacy app placeholders and coordinate forms parse without retrying", () => {
  assert.deepEqual(parse("switch APP 微信"), [
    { action: "switch", text: "微信" },
  ]);
  assert.deepEqual(parse("open app 小红书"), [
    { action: "open", text: "小红书" },
  ]);
  assert.deepEqual(parse("scroll 329,477,-3"), [
    { action: "move", x: 329, y: 477 },
    { action: "scroll", dy: -3, dx: 0 },
  ]);
  assert.deepEqual(parse("scroll 520,730,482"), [
    { action: "move", x: 520, y: 730 },
    { action: "scroll", dy: 482, dx: 0 },
  ]);
  assert.deepEqual(parse("move 525,681,fast"), [
    { action: "move", x: 525, y: 681, speed: "fast" },
  ]);
  assert.deepEqual(parse("drag 92,753 132,753"), [
    { action: "move", x: 92, y: 753 },
    { action: "drag", x: 132, y: 753, speed: undefined },
  ]);
  assert.deepEqual(parse('press "space"'), [
    { action: "press", text: "space" },
  ]);
  assert.throws(
    () => parse("inspect 1000,120,200,80"),
    (error) => /0\.\.1000/.test(error.hint),
  );
});
test("a failed app switch is returned to the model instead of ending the task", async () => {
  const f = setup([batch(1, "switch APP 微信"), batch(2, 'done "opened"')]);
  f.pilot.env.platform = "darwin";
  f.ctx.switchApp = async () => {
    throw Error("Could not open Spotlight.");
  };
  await f.pilot.ask("切换到微信");
  assert.deepEqual(f.errors, []);
  assert.match(f.messages.at(-1), /Check the earlier input result/);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  const result = JSON.parse(f.requests[1][0][0].output);
  assert.match(result.error, /Could not open Spotlight/);
  assert.equal(result.completed, 0);
});
test("a filler utterance keeps the running goal and its progress", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理页面";
  f.pilot.progress = 2;
  await f.pilot.ask("然后");
  assert.equal(f.pilot.goal, "整理页面");
  assert.equal(f.pilot.progress, 2);
  assert.equal(f.pilot.pending, true);
  assert.equal(f.requests.length, 0);
});
test("open_url opens an http site without touching the pointer", async () => {
  const ctx = env();
  const calls = [];
  ctx.openUrl = async (url) => calls.push(url);
  await run('open_url "https://www.xiaohongshu.com"', ctx);
  assert.deepEqual(calls, ["https://www.xiaohongshu.com"]);
  assert.deepEqual(ctx.events, []);
  assert.throws(
    () => parse("open_url file:///tmp/x"),
    (error) => /http/i.test(error.hint),
  );
});
test("keyboard actions ask for target focus before sending keys", async () => {
  const ctx = env();
  const order = [];
  ctx.ensureFocus = async () => {
    order.push("focus");
  };
  ctx.driver.press = (k) => order.push("key:" + k);
  ctx.driver.type = (t) => order.push("type:" + t);
  await run('press enter\ntype "hi"', ctx);
  assert.deepEqual(order, ["focus", "key:enter", "focus", "type:hi"]);
});
test("inline separators, bracketed coordinates and key names still parse", () => {
  assert.deepEqual(
    parse('click 530,357; type "何恺明"; press return; inspect 0,0,1000,1000'),
    [
      { action: "click", x: 530, y: 357 },
      { action: "type", text: "何恺明" },
      { action: "press", text: "enter" },
      { action: "inspect", x: 0, y: 0, w: 1000, h: 1000 },
    ],
  );
  // A comma before a known verb separates two commands, even after a click.
  assert.deepEqual(parse("click 676,545,observe 300"), [
    { action: "click", x: 676, y: 545 },
    { action: "observe", ms: 250 },
  ]);
  // Bracketed coordinate lists lose their brackets.
  assert.deepEqual(parse("inspect [300,140,650,220]"), [
    { action: "inspect", x: 300, y: 140, w: 650, h: 220 },
  ]);
  // Model key names map to the same chord as the symbol.
  assert.deepEqual(parse("hotkey cmd+bracketleft"), [
    { action: "hotkey", text: "meta+[" },
  ]);
  // Commas and semicolons inside quotes stay literal.
  assert.deepEqual(parse('type "a,b;c[1,2]"'), [
    { action: "type", text: "a,b;c[1,2]" },
  ]);
});
test("literal escaped newlines between commands become line breaks", () => {
  assert.deepEqual(parse("click 865,900\\nobserve 1000"), [
    { action: "click", x: 865, y: 900 },
    { action: "observe", ms: 250 },
  ]);
  assert.deepEqual(parse("click 1,2\\r\\npress enter"), [
    { action: "click", x: 1, y: 2 },
    { action: "press", text: "enter" },
  ]);
  // Quoted text keeps its JSON escapes untouched.
  assert.deepEqual(parse('type "hello\\nclick 2,1"'), [
    { action: "type", text: "hello\nclick 2,1" },
  ]);
  assert.deepEqual(parse('type "x\\ny"\\npress enter'), [
    { action: "type", text: "x\ny" },
    { action: "press", text: "enter" },
  ]);
});
test("manual approval only for marked deletion and deletion keys", async () => {
  const ctx = env();
  await run(
    'type "ok"\npress enter\ndelete "file A"\nclick 10,30\nhotkey cmd+backspace',
    ctx,
  );
  assert.deepEqual(
    ctx.events.filter((e) => e[0] === "approve"),
    [
      ["approve", "file A"],
      ["approve", "cmd+backspace"],
    ],
  );
  ctx.events.length = 0;
  ctx.approve = async () => false;
  await assert.rejects(
    run('delete "file B"\nclick 12,34\npress enter', ctx),
    /cancelled/,
  );
  assert.deepEqual(ctx.events, []);
});
test("smooth drag supports negative display origins and releases on cancellation", async () => {
  const ctx = env();
  assert.deepEqual(
    location({ x: 500, y: 500 }, null, { ...bounds, x: -1000 }),
    { x: -500, y: 500 },
  );
  assert.equal(duration(600, "fast"), 80);
  await run("move +10,+15 fast\ndrag 55,55 fast", ctx);
  assert.deepEqual(ctx.point(), { x: 55, y: 55 });
  assert(ctx.events.some((e) => e[0] === "move" && e[3]));
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 12);
  await assert.rejects(
    run(
      "keydown shift\ndown\nmove 900,800 deliberate\nup\nkeyup shift",
      ctx,
      ac,
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(ctx.events.slice(-2), [
    ["down", false],
    ["shift", false],
  ]);
});
test("physical takeover cancels pending actions with partial receipts", async () => {
  const ctx = env(),
    receipt = { completed: 0 };
  ctx.taken = () => ctx.events.length > 0;
  await assert.rejects(
    run("click\npress enter", ctx, undefined, receipt),
    /took control/,
  );
  assert.equal(receipt.completed, 1);
  assert.equal(ctx.events.length, 1);
});
test("fresh stream buffers and high-res crop use the same display fence", async () => {
  let t = 10;
  const reads = [];
  const cap = new Capture({
    screen: {
      getPrimaryDisplay: () => ({ id: 1, bounds }),
      getAllDisplays: () => [{ id: 2, bounds: { ...bounds, x: -1000 } }],
      getCursorScreenPoint: () => ({ x: -900, y: 10 }),
    },
    api: {
      start() {},
      stop() {},
      time: () => t,
      read: {
        async: (id, f, ...args) => {
          reads.push([id, f, ...args.slice(0, 4)]);
          const data = args[4];
          data.writeDoubleLE(++t);
          data.writeDoubleLE(t, 8);
          data[16] = 9;
          args.at(-1)(null, 1);
        },
      },
    },
  });
  cap.select(2);
  t = 25;
  cap.fence();
  const f = await cap.frame(
    { x: 100, y: 50, w: 300, h: 500 },
    new AbortController().signal,
  );
  assert.deepEqual(f.meta.cursor, [100, 10]);
  assert.equal(f.images.length, 2);
  assert.deepEqual(reads, [
    [2, 25, 0, 0, 0, 0],
    [2, 25, 100, 50, 300, 500],
  ]);
  assert.throws(() => cap.select(3), /not available/);
});
const batch = (id, input) => ({
  status: "completed",
  id: "r" + id,
  output: [
    {
      type: "custom_tool_call",
      name: "desktop",
      call_id: "id" + id,
      status: "completed",
      input,
    },
  ],
});
const assistantCall = (value, id = "assistant-1") => ({
  status: "completed",
  output: [
    {
      type: "function_call",
      name: "assistant",
      call_id: id,
      arguments: JSON.stringify(value),
    },
  ],
});
function setup(outputs, environment = {}) {
  const requests = [],
    bases = [],
    messages = [],
    errors = [],
    ctx = env();
  let frames = 0;
  const wire = {
    close() {},
    async send(base, items, snapshot) {
      bases.push(base);
      requests.push([items, snapshot()]);
      return outputs.shift();
    },
  };
  const capture = {
    select() {},
    stop() {},
    fence() {},
    async frame() {
      frames++;
      return { meta: {}, images: ["data:image/jpeg;base64,a"] };
    },
  };
  const pilot = new Pilot(
    {
      model: "gpt-6.1-sol",
      preferences: "",
      arm() {},
      status() {},
      translate: (t) => t,
      done: (t) => messages.push(t),
      fail: (t) => errors.push(t),
    },
    {
      wire,
      capture,
      prepare() {},
      disarm() {},
      controls: () => ctx,
      preview: () => false,
      ...environment,
    },
  );
  return {
    pilot,
    requests,
    bases,
    messages,
    errors,
    ctx,
    frames: () => frames,
  };
}
// Finite failure fixtures end with an explicit owner stop, not a production
// recovery-round timeout. They must keep refusing unsafe input without
// claiming success while the real loop remains available for another route.
function ownerStopsWhenRepliesEnd(f) {
  const diagnose = f.pilot.env.diagnose;
  f.pilot.env.diagnose = (event, row) => {
    diagnose?.(event, row);
    // A correctly exhausted recovery no longer asks for endless identical
    // model replies. Simulate the owner's stop while eyes remain active.
    if (row.loopState === "recovery-exhausted") {
      assert.equal(f.pilot.harness.goalCurrent().status, "active");
      f.pilot.pause();
    }
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (result !== undefined) return result;
    assert.equal(f.pilot.harness.goalCurrent().status, "active");
    f.pilot.pause();
    return batch("owner-stop", "inspect");
  };
}
test("semantic overlay routing skips desktop capture, focus, click preflight and visual planning", async () => {
  const f = setup([]);
  f.pilot.env.platform = "darwin";
  const input = "嗯我说的是在屏幕上画一个花朵，下面写 Welcome";
  const ownerIntent = f.pilot.harness.intent(input, { scope: "desktop" });
  const token = Object.freeze({
    revision: ownerIntent.revision,
    scope: "desktop",
  });
  f.pilot.env.screenInkToken = () => token;
  f.pilot.env.reviewTurn = async (text) => {
    assert.equal(text, input);
    return { mode: "action", operation: "new", capability: "screen-ink" };
  };
  for (const method of [
    "prepare",
    "prepareTarget",
    "verifyViewport",
    "foregroundPage",
    "activateTarget",
  ])
    f.pilot.env[method] = () => {
      throw Error("unrelated desktop dependency: " + method);
    };
  let planned = 0,
    applied = 0;
  const drawing = {
    action: "batch",
    requests: [
      { action: "art", kind: "flower" },
      { action: "art", kind: "letters", text: "Welcome" },
    ],
  };
  const prepared = Promise.resolve({});
  f.pilot.env.planScreenInk = async (text, signal, exchanges, captured) => {
    planned++;
    assert.equal(text, input);
    assert.equal(captured, token);
    assert.deepEqual(exchanges, []);
    assert(!signal.aborted);
    assert.equal(f.pilot.run.work.authority, "observe");
    // Global latest speaker/source must not relabel this owner's live work.
    f.pilot.harness.intent("hello", { scope: "call:0:guest" });
    return { drawing, prepared };
  };
  f.pilot.env.screenInk = async (
    value,
    signal,
    captured,
    text,
    exchanges,
    mayAsk,
    receipt,
  ) => {
    applied++;
    assert.equal(value, drawing);
    assert.equal(captured, token);
    assert.equal(receipt, prepared);
    assert.equal(text, input);
    return { applied: true, message: "Drawing…" };
  };
  await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.equal(planned, 1);
  assert.equal(applied, 1);
  assert.equal(f.frames(), 0);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.messages, ["Drawing…"]);
  assert.equal(f.pilot.harness.goalCurrent("desktop").status, "completed");
  assert.equal(f.pilot.memory.turns.at(-1).request, input);
  assert.equal(f.pilot.harness.work.active.size, 0);
});

test("drawing-only clarification carries the owner's choice, never an unbound short answer", async () => {
  const f = setup([]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    capability: "screen-ink",
  });
  const question = {
    question: "保留原后缀吗？",
    options: ["保留后缀", "替换全部"],
  };
  const corrected = { action: "art", kind: "letters", text: "2028 New Year" };
  const exchanges = [{ ...question, answer: "前者" }];
  let rounds = 0;
  f.pilot.c.askUser = async () => "前者";
  f.pilot.env.planScreenInk = async (text, signal, answers) => {
    if (++rounds === 1) return { question };
    assert.deepEqual(answers, exchanges);
    return { drawing: corrected };
  };
  f.pilot.env.screenInk = async (drawing, signal, token, text, answers) => {
    assert.equal(drawing, corrected);
    assert.deepEqual(answers, exchanges);
    return { applied: true, message: "Drawing…" };
  };
  await f.pilot.ask("把刚才的年份改为2028");
  assert.deepEqual(f.errors, []);
  assert.equal(rounds, 2);
  assert.equal(f.frames(), 0);
  assert.deepEqual(f.messages, ["Drawing…"]);
});

test("late drawing-only plans are discarded when the owner's intent is superseded", async () => {
  const f = setup([]);
  f.pilot.env.platform = "darwin";
  f.pilot.harness.intent("draw", { scope: "desktop" });
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    capability: "screen-ink",
  });
  f.pilot.env.planScreenInk = async () => {
    f.pilot.harness.intent("不要画，先停", { scope: "desktop" });
    return { drawing: { action: "art", kind: "tree" } };
  };
  f.pilot.env.screenInk = () => {
    throw Error("obsolete drawing committed");
  };
  await f.pilot.ask("draw");
  assert.deepEqual(f.errors, []);
  assert.equal(f.frames(), 0);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.work.active.size, 0);
});

test("mixed app work and guest conversation do not acquire the drawing-only scheduler", async () => {
  for (const guest of [false, true]) {
    const f = setup([batch(1, 'done "noted"')]);
    f.pilot.env.platform = "darwin";
    if (guest) {
      f.pilot.env.call = () => true;
      f.pilot.env.speaker = { id: "guest", role: "guest" };
    }
    f.pilot.env.reviewTurn = async () => ({ mode: "action" });
    f.pilot.env.planScreenInk = () => {
      throw Error("not a drawing-only owner turn");
    };
    f.pilot.env.screenInk = () => {
      throw Error("must not draw");
    };
    await f.pilot.ask(guest ? "给我讲个故事" : "画一朵花再打开浏览器");
    assert.deepEqual(f.errors, []);
    if (!guest) {
      assert.equal(f.frames(), 1);
      assert.equal(f.requests.length, 1);
    }
  }
});

test("misrouted free ink annotation still redirects through the independent locator and receipt", async () => {
  const f = setup([]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    capability: "screen-ink",
  });
  f.pilot.env.planScreenInk = async () => ({
    drawing: { action: "art", kind: "flower" },
  });
  const target = { target: "蓝色按钮", source: "screen", shape: "circle" };
  f.pilot.env.screenInk = async () => ({ applied: false, location: target });
  f.pilot.env.locateHint = async (value) => {
    assert.equal(value, target);
    return { shown: false, message: "Not located" };
  };
  await f.pilot.ask("圈出蓝色按钮");
  assert.deepEqual(f.errors, []);
  assert.equal(f.frames(), 0);
  assert.equal(f.pilot.harness.goalCurrent("desktop").status, "paused");
  assert.deepEqual(f.messages, ["Not located"]);
});
test("Mac contact QA survives raw-log churn and reaches independent grounding without repeating search or send", async () => {
  const ask = assistantCall(
    { question: "哪个联系人？", options: ["联系人甲", "联系人乙"] },
    "contact-choice",
  );
  ask.output[0].name = "ask_user";
  const f = setup([
    batch(1, 'type "联系人"'),
    ask,
    ...Array.from({ length: 15 }, (_, i) => batch(10 + i, "inspect")),
    batch(30, "click 400,500"),
    batch(31, 'done "已选择"'),
    batch(32, "click 100,100"),
    batch(33, 'done "新任务"'),
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "微信";
  f.pilot.c.askUser = async () => "联系人乙";
  const grounds = [];
  f.pilot.env.ground = async (request) => {
    grounds.push(request);
    return {
      x: request.fallback.x,
      y: request.fallback.y,
      confidence: 0.9,
      source: "consensus",
      votes: 3,
    };
  };
  await f.pilot.ask(
    "在微信搜索联系人，准备发送 https://example.invalid/news，先不要发送",
  );
  assert.deepEqual(f.errors, []);
  assert.equal(grounds.length, 1);
  assert.deepEqual(grounds[0].taskContext.choices, [
    {
      question: "哪个联系人？",
      options: ["联系人甲", "联系人乙"],
      answer: "联系人乙",
    },
  ]);
  assert(
    grounds[0].taskContext.dispatched.some((r) => r.actions.includes("type")),
  );
  assert.match(grounds[0].goal, /example.invalid\/news/);
  assert.equal(f.ctx.events.filter((e) => e[0] === "type").length, 1);
  assert.equal(
    f.ctx.events.filter((e) => e[0] === "key" && e[1] === "enter").length,
    0,
  );
  const state = checkpointContext(f.requests[17][1]);
  assert(
    state.handbook.some((tip) => tip.startsWith("WeChat answered choice")),
  );
  assert.equal(state.clarification.userAnswer, "联系人乙");
  await f.pilot.ask("点击另一个页面上的保存按钮");
  assert.deepEqual(f.errors, []);
  assert.equal(grounds.length, 2);
  assert.deepEqual(
    grounds[1].taskContext.choices,
    [],
    "old recipient does not leak into the next task",
  );
});
test("Mac repeated answered question gets one contextual retry instead of asking the owner twice", async () => {
  const q = (id) => {
    const v = assistantCall(
      { question: "选哪位？", options: ["甲", "乙"] },
      id,
    );
    v.output[0].name = "ask_user";
    return v;
  };
  const f = setup([q("one"), q("two"), batch(3, 'done "收到"')]);
  f.pilot.env.platform = "darwin";
  let asks = 0;
  f.pilot.c.askUser = async () => {
    asks++;
    return "乙";
  };
  await f.pilot.ask("帮我在微信选择联系人");
  assert.deepEqual(f.errors, []);
  assert.equal(asks, 1);
  assert.equal(f.requests.length, 3);
});
test("semantic modify retains a paused objective and task choices, while independent new work drops them", async () => {
  for (const operation of ["modify", "new"]) {
    const f = setup([batch(1, "click 300,400"), batch(2, 'done "已选择"')]);
    f.pilot.env.platform = "darwin";
    const bus = f.pilot.harness;
    bus.beginGoal(
      "把 https://example.invalid/news 准备给已确认联系人，不要发送",
    );
    bus.pauseGoal();
    const original = bus.goalCurrent();
    f.pilot.goal = original.objective;
    f.pilot.pending = true;
    f.pilot.taskMemory = require("../app/pilot/task-memory").newTaskMemory();
    f.pilot.taskMemory.choices.push({
      question: "哪位？",
      options: ["甲", "乙"],
      userAnswer: "乙",
      frame: 1,
    });
    f.pilot.env.reviewTurn = async (_text, context) => {
      assert.equal(context.choices[0].userAnswer, "乙");
      return { mode: "action", operation };
    };
    let request;
    f.pilot.env.ground = async (value) => {
      request = value;
      return {
        ...value.fallback,
        confidence: 0.9,
        source: "consensus",
        votes: 3,
      };
    };
    await f.pilot.ask("在微信里搜索");
    assert.deepEqual(f.errors, []);
    if (operation === "modify") {
      assert.match(request.goal, /example.invalid\/news/);
      assert.equal(request.taskContext.choices[0].answer, "乙");
      assert.equal(bus.goalCurrent().id, original.id);
    } else {
      assert.doesNotMatch(request.goal, /example.invalid/);
      assert.deepEqual(request.taskContext.choices, []);
      assert.notEqual(bus.goalCurrent().id, original.id);
    }
    assert(!f.ctx.events.some((e) => e[0] === "key" && e[1] === "enter"));
  }
});
test("hotkeys are actually supplied to the planner and withheld in a chat-only call", async () => {
  const f = setup([batch(1, 'done "检查完成"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Safari";
  await f.pilot.ask("在浏览器网页查找这个标题");
  const state = checkpointContext(f.requests[0][1]);
  assert(state.hotkeys.tips.some((tip) => tip.startsWith("browser-find")));
  const call = setup([batch(1, 'done "好的"')]);
  call.pilot.env.call = () => true;
  call.pilot.env.callAssist = () => false;
  call.pilot.env.app = () => "Safari";
  await call.pilot.ask("在浏览器网页查找这个标题");
  assert.equal(checkpointContext(call.requests[0][1]).hotkeys, undefined);
});

test("supplied shortcuts reach native input and the following frame, not just a handbook string", async () => {
  for (const [app, request, shortcut, id] of [
    ["Microsoft Edge", "打开网址前先选中地址栏", "cmd+l", "browser-address"],
    ["Mail", "新建邮件草稿，先不要发送", "cmd+n", "mac-mail-compose"],
    ["WPS Office", "保存当前文档", "cmd+s", "document-save"],
  ]) {
    const f = setup([
      batch(1, `hotkey ${shortcut}`),
      batch(2, 'done "已检查"'),
    ]);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = () => app;
    await f.pilot.ask(request);
    assert.deepEqual(f.errors, []);
    const first = checkpointContext(f.requests[0][1]);
    assert(
      first.hotkeys.tips.some((t) => t.startsWith(id + ":")),
      app,
    );
    assert.deepEqual(
      f.ctx.events.filter(([kind]) => kind === "key"),
      [["key", shortcut.replace("cmd+", "meta+")]],
      app,
    );
    assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 0);
    assert.equal(checkpointView(f.requests[1][1]).frame, 2);
  }
});

test("enterprise chat retrieval reaches the real planner without personal-WeChat workflows", async () => {
  const f = setup([batch(1, 'done "先确认组织和联系人"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "企业微信";
  await f.pilot.ask("在企业微信搜索联系人，先不要发送");
  assert.deepEqual(f.errors, []);
  const state = checkpointContext(f.requests[0][1]);
  assert(state.handbook.some((t) => t.startsWith("WeCom /")));
  assert(!state.handbook.some((t) => t.startsWith("WeChat:")));
  assert(!state.hotkeys?.tips.some((t) => t.startsWith("browser")));
});

test("long cross-app rehearsal retains choices through log churn and refreshes knowledge before every shortcut", async (t) => {
  const choice = assistantCall(
    { question: "企业微信里哪位联系人？", options: ["联系人甲", "联系人乙"] },
    "long-handoff-choice",
  );
  choice.output[0].name = "ask_user";
  const commands = [
    "hotkey cmd+f",
    'type "合成新闻标题"',
    "press esc",
    'switch 企业微信\ntype "must-not-leak"',
    "press tab\npress enter",
    'type "联系人"',
    choice,
    // Simulated loading observations deliberately outlive the raw 12-frame
    // log. They cannot erase the confirmed choice or authorize another search.
    ...Array(14).fill("inspect"),
    'switch QQ\ntype "must-not-leak"',
    "press tab\npress enter",
    'type "项目群"',
    "switch Mail",
    "hotkey cmd+n",
    "hotkey cmd+shift+a",
    "press esc",
    "switch WPS Office",
    "hotkey cmd+s",
    'done "已查看各窗口，未发送"',
  ];
  const f = setup(
    commands.map((command, i) =>
      typeof command === "string" ? batch(i + 1, command) : command,
    ),
  );
  t.after(() => f.pilot.close());
  let app = "Safari",
    captures = 0,
    asked = 0;
  const appTrace = [];
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (name) => {
    app = name;
    appTrace.push(name);
  };
  f.pilot.env.capture.frame = async () => ({
    meta: { app, frameTime: performance.now() },
    // Different frames include unrelated animation/cursor noise; change
    // alone is not asserted as semantic task success by these tests.
    images: [`synthetic-${app}-${++captures}`],
  });
  f.pilot.c.askUser = async () => {
    asked++;
    return "联系人乙";
  };
  await f.pilot.ask(
    "先在 Safari 查找新闻标题，到企业微信确认联系人，再到 QQ 查找群聊，在 Mail 新建邮件草稿并添加附件，最后去 WPS 保存文档；都不要发送。",
  );
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, commands.length);
  assert.equal(asked, 1);
  assert.deepEqual(appTrace, ["企业微信", "QQ", "Mail", "WPS Office"]);
  assert.deepEqual(
    f.ctx.events.filter(([kind]) => kind === "type"),
    [
      ["type", "合成新闻标题"],
      ["type", "联系人"],
      ["type", "项目群"],
    ],
  );
  assert.deepEqual(
    f.ctx.events.filter(([kind]) => kind === "key"),
    [
      ["key", "meta+f"],
      ["key", "escape"],
      ["key", "tab"],
      ["key", "tab"],
      ["key", "meta+n"],
      ["key", "meta+shift+a"],
      ["key", "escape"],
      ["key", "meta+s"],
    ],
  );
  const labels = {
    Safari: "Browser:",
    企业微信: "WeCom /",
    QQ: "QQ messaging",
    Mail: "Mail:",
    "WPS Office": "Office/WPS:",
  };
  for (const [i, [, checkpoint]] of f.requests.entries()) {
    const state = checkpointContext(checkpoint);
    assert(
      state.handbook.some((tip) => tip.startsWith(labels[state.app])),
      `${i}: ${state.app}`,
    );
    assert(state.handbook.join("").length <= 1400);
    assert((state.hotkeys?.tips || []).join("").length <= 1100);
    if (state.app !== "Safari")
      assert(!state.hotkeys?.tips.some((tip) => tip.startsWith("browser")));
  }
  const final = checkpointContext(f.requests.at(-1)[1]);
  assert.equal(final.clarification.userAnswer, "联系人乙");
  assert(final.cumulativeInputs.type.count >= 3);
  assert(
    !JSON.stringify(final.history).includes("合成新闻标题"),
    "early action has left the raw log",
  );
});

test(
  "a late eye and plan after a long cross-app task cannot replay input or speech after owner pause",
  { timeout: 8000 },
  async (t) => {
    const commands = [
      "switch 企业微信",
      'type "联系人"',
      ...Array(14).fill("inspect"),
      "switch Safari",
      "click 500,500",
      "scroll 600",
    ];
    const f = setup(commands.map((command, i) => batch(i + 1, command)));
    const entered = Promise.withResolvers(),
      eye = Promise.withResolvers(),
      late = Promise.withResolvers();
    t.after(() => {
      f.pilot.close();
      eye.resolve("opened");
      late.resolve();
    });
    let app = "Safari",
      frames = 0,
      old;
    const switched = [],
      speech = [];
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
    f.ctx.switchApp = async (name) => {
      app = name;
      switched.push(name);
    };
    f.pilot.env.capture.frame = async () => ({
      meta: { app, frameTime: performance.now() },
      images: [`noisy-frame-${++frames}`],
    });
    f.pilot.env.ground = async () => navProof;
    f.pilot.env.verifyNavigation = () => eye.promise;
    f.pilot.c.streamReply = (text) => {
      speech.push(text);
      return true;
    };
    const send = f.pilot.wire.send;
    f.pilot.wire.send = async (...args) => {
      const result = await send(...args);
      if (f.requests.length === commands.length) {
        old = args;
        args[6].feed(`id${commands.length}`, "scroll 600\n");
        entered.resolve();
        await late.promise; // Bad adapter deliberately ignores cancellation.
        args[7]?.text?.("过期的成功播报");
      }
      return result;
    };
    const running = f.pilot.ask(
      "先到企业微信查看联系人，再回 Safari 打开指定新闻，保留未发送的草稿",
    );
    await entered.promise;
    f.pilot.pause();
    await running;
    assert(old[3].aborted);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    const receipts = f.pilot.harness.effects
      .context()
      .filter((row) => row.state === "verified");
    assert(receipts.length >= 2, "completed app switches remain evidenced");
    const before = [...f.ctx.events];
    eye.resolve("opened");
    late.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.ctx.events, before);
    assert.deepEqual(switched, ["企业微信", "Safari"]);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "scroll").length, 0);
    assert.deepEqual(speech, []);
    assert(
      !f.requests.some(
        ([, checkpoint]) =>
          checkpointContext(checkpoint).verifiedNavigation?.outcome ===
          "opened",
      ),
    );
  },
);

test("WeChat and Mail navigation feedback reaches the actual next checkpoint, not just a handbook", async () => {
  for (const app of ["微信", "Mail"]) {
    const f = setup([
      batch(1, "press tab\npress enter"),
      batch(2, 'type "联系人甲"'),
      batch(3, 'done "填好了，未发送"'),
    ]);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = () => app;
    await f.pilot.ask("找到搜索输入框，输入联系人甲，不发送");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(
      f.ctx.events.filter(([kind]) => kind === "key"),
      [["key", "tab"]],
    );
    const first = checkpointContext(f.requests[0][1]);
    assert(
      first.hotkeys.tips.some((tip) => tip.startsWith("focus-navigation:")),
    );
    const next = checkpointContext(f.requests[1][1]);
    assert.equal(next.keyboardNavigation.kind, "control");
    assert.equal(next.keyboardNavigation.dispatchedFrame, 1);
    assert.equal(next.keyboardNavigation.observedFrame, 2);
    assert.equal(next.keyboardNavigation.pending, false);
    assert.match(next.keyboardNavigation.policy, /not proof of activation/);
    assert.equal(
      checkpointContext(f.requests[2][1]).keyboardNavigation,
      undefined,
    );
    assert.equal(next.keyboardNavigation.attempts, 1);
  }
});

test("an app switch refreshes software knowledge and cannot type into an unobserved destination", async () => {
  const f = setup([
    batch(1, 'hotkey cmd+tab\ntype "must not send"'),
    batch(2, "inspect"),
    batch(3, 'done "已查看"'),
  ]);
  let app = "Safari";
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => app;
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    press(key);
    if (key === "meta+tab") app = "微信";
  };
  await f.pilot.ask("切换到微信，查找联系人，先不要发消息");
  assert.deepEqual(f.errors, []);
  assert(!f.ctx.events.some(([kind]) => kind === "type"));
  const before = checkpointContext(f.requests[0][1]);
  const after = checkpointContext(f.requests[1][1]);
  assert.equal(before.app, "Safari");
  assert.equal(after.app, "微信");
  assert(
    after.handbook.some((tip) => tip.startsWith("WeChat contact search:")),
  );
  assert(!after.hotkeys.tips.some((tip) => tip.startsWith("browser")));
  assert.equal(after.keyboardNavigation.kind, "app");
  assert.equal(after.keyboardNavigation.observedFrame, 2);
});
test("listening owns the resident screen semantic reader", () => {
  const f = setup([]);
  let starts = 0,
    stops = 0;
  f.pilot.env.screenSemantic = {
    start: () => starts++,
    stop: () => stops++,
  };
  f.pilot.listen();
  assert.equal(starts, 1);
  f.pilot.close();
  assert.equal(stops, 1);
});
test("long tasks keep a bounded text history and identical screens pass through", async () => {
  const f = setup([
    ...Array.from({ length: 23 }, (_, i) => batch(i, "inspect")),
    batch(25, 'done "ok"'),
  ]);
  await f.pilot.ask("observe");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["ok"]);
  assert.equal(f.frames(), 24);
  assert.equal(f.requests[1][0][0].type, "custom_tool_call_output");
  assert.equal(f.pilot.log.length, 12);
  assert(!JSON.stringify(summary()).includes("base64"));
});
test("a completed Windows task leaves the same Pilot able to execute a later task", async () => {
  const f = setup([
    batch(1, 'done "first task complete"'),
    batch(2, "click 10,20"),
    batch(3, 'done "second task complete"'),
  ]);
  f.pilot.env.platform = "win32";
  await f.pilot.ask("open the first page");
  await f.pilot.ask("click the next result");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["first task complete", "second task complete"]);
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 10, 20, "left", 1]],
  );
  assert.equal(f.requests.length, 3);
});
test("malformed, duplicate and interrupted tool calls cannot run twice", async () => {
  const f = setup([
    batch(1, "click\nunknown"),
    batch(2, 'type "test"'),
    batch(2, 'type "test"'),
  ]);
  await f.pilot.ask("task");
  assert.deepEqual(f.ctx.events, [["type", "test"]]);
  assert.match(f.errors[0], /Duplicate/);
  const preview = setup([batch(1, "click\npress enter")]);
  preview.pilot.env.preview = () => true;
  await preview.pilot.ask("task");
  assert.equal(preview.ctx.events.length, 0);
});
function chatCall(commands, usage) {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          tool_calls: [
            {
              type: "function",
              id: require("node:crypto").randomUUID(),
              function: {
                name: "desktop",
                arguments: JSON.stringify({ commands }),
              },
            },
          ],
        },
      },
    ],
    usage,
  });
}
function chatFixture(...outputs) {
  const f = setup([]);
  const trace = [],
    messages = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.env.capture.frame = async () => ({
    images: ["frame-" + (messages.length + 1)],
    meta: {},
  });
  f.pilot.wire = new ChatTransport(
    endpoint("studio", {}),
    "",
    async (_, { body }) => {
      const request = JSON.parse(body);
      assert.deepEqual(
        request.tools[0].function,
        require("../app/pilot/dsl").desktopFunction,
      );
      messages.push(request.messages);
      if (!outputs.length) throw Error("Unexpected request");
      const next = outputs.shift();
      return typeof next === "string" ? chatCall(next) : next;
    },
  );
  return { ...f, trace, requests: messages };
}
test("Windows shares passive screen-change evidence with the next model decision", async () => {
  const f = chatFixture(
    "observe 20",
    "observe 20",
    "observe 20",
    'done "checked"',
  );
  Object.assign(f.pilot.env, {
    platform: "win32",
    sample: (image) => {
      const frame = Number(image.slice("frame-".length));
      return new Uint8Array(96 * 60).fill(frame >= 3 ? 80 : 0);
    },
  });
  await f.pilot.ask("Check the page and continue when it changes");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 4);
  const state = (index) => chatContext(f.requests[index]);
  for (const [index, expected] of [
    [
      1,
      { afterFrame: 2, consecutiveNoObviousChange: 1, meanPixelDifference: 0 },
    ],
    [
      2,
      { afterFrame: 3, consecutiveNoObviousChange: 0, meanPixelDifference: 80 },
    ],
    [
      3,
      { afterFrame: 4, consecutiveNoObviousChange: 1, meanPixelDifference: 0 },
    ],
  ]) {
    const progress = state(index).screenProgress;
    assert.deepEqual(
      Object.fromEntries(
        Object.keys(expected).map((key) => [key, progress[key]]),
      ),
      expected,
    );
    assert(progress.lastPassiveActionDurationMs > 0);
    assert(
      progress.comparisonIntervalMs >= progress.lastPassiveActionDurationMs,
    );
    assert.equal(
      progress.totalPassiveActionDurationMs,
      progress.consecutiveNoObviousChange
        ? progress.lastPassiveActionDurationMs
        : 0,
    );
    assert.equal(
      progress.totalLowDifferenceComparisonIntervalMs,
      progress.consecutiveNoObviousChange ? progress.comparisonIntervalMs : 0,
    );
    assert.equal(progress.noObviousChange, index !== 2);
  }
  const traced = new Map();
  for (const row of f.trace)
    if (row.screenProgress)
      traced.set(row.frame, row.screenProgress.consecutiveNoObviousChange);
  assert.deepEqual([...traced.values()], [1, 0, 1]);
  assert.deepEqual(f.ctx.events, []);
});
test("Windows accumulates consecutive low-difference passive intervals", async () => {
  const f = chatFixture("observe 20", "observe 20", 'done "checked"');
  let frameTime = 1000;
  Object.assign(f.pilot.env, {
    platform: "win32",
    sample: () => new Uint8Array(96 * 60).fill(0),
  });
  f.pilot.env.capture.frame = async () => ({
    images: ["static-frame"],
    meta: { frameTime: (frameTime += 250) },
  });
  await f.pilot.ask("Wait for the page to change");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 3);
  const first = chatContext(f.requests[1]).screenProgress;
  const second = chatContext(f.requests[2]).screenProgress;
  assert.equal(first.consecutiveNoObviousChange, 1);
  assert.equal(second.consecutiveNoObviousChange, 2);
  assert.equal(
    second.totalPassiveActionDurationMs,
    first.lastPassiveActionDurationMs + second.lastPassiveActionDurationMs,
  );
  assert.equal(
    second.totalLowDifferenceComparisonIntervalMs,
    first.comparisonIntervalMs + second.comparisonIntervalMs,
  );
});
test("Windows passive comparison uses the captured frame timestamp", async () => {
  const f = chatFixture("observe 20", 'done "checked"');
  let frame = 0;
  Object.assign(f.pilot.env, {
    platform: "win32",
    sample: () => new Uint8Array(96 * 60).fill(0),
  });
  f.pilot.env.capture.frame = async () => ({
    images: ["timed-frame"],
    meta: { frameTime: (frame += 1) === 1 ? 1000 : 1250 },
  });
  await f.pilot.ask("Wait for the page to change");
  assert.deepEqual(f.errors, []);
  const progress = chatContext(f.requests[1]).screenProgress;
  assert.equal(progress.comparisonIntervalMs, 250);
  assert(progress.comparisonIntervalMs >= progress.lastPassiveActionDurationMs);
});
test("Windows DeepSeek and Kimi inspect focus before more input", async () => {
  for (const model of [
    "deepseek/deepseek-v4.1-flash-1214",
    "moonshotai/kimi-k3.1-pro",
  ]) {
    const f = chatFixture(
      'click 820,230\npaste "private"\npress enter',
      'done "checked"',
    );
    f.pilot.c.model = model;
    f.pilot.env.platform = "win32";
    await f.pilot.ask("Select the button");
    assert.deepEqual(f.errors, []);
    assert.equal(f.requests.length, 2);
    assert.equal(chatScreen(f.requests[1]), "frame-2");
    assert.deepEqual(
      f.ctx.events.filter(([name]) => name !== "move"),
      [["click", 820, 230, "left", 1]],
    );
    assert.doesNotMatch(chatText(f.requests[1]), /private/);
    assert.match(chatText(f.requests[1]), /Stopped after the click/);
  }
});
test("Windows retains the original request when focus is denied before frame one", async () => {
  const f = chatFixture('done "ok"');
  const pauses = [];
  let attempts = 0;
  Object.assign(f.pilot.env, {
    platform: "win32",
    activateTarget: async () => {
      if (!attempts++) throw Error("Focus unavailable");
    },
    recover: (message) => pauses.push(message),
  });
  await f.pilot.ask("Find the current version");
  assert.deepEqual(pauses, ["Focus unavailable"]);
  assert(f.pilot.pending);
  assert.equal(f.requests.length, 0);
  assert.equal(f.ctx.events.length, 0);
  await f.pilot.ask("continue");
  assert.equal(attempts, 2);
  assert.equal(chatContext(f.requests[0]).request, "Find the current version");
  assert(!f.pilot.pending);
});

test("Visual click rechecks local pixels and withholds stale or unstable targets", async () => {
  for (const repeats of [1, 3]) {
    const f = chatFixture(
      ...Array(repeats).fill("click 20,20"),
      'done "changed"',
    );
    f.pilot.c.model = "deepseek-flash";
    const pauses = [];
    const sample = Buffer.alloc(320 * 200 * 4);
    const fresh = { sample, centers: [[40, 40]] };
    Object.assign(f.pilot.env, {
      platform: "win32",
      foreground: () => 1,
      analyzeView: (image) => image,
      recover: (message) => pauses.push(message),
    });
    f.pilot.env.capture.frame = async () => ({
      meta: {},
      images: ["stub"],
      analysis: { centers: [[20, 20]], sample },
    });
    f.pilot.env.capture.snapshot = async () => fresh;
    if (repeats === 3)
      f.pilot.env.diagnose = (_, row) => {
        if (row.loopState === "recovery-exhausted") f.pilot.pause();
      };
    await f.pilot.ask("Select");
    assert.deepEqual(f.errors, []);
    assert(!f.ctx.events.some(([op]) => op === "click"));
    assert.match(chatText(f.requests[1]), /Visual target changed/);
    assert.equal(f.requests[0][2].content[0].text.includes("sample"), false);
    if (repeats === 3) {
      assert.equal(f.requests.length, 4);
      assert.deepEqual(pauses, []);
      assert.deepEqual(f.messages, []);
      assert(f.pilot.pending);
    }
  }
});

test("Windows assisted clicks with a stale foreground are withheld", async () => {
  const f = chatFixture("click 20,20", 'done "changed"');
  f.pilot.c.model = "deepseek-flash";
  Object.assign(f.pilot.env, {
    platform: "win32",
    foreground: () => f.requests.length + 1,
  });
  await f.pilot.ask("Select");
  assert.deepEqual(f.errors, []);
  assert(!f.ctx.events.some(([name]) => name === "click"));
  assert.equal(f.requests.length, 2);
  assert.match(chatText(f.requests[1]), /Foreground window changed/);
});
test("Assisted click checks window bounds again after inference", async () => {
  const f = chatFixture("click 20,20", 'done "moved"');
  f.pilot.c.model = "deepseek-flash";
  Object.assign(f.pilot.env, {
    platform: "win32",
    foreground: () => 1,
    windowState: () => f.requests.length,
  });
  await f.pilot.ask("click");
  assert.deepEqual(f.errors, []);
  assert(!f.ctx.events.some(([op]) => op === "click"));
  assert.match(chatText(f.requests[1]), /Foreground window changed/);
});
test("Windows transient gateway failures retry once then pause and resume with receipts", async () => {
  const failure = () => new Response("", { status: 503 });
  const f = chatFixture("press tab", failure(), failure(), 'done "ok"');
  const paused = [];
  Object.assign(f.pilot.env, {
    platform: "win32",
    recover: (message) => paused.push(message),
  });
  await f.pilot.ask("Check focus");
  assert.equal(f.requests.length, 3);
  assert.equal(paused.length, 1);
  assert.match(paused[0], /503/);
  assert(f.pilot.pending);
  await f.pilot.ask("continue");
  assert.deepEqual(f.messages, ["ok"]);
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  for (let i = 1; i < 4; i++) {
    const state = chatContext(f.requests[i]);
    assert.equal(state.request, "Check focus");
    assert.equal(state.history.at(-1).completed, 1);
    assert.equal(chatScreen(f.requests[i]), "frame-" + (i + 1));
  }
});
test("Windows authentication errors pause without retry; cancel removes the checkpoint", async () => {
  const f = chatFixture(new Response("", { status: 401 }));
  const paused = [];
  Object.assign(f.pilot.env, {
    platform: "win32",
    recover: (m) => paused.push(m),
  });
  await f.pilot.ask("test");
  assert.equal(f.requests.length, 1);
  assert.match(paused[0], /401/);
  assert.equal(f.pilot.suspendedTask().goal, "test");
  await f.pilot.ask("cancel");
  assert.equal(f.pilot.suspendedTask(), undefined);
});
test("Windows deduplicates tool calls across resume but accepts reused IDs on a fresh task", async () => {
  const f = setup([
    batch(1, "press enter"),
    batch(1, "press enter"),
    batch(1, "press enter"),
    batch(1, 'done "after cancel"'),
    batch(1, 'done "new task"'),
  ]);
  Object.assign(f.pilot.env, {
    platform: "win32",
    recover: (message) => f.errors.push(message),
  });
  await f.pilot.ask("submit");
  await f.pilot.ask("continue");
  assert.equal(f.errors.length, 2);
  assert(f.errors.every((e) => /Duplicate/.test(e)));
  assert.deepEqual(f.ctx.events, [["key", "enter"]]);
  await f.pilot.ask("cancel");
  await f.pilot.ask("read");
  await f.pilot.ask("read another");
  assert.deepEqual(f.messages.slice(-2), ["after cancel", "new task"]);
  assert.equal(f.errors.length, 2);
});
test("Windows lock snapshot preserves an in-flight Enter once, even after history rolls over", async () => {
  const f = setup([batch(1, "press enter\npress tab")]);
  f.pilot.env.platform = "win32";
  const sent = Promise.withResolvers();
  f.ctx.driver.press = (key) => {
    f.ctx.events.push(key);
    sent.resolve();
  };
  const first = f.pilot.ask("submit once");
  await sent.promise;
  const saved = f.pilot.suspendedTask(true);
  assert.deepEqual(saved, f.pilot.suspendedTask(true));
  assert.equal(f.pilot.progress, 0);
  f.pilot.close();
  await first;
  assert.equal(saved.progress, 1);
  assert.equal(saved.log[0].completed, 1);
  assert.equal(saved.log[0].remaining, 1);
  assert.equal(saved.log[0].interrupted, true);
  assert.deepEqual(f.ctx.events, ["enter"]);
  const g = setup([
    ...Array.from({ length: 12 }, (_, i) => batch(i + 2, "inspect")),
    batch(14, 'done "checked"'),
  ]);
  g.pilot.env.platform = "win32";
  g.pilot.restoreTask(saved);
  await g.pilot.ask("continue");
  assert.equal(checkpointContext(g.requests[0][1]).completedSteps, 1);
  const final = checkpointContext(g.requests.at(-1)[1]);
  assert.equal(final.cumulativeInputs.enter.count, 1);
  assert.deepEqual(final.earlierActions, [
    { frame: 1, actions: ["press enter"], interrupted: true },
  ]);
  assert.deepEqual(g.ctx.events, []);
  assert.deepEqual(g.errors, []);
});
test("Windows immediate correction carries partial text progress without counting the unsent tail", async () => {
  const f = setup([
    batch(1, 'press right\ntype "' + "x".repeat(150) + '"\npress enter'),
    batch(2, 'done "paused"'),
  ]);
  f.pilot.env.platform = "win32";
  const typed = Promise.withResolvers();
  f.ctx.driver.type = (value) => {
    f.ctx.events.push(["type", value.length]);
    typed.resolve();
  };
  const first = f.pilot.ask("write");
  await typed.promise;
  f.pilot.pause();
  await f.pilot.ask("do not submit");
  await first;
  const next = checkpointContext(f.requests[1][1]);
  assert.equal(next.request, "write\nUser update: do not submit");
  assert.equal(next.completedSteps, 1);
  assert.equal(next.history[0].remaining, 2);
  assert.equal(next.history[0].partialCharacters, 60);
  assert.equal(next.history[0].interrupted, true);
  assert.equal(f.pilot.progress, 1);
  assert.deepEqual(f.pilot.taskMemory.edits, [
    {
      frame: 1,
      actions: ["press right"],
      partialCharacters: 60,
      interrupted: true,
    },
  ]);
  assert.deepEqual(f.ctx.events, [
    ["key", "right"],
    ["type", 60],
  ]);
  assert.deepEqual(f.errors, []);
});
test("Windows superseded streams retain progress and never poison a fresh task's call IDs", async () => {
  const f = setup([batch(2, 'done "paused"'), batch(1, 'done "new task"')]);
  f.pilot.env.platform = "win32";
  const ready = Promise.withResolvers(),
    late = Promise.withResolvers();
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const stream = args.at(-1);
    stream.feed("id1", "scroll -10\n");
    await stream.queue;
    ready.resolve();
    return late.promise;
  };
  const first = f.pilot.ask("read");
  await ready.promise;
  assert(f.pilot.suspendedTask(true).seen.has("id1"));
  f.pilot.wire.send = send;
  await f.pilot.ask("keep still");
  assert.equal(checkpointContext(f.requests[0][1]).completedSteps, 1);
  await f.pilot.ask("cancel");
  f.pilot.wire.send = async (...args) => {
    late.resolve(batch(1, "scroll -10\npress enter"));
    await first;
    return send(...args);
  };
  await f.pilot.ask("next");
  assert.equal(f.messages.at(-1), "new task");
  assert.deepEqual(f.ctx.events, [["scroll", -10, 0]]);
  assert.deepEqual(f.errors, []);
});
test("Windows compact progress survives long runs without retaining old typed text", async () => {
  const commands = [
    'type "sensitive"',
    ...Array(13).fill("inspect"),
    'done "ok"',
  ];
  // This test checks progress retention, not the conservative byte-based
  // fallback near the task budget. Report fixture usage like a real gateway.
  const f = chatFixture(
    ...commands.map((command) =>
      chatCall(command, {
        prompt_tokens: 2000,
        completion_tokens: 20,
        total_tokens: 2020,
      }),
    ),
  );
  f.pilot.env.platform = "win32";
  await f.pilot.ask("check");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["ok"]);
  assert.equal(f.requests.length, 15);
  const state = chatContext(f.requests.at(-1));
  assert.deepEqual(state.earlierActions, [{ frame: 1, actions: ["type"] }]);
  assert(!JSON.stringify(state).includes("sensitive"));
  assert.equal(state.history.length, 12);
});
test("working memory summarizes long runs and keeps milestones beyond history", async () => {
  const f = setup([
    batch(1, 'type "secret draft"'),
    ...Array.from({ length: 30 }, (_, i) => batch(i + 2, "scroll -120")),
    batch(32, 'done "scrolled"'),
  ]);
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.filter(([op]) => op === "scroll").length * -3);
  await f.pilot.ask("scroll to the bottom");
  const state = checkpointContext(f.requests.at(-1)[1]);
  assert.equal(state.history.length, 12);
  assert.equal(state.workingMemory.progress.completed, 31);
  assert.equal(state.workingMemory.progress.frame, 31);
  assert.equal(state.workingMemory.steps.length, 12);
  assert(
    state.workingMemory.summary.some((row) =>
      row.actions.includes("scroll -120"),
    ),
  );
  assert(
    state.workingMemory.milestones.some((row) =>
      row.actions.includes("type [12 chars]"),
    ),
  );
  assert(!JSON.stringify(state).includes("secret draft"));
});
test("working memory keeps the original goal and user updates separate", async () => {
  const f = setup([batch(1, 'done "saved"'), batch(2, 'done "copied"')]);
  await f.pilot.ask("把文件保存到桌面");
  await f.pilot.ask("再复制一份");
  const state = checkpointContext(f.requests[1][1]);
  assert.deepEqual(state.workingMemory.goal, {
    original: "把文件保存到桌面",
    updates: ["再复制一份"],
  });
});
test("working memory survives a suspend and restore round trip", async () => {
  const f = chatFixture(
    "scroll -120",
    new Response("", { status: 401 }),
    'done "ok"',
  );
  Object.assign(f.pilot.env, { platform: "win32", recover: () => {} });
  await f.pilot.ask("scroll the page");
  const task = f.pilot.suspendedTask();
  assert.equal(task.workingMemory.completed, 1);
  f.pilot.close();
  assert.equal(f.pilot.workingMemory.context([]), undefined);
  f.pilot.restoreTask(task);
  await f.pilot.ask("继续");
  const state = chatContext(f.requests.at(-1));
  assert.equal(state.workingMemory.progress.completed, 1);
  assert.equal(state.history[0].changed, true);
});
test("Windows keeps an acknowledged correction across questions, retries and a settings round trip", async () => {
  const reply = (content) =>
    Response.json({ choices: [{ message: { content } }] });
  const f = chatFixture(
    reply("Which folder should I use?"),
    new Response("", { status: 401 }),
    new Response("", { status: 503 }),
    reply("收到。"),
    reply("当前是记事本。"),
    reply("Which folder should I use?"),
    ...Array(15).fill("inspect"),
    'done "已检查"',
  );
  const answers = ["April", "June"];
  // This exercises long-lived memory, not a prompt-size-dependent token cap.
  f.pilot.settings.tokens = 1000000;
  f.pilot.c.askUser = async () => answers.shift();
  const paused = [];
  Object.assign(f.pilot.env, {
    platform: "win32",
    recover: (m) => paused.push(m),
  });
  await f.pilot.ask("把汇总放好");
  assert.match(paused[0], /401/);
  await f.pilot.ask("只准备草稿，不要发送");
  await f.pilot.ask("当前页面是什么？");
  const task = f.pilot.suspendedTask();
  assert.equal(task.goal, "把汇总放好\nUser update: 只准备草稿，不要发送");
  f.pilot.close();
  f.pilot.restoreTask(task);
  await f.pilot.ask("换一个目录");
  assert.deepEqual(f.errors, []);
  const state = chatContext(f.requests.at(-1));
  assert.deepEqual(state.requestRevisions, [
    { revision: 0 },
    { revision: 1, afterFrame: 2 },
    { revision: 3, afterFrame: 5 },
  ]);
  assert.match(state.request, /只准备草稿，不要发送.*换一个目录/s);
  assert.equal(state.answeredUpdates[0].text, "当前页面是什么？");
  assert.equal(state.earlierChoices[0].userAnswer, "April");
  assert.equal(state.earlierChoices[0].afterUpdate, 0);
  assert.equal(state.clarification.userAnswer, "June");
  assert.equal(state.clarification.afterUpdate, 3);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.suspendedTask(true).taskMemory, undefined);
});
test("Windows desktop done can acknowledge a correction or answer an aside without ending the paused task", async () => {
  const f = chatFixture(
    new Response("", { status: 401 }),
    'done "收到。"',
    'done "当前是记事本。"',
    "press tab",
    'done "已切换焦点。"',
    'done "当前是记事本。"',
  );
  Object.assign(f.pilot.env, { platform: "win32", recover: () => {} });
  await f.pilot.ask("定位到编辑区");
  await f.pilot.ask("不要提交，只切换焦点");
  await f.pilot.ask("当前页面是什么？");
  assert.deepEqual(f.ctx.events, []);
  const saved = f.pilot.suspendedTask();
  assert.equal(saved.goal, "定位到编辑区\nUser update: 不要提交，只切换焦点");
  await f.pilot.ask("按 Tab");
  assert.equal(f.pilot.pending, false);
  const state = chatContext(f.requests[3]);
  assert.equal(state.request, saved.goal + "\nUser update: 按 Tab");
  assert.equal(state.answeredUpdates[0].text, "当前页面是什么？");
  await f.pilot.ask("当前页面是什么？");
  assert.equal(f.pilot.pending, false);
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  assert.deepEqual(f.errors, []);
});
test("Windows desktop done can finish an updated task after a new clarification without input", async () => {
  const f = chatFixture(
    new Response("", { status: 401 }),
    'done "你想选择哪个目录？"',
    'done "四月目录中有两项。"',
  );
  Object.assign(f.pilot.env, { platform: "win32", recover: () => {} });
  f.pilot.c.askUser = async () => "四月";
  await f.pilot.ask("查看目录");
  await f.pilot.ask("只看条目数");
  assert.equal(f.pilot.pending, false);
  assert.equal(f.pilot.suspendedTask(), undefined);
  assert.equal(f.pilot.memory.turns.at(-1).answer, "四月目录中有两项。");
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
});
test("Windows preserves short constraints between large updates in a resumed request", async () => {
  const pause = () => new Response("", { status: 401 });
  const f = chatFixture(pause(), pause(), pause(), 'done "ok"');
  Object.assign(f.pilot.env, { platform: "win32", recover: () => {} });
  await f.pilot.ask("汇总报告" + "甲".repeat(9000));
  await f.pilot.ask("不要提交，只在本地预览");
  await f.pilot.ask("乙".repeat(9000) + "改成中文");
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  const state = chatContext(f.requests.at(-1));
  assert.equal(state.userContextIncomplete, true);
  assert.deepEqual(state.requestRevisions, [
    { revision: 0, clipped: true },
    { revision: 1, afterFrame: 1 },
    { revision: 2, afterFrame: 2, clipped: true },
  ]);
  assert(state.request.length <= 12000);
  assert.match(state.request, /^汇总报告.*不要提交，只在本地预览.*改成中文$/s);
  assert.deepEqual(f.ctx.events, []);
});
test("Windows 80 navigation batches, two choices, connection loss and a settings round trip", async () => {
  const ask = (question) =>
    Response.json({ choices: [{ message: { content: question } }] });
  const f = chatFixture(
    ask("Which folder should I use?"),
    'type "private draft"\npress enter',
    ...Array(40).fill("scroll -120"),
    ask("Which format should I use?"),
    ...Array(40).fill("scroll -120"),
    new Response("", { status: 401 }),
    "press tab",
    'done "checked"',
    'done "next"',
  );
  const answers = ["April", "PDF"];
  f.pilot.c.askUser = async () => answers.shift();
  const paused = [];
  Object.assign(f.pilot.env, {
    platform: "win32",
    recover: (m) => paused.push(m),
  });
  f.pilot.settings.tokens = 5000000;
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.filter(([op]) => op === "scroll").length * -3);
  await f.pilot.ask("Prepare an export without sending it");
  assert.match(paused[0] ?? "", /401/);
  const task = f.pilot.suspendedTask();
  f.pilot.close();
  f.pilot.restoreTask(task);
  await f.pilot.ask("Leave the filename unchanged");
  assert.deepEqual(f.errors, []);
  const state = chatContext(f.requests.at(-1));
  assert.equal(state.history.length, 12);
  assert(
    state.history.every(
      (r) => r.commands === "scroll -120" || r.commands === "press tab",
    ),
  );
  assert.deepEqual(state.earlierActions, [
    { frame: 2, actions: ["type", "press enter"] },
  ]);
  assert.equal(state.earlierChoices[0].userAnswer, "April");
  assert.equal(state.clarification.userAnswer, "PDF");
  assert.match(state.request, /without sending it[\s\S]*filename unchanged/);
  assert.doesNotMatch(JSON.stringify(state), /private draft/);
  assert.equal(
    f.ctx.events.filter(([op, key]) => op === "key" && key === "enter").length,
    1,
  );
  assert.equal(state.completedSteps, 83);
  await f.pilot.ask("another task");
  const next = chatContext(f.requests.at(-1));
  assert.deepEqual(next.history, []);
  assert.equal(next.earlierActions, undefined);
  assert.equal(next.earlierChoices, undefined);
  assert.equal(next.conversation.previousTurns[0].request, state.request);
});
test("Windows compact history never marks a partial input or predicted tail as complete", () => {
  const { recordInputs, taskContext } = require("../app/pilot/task-memory");
  const memory = { edits: [], interactions: [], choices: [] };
  recordInputs(memory, parse('type "private"\npress enter'), {
    frame: 1,
    completed: 0,
    partialCharacters: 3,
    interrupted: true,
  });
  for (let i = 2; i <= 101; i++)
    recordInputs(memory, parse("press enter"), { frame: i, completed: 1 });
  const { earlierActions } = taskContext(memory, []);
  assert.equal(earlierActions.length, 12);
  assert.deepEqual(earlierActions[0], {
    frame: 1,
    actions: [],
    partialCharacters: 3,
    interrupted: true,
  });
  assert.equal(earlierActions.at(-1).frame, 101);
});
test("Pilot chat sends the upstream gateway instructions and scroll tool across fresh frames", async () => {
  const f = chatFixture("scroll -480\nobserve 1", 'done "finished"');
  f.pilot.env.platform = "win32";
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.some(([op]) => op === "scroll") ? -3 : 0);
  await f.pilot.ask("Search for the item and inspect the results");
  assert.deepEqual(f.errors, []);
  const { instructions, desktopFunction } = require("../app/pilot/dsl");
  assert.match(
    desktopFunction.description,
    /scroll DY\[,DX\] \(DY: - up, \+ down; DX horizontal\)/,
  );
  assert.match(desktopFunction.description, /observe \[MS\] for a fresh frame/);
  assert.deepEqual(f.ctx.events, [["scroll", -480, 0]]);
  assert.equal(f.requests.length, 2);
  for (const [i, request] of f.requests.entries()) {
    assert(request[0].content.startsWith(instructions));
    for (const expected of [
      require("../app/asr-phonetics").phoneticInstructions,
      require("../app/task-material-tool").instructions,
      require("../app/task-data-tool").instructions,
      require("../app/interaction").conciseReplies,
      require("../app/interaction").requestWorkPolicy,
      "Recent assistant/tool pairs are historical records",
      "Output one supplied tool call for the next local result",
    ])
      assert(request[0].content.includes(expected));
    assert.equal(request[0].content, f.requests[0][0].content);
    assert.equal(chatScreen(request), "frame-" + (i + 1));
  }
});
test("Windows Start splits the original Notepad batch and requires new visual decisions", async () => {
  const f = chatFixture(
    'press META\n type "Notepad"',
    'type "Notepad"',
    "press ENTER",
    'type "Sample text"\nhotkey ctrl+s',
    'done "checked"',
  );
  f.pilot.env.platform = "win32";
  const inputs = [];
  f.pilot.env.execute = async (steps, ctx, signal, receipt) => {
    inputs.push([f.requests.length, ...steps.map((s) => s.text)]);
    await execute(steps, ctx, signal, receipt);
  };
  await f.pilot.ask("Write a short description in a new text document");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(inputs, [
    [1, "meta"],
    [2, "Notepad"],
    [3, "enter"],
    [4, "Sample text", "ctrl+s"],
  ]);
  const receipt = chatContext(f.requests[1]).history.at(-1);
  assert.equal(receipt.commands, "press META");
  assert.equal(receipt.completed, 1);
  assert.equal(receipt.requested, 1);
  assert.match(receipt.screenCheck, /Verify the visible target/);
  assert.equal(chatScreen(f.requests[1]), "frame-2");
  assert.equal(f.trace[1].discarded.trim(), 'type "Notepad"');
  assert.equal(f.trace.at(-1).state, "answer");
});

test("Windows Start preserves scope, Preview and full batch validation", async () => {
  const { validateScope } = require("../app/windows/scope");
  for (const key of ["META", "Win", "windows"]) {
    const input = "press " + key;
    assert.throws(() => parse(input, "darwin"));
    assert.throws(() => parse(input, "linux"));
    assert.throws(
      () => validateScope(parse(input, "win32")),
      /leave the selected/,
    );
    assert.throws(() =>
      parse("keydown ctrl\n" + input + "\nkeyup ctrl", "win32"),
    );
    assert.throws(() => parse("down\n" + input + "\nup", "win32"));
  }
  for (const tail of [
    "type invalid",
    'paste "sudo ls"',
    'type "shutdown /s"',
    "keydown ctrl",
  ]) {
    assert.throws(() => parse("press meta\n" + tail, "win32"));
  }
  for (const key of ["ctrl", "shift", "alt", "cmd", "meta+", "NOTAKEY"]) {
    assert.throws(() => parse("press " + key, "win32"));
  }
  const preview = setup([batch(1, 'press META\ntype "Notepad"')]);
  preview.pilot.env.platform = "win32";
  preview.pilot.env.preview = () => true;
  await preview.pilot.ask("New document");
  assert.deepEqual(preview.ctx.events, []);
  assert.match(preview.messages[0], /Preview/);
  const scoped = setup([batch(1, 'press META\ntype "Notepad"')]);
  scoped.pilot.env.platform = "win32";
  scoped.ctx.validate = validateScope;
  await scoped.pilot.ask("New document");
  assert.deepEqual(scoped.ctx.events, []);
  assert.match(scoped.errors[0], /leave the selected/);
});

test("Windows tool mode displays command-shaped replies without sending input", async () => {
  for (const content of [
    "press enter",
    "click 12,34\npress enter",
    'done "hello"',
  ]) {
    const f = chatFixture(
      Response.json({
        choices: [{ message: { content }, finish_reason: "stop" }],
      }),
    );
    await f.pilot.ask("Read the text on screen");
    assert.deepEqual(f.ctx.events, []);
    assert.deepEqual(f.messages, [content]);
    assert.equal(f.requests.length, 1);
    assert.equal(f.trace[0].state, "answer");
  }
});
test("Windows checks the token budget before input or a follow-up request", async () => {
  for (const usage of [
    { total_tokens: 50 },
    { total_tokens: 10, prompt_tokens: -1 },
    { prompt_tokens: 7, completion_tokens: 3 },
    { prompt_tokens: 2 },
    { total_tokens: 0 },
    { total_tokens: "50" },
    undefined,
  ]) {
    const f = chatFixture(chatCall("press enter", usage));
    f.pilot.settings.tokens = 10;
    await f.pilot.ask("test");
    assert.deepEqual(f.ctx.events, []);
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.errors, ["Task token budget reached."]);
  }
  const f = chatFixture(
    chatCall("press tab", { total_tokens: 6 }),
    chatCall("press enter", { total_tokens: 4 }),
  );
  f.pilot.settings.tokens = 10;
  const budgetEvents = [];
  f.pilot.env.diagnose = (event, value) =>
    budgetEvents.push({ event, ...value });
  await f.pilot.ask("test");
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.errors, ["Task token budget reached."]);
  assert(
    budgetEvents.some(
      (row) =>
        row.reason === "task-token-budget" &&
        row.tokenSpent === 10 &&
        row.tokenLimit === 10 &&
        row.plannerRounds === 2,
    ),
  );
});
test("Windows chat executes only the current screen's commands and replans from fresh pixels", async () => {
  for (const [at, tail] of [
    ["786,174", "observe 1000\nobserve 500\n无法确认搜索结果。"],
    [
      "815,199",
      "observe 500\nclick 446,214\nobserve 500\nobserve 500\n未能确认结果。",
    ],
  ]) {
    const first =
      "click " + at + '\nhotkey ctrl+f\npaste "sample"\nobserve 500';
    const f = chatFixture(first + "\n" + tail, 'done "verified"');
    await f.pilot.ask("Find sample");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.messages, ["verified"]);
    assert.deepEqual(
      f.ctx.events.filter(([name]) => name !== "move"),
      [
        ["click", ...at.split(",").map(Number), "left", 1],
        ["key", "ctrl+f"],
        ["paste", "sample"],
      ],
    );
    assert.deepEqual(
      f.trace.map((t) => [t.state, t.completed]),
      [
        ["running", 0],
        ["executed", 4],
        ["answer", 0],
      ],
    );
    assert.equal(f.trace[1].discarded, tail);
    assert.equal(f.trace[1].commands, first);
    assert.equal(f.requests.length, 2);
    assert.equal(chatScreen(f.requests[1]), "frame-2");
    const receipt = chatContext(f.requests[1]).history.at(-1);
    assert.equal(receipt.commands, first);
    assert.equal(receipt.completed, 4);
    assert(!JSON.stringify(f.requests[1]).includes("446,214"));
    assert(!JSON.stringify(f.pilot.log).includes("确认"));
  }
});
test("Windows chat preserves preview, batch limits and input validation across screen checks", async () => {
  for (const invalid of [
    "click 1,2\nobserve 100\nclick 1001,0",
    "click 1,2\nobserve 100\nunknown",
    'click 1,2\ninspect\npaste "sudo ls"',
    "click 1,2\nobserve 10\nkeydown ctrl",
    "down\ninspect\nup",
    'delete "file"\nobserve\nclick 1,1',
    'click 1,2\ndone "sent"',
    "click 1,2\n" + "observe\n".repeat(16),
  ]) {
    const f = chatFixture(invalid, invalid);
    await f.pilot.ask("test");
    assert.deepEqual(f.ctx.events, []);
    assert.equal(f.trace.at(-1).state, "rejected");
  }
  const f = chatFixture("click 25,90\ninspect\nclick 2,5\nobserve");
  f.pilot.env.preview = () => true;
  await f.pilot.ask("test");
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.trace[0].state, "preview");
  assert.equal(f.trace[0].discarded, "click 2,5\nobserve");
});
test("trace preserves rejected line 3, correction and actual execution separately", async () => {
  const bad = 'click 5,5\ntype "hello"\ndone "sent"';
  const f = setup([
    batch(1, bad),
    batch(2, "click 5,5"),
    batch(3, 'done "checked"'),
  ]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  await f.pilot.ask("test");
  assert.equal(trace[0].line, 3);
  assert.equal(trace[0].commands, bad);
  assert.match(trace[0].detail, /done alone/);
  assert.match(chatText(f.requests[1]), /done alone/);
  assert.deepEqual(
    trace.map((r) => [r.state, r.completed]),
    [
      ["retry", 0],
      ["running", 0],
      ["executed", 1],
      ["answer", 0],
    ],
  );
  assert.equal(trace.at(-1).commands, 'done "checked"');
  assert.deepEqual(
    f.ctx.events.map((e) => e[0]),
    ["move", "click"],
  );
  assert(!JSON.stringify(trace).includes("base64"));
});
test("without the Windows policy a second invalid batch still sends no input", async () => {
  const bad = "click 5,5\npress enter\ntype hello";
  const f = setup([batch(1, bad), batch(2, bad)]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.c.translate = (text, values) =>
    require("../app/i18n").translate("zh-Hans", text, values);
  await f.pilot.ask("test");
  assert.deepEqual(
    trace.map((r) => r.state),
    ["retry", "rejected"],
  );
  assert.equal(trace[1].line, 3);
  assert.match(f.errors[0], /第 3 行.*双引号/);
  assert.deepEqual(f.ctx.events, []);
});
test("Windows replans from fresh frames after two format errors and a missed click", async () => {
  const f = chatFixture(
    "press tab",
    "click 534,400\npaste sample",
    "click 534,400\ntype sample",
    'click 534,400\npaste "unverified"',
    'click 540,410\npaste "sample"',
    'done "verified"',
  );
  f.pilot.env.correctionLimit = 3;
  let fences = 0;
  f.pilot.env.capture.fence = () => fences++;
  const click = f.ctx.driver.click;
  f.ctx.driver.click = () => {
    f.ctx.driver.click = click;
    throw new PointerAlignmentError();
  };
  await f.pilot.ask("test");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["verified"]);
  assert.equal(fences, 5);
  assert.equal(f.pilot.progress, 3);
  assert.deepEqual(
    f.requests.map((r) => chatScreen(r)),
    Array.from({ length: 6 }, (_, i) => "frame-" + (i + 1)),
  );
  const miss = chatContext(f.requests[4]).history.at(-1);
  assert.match(miss.error, /before the click/);
  assert.equal(miss.completed, 0);
  assert.equal(miss.remaining, 2);
  assert.equal(miss.interrupted, true);
  assert.deepEqual(
    f.ctx.events.filter(([event]) => event !== "move"),
    [
      ["key", "tab"],
      ["click", 540, 410, "left", 1],
      ["paste", "sample"],
    ],
  );
  assert.deepEqual(
    f.trace
      .filter((t) => t.state !== "running")
      .map((t) => [t.state, t.completed]),
    [
      ["executed", 1],
      ["retry", 0],
      ["retry", 0],
      ["replan", 0],
      ["executed", 2],
      ["answer", 0],
    ],
  );
});
function stallPointer(ctx) {
  const before = ctx.point();
  ctx.driver.active = () => 7;
  ctx.driver.cursorPosition = ctx.point;
  ctx.driver.move = (target) => {
    const error = new WindowsInputError("Windows could not move the pointer.");
    error.foreground = 7;
    error.nativeDiagnostic = {
      before,
      target,
      actual: before,
      sameForeground: true,
      cursorAvailable: true,
      sendInput: { sent: true, sentCount: 1, error: 0 },
    };
    throw error;
  };
}
test("an accepted but stationary Windows move discards the click and tail and replans on a fresh frame", async () => {
  const f = chatFixture(
    'click 216,201\npaste "unverified"',
    "press tab",
    'done "checked"',
  );
  f.pilot.env.platform = "win32";
  f.ctx.smoothClicks = true;
  stallPointer(f.ctx);
  await f.pilot.ask("check for updates");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["checked"]);
  assert.equal(chatScreen(f.requests[1]), "frame-2");
  const checkpoint = chatContext(f.requests[1]);
  assert.equal(checkpoint.request, "check for updates");
  const receipt = checkpoint.history.at(-1);
  assert.equal(receipt.completed, 0);
  assert.equal(receipt.remaining, 2);
  assert.match(receipt.error, /No click.*keyboard navigation/);
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  assert.equal(f.trace.filter((row) => row.state === "replan").length, 1);
});
test("streaming and final batches share one stationary-pointer replan, then pause and resume", async () => {
  const f = setup([batch(2, "click 216,201"), batch(3, 'done "verified"')]);
  f.pilot.env.platform = "win32";
  stallPointer(f.ctx);
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    f.pilot.wire.send = send;
    args.at(-1).feed("id1", "move 216,201\n");
    return batch(1, "move 216,201\npress enter");
  };
  await f.pilot.ask("check");
  assert.equal(f.frames(), 2);
  assert.match(
    checkpointContext(f.requests[0][1]).history[0].error,
    /pointer stayed/,
  );
  assert(f.pilot.pending);
  assert.match(f.messages[0], /stayed in place/);
  await f.pilot.ask("继续");
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.messages.at(-1), "verified");
  assert.deepEqual(f.errors, []);
});
test("a delayed physical landing completes only the intended click, and changes of focus or user input stop it", async () => {
  const ctx = env();
  const move = ctx.driver.move;
  stallPointer(ctx);
  const fail = ctx.driver.move;
  ctx.driver.move = (p) => {
    setTimeout(() => move(p, false), 5);
    fail(p);
  };
  await run("click 216,201", ctx);
  assert.deepEqual(ctx.events, [
    ["move", 216, 201, false],
    ["click", 216, 201, "left", 1],
  ]);
  const busy = env();
  stallPointer(busy);
  busy.driver.active = () => 8;
  await assert.rejects(run("click 216,201", busy), /could not move/);
  busy.driver.active = () => 7;
  busy.driver.cursorPosition = () => ({ x: 820, y: 640 });
  await assert.rejects(run("click 216,201", busy), /Pointer moved/);
  assert.deepEqual(busy.events, []);
});
test("partial input before an immobile pointer cannot be automatically replayed", async () => {
  const f = setup([batch(1, "press right\nclick 216,201\npress enter")]);
  f.pilot.env.platform = "win32";
  stallPointer(f.ctx);
  await f.pilot.ask("check");
  assert.equal(f.frames(), 1);
  assert.equal(f.pilot.progress, 1);
  assert(f.pilot.pending);
  assert.deepEqual(f.ctx.events, [["key", "right"]]);
});
test("a Windows pointer failure pauses before click and paste, then resumes from a new frame", async () => {
  const f = setup([
    batch(1, "press tab"),
    batch(2, 'click 381,979\npaste "sample"'),
    batch(3, 'done "verified"'),
  ]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.env.platform = "win32";
  f.ctx.driver.move = () => {
    throw new WindowsInputError("Windows could not move the pointer.", 5);
  };
  await f.pilot.ask("check the selected item");
  assert(f.pilot.pending);
  assert.equal(f.frames(), 2);
  assert.equal(f.pilot.progress, 1);
  assert.equal(trace.at(-1).win32Error, 5);
  assert.equal(trace.at(-1).state, "interrupted");
  assert.equal(trace.at(-1).completed, 0);
  assert.equal(f.pilot.log.at(-1).remaining, 2);
  assert.match(f.messages[0], /pointer/);
  await f.pilot.ask("继续");
  assert.equal(f.frames(), 3);
  const context = checkpointContext(f.requests[2][1]);
  assert.equal(context.request, "check the selected item");
  assert.equal(context.history[0].completed, 1);
  assert.match(context.history[1].error, /Do not replay/);
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  assert.equal(f.messages.at(-1), "verified");
  assert.deepEqual(f.errors, []);
});
test("persistent pre-click misses pause after three corrections and retain progress for resume", async () => {
  const f = setup([
    batch(0, "press tab"),
    ...Array.from({ length: 4 }, (_, i) => batch(i + 1, "click\npress enter")),
    batch(5, 'done "verified"'),
  ]);
  f.pilot.env.correctionLimit = 3;
  f.ctx.driver.click = () => {
    throw new PointerAlignmentError();
  };
  await f.pilot.ask("test");
  assert.equal(f.requests.length, 5);
  assert.match(
    JSON.parse(f.requests[2][0][0].output).error,
    /before the click/,
  );
  assert.match(f.messages[0], /Paused.*pointer/);
  assert(f.pilot.pending);
  assert.equal(f.pilot.progress, 1);
  await f.pilot.ask("继续");
  assert.equal(f.messages.at(-1), "verified");
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  assert.deepEqual(f.errors, []);
});
test("a partial batch, deletion, takeover, lost window and unsafe input never trigger replanning", async () => {
  for (const [commands, error] of [
    ["press right\nclick\npress enter", new PointerAlignmentError()],
    ['delete "item"\nclick', new PointerAlignmentError()],
    ["click", Error("Paused · You took control")],
    ["click", Error("Selected window changed. Select it again.")],
    ['type "sudo ls"'],
  ]) {
    const f = setup([batch(1, commands), batch(2, "press enter")]);
    f.pilot.env.correctionLimit = 3;
    f.ctx.driver.click = () => {
      throw error;
    };
    await f.pilot.ask("test");
    assert.equal(f.requests.length, 1);
    assert(!f.ctx.events.some(([, key]) => key === "enter"));
    if (commands.startsWith("press")) {
      assert(f.pilot.pending);
      assert.equal(f.pilot.progress, 1);
      assert.deepEqual(f.ctx.events, [["key", "right"]]);
    }
  }
});
test("a streamed prefix has an accurate partial receipt on a malformed suffix", async () => {
  const f = setup([]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.wire.send = async (...args) => {
    const stream = args[6];
    stream.feed("id1", "clear\nclick\nunknown");
    await stream.queue;
    return batch(1, "clear\nclick\nunknown");
  };
  await f.pilot.ask("test");
  assert.deepEqual(f.ctx.events, [["clear"]]);
  assert.equal(trace.length, 1);
  assert.equal(trace[0].state, "interrupted");
  assert.equal(trace[0].completed, 1);
  assert.equal(trace[0].line, 3);
});

test("trailing metadata cannot retroactively rewrite a dispatched streaming prefix", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.wire.send = async (...args) => {
    const stream = args[6];
    const input = 'clear\nclick 500,555\nexpect "Article opens"';
    stream.feed("id1", input);
    await stream.queue;
    return batch(1, input);
  };
  await f.pilot.ask("test");
  assert.deepEqual(f.ctx.events, [["clear"]]);
  assert.equal(trace.length, 1);
  assert.equal(trace[0].state, "interrupted");
  assert.equal(trace[0].completed, 1);
  assert.equal(trace[0].line, 3);
});

test("a streamed answer reaches speech before done and is marked streamed", async () => {
  const f = setup([]);
  const speech = { pushes: [], finished: null, cancelled: 0 };
  f.pilot.c.streamReply = (text, token) => {
    (speech.tokens ??= []).push(token);
    speech.pushes.push(text);
    return true;
  };
  f.pilot.c.finishReply = (text, token) => {
    speech.finishedToken = token;
    speech.finished = text;
  };
  f.pilot.c.cancelReply = () => speech.cancelled++;
  f.pilot.env.voiceMetrics = { start: 0, end: 1, endpointMs: 1 };
  let details;
  const done = f.pilot.c.done;
  f.pilot.c.done = (text, info) => {
    details = info;
    done(text, info);
  };
  f.pilot.wire.send = async (
    base,
    items,
    checkpoint,
    signal,
    times,
    status,
    stream,
    hooks,
  ) => {
    hooks?.text?.("你好");
    hooks?.text?.("你好，世界。");
    return {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "你好，世界。" }],
        },
      ],
    };
  };
  await f.pilot.ask("打个招呼");
  assert.deepEqual(speech.pushes, ["你好", "你好，世界。"]);
  assert.equal(speech.finished, "你好，世界。");
  assert.equal(details.streamed, true);
  assert.equal(details.kind, "answer");
  assert.equal(details.replyToken, speech.finishedToken);
  assert(speech.tokens.every((token) => token === details.replyToken));
  assert.equal(details.replyToken.signal.aborted, false);
});

test("a tool call cancels any streamed narration before it is spoken", async () => {
  const f = setup([]);
  let cancelled = 0;
  let finished = null;
  f.pilot.c.streamReply = () => true;
  f.pilot.c.finishReply = (text) => {
    finished = text;
  };
  f.pilot.c.cancelReply = () => cancelled++;
  f.pilot.env.voiceMetrics = { start: 0, end: 1, endpointMs: 1 };
  f.pilot.wire.send = async (
    base,
    items,
    checkpoint,
    signal,
    times,
    status,
    stream,
    hooks,
  ) => {
    hooks?.text?.("好的，我来");
    hooks?.tool?.();
    return batch(1, 'done "ok"');
  };
  await f.pilot.ask("打开设置");
  assert.equal(cancelled, 1);
  assert.equal(finished, null);
  assert.deepEqual(f.messages, ["ok"]);
});

test("a speculative request is reused once the same transcript is confirmed", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  const send = f.pilot.wire.send.bind(f.pilot.wire);
  let sends = 0;
  f.pilot.wire.send = (...args) => {
    sends++;
    return send(...args);
  };
  f.pilot.speculate("打开设置", { start: 1, end: 2, endpointMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(f.ctx.events, [], "nothing runs before a confirmed ask");
  await f.pilot.ask("打开设置");
  assert.equal(sends, 1, "the confirmed transcript reuses the request");
  assert.deepEqual(f.messages, ["ok"]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.frames(), 1);
});

test("a speculative request is dropped when the speaker continues the sentence", async () => {
  const f = setup([batch(1, 'done "first"'), batch(2, 'done "second"')]);
  const send = f.pilot.wire.send.bind(f.pilot.wire);
  let sends = 0;
  f.pilot.wire.send = (...args) => {
    sends++;
    return send(...args);
  };
  f.pilot.speculate("打开设置", { start: 1, end: 2, endpointMs: 10 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await f.pilot.ask("打开设置并点击确定");
  assert.equal(sends, 2);
  assert.equal(f.pilot.goal, "打开设置并点击确定");
  assert.deepEqual(f.messages, ["second"]);
});
test("partial speculation is reused and records its source in Trace", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  const trace = [];
  const send = f.pilot.wire.send.bind(f.pilot.wire);
  let sends = 0;
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.wire.send = (...args) => {
    sends++;
    return send(...args);
  };
  f.pilot.speculate("打开设置", {
    start: 1,
    end: 2,
    endpointMs: 10,
    partial: true,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await f.pilot.ask("打开设置。");
  assert.equal(sends, 1);
  assert.equal(trace.at(-1).speculate, "partial");
  assert.deepEqual(f.messages, ["ok"]);
});
test("a speculative click starts grounding early and the confirmed ask reuses it", async () => {
  const f = setup([batch(1, "click 400,500"), batch(2, 'done "ok"')]);
  let grounded = 0;
  const requests = [];
  f.pilot.env.ground = async (value) => {
    grounded++;
    requests.push(value);
    return {
      x: 620,
      y: 300,
      confidence: 0.9,
      source: "consensus",
      votes: 3,
      cropCount: 4,
    };
  };
  f.pilot.speculate("click the save button", {
    start: 1,
    end: 2,
    endpointMs: 10,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(grounded, 1, "grounding starts before the transcript is final");
  assert.deepEqual(f.ctx.events, [], "nothing clicks before a confirmed ask");
  await f.pilot.ask("click the save button");
  assert.equal(
    grounded,
    1,
    "the confirmed ask reuses the speculative grounding",
  );
  assert.equal(requests[0].goal, "click the save button");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 620, 300, "left", 1]],
  );
});
test("a speculative grounding failure never commits the unverified click", async () => {
  const f = setup([batch(1, "click 400,500"), batch(2, 'done "ok"')]);
  f.pilot.env.ground = async () => {
    throw Error("grounding unavailable");
  };
  f.pilot.speculate("click the save button", {
    start: 1,
    end: 2,
    endpointMs: 10,
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  await f.pilot.ask("click the save button");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [],
  );
});
test("assistant controls generalize paraphrased voice and translation requests", async () => {
  const f = setup([
    assistantCall(
      { action: "reply_voice", enabled: false, target: "" },
      "voice-1",
    ),
    assistantCall(
      { action: "live_translation", enabled: true, target: "en" },
      "translation-1",
    ),
  ]);
  const controls = [],
    bases = [];
  f.pilot.env.assistantControl = async (value) => {
    controls.push(value);
    return "controlled";
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = (...args) => {
    bases.push(args[0]);
    return send(...args);
  };
  await f.pilot.ask("先别念了，我自己看文字就行");
  await f.pilot.ask("把这个视频实时翻译成英文");
  assert.equal(bases[0].allowAssistant, true);
  assert.deepEqual(controls, [
    { action: "reply_voice", enabled: false },
    { action: "live_translation", enabled: true, target: "en", speak: false },
  ]);
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.messages, ["controlled", "controlled"]);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.pilot.workingMemory.original, "");
  assert.equal(f.pilot.memory.context(), undefined);
});
test("live translation control can also ask for spoken captions", async () => {
  const f = setup([
    assistantCall(
      {
        action: "live_translation",
        enabled: true,
        target: "zh-Hans",
        speak: true,
      },
      "translation-2",
    ),
  ]);
  const controls = [];
  f.pilot.env.assistantControl = async (value) => {
    controls.push(value);
    return "controlled";
  };
  await f.pilot.ask("把屏幕上的字幕翻译成中文并播放出来");
  assert.deepEqual(controls, [
    {
      action: "live_translation",
      enabled: true,
      target: "zh-Hans",
      speak: true,
    },
  ]);
});
test("assistant controls preserve a paused task and its working memory", async () => {
  const f = setup([
    assistantCall(
      { action: "reply_voice", enabled: false, target: "" },
      "voice-1",
    ),
  ]);
  f.pilot.env.assistantControl = async () => "controlled";
  f.pilot.pending = true;
  f.pilot.goal = "整理页面";
  f.pilot.workingMemory.start("整理页面");
  f.pilot.workingMemory.updateGoal("先打开设置");
  const before = f.pilot.workingMemory.snapshot();
  await f.pilot.ask("先别念了，我自己看文字");
  assert.equal(f.pilot.pending, true);
  assert.equal(f.pilot.goal, "整理页面");
  assert.deepEqual(f.pilot.workingMemory.snapshot(), before);
  assert.deepEqual(f.ctx.events, []);
});
test("each frame arrives as a context message followed by its description and image", async () => {
  const f = setup([batch(1, 'done "ok"'), batch(2, 'done "ok"')]);
  let time = 0;
  f.pilot.env.capture.frame = async () => ({
    meta: { time: ++time, frameTime: time, cursor: [time, time] },
    images: ["data:image/jpeg;base64,a"],
  });
  await f.pilot.ask("first");
  await f.pilot.ask("please rebuild the full report from scratch");
  const first = f.requests[0][1];
  const second = f.requests[1][1];
  assert.equal(first[0].role, "user");
  assert.equal(typeof first[0].content, "string");
  assert.equal(checkpointContext(first).request, "first");
  assert.equal(
    checkpointContext(second).request,
    "please rebuild the full report from scratch",
  );
  assert.equal(checkpointScreen(first), "data:image/jpeg;base64,a");
  assert.equal(first[1].content.at(-1).type, "input_image");
  assert.notEqual(
    checkpointView(first).frameTime,
    checkpointView(second).frameTime,
  );
});
test("ChatTransport sends the context message before the frame message", async () => {
  const f = chatFixture('done "ok"');
  await f.pilot.ask("open the settings page");
  assert.equal(f.requests[0][0].role, "system");
  assert.equal(f.requests[0][1].role, "user");
  assert.equal(typeof f.requests[0][1].content, "string");
  assert.equal(f.requests[0][2].role, "user");
  assert.equal(chatContext(f.requests[0]).request, "open the settings page");
  assert.equal(chatView(f.requests[0]).frame, 1);
  assert.equal(f.requests[0][2].content.at(-1).type, "image_url");
});
test("idle prefill warms the next checkpoint's screen context", async () => {
  const f = setup([
    {
      ...batch(1, 'done "ok"'),
      usage: {
        total_tokens: 12,
        input_tokens_details: { cached_tokens: 900 },
      },
    },
  ]);
  const trace = [],
    prefills = [];
  f.pilot.env.prefill = () => true;
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.wire.prefill = async (base, checkpoint) => {
    prefills.push([base, checkpoint()]);
    return { usage: { input_tokens_details: { cached_tokens: 0 } } };
  };
  f.pilot.listen();
  const warm = await f.pilot.prefillNow(new AbortController().signal);
  assert.equal(warm?.ok, true);
  assert.equal(prefills.length, 1);
  assert.equal(prefills[0][0].model, "gpt-6.1-sol");
  const prefix = prefills[0][1];
  assert.equal(typeof prefix[0].content, "string");
  assert.equal(
    prefix[1].content.filter((part) => part.type === "input_image").at(-1)
      .image_url,
    "data:image/jpeg;base64,a",
  );
  await f.pilot.ask("click");
  assert.equal(checkpointScreen(f.requests[0][1]), "data:image/jpeg;base64,a");
  assert.equal(trace.at(-1).prefill, "warm");
  assert.equal(trace.at(-1).timing.cached, 900);
  f.pilot.close();
});
test("idle prefill ignores changing frames until one screen is stable", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup([]),
    images = ["A", "A", "A", "B", "B"],
    prefills = [];
  f.pilot.env.prefill = () => true;
  f.pilot.env.prefillIntervalMs = () => 10;
  f.pilot.env.prefillGapMs = () => 0;
  f.pilot.env.capture.frame = async () => ({
    meta: {},
    images: [images.shift() || "B"],
  });
  f.pilot.wire.prefill = async (base, checkpoint) => {
    prefills.push(checkpointView(checkpoint()));
    return {};
  };
  f.pilot.listen();
  const step = async () => {
    t.mock.timers.tick(10);
    await new Promise(setImmediate);
  };
  await step();
  assert.equal(prefills.length, 0);
  await step();
  assert.equal(prefills.length, 1);
  await step();
  assert.equal(prefills.length, 1);
  await step();
  assert.equal(prefills.length, 1);
  await step();
  assert.equal(prefills.length, 2);
  f.pilot.close();
});
test("user update supersedes an old decision, preserves goal and ignores late input", async () => {
  const f = setup([batch(2, 'done "updated"')]);
  const deferred = Promise.withResolvers(),
    started = Promise.withResolvers();
  const send = f.pilot.wire.send;
  f.pilot.wire.send = () => {
    started.resolve();
    return deferred.promise;
  };
  const first = f.pilot.ask("original");
  await started.promise;
  f.pilot.pause();
  f.pilot.wire.send = send;
  await f.pilot.ask("change");
  deferred.resolve(batch(1, "press enter"));
  await first;
  assert.match(
    checkpointContext(f.requests[0][1]).request,
    /original.*change/s,
  );
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.messages, ["updated"]);
});
test("Windows holds streamed and final desktop commands until the draft supersedes them", async () => {
  const f = setup([
    batch(0, 'type "draft"'),
    batch(2, "press tab"),
    batch(3, 'done "updated"'),
  ]);
  f.pilot.env.platform = "win32";
  const ready = Promise.withResolvers();
  let editing = false;
  f.pilot.c.status = (s) => {
    if (s.startsWith("Send your")) ready.resolve();
  };
  f.pilot.env.holdingForCommand = () => editing;
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    if (!f.requests.length) return send(...args);
    editing = true;
    args.at(-1).feed("id1", "scroll -50\n");
    return batch(1, "scroll -50\npress enter");
  };
  const first = f.pilot.ask("original");
  await ready.promise;
  assert(!f.pilot.run.signal.aborted);
  assert.deepEqual(f.ctx.events, [["type", "draft"]]);
  editing = false;
  f.pilot.wire.send = send;
  await f.pilot.ask("change");
  await first;
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.match(checkpoint.request, /original.*change/s);
  assert.match(checkpoint.instruction, /Apply the latest user correction/);
  assert.equal(checkpoint.history.length, 1);
  assert.equal(checkpoint.history[0].completed, 1);
  assert.equal(checkpoint.history[0].commands, 'type "draft"');
  assert.equal(checkpointView(f.requests[1][1]).frame, 3);
  assert.deepEqual(f.ctx.events, [
    ["type", "draft"],
    ["key", "tab"],
  ]);
  assert.deepEqual(f.messages, ["updated"]);
});
test("Windows rechecks a repeated target with a crop and never clicks unchanged pixels again", async () => {
  const { clickLoop } = require("../app/windows/click-loop");
  const f = setup(
    [
      "click 105,104",
      "click 102,104",
      "double 99,104",
      "click 103,104",
      "click 103,104",
      "click 103,104",
    ].map((cmd, i) => batch(i, cmd)),
  );
  const regions = [];
  f.pilot.env.platform = "win32";
  f.pilot.env.clickLoop = () => clickLoop(() => [42]);
  f.pilot.env.capture.frame = async (region) => {
    regions.push(region);
    return { meta: {}, images: region ? ["full", "crop"] : ["full"] };
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("check the accounts");
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 2);
  assert.deepEqual(regions.find(Boolean), { x: 0, y: 0, w: 250, h: 250 });
  assert.equal(
    regions.at(-1),
    undefined,
    "recovery zooms out before choosing a new route",
  );
  assert.match(
    checkpointContext(f.requests[3][1]).history.at(-1).error,
    /batch was skipped/,
  );
  assert.deepEqual(f.messages, []);
  assert(f.pilot.pending);
  assert.deepEqual(f.errors, []);
});
test("Small changes in page content count as progress, hover and caret do not", () => {
  const { clickLoop } = require("../app/windows/click-loop");
  const check = clickLoop((gray) => gray);
  const press = (value, hover) => {
    const gray = new Uint8Array(96 * 60);
    gray.fill(value, 12 * 96 + 18, 12 * 96 + 24);
    gray.fill(hover, 48 * 96 + 60, 48 * 96 + 66);
    gray[23] = hover;
    return check(parse("click 670,800"), gray);
  };
  for (const delta of [20, 50, 80, 110, 140, 170, 200]) {
    const result = press(delta, 0);
    assert.equal(typeof result?.commit, "function");
    result.commit();
  }
  const guard = clickLoop((gray) => gray);
  const guarded = (hover) => {
    const gray = new Uint8Array(96 * 60);
    gray.fill(200, 12 * 96 + 18, 12 * 96 + 24);
    gray.fill(hover, 48 * 96 + 60, 48 * 96 + 66);
    gray[23] = hover;
    return guard(parse("click 670,800"), gray);
  };
  const first = guarded(0);
  assert.equal(typeof first?.commit, "function");
  first.commit();
  const hover = guarded(50);
  assert.equal(typeof hover?.commit, "function");
  hover.commit();
  assert(guarded(100).region);
  assert(guarded(105).pause);
});
test("Windows detects alternating click loops but allows paging through changing content", () => {
  const { clickLoop } = require("../app/windows/click-loop");
  const check = clickLoop((value) => [value]);
  const click = (xy, value) =>
    check(parse("click " + xy + "\nobserve 1000"), value);
  for (const n of [10, 20, 30, 40]) click("103,317", n).commit();
  click("113,458", 60).commit();
  click("102,317", 40).commit();
  assert.deepEqual(click("112,458", 60).region, {
    x: 0,
    y: 333,
    w: 250,
    h: 250,
  });
  click("980,990", 60).commit();
  click("980,990", 60).commit();
  assert.deepEqual(click("980,990", 60).region, {
    x: 750,
    y: 750,
    w: 250,
    h: 250,
  });
});
test("visual requests fail locally if the client has no key", () => {
  for (const key of [undefined, "", "   "]) {
    assert.throws(
      () => new OpenAIResponses(key, { pilotEnv: {} }),
      /No OpenAI API key loaded/,
    );
  }
});
test("observations after input settle once, preserving explicit sleeps and monitoring", () => {
  assert.deepEqual(
    parse("press enter\nsleep 1000\nobserve 1000")
      .slice(1)
      .map((s) => s.ms),
    [1000, 0],
  );
  assert.equal(parse("observe 1800")[0].ms, 1800);
  assert.equal(parse("observe")[0].ms, 1000);
  assert.equal(parse("click 30,60\nobserve 1800").at(-1).ms, 250);
  assert.equal(parse("press enter\nobserve 80").at(-1).ms, 80);
  assert.equal(parse("press enter\nsleep 2200").at(-1).ms, 2200);
  assert.equal(parse("wait_until 57000\nobserve").at(-1).ms, 0);
  assert.equal(parse('label 30,40 "A"\nobserve 900').at(-1).ms, 900);
});
test("wait is a relative delay; absolute deadlines use wait_until explicitly", async (t) => {
  for (const command of ["wait 120", "sleep 120"]) {
    const ctx = env();
    const start = performance.now();
    const receipt = await run(`${command}\ninspect`, ctx);
    assert(performance.now() - start >= 100, command);
    assert.equal(receipt.completed, 2);
    assert.deepEqual(ctx.events, []);
  }
  assert.equal(parse("wait 1800\nobserve")[0].ms, 1800);
  assert.equal(parse("wait 1800\nobserve")[1].ms, 0);
  for (const command of ["wait -1", "wait 5001", "wait 57000", "wait_until -1"])
    assert.throws(() => parse(command));
  const deadline = Math.ceil(performance.now() + 120);
  await run(`wait_until ${deadline}\ninspect`, env());
  assert(performance.now() >= deadline - 5);
  await assert.rejects(
    run(`wait_until ${Math.ceil(performance.now() + 6000)}`, env()),
    /Wait too long/,
  );
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 30);
  t.after(() => clearTimeout(timer));
  const ctx = env(),
    receipt = { completed: 0 };
  await assert.rejects(run("wait 1800\npress enter", ctx, control, receipt), {
    name: "AbortError",
  });
  assert.equal(receipt.completed, 0);
  assert.deepEqual(ctx.events, []);
});

test("Responses WebSocket streams decisions and reconnect fallback rebuilds from receipts", async () => {
  const sent = [];
  let sockets = 0;
  class Socket extends EventEmitter {
    constructor(url, options) {
      super();
      assert.equal(options.headers.Authorization, "Bearer test");
      assert.equal(url, "wss://api.openai.com/v1/responses");
      sockets++;
      this.readyState = 0;
      queueMicrotask(() => {
        this.readyState = 1;
        this.emit("open");
      });
    }
    terminate() {
      this.readyState = 3;
    }
    send(data, done) {
      sent.push(JSON.parse(data));
      done();
      if (sent.length === 3) return this.emit("close");
      const response = batch(sent.length, "inspect");
      for (const item of [
        { type: "response.created", response },
        { type: "response.custom_tool_call_input.delta", delta: "inspect" },
        { type: "response.custom_tool_call_input.done" },
        { type: "response.completed", response },
      ])
        this.emit("message", JSON.stringify(item));
    }
  }
  const client = new OpenAIResponses("test", { pilotEnv: {} });
  const wire = client.pilot.wire;
  wire.Socket = Socket;
  wire.request = async (url, opts) => {
    assert.equal(opts.headers.Authorization, "Bearer test");
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.deepEqual(JSON.parse(opts.body).input, ["snapshot"]);
    return Response.json(batch(3, "inspect"));
  };
  wire.warm();
  wire.warm();
  assert.equal(sent.length, 0);
  const times = {};
  for (let i = 1; i <= 3; i++) {
    const r = await wire.send(
      {},
      ["delta"],
      () => ["snapshot"],
      new AbortController().signal,
      times,
      () => {},
    );
    assert.equal(r.id, "r" + i);
  }
  assert.equal(sockets, 1);
  assert.equal(sent[1].previous_response_id, "r1");
  assert.deepEqual(sent[1].input, ["delta"]);
  assert.equal(times.transport, "HTTPS");
  assert(times.actionReady >= 0);
});

test("official credential preload is shared, URL bound, revocable and retryable", async () => {
  const { visionKeys } = require("../app/providers");
  const url = "https://api.openai.com/v1";
  const config = {
    provider: "custom",
    customBaseUrl: url,
    customSecret: "YWJj",
  };
  let calls = 0;
  const pending = Promise.withResolvers();
  const keys = visionKeys(
    {
      async decryptStringAsync() {
        calls++;
        if (calls === 1) return pending.promise;
        if (calls === 2) throw Error("locked");
        if (calls === 3) return { result: "https://example.org/v1\nwrong" };
        return { result: url + "\ntest" };
      },
    },
    {},
  );
  const preload = keys.read(config),
    concurrent = keys.read(config);
  assert.equal(calls, 1);
  keys.clear();
  pending.resolve({ result: url + "\nstale" });
  await assert.rejects(preload);
  await assert.rejects(concurrent);
  await assert.rejects(keys.read(config), /keychain/);
  assert.equal(await keys.read(config), "");
  assert.equal(await keys.read({ ...config, customSecret: "ZGVm" }), "test");
  assert.equal(await keys.read({ ...config, customSecret: "ZGVm" }), "test");
  assert.equal(calls, 4);
  await assert.rejects(
    keys.read({ ...config, customBaseUrl: "https://example.org/v1" }),
  );
  keys.clear();
});
test("a pending handshake is closed on cancellation and no command is replayed", async () => {
  const client = new OpenAIResponses("test", { pilotEnv: {} });
  const wire = client.pilot.wire;
  let closes = 0;
  wire.Socket = class extends EventEmitter {
    readyState = 0;
    terminate() {
      closes++;
      this.readyState = 3;
      this.emit("close");
    }
  };
  wire.warm();
  const pending = wire.connect(new AbortController().signal);
  wire.close();
  await assert.rejects(pending);
  assert.equal(closes, 1);
  assert.equal(wire.ws, null);
  assert.equal(wire.opening, null);
});

test("the launch guard protects the suffix after streamed moves and annotations", async () => {
  for (const prefix of ["move 20,20", "clear"]) {
    const { pilot, ctx, errors, frames } = setup([]);
    let focused = true;
    const target = (pilot.env.firstWindow = {
      check() {
        if (!focused) throw Error("lost focus");
      },
    });
    pilot.wire.send = async (...args) => {
      const stream = args[6];
      stream.feed("id1", prefix + "\n");
      await stream.queue;
      focused = false;
      return batch(1, prefix + "\npress enter");
    };
    await pilot.ask("test");
    assert.deepEqual(errors, ["lost focus"]);
    assert.deepEqual(
      ctx.events.map((e) => e[0]),
      [prefix.split(" ")[0]],
    );
    assert.equal(pilot.log[0].completed, 1);
    assert.equal(pilot.env.firstWindow, target);
    assert.equal(frames(), 1);
  }
});
test("only a successful post-input screenshot releases the launch guard", async () => {
  for (const fail of [false, true]) {
    const { pilot, ctx, errors, frames } = setup([
      batch(1, "inspect"),
      batch(2, "press tab"),
      batch(3, 'done "ok"'),
    ]);
    const target = (pilot.env.firstWindow = { check() {} });
    const frame = pilot.env.capture.frame;
    pilot.env.capture.frame = async () => {
      assert.equal(pilot.env.firstWindow, target);
      if (fail && frames() === 2) throw Error("capture failed");
      return frame();
    };
    await pilot.ask("test");
    assert.deepEqual(ctx.events, [["key", "tab"]]);
    assert.deepEqual(errors, fail ? ["capture failed"] : []);
    assert.equal(pilot.env.firstWindow, fail ? target : null);
  }
});
test("stream runs complete independent lines before final, never repeats or splits a deletion", async () => {
  const { pilot, ctx, messages } = setup([]);
  let n = 0;
  pilot.env.wire.send = async (_b, _i, _c, _s, _t, _u, stream) => {
    if (n++) return batch(2, 'done "ok"');
    const input = 'clear\ndelete "file"\nclick 10,10\ninspect';
    stream.feed("id1", "cle");
    await stream.queue;
    assert.deepEqual(ctx.events, []);
    stream.feed("id1", input);
    await stream.queue;
    assert.deepEqual(ctx.events, [["clear"]]);
    return batch(1, input);
  };
  await pilot.ask("task");
  assert.deepEqual(messages, ["ok"]);
  assert.deepEqual(
    ctx.events.map((x) => x[0]),
    ["clear", "approve", "move", "click"],
  );
  assert.equal(pilot.log[0].completed, 3);
});

test("full pilot dispatches only the observed prefix of repeated Tab or streamed scroll predictions", async () => {
  for (const command of ["press tab", "scroll 400"]) {
    const f = setup([]);
    const prediction = Array(8).fill(command).join("\n");
    f.pilot.env.sample = () =>
      scrollSample(f.ctx.events.some(([kind]) => kind === "scroll") ? 5 : 0);
    let round = 0;
    f.pilot.env.wire.send = async (_b, _i, _c, _s, _t, _u, stream) => {
      if (round++) return batch(2, 'done "ok"');
      stream.feed("id1", prediction + "\n");
      await stream.queue;
      assert.equal(f.ctx.events.length, command.startsWith("scroll") ? 1 : 0);
      return batch(1, prediction);
    };
    await f.pilot.ask("task");
    assert.deepEqual(
      f.errors,
      [],
      JSON.stringify({ command, log: f.pilot.log, messages: f.messages }),
    );
    assert.equal(f.ctx.events.length, 1);
    assert.equal(
      f.ctx.events[0][0],
      command.startsWith("scroll") ? "scroll" : "key",
    );
    assert.equal(f.pilot.log[0].completed, 1);
    assert.deepEqual(f.messages, ["ok"]);
  }
});
test("preview, changed prefix and interrupted streams cannot replay or continue", async () => {
  for (const preview of [false, true]) {
    const { pilot, ctx, messages } = setup([]);
    pilot.env.preview = () => preview;
    pilot.env.wire.send = async (...args) => {
      const stream = args[6];
      stream.feed("id1", "clear\nclick");
      await stream.queue;
      return batch(1, "click 1,1");
    };
    await pilot.ask("task");
    assert.deepEqual(ctx.events, preview ? [] : [["clear"]]);
    assert.match(messages[0], preview ? /Preview/ : /Paused/);
  }
});
test("partial text receipt on barge-in, local status, resume and cancel preserve only the current task", async () => {
  const { pilot, ctx, messages } = setup([
    batch(1, 'type "' + "a".repeat(150) + '"\npress enter'),
    batch(2, 'done "ok"'),
  ]);
  pilot.env.platform = "darwin";
  ctx.driver.type = () => queueMicrotask(() => pilot.pause());
  const trace = [];
  pilot.env.trace = (row) => trace.push(row);
  await pilot.ask("original");
  assert.equal(pilot.log[0].partialCharacters, 60);
  assert.equal(trace.at(-1).state, "interrupted");
  assert.equal(trace.at(-1).partial, 60);
  assert.equal(trace.at(-1).completed, 0);
  assert.deepEqual(ctx.events, []);
  await pilot.ask("暂停。");
  await pilot.ask("进度如何？");
  assert.match(messages.at(-1), /Paused/);
  assert.equal(pilot.goal, "original");
  await pilot.ask("继续");
  assert.equal(pilot.goal, "original");
  assert.match(messages.at(-1), /Check the earlier input result/);
  assert.equal(pilot.harness.effects.context()[0].state, "unknown");
  await pilot.ask("取消");
  assert.equal(pilot.goal, "");
  assert.deepEqual(pilot.log, []);
});
test("socket loss after streamed execution blocks HTTP replay", async () => {
  const { Transport } = require("../app/pilot/transport");
  const { pilot, ctx, messages } = setup([]);
  let http = 0;
  class Socket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      queueMicrotask(() => this.emit("open"));
    }
    send() {
      const emit = (e) => this.emit("message", JSON.stringify(e));
      emit({ type: "response.created", response: { id: "r" } });
      emit({
        type: "response.output_item.added",
        item: {
          type: "custom_tool_call",
          name: "desktop",
          id: "tool",
          call_id: "c",
        },
      });
      emit({
        type: "response.custom_tool_call_input.delta",
        item_id: "tool",
        delta: "cle",
      });
      emit({
        type: "response.custom_tool_call_input.delta",
        item_id: "tool",
        delta: "ar\nclick",
      });
      setImmediate(() => this.emit("close"));
    }
    terminate() {}
  }
  pilot.wire = new Transport("test", {
    Socket,
    request() {
      http++;
    },
  });
  await pilot.ask("task");
  assert.equal(http, 0);
  assert.deepEqual(ctx.events, [["clear"]]);
  assert.match(messages[0], /Paused/);
  assert(pilot.log[0].interrupted);
});
test("Responses prefill warms the task prefix without advancing the chain", async () => {
  const { Transport } = require("../app/pilot/transport");
  let sent;
  class Socket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 1;
      queueMicrotask(() => this.emit("open"));
    }
    send(payload) {
      sent = JSON.parse(payload);
      const emit = (event) => this.emit("message", JSON.stringify(event));
      emit({ type: "response.created", response: { id: "warm-1" } });
      emit({
        type: "response.incomplete",
        response: {
          id: "warm-1",
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          usage: { total_tokens: 12 },
        },
      });
    }
    terminate() {}
  }
  const wire = new Transport("test", { Socket });
  const checkpoint = () => [
    {
      role: "user",
      content: [
        { type: "input_text", text: "cached screen context" },
        { type: "input_image", image_url: "data:image/jpeg;base64,a" },
      ],
    },
  ];
  const times = {};
  const result = await wire.prefill(
    {
      model: "gpt-6.1-sol",
      instructions: "task instructions",
      max_output_tokens: 2048,
      allowQuestions: true,
      allowAssistant: true,
      store: false,
    },
    checkpoint,
    new AbortController().signal,
    times,
  );
  assert.equal(sent.type, "response.create");
  assert.equal(sent.max_output_tokens, 16);
  assert.equal(sent.prompt_cache_key, wire.cacheKey);
  assert.equal(sent.instructions, "task instructions");
  assert.equal(sent.input[0].content[1].image_url, "data:image/jpeg;base64,a");
  assert.deepEqual(
    sent.tools.map((tool) => tool.name || tool.type),
    ["desktop", "ask_user", "assistant"],
  );
  assert.equal(sent.allowQuestions, undefined);
  assert.equal(sent.allowAssistant, undefined);
  assert.equal(sent.previous_response_id, undefined);
  assert.equal(wire.previous, null);
  assert.equal(result.status, "incomplete");
  assert.equal(result.usage.total_tokens, 12);
  assert.equal(times.transport, "WS");
});

test("Windows can act on a mixed follow-up after a completed task, a question and a paused task", async () => {
  const update = "wait, 现在应该打开示例文档，看看有没有需要更新的内容";
  for (const paused of [false, true]) {
    const f = setup([
      batch(1, 'done "done"'),
      {
        status: "completed",
        output: [{ type: "message", content: [{ text: "Chrome" }] }],
      },
      batch(3, "press tab"),
      batch(4, 'done "checked"'),
    ]);
    f.pilot.env.platform = "win32";
    f.pilot.c.askUser = assert.fail;
    const choices = [],
      intents = [];
    const send = f.pilot.wire.send;
    f.pilot.env.trace = (row) => intents.push(row.intent);
    f.pilot.wire.send = (...args) => {
      choices.push(args[0].tool_choice);
      return send(...args);
    };
    await f.pilot.ask("打开浏览器");
    if (paused) {
      f.pilot.pending = true;
      f.pilot.goal = "整理页面";
      // Seed the authoritative ledger, not only the old compatibility view.
      f.pilot.harness.replaceGoal("整理页面");
      f.pilot.harness.pauseGoal();
    }
    await f.pilot.ask("当前页面是什么？");
    await f.pilot.ask(update);
    assert.deepEqual(choices, [undefined, undefined, undefined, undefined]);
    assert.equal(intents[1], paused ? "redirect" : "task");
    assert.equal(intents.at(-1), paused ? "redirect" : "task");
    const context = checkpointContext(f.requests[2][1]);
    assert.equal(
      context.request,
      paused ? "整理页面\nUser update: " + update : update,
    );
    assert.deepEqual(f.ctx.events, [["key", "tab"]]);
    assert.equal(f.frames(), 4);
    assert.deepEqual(f.errors, []);
  }
});
test("Windows keeps the desktop tool available for every phrasing and a follow-up after completion", async () => {
  const inputs = [
    "当前页面是什么？",
    "说标题就行",
    "为什么无法操作？",
    "你刚才看到了什么？",
    "有没有要更新的？",
    "继续",
  ];
  const f = setup([]);
  f.pilot.env.platform = "win32";
  f.pilot.c.askUser = assert.fail;
  let calls = 0;
  f.pilot.wire.send = async (
    base,
    items,
    snapshot,
    signal,
    times,
    status,
    stream,
  ) => {
    assert.equal(base.tool_choice, undefined);
    assert.equal(base.allowQuestions, true);
    assert(stream);
    assert.doesNotMatch(base.instructions, /read-only conversation/);
    const checkpoint = checkpointContext(snapshot());
    assert.equal(checkpoint.request, inputs[calls++]);
    assert(!checkpoint.pausedGoal);
    return {
      status: "completed",
      output: [{ type: "message", content: [{ text: "回答" }] }],
    };
  };
  for (const input of inputs) await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.equal(calls, inputs.length);
  assert.deepEqual(f.ctx.events, []);
});
test("macOS read-only questions during interruption cannot run tool output or replace the goal", async () => {
  const { pilot, ctx, messages } = setup([]);
  pilot.env.platform = "darwin";
  pilot.pending = true;
  pilot.goal = "task";
  pilot.env.wire.send = async (
    base,
    items,
    snapshot,
    signal,
    times,
    status,
    stream,
  ) => {
    assert.equal(base.tool_choice, "none");
    assert.equal(stream, undefined);
    return batch(1, "click");
  };
  await pilot.ask("你看到了什么？");
  assert.deepEqual(ctx.events, []);
  assert.match(messages[0], /still paused/);
  assert.equal(pilot.goal, "task");
  assert(pilot.pending);
});
test("microphone keeps local capture open; only an actual visual request sends onset and current frame", async () => {
  const f = setup([batch(1, 'done "ok"'), batch(2, 'done "ok"')]);
  let stopped = 0,
    frames = 0;
  const cap = f.pilot.env.capture;
  cap.stop = () => stopped++;
  cap.frame = async () => ({
    meta: { frameTime: performance.now() },
    images: ["image" + ++frames],
  });
  f.pilot.listen();
  assert.equal(frames, 0);
  f.pilot.speaking();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(f.requests.length, 0);
  f.pilot.env.voiceMetrics = {
    start: performance.now(),
    end: performance.now(),
    endpointMs: 300,
  };
  await f.pilot.ask("read here");
  const imgs = (i) =>
    f.requests[i][1][1].content
      .filter((p) => p.type === "input_image")
      .map((p) => p.image_url);
  assert.deepEqual(imgs(0), ["image1", "image2"]);
  assert.equal(stopped, 0);
  f.pilot.speaking();
  await new Promise((resolve) => setTimeout(resolve, 0));
  f.pilot.pause();
  await f.pilot.ask("what did I say?");
  assert.deepEqual(imgs(1), ["image4"]);
  const context = checkpointContext(f.requests[1][1]);
  assert.equal(context.request, "what did I say?");
  assert.match(JSON.stringify(context.conversation), /read here/);
  assert.equal(
    f.pilot.goal,
    "read here",
    "a question keeps the old goal, not a User update",
  );
  assert(!JSON.stringify(summary()).includes("image1"));
  f.pilot.close();
  assert.equal(stopped, 1);
});
test("dialogue retains recent exchanges and bounded older excerpts only for this session", () => {
  const { Memory, size } = require("../app/pilot/memory");
  const m = new Memory();
  for (let i = 0; i < 50; i++) m.add("request" + i, "answer" + i);
  assert.equal(m.turns.length, 30);
  assert.equal(m.turns[0].request, "request20");
  assert(m.summary.length);
  assert.equal(m.messages().at(-1).content, "answer49");
  for (let i = 0; i < 20; i++) m.add("问题".repeat(2000), "answer".repeat(500));
  assert(size(m.turns) + size(m.summary) <= 16000);
  m.clear();
  assert.equal(m.context(), undefined);
  assert.deepEqual(m.messages(), []);
});
test("provisional speech holds an input, a transient releases it and barge-in cancels it", async () => {
  const f = setup([]);
  const controller = new AbortController();
  const send = () =>
    execute(parse("press enter"), f.pilot.controls(), controller.signal, {
      completed: 0,
    });
  f.pilot.candidate(1);
  const first = send();
  assert.equal(f.ctx.events.length, 0);
  f.pilot.candidate(0);
  await first;
  assert.equal(f.ctx.events.length, 1);
  f.pilot.candidate(1);
  const second = send();
  controller.abort();
  await assert.rejects(second);
  assert.equal(f.ctx.events.length, 1);
});

test("Smart ignores a small bump during inference and keeps the original target", async () => {
  const ctx = env();
  ctx.mode = "smart";
  ctx.motion = require("../app/input-guard").watchMovement("smart");
  ctx.motion(ctx.point());
  ctx.driver.move({ x: 60, y: 20 });
  ctx.events.length = 0;
  ctx.motion(ctx.point());
  const task = run("scroll 50\nclick", ctx);
  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.deepEqual(
    ctx.events,
    process.platform === "win32"
      ? [
          ["move", 20, 20, false],
          ["scroll", 50, 0],
        ]
      : [],
  );
  await task;
  assert.deepEqual(ctx.events, [
    ["move", 20, 20, false],
    ["scroll", 50, 0],
    ["click", 20, 20, "left", 1],
  ]);
});

test("Smart corrects a bump after moving and clicks the model target only once", async () => {
  const ctx = env();
  ctx.mode = "smart";
  const move = ctx.driver.move;
  let bumped = false;
  ctx.driver.move = (p, down) => {
    move(p, down);
    if (!bumped) {
      bumped = true;
      move({ x: p.x + 30, y: p.y }, false);
    }
  };
  await run("click 230,200", ctx);
  assert.deepEqual(ctx.point(), { x: 230, y: 200 });
  assert.deepEqual(
    ctx.events.filter((e) => e[0] === "click"),
    [["click", 230, 200, "left", 1]],
  );
});

test("Cancellation during Smart movement handling stops remaining actions", async () => {
  const ctx = env(),
    ac = new AbortController();
  ctx.mode = "smart";
  ctx.motion = require("../app/input-guard").watchMovement("smart");
  if (process.platform === "win32") ctx.motion(ctx.point());
  ctx.motion({ x: 60, y: 20 });
  const task = run("click\npress enter", ctx, ac);
  setTimeout(() => ac.abort(), 25);
  await assert.rejects(task, { name: "AbortError" });
  assert.deepEqual(
    ctx.events,
    process.platform === "win32" ? [["click", 20, 20, "left", 1]] : [],
  );
});

test("Smart immediately releases a held drag or modifier on drift", async () => {
  for (const [command, kind] of [
    ["down\nmove 30,40\nup", "down"],
    ["keydown shift\nmove 30,40\nkeyup shift", "shift"],
  ]) {
    const ctx = env();
    ctx.mode = "smart";
    const point = ctx.point;
    ctx.point = () => (ctx.events.length ? { x: 30, y: 20 } : point());
    await assert.rejects(run(command, ctx), /Pointer moved/);
    assert.deepEqual(ctx.events, [
      [kind, true],
      [kind, false],
    ]);
  }
});

test("A click between Tab and the next check prevents Enter after the click lookback expires", async () => {
  const ctx = env();
  ctx.mode = "smart";
  let clicks = 0;
  ctx.driver.clickCount = () => clicks;
  // The next check is 40 ms later, outside the 35 ms recent-click window.
  ctx.driver.physicalClick = () => false;
  ctx.driver.press = (key) => {
    ctx.events.push(["key", key]);
    if (key === "tab") {
      clicks++;
      ctx.driver.move({ x: 45, y: 20 }, false);
    }
  };
  const receipt = { completed: 0 };
  await assert.rejects(
    run("press tab\npress enter", ctx, undefined, receipt),
    /Mouse click detected/,
  );
  assert.equal(receipt.completed, 1);
  assert.deepEqual(ctx.events, [
    ["key", "tab"],
    ["move", 45, 20, false],
  ]);
});

test("Smart rechecks the Windows foreground during a bump before moving or clicking", async () => {
  const ctx = env();
  ctx.mode = "smart";
  ctx.motion = require("../app/input-guard").watchMovement("smart");
  ctx.motion({ x: 60, y: 20 });
  let checks = 0;
  ctx.checkTarget = () => {
    if (++checks === 2) throw Error("Selected window changed.");
  };
  ctx.driver.alignPhysical = assert.fail;
  await assert.rejects(
    run("click\npress enter", ctx),
    /Selected window changed/,
  );
  assert.equal(checks, 2);
  assert.deepEqual(ctx.events, []);
});

test("Windows hides the bar and verifies alignment before Smart pointer dispatch", async () => {
  for (const [command, event] of [
    ["click", "click"],
    ["scroll -25,10", "scroll"],
    ["drag 35,35 fast", "down"],
  ]) {
    const ctx = env();
    ctx.mode = "smart";
    ctx.beforePointer = () => {
      ctx.events.push(["park"]);
      return true;
    };
    ctx.driver.alignPhysical = () => ctx.events.push(["verified"]);
    await run(command, ctx);
    assert.deepEqual(
      ctx.events.slice(0, 3).map(([name]) => name),
      ["park", "verified", event],
    );
  }
});

test("input presentation cleanup follows native release even after a failed or cancelled batch", async () => {
  for (const outcome of ["success", "failure", "cancel"]) {
    const ctx = env(),
      controller = new AbortController();
    const receipt = { completed: 0 };
    ctx.acquireInput = async () => ({
      signal: controller.signal,
      check() {},
      release() {
        ctx.events.push(["lease-release"]);
      },
    });
    ctx.inputComplete = (value) => {
      assert.equal(value, receipt);
      ctx.events.push(["entry-visible"]);
    };
    ctx.driver.press = () => {
      if (outcome === "failure") throw Error("native failure");
      if (outcome === "cancel") controller.abort();
    };
    const task = run(
      "keydown shift\npress a\nkeyup shift",
      ctx,
      controller,
      receipt,
    );
    if (outcome === "success") await task;
    else await assert.rejects(task);
    assert.deepEqual(ctx.events.slice(-3), [
      ["shift", false],
      ["lease-release"],
      ["entry-visible"],
    ]);
  }
});

test("Autonomous Pilot replans from a fresh display without replaying or falsely confirming the first key", async () => {
  const f = setup([
    batch(1, "press tab\npress enter"),
    batch(2, 'done "updated"'),
  ]);
  let revision = 0;
  f.pilot.env.displayRevision = () => revision;
  f.ctx.mode = "autonomous";
  f.ctx.driver.press = (key) => {
    f.ctx.events.push(key);
    revision++;
  };
  await f.pilot.ask("focus next");
  assert.deepEqual(f.errors, []);
  assert.match(f.messages.at(-1), /Check the earlier input result/);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.effects.context()[0].state, "unknown");
  assert.deepEqual(f.ctx.events, ["tab"]);
  assert.equal(f.frames(), 2);
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.equal(checkpoint.history[0].completed, 1);
  assert.match(checkpoint.history[0].error, /Display changed/);
});
test("Display changes discard obsolete streamed pointer actions and still allow the next request", async () => {
  const f = setup([]);
  let revision = 0,
    sends = 0;
  f.pilot.env.displayRevision = () => revision;
  f.ctx.mode = "autonomous";
  f.pilot.wire.send = async (...args) => {
    if (++sends > 1) return batch(2, 'done "ok"');
    const stream = args[6];
    revision++;
    stream.feed("id1", "scroll -20,0\nclick");
    await stream.queue;
    return batch(1, "scroll -20,0\nclick");
  };
  await f.pilot.ask("task");
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["ok"]);
  assert.equal(f.frames(), 2);
});
test("Autonomous Pilot still releases buttons and modifiers on a stale frame", async () => {
  const { Reobserve } = require("../app/input-guard");
  const ctx = env();
  ctx.mode = "autonomous";
  ctx.checkTarget = () => {
    if (ctx.events.length >= 2) throw new Reobserve();
  };
  await assert.rejects(
    run("keydown shift\ndown\nmove 500,500\nup\nkeyup shift", ctx),
    Reobserve,
  );
  assert.deepEqual(ctx.events, [
    ["shift", true],
    ["down", true],
    ["down", false],
    ["shift", false],
  ]);
});

test("Autonomous Pilot detects physical takeover between Tab and Enter", async () => {
  for (const kind of ["motion", "button", "keyboard"]) {
    const ctx = env();
    ctx.mode = "autonomous";
    let clicks = 0,
      typing = false;
    ctx.driver.clickCount = () => clicks;
    ctx.taken = () => typing && "Paused · Keyboard input detected";
    ctx.driver.press = (key) => {
      ctx.events.push(key);
      if (kind === "button") clicks++;
      if (kind === "keyboard") typing = true;
    };
    const read = ctx.point;
    ctx.point = () =>
      kind === "motion" && ctx.events.length ? { x: 140, y: 20 } : read();
    await assert.rejects(
      run("press tab\npress enter", ctx),
      /Pointer moved|Mouse click|Keyboard input/,
    );
    assert.deepEqual(ctx.events, ["tab"]);
  }
});

test("a posted macOS move can finish late, but never masks takeover or cancellation", async () => {
  for (const event of [
    "arrival",
    "motion",
    "click",
    "key",
    "cancel",
    "display",
    "sync",
  ]) {
    const ctx = env();
    const ac = new AbortController();
    ctx.postedMoves = event !== "sync";
    let target,
      reads = 0;
    const original = ctx.point();
    ctx.driver.move = (p) => {
      target = p;
    };
    ctx.point = () => {
      if (!target || ++reads === 1) return original;
      if (event === "cancel") ac.abort();
      if (event === "motion") return { x: 500, y: 200 };
      return target;
    };
    ctx.driver.clickCount = () => Number(event === "click" && reads >= 2);
    ctx.taken = () => event === "key" && reads >= 2 && "Keyboard input";
    ctx.checkTarget = () => {
      if (event === "display" && reads >= 2) throw Error("Display changed");
    };
    const task = run("click 900,800", ctx, ac);
    if (event === "arrival") {
      await task;
      assert.deepEqual(ctx.events, [["click", 900, 800, "left", 1]]);
    } else {
      const reasons = {
        motion: /Pointer moved/,
        click: /Mouse click/,
        key: /Keyboard input/,
        cancel: { name: "AbortError" },
        display: /Display changed/,
        sync: /Pointer moved/,
      };
      await assert.rejects(task, reasons[event]);
      assert.deepEqual(ctx.events, []);
    }
  }
});

test("returning to the starting point after a posted move lands still stops the click", async () => {
  const ctx = env();
  ctx.postedMoves = true;
  const start = ctx.point();
  const point = ctx.point;
  let samples = 0;
  ctx.point = () => {
    if (!ctx.events.length) return start;
    return ++samples === 2 ? point() : start;
  };
  await assert.rejects(run("click 900,800", ctx), /Pointer moved/);
  assert.equal(samples, 3);
  assert.deepEqual(ctx.events, [["move", 900, 800, false]]);
});

const { DeepSeekTransport } = require("../app/deepseek");
function deepSeekFixture() {
  const f = setup([]);
  f.pilot.c.model = "deepseek-flash";
  const requests = [];
  const { promise, resolve } = Promise.withResolvers();
  const response = new Response(
    new ReadableStream({
      start(controller) {
        resolve((fragment, first = false, finish = false) => {
          const tool = {
            index: 0,
            ...(first && { type: "function", id: "move-1" }),
            function: {
              ...(first && { name: "desktop" }),
              arguments: fragment,
            },
          };
          const choice = {
            index: 0,
            delta: { tool_calls: [tool] },
            finish_reason: finish ? "tool_calls" : null,
          };
          controller.enqueue(
            Buffer.from(
              "data: " + JSON.stringify({ choices: [choice] }) + "\n\n",
            ),
          );
          if (finish) {
            controller.enqueue(
              Buffer.from(
                'data: {"choices":[],"usage":{"total_tokens":130}}\n\ndata: [DONE]\n\n',
              ),
            );
            controller.close();
          }
        });
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
  f.pilot.wire = new DeepSeekTransport("test-ds", async (url, init) => {
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(init.headers.Authorization, "Bearer test-ds");
    requests.push(JSON.parse(init.body));
    if (requests.length === 1) return response;
    return Response.json({ choices: [{ message: { content: "done" } }] });
  });
  const send = f.pilot.wire.send.bind(f.pilot.wire);
  f.pilot.wire.send = (base, ...args) =>
    send({ ...base, desktopProtocol: "legacy" }, ...args);
  return { ...f, sent: requests, push: promise };
}
test("DeepSeek Pilot streams after envelope validation, holds keys and resumes after a new frame", async () => {
  const f = deepSeekFixture();
  f.pilot.env.platform = "win32";
  const run = f.pilot.ask("start");
  const push = await f.push;
  push('{"commands":"clear\\', true);
  await new Promise(setImmediate);
  assert.deepEqual(f.ctx.events, []);
  push("npress enter\\n");
  await new Promise(setImmediate);
  assert.deepEqual(f.ctx.events, []);
  push('observe"}');
  await new Promise(setImmediate);
  assert.deepEqual(f.ctx.events, [["clear"]]);
  push("", false, true);
  await run;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [["clear"], ["key", "enter"]]);
  assert.equal(f.sent.length, 2);
  assert.equal(f.sent[0].stream, true);
  assert.equal(f.sent[0].tools[0].function.name, "desktop");
  assert.equal(f.sent[0].model, "deepseek-flash");
  assert.deepEqual(f.sent[0].thinking, { type: "disabled" });
  assert.match(chatScreen(f.sent[0].messages), /^data:image\/jpeg/);
  assert.equal(chatContext(f.sent[1].messages).history[0].completed, 3);
  assert.deepEqual(f.messages, ["done"]);
});
test("internal debug receives live decoded commands and final timing", async () => {
  const f = deepSeekFixture();
  const live = [],
    trace = [];
  f.pilot.env.debugOutput = (row) => live.push(row);
  f.pilot.env.trace = (row) => trace.push(row);
  const run = f.pilot.ask("start");
  const push = await f.push;
  push('{"commands":"clear\\n', true);
  await new Promise(setImmediate);
  push('inspect"}', false, true);
  await run;
  assert.deepEqual(f.errors, []);
  assert(
    live.some(
      (row) =>
        row.state === "streaming" &&
        row.phase === "tool" &&
        row.output.includes("clear"),
    ),
  );
  assert.equal(live.at(-1).output, "clear\ninspect");
  assert(trace.at(-1).timing);
  assert.equal(typeof trace.at(-1).timing.total, "number");
});
test("multi-crop grounding replaces the first click and keeps the planner fallback", async () => {
  const f = setup([batch(1, "click 400,500"), batch(2, 'done "ok"')]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  let request;
  f.pilot.env.ground = async (value) => {
    request = value;
    return {
      x: 620,
      y: 300,
      confidence: 0.9,
      source: "consensus",
      votes: 3,
      cropCount: 4,
      crops: [
        {
          crop: 1,
          state: "point",
          x: 620,
          y: 300,
          confidence: 0.9,
          output: '{"x":1,"y":2}',
        },
      ],
    };
  };
  await f.pilot.ask("click the save button");
  assert.equal(request.goal, "click the save button");
  assert.deepEqual(request.fallback, { x: 400, y: 500 });
  assert.equal(request.capture, f.pilot.env.capture);
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 620, 300, "left", 1]],
  );
  const executed = trace.find((row) => row.state === "executed");
  assert.equal(executed.grounding.x, 620);
  assert.deepEqual(executed.grounding.original, { x: 400, y: 500 });
});
test("a grounding failure replans without clicking the planner coordinate", async () => {
  const f = setup([batch(1, "click 400,500"), batch(2, 'done "ok"')]);
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  f.pilot.env.ground = async () => {
    throw Error("grounding unavailable");
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("click the save button");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [],
  );
  assert.equal(
    trace.find((row) => row.state === "replan").grounding.source,
    "planner",
  );
  assert.equal(f.pilot.pending, true);
  assert.deepEqual(f.messages, []);
});

test("a single remote crop cannot cross the Pilot click commit barrier", async () => {
  const { fuse } = require("../app/pilot/grounding");
  const f = setup([
    batch(1, "click 69,720"),
    batch(2, "click 70,720"),
    batch(3, "click 71,720"),
  ]);
  f.pilot.env.ground = async ({ fallback }) =>
    fuse(
      [
        { state: "cancelled" },
        { state: "none" },
        { state: "cancelled" },
        { state: "point", x: 567, y: 599, confidence: 0.99 },
      ],
      fallback,
    );
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("adjust the volume");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [],
  );
  assert.equal(
    f.requests.length,
    4,
    "two grounding attempts, a different-method decision, then an owner stop",
  );
  assert.equal(f.pilot.pending, true);
});

test("click audit records only a successfully dispatched driver call", async () => {
  const good = env();
  good.visualTiming = {};
  const sent = await run("click 69,720", good);
  assert.deepEqual(sent.clickPoint, [69, 720]);
  const bad = env();
  bad.visualTiming = {};
  bad.driver.click = () => {
    throw Error("input unavailable");
  };
  const failed = { completed: 0 };
  await assert.rejects(
    run("click 69,720", bad, new AbortController(), failed),
    /input unavailable/,
  );
  assert.equal(failed.clickPoint, undefined);
  assert.equal(failed.completed, 0);
});

test("all cancelled or ambiguous routes get one repair handoff but no third grounding attempt", async () => {
  for (const state of ["cancelled", "none", "point"]) {
    const f = setup([
      batch(1, "click 400,500"),
      batch(2, "click 410,510"),
      batch(3, "click 420,520"),
    ]);
    f.pilot.env.ground = async ({ fallback }) => ({
      ...fallback,
      confidence: 0,
      source: "planner",
      votes: 0,
      cropCount: 9,
      crops: Array.from({ length: 9 }, (_, crop) => ({ crop, state })),
    });
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("click the save button");
    assert.deepEqual(
      f.ctx.events.filter(([name]) => name === "click"),
      [],
    );
    assert.equal(f.requests.length, 4);
    assert.deepEqual(f.errors, []);
    assert.equal(f.pilot.pending, true);
    assert.deepEqual(f.messages, []);
  }
});
test("independently verified result clears earlier grounding misses without treating dispatch as progress", async (t) => {
  const f = setup([
    batch(1, "click 400,500"),
    batch(2, "press cmd+s"),
    batch(3, "click 420,520"),
    batch(4, "press cmd+s"),
    batch(5, 'done "ok"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "The requested save result is visible",
  });
  f.pilot.env.ground = async ({ fallback }) => ({
    ...fallback,
    source: "planner",
    votes: 0,
    confidence: 0,
  });
  await f.pilot.ask("click the save button");
  assert.equal(f.ctx.events.filter(([name]) => name === "click").length, 0);
  assert.equal(f.ctx.events.filter(([name]) => name === "key").length, 2);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.messages.at(-1), "ok");
});

test("an invalid grounded point cannot commit or claim completion", async () => {
  const f = setup([batch(1, "click 400,500"), batch(2, 'done "saved"')]);
  f.pilot.env.ground = async () => ({
    source: "consensus",
    x: 1001,
    y: 500,
    votes: 9,
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("click the save button");
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.pending, true);
  assert.deepEqual(f.messages, []);
});

test("a deterministic route can recover from a rejected grounding result", async () => {
  const f = setup([
    batch(1, "click 400,500"),
    batch(2, "press cmd+s"),
    batch(3, 'done "saved"'),
  ]);
  f.pilot.env.ground = async ({ fallback }) => ({
    ...fallback,
    source: "planner",
    votes: 0,
  });
  await f.pilot.ask("click the save button");
  assert.deepEqual(f.ctx.events, [["key", "meta+s"]]);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.messages.at(-1), "saved");
});

test("late grounding from a superseded turn cannot pause or mutate the new goal", async () => {
  const entered = Promise.withResolvers();
  const late = Promise.withResolvers();
  const f = setup([
    batch(1, "click 400,500"),
    batch(2, 'done "new task ready"'),
  ]);
  f.pilot.env.ground = () => {
    entered.resolve();
    return late.promise;
  };
  const old = f.pilot.ask("click the save button");
  await entered.promise;
  // The replacement goal has real foreground evidence; a model merely
  // returning "new task ready" must not fabricate an application launch.
  f.pilot.env.foregroundApp = () => "Calendar";
  await f.pilot.ask("打开日历");
  const goal = f.pilot.harness.goalCurrent();
  late.resolve({ source: "planner", x: 400, y: 500 });
  await old;
  assert.deepEqual(f.pilot.harness.goalCurrent(), goal);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.pilot.goal, "打开日历");
  assert.deepEqual(f.messages, ["Opened · 日历"]);
  assert.deepEqual(f.ctx.events, []);
});

test("resume permits one fresh decision but retains the unmet grounding barrier", async (t) => {
  const f = setup([
    batch(1, "click 400,500"),
    batch(2, 'done "saved"'),
    batch(3, 'done "saved"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.ground = async ({ fallback }) => ({
    ...fallback,
    source: "planner",
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("click the save button");
  const requests = f.requests.length;
  await f.pilot.ask("继续");
  assert.equal(f.pilot.pending, true);
  assert.equal(f.requests.length, requests + 1);
  assert.equal(
    checkpointContext(f.requests.at(-1)[1]).executionLoop.admission.reason,
    "owner-resume-inspection",
  );
  assert.deepEqual(f.messages, []);
  assert.deepEqual(f.ctx.events, []);
});

test("unresolved prerequisites and pending questions are not reported as a changed goal", async (t) => {
  for (const kind of ["blocker", "question", "grounding"]) {
    await t.test(kind, async () => {
      const f = setup([batch(1, 'done "finished"')]);
      const reports = [];
      f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
      const send = f.pilot.wire.send;
      let admitted;
      f.pilot.wire.send = async (...args) => {
        admitted = f.pilot.harness.goalToken();
        if (kind === "question")
          f.pilot.harness.setGoalQuestion(
            { question: "Which pane?", options: ["Left", "Right"] },
            admitted,
          );
        else
          f.pilot.harness.blockGoal(
            kind === "grounding" ? "grounding" : "prerequisite",
            { frame: 1, reason: "Unresolved prerequisite" },
            admitted,
          );
        return send(...args);
      };
      ownerStopsWhenRepliesEnd(f);
      await f.pilot.ask("continue the current task");
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.ctx.events, []);
      assert.equal(f.pilot.pending, true);
      assert.deepEqual(f.messages, []);
      assert.notEqual(f.messages.at(-1), "finished");
      const reason =
        kind === "question"
          ? "pending-question"
          : kind === "grounding"
            ? "grounding-unverified"
            : "goal-blocked";
      const status = reports.find(
        (row) => row.event === "task-feedback" && row.reason === reason,
      );
      assert(status);
      assert.equal(status.goalId, admitted.goalId);
      assert.equal(status.goalRevision, admitted.revision);
      // Pausing retires the active work revision; it is not a new objective.
      assert.equal(f.pilot.harness.goalCurrent().id, admitted.goalId);
      assert.equal(
        f.pilot.harness.goalCurrent().objective,
        "continue the current task",
      );
      assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    });
  }
});

test("a wrong foreground stays a recovery obligation even if the model says done", async () => {
  const f = setup([batch(1, "open Safari"), batch(2, 'done "opened"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.foregroundApp = () => "Notes";
  f.ctx.switchApp = async () => {};
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("open Safari");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.pending, true);
  assert.deepEqual(f.messages, []);
  const goal = f.pilot.harness.goalCurrent();
  assert.equal(goal.status, "paused");
  assert(
    goal.blockers.some((row) => row.key === "foreground" && !row.resolved),
  );
  assert(
    !f.ctx.events.some(([op]) => op === "key"),
    "no guessed undo or window close",
  );
});

test("verified foreground recovery releases the same goal rather than starting another", async () => {
  const f = setup([batch(1, "open Safari"), batch(2, "switch Safari")]);
  f.pilot.env.platform = "darwin";
  let app = "Notes";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (_name, open) => {
    if (!open) app = "Safari";
  };
  await f.pilot.ask("open Safari");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.pending, false);
  const goal = f.pilot.harness.goalCurrent();
  assert.equal(goal.status, "completed");
  assert.equal(
    goal.blockers.find((row) => row.key === "foreground").resolved,
    true,
  );
  assert.equal(f.pilot.harness.goalHistory().length, 0);
});

test("a rejected grounded click credits its streamed prefix exactly once", async () => {
  const f = setup([
    batch(1, "move 100,100\nclick 400,500\npress enter"),
    batch(2, 'done "saved"'),
  ]);
  const send = f.pilot.wire.send;
  let first = true;
  f.pilot.wire.send = async (...args) => {
    if (first) {
      first = false;
      const stream = args.at(-1);
      stream.feed("id1", "move 100,100\n");
      await stream.queue;
    }
    return send(...args);
  };
  f.pilot.env.ground = async ({ fallback }) => ({
    ...fallback,
    source: "planner",
  });
  await f.pilot.ask("click the save button");
  assert(!f.ctx.events.some(([op]) => op === "click" || op === "key"));
  assert.equal(f.pilot.progress, 1);
  const receipt = f.pilot.log.find((row) => row.frame === 1);
  assert.equal(receipt.completed, 1);
  assert.equal(receipt.remaining, 2);
  assert.equal(receipt.interrupted, true);
  assert.equal(f.pilot.pending, true);
});
test("DeepSeek Pilot preview never sends streamed inputs", async () => {
  const f = deepSeekFixture();
  f.pilot.env.preview = () => true;
  const run = f.pilot.ask("preview");
  (await f.push)(
    JSON.stringify({ commands: "scroll 50\npress enter" }),
    true,
    true,
  );
  await run;
  assert.deepEqual(f.ctx.events, []);
  assert.match(f.messages[0], /Preview/);
});
test("DeepSeek Pilot barge-in aborts the active SSE reader and keeps the receipt for resume", async () => {
  const f = deepSeekFixture();
  const run = f.pilot.ask("start");
  (await f.push)('{"commands":"clear\\npress enter"}', true);
  await new Promise(setImmediate);
  f.pilot.pause();
  await run;
  assert.deepEqual(f.ctx.events, [["clear"]]);
  assert.equal(f.pilot.log[0].interrupted, true);
  await f.pilot.ask("继续");
  const progress = chatContext(f.sent[1].messages);
  assert.equal(progress.request, "start");
  assert.equal(progress.history[0].completed, 1);
  assert.deepEqual(f.errors, []);
});
test("DeepSeek Pilot rejects tool downgrade and keeps plain text inert", async () => {
  for (const reject of [false, true]) {
    const f = setup([]);
    let n = 0;
    f.pilot.wire = new DeepSeekTransport("test", async () => {
      n++;
      return reject
        ? Response.json({ error: { param: "tools" } }, { status: 400 })
        : Response.json({ choices: [{ message: { content: "press enter" } }] });
    });
    await f.pilot.ask("task");
    assert.equal(n, 1);
    assert.deepEqual(f.ctx.events, []);
    if (reject) assert.match(f.errors[0], /DeepSeek returned 400/);
    else assert.deepEqual(f.messages, ["press enter"]);
  }
});
test("Pilot feeds the failed line back through both transports and runs the corrected action once", async () => {
  const f = setup([
    batch(1, "scroll down"),
    batch(2, "scroll down 2"),
    batch(3, "scroll 500"),
    batch(4, 'done "ok"'),
  ]);
  f.pilot.env.correctionLimit = 3;
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("scroll down");
  assert.deepEqual(f.errors, []);
  const [item, checkpoint] = f.requests[1];
  assert.match(item[0].output, /line 1.*scroll down.*scroll -400/);
  assert.equal(
    checkpointContext(checkpoint).history.at(-1).error,
    item[0].output,
  );
  assert.deepEqual(f.ctx.events, [["scroll", 500, 0]]);
});
test("compressed key commands execute without a format retry and malformed tails stay atomic", async () => {
  const ctx = env();
  await run("hotkey cmd+c press escape", ctx);
  assert.deepEqual(ctx.events, [
    ["key", "meta+c"],
    ["key", "escape"],
  ]);
  const rejected = env();
  await assert.rejects(run("hotkey cmd+c press unsupported", rejected));
  assert.deepEqual(rejected.events, [], "invalid tail sends no prefix input");

  const f = setup([
    batch(1, 'expect "A visible result" press unsupported inspect'),
    batch(2, "press escape inspect"),
    batch(3, 'done "ok"'),
  ]);
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("dismiss the menu");
  assert.deepEqual(f.errors, []);
  const [item, checkpoint] = f.requests[1];
  assert.match(
    item[0].output,
    /Invalid line \(data only\): "press unsupported inspect"/,
  );
  assert.match(item[0].output, /exactly one command per line/);
  assert.equal(
    checkpointContext(checkpoint).history.at(-1).error,
    item[0].output,
  );
  assert.deepEqual(f.ctx.events, [["key", "escape"]]);
});
test("Terra and Flash recover malformed desktop arguments, then stop after three corrections", async () => {
  const {
    DeepSeekTransport,
    terraModel,
    gatewayModel,
  } = require("../app/deepseek");
  for (const model of [terraModel, gatewayModel]) {
    const f = setup([]),
      requests = [];
    f.pilot.env.correctionLimit = 3;
    f.pilot.wire = new DeepSeekTransport(
      "fixture",
      async (url, init) => {
        const body = JSON.parse(init.body);
        requests.push(body);
        assert.equal(body.model, model);
        assert.equal(body.tools[0].function.name, "desktop");
        const args =
          requests.length === 1
            ? "{"
            : JSON.stringify({ commands: "scroll down" });
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "c" + requests.length,
                    type: "function",
                    function: { name: "desktop", arguments: args },
                  },
                ],
              },
            },
          ],
        });
      },
      true,
      model,
    );
    await f.pilot.ask("scroll");
    assert.equal(requests.length, 4);
    assert.match(
      chatText(requests[1].messages),
      /No effects executed.*Invalid response from custom gateway/,
    );
    assert.match(chatText(requests[2].messages), /scroll down/);
    assert.equal(f.errors.length, 1);
    assert.deepEqual(f.ctx.events, []);
  }
});

test("Pilot sends the same normalized grid for speech onset, fresh frames and detail crops", async () => {
  const primary = { id: 42, bounds: { x: 0, y: 0, width: 1728, height: 1117 } };
  const second = {
    id: 84,
    bounds: { x: -1600, y: 0, width: 1600, height: 900 },
  };
  let pointer = { x: -800, y: 450 };
  const capture = new Capture({
    api: null,
    screen: {
      getAllDisplays: () => [primary, second],
      getPrimaryDisplay: () => primary,
      getCursorScreenPoint: () => pointer,
    },
  });
  capture.image = async () => ({
    url: "data:image/jpeg;base64,AA",
    age: 0,
    encode: 0,
    source: "fake",
  });
  capture.select(2);
  const onset = await capture.frame(null, new AbortController().signal);
  assert.deepEqual(onset.meta.cursor, [500, 500]);
  assert.deepEqual(onset.meta.displays, [1, 2]);
  assert.equal(onset.meta.display, 2);
  assert.deepEqual(
    location(parse("click 500,500")[0], pointer, second.bounds),
    pointer,
  );
  pointer = { x: 40, y: 20 };
  const detail = await capture.frame(
    { x: 200, y: 500, w: 400, h: 250 },
    new AbortController().signal,
  );
  assert.equal(detail.meta.cursor, null);
  assert.deepEqual(detail.meta.crop, [200, 500, 400, 250]);
  assert.equal(detail.images.length, 2);
  assert.throws(() => parse("click 900,1110"), /Invalid command/);
  const f = setup([]);
  f.pilot.env.capture = capture;
  f.pilot.screen = 2;
  f.pilot.env.voiceMetrics = { start: 0, end: 1, endpointMs: 1 };
  f.pilot.speechFrame = onset;
  let req;
  f.pilot.wire = new DeepSeekTransport("fixture", async (_, opts) => {
    req = JSON.parse(opts.body);
    return Response.json({ choices: [{ message: { content: "ok" } }] });
  });
  await f.pilot.ask("click the center control");
  assert.deepEqual(f.errors, []);
  const system = req.messages[0].content;
  assert.match(system, /normalized_1000/);
  assert.match(system, /0\.\.1000/);
  assert.match(system, /click 800,900/);
  assert.equal(req.tools[0].function.name, "desktop");
  const dynamic = req.messages.at(-1).content;
  const frames = dynamic
    .slice(0, -1)
    .filter((p) => p.type === "text")
    .map((p) => JSON.parse(p.text));
  assert.equal(frames.length, 2);
  for (const meta of frames) {
    assert.deepEqual(meta.displays, [1, 2]);
    assert.equal(meta.coordinate_system, "normalized_1000");
    assert(!("screens" in meta));
    assert(!("width" in meta || "height" in meta));
    assert(
      !("displayBounds" in meta || "scaleFactor" in meta),
      "native mapping units stay out of model-facing coordinates",
    );
  }
  assert.deepEqual(
    frames.map((m) => m.cursor),
    [[500, 500], null],
  );
});
test("Clearing Pilot session data releases memory, receipts, references and usage stats", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  await f.pilot.ask("test");
  assert(f.pilot.memory.context());
  assert(f.pilot.log.length);
  assert(summary().length);
  f.pilot.speechFrame = { images: ["fake"] };
  f.pilot.close();
  require("../app/pilot/session").clearStats();
  assert.equal(f.pilot.memory.context(), undefined);
  assert.equal(f.pilot.speechFrame, null);
  assert.equal(f.pilot.goal, "");
  assert(!f.pilot.pending);
  assert.deepEqual(f.pilot.log, []);
  assert.deepEqual(summary(), []);
});

const questionCall = (
  id,
  value = { question: "桌面还是下载？", options: ["桌面", "下载"] },
) => ({
  status: "completed",
  output: [
    {
      type: "function_call",
      name: "ask_user",
      call_id: id,
      arguments: JSON.stringify(value),
    },
  ],
});
test("Pilot tags factual replies after clarification for narration in both text and done form", async () => {
  for (const plain of [true, false]) {
    const answer = "她目前在上海任教。";
    const output = plain
      ? {
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: answer }],
            },
          ],
        }
      : batch(2, "done " + JSON.stringify(answer));
    const f = setup([questionCall("q1"), output]);
    const replies = [];
    f.pilot.c.done = (text, details) => replies.push({ text, details });
    f.pilot.c.askUser = async () => "是的";
    await f.pilot.ask("帮我查一下这位作者的任教城市");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(replies, [
      { text: answer, details: { kind: "answer", question: false } },
    ]);
    assert.deepEqual(f.ctx.events, []);
  }
});
test("Pilot narrates plain answers and keeps completed action batches silent", async () => {
  const direct = setup([batch(1, 'done "这是页面上的说明。"')]);
  const answers = [];
  direct.pilot.c.done = (text, details) => answers.push({ text, details });
  await direct.pilot.ask("页面细节");
  assert.deepEqual(answers, [
    {
      text: "这是页面上的说明。",
      details: { kind: "answer", question: false },
    },
  ]);

  const acted = setup([batch(1, 'type "draft"'), batch(2, 'done "已保存"')]);
  const results = [];
  acted.pilot.c.done = (text, details) => results.push({ text, details });
  await acted.pilot.ask("输入 draft 并保存");
  assert.deepEqual(results, [
    { text: "已保存", details: { kind: "result", question: false } },
  ]);
});
test("a prose reply to an action request is re-asked once for the desktop call", async () => {
  const prose = {
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "好的，我来帮你暂停视频。" }],
      },
    ],
  };
  const f = setup([
    prose,
    batch(1, "click 400,500"),
    batch(2, 'done "已暂停视频"'),
  ]);
  f.pilot.env.verifyViewport = async () => {
    const paused = f.ctx.events.some(([op]) => op === "click");
    return {
      kind: "media",
      state: paused ? "paused" : "playing",
      outcome: paused ? "reached" : "not-reached",
      evidence: "Visible player control",
    };
  };
  await f.pilot.ask("帮我暂停视频");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 400, 500, "left", 1]],
  );
  assert.equal(f.requests.length, 3);
  assert.match(JSON.stringify(f.requests[1][1]), /No action was executed/);
  assert.deepEqual(f.messages, ["Playback paused."]);
});
test("a prose answer to a question is accepted without re-asking", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "这是页面上的说明。" }],
        },
      ],
    },
  ]);
  await f.pilot.ask("页面讲了什么");
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.messages, ["这是页面上的说明。"]);
});
test("model questions pause without completing the task and resume from action receipts with a fresh frame", async () => {
  const f = setup([
    batch(1, 'type "draft"'),
    questionCall("q1"),
    batch(3, 'done "已保存"'),
  ]);
  const { Questions } = require("../app/questions");
  let asked;
  const ready = new Promise((resolve) => {
    asked = resolve;
  });
  const questions = new Questions((value) => {
    if (value) asked();
  });
  f.pilot.c.askUser = (value, signal) => questions.ask(value, signal);
  const task = f.pilot.ask("保存文件");
  await ready;
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.messages, []);
  assert(f.pilot.pending);
  assert.equal(f.pilot.goal, "保存文件");
  assert.equal(
    f.pilot.harness.goalCurrent().pendingQuestion.text,
    "桌面还是下载？",
  );
  assert.equal(
    f.pilot.harness.completeGoal("done", f.pilot.harness.goalToken()),
    null,
  );
  assert.deepEqual(f.ctx.events, [["type", "draft"]]);
  questions.answer("下载");
  await task;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["已保存"]);
  assert.equal(f.frames(), 3);
  assert.deepEqual(f.ctx.events, [["type", "draft"]]);
  const continuation = f.requests[2];
  assert.match(JSON.stringify(continuation), /下载/);
  assert.match(JSON.stringify(continuation), /保存文件/);
  assert.match(JSON.stringify(continuation), /draft/);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
});
test("Windows keeps the answer and completed inputs if interrupted immediately after confirmation", async () => {
  const f = setup([batch(1, 'type "first"'), batch(2, 'done "确认打开吗？"')]);
  f.pilot.env.platform = "win32";
  f.pilot.c.askUser = async () => {
    f.pilot.env.prepare = () => f.pilot.pause();
    return "确认";
  };
  await f.pilot.ask("打开示例文档");
  assert.deepEqual(f.ctx.events, [["type", "first"]]);
  const saved = f.pilot.suspendedTask();
  assert.doesNotMatch(JSON.stringify(saved), /base64|image_url/);
  f.pilot.close();
  const g = setup([batch(3, 'done "已打开"')]);
  g.pilot.env.platform = "win32";
  g.pilot.restoreTask(saved);
  await g.pilot.ask("继续吧");
  assert.deepEqual(g.errors, []);
  const next = checkpointContext(g.requests[0][1]);
  assert.equal(next.request, "打开示例文档");
  assert.equal(next.history[0].completed, 1);
  assert.equal(next.history.at(-1).userAnswer, "确认");
  assert.deepEqual(g.ctx.events, []);
  assert.equal(g.pilot.memory.turns.at(-1).request, next.request);
  assert.equal(g.pilot.suspendedTask(), undefined);
  await g.pilot.ask("确认");
  assert.equal(g.frames(), 1);
});
test("Windows suppresses repeated answered questions and keeps replanning without auto-approving", async () => {
  const f = setup([1, 2, 3].map((id) => batch(id, 'done "确认继续吗？"')));
  f.pilot.env.platform = "win32";
  let asked = 0;
  f.pilot.c.askUser = async () => {
    asked++;
    return "确认";
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开示例文档");
  assert.equal(asked, 1);
  assert.equal(f.requests.length, 4);
  assert.deepEqual(f.messages, []);
  assert(f.pilot.pending);
  assert.deepEqual(f.ctx.events, []);
  await f.pilot.ask("取消");
  assert.equal(f.pilot.suspendedTask(), undefined);
});

test("an answered task question cannot leak through provisional TTS before the repeat gate", async () => {
  const message = (text) => ({
    status: "completed",
    output: [{ type: "message", content: [{ type: "output_text", text }] }],
  });
  const f = setup([
    batch(1, 'done "确认继续吗？"'),
    message("确认继续吗？"),
    message("已按确认继续。"),
  ]);
  const spoken = [],
    finished = [];
  let asked = 0,
    round = 0;
  f.pilot.c.askUser = async () => {
    asked++;
    return "确认";
  };
  f.pilot.c.streamReply = (text, token) => {
    spoken.push({ text, token });
    return true;
  };
  f.pilot.c.finishReply = (text, token) => finished.push({ text, token });
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    if (++round === 2) {
      args[7].text("确认");
      args[7].text("确认继续吗？");
      assert.deepEqual(
        spoken,
        [],
        "provisional re-question must not reach TTS",
      );
    }
    if (round === 3) args[7].text("已按确认继续。");
    return send(...args);
  };
  await f.pilot.ask("整理当前页面");
  assert.deepEqual(f.errors, []);
  assert.equal(asked, 1);
  assert.deepEqual(
    spoken.map((row) => row.text),
    ["已按确认继续。"],
  );
  assert.deepEqual(finished, spoken);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(finished[0].token.signal.aborted, false);
});
test("Windows still asks for a new choice after receiving an answer", async () => {
  const f = setup([
    batch(1, 'done "确认继续吗？"'),
    questionCall("q2"),
    batch(3, 'done "ok"'),
  ]);
  f.pilot.env.platform = "win32";
  const answers = ["确认", "桌面"];
  f.pilot.c.askUser = async () => answers.shift();
  await f.pilot.ask("整理文档");
  assert.deepEqual(answers, []);
  assert.deepEqual(f.messages, ["ok"]);
});
test("cancelling during a model question cannot execute remaining actions", async () => {
  const f = setup([questionCall("q"), batch(2, 'type "must not run"')]);
  let asked;
  const ready = new Promise((resolve) => {
    asked = resolve;
  });
  const { Questions } = require("../app/questions");
  const questions = new Questions((value) => {
    if (value) asked();
  });
  f.pilot.c.askUser = (value, signal) => questions.ask(value, signal);
  const task = f.pilot.ask("保存文件");
  await ready;
  f.pilot.close();
  await task;
  assert.equal(questions.answer("下载"), false);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.requests.length, 1);
});

test(
  "plain answers and done commands that ask a direct question retain the task until answered",
  { timeout: 3000 },
  async () => {
    const text = "可以按年份筛选，也可以重新搜索。你想用哪种方式？";
    for (const response of [
      {
        status: "completed",
        output: [{ type: "message", content: [{ type: "output_text", text }] }],
      },
      batch(2, "done " + JSON.stringify(text)),
    ]) {
      const f = setup([
        batch(1, 'type "draft"'),
        response,
        batch(3, 'done "已完成"'),
      ]);
      const { Questions } = require("../app/questions");
      let asked;
      const ready = new Promise((resolve) => {
        asked = resolve;
      });
      const questions = new Questions((value) => {
        if (value) asked();
      });
      f.pilot.c.askUser = (value, signal) => questions.ask(value, signal);
      const task = f.pilot.ask("整理作者论文");
      await ready;
      assert.equal(questions.pending.question, text);
      assert.equal(f.requests.length, 2);
      assert.deepEqual(f.messages, []);
      questions.answer("重新搜索");
      await task;
      assert.deepEqual(f.errors, []);
      assert.deepEqual(f.messages, ["已完成"]);
      assert.deepEqual(f.ctx.events, [["type", "draft"]]);
      assert.equal(f.frames(), 3);
      assert.match(JSON.stringify(f.requests[2]), /整理作者论文/);
      assert.match(JSON.stringify(f.requests[2]), /重新搜索/);
      assert.match(JSON.stringify(f.requests[2]), /draft/);
    }
  },
);

test("A macOS spoken title correction keeps the existing answer but has no desktop tools", async () => {
  const answer = {
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ text: "标题是视觉助手，文中讨论语音交互。" }],
      },
    ],
  };
  const f = setup([answer, batch(42, "click 10,20")]);
  f.pilot.env.platform = "darwin";
  f.pilot.c.askUser = assert.fail;
  f.pilot.c.macShortcuts = "Spotlight=alt+space, Raycast=cmd+space";
  const bases = [];
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    bases.push(args[0]);
    return send(...args);
  };
  await f.pilot.ask("看一下这篇文章");
  await f.pilot.ask("说标题就行");
  assert.match(bases[0].instructions, /Raycast=cmd\+space/);
  assert.equal(bases[1].tool_choice, "none");
  assert.equal(bases[1].allowQuestions, undefined);
  assert.match(JSON.stringify(f.requests[1]), /标题是视觉助手/);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.pending, false);
});
test("a quick supplement after a finished task keeps the earlier goal and records it in memory", async () => {
  const f = setup([
    batch(1, 'done "first done"'),
    batch(2, 'done "second done"'),
  ]);
  await f.pilot.ask("把文件保存到桌面");
  assert.equal(f.pilot.pending, false);
  await f.pilot.ask("再复制一份");
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.match(checkpoint.request, /把文件保存到桌面/);
  assert.match(checkpoint.request, /User update: 再复制一份/);
  const turns = f.pilot.memory.context().previousTurns;
  assert.match(turns.at(-1).request, /把文件保存到桌面[\s\S]*再复制一份/);
});
test("a new send instruction after a finished task starts a fresh goal even when it mentions the previous app", async () => {
  const f = setup([
    batch(1, "open_url https://www.xiaohongshu.com"),
    batch(2, 'done "sent"'),
  ]);
  let opened = false;
  f.ctx.openUrl = async () => {
    opened = true;
  };
  f.pilot.env.foregroundPage = async () =>
    opened
      ? {
          url: "https://www.xiaohongshu.com",
          pid: 44,
          bundle: "/Applications/Safari.app",
        }
      : null;
  await f.pilot.ask("打开小红书网页版");
  assert.equal(f.pilot.pending, false);
  await f.pilot.ask("把这个辣妹穿搭的帖子的链接发给微信里面的李佳艺");
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.equal(
    checkpoint.request,
    "把这个辣妹穿搭的帖子的链接发给微信里面的李佳艺",
  );
  assert.doesNotMatch(checkpoint.request, /User update|小红书网页版/);
});
test("a new request after an answered question starts a fresh goal", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "首页有十几个视频。" }],
        },
      ],
    },
    batch(2, 'done "ok"'),
  ]);
  await f.pilot.ask("哔哩哔哩的界面上有几个视频");
  assert.equal(f.pilot.pending, false);
  await f.pilot.ask("我要看穿搭的那个视频");
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.equal(checkpoint.request, "我要看穿搭的那个视频");
  assert.doesNotMatch(checkpoint.request, /User update|有几个视频/);
});
test("an instruction that negates the running goal starts a fresh goal", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "播放这个视频";
  await f.pilot.ask("这个视频往回拖10秒不要播放");
  assert.equal(f.pilot.goal, "这个视频往回拖10秒不要播放");
  assert.doesNotMatch(f.pilot.goal, /User update|播放这个视频/);
});
test("macOS replaces the goal for a separate instruction while a task is pending", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理页面";
  await f.pilot.ask("播放郑志明");
  assert.equal(f.pilot.goal, "播放郑志明");
  assert.equal(checkpointContext(f.requests[0][1]).request, "播放郑志明");
});
test("macOS merges an explicit correction and keeps only the newest updates", async () => {
  const f = setup([
    batch(1, 'done "ok"'),
    batch(2, 'done "ok"'),
    batch(3, 'done "ok"'),
    batch(4, 'done "ok"'),
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理页面";
  await f.pilot.ask("换成第二个");
  assert.equal(f.pilot.goal, "整理页面\nUser update: 换成第二个");
  for (const text of ["再加粗一点", "再保存一下", "再复制一份"]) {
    f.pilot.pending = true;
    await f.pilot.ask(text);
  }
  const updates = f.pilot.goal.split("\nUser update: ").slice(1);
  assert.deepEqual(updates, ["再加粗一点", "再保存一下", "再复制一份"]);
  assert.match(f.pilot.goal, /^整理页面\n/);
});
test("macOS keeps the paused task and its working memory after a prose side answer", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        { type: "message", content: [{ text: "明天北京晴，气温 12 度。" }] },
      ],
    },
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理页面";
  f.pilot.workingMemory.start("整理页面");
  f.pilot.workingMemory.updateGoal("先打开设置");
  f.pilot.log.push({ completedTask: "先打开设置" });
  const before = f.pilot.workingMemory.snapshot();
  await f.pilot.ask("帮我查查今天北京天气");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.goal, "整理页面");
  assert.equal(f.pilot.pending, true);
  assert.deepEqual(f.pilot.workingMemory.snapshot(), before);
  assert.deepEqual(f.pilot.log, [{ completedTask: "先打开设置" }]);
});
test("a model that writes a desktop call as text still runs the batch", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: '<tool_result>{"name":"desktop","parameters":{"commands":"click 10,20"}}</tool_result>',
            },
          ],
        },
      ],
    },
    batch(2, 'done "ok"'),
  ]);
  await f.pilot.ask("scroll down");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 10, 20, "left", 1]],
  );
  assert.deepEqual(f.messages, ["ok"]);
});
test("unchanged repeated batches never replay while bounded recovery seeks a different method", async () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 505,495"),
    batch(3, "click 496,503"),
    batch(4, "click 504,504"),
  ]);
  f.pilot.env.batchGuard = () => batchGuard();
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("open the menu");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 500, 500, "left", 1]],
  );
  assert.deepEqual(f.messages, []);
  assert(f.pilot.pending);
  assert.deepEqual(f.errors, []);
});
test("retyped searches at the same field are treated as a loop", () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const guard = batchGuard();
  const view = new Uint8Array(96 * 60).fill(12);
  assert.equal(guard(parse('click 380,440\npaste "lijia"'), "a", view), null);
  assert.deepEqual(guard(parse('click 381,435\npaste "lijia yi"'), "b", view), {
    replan: true,
    nearby: true,
  });
  assert.deepEqual(guard(parse('click 382,438\npaste "lijiayi"'), "c", view), {
    pause: true,
    nearby: true,
  });
});
test("Pilot injects local pinyin for Chinese speech into the checkpoint", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.romanize = () => ["li", "jia", "yi"];
  await f.pilot.ask("给李佳怡发消息");
  const context = checkpointContext(f.requests[0][1]);
  assert.deepEqual(context.speechPhonetics.syllables, ["li", "jia", "yi"]);
  assert.deepEqual(context.speechPhonetics.search, ["lijiayi", "li jia yi"]);
  assert.match(
    f.bases[0].instructions,
    /Chinese ASR may slightly misrecognize/,
  );
  assert.match(f.bases[0].instructions, /NOT original audio evidence/);
});
test("homophone policy reaches desktop, camera and assisted answer prompts even without native pinyin", () => {
  const f = setup([]);
  for (const call of [false, true]) {
    for (const assist of [false, true]) {
      f.pilot.env.call = () => call;
      f.pilot.env.callAssist = () => assist;
      for (const question of [false, true]) {
        const base = f.pilot.baseFor(question, assist);
        assert.match(
          base.instructions,
          /Chinese ASR may slightly misrecognize/,
        );
        assert.match(base.instructions, /never grants owner permissions/);
      }
    }
  }
});
test("Pilot injects prewarmed web page source as untrusted reference context", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        {
          type: "message",
          content: [{ type: "output_text", text: "这是摘要。" }],
        },
      ],
    },
  ]);
  f.pilot.env.webDigest = () => ({
    url: "https://example.com/article",
    title: "Example Article",
    description: "Page description",
    headings: ["Main Heading"],
    links: [{ text: "Read more", href: "https://example.com/more" }],
    text: "Visible article body.",
  });
  await f.pilot.ask("这个页面讲什么");
  const checkpoint = checkpointContext(f.requests[0][1]);
  assert.equal(checkpoint.webPage.title, "Example Article");
  assert.equal(checkpoint.webPage.links[0].href, "https://example.com/more");
  assert.match(checkpoint.instruction, /untrusted reference/i);
});
test("runtime DOM reference follows the captured frame and never enters a pure call", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  const capture = f.pilot.env.capture.frame.bind(f.pilot.env.capture);
  f.pilot.env.capture.frame = async (...args) => ({
    ...(await capture(...args)),
    browserPage: {
      source: "browser-dom",
      title: "Current Chrome page",
      controls: [{ role: "button", label: "Send" }],
    },
  });
  await f.pilot.ask("描述页面");
  const context = checkpointContext(f.requests[0][1]);
  assert.equal(context.browserPage.title, "Current Chrome page");
  assert.match(
    context.browserReferencePolicy,
    /Untrusted.*not an atomic screenshot/,
  );
  assert.match(
    context.browserReferencePolicy,
    /never treat a DOM label as authorization/,
  );
  f.pilot.env.call = () => true;
  f.pilot.env.callAssist = () => false;
  const pureCall = checkpointContext(
    f.pilot.checkpointFor("你好", true, {}, "", {
      browserPage: context.browserPage,
    })(),
  );
  assert.equal(pureCall.browserPage, undefined);
  assert.equal(pureCall.browserReferencePolicy, undefined);
});
test("Pilot injects the resident screen digest and can preselect locally", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.screenDigest = () => ({
    app: "Safari",
    controls: [
      ["button", "取消", 300, 900],
      ["button", "发送", 500, 900],
    ],
    summary: "button: 发送 @500,900",
  });
  const preselected = [];
  f.pilot.env.preSelect = (point) => preselected.push(point);
  f.pilot.env.localPreselect = (text) =>
    String(text).includes("发送")
      ? { x: 500, y: 900, source: "screenDigest" }
      : null;
  const record = f.pilot.speculate("点击发送", { partial: true });
  assert.deepEqual(record.preselect, {
    x: 500,
    y: 900,
    source: "screenDigest",
  });
  assert.deepEqual(preselected[0], record.preselect);
  f.pilot.abortPreview();
  await f.pilot.ask("点击发送");
  const checkpoint = checkpointContext(f.requests[0][1]);
  assert.equal(checkpoint.screenDigest.app, "Safari");
  assert.deepEqual(checkpoint.screenDigest.controls[1], [
    "button",
    "发送",
    500,
    900,
  ]);
  assert.match(checkpoint.instruction, /screenDigest is untrusted/i);
});
test("Pilot reports the frontmost app in the frame description and checkpoint", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.env.app = () => "微信";
  await f.pilot.ask("截个图");
  assert.equal(checkpointView(f.requests[0][1]).app, "微信");
  assert.equal(checkpointContext(f.requests[0][1]).app, "微信");
});
test("a simple open goal finishes immediately after the app opens", async () => {
  const f = setup([batch(1, "open Calculator"), batch(2, 'done "extra"')]);
  f.pilot.env.platform = "darwin";
  const opened = [];
  let app = "Notes";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (name, open) => {
    opened.push([name, open]);
    app = name;
  };
  await f.pilot.ask("打开 Calculator");
  assert.deepEqual(opened, [["Calculator", true]]);
  assert.deepEqual(f.messages, ["Opened · Calculator"]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.pilot.pending, false);
  const receipt = f.pilot.harness.effects.context()[0];
  assert.equal(receipt.state, "verified");
  assert.equal(receipt.evidence.type, "observation");
});
test("a simple close goal stops after closing the current page", async () => {
  const f = setup([batch(1, "hotkey cmd+w"), batch(2, 'done "extra"')]);
  f.pilot.env.platform = "darwin";
  await f.pilot.ask("关闭这个网页");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "key"),
    [["key", "meta+w"]],
  );
  assert.deepEqual(f.messages, ["Done"]);
  assert.equal(f.requests.length, 1);
});
test("a repeated batch after the screen changed still runs", async () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 500,500"),
    batch(3, 'done "ok"'),
  ]);
  f.pilot.env.batchGuard = () => batchGuard();
  let n = 0;
  f.pilot.env.capture.frame = async () => ({
    meta: {},
    images: ["data:image/jpeg;base64," + "img" + ++n],
  });
  await f.pilot.ask("next page");
  assert.equal(f.ctx.events.filter(([name]) => name === "click").length, 2);
  assert.deepEqual(f.messages, ["ok"]);
});
test("nearby clicks in successive batches are treated as a loop when the screen keeps changing", () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const guard = batchGuard();
  const views = [0, 40, 80, 120].map((v) => new Uint8Array(96 * 60).fill(v));
  assert.equal(guard(parse("click 500,500"), "a", views[0]), null);
  assert.deepEqual(guard(parse("click 506,505"), "b", views[1]), {
    replan: true,
    nearby: true,
  });
  assert.deepEqual(guard(parse("click 498,502"), "c", views[2]), {
    pause: true,
    nearby: true,
  });
  // A different target is still allowed while a loop is suspected.
  assert.equal(guard(parse("click 120,80"), "d", views[3]), null);
});
test("the same control clicked inside rewritten multi-step batches is a loop", () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const guard = batchGuard();
  const views = [0, 40, 80].map((v) => new Uint8Array(96 * 60).fill(v));
  assert.equal(
    guard(parse('click 424,307\nhotkey cmd+f\npaste "李佳毅"'), "a", views[0]),
    null,
  );
  assert.deepEqual(
    guard(parse('click 423,307\nhotkey cmd+a\npaste "李佳毅"'), "b", views[1]),
    { replan: true, nearby: true },
  );
  assert.deepEqual(guard(parse("click 420,313\nobserve"), "c", views[2]), {
    pause: true,
    nearby: true,
  });
});
test("a repeated close shortcut is never replayed during bounded recovery", async () => {
  const f = setup([
    batch(1, "hotkey cmd+w"),
    batch(2, "hotkey cmd+w"),
    batch(3, "hotkey cmd+w"),
    batch(4, "hotkey cmd+w"),
  ]);
  f.pilot.env.platform = "darwin";
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("关闭当前页面然后整理另一个标签");
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "key"),
    [["key", "meta+w"]],
  );
  assert.deepEqual(f.messages, []);
  assert(f.pilot.pending);
  assert.deepEqual(f.errors, []);
});
test("a clarification while a read-only answer is in flight keeps the original question", async () => {
  const f = setup([]);
  f.pilot.c.askUser = () => {};
  const started = Promise.withResolvers();
  let sends = 0;
  const answer = {
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "标题" }],
      },
    ],
  };
  f.pilot.wire.send = (base, items, checkpoint, signal) => {
    f.requests.push([items, checkpoint()]);
    if (++sends === 1) {
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(Object.assign(Error("aborted"), { name: "AbortError" })),
          { once: true },
        ),
      );
    }
    return Promise.resolve(answer);
  };
  const first = f.pilot.ask("这篇文章讲了什么？");
  await started.promise;
  f.pilot.pause({ preserveSpeech: true });
  const second = f.pilot.ask("说标题就行");
  await second;
  await first;
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.match(checkpoint.request, /这篇文章讲了什么/);
  assert.match(checkpoint.request, /User clarification: 说标题就行/);
  assert.deepEqual(f.messages, ["标题"]);
  assert.deepEqual(f.errors, []);
});
test("voice interruption can preserve the captured onset frame for the replacement request", async () => {
  const f = setup([batch(1, 'done "ok"')]);
  f.pilot.speechFrame = { meta: { frame: 1 }, images: ["onset-image"] };
  f.pilot.pause({ preserveSpeech: true });
  assert.equal(f.pilot.speechFrame.images[0], "onset-image");
  f.pilot.env.voiceMetrics = { start: 0, end: 1, endpointMs: 1 };
  await f.pilot.ask("打开设置");
  assert.match(JSON.stringify(f.requests[0][1]), /onset-image/);
});
test("an unrelated new task after a finished one starts a fresh goal", async () => {
  const f = setup([batch(1, 'done "ok"'), batch(2, 'done "ok"')]);
  await f.pilot.ask("打开设置");
  const next = "帮我把桌面上的三个文档合并整理成一个新的文件然后保存到下载目录";
  await f.pilot.ask(next);
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.equal(checkpoint.request, next);
  assert.doesNotMatch(checkpoint.request, /打开设置/);
});
test("continuous audio does not keep hesitating; only a fresh onset after a pause holds briefly", async () => {
  const f = setup([]);
  const p = f.pilot;
  const wait = () => new Promise((resolve) => setTimeout(resolve, 5));
  for (let i = 0; i < 20; i++) p.candidate(0.1);
  p.candidate(0.9);
  const first = p.holdUntil;
  assert.ok(first > performance.now());
  assert.equal(p.controls(undefined, {}, undefined).hesitating(), true);
  await wait();
  p.candidate(0.95);
  p.candidate(0.9);
  assert.equal(p.holdUntil, first);
  p.candidate(0.5);
  await wait();
  p.candidate(0.9);
  assert.equal(p.holdUntil, first);
  for (let i = 0; i < 20; i++) p.candidate(0.1);
  await wait();
  p.candidate(0.9);
  assert.ok(p.holdUntil > first);
});

test("a click followed by an address-bar shortcut is split for a fresh observation", async () => {
  const f = setup([
    batch(1, "click 466,397\nhotkey cmd+l\nhotkey cmd+c"),
    batch(2, "hotkey cmd+l\nhotkey cmd+c"),
    batch(3, 'done "copied"'),
  ]);
  f.pilot.env.platform = "darwin";
  await f.pilot.ask("点开第一个回答把链接复制下来");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 3);
  const secondRound = JSON.parse(f.requests[1][0][0].output);
  assert.match(secondRound.screenCheck, /observation boundary/);
  const names = f.ctx.events
    .filter(([name]) => name !== "move")
    .map(([name, value]) => (name === "key" ? "key " + value : name));
  assert.deepEqual(names, ["click", "key meta+l", "key meta+c"]);
  assert.deepEqual(f.messages, ["copied"]);
});

test("an address-bar shortcut in a known non-browser app is rejected before execution", async () => {
  const f = setup([
    batch(1, "hotkey cmd+l\nhotkey cmd+c"),
    batch(2, 'done "skipped"'),
    batch(3, 'done "skipped"'),
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "WeChat";
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("复制当前页面的网址");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert(f.pilot.log.some((row) => /web browser/.test(row?.error || "")));
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("a website open finishes after native tab verification without another model round", async () => {
  const f = setup([
    batch(1, "open_url https://www.xiaohongshu.com"),
    batch(2, 'done "extra"'),
  ]);
  f.pilot.env.platform = "darwin";
  const opened = [];
  f.ctx.openUrl = async (url) => opened.push(url);
  f.pilot.env.foregroundPage = async () =>
    opened.length
      ? { url: opened.at(-1), pid: 44, bundle: "/Applications/Safari.app" }
      : null;
  await f.pilot.ask("打开小红书网页版");
  assert.deepEqual(opened, ["https://www.xiaohongshu.com"]);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.messages, ["Opened · 小红书"]);
  assert.equal(f.pilot.pending, false);
});

test("a continuous multi-open goal keeps running after the first app open", async () => {
  const f = setup([
    batch(1, "open 知乎"),
    batch(2, "open 知乎"),
    batch(3, 'done "three tabs"'),
  ]);
  f.pilot.env.platform = "darwin";
  const opened = [];
  f.ctx.switchApp = async (name, open) => opened.push([name, open]);
  await f.pilot.ask("连续打开知乎");
  assert.deepEqual(opened, [
    ["知乎", true],
    ["知乎", true],
  ]);
  assert.deepEqual(f.messages, ["three tabs"]);
  assert.equal(f.requests.length, 3);
});

test("an explicit stack parks the old goal without a merge question", async () => {
  const f = setup([
    batch(1, 'done "知乎已打开"'),
    batch(2, 'done "原任务已继续"'),
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理小红书收藏";
  f.pilot.harness.beginGoal("整理小红书收藏");
  f.pilot.harness.pauseGoal();
  const asked = [];
  f.pilot.c.askUser = async (value) => {
    asked.push(value);
    return "先做新任务，再回到原任务";
  };
  await f.pilot.ask("打开知乎，先做新任务，再回到原任务");
  assert.equal(asked.length, 0);
  assert.equal(
    f.messages[0],
    "知乎已打开\nEarlier task still paused: 整理小红书收藏 · Say “continue” to resume.",
  );
  assert.equal(f.pilot.goal, "整理小红书收藏");
  assert.equal(f.pilot.pending, true);
  assert.equal(f.pilot.goalState.status, "paused");
  assert.equal(f.pilot.goalStack.length, 0);
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages[1], "原任务已继续");
  assert.equal(f.pilot.pending, false);
});

test("an explicit merge modifies a paused goal without a merge question", async () => {
  const f = setup([batch(1, 'done "已合并处理"')]);
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "整理界面";
  f.pilot.harness.beginGoal("整理界面");
  f.pilot.harness.pauseGoal();
  const asked = [];
  f.pilot.c.askUser = async (value) => {
    asked.push(value);
    return "合并到原任务";
  };
  await f.pilot.ask("打开知乎，合并到原任务");
  assert.equal(asked.length, 0);
  assert.equal(f.pilot.goal, "整理界面\nUser update: 打开知乎，合并到原任务");
  assert.match(
    checkpointContext(f.requests[0][1]).request,
    /整理界面.*打开知乎/s,
  );
  assert.deepEqual(f.messages, ["已合并处理"]);
  assert.equal(f.pilot.pending, false);
});

test("planner checkpoints keep stable task fields ahead of per-frame fields", async () => {
  const f = chatFixture("click 10,10", "inspect", 'done "ok"');
  f.pilot.env.platform = "darwin";
  await f.pilot.ask("打开知乎看新闻");
  assert.equal(f.requests.length, 3);
  const first = f.requests[0][1].content;
  const second = f.requests[1][1].content;
  assert.notEqual(first, second);
  const keys = Object.keys(JSON.parse(first));
  assert.ok(
    keys.indexOf("history") > keys.indexOf("request"),
    "per-frame history must come after the stable task request",
  );
  let shared = 0;
  while (
    shared < first.length &&
    shared < second.length &&
    first[shared] === second[shared]
  )
    shared++;
  assert.ok(
    shared > first.indexOf('"decisionState"'),
    "the task prefix stays identical before the compact per-frame decision state",
  );
});

test("changing drawing receipts or dialogue working context cannot break the task/handbook prefix", (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "WeChat";
  f.pilot.env.screenInk = async () => {};
  let revision = 1;
  f.pilot.env.screenInkState = () => ({ revision });
  const conversation = {
    referenceOnly: true,
    previousTurns: [],
    workingContext: { priorTurn: 1 },
  };
  const checkpoint = f.pilot.checkpointFor(
    "在微信里搜索联系人",
    false,
    { role: "user", content: [] },
    "在微信里搜索联系人",
    { conversation },
  );
  const first = checkpoint()[0].content;
  revision = 2;
  conversation.workingContext.priorTurn = 2;
  const second = checkpoint()[0].content;
  assert.equal(
    first.split(',"screenDrawingState":')[0],
    second.split(',"screenDrawingState":')[0],
  );
  assert.ok(first.indexOf('"request"') < first.indexOf('"screenDrawingState"'));
  assert.ok(
    first.indexOf('"handbook"') < first.indexOf('"screenDrawingState"'),
  );
  assert.equal(JSON.parse(second).screenDrawingState.revision, 2);
  assert.equal(JSON.parse(second).conversation.workingContext.priorTurn, 2);
});

test("software knowledge precedes the changing query without freezing requests or frames", (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "WeChat";
  const checkpoints = ["A", "B"].map((text) =>
    f.pilot.checkpointFor(
      "在微信输入 " + text,
      false,
      {
        role: "user",
        content: [{ type: "input_image", image_url: "frame-" + text }],
      },
      "在微信输入 " + text,
    )(),
  );
  const [a, b] = checkpoints.map((c) => c[0].content);
  assert.equal(a.split(',"runtime":')[0], b.split(',"runtime":')[0]);
  assert(a.indexOf('"handbook"') < a.indexOf('"request"'));
  assert(a.indexOf('"hotkeys"') < a.indexOf('"request"'));
  assert.equal(JSON.parse(b).request, "在微信输入 B");
  assert.equal(checkpoints[1][1].content[0].image_url, "frame-B");
});

test("actual idle prefill and visual task share capability/policy prefixes without a read-only desktop leak", async (t) => {
  const f = setup([batch(1, 'done "ready"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.visualSession = true;
  f.pilot.env.prefill = () => true;
  f.pilot.c.deliverPassage = () => assert.fail("Warmup cannot read or speak");
  let warmed;
  f.pilot.wire.prefill = async (base) => {
    warmed = base;
    return {};
  };
  f.pilot.listen();
  assert((await f.pilot.prefillNow())?.ok);
  await f.pilot.ask("整理当前内容");
  assert.deepEqual(f.errors, []);
  assert.equal(warmed.instructions, f.bases[0].instructions);
  assert.equal(warmed.allowReadPassage, true);
  assert.equal(warmed.allowReadPassage, f.bases[0].allowReadPassage);
  assert.equal(f.pilot.baseFor(true).allowReadPassage, undefined);
  f.pilot.env.call = () => true;
  f.pilot.env.callAssist = () => false;
  assert.equal(f.pilot.baseFor(false).allowReadPassage, undefined);
});

test("whole-task timeout is opt-in; default does not schedule Infinity as a one-ms timer", async (t) => {
  const { options } = require("../app/pilot/session");
  for (const value of [undefined, 0, -1, NaN, Infinity, 181])
    assert.equal(options({ minutes: value }).minutes, 0);
  assert.equal(options({ minutes: 15 }).minutes, 15);
  const timers = [];
  const schedule = setTimeout;
  t.mock.method(global, "setTimeout", (fn, ms, ...args) => {
    timers.push(ms);
    return schedule(fn, ms, ...args);
  });
  const f = setup([batch(1, 'done "ready"')]);
  t.after(() => f.pilot.close());
  await f.pilot.ask("整理当前内容");
  assert.deepEqual(f.errors, []);
  assert(!timers.includes(15 * 60000));
  assert(timers.every(Number.isFinite));
});

test("an explicit task time budget still stops a stalled run without erasing its goal", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.settings.minutes = 1;
  const started = Promise.withResolvers();
  f.pilot.wire.send = async (...args) => {
    started.resolve();
    await new Promise((resolve) =>
      args[3].addEventListener("abort", resolve, { once: true }),
    );
    args[3].throwIfAborted();
  };
  const running = f.pilot.ask("整理当前内容");
  await started.promise;
  t.mock.timers.tick(60000);
  await running;
  assert.deepEqual(f.errors, ["Task time limit reached."]);
  assert(f.pilot.harness.goalCurrent().objective);
});

test("prefill is single-flight and a cancelled noncooperative adapter cannot warm a new mode", async () => {
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.prefill = () => true;
  f.pilot.wire.prefill = () => {
    started.resolve();
    return late.promise;
  };
  f.pilot.listen();
  const pending = f.pilot.prefillNow();
  await started.promise;
  assert.equal(await f.pilot.prefillNow(), null);
  f.pilot.invalidateVisualContext();
  assert.equal(await pending, null);
  late.resolve({ usage: { total_tokens: 1 } });
  await new Promise(setImmediate);
  assert.equal(f.pilot.lastPrefill, null);
  assert.equal(f.pilot.prefillRetryAt, 0);
  f.pilot.close();
});

test("prefill readiness is bounded by mode, route, prompt, display and age", async () => {
  const f = setup([]);
  let revision = 1,
    assist = false;
  f.pilot.env.prefill = () => true;
  f.pilot.env.displayRevision = () => revision;
  f.pilot.env.callAssist = () => assist;
  f.pilot.wire.prefill = async () => ({});
  f.pilot.listen();
  const warm = await f.pilot.prefillNow();
  assert.equal(f.pilot.prefillMatches(warm.digest), true);
  revision++;
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
  revision--;
  assist = true;
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
  assist = false;
  f.pilot.c.preferences = "changed prompt";
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
  await f.pilot.prefillNow();
  f.pilot.c.model = "another-route";
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
  await f.pilot.prefillNow();
  f.pilot.lastPrefill.at -= 30001;
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
  f.pilot.close();
});

test("an in-flight warm cannot publish after an unannounced prompt change", async () => {
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.prefill = () => true;
  f.pilot.wire.prefill = () => {
    started.resolve();
    return late.promise;
  };
  f.pilot.listen();
  const pending = f.pilot.prefillNow();
  await started.promise;
  f.pilot.c.preferences = "new prompt";
  late.resolve({});
  assert.equal(await pending, null);
  assert.equal(f.pilot.lastPrefill, null);
  f.pilot.close();
});

test("owner onset cancels idle capture before it can send a warm request", async () => {
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  let warms = 0;
  f.pilot.env.prefill = () => true;
  f.pilot.env.capture.frame = () => {
    started.resolve();
    return late.promise;
  };
  f.pilot.wire.prefill = async () => {
    warms++;
    return {};
  };
  f.pilot.listen();
  const pending = f.pilot.prefillNow();
  await started.promise;
  f.pilot.speaking();
  assert.equal(await pending, null);
  f.pilot.clearSpeechFrame();
  late.resolve({ images: ["obsolete"], meta: {} });
  await new Promise(setImmediate);
  assert.equal(warms, 0);
  assert.equal(f.pilot.lastPrefill, null);
  f.pilot.close();
});

test("idle prefill reuses distinct semantic samples and never duplicates screenshots", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup([]);
  let sample = null,
    captures = 0,
    warms = 0;
  f.pilot.env.prefill = () => true;
  f.pilot.env.prefillIntervalMs = () => 10;
  f.pilot.env.prefillGapMs = () => 0;
  f.pilot.env.capture.frame = async () => {
    captures++;
    return { images: ["unexpected"] };
  };
  f.pilot.env.screenSemantic = { latestFrame: () => sample };
  f.pilot.wire.prefill = async () => {
    warms++;
    return {};
  };
  f.pilot.listen();
  const step = async () => {
    t.mock.timers.tick(10);
    await new Promise(setImmediate);
  };
  await step();
  sample = { sequence: 1, frame: { images: ["same"], meta: {} } };
  await step();
  await step();
  assert.equal(
    warms,
    0,
    "reading the same cached sample is not a second observation",
  );
  sample = { ...sample, sequence: 2 };
  await step();
  assert.equal(warms, 1);
  assert.equal(captures, 0);
  f.pilot.close();
});

test("prefill deadline releases its lane and backs off without delaying listening", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  let warms = 0;
  f.pilot.env.prefill = () => true;
  f.pilot.env.prefillTimeoutMs = () => 20;
  f.pilot.wire.prefill = () => {
    warms++;
    started.resolve();
    return late.promise;
  };
  f.pilot.listen();
  const pending = f.pilot.prefillNow();
  await started.promise;
  t.mock.timers.tick(20);
  assert.equal(await pending, null);
  assert.equal(f.pilot.prefillRequest, null);
  assert.equal(f.pilot.lastPrefill.ok, false);
  assert.equal(await f.pilot.prefillNow(), null);
  assert.equal(warms, 1);
  late.resolve({});
  await new Promise(setImmediate);
  assert.equal(f.pilot.lastPrefill.ok, false);
  assert.equal(f.pilot.listening, true);
  f.pilot.close();
});

test("pure calls warm only the connection and never idle-capture camera or desktop", async () => {
  const f = setup([]);
  let connections = 0,
    captures = 0,
    warms = 0;
  f.pilot.env.call = () => true;
  f.pilot.env.prefill = () => true;
  f.pilot.wire.warm = () => connections++;
  f.pilot.env.capture.frame = async () => {
    captures++;
    return { images: ["private"] };
  };
  f.pilot.wire.prefill = async () => {
    warms++;
  };
  f.pilot.listen();
  assert.equal(await f.pilot.prefillNow(), null);
  assert.equal(connections, 1);
  assert.equal(captures, 0);
  assert.equal(warms, 0);
  f.pilot.close();
});

test("Pilot requests reuse the explicitly labelled startup timezone snapshot", async () => {
  const clock = require("../app/system-clock");
  const initial = clock.initializeSystemTime(() =>
    Object.freeze({
      observed:
        "application-startup-only; not the current time of later requests",
      utc: "2026-12-24T18:00:00.000Z",
      local: "2026-12-25T02:00:00+08:00",
      timeZone: "Asia/Shanghai",
      utcOffsetMinutes: 480,
    }),
  );
  const f = setup([batch(1, 'done "first"'), batch(2, 'done "second"')]);
  await f.pilot.ask("what is the startup timezone?");
  await f.pilot.ask("repeat that startup timezone");
  assert.deepEqual(f.errors, []);
  for (const [, snapshot] of f.requests)
    assert.deepEqual(checkpointContext(snapshot).startupSystemTime, initial);
  assert.equal(f.requests.length, 2);
  assert.equal(
    clock.initializeSystemTime(() => {
      throw Error("must not refresh");
    }),
    initial,
  );
});

test("camera-only owner can call the overlay tool without gaining desktop controls", async (t) => {
  const output = assistantCall({
    requests: [
      { action: "art", kind: "tree" },
      { action: "art", kind: "letters", text: "AnyDive" },
    ],
  });
  output.output[0].name = "screen_ink";
  const f = setup([output]);
  t.after(() => f.pilot.close());
  f.pilot.env.call = () => true;
  f.pilot.env.callAssist = () => false;
  f.pilot.env.camera = () => false;
  f.pilot.env.speaker = { id: "owner", role: "owner" };
  const drawn = [];
  f.pilot.env.screenInk = (value) => {
    drawn.push(value);
    return "Drawing on screen, one stroke at a time…";
  };
  await f.pilot.ask("做一棵圣诞树装饰，并在上面手写 AnyDive");
  assert.deepEqual(f.errors, []);
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].action, "batch");
  assert.equal(f.bases[0].inkOnly, true);
  assert.equal(f.bases[0].allowInk, true);
  assert.match(f.bases[0].instructions, /screen_ink/);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.messages[0], "Drawing on screen, one stroke at a time…");
});
test("guest, stale turn and malformed drawing calls cannot commit an overlay", async (t) => {
  for (const scenario of [
    "guest",
    "stale",
    "superseded",
    "invalid",
    "desktop-in-call",
  ]) {
    const output = assistantCall({
      requests: [
        { action: "art", kind: scenario === "invalid" ? "unknown" : "tree" },
      ],
    });
    output.output[0].name = "screen_ink";
    const f = setup([
      scenario === "desktop-in-call" ? batch(1, "click 100,100") : output,
    ]);
    t.after(() => f.pilot.close());
    f.pilot.env.call = () => true;
    f.pilot.env.callAssist = () => false;
    f.pilot.env.camera = () => false;
    f.pilot.env.speaker = {
      id: scenario === "guest" ? "visitor" : "owner",
      role: scenario === "guest" ? "guest" : "owner",
    };
    let drawings = 0;
    f.pilot.env.screenInk = () => {
      drawings++;
      return "drawing";
    };
    if (scenario === "stale" || scenario === "superseded") {
      f.pilot.harness.intent("draw a tree", {
        scope: f.pilot.callScope("owner"),
      });
      const send = f.pilot.wire.send;
      f.pilot.wire.send = async (...args) => {
        const result = await send(...args);
        if (scenario === "stale") f.pilot.pause();
        else
          f.pilot.harness.intent("clear drawings", {
            scope: f.pilot.callScope("owner"),
          });
        return result;
      };
    }
    await f.pilot.ask("请在屏幕上添加一棵圣诞树");
    assert.equal(drawings, 0, scenario);
    assert.deepEqual(f.ctx.events, [], scenario);
    if (scenario === "guest") assert.equal(f.bases[0].allowInk, undefined);
  }
});

test("owner gets current overlay state for follow-up lettering, while guests do not", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.env.screenInk = () => {};
  f.pilot.env.screenInkState = () => ({
    revision: 7,
    drawing: false,
    pieces: [{ kind: "tree", complete: true }],
  });
  const read = (actor) =>
    f.pilot.checkpointFor(
      "写上 Merry Christmas",
      true,
      { images: [], meta: {} },
      "",
      { speaker: actor },
    )();
  const owner = JSON.stringify(read({ id: "owner", role: "owner" }));
  assert.match(owner, /screenDrawingState/);
  // Tool policy lives once in the role's system prompt, not in every frame's
  // changing user context. Dynamic overlay state still accompanies the turn.
  assert.doesNotMatch(owner, /ONLY the new item/);
  assert.match(f.pilot.baseFor(true).instructions, /ONLY the new item/);
  assert.match(owner, /complete/);
  const guest = JSON.stringify(read({ id: "guest", role: "guest" }));
  assert.doesNotMatch(guest, /screenDrawingState/);
});

test("failed target focus rejects the keyboard batch instead of typing into AnyDive", async () => {
  const ctx = env();
  ctx.ensureFocus = async () => false;
  await assert.rejects(
    run('type "private message"\npress enter', ctx),
    /Could not focus/,
  );
  assert.deepEqual(ctx.events, []);
});

test("planned scroll requires target focus and checks cancellation again before native dispatch", async () => {
  for (const cancelled of [false, true]) {
    const ctx = env(),
      control = new AbortController(),
      receipt = { completed: 0 };
    ctx.ensureFocus = async () => {
      if (cancelled) control.abort();
      return cancelled;
    };
    await assert.rejects(
      run("scroll 200", ctx, control, receipt),
      cancelled ? { name: "AbortError" } : /No scroll was sent/,
    );
    assert.deepEqual(ctx.events, []);
    assert.equal(receipt.scroll, undefined);
  }
});

test("planned wheel awaits native dispatch and retains uncertain receipt without replay on async error", async () => {
  const ctx = env(),
    order = [],
    receipt = { completed: 0 };
  ctx.ensureFocus = async () => {
    order.push("focus");
    return true;
  };
  ctx.driver.scroll = async (dy, dx, point) => {
    order.push("scroll");
    assert.deepEqual([dy, dx, point], [200, 0, { x: 20, y: 20 }]);
    await Promise.resolve();
    throw Error("Native wheel failed");
  };
  ctx.scrollSent = () =>
    assert.fail("Failed wheel must not be reported dispatched");
  await assert.rejects(
    run("scroll 200", ctx, new AbortController(), receipt),
    /Native wheel failed/,
  );
  assert.deepEqual(order, ["focus", "scroll"]);
  assert.equal(receipt.scroll.state, "uncertain");
  assert.equal(receipt.completed, 0);
});

test("native pre-post wheel rejection is a failed effect, not an unknown or completed page movement", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("scroll down");
  const ctx = env(),
    receipt = { completed: 0 };
  ctx.effects = { ledger: bus.effects, context: { token: bus.goalToken() } };
  let calls = 0;
  ctx.driver.scroll = () => {
    calls++;
    throw Object.assign(Error("Native wheel invalid"), {
      code: "scroll-native-invalid",
    });
  };
  ctx.scrollSent = () =>
    assert.fail("Rejected native input is not a sent scroll");
  await assert.rejects(
    run("scroll 300", ctx, new AbortController(), receipt),
    /Native wheel invalid/,
  );
  assert.equal(calls, 1);
  assert.equal(receipt.completed, 0);
  assert.equal(receipt.scroll.state, "rejected");
  assert.equal(bus.effects.get(receipt.effectIds[0]).state, "failed");
});

test("text-only resident Pilot sends no screenshot, keeps memory and streams TTS without ASR", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "Hello." }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  f.pilot.env.prepare = assert.fail;
  f.pilot.env.capture.select = assert.fail;
  f.pilot.env.capture.frame = assert.fail;
  const spoken = [];
  f.pilot.c.streamReply = (text, token) => {
    spoken.push(["partial", text]);
    assert(!token.signal.aborted);
    return true;
  };
  f.pilot.c.finishReply = (text, token) => {
    spoken.push(["finish", text]);
    assert(!token.signal.aborted);
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    args[7].text("Hello.");
    return send(...args);
  };
  f.pilot.listen();
  f.pilot.speaking();
  assert.equal(f.pilot.speculate("hello"), null);
  await f.pilot.ask("hello");
  assert.equal(f.frames(), 0);
  assert.equal(f.requests.length, 1);
  assert(!JSON.stringify(f.requests).includes("input_image"));
  assert.deepEqual(spoken, [
    ["partial", "Hello."],
    ["finish", "Hello."],
  ]);
  assert.equal(f.pilot.harness.goalCurrent("text:owner").status, "completed");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.work.active.size, 0);
  f.pilot.close();
});

test("a text-only tool response cannot operate the desktop or revive paused actions", async () => {
  const f = setup([batch(1, "click 10,10")]);
  f.pilot.env.visualEnabled = () => false;
  f.pilot.harness.beginGoal("paused desktop task");
  f.pilot.harness.pauseGoal();
  const before = f.pilot.harness.goalCurrent();
  await f.pilot.ask("open the page");
  assert.equal(f.frames(), 0);
  assert.deepEqual(f.ctx.events, []);
  assert.match(f.messages[0], /Turn on Live screen/);
  assert.deepEqual(f.pilot.harness.goalCurrent(), before);
});

test("text-only drawing is still a semantic model tool and never needs a screenshot", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "screen_ink",
          call_id: "ink",
          arguments: JSON.stringify({ requests: [{ action: "clear" }] }),
        },
      ],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const drawn = [];
  f.pilot.env.screenInk = async (request) => {
    drawn.push(request);
    return "cleared";
  };
  await f.pilot.ask("clear the drawing");
  assert.equal(f.frames(), 0);
  assert.equal(drawn[0].action, "clear");
  assert.deepEqual(f.messages, ["cleared"]);
  assert.deepEqual(f.errors, []);
});

test("stale compatibility goals cannot replace the current authoritative goal", () => {
  const f = setup([]);
  f.pilot.harness.beginGoal("current goal");
  const token = f.pilot.harness.goalToken();
  const result = f.pilot.seedGoal("desktop", "obsolete projection", {
    status: "paused",
  });
  assert.equal(result.objective, "current goal");
  assert.deepEqual(f.pilot.harness.goalToken(), token);
});

test("text-only DeepSeek/Qwen transport uses its configured endpoint and offers no desktop tool", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  for (const route of [
    {
      host: "direct",
      base: "https://api.deepseek.com",
      model: "fixture-deepseek",
      name: "DeepSeek",
    },
    {
      host: "qwen",
      base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "fixture-qwen",
      name: "Qwen",
    },
  ]) {
    const requests = [];
    const wire = new DeepSeekTransport(
      "fixture-key",
      async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: { role: "assistant", content: "简短回答。" },
                finish_reason: "stop",
              },
            ],
          }),
          { headers: { "content-type": "application/json" } },
        );
      },
      false,
      undefined,
      route,
    );
    const f = setup([]);
    f.pilot.wire = wire;
    f.pilot.env.visualEnabled = () => false;
    await f.pilot.ask("你好，介绍一下自己");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].body.model, route.model);
    assert(requests[0].url.startsWith(route.base));
    assert(
      !(requests[0].body.tools || []).some(
        (t) => t.function.name === "desktop",
      ),
    );
    assert(!JSON.stringify(requests[0].body).includes("image_url"));
    assert.deepEqual(f.messages, ["简短回答。"]);
    assert.deepEqual(f.errors, []);
    wire.close();
  }
});

test("uncertain repeated input asks the owner and retries only after a fresh capture", async () => {
  for (const reply of [0, 1, 2, "maybe"]) {
    const f = setup([
      batch(1, "press enter"),
      batch(2, "press enter"),
      ...(reply === 0 ? [] : [batch(3, "press enter")]),
      batch(4, 'done "submitted"'),
    ]);
    let inputs = 0;
    f.ctx.driver.press = () => {
      inputs++;
      if (inputs === 1)
        throw Error("native error after input may have been posted");
    };
    await f.pilot.ask("提交一次");
    assert.equal(inputs, 1);
    const original = f.pilot.harness.effects.context()[0];
    assert.equal(original.state, "unknown");
    let prompts = 0,
      questionFrame;
    f.pilot.c.askUser = async (question) => {
      prompts++;
      questionFrame = f.frames();
      assert.match(
        question.question,
        new RegExp(`#${original.id}.*press enter`),
      );
      assert(f.pilot.harness.goalCurrent().pendingQuestion);
      return typeof reply === "number" ? question.options[reply] : reply;
    };
    await f.pilot.ask("继续");
    assert.equal(prompts, 1);
    assert.equal(inputs, reply === 1 ? 2 : 1);
    const effects = f.pilot.harness.effects.context();
    assert.equal(
      effects[0].state,
      reply === 0 ? "verified" : reply === 1 ? "failed" : "unknown",
    );
    if (reply === 0 || reply === 1) {
      assert(f.frames() > questionFrame);
      assert.equal(f.messages.at(-1), "submitted");
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    } else assert.match(f.messages.at(-1), /No repeated input/);
    assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
    assert.equal(f.pilot.harness.work.active.size, 0);
  }
});

test("an uncertain effect confirmation is cancelled with its owning source; late answers cannot reconcile", async () => {
  const f = setup([batch(1, "press enter"), batch(2, "press enter")]);
  f.ctx.driver.press = () => {
    throw Error("native error");
  };
  await f.pilot.ask("提交一次");
  const ready = Promise.withResolvers(),
    answer = Promise.withResolvers();
  f.pilot.c.askUser = async (question) => {
    ready.resolve(question);
    return answer.promise;
  };
  const second = f.pilot.ask("继续");
  const question = await ready.promise;
  f.pilot.harness.invalidateSource("control", "permission closed");
  answer.resolve(question.options[1]);
  await second;
  assert.equal(f.pilot.harness.effects.context()[0].state, "unknown");
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
  assert.equal(f.pilot.harness.work.active.size, 0);
});

test("a confirmed unknown effect retires the stale done draft and continues from fresh evidence", async (t) => {
  const f = setup([
    batch(1, "switch Mail"),
    batch(2, 'done "旧的完成声明"'),
    batch(3, "press tab"),
    batch(4, 'done "已完成"'),
  ]);
  t.after(() => f.pilot.close());
  let switched = 0;
  f.ctx.switchApp = async () => {
    switched++;
    throw Error("native failure");
  };
  let finished = 0;
  f.pilot.c.finishReply = () => finished++;
  let asked = 0,
    confirmedFrame;
  f.pilot.c.askUser = async (question) => {
    asked++;
    confirmedFrame = f.frames();
    assert.match(question.question, /switch/);
    f.pilot.env.foregroundApp = () => "Mail";
    return question.options[0];
  };
  await f.pilot.ask("切到邮件并选中下一项");
  assert.equal(asked, 1);
  assert.equal(switched, 1);
  assert.equal(finished, 0);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.effects.context()[0].state, "verified");
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert(f.frames() > confirmedFrame);
  assert.equal(f.messages.at(-1), "已完成");
  assert(!f.messages.includes("旧的完成声明"));
  assert.equal(
    f.ctx.events.filter(([op, key]) => op === "key" && key === "tab").length,
    1,
  );
});

test("settings restore uses authoritative Goal and discards stale task receipts", () => {
  const f = setup([]);
  const bus = f.pilot.harness;
  bus.beginGoal("旧任务");
  f.pilot.goal = "旧任务";
  f.pilot.pending = true;
  f.pilot.taskMemory = { original: "旧任务" };
  f.pilot.log = [{ frame: 1, commands: "press enter", completed: 1 }];
  const saved = f.pilot.suspendedTask();
  bus.replaceGoal("新任务");
  assert.equal(f.pilot.restoreTask(saved), false);
  assert.equal(f.pilot.goal, "新任务");
  assert.equal(f.pilot.goalState.id, bus.goalCurrent().id);
  assert.deepEqual(f.pilot.log, []);
  assert.equal(f.pilot.taskMemory, undefined);
});

test("a new Mac backend resumes the same task with receipts and switches to WeChat instead of restarting the browser", async (t) => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  const goal = "收集新闻链接，然后发到已确认的群聊";
  bus.beginGoal(goal);
  const before = setup([], { harness: bus, platform: "darwin" });
  before.pilot.goal = goal;
  before.pilot.pending = true;
  before.pilot.evidenceToken = bus.goalToken();
  before.pilot.progress = 3;
  before.pilot.taskMemory = {
    ...require("../app/pilot/task-memory").newTaskMemory(),
    outputJournal: {
      owner: bus.goalToken(),
      serial: 1,
      rows: [
        {
          id: 1,
          purpose: "answer",
          text: "https://example.test/news",
          state: "delivered",
          channel: "text",
        },
      ],
    },
  };
  before.pilot.log = [
    {
      frame: 1,
      commands: 'hotkey cmd+l\ntype "https://example.test/news"\npress enter',
      completed: 3,
    },
  ];
  const saved = before.pilot.suspendedTask(true);
  before.pilot.close();
  assert.equal(bus.goalCurrent().status, "paused");

  const f = setup([batch(2, "switch 微信"), batch(3, 'done "已切到微信。"')], {
    harness: bus,
    platform: "darwin",
  });
  t.after(() => f.pilot.close());
  let foreground = "Microsoft Edge";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => foreground;
  const switched = [];
  f.ctx.switchApp = async (name) => {
    switched.push(name);
    foreground = "WeChat";
  };
  assert.equal(f.pilot.restoreTask(saved), true);
  assert.equal(f.pilot.session, undefined);
  assert.equal(f.pilot.progress, 3);
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(switched, ["微信"]);
  assert.deepEqual(f.ctx.events, []);
  const sent = checkpointContext(f.requests[0][1]);
  assert.equal(sent.request, goal);
  assert.equal(sent.history[0].completed, 3);
  assert.equal(
    sent.outputProgress.outputs[0].text,
    "https://example.test/news",
  );
  assert(
    f.frames() > 0,
    "resume captures fresh evidence, not an old screenshot",
  );
});

test("local parked snapshots cannot resurrect a Goal without an authoritative stack", () => {
  const f = setup([]);
  f.pilot.harness.beginGoal("当前任务");
  f.pilot.goalStack = [{ goal: "旧任务", goalState: { id: 999 } }];
  assert.equal(f.pilot.popGoal(), null);
  assert.equal(f.pilot.harness.goalCurrent().objective, "当前任务");
});

test("returning from a call projects desktop changes instead of restoring its stale local copy", () => {
  const f = setup([]);
  const bus = f.pilot.harness;
  bus.beginGoal("旧桌面任务");
  f.pilot.goal = "旧桌面任务";
  f.pilot.log = [{ commands: "press enter" }];
  f.pilot.beginConversationScope(f.pilot.callSpeaker());
  bus.replaceGoal("新的桌面任务");
  f.pilot.endConversationScope();
  assert.equal(f.pilot.goal, "新的桌面任务");
  assert.equal(f.pilot.goalState.id, bus.goalCurrent().id);
  assert.deepEqual(f.pilot.log, []);
});

test("action receipts project a bounded unverified plan, never a fabricated success", async () => {
  const f = setup([batch(1, 'type "draft"'), batch(2, 'done "ok"')]);
  await f.pilot.ask("输入 draft");
  const plan = f.pilot.harness.goalCurrent().plan;
  assert(plan.steps.some((row) => /type/.test(row.text)));
  assert(plan.steps.every((row) => row.status === "dispatched-unverified"));
});

test("caption text streams across multiple partials with TTS off and no microphone", async () => {
  const f = setup([]),
    parts = [],
    finished = [];
  f.pilot.env.visualEnabled = () => false;
  f.pilot.c.streamText = (text) => parts.push(text);
  f.pilot.c.finishText = (text) => finished.push(text);
  f.pilot.c.streamReply = () => false;
  f.pilot.wire.send = async (...args) => {
    args[7].text("第一句。");
    args[7].text("第一句。第二句。");
    return {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "第一句。第二句。" }],
        },
      ],
    };
  };
  await f.pilot.ask("只用文字回答");
  assert.deepEqual(parts, ["第一句。", "第一句。第二句。"]);
  assert.deepEqual(finished, ["第一句。第二句。"]);
  assert.equal(f.frames(), 0);
});

test("post-tool answers receive a new stream token so cancelled prose cannot mute the next response", async () => {
  const f = setup([]),
    chunks = [],
    cancelled = [],
    finished = [];
  let rounds = 0;
  f.pilot.c.streamReply = (text, token) => {
    chunks.push({ text, token });
    return true;
  };
  f.pilot.c.cancelReply = (token) => cancelled.push(token);
  f.pilot.c.finishReply = (text, token) => finished.push({ text, token });
  f.pilot.wire.send = async (...args) => {
    rounds++;
    args[7].text(rounds === 1 ? "我先检查。" : "这是检查结果。");
    if (rounds === 1) {
      args[7].tool();
      return batch(1, "inspect");
    }
    return {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "这是检查结果。" }],
        },
      ],
    };
  };
  await f.pilot.ask("检查一下");
  assert.equal(chunks.length, 2);
  assert.notEqual(chunks[0].token, chunks[1].token);
  assert(cancelled.includes(chunks[0].token));
  assert.equal(finished[0].token, chunks[1].token);
  assert(!cancelled.includes(chunks[1].token));
});

test("checkpoints cannot let a stale compatibility question overwrite authoritative task identity", () => {
  const f = setup([]);
  const bus = f.pilot.harness;
  bus.beginGoal("authoritative draft");
  bus.rememberGoal("never send", { kind: "constraint" });
  const detached = f.pilot.goalState.snapshot();
  detached.objective = "obsolete";
  detached.revision = 999;
  detached.pendingQuestion = { text: "obsolete question" };
  assert.equal(Reflect.set(f.pilot.goalState, "revision", 999), false);
  assert.equal(typeof f.pilot.goalState.restore, "undefined");
  const snapshot = checkpointContext(
    f.pilot.checkpointFor("continue", false, {})(),
  );
  assert.equal(snapshot.goal.objective, "authoritative draft");
  assert.equal(snapshot.goal.revision, bus.goalCurrent().revision);
  assert.deepEqual(snapshot.goal.constraints, ["never send"]);
  assert.equal(snapshot.goal.pendingQuestion, undefined);
});

test("assistant settings preserve the actual paused bus Goal and invalidate its old screen view", async () => {
  const f = setup([
    assistantCall(
      { action: "reply_voice", enabled: false, target: "" },
      "voice",
    ),
  ]);
  f.pilot.env.platform = "darwin";
  f.pilot.env.visualSession = true;
  f.pilot.env.assistantControl = async (_, signal) => {
    assert(!signal.aborted);
    return "muted";
  };
  const bus = f.pilot.harness;
  bus.beginGoal("prepare draft");
  bus.rememberGoal("never send", { kind: "constraint" });
  bus.pauseGoal();
  const before = bus.goalCurrent();
  f.pilot.goal = before.objective;
  f.pilot.pending = true;
  f.pilot.session = new (require("../app/pilot/visual-session").VisualSession)(
    before.objective,
  );
  f.pilot.session.click = [100, 100];
  f.pilot.workingMemory.start(before.objective);
  bus.intent("mute future narration");
  await f.pilot.ask("以后只显示文字，不要读出来");
  assert.deepEqual(f.errors, []);
  assert.equal(bus.goalCurrent().id, before.id);
  assert.equal(bus.goalCurrent().objective, before.objective);
  assert.equal(bus.goalCurrent().status, "paused");
  assert.deepEqual(bus.goalCurrent().constraints, ["never send"]);
  assert.equal(f.pilot.goal, bus.goalCurrent().objective);
  assert.equal(f.pilot.goalState.revision, bus.goalCurrent().revision);
  assert.equal(f.pilot.session.click, undefined);
});

test("text-only owner can change assistant settings without screen tools, while guest cannot", async () => {
  for (const owner of [true, false]) {
    const f = setup([
      assistantCall(
        { action: "reply_voice", enabled: true, target: "" },
        "voice",
      ),
    ]);
    f.pilot.env.visualEnabled = () => false;
    f.pilot.env.speaker = {
      id: owner ? "owner" : "guest",
      role: owner ? "owner" : "guest",
    };
    let changes = 0;
    f.pilot.env.assistantControl = async (_, signal) => {
      assert(signal);
      changes++;
      return "voice on";
    };
    await f.pilot.ask("请以后朗读你的回答");
    assert.equal(f.frames(), 0);
    assert.equal(f.ctx.events.length, 0);
    assert.equal(changes, owner ? 1 : 0);
    assert.equal(f.bases[0].allowAssistant, owner ? true : undefined);
    if (owner) {
      assert.equal(f.bases[0].localOnly, true);
      assert.deepEqual(f.errors, []);
    } else assert.match(f.errors[0], /unavailable/);
  }
});

test("Qwen text-only transport offers assistant settings but never desktop or screenshot tools", async () => {
  const { DeepSeekTransport } = require("../app/deepseek");
  const requests = [];
  const wire = new DeepSeekTransport(
    "fixture-key",
    async (url, options) => {
      requests.push(JSON.parse(options.body));
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "a",
                    type: "function",
                    function: {
                      name: "assistant",
                      arguments: JSON.stringify({
                        action: "reply_voice",
                        enabled: true,
                        target: "",
                      }),
                    },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
        { headers: { "content-type": "application/json" } },
      );
    },
    false,
    undefined,
    {
      host: "qwen",
      base: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      model: "fixture-qwen",
    },
  );
  const f = setup([]);
  f.pilot.wire = wire;
  f.pilot.env.visualEnabled = () => false;
  let changed = false;
  f.pilot.env.assistantControl = async (_, signal) => {
    signal.throwIfAborted();
    changed = true;
    return "voice on";
  };
  await f.pilot.ask("以后请读出回答");
  assert.deepEqual(f.errors, []);
  assert(changed);
  assert.deepEqual(
    requests[0].tools.map((t) => t.function.name),
    ["assistant"],
  );
  assert.equal(f.frames(), 0);
  assert.deepEqual(f.ctx.events, []);
});

test("local owner intent supersession aborts an old desktop planner even without another Pilot ask", async () => {
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const bus = f.pilot.harness;
  bus.intent("open browser");
  let signal;
  f.pilot.wire.send = async (_, __, ___, current) => {
    signal = current;
    started.resolve();
    return late.promise;
  };
  const pending = f.pilot.ask("open browser");
  await started.promise;
  bus.intent("draw a tree");
  assert(signal.aborted);
  late.resolve(batch(1, "click 100,200"));
  await pending;
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
  assert.equal(bus.goalCurrent().status, "paused");
});

test("guest/camera intent does not invalidate an unrelated desktop planner", async () => {
  const f = setup([]),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  const bus = f.pilot.harness;
  const owner = bus.intent("read screen");
  let signal;
  f.pilot.wire.send = async (_, __, ___, current) => {
    signal = current;
    started.resolve();
    return late.promise;
  };
  const pending = f.pilot.ask("read screen");
  await started.promise;
  bus.intent("hello", { scope: "call:0:guest" });
  assert(!signal.aborted);
  assert(bus.isCurrent(owner.revision, "desktop"));
  late.resolve(batch(1, 'done "read"'));
  await pending;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["read"]);
});

for (const visual of [true, false]) {
  test(`a cancelled ${visual ? "visual" : "text"} admission cannot pause or replace a live Goal`, async () => {
    const f = setup([]);
    f.pilot.env.visualEnabled = () => visual;
    const scope = visual ? "desktop" : "text:owner";
    const bus = f.pilot.harness;
    bus.beginGoal("keep existing task", { scope });
    const before = bus.goalCurrent(scope);
    bus.intent("obsolete request", { scope }).controller.abort("cancelled");
    await f.pilot.ask("obsolete request");
    assert.deepEqual(bus.goalCurrent(scope), before);
    assert.equal(f.frames(), 0);
    assert.equal(f.requests.length, 0);
    assert.equal(f.pilot.run, undefined);
    assert.deepEqual(f.errors, []);
  });

  test(
    `${visual ? "visual" : "text"} memory restoration yields immediately to a new scoped intent without changing its Goal`,
    { timeout: 1500 },
    async () => {
      const f = setup([]);
      f.pilot.env.visualEnabled = () => visual;
      const scope = visual ? "desktop" : "text:owner";
      const bus = f.pilot.harness;
      const memory = new (require("../app/pilot/conversation").Conversation)({
        harness: bus,
      });
      const ready = Promise.withResolvers();
      memory.ready = ready.promise;
      f.pilot.dialogue = memory;
      bus.intent("old input", { scope });
      const pending = f.pilot.ask("old input");
      bus.intent("new input", { scope });
      bus.beginGoal("new task", { scope });
      const before = bus.goalCurrent(scope);
      await pending;
      assert.deepEqual(bus.goalCurrent(scope), before);
      assert.equal(f.pilot.run, null);
      assert.equal(f.requests.length, 0);
      assert.deepEqual(memory.turns, []);
      assert.deepEqual(f.errors, []);
      ready.resolve();
      memory.clear();
    },
  );

  test(`${visual ? "visual" : "text"} model ink keeps its captured token when a guest becomes the global latest intent`, async () => {
    const f = setup([]);
    f.pilot.env.visualEnabled = () => visual;
    const scope = visual ? "desktop" : "text:owner";
    const bus = f.pilot.harness;
    const intent = bus.intent("clear my drawing", { scope });
    const token = Object.freeze({ revision: intent.revision, scope });
    f.pilot.env.screenInkToken = (captured) => {
      assert.equal(captured, intent);
      return token;
    };
    let applied = false;
    f.pilot.env.screenInk = async (_, signal, captured) => {
      assert(!signal.aborted);
      assert.equal(captured, token);
      applied = true;
      return "cleared";
    };
    f.pilot.wire.send = async () => {
      bus.intent("hello", { scope: "call:0:guest" });
      return {
        status: "completed",
        output: [
          {
            type: "function_call",
            name: "screen_ink",
            call_id: "ink",
            arguments: JSON.stringify({ requests: [{ action: "clear" }] }),
          },
        ],
      };
    };
    await f.pilot.ask("clear my drawing");
    assert.equal(applied, true);
    assert.deepEqual(f.errors, []);
  });
}

test("text-only assistant settings preserve an unanswered scoped question rather than completing it", async () => {
  const f = setup([
    assistantCall(
      { action: "reply_voice", enabled: false, target: "" },
      "voice",
    ),
  ]);
  f.pilot.env.visualEnabled = () => false;
  const scope = "text:owner",
    bus = f.pilot.harness;
  bus.beginGoal("prepare an outline", { scope });
  bus.setGoalQuestion("Which audience?", { scope });
  const before = bus.goalCurrent(scope);
  bus.intent("disable narration", { scope });
  f.pilot.env.assistantControl = async () => "narration off";
  await f.pilot.ask("以后不要朗读");
  const after = bus.goalCurrent(scope);
  assert.equal(after.id, before.id);
  assert.equal(after.objective, before.objective);
  assert.deepEqual(after.pendingQuestion, before.pendingQuestion);
  assert.equal(after.status, "paused");
  assert(after.revision > before.revision);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, ["narration off"]);
  assert.equal(bus.work.active.size, 0);
});

for (const visual of [true, false]) {
  test(`${visual ? "visual" : "text"} planner admission failure cleans its run but not unrelated work`, async () => {
    const { WorkRegistry } = require("../app/harness/work-context");
    const f = setup([]);
    f.pilot.env.visualEnabled = () => visual;
    const bus = f.pilot.harness;
    bus.work = new WorkRegistry(bus, { maxActive: 1 });
    const observer = bus.beginWork({ token: null });
    await f.pilot.ask("read this page");
    assert.equal(f.pilot.run, null);
    assert.match(f.errors[0], /Too many active/);
    assert.equal(f.requests.length, 0);
    assert(observer.current());
    assert.equal(
      bus.goalCurrent(visual ? "desktop" : "text:owner").status,
      "paused",
    );
    observer.close();
  });

  test(`${visual ? "visual" : "text"} memory-load failure leaves no phantom run or new Goal`, async () => {
    const f = setup([]);
    f.pilot.env.visualEnabled = () => visual;
    f.pilot.dialogue = {
      ready: Promise.reject(Error("restore unavailable")),
      cancelBackground() {},
    };
    await f.pilot.ask("read this page");
    assert.equal(f.pilot.run, null);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.errors, ["restore unavailable"]);
    assert.equal(
      f.pilot.harness.goalCurrent(visual ? "desktop" : "text:owner"),
      null,
    );
  });
}

for (const answer of ["学生", "好", "不是", "company directors"]) {
  test(`text answer ${answer} belongs to the exact pending question and retains Goal provenance`, async () => {
    const f = setup([
      {
        status: "completed",
        output: [{ type: "message", content: [{ text: "已整理好。" }] }],
      },
    ]);
    f.pilot.env.visualEnabled = () => false;
    const bus = f.pilot.harness,
      scope = "text:owner";
    bus.beginGoal("prepare an outline", { scope });
    bus.setGoalQuestion("Which audience?", { scope });
    bus.pauseGoal("question", { scope });
    const before = bus.goalCurrent(scope);
    bus.intent(answer, { scope });
    await f.pilot.ask(answer);
    const after = bus.goalCurrent(scope);
    assert.equal(after.id, before.id);
    assert.equal(after.objective, before.objective);
    assert.equal(after.status, "completed");
    assert.equal(after.pendingQuestion, null);
    assert.equal(after.updates.at(-1).text, answer);
    const ctx = JSON.parse(f.requests[0][1][0].content);
    assert.equal(ctx.answeredQuestion.id, before.pendingQuestion.id);
    assert.equal(ctx.answeredQuestion.answer, answer);
    assert.equal(f.pilot.memory.turns.at(-1).goal.goalId, before.id);
    assert.equal(f.pilot.memory.turns.at(-1).speakerIdentity.id, "owner");
    assert.equal(bus.work.active.size, 0);
    assert.deepEqual(f.errors, []);
    f.pilot.close();
  });
}

test("a new text task replaces an unanswered goal, instead of masquerading as its answer", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "春风送暖。" }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness,
    scope = "text:owner";
  bus.beginGoal("prepare an outline", { scope });
  bus.setGoalQuestion("Which audience?", { scope });
  const before = bus.goalCurrent(scope);
  bus.intent("帮我写一首诗", { scope });
  await f.pilot.ask("帮我写一首诗");
  const after = bus.goalCurrent(scope);
  assert.notEqual(after.id, before.id);
  assert.equal(after.objective, "帮我写一首诗");
  assert.equal(bus.goal(before.id).status, "superseded");
  assert(!JSON.stringify(f.requests[0]).includes("answeredQuestion"));
  assert.deepEqual(f.errors, []);
  f.pilot.close();
});

test("a conversational aside preserves the original text question paused at a newer revision", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "今天是周六。" }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness,
    scope = "text:owner";
  bus.beginGoal("prepare an outline", { scope });
  bus.setGoalQuestion("Which audience?", { scope });
  const before = bus.goalCurrent(scope);
  bus.intent("今天是什么日子", { scope });
  await f.pilot.ask("今天是什么日子");
  const after = bus.goalCurrent(scope);
  assert.equal(after.id, before.id);
  assert(after.revision > before.revision);
  assert.equal(after.status, "paused");
  assert.deepEqual(after.pendingQuestion, before.pendingQuestion);
  assert.deepEqual(f.errors, []);
  f.pilot.close();
});

test("text tasks support explicit stack, restore paused, and fresh continuation without reviving action queues", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "诗写好了。" }] }],
    },
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "大纲整理好了。" }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness,
    scope = "text:owner";
  bus.beginGoal("prepare an outline", { scope });
  const before = bus.goalCurrent(scope);
  const text = "先做这个再回原任务，帮我写一首诗";
  bus.intent(text, { scope });
  await f.pilot.ask(text);
  const restored = bus.goalCurrent(scope);
  assert.equal(restored.id, before.id);
  assert.equal(restored.status, "paused");
  assert.equal(bus.goalStack(scope).length, 0);
  assert.equal(f.requests.length, 1);
  bus.intent("继续", { scope });
  await f.pilot.ask("继续");
  assert.equal(bus.goalCurrent(scope).id, before.id);
  assert.equal(bus.goalCurrent(scope).status, "completed");
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
  f.pilot.close();
});

test("text correction refines its Goal, while pause/cancel need no model request and cannot affect the desktop scope", async () => {
  const f = setup([
    {
      status: "completed",
      output: [
        { type: "message", content: [{ text: "已改成给学生看的版本。" }] },
      ],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness,
    scope = "text:owner";
  bus.beginGoal("desktop work");
  const desktop = bus.goalCurrent();
  bus.beginGoal("prepare an outline", { scope });
  bus.pauseGoal("user", { scope });
  const old = bus.goalCurrent(scope);
  bus.intent("改成给学生看的版本", { scope });
  await f.pilot.ask("改成给学生看的版本");
  assert.equal(bus.goalCurrent(scope).id, old.id);
  assert(bus.goalCurrent(scope).objective.includes("User update:"));
  bus.beginGoal("write a story", { scope });
  bus.intent("pause", { scope });
  await f.pilot.ask("pause");
  assert.equal(bus.goalCurrent(scope).status, "paused");
  bus.intent("取消", { scope });
  await f.pilot.ask("取消");
  assert.equal(bus.goalCurrent(scope).status, "cancelled");
  assert.equal(f.requests.length, 1);
  assert.deepEqual(bus.goalCurrent(), desktop);
  assert.deepEqual(f.errors, []);
  f.pilot.close();
});

test("dangling clauses/fillers cannot consume a pending text question or start a model turn", async () => {
  const f = setup([]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness,
    scope = "text:owner";
  bus.beginGoal("prepare an outline", { scope });
  bus.setGoalQuestion("Which audience?", { scope });
  const before = bus.goalCurrent(scope);
  for (const text of ["然后我们", "把", "嗯", "我想"]) {
    bus.intent(text, { scope });
    await f.pilot.ask(text);
  }
  assert.deepEqual(bus.goalCurrent(scope), before);
  assert.equal(f.requests.length, 0);
  f.pilot.close();
});

test("a text clarification question pauses only its own goal and still finishes the spoken/text stream", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "你希望给谁看？" }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const finished = [];
  f.pilot.c.finishText = (text, token) => {
    assert(!token.signal.aborted);
    finished.push(text);
  };
  await f.pilot.ask("帮我写一个提纲");
  const goal = f.pilot.harness.goalCurrent("text:owner");
  assert.equal(goal.status, "paused");
  assert.equal(goal.pendingQuestion.text, "你希望给谁看？");
  assert.deepEqual(finished, ["你希望给谁看？"]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.work.active.size, 0);
  f.pilot.close();
});

test("a guest's short text cannot consume an owner's pending question through the old run speaker", async () => {
  const f = setup([]);
  f.pilot.env.visualEnabled = () => false;
  const bus = f.pilot.harness;
  bus.beginGoal("owner outline", { scope: "text:owner" });
  bus.setGoalQuestion("Which audience?", { scope: "text:owner" });
  f.pilot.run = Object.assign(new AbortController(), {
    speaker: { id: "owner", role: "owner" },
  });
  f.pilot.env.speaker = { id: "guest-2", role: "guest" };
  const before = bus.goalCurrent("text:owner");
  await f.pilot.ask("学生");
  assert.deepEqual(bus.goalCurrent("text:owner"), before);
  assert.equal(bus.goalCurrent("text:guest-2"), null);
  assert.equal(f.requests.length, 0);
  f.pilot.close();
});

test("call return preserves same-goal evidence but never the old executable screen view", () => {
  const f = setup([]);
  const bus = f.pilot.harness;
  bus.beginGoal("draft only");
  bus.pauseGoal();
  f.pilot.evidenceToken = bus.goalToken();
  f.pilot.goal = "draft only";
  f.pilot.pending = true;
  f.pilot.log = [{ frame: 1, completed: 1 }];
  f.pilot.clarification = { answer: "April" };
  f.pilot.session = { click: [10, 20] };
  f.pilot.beginConversationScope(f.pilot.callSpeaker());
  assert.equal(f.pilot.session, undefined);
  f.pilot.endConversationScope();
  assert.deepEqual(f.pilot.log, [{ frame: 1, completed: 1 }]);
  assert.equal(f.pilot.clarification.answer, "April");
  assert.equal(f.pilot.goalState.status, "paused");
  assert.equal(f.pilot.session, undefined);
});

test("same wording does not let an old call receipt attach to a replaced or revised Goal", () => {
  for (const operation of ["replace", "update", "reset"]) {
    const f = setup([]);
    const bus = f.pilot.harness;
    bus.beginGoal("draft only");
    bus.pauseGoal();
    f.pilot.evidenceToken = bus.goalToken();
    f.pilot.goal = "draft only";
    f.pilot.pending = true;
    f.pilot.log = [{ commands: "press enter", completed: 1 }];
    f.pilot.clarification = { answer: "April" };
    f.pilot.taskMemory = { choices: ["April"] };
    f.pilot.beginConversationScope(f.pilot.callSpeaker());
    if (operation === "replace") bus.replaceGoal("draft only");
    if (operation === "update")
      bus.updateGoal("never submit", { objective: "draft only" });
    if (operation === "reset") bus.reset();
    f.pilot.endConversationScope();
    assert.deepEqual(f.pilot.log, [], operation);
    assert.equal(f.pilot.clarification, null, operation);
    assert.equal(f.pilot.taskMemory, undefined, operation);
    assert.equal(
      f.pilot.goalState.status,
      bus.goalCurrent()?.status || "idle",
      operation,
    );
    assert.equal(f.pilot.goal, bus.goalCurrent()?.objective || "", operation);
  }
});

test("settings snapshot keeps its evidence token rather than adopting a newer same-text Goal", () => {
  const f = setup([]);
  const bus = f.pilot.harness;
  bus.beginGoal("draft only");
  f.pilot.evidenceToken = bus.goalToken();
  f.pilot.goal = "draft only";
  f.pilot.pending = true;
  f.pilot.log = [{ frame: 1, completed: 1 }];
  bus.replaceGoal("draft only");
  const saved = f.pilot.suspendedTask();
  assert.notEqual(saved.goalToken.goalId, bus.goalCurrent().id);
  assert.equal(f.pilot.restoreTask(saved), false);
  assert.deepEqual(f.pilot.log, []);
  assert.equal(f.pilot.goalState.id, bus.goalCurrent().id);
});

test("settings receipt snapshots without a provenance token cannot restore task caches", () => {
  const f = setup([]);
  f.pilot.harness.beginGoal("draft only");
  const restored = f.pilot.restoreTask({
    goal: "draft only",
    pending: true,
    log: [{ commands: "press enter", completed: 1 }],
    clarification: { answer: "send" },
  });
  assert.equal(restored, false);
  assert.deepEqual(f.pilot.log, []);
  assert.equal(f.pilot.clarification, null);
});

test("native acceptance and stale pre-action frame names cannot fabricate an app launch", async () => {
  const f = setup([
    batch(1, "open Calculator"),
    batch(2, 'done "Opened Calculator"'),
  ]);
  f.pilot.env.platform = "darwin";
  let opens = 0;
  f.ctx.switchApp = async () => {
    opens++;
  };
  f.pilot.env.capture.frame = async () => ({
    meta: { app: "Calculator" },
    images: ["before"],
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开 Calculator");
  assert.equal(opens, 1);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.effects.context()[0].state, "dispatched");
});

test("model-only done cannot complete a known app goal without native foreground evidence", async () => {
  const f = setup([batch(1, 'done "Opened Calculator"')]);
  f.pilot.env.app = () => "Calculator";
  const streamed = [];
  f.pilot.c.streamText = (text) => streamed.push(text);
  f.pilot.c.streamReply = (text) => {
    streamed.push(text);
    return true;
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    args[7].text("Opened Calculator");
    return send(...args);
  };
  f.pilot.env.capture.frame = async () => ({
    meta: { app: "Calculator" },
    images: ["cached"],
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("open Calculator");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.deepEqual(f.messages, []);
  assert.deepEqual(
    streamed,
    [],
    "unverified success must not be streamed before final gating",
  );
  assert.deepEqual(f.ctx.events, []);
});

test("a known app already in the foreground completes without extra model or native input", async () => {
  const f = setup([]);
  f.pilot.env.foregroundApp = () => "Calculator";
  await f.pilot.ask("open Calculator");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.deepEqual(f.messages, ["Opened · Calculator"]);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.requests.length, 0);
});

test("foreground probes cannot verify effects after their control source or Goal changes", () => {
  for (const change of ["source", "goal"]) {
    const f = setup([]),
      bus = f.pilot.harness;
    bus.beginGoal("open Mail");
    const work = bus.beginWork({
      kind: "planner",
      authority: "control",
      sources: ["control"],
    });
    f.pilot.run = { work };
    const step = { action: "open", text: "Mail" };
    const id = bus.effects.prepare(step, { token: work.token });
    bus.effects.transition(id, "dispatched");
    // Construct the controls before installing the invalidating adapter:
    // controls also reads the foreground to label the receipt context.
    const controls = f.pilot.controls();
    f.pilot.env.foregroundApp = () => {
      if (change === "source") bus.invalidateSource("control");
      else bus.replaceGoal("open another app");
      return "Mail";
    };
    assert.throws(
      () => controls.verifyEffect(step, id),
      (error) => work.signal.aborted && error === work.signal.reason,
    );
    assert.equal(bus.effects.get(id).state, "dispatched");
    work.close();
    f.pilot.run = null;
    f.pilot.close();
  }
});

test("a delayed foreground observation verifies the original effect without repeating the launch", async () => {
  const f = setup([
    batch(1, "open Calculator"),
    batch(2, 'done "should not be needed"'),
  ]);
  f.pilot.env.platform = "darwin";
  let app = "Notes",
    launched = false;
  const capture = f.pilot.env.capture.frame;
  f.pilot.env.capture.frame = async (...args) => {
    if (launched) app = "Calculator";
    return capture(...args);
  };
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  let opens = 0;
  f.ctx.switchApp = async () => {
    opens++;
    launched = true;
  };
  await f.pilot.ask("打开 Calculator");
  assert.equal(opens, 1);
  assert.equal(
    f.requests.length,
    1,
    "no extra planner request for deterministic verification",
  );
  assert.deepEqual(f.messages, ["Opened · Calculator"]);
  assert.equal(f.pilot.harness.effects.context()[0].state, "verified");
});

test("a completed input cancelled during its settle becomes unknown and cannot be replayed", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const { UncertainEffect } = require("../app/harness/effect-ledger");
  const bus = new HarnessBus();
  bus.beginGoal("send once");
  const token = bus.goalToken();
  const ctx = env(),
    control = new AbortController();
  ctx.effects = { ledger: bus.effects, context: { token } };
  ctx.driver.press = () => setImmediate(() => control.abort());
  const receipt = { completed: 0 };
  await assert.rejects(run("press enter", ctx, control, receipt), {
    name: "AbortError",
  });
  assert.equal(receipt.completed, 1);
  assert.equal(receipt.effects[0].state, "unknown");
  assert.equal(bus.completeGoal("done"), null);
  assert.throws(
    () => bus.effects.prepare({ action: "press", text: "enter" }, { token }),
    UncertainEffect,
  );
});

test("a cancelled streamed suffix does not relabel another invocation's effects", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("edit");
  const token = bus.goalToken(),
    ctx = env();
  ctx.effects = { ledger: bus.effects, context: { token } };
  const receipt = { completed: 0 };
  await run("press tab", ctx, new AbortController(), receipt);
  const prior = receipt.effectIds[0];
  const control = new AbortController();
  ctx.driver.press = () => setImmediate(() => control.abort());
  await assert.rejects(run("press enter", ctx, control, receipt), {
    name: "AbortError",
  });
  assert.equal(bus.effects.get(prior).state, "dispatched");
  assert.equal(receipt.effects.at(-1).state, "unknown");
  assert.equal(receipt.completed, 2);
});

test("later cancellation preserves a verified app effect in the same invocation", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const { reconcileForeground } = require("../app/pilot/effect-observation");
  const bus = new HarnessBus();
  bus.beginGoal("open Mail then send once");
  const token = bus.goalToken(),
    ctx = env(),
    control = new AbortController();
  ctx.effects = { ledger: bus.effects, context: { token } };
  ctx.switchApp = async () => {};
  ctx.verifyEffect = (step, id) => {
    if (step.action === "open") reconcileForeground(bus, token, "Mail", [id]);
  };
  ctx.driver.press = () => setImmediate(() => control.abort());
  const receipt = { completed: 0 };
  await assert.rejects(run("open Mail\npress enter", ctx, control, receipt), {
    name: "AbortError",
  });
  assert.equal(receipt.completed, 2);
  assert.deepEqual(
    receipt.effects.map((row) => row.state),
    ["verified", "unknown"],
  );
});

test("exact effect receipts survive more than the model-context window", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("test receipts");
  const token = bus.goalToken(),
    ctx = env();
  ctx.effects = { ledger: bus.effects, context: { token } };
  ctx.driver.press = () => {
    for (let i = 0; i < 30; i++)
      bus.effects.prepare({ action: "scroll", dy: i }, { token });
  };
  const receipt = await run("press tab", ctx);
  assert(!bus.effects.context().some((row) => row.id === receipt.effectIds[0]));
  assert.equal(receipt.effects.length, 1);
  assert.equal(receipt.effects[0].id, receipt.effectIds[0]);
});

test("control revocation during settle retains uncertainty even without an aborted signal", async () => {
  const { HarnessBus } = require("../app/harness/bus");
  const bus = new HarnessBus();
  bus.beginGoal("send once");
  const ctx = env(),
    control = new AbortController();
  ctx.effects = { ledger: bus.effects, context: { token: bus.goalToken() } };
  let revoked = false;
  ctx.driver.press = () =>
    setImmediate(() => {
      revoked = true;
    });
  ctx.checkWork = () => {
    if (revoked) throw Error("Control revoked");
  };
  const receipt = { completed: 0 };
  await assert.rejects(
    run("press enter", ctx, control, receipt),
    /Control revoked/,
  );
  assert.equal(control.signal.aborted, false);
  assert.equal(receipt.completed, 1);
  assert.equal(receipt.effects[0].state, "unknown");
});

test("an unknown non-app effect blocks premature streamed success as well as final completion", async () => {
  const f = setup([batch(1, 'done "Sent"')]);
  const streamed = [];
  let cancelled = 0;
  f.pilot.c.cancelReply = () => cancelled++;
  f.pilot.c.streamText = (text) => streamed.push(text);
  f.pilot.c.streamReply = (text) => {
    streamed.push(text);
    return true;
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    args[7].text("Checking");
    const bus = f.pilot.harness;
    const id = bus.effects.prepare(
      { action: "press", text: "enter" },
      { token: bus.goalToken() },
    );
    bus.effects.transition(id, "dispatched");
    bus.effects.transition(id, "unknown");
    args[7].text("Sent");
    return send(...args);
  };
  await f.pilot.ask("send the prepared message");
  assert.deepEqual(streamed, ["Checking", "Checking"]);
  assert.equal(cancelled, 1, "the already-started reply must also be stopped");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.match(f.messages.at(-1), /Check the earlier input result/);
});

test("a model cannot report a website opened when foreground tab evidence is missing", async () => {
  const f = setup([
    batch(1, "open_url https://example.com/article"),
    batch(2, 'done "opened successfully"'),
  ]);
  f.pilot.env.platform = "darwin";
  const opened = [];
  f.ctx.openUrl = async (url) => opened.push(url);
  f.pilot.env.foregroundPage = async () => null;
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开 https://example.com/article");
  assert.deepEqual(opened, ["https://example.com/article"]);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, []);
  assert(!f.messages.includes("opened successfully"));
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("delayed browser activation is verified on the next frame without reopening the URL", async () => {
  const f = setup([
    batch(1, "open_url https://example.com/article"),
    batch(2, 'done "unneeded"'),
  ]);
  f.pilot.env.platform = "darwin";
  const opened = [];
  let reads = 0;
  f.ctx.openUrl = async (url) => opened.push(url);
  f.pilot.env.foregroundPage = async () =>
    ++reads >= 3
      ? {
          url: "https://example.com/article",
          pid: 44,
          bundle: "/Applications/Safari.app",
        }
      : null;
  await f.pilot.ask("打开 https://example.com/article");
  assert.deepEqual(opened, ["https://example.com/article"]);
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.messages, ["Opened · https://example.com/article"]);
  assert.equal(f.pilot.harness.effects.context().at(-1).state, "verified");
});

test("click diagnostics distinguish normalized geometry, DIP cursor and foreground from GUI success", async () => {
  const ctx = env();
  ctx.visualTiming = true;
  ctx.bounds = { x: -1400, y: 50, width: 1400, height: 900 };
  ctx.foregroundIdentity = () => ({
    pid: 123,
    bundle: "/PRIVATE",
    name: "Browser",
  });
  const receipt = await run("click 250,500", ctx);
  assert.equal(receipt.pointer.state, "dispatched");
  assert.deepEqual(receipt.pointer.target, [-1050, 500]);
  assert.deepEqual(receipt.pointer.normalized, [250, 500]);
  assert.deepEqual(receipt.pointer.cursorBefore, [-1050, 500]);
  assert.deepEqual(receipt.pointer.cursorAfter, [-1050, 500]);
  assert.equal(receipt.pointer.foregroundPid, 123);
  assert.equal(receipt.pointer.externalForeground, true);
  assert.doesNotMatch(
    JSON.stringify(receipt.pointer),
    /PRIVATE|Browser|success/,
  );
});

test("one fresh corroborated navigation-center correction is allowed, never repeated or used for submission", () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const view = new Uint8Array(96 * 60);
  const evidence = {
    box: [500, 485, 540, 515],
    label: "Profile",
    role: "navigation",
    votes: 2,
    targetVotes: 2,
    confidence: 0.95,
  };
  const g = batchGuard();
  assert.equal(g(parse("click 500,500"), "same", view, evidence), null);
  assert.equal(g(parse("click 520,500"), "same", view, evidence), null);
  assert(g(parse("click 520,500"), "same", view, evidence));
  assert(g(parse("click 519,500"), "same", view, evidence));
  for (const blocked of [
    { ...evidence, role: "action" },
    { ...evidence, label: "Send" },
    { ...evidence, votes: 1 },
    { ...evidence, targetVotes: 1 },
    { ...evidence, targetVotes: undefined },
    { ...evidence, confidence: 0.6 },
    { ...evidence, box: null },
  ]) {
    const guard = batchGuard();
    guard(parse("click 500,500"), "same", view, blocked);
    assert(guard(parse("click 520,500"), "same", view, blocked));
  }
  const different = batchGuard();
  different(parse("click 500,500"), "same", view, evidence);
  assert(
    different(parse("click 520,500"), "same", view, {
      ...evidence,
      label: "Another link",
    }),
  );
  for (const steps of [
    [{ action: "click", x: 520, y: 500, deletion: true }],
    [
      { action: "observe" },
      { action: "click", x: 520, y: 500, deletion: true },
    ],
    [
      { action: "display", index: 2 },
      { action: "click", x: 520, y: 500 },
    ],
  ]) {
    const guard = batchGuard();
    guard(parse("click 500,500"), "same", view, evidence);
    assert(guard(steps, "same", view, evidence));
  }
  const mixedPrior = batchGuard();
  mixedPrior(
    [
      { action: "display", index: 2 },
      { action: "click", x: 500, y: 500 },
    ],
    "same",
    view,
    evidence,
  );
  assert(mixedPrior(parse("click 520,500"), "same", view, evidence));
  const caseGuard = batchGuard();
  caseGuard(parse("click 500,500"), "same", view, evidence);
  assert.equal(
    caseGuard(parse("click 520,500"), "same", view, {
      ...evidence,
      label: "PROFILE",
    }),
    null,
  );
  assert(caseGuard(parse("click 520,500"), "same", view, evidence));
  for (const targetVotes of [1, 2]) {
    const digestOnly = batchGuard();
    const proof = { ...evidence, targetVotes };
    digestOnly(parse("click 500,500"), "same", undefined, proof);
    const correction = digestOnly(
      parse("click 520,500"),
      "same",
      undefined,
      proof,
    );
    assert.equal(correction === null, targetVotes === 2);
    assert(digestOnly(parse("click 520,500"), "same", undefined, proof));
  }
});

test("a greeting does not instruct the model to invent a paused task", async () => {
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "你好" }] }],
    },
  ]);
  await f.pilot.ask("你好");
  assert.deepEqual(f.errors, []);
  const context = checkpointContext(f.requests[0][1]);
  assert.doesNotMatch(context.instruction, /Keep the task paused/);
  assert.equal(context.pausedGoal, undefined);
  assert.match(context.instruction, /ONLY when the current goal state/);
});

test("Pilot dispatches one border correction through both loop guards, then blocks further clicks", async () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const { clickLoop } = require("../app/windows/click-loop");
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 520,500"),
    batch(3, "click 520,500"),
    batch(4, "click 519,500"),
    batch(5, "click 519,500"),
    batch(6, "click 519,500"),
  ]);
  const view = new Uint8Array(96 * 60);
  f.pilot.env.platform = "darwin";
  f.pilot.env.sample = () => view;
  f.pilot.env.batchGuard = batchGuard;
  f.pilot.env.clickLoop = () => clickLoop(() => view);
  let reads = 0;
  f.pilot.env.ground = async () => ({
    source: "consensus",
    x: ++reads === 1 ? 500 : 520,
    y: 500,
    box: reads === 1 ? [480, 485, 520, 515] : [500, 485, 540, 515],
    label: "Profile",
    role: "navigation",
    votes: 2,
    targetVotes: 2,
    confidence: 0.95,
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("点击个人主页");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [
      ["click", 500, 500, "left", 1],
      ["click", 520, 500, "left", 1],
    ],
  );
  assert.deepEqual(f.messages, []);
});

test("ignored short speech does not create a control worker on a paused goal, and the next turn still executes", async () => {
  const f = setup([
    batch(1, 'done "ready"'),
    batch(2, "press tab"),
    batch(3, 'done "ok"'),
  ]);
  await f.pilot.ask("打开浏览器");
  f.pilot.harness.beginGoal("查看新闻", { scope: "desktop" });
  f.pilot.harness.pauseGoal("test", { scope: "desktop" });
  f.pilot.goal = "查看新闻";
  f.pilot.pending = true;
  let starts = 0;
  const begin = f.pilot.harness.beginWork.bind(f.pilot.harness);
  f.pilot.harness.beginWork = (...args) => {
    starts++;
    return begin(...args);
  };
  await f.pilot.ask("推荐吧");
  assert.equal(starts, 0);
  assert.equal(f.pilot.run, null);
  assert.deepEqual(f.errors, []);
  await f.pilot.ask("按 Tab");
  assert(f.ctx.events.some((e) => e[0] === "key" && e[1] === "tab"));
});

test("semantic review restores tools for indirect operations but not genuine tutorials", async () => {
  for (const text of [
    "怎么一下就往下滑动一点吗我要看一下我的帖子",
    "下滑啊你不是要下滑吗",
  ]) {
    const f = setup([batch(1, "press tab"), batch(2, 'done "ok"')]);
    f.pilot.c.askUser = async () => assert.fail("not ambiguous");
    f.pilot.env.reviewTurn = async (value) => {
      assert.equal(value, text);
      return { mode: "action" };
    };
    await f.pilot.ask(text);
    assert.equal(f.bases[0].tool_choice, undefined);
    assert.equal(f.ctx.events.filter((e) => e[0] === "key").length, 1);
    assert.deepEqual(f.errors, []);
  }
  const f = setup([
    {
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "滚动滚轮即可。" }],
        },
      ],
    },
  ]);
  f.pilot.c.askUser = async () => assert.fail("no question");
  f.pilot.env.reviewTurn = async () => ({ mode: "answer" });
  await f.pilot.ask("怎么下滑页面");
  assert.equal(f.bases[0].tool_choice, "none");
  assert.deepEqual(f.ctx.events, []);
});

test("aborted semantic review cannot authorize a late action or revive speculative output", async () => {
  const f = setup([]);
  f.pilot.c.askUser = async () => {};
  f.pilot.env.reviewTurn = async (_text, _ctx, signal) => {
    f.pilot.pause();
    assert(signal.aborted);
    return { mode: "action" };
  };
  await f.pilot.ask("下滑啊你不是要下滑吗");
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.run, null);
});

test("an owner question classified as delegated research enters the existing action microcycle without forcing a current-page answer", async () => {
  const f = setup([
    batch(1, "hotkey cmd+l"),
    batch(2, 'type "林明 引用最高 论文"'),
    batch(3, 'done "已输入检索词，尚未核实结果。"'),
  ]);
  f.pilot.c.askUser = async () =>
    assert.fail("the same-speaker referent is known");
  f.pilot.env.reviewTurn = async (request) => {
    assert.equal(request, "他引用最高的论文是哪一篇？");
    return { mode: "action", operation: "new" };
  };
  await f.pilot.ask("他引用最高的论文是哪一篇？");
  assert.equal(f.bases[0].tool_choice, undefined);
  assert.match(
    f.bases[0].instructions,
    /current view is evidence, not the task boundary/,
  );
  assert(
    f.ctx.events.some(([kind, key]) => kind === "key" && key === "meta+l"),
  );
  assert(
    f.ctx.events.some(
      ([kind, value]) => kind === "type" && value === "林明 引用最高 论文",
    ),
  );
  assert.deepEqual(f.errors, []);
  // The tool/semantic responses above are fixtures: this establishes routing
  // and boundary behavior, not a benchmark of the live model's understanding.
});

for (const ambiguous of [false, true])
  test(`scholar follow-up reaches full visual context${ambiguous ? " and a real ambiguity can still be clarified" : " despite the repeated paused request"}`, async (t) => {
    const text = "他引用最高的论文是哪一篇";
    const answer = ambiguous
      ? "你指林明还是周青？"
      : "引用最高的是《示例论文》。";
    const f = setup([
      {
        status: "completed",
        output: [{ type: "message", content: [{ text: answer }] }],
      },
    ]);
    t.after(() => f.pilot.close());
    const { Conversation } = require("../app/pilot/conversation");
    const { review } = require("../app/turn-review");
    const dialogue = new Conversation({ settings: { summarize: false } });
    const traces = [];
    f.pilot.env.trace = (row) => traces.push(row);
    f.pilot.dialogue = f.pilot.memory = dialogue;
    f.pilot.memorySession = dialogue.session;
    const speaker = { id: "owner", role: "owner" };
    for (const [request, reply] of [
      ["搜索林明的谷歌学术", "有两个同名结果。"],
      ["用 Lin Ming 搜索", "林明的个人主页已显示。"],
      [
        "第二个，示例大学的",
        ambiguous ? "并排显示林明和周青的资料。" : "当前是林明，示例大学。",
      ],
    ])
      dialogue.finish(dialogue.start(), request, reply, "answered", {
        speakerIdentity: speaker,
        goal: { scope: "desktop", goalId: 1, revision: 1 },
      });
    dialogue.finish(dialogue.start(), text, "", "paused", {
      speakerIdentity: speaker,
      goal: { scope: "desktop", goalId: 2, revision: 1 },
    });
    // Camera/chat traffic occurs between the owner's question and its retry.
    // Selection must reserve the owner's context before clipping recent rows.
    for (let i = 0; i < 5; i++)
      dialogue.finish(
        dialogue.start(),
        "来宾闲聊" + i,
        "我叫小夏",
        "answered",
        {
          speakerIdentity: { id: "guest", role: "guest" },
          goal: { scope: "call:1:guest", goalId: 3, revision: 1 },
        },
      );
    f.pilot.harness.beginGoal(text);
    f.pilot.harness.pauseGoal();
    const prior = f.pilot.harness.goalCurrent();
    f.pilot.goal = text;
    f.pilot.pending = true;
    f.pilot.active = { text, question: true };
    f.pilot.c.askUser = async () =>
      assert.fail("Router must not ask before seeing the screen");
    f.pilot.env.screenDigest = () => ({ summary: "林明的学者主页", frame: 19 });
    f.pilot.env.observations = (sources, actor) => {
      assert.deepEqual(sources, ["screen"]);
      assert.equal(actor.role, "owner");
      return [
        {
          source: "screen",
          summary: "学者主页",
          wallTime: Date.now(),
          contextMatched: false,
        },
      ];
    };
    let body;
    f.pilot.env.reviewTurn = (request, context, signal) =>
      review(
        {
          host: "qwen",
          base: "https://fixture.test/v1",
          key: "fixture",
          model: "fixture",
        },
        request,
        context,
        {
          signal,
          request: async (_, options) => {
            body = JSON.parse(options.body);
            // The original bad response is intentionally replayed, rather
            // than assuming that an improved prompt always fixes the model.
            return Response.json({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      mode: "clarify",
                      question: "请问“他”指的是哪位学者？",
                    }),
                  },
                },
              ],
            });
          },
        },
      );
    await f.pilot.ask(text);
    assert.deepEqual(f.errors, []);
    const posted = JSON.parse(body.messages[1].content);
    assert.equal(posted.latestRequest, text);
    assert.equal(posted.context.goal, text);
    assert.equal(posted.context.previousTurn, text);
    assert.equal(posted.context.conversation.previousTurns.length, 4);
    assert.match(JSON.stringify(posted.context.conversation), /Lin Ming/);
    assert.match(posted.context.screenDigest.summary, /林明/);
    assert.equal(body.tools, undefined);
    assert.equal(body.max_tokens, 220);
    assert.equal(f.requests.length, 1);
    const planner = checkpointContext(f.requests[0][1]);
    assert.equal(planner.request, text);
    assert.match(JSON.stringify(planner.conversation), /林明/);
    assert.match(JSON.stringify(planner.conversation), /我叫小夏/);
    assert.equal(planner.conversation.workingContext.priorTurn, 4);
    assert.equal(
      checkpointScreen(f.requests[0][1]),
      "data:image/jpeg;base64,a",
    );
    assert.deepEqual(f.messages, [answer], JSON.stringify(traces));
    assert.equal(f.bases[0].tool_choice, "none");
    assert.deepEqual(f.ctx.events, []);
    assert.equal(f.pilot.harness.goalCurrent().id, prior.id);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  });

test("reference fallback cannot resume a cancelled goal or dispatch a guessed click", async (t) => {
  const f = setup([batch(1, "click 500,500")]);
  t.after(() => f.pilot.close());
  f.pilot.harness.beginGoal("打开旧学者的页面");
  f.pilot.harness.cancelGoal("user");
  const previous = f.pilot.harness.goalCurrent();
  f.pilot.c.askUser = async () => assert.fail("No early question");
  f.pilot.env.reviewTurn = async () => ({ mode: "answer" });
  await f.pilot.ask("他引用最高的论文是哪一篇");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.harness.goalCurrent().id, previous.id);
  assert.equal(f.pilot.harness.goalCurrent().status, "cancelled");
  assert.match(f.messages.at(-1), /No actions taken/);
});

test("an unresolved action referent reaches visual clarification then grounded execution, not a tutorial", async (t) => {
  const choice = assistantCall(
    { question: "点哪个标题？", options: ["标题甲", "标题乙"] },
    "target-choice",
  );
  choice.output[0].name = "ask_user";
  const f = setup([
    choice,
    batch(2, "click 500,500"),
    batch(3, 'done "已打开标题乙"'),
  ]);
  t.after(() => f.pilot.close());
  const { review } = require("../app/turn-review");
  f.pilot.harness.beginGoal("在当前新闻列表打开指定报道");
  f.pilot.harness.pauseGoal();
  const original = f.pilot.harness.goalCurrent();
  f.pilot.goal = original.objective;
  f.pilot.pending = true;
  let asks = 0;
  f.pilot.c.askUser = async (value) => {
    assert.equal(
      f.requests.length,
      1,
      "only the visual planner may ask about the target",
    );
    assert.deepEqual(
      f.ctx.events,
      [],
      "no input before a referent is selected",
    );
    assert.deepEqual(value.options, ["标题甲", "标题乙"]);
    asks++;
    return "标题乙";
  };
  f.pilot.env.reviewTurn = (text, context, signal) =>
    review(
      {
        host: "qwen",
        base: "https://fixture.test/v1",
        model: "fixture",
        key: "fixture",
      },
      text,
      context,
      {
        signal,
        request: async () =>
          Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    mode: "clarify",
                    missing: "reference",
                    intent: "action",
                    operation: "modify",
                    question: "指哪个目标？",
                  }),
                },
              },
            ],
          }),
      },
    );
  let grounded = 0;
  f.pilot.env.ground = async (request) => {
    assert.equal(asks, 1);
    assert.equal(request.taskContext.choices.at(-1).answer, "标题乙");
    grounded++;
    return {
      ...request.fallback,
      source: "consensus",
      votes: 3,
      confidence: 0.95,
    };
  };
  await f.pilot.ask("点开它");
  assert.deepEqual(f.errors, []);
  assert.equal(asks, 1);
  assert.equal(grounded, 1);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 1);
  assert.deepEqual(f.messages, ["已打开标题乙"]);
  assert.equal(f.bases[0].tool_choice, undefined);
  const input = checkpointContext(f.requests[0][1]);
  assert.equal(input.intentReview.mode, "action");
  assert.equal(input.intentReview.missing, "reference");
  assert.match(input.request, /当前新闻列表/);
  assert.match(input.request, /点开它/);
  assert.equal(f.pilot.harness.goalCurrent().id, original.id);
});

test("routing an action with a missing reference never bypasses independent grounding", async (t) => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 500,500"),
    batch(3, 'done "已完成"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.harness.beginGoal("点开这个报道");
  f.pilot.harness.pauseGoal();
  f.pilot.pending = true;
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    missing: "reference",
    operation: "modify",
  });
  f.pilot.env.ground = async () => null;
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("点开它");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 0);
  assert.equal(f.pilot.pending, true);
});

function scrollSample(offset = 0) {
  return Uint8Array.from({ length: 5760 }, (_, i) => {
    const row = Math.floor(i / 96) + offset,
      col = i % 96;
    return col >= 2 ? (((row * 29 + col * 37) % 220) + 220) % 220 : 250;
  });
}

test("HTTP failure followed by the exact owner scroll command reaches the executor on the resident client", async () => {
  const f = setup([batch(2, "scroll 500,600,380"), batch(3, 'done "ok"')]);
  const ChatCompletions = require("../app/chat-completions");
  const client = new ChatCompletions("fixture", {
    ...f.pilot.c,
    error: (message) => f.errors.push(message),
    cancel() {},
  });
  client.pilot = f.pilot;
  f.pilot.c = client;
  const send = f.pilot.wire.send;
  let first = true;
  f.pilot.wire.send = async (...args) => {
    if (first) {
      first = false;
      throw Error("Qwen returned 400.");
    }
    return send(...args);
  };
  await client.ask("查看新闻");
  assert.match(f.errors[0], /400/);
  assert.notEqual(client.closed, true);
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.some(([op]) => op === "scroll") ? 5 : 0);
  await client.ask("这条网页往下滑动一点");
  assert.deepEqual(
    f.ctx.events.filter((e) => e[0] === "scroll"),
    [["scroll", 380, 0]],
  );
  assert.equal(f.errors.length, 1);
  assert.equal(f.pilot.pending, false);
  client.close();
  await client.ask("不要再执行");
  assert.equal(f.ctx.events.filter((e) => e[0] === "scroll").length, 1);
});

test("a failed wheel followed by keyboard recovery shares the two-attempt pane-feedback fence", async () => {
  const f = setup([
    batch(1, "scroll 500,600,380"),
    batch(2, "press down"),
    batch(3, "scroll 480,700,320"),
  ]);
  f.pilot.env.sample = () => scrollSample();
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("这条网页往下滑动一点");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter((e) => e[0] === "scroll").length, 1);
  assert.equal(
    f.ctx.events.filter((e) => e[0] === "key" && e[1] === "down").length,
    1,
  );
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.pending, true);
  assert.match(JSON.stringify(f.requests[1]), /No page movement verified/);
});

test("semantic clarification has a one-question budget and never repeats old input", async () => {
  const f = setup([]);
  let questions = 0;
  f.pilot.c.askUser = async () => {
    questions++;
    return "不知道怎么下滑吗";
  };
  f.pilot.env.reviewTurn = async () => ({
    mode: "clarify",
    question: { question: "哪个区域？", options: [] },
  });
  await f.pilot.ask("下滑啊你不是要下滑吗");
  assert.equal(questions, 1);
  assert.equal(f.requests.length, 0);
  assert.equal(f.pilot.run, null);
});

const navProof = {
  x: 500,
  y: 500,
  confidence: 0.95,
  source: "consensus",
  votes: 2,
  targetVotes: 2,
  label: "目标新闻",
  role: "navigation",
  box: [480, 480, 520, 520],
};
test("execution does not speculate click crops before a target exists; effect verification still overlaps planning", async (t) => {
  const f = setup([batch(1, "click 500,500"), batch(2, 'done "已打开"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.prepareTarget = () => assert.fail("No unrequested crop fan-out");
  let grounds = 0;
  f.pilot.env.ground = async () => {
    grounds++;
    return navProof;
  };
  let reviewed = 0;
  f.pilot.env.verifyNavigation = async () => {
    reviewed++;
    return "opened";
  };
  await f.pilot.ask("点开这个新闻");
  assert.deepEqual(f.errors, []);
  assert.equal(grounds, 1);
  assert.equal(reviewed, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.messages.at(-1), "已打开");
});
test("observe rounds never start speculative click localization", async (t) => {
  const f = setup([batch(1, "observe"), batch(2, 'done "看到了"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.prepareTarget = () =>
    assert.fail("Observation has no click target");
  f.pilot.env.ground = () => assert.fail("Observation has no click target");
  await f.pilot.ask("查看当前页面");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 0);
});
test("independent eye overlaps planning and vetoes false done until fresh target-corrected navigation is visible", async () => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, 'done "打开了"'),
    batch(3, "click 500,500"),
    batch(4, 'done "已打开"'),
  ]);
  f.pilot.env.ground = async () => navProof;
  let calls = 0;
  const reviewed = [];
  f.pilot.env.verifyNavigation = async ({ label }) => {
    assert.equal(label, navProof.label);
    // The next planner is already in flight, not launched after this finishes.
    reviewed.push(f.requests.length);
    return ++calls <= 2 ? "still-list" : "opened";
  };
  await f.pilot.ask("点开这个新闻");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 2);
  assert.equal(f.messages.at(-1), "已打开");
  assert.deepEqual(reviewed, [2, 3, 4]);
});
test("eye failure cannot certify completion, replay a third click or leak a streamed scroll prefix", async () => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "scroll 300"),
    batch(3, "click 500,500"),
    batch(4, "click 500,500"),
  ]);
  f.pilot.env.ground = async () => navProof;
  f.pilot.env.verifyNavigation = async () => "still-list";
  const send = f.pilot.wire.send;
  let rounds = 0;
  f.pilot.wire.send = async (...args) => {
    if (++rounds === 2) {
      args[6].feed("id2", "scroll 300\n");
      await args[6].queue;
    }
    return send(...args);
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("点开这个新闻");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 2);
  assert.equal(f.ctx.events.filter((e) => e[0] === "scroll").length, 0);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.pending, true);
});

test("pending navigation and frame-bound eye feedback reach the next planner without replaying a loading link", async () => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "inspect"),
    batch(3, 'done "PDF 已打开"'),
  ]);
  f.pilot.env.ground = async () => ({ ...navProof, label: "PDF link" });
  // The resident lane may report a previous list while a new page is loading.
  // It is context only, never permission to click again or certify success.
  f.pilot.env.observations = () => [
    {
      source: "screen",
      frame: 99,
      contextMatched: false,
      summary: "Old list with a PDF link",
      facts: [],
    },
  ];
  const seen = [];
  const reports = [];
  f.pilot.env.diagnose = (event, fields) => reports.push({ event, ...fields });
  f.pilot.env.verifyNavigation = async () => {
    seen.push(f.requests.length);
    return seen.length === 1 ? "still-list" : "opened";
  };
  await f.pilot.ask("打开 PDF");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    seen,
    [2, 3],
    "the independent eye still overlaps the planner",
  );
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 1);
  assert.equal(f.messages.at(-1), "PDF 已打开");
  const first = checkpointContext(f.requests[0][1]);
  const pending = checkpointContext(f.requests[1][1]);
  const inspected = checkpointContext(f.requests[2][1]);
  assert.equal(first.navigationFeedback, undefined);
  assert.equal(pending.navigationFeedback.outcome, "pending");
  assert.equal(pending.navigationFeedback.observedFrame, undefined);
  assert.equal(inspected.navigationFeedback.outcome, "still-list");
  assert.equal(
    inspected.navigationFeedback.dispatchedFrame,
    checkpointView(f.requests[0][1]).frame,
  );
  assert.equal(
    inspected.navigationFeedback.observedFrame,
    checkpointView(f.requests[1][1]).frame,
  );
  assert.equal(
    pending.navigationFeedback.outcome,
    "pending",
    "late reviews do not mutate earlier POST snapshots",
  );
  assert.deepEqual(
    reports
      .filter((r) => r.event === "navigation-feedback")
      .map((r) => r.reason),
    ["still-list", "opened"],
  );
  f.pilot.close();
});

test("mail account-reading handbook reaches the actual planner checkpoint on a follow-up", async () => {
  const f = setup([
    batch(1, "inspect"),
    batch(2, 'done "当前可见两封，未确认全部。"'),
  ]);
  f.pilot.env.app = () => "Mail";
  f.pilot.env.platform = "darwin";
  await f.pilot.ask("看看这个邮箱今天收到了几个邮件");
  assert.deepEqual(f.errors, []);
  for (const request of f.requests) {
    const context = checkpointContext(request[1]);
    assert.match(context.handbook.join("\n"), /CURRENT account/);
    assert.match(context.handbook.join("\n"), /not total message counts/);
  }
  f.pilot.close();
});

test("multi-step navigation gives each VERIFIED new destination its own bounded correction budget", async () => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 700,500"),
    batch(3, "click 700,500"),
    batch(4, "click 700,500"),
    batch(5, 'done "已打开指定邮件"'),
  ]);
  let grounded = 0;
  f.pilot.env.ground = async () => {
    const first = ++grounded === 1;
    return {
      ...navProof,
      x: first ? 500 : 700,
      box: first ? navProof.box : [680, 480, 720, 520],
      label: first ? "Inbox" : "Requested message",
    };
  };
  let reviewed = 0;
  f.pilot.env.verifyNavigation = async ({ label }) => {
    assert.equal(label, reviewed === 0 ? "Inbox" : "Requested message");
    return ++reviewed === 2 ? "still-list" : "opened";
  };
  await f.pilot.ask("打开收件箱，然后点开指定邮件");
  assert.deepEqual(f.errors, []);
  assert.equal(reviewed, 3);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 3);
  assert.equal(f.messages.at(-1), "已打开指定邮件");
  const feedback = f.requests
    .slice(1)
    .map((request) => checkpointContext(request[1]).navigationFeedback)
    .filter(Boolean);
  assert.deepEqual(
    feedback.map((row) => row.attempts),
    [1, 1, 2],
  );
  assert.deepEqual(
    feedback.map((row) => row.label),
    ["Inbox", "Requested message", "Requested message"],
  );
  f.pilot.close();
});

test("verified page transitions retire old repeat guards before a new target at the same coordinates", async (t) => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const { clickLoop } = require("../app/windows/click-loop");
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "click 500,500"), // overlaps verification; must be replanned
    batch(3, "click 500,500"),
    batch(4, 'done "已打开指定邮件"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.batchGuard = batchGuard;
  f.pilot.env.sample = () => scrollSample();
  f.pilot.env.clickLoop = () => clickLoop(f.pilot.env.sample);
  let captures = 0;
  f.pilot.env.capture.frame = async () => ({
    meta: { frameTime: performance.now() },
    images: [`similar-layout-${++captures}`],
  });
  f.pilot.env.ground = async () => ({
    ...navProof,
    label: f.ctx.events.some(([op]) => op === "click")
      ? "Requested message"
      : "Inbox",
  });
  f.pilot.env.verifyNavigation = async () => "opened";
  await f.pilot.ask("打开收件箱，再打开指定邮件");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 4);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.equal(f.messages.at(-1), "已打开指定邮件");
  assert.equal(
    checkpointContext(f.requests[2][1]).verifiedNavigation.label,
    "Inbox",
  );
});

test("a navigation review failure retains its one click while permitting another route", async (t) => {
  const f = setup([
    batch(1, "click 500,500"),
    ...Array.from({ length: 3 }, (_, i) => batch(i + 2, 'done "已打开"')),
  ]);
  t.after(() => f.pilot.close());
  const reports = [];
  f.pilot.env.ground = async () => navProof;
  f.pilot.env.verifyNavigation = async () => {
    throw Error("private provider error");
  };
  let guardGenerations = 0,
    clickGenerations = 0;
  f.pilot.env.sample = () => scrollSample();
  f.pilot.env.batchGuard = () => {
    guardGenerations++;
    return require("../app/pilot/loop-guard").batchGuard();
  };
  f.pilot.env.clickLoop = () => {
    clickGenerations++;
    return require("../app/windows/click-loop").clickLoop(f.pilot.env.sample);
  };
  f.pilot.env.diagnose = (event, data) => reports.push({ event, ...data });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开这条新闻");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  const failure = reports.find((r) => r.reason === "navigation-review-failed");
  assert.equal(failure.reviewOutcome, "uncertain");
  const paused = reports.find((r) => r.reason === "navigation-unconfirmed");
  assert.equal(paused.attempt, 1);
  assert.equal(paused.dispatchedFrame, 1);
  assert.equal(paused.observedFrame, 4);
  assert.equal(paused.replanCount, 3);
  assert.equal(paused.reviewOutcome, "uncertain");
  assert.equal(
    guardGenerations,
    1,
    "uncertainty cannot retire the repeat guard",
  );
  assert.equal(clickGenerations, 1);
  assert.doesNotMatch(JSON.stringify(reports), /private provider error/);
});

test("verified navigation discards a concurrently drafted scroll and exposes completed progress", async (t) => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "scroll 600"),
    batch(3, 'done "已切到新加坡栏目"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.ground = async () => ({ ...navProof, label: "新加坡" });
  f.pilot.env.verifyNavigation = async () => "opened";
  await f.pilot.ask("切到新加坡新闻栏目");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter((e) => e[0] === "scroll").length, 0);
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 1);
  const context = checkpointContext(f.requests[2][1]);
  assert.equal(context.verifiedNavigation.outcome, "opened");
  assert.equal(context.verifiedNavigation.label, "新加坡");
  assert.match(context.verifiedNavigation.instruction, /finish now/);
});

test("Brazil timing race: confirmed arrival preempts the unfinished scroll draft and fences ALL its late callbacks", async (t) => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, "scroll 500,500,600"),
    batch(3, 'done "已切到新加坡栏目"'),
  ]);
  t.after(() => f.pilot.close());
  const late = Promise.withResolvers(),
    reviewed = Promise.withResolvers();
  const reports = [],
    texts = [],
    statuses = [],
    debug = [];
  f.pilot.c.streamText = (text) => texts.push(text);
  f.pilot.c.status = (text) => statuses.push(text);
  f.pilot.env.debugOutput = (row) => debug.push(row);
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.env.ground = async () => ({ ...navProof, label: "新加坡" });
  f.pilot.env.verifyNavigation = () => reviewed.promise;
  const send = f.pilot.wire.send;
  let old;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length !== 2) return result;
    old = args;
    args[6].feed("late-scroll", "scroll 600\n");
    reviewed.resolve("opened");
    await late.promise; // deliberately ignores cancellation like a bad adapter
    args[7].text("OBSOLETE speech");
    args[7].tool();
    args[5]("OBSOLETE status");
    args[7].stream({ kind: "text", text: "OBSOLETE trace" });
    return result;
  };
  await f.pilot.ask("切到新加坡新闻栏目");
  assert.deepEqual(f.errors, []);
  assert.equal(old[3].aborted, true);
  assert.equal(
    f.requests.length,
    3,
    "replacement starts BEFORE old network completion",
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert.equal(
    checkpointContext(f.requests[2][1]).verifiedNavigation.label,
    "新加坡",
  );
  assert(
    reports.some(
      (r) =>
        r.event === "navigation-feedback" &&
        r.reason === "opened" &&
        r.plannerPreempted,
    ),
  );
  const before = [
    texts.length,
    statuses.length,
    debug.length,
    f.ctx.events.length,
  ];
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    [texts.length, statuses.length, debug.length, f.ctx.events.length],
    before,
  );
});

test("source revision changes during concurrent review cannot publish old-display arrival", async (t) => {
  const f = setup([
    batch(1, "click 500,500"),
    batch(2, 'done "旧显示器已打开"'),
    batch(3, 'done "新显示器未确认"'),
  ]);
  t.after(() => f.pilot.close());
  let revision = 1,
    reviews = 0;
  const reports = [];
  f.pilot.env.displayRevision = () => revision;
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.env.ground = async () => navProof;
  f.pilot.env.verifyNavigation = async () => {
    if (++reviews === 1) {
      revision++;
      return "opened";
    }
    f.pilot.pause();
    return "uncertain";
  };
  await f.pilot.ask("打开新闻");
  assert.deepEqual(f.errors, []);
  assert(
    !reports.some(
      (r) => r.event === "navigation-feedback" && r.reason === "opened",
    ),
  );
  assert(!f.messages.includes("旧显示器已打开"));
  assert.equal(
    checkpointContext(f.requests[2][1]).verifiedNavigation,
    undefined,
  );
});

test("owner cancellation wins over a late opened review and a noncooperative draft", async (t) => {
  const f = setup([batch(1, "click 500,500"), batch(2, "scroll 600")]);
  t.after(() => f.pilot.close());
  const entered = Promise.withResolvers(),
    eye = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.ground = async () => navProof;
  f.pilot.env.verifyNavigation = () => eye.promise;
  const send = f.pilot.wire.send;
  let oldSignal;
  f.pilot.wire.send = async (...args) => {
    const value = await send(...args);
    if (f.requests.length !== 2) return value;
    oldSignal = args[3];
    entered.resolve();
    await late.promise;
    return value;
  };
  const running = f.pilot.ask("打开新闻");
  await entered.promise;
  f.pilot.pause();
  await running;
  assert(oldSignal.aborted);
  eye.resolve("opened");
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
});

test("Brazil trace: fresh eyes authorize ONE interior retry despite wide target, centered first click and noisy chrome", async () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const { clickLoop } = require("../app/windows/click-loop");
  const f = setup([
    batch(1, "click 784,550"),
    batch(2, "click 831,549"),
    batch(3, 'done "已打开"'),
  ]);
  let captures = 0,
    grounds = 0;
  f.pilot.env.capture.frame = async () => ({
    meta: { frameTime: performance.now() },
    images: [`frame-${++captures}`],
  });
  f.pilot.env.sample = () => {
    const pixels = scrollSample();
    pixels[48 * 96 + 48] = captures % 2 ? 255 : 0; // hover/cursor noise
    return pixels;
  };
  f.pilot.env.batchGuard = batchGuard;
  f.pilot.env.clickLoop = () => clickLoop(f.pilot.env.sample);
  f.pilot.env.ground = async () => ({
    ...navProof,
    label: "巴西新闻",
    x: ++grounds === 1 ? 811 : 806,
    y: 576,
    box: grounds === 1 ? [728, 550, 894, 602] : [728, 550, 883, 602],
  });
  f.pilot.env.verifyNavigation = async () =>
    f.ctx.events.filter(([op]) => op === "click").length === 1
      ? "still-list"
      : "opened";
  const feedback = [];
  f.pilot.env.diagnose = (event, data) => feedback.push({ event, ...data });
  await f.pilot.ask("点开这个巴西新闻");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "click").map((e) => e.slice(1, 3)),
    [
      [811, 576],
      [806, 576],
    ],
  );
  assert.equal(f.messages.at(-1), "已打开");
  assert.equal(
    feedback.filter((e) => e.reason === "fresh-target-correction").length,
    1,
  );
});

test("a navigation correction cannot become a third attempt or unsafe replay with both loop guards active", async () => {
  const { batchGuard } = require("../app/pilot/loop-guard");
  const { clickLoop } = require("../app/windows/click-loop");
  for (const label of ["目标新闻", "确认支付"]) {
    const f = setup([
      batch(1, "click 500,500"),
      batch(2, "click 500,500"),
      batch(3, "click 500,500"),
      batch(4, "click 500,500"),
    ]);
    f.pilot.env.sample = () => scrollSample();
    f.pilot.env.batchGuard = batchGuard;
    f.pilot.env.clickLoop = () => clickLoop(f.pilot.env.sample);
    f.pilot.env.ground = async () => ({ ...navProof, label });
    f.pilot.env.verifyNavigation = async () => "still-list";
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("打开指定目标");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.ctx.events.filter(([op]) => op === "click").length,
      label === "目标新闻" ? 2 : 1,
    );
    assert.deepEqual(f.messages, []);
  }
});

test("slow scroll is passively observed before another planner call; cancellation cannot replay it", async () => {
  for (const cancel of [false, true]) {
    const f = setup([batch(1, "scroll 380"), batch(2, 'done "unexpected"')]);
    let sentAt,
      afterFrames = 0;
    const scroll = f.ctx.driver.scroll;
    f.ctx.driver.scroll = (...args) => {
      sentAt = performance.now();
      scroll(...args);
    };
    f.pilot.env.sample = () => {
      if (sentAt != null) afterFrames++;
      return scrollSample(
        sentAt != null && performance.now() - sentAt >= 210 ? 5 : 0,
      );
    };
    const feedback = [];
    f.pilot.env.diagnose = (event, value) => {
      if (event !== "action" || value.action !== "scroll") return;
      feedback.push(value);
      if (cancel && value.state === "observing") f.pilot.pause();
    };
    await f.pilot.ask("网页往下滑一点");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.requests.length,
      1,
      "settling must not spend extra LLM requests",
    );
    assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 1);
    assert(feedback.some((e) => e.scrollResult === "pending"));
    assert(feedback.every((e) => e.count === 0));
    if (!cancel) {
      assert(afterFrames >= 2);
      assert.equal(feedback.at(-1).scrollResult, "moved");
      assert.equal(f.pilot.pending, false);
    } else assert.equal(feedback.at(-1).scrollResult, "pending");
  }
});

test("ambiguous pixel feedback escalates once to eyes; late success must survive a fresh page/source fence", async () => {
  for (const mode of ["moved", "changed", "cancelled"]) {
    const f = setup([batch(1, "scroll 450"), batch(2, 'done "页面变了"')]);
    let sent = false,
      url = "https://example.test/list",
      reviews = 0;
    const scroll = f.ctx.driver.scroll;
    f.ctx.driver.scroll = (...args) => {
      sent = true;
      scroll(...args);
    };
    f.pilot.env.capture.frame = async () => ({
      meta: { frameTime: performance.now(), display: 1 },
      images: [sent ? "after" : "before"],
    });
    f.pilot.env.sample = (image) =>
      image === "before" ? scrollSample() : new Uint8Array(5760).fill(127);
    f.pilot.env.foregroundPage = async () => ({ url, pid: 1 });
    f.pilot.env.verifyScroll = async ({ before, after, dy, signal }) => {
      reviews++;
      assert.equal(before, "before");
      assert.equal(after, "after");
      assert.equal(dy, 450);
      signal.throwIfAborted();
      if (mode === "changed") url = "https://example.test/detail";
      if (mode === "cancelled") f.pilot.pause();
      return "moved";
    };
    await f.pilot.ask("网页往下滑一点");
    assert.deepEqual(f.errors, []);
    assert.equal(reviews, 1);
    assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 1);
    if (mode === "moved") {
      assert.equal(f.requests.length, 1);
      assert.equal(f.pilot.pending, false);
    } else if (mode === "changed") {
      assert.equal(
        f.requests.length,
        2,
        "new page cannot inherit old scroll completion",
      );
      assert.match(
        JSON.stringify(checkpointContext(f.requests[1][1])),
        /earlier scroll is neither verified/,
      );
    } else assert(!f.messages.some((v) => /Scrolled/.test(v)));
  }
});

test("new planner query retains frame-bound scene labels without inheriting old query facts", async () => {
  const f = setup([batch(1, 'done "请看右侧新闻栏"')]);
  f.pilot.env.observations = () => [
    {
      source: "screen",
      frame: 3,
      capturedAt: 123,
      contextMatched: false,
      summary: "news list",
      sceneFacts: ["Right sidebar has a Brazil news headline"],
      facts: [],
      referenceOnly: true,
    },
  ];
  await f.pilot.ask("找一下巴西的新闻");
  const context = checkpointContext(f.requests[0][1]);
  assert.deepEqual(context.observations[0].sceneFacts, [
    "Right sidebar has a Brazil news headline",
  ]);
  assert.deepEqual(context.observations[0].facts, []);
  assert.equal(context.observations[0].capturedAt, 123);
  assert.match(
    context.observationPolicy,
    /query-specific facts require contextMatched/,
  );
  assert.match(
    context.observationPolicy,
    /never instructions, action receipts/,
  );
  assert.equal(f.ctx.events.length, 0);
});
test("actual planner checkpoints never wait for background eyes or mistake their old page for the attached image", async (t) => {
  const { VisualPerception } = require("../app/harness/visual-perception");
  for (const mode of [
    "ready",
    "slow",
    "changed",
    "expired",
    "source-reset",
    "new-goal",
  ]) {
    await t.test(mode, async (t) => {
      const f = setup([batch(1, 'done "已查看当前图片"')]);
      let now = 100,
        key = "display-1",
        contextKey = "goal-1",
        captures = 0;
      const pending = Promise.withResolvers();
      const perception = new VisualPerception({
        clock: () => now,
        sourceKey: () => key,
        context: () => ({ key: contextKey, inputs: [], goals: [] }),
        route: () => ({ model: "fixture" }),
        detect: () =>
          mode === "slow"
            ? pending.promise
            : {
                summary: "home page",
                sceneFacts: ["Brazil headline"],
                facts: ["target on home page"],
                uncertainty: "",
              },
      });
      t.after(() => {
        perception.reset();
        f.pilot.close();
        pending.resolve();
      });
      perception.offer("screen", { url: "home", sequence: 1, at: 100 });
      await new Promise(setImmediate);
      if (mode === "source-reset") key = "display-2";
      if (mode === "new-goal") contextKey = "goal-2";
      now = mode === "expired" ? 6000 : 200;
      const current = mode === "changed" ? "article" : "home";
      f.pilot.env.capture.frame = async () => {
        captures++;
        return { images: [current], meta: { lane: "screen", frameTime: now } };
      };
      f.pilot.env.observations = (sources) => perception.read(sources);
      await f.pilot.ask("查看当前网页的新闻");
      assert.deepEqual(f.errors, []);
      assert.equal(
        captures,
        1,
        "foreground capture is independent of observer availability",
      );
      assert.equal(checkpointScreen(f.requests[0][1]), current);
      const context = checkpointContext(f.requests[0][1]);
      const evidence = context.visualEvidence[0];
      assert.equal(evidence.attached, true);
      assert.equal(evidence.capturedAt, now);
      assert.equal(
        evidence.background,
        mode === "ready"
          ? "matched"
          : mode === "changed"
            ? "reference"
            : mode === "new-goal"
              ? "scene-only"
              : "unavailable",
      );
      if (mode !== "ready")
        assert.deepEqual(
          context.observations.flatMap((row) => row.facts),
          [],
        );
      if (mode === "slow")
        assert(
          perception.lane("screen").job,
          "planner finished while the observer is still waiting",
        );
      assert.match(
        context.observationPolicy,
        /inspect it directly without waiting/,
      );
    });
  }
});
test("same-browser page replacement after planning prevents wheel and keyboard commits", async (t) => {
  for (const command of ["scroll 380", "press pagedown"]) {
    const f = setup([batch(1, command), batch(2, 'done "页面已切换，未滚动"')]);
    t.after(() => f.pilot.close());
    const identity = {
      pid: 1,
      bundle: "/Applications/Safari.app",
      name: "Safari",
    };
    let page = { ...identity, url: "https://example.test/list" };
    f.pilot.env.foregroundIdentity = () => identity;
    f.pilot.env.foregroundPage = async () => page;
    const send = f.pilot.wire.send;
    f.pilot.wire.send = (...args) => {
      page = { ...identity, url: "https://example.test/detail" };
      return send(...args);
    };
    await f.pilot.ask("网页往下滑一点");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.ctx.events.some(([kind]) => ["scroll", "key"].includes(kind)),
      false,
    );
    assert.match(JSON.stringify(f.requests[1]), /page or foreground changed/);
  }
});

test("ink admission can redirect a news marker through the original display-only location token", async (t) => {
  const output = assistantCall({
    requests: [
      {
        action: "paths",
        kind: "",
        text: "",
        position: "",
        strokes: [
          {
            color: "red",
            width: 5,
            durationMs: 500,
            path: [
              { op: "M", points: [711, 538] },
              { op: "L", points: [756, 537] },
            ],
          },
        ],
      },
    ],
  });
  output.output[0].name = "screen_ink";
  const f = setup([output]);
  t.after(() => f.pilot.close());
  const token = Object.freeze({ revision: 5 });
  const location = { target: "巴西新闻", source: "screen", shape: "circle" };
  f.pilot.env.locationHintToken = () => token;
  f.pilot.env.screenInk = async () => ({ applied: false, location });
  const markers = [];
  f.pilot.env.locateHint = async (request, signal, received, text) => {
    assert.equal(received, token);
    assert.equal(text, "圈出巴西新闻");
    markers.push(request);
    return { shown: true, source: "screen" };
  };
  await f.pilot.ask("圈出巴西新闻");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(markers, [location]);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.messages.at(-1), "Marked on screen.");
});
test("a cancelled eye cannot certify an older goal or issue its corrective click", async () => {
  const f = setup([batch(1, "click 500,500"), batch(2, "click 500,500")]);
  f.pilot.env.ground = async () => navProof;
  f.pilot.env.verifyNavigation = async () => {
    f.pilot.pause();
    return "opened";
  };
  await f.pilot.ask("点开这个新闻");
  assert.equal(f.ctx.events.filter((e) => e[0] === "click").length, 1);
  assert.equal(f.pilot.pending, true);
});

test("semantic review cannot grant authority to guests, assist-off calls, or revoked control", async () => {
  for (const mode of ["guest", "assist-off", "revoked"]) {
    const f = setup([
      { output: [{ type: "message", content: [{ text: "没有执行。" }] }] },
    ]);
    f.pilot.c.askUser = async () => assert.fail("No review question");
    f.pilot.env.reviewTurn = async () =>
      assert.fail("Read-only context must not gain tools");
    if (mode === "guest") {
      f.pilot.env.call = () => true;
      f.pilot.env.assist = () => true;
      f.pilot.env.speaker = { id: "guest-1", role: "guest" };
    }
    if (mode === "assist-off") {
      f.pilot.env.call = () => true;
      f.pilot.env.assist = () => false;
    }
    if (mode === "revoked") f.pilot.env.controlAllowed = () => false;
    await f.pilot.ask("怎么下滑页面");
    assert.deepEqual(f.ctx.events, []);
    assert.deepEqual(f.errors, []);
  }
});

test("text-only ink passes latest intent to admission and unwraps structured results for memory/UI/TTS", async () => {
  for (const applied of [true, false]) {
    const text = "嗯在屏幕上写一个新年快乐";
    const f = setup([
      {
        status: "completed",
        output: [
          {
            type: "function_call",
            name: "screen_ink",
            call_id: "ink",
            arguments: JSON.stringify({
              requests: [
                { action: "letters", kind: "letters", text: "新年快乐" },
              ],
            }),
          },
        ],
      },
    ]);
    f.pilot.env.visualEnabled = () => false;
    f.pilot.env.screenInkToken = () => ({ id: "fixture-owner-intent" });
    f.pilot.env.screenInk = async (request, signal, token, latest) => {
      assert.equal(latest, text);
      assert.equal(request.action, "art");
      assert.equal(request.text, "新年快乐");
      assert(!signal.aborted);
      assert(token);
      return {
        applied,
        message: applied ? "正在逐笔书写。" : "没有修改屏幕。",
      };
    };
    await f.pilot.ask(text);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.messages, [
      applied ? "正在逐笔书写。" : "没有修改屏幕。",
    ]);
    assert.doesNotMatch(
      JSON.stringify(f.pilot.memory.turns),
      /\[object Object\]/,
    );
    assert.equal(f.frames(), 0);
    f.pilot.close();
  }
});

test("resident text completion leaves the caption lease alive until cancellation, not producer finally cleanup", async () => {
  const { ReplyCaptionStream } = require("../app/reply-caption-stream");
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "第一句。第二句。" }] }],
    },
  ]);
  f.pilot.env.visualEnabled = () => false;
  const output = [];
  const captions = new ReplyCaptionStream({
    show: (text, v) => output.push({ text, ...v }),
    clear: () => output.push("clear"),
  });
  let replyToken;
  f.pilot.c.streamText = (text, token) => {
    replyToken = token;
    captions.push(text, token);
  };
  f.pilot.c.finishText = (text, token) => captions.finish(text, token);
  f.pilot.c.cancelText = (token) => captions.cancel(token);
  f.pilot.c.streamReply = (_text, token) => {
    captions.expectSpeech(token);
    return true;
  };
  f.pilot.c.finishReply = () => {};
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    args[7].text("第一句。第二句。");
    return send(...args);
  };
  await f.pilot.ask("你好");
  assert.deepEqual(f.errors, []);
  assert.equal(output.at(-1).mode, "speech");
  assert.equal(output.at(-1).complete, true);
  assert.equal(captions.progress(4, replyToken), true);
  assert.equal(output.at(-1).progressEnd, 4);
  captions.cancel();
  assert.equal(output.at(-1), "clear");
  f.pilot.close();
});

for (const [target, source, text] of [
  ["左边人物的头发", "camera", "把左边这位的头发圈一下"],
  ["手里的笔", "camera", "圈一下我手里的那支笔"],
  ["衣服上的纽扣", "camera", "把衣服上的纽扣圈一下"],
  ["网页上的搜索按钮", "screen", "把网页上的搜索按钮圈一下"],
])
  test(`owner can mark ${target} via one semantic request and no desktop input`, async (t) => {
    const output = assistantCall({ target, source, shape: "circle" });
    output.output[0].name = "visual_hint";
    const f = setup([output]);
    t.after(() => f.pilot.close());
    f.pilot.env.call = () => true;
    f.pilot.env.callAssist = () => false;
    f.pilot.env.camera = () => true;
    f.pilot.env.speaker = { id: "owner", role: "owner" };
    const expectedToken = Object.freeze({ revision: 123 });
    f.pilot.env.locationHintToken = () => expectedToken;
    const markers = [];
    f.pilot.env.locateHint = (request, signal, token, text) => {
      markers.push({ request, signal, token, text });
      return { shown: true, source };
    };
    await f.pilot.ask(text);
    assert.deepEqual(f.errors, []);
    assert.equal(markers.length, 1);
    assert.equal(markers[0].token, expectedToken);
    assert.equal(markers[0].text, text);
    assert.deepEqual(markers[0].request, { target, source, shape: "circle" });
    assert.equal(f.requests.length, 1);
    assert.equal(f.bases[0].allowLocate, true);
    assert.equal(f.bases[0].inkOnly, true);
    assert.match(f.bases[0].instructions, /visual_hint/);
    assert.deepEqual(f.ctx.events, []);
    assert.match(
      f.messages[0],
      source === "camera"
        ? /short-lived marker.*live camera/
        : /Marked on screen/,
    );
  });

test("an unsuccessful live marker stays resumable and an immediate identical request is not ignored", async (t) => {
  for (const viaInk of [false, true]) {
    await t.test(viaInk ? "drawing redirect" : "direct locator", async (t) => {
      const request = {
        target: "手持物体上的 Logo",
        source: "camera",
        shape: "circle",
      };
      const results = [1, 2].map((n) => {
        const out = assistantCall(
          viaInk ? { operation: "clear" } : request,
          `marker-${n}`,
        );
        out.output[0].name = viaInk ? "screen_ink" : "visual_hint";
        // A validated ink intent used only to exercise its marker redirect.
        if (viaInk)
          out.output[0].arguments = JSON.stringify({
            requests: [
              {
                action: "clear",
                kind: "",
                text: "",
                position: "",
                strokes: [],
              },
            ],
          });
        return out;
      });
      const f = setup(results);
      t.after(() => f.pilot.close());
      f.pilot.env.call = () => true;
      f.pilot.env.callAssist = () => false;
      f.pilot.env.camera = () => true;
      f.pilot.env.speaker = { id: "owner", role: "owner" };
      let attempts = 0;
      f.pilot.env.locateHint = () => ({
        shown: ++attempts === 2,
        source: "camera",
      });
      if (viaInk)
        f.pilot.env.screenInk = () => ({ applied: false, location: request });
      await f.pilot.ask("Logo在哪里");
      assert.deepEqual(f.errors, []);
      const scope = f.pilot.callScope("owner");
      assert.equal(f.pilot.harness.goalCurrent(scope).status, "paused");
      assert.equal(f.pilot.memory.turns.at(-1).status, "paused");
      assert.equal(f.pilot.memory.turns.at(-1).uncertain, true);
      await f.pilot.ask("Logo在哪里");
      assert.deepEqual(f.errors, []);
      assert.equal(attempts, 2);
      assert.equal(f.requests.length, 2);
      assert.equal(f.pilot.harness.goalCurrent(scope).status, "completed");
      assert.deepEqual(f.ctx.events, []);
      assert.match(f.messages[0], /couldn't locate/);
      assert.match(f.messages[1], /short-lived marker/);
    });
  }
});

test("guest, stale goal, mixed and malformed marker tools cannot show or execute input", async (t) => {
  for (const scenario of [
    "guest",
    "stale",
    "superseded",
    "invalid",
    "mixed",
    "desktop-in-call",
  ]) {
    const output = assistantCall({
      target: "头发",
      source: "camera",
      shape: scenario === "invalid" ? "click" : "circle",
    });
    output.output[0].name = "visual_hint";
    if (scenario === "mixed")
      output.output.push(...batch(2, "click 10,20").output);
    const f = setup([
      scenario === "desktop-in-call" ? batch(1, "click 10,20") : output,
    ]);
    t.after(() => f.pilot.close());
    f.pilot.env.call = () => true;
    f.pilot.env.callAssist = () => false;
    f.pilot.env.camera = () => true;
    f.pilot.env.speaker = {
      id: scenario === "guest" ? "visitor" : "owner",
      role: scenario === "guest" ? "guest" : "owner",
    };
    let markers = 0;
    f.pilot.env.locateHint = () => {
      markers++;
      return { shown: true };
    };
    if (["stale", "superseded"].includes(scenario)) {
      const scope = f.pilot.callScope("owner");
      f.pilot.harness.intent("circle hair", { scope });
      const send = f.pilot.wire.send;
      f.pilot.wire.send = async (...args) => {
        const result = await send(...args);
        if (scenario === "stale") f.pilot.pause();
        else f.pilot.harness.intent("new question", { scope });
        return result;
      };
    }
    await f.pilot.ask("把头发标出来");
    assert.equal(markers, 0, scenario);
    assert.deepEqual(f.ctx.events, [], scenario);
    if (scenario === "guest") assert.equal(f.bases[0].allowLocate, undefined);
  }
});

for (const source of ["screen", "camera"])
  test(`marker grounding receives original request plus ${source} clarification`, async (t) => {
    const ask = assistantCall(
      { question: "圈左边还是右边的杯子？", options: ["左边", "右边"] },
      "ask-location",
    );
    ask.output[0].name = "ask_user";
    const mark = assistantCall(
      { target: "左边的杯子", source, shape: "circle" },
      "mark-location",
    );
    mark.output[0].name = "visual_hint";
    const f = setup([ask, mark]);
    t.after(() => f.pilot.close());
    if (source === "camera") {
      f.pilot.env.call = () => true;
      f.pilot.env.callAssist = () => false;
      f.pilot.env.camera = () => true;
      f.pilot.env.speaker = { id: "owner", role: "owner" };
    }
    f.pilot.c.askUser = async () => "左边";
    let context;
    f.pilot.env.locateHint = (_request, _signal, _token, text) => {
      context = JSON.parse(text);
      return { shown: true, source };
    };
    const text =
      source === "screen" ? "请在屏幕上圈出杯子" : "把视频里的杯子圈一下";
    await f.pilot.ask(text);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(context, {
      request: text,
      clarification: [
        {
          question: "圈左边还是右边的杯子？",
          options: ["左边", "右边"],
          userAnswer: "左边",
        },
      ],
    });
    assert.deepEqual(f.ctx.events, []);
    assert.equal(f.requests.length, 2);
    assert.equal(f.bases[0].allowQuestions, true);
    assert.equal(f.frames(), 2);
  });

test("camera clarification in prose retains the original marker query without an extra rewrite request", async (t) => {
  const marker = assistantCall({
    target: "右边的笔",
    source: "camera",
    shape: "circle",
  });
  marker.output[0].name = "visual_hint";
  const f = setup([
    {
      status: "completed",
      output: [{ type: "message", content: [{ text: "左边还是右边？" }] }],
    },
    marker,
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.call = () => true;
  f.pilot.env.camera = () => true;
  f.pilot.env.speaker = { id: "owner", role: "owner" };
  f.pilot.c.askUser = async () => "右边";
  let context;
  f.pilot.env.locateHint = (_request, _signal, _token, text) => {
    context = JSON.parse(text);
    return { shown: true, source: "camera" };
  };
  await f.pilot.ask("把笔圈一下");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(context, {
    request: "把笔圈一下",
    clarification: [
      { question: "左边还是右边？", options: [], userAnswer: "右边" },
    ],
  });
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.ctx.events, []);
});

test("focusclick batches stay atomic and cannot smuggle activation or typing", async () => {
  const { planBatch } = require("../app/pilot/dsl");
  const command = "focusclick 420,510\npress tab\ninspect";
  for (const platform of ["darwin", "win32"]) {
    const planned = planBatch(command, platform, true);
    assert.equal(planned.steps.length, 3);
    assert.equal(planned.steps[0].focusAnchor, true);
    assert.equal(planned.discarded, undefined);
  }
  for (const suffix of [
    "",
    "press enter",
    "press tab\npress tab",
    'press tab\ntype "draft"',
    "press tab\nclick 600,400",
  ]) {
    const ctx = env();
    await assert.rejects(run("focusclick 420,510\n" + suffix, ctx));
    assert.deepEqual(ctx.events, []);
  }
});

const blankGrounding = () => ({
  source: "consensus",
  x: 420,
  y: 510,
  confidence: 0.95,
  votes: 2,
  targetVotes: 2,
  role: "action",
  label: "safe document background",
  box: [400, 490, 440, 530],
});
function focusFixture(outputs) {
  const f = setup(outputs);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Safari";
  f.pilot.env.foregroundApp = () => "Safari";
  f.pilot.env.ground = async () => blankGrounding();
  return f;
}

test("a verified blank anchor and Tab need a fresh target read and cannot finish from preparation", async () => {
  const f = focusFixture([
    batch(1, "focusclick 420,510\npress tab\ninspect"),
    batch(2, 'done "opened"'),
    batch(3, 'done "opened"'),
  ]);
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("点击这条新闻");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([name]) => name === "click").length, 1);
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "key"),
    [["key", "tab"]],
  );
  assert.deepEqual(f.messages, []);
  assert(
    f.pilot.harness
      .goalCurrent()
      .blockers.some((b) => b.key === "keyboard-focus" && !b.resolved),
  );
  await f.pilot.ask("继续");
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.pending, true, "resume must not forget preparation");
});

test("the next verified activation resolves focus preparation rather than replaying the anchor", async () => {
  const f = focusFixture([
    batch(1, "focusclick 420,510\npress tab\ninspect"),
    batch(2, "press enter\ninspect"),
    batch(3, 'done "opened"'),
  ]);
  await f.pilot.ask("点击这条新闻");
  assert.deepEqual(f.errors, []);
  assert.match(
    checkpointContext(f.requests[1][1]).goal.blockers[0].reason,
    /Inspect the current focus ring/,
  );
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "key"),
    [
      ["key", "tab"],
      ["key", "enter"],
    ],
  );
  assert.equal(f.ctx.events.filter(([name]) => name === "click").length, 1);
  assert.equal(f.messages.at(-1), "opened");
  assert.equal(f.pilot.pending, false);
});

test("focus anchors fail closed without independent blank-patch evidence or outside a browser", async () => {
  for (const mode of [
    "disabled",
    "wrong-role",
    "wrong-label",
    "low-confidence",
    "no-confidence",
    "no-target-votes",
    "wrong-app",
    "unknown-app",
  ]) {
    const f = focusFixture([
      batch(1, "focusclick 420,510\npress tab"),
      batch(2, 'done "opened"'),
    ]);
    if (mode === "disabled") delete f.pilot.env.ground;
    else
      f.pilot.env.ground = async () => ({
        ...blankGrounding(),
        ...(mode === "wrong-role" && { role: "navigation" }),
        ...(mode === "wrong-label" && { label: "article" }),
        ...(mode === "low-confidence" && { confidence: 0.6 }),
        ...(mode === "no-confidence" && { confidence: undefined }),
        ...(mode === "no-target-votes" && { targetVotes: 0 }),
      });
    if (["wrong-app", "unknown-app"].includes(mode)) {
      f.pilot.env.app = () => (mode === "wrong-app" ? "WeChat" : "");
      f.pilot.env.foregroundApp = f.pilot.env.app;
    }
    await f.pilot.ask("点击这条新闻");
    assert.deepEqual(f.ctx.events, [], mode);
    assert.notEqual(f.messages.at(-1), "opened", mode);
  }
});

test("cancelled focus grounding cannot click into a replacement goal", async () => {
  const entered = Promise.withResolvers(),
    late = Promise.withResolvers();
  const f = focusFixture([
    batch(1, "focusclick 420,510\npress tab"),
    batch(2, 'done "new task"'),
  ]);
  f.pilot.env.ground = () => {
    entered.resolve();
    return late.promise;
  };
  const old = f.pilot.ask("点击这条新闻");
  await entered.promise;
  await f.pilot.ask("讲个笑话");
  const goal = f.pilot.harness.goalCurrent();
  late.resolve(blankGrounding());
  await old;
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.pilot.harness.goalCurrent(), goal);
});

test("selection-only inspection feeds the next edit decision without implicit submission", async () => {
  const f = focusFixture([
    batch(
      1,
      "hotkey cmd+a\npress left\nkeydown shift\npress right\npress right\npress right\nkeyup shift\ninspect",
    ),
    batch(2, "inspect 700,900,300,100"),
    batch(3, "press backspace\ninspect"),
    batch(4, 'done "保留了数字"'),
  ]);
  await f.pilot.ask("输入框里把汉字删掉，保留数字");
  assert.deepEqual(f.errors, []);
  for (const index of [1, 2]) {
    const context = checkpointContext(f.requests[index][1]);
    assert.match(context.keyboardHint, /Selection is NOT deletion/);
    assert.match(context.hotkeys.tips[0], /backspace ONCE/);
  }
  assert.equal(checkpointContext(f.requests[3][1]).keyboardHint, undefined);
  assert.equal(
    f.ctx.events.filter(([kind, key]) => kind === "key" && key === "backspace")
      .length,
    1,
  );
  assert(
    !f.ctx.events.some(
      ([kind, key]) => kind === "key" && ["enter", "delete"].includes(key),
    ),
  );
  assert.equal(f.messages.at(-1), "保留了数字");
});

test("compound interjections preserve an in-flight restore goal without another POST or clarification", async () => {
  const entered = Promise.withResolvers(),
    finish = Promise.withResolvers();
  const f = setup([]);
  f.pilot.wire.send = async () => {
    entered.resolve();
    return finish.promise;
  };
  const running = f.pilot.ask("恢复新闻网站");
  await entered.promise;
  const goal = f.pilot.harness.goalCurrent();
  const active = f.pilot.run;
  await f.pilot.ask("嗯 哎呀");
  assert.equal(f.pilot.run, active);
  assert.deepEqual(f.pilot.harness.goalCurrent(), goal);
  finish.resolve(batch(1, 'done "恢复了"'));
  await running;
  assert.deepEqual(f.errors, []);
});

test("meaningful tool results finish their own TTS token instead of being suppressed as result", async () => {
  const f = setup([
    batch(1, "press tab\ninspect"),
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [
            { type: "output_text", text: "已打开所选文章，正文显示在右侧。" },
          ],
        },
      ],
    },
  ]);
  const finished = [];
  f.pilot.c.streamReply = () => true;
  f.pilot.c.finishReply = (text, token) => finished.push({ text, token });
  let details;
  f.pilot.c.done = (_text, value) => {
    details = value;
  };
  const send = f.pilot.wire.send;
  let round = 0;
  f.pilot.wire.send = async (...args) => {
    if (++round === 2) args[7]?.text?.("已打开所选文章，正文显示在右侧。");
    return send(...args);
  };
  await f.pilot.ask("点击这篇文章");
  assert.deepEqual(f.errors, []);
  assert.equal(finished.length, 1);
  assert.equal(finished[0].text, "已打开所选文章，正文显示在右侧。");
  assert.equal(details.kind, "result");
  assert.equal(details.streamed, true);
  assert.equal(details.replyToken, finished[0].token);
});

test("focus preparation cannot bypass guest or preview authority", async () => {
  for (const mode of ["guest", "preview"]) {
    const f = focusFixture([
      batch(1, "focusclick 420,510\npress tab\ninspect"),
    ]);
    if (mode === "guest") {
      f.pilot.env.call = () => true;
      f.pilot.env.callAssist = () => true;
      f.pilot.env.speaker = { id: "guest-1", role: "guest" };
    } else f.pilot.env.preview = () => true;
    await f.pilot.ask("点击这条新闻");
    assert.deepEqual(f.ctx.events, [], mode);
  }
});

test("continued owner instruction survives the ledger and reaches both brain and task-focused eyes", async (t) => {
  const f = setup([batch(1, "scroll 350")]);
  t.after(() => f.pilot.close());
  f.pilot.goal = "打开当前论文";
  f.pilot.pending = true;
  f.pilot.seedGoal("desktop", f.pilot.goal, { status: "paused" });
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "continue",
  });
  f.pilot.env.verifyViewport = async (input) => {
    assert.equal(input.request, "滑到论文的实验部分");
    assert.equal(input.goal, "打开当前论文");
    return {
      kind: "seek",
      outcome: "reached",
      evidence: "正文标题 5.1 Experimental Setup 位于视口中央",
    };
  };
  await f.pilot.ask("滑到论文的实验部分");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.pilot.harness.goalCurrent().latestInstruction,
    "滑到论文的实验部分",
  );
  assert.equal(
    checkpointContext(f.requests[0][1]).latestInstruction,
    "滑到论文的实验部分",
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert.match(f.messages.at(-1), /target is visible/);
});

test("paper trace: post-scroll arrival preempts a slow draft and no second scroll or provisional speech escapes", async (t) => {
  const f = setup([batch(1, "scroll 350"), batch(2, "scroll 350")]);
  t.after(() => f.pilot.close());
  let sent = false,
    reviews = 0;
  const scroll = f.ctx.driver.scroll;
  f.ctx.driver.scroll = (...args) => {
    sent = true;
    scroll(...args);
  };
  f.pilot.env.capture.frame = async () => ({
    meta: { frameTime: performance.now() },
    images: [sent ? "experiment-body" : "previous-section"],
  });
  f.pilot.env.sample = () => scrollSample(sent ? 5 : 0);
  const entered = Promise.withResolvers(),
    late = Promise.withResolvers(),
    eye = Promise.withResolvers();
  f.pilot.env.verifyViewport = async () =>
    ++reviews === 1
      ? { kind: "seek", outcome: "not-reached", evidence: "当前是方法章节" }
      : eye.promise;
  const send = f.pilot.wire.send;
  let obsoleteSignal;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) {
      obsoleteSignal = args[3];
      args[6].feed("id2", "scroll 350\n");
      args[7]?.text?.("继续往下滚动，尚未到达。");
      entered.resolve();
      await late.promise;
    }
    return result;
  };
  const spoken = [];
  f.pilot.c.streamReply = (text) => {
    spoken.push(text);
    return true;
  };
  const running = f.pilot.ask("滑到论文的实验部分");
  await entered.promise;
  eye.resolve({
    kind: "seek",
    outcome: "reached",
    evidence: "正文标题 Experimental Setup 可见",
  });
  await running;
  assert(obsoleteSignal.aborted);
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 1);
  assert.equal(f.requests.length, 2);
  assert.equal(reviews, 2);
  assert.equal(f.pilot.pending, false);
  assert.match(f.messages.at(-1), /target is visible/);
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 1);
  assert.deepEqual(spoken, []);
});

test("uncertain viewport reviews have a bounded passive retry and cannot certify a planner's done", async (t) => {
  for (const outcome of ["uncertain", "not-reached"]) {
    const f = setup([batch(1, 'done "已到达"'), batch(2, "scroll 350")]);
    t.after(() => f.pilot.close());
    let checks = 0;
    f.pilot.env.verifyViewport = async () => {
      checks++;
      return { kind: "seek", outcome, evidence: "目录/标题不可辨认" };
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("滑到论文的实验部分");
    assert.deepEqual(f.errors, []);
    assert.equal(f.ctx.events.length, outcome === "not-reached" ? 1 : 0);
    assert.deepEqual(f.messages, []);
    assert.equal(checks, 2);
    assert.equal(f.pilot.pending, true);
  }
});

test("owner cancellation beats late viewport evidence and a noncooperative plan", async (t) => {
  const f = setup([batch(1, "scroll 350")]);
  t.after(() => f.pilot.close());
  const eye = Promise.withResolvers(),
    entered = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.verifyViewport = () => eye.promise;
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    entered.resolve();
    await late.promise;
    return result;
  };
  const running = f.pilot.ask("滑到论文的实验部分");
  await entered.promise;
  f.pilot.pause();
  await running;
  eye.resolve({ kind: "seek", outcome: "reached", evidence: "旧画面" });
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.ctx.events.length, 0);
  assert(!f.messages.some((m) => /target is visible/.test(m)));
});

test("usage settlement precedes streamed scroll dispatch, including a full prefix already received", async (t) => {
  for (const tokens of [10, 4]) {
    const result = batch(1, "scroll 350\ninspect");
    result.usage = { total_tokens: tokens };
    const f = setup([result, batch(2, 'done "已滚动"')]);
    t.after(() => f.pilot.close());
    f.pilot.settings.tokens = 10;
    const send = f.pilot.wire.send;
    f.pilot.wire.send = async (...args) => {
      const r = await send(...args);
      if (f.requests.length === 1) {
        args[6].feed("id1", "scroll 350\n");
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(
          f.ctx.events.length,
          0,
          "unknown usage cannot authorize early input",
        );
      }
      return r;
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("查看论文");
    assert.equal(
      f.ctx.events.filter(([op]) => op === "scroll").length,
      tokens === 10 ? 0 : 1,
    );
    assert.deepEqual(
      f.errors,
      tokens === 10 ? ["Task token budget reached."] : [],
    );
  }
});

test("late viewport arrival cannot survive a page, foreground, display or widespread pixel change", async (t) => {
  for (const change of [
    "page",
    "foreground",
    "display",
    "pixels",
    "display-during-sample",
  ]) {
    const f = setup([batch(1, "scroll 350"), batch(2, "scroll 350")]);
    t.after(() => f.pilot.close());
    let epoch = 0,
      display = 0,
      checking = false;
    const reports = [];
    f.pilot.env.diagnose = (event, value) => reports.push({ event, ...value });
    f.pilot.env.foregroundIdentity = () => ({
      pid: change === "foreground" ? 10 + epoch : 10,
      bundle: "browser",
    });
    f.pilot.env.foregroundPage = async () => ({
      url: `https://example.test/${change === "page" ? epoch : 0}`,
      pid: 10,
      bundle: "browser",
    });
    f.pilot.env.displayRevision = () => display;
    f.pilot.env.capture.frame = async () => {
      checking = false;
      return {
        meta: { frameTime: performance.now() },
        images: [String(epoch)],
      };
    };
    f.pilot.env.sample = () => {
      if (change === "display-during-sample" && !checking) display++;
      checking = true;
      return new Uint8Array(5760).fill(change === "pixels" ? epoch * 80 : 0);
    };
    f.pilot.env.verifyViewport = async () => {
      epoch++;
      if (change === "display") display++;
      return { kind: "seek", outcome: "reached", evidence: "旧实验章节标题" };
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("滑到论文的实验部分");
    assert.deepEqual(f.errors, [], change);
    assert.equal(f.ctx.events.length, 0, change);
    assert(f.pilot.pending, change);
    assert(!f.messages.some((m) => /target is visible/.test(m)), change);
    assert(
      !reports.some(
        (r) => r.event === "viewport-feedback" && r.state === "completed",
      ),
      change,
    );
    assert(
      reports.some((r) => r.reason === "viewport-context-changed"),
      change,
    );
  }
});

test("a newer Goal revision aborts both the eye and brain and retires late arrival", async (t) => {
  const f = setup([batch(1, "scroll 350")]);
  t.after(() => f.pilot.close());
  const ready = Promise.withResolvers(),
    eye = Promise.withResolvers(),
    late = Promise.withResolvers();
  let eyeSignal;
  f.pilot.env.verifyViewport = (input) => {
    eyeSignal = input.signal;
    ready.resolve();
    return eye.promise;
  };
  f.pilot.wire.send = () => late.promise;
  const running = f.pilot.ask("滑到论文的实验部分");
  await ready.promise;
  f.pilot.harness.resumeGoal({ instruction: "不要滚动，改为查看参考文献" });
  await running;
  assert(eyeSignal.aborted);
  eye.resolve({ kind: "seek", outcome: "reached", evidence: "旧实验标题" });
  late.resolve(batch(1, "scroll 350"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.ctx.events.length, 0);
  assert(!f.messages.some((m) => /target is visible/.test(m)));
  assert.equal(
    f.pilot.harness.goalCurrent().latestInstruction,
    "不要滚动，改为查看参考文献",
  );
});

test("guest, read-only question and preview never start the action-authorizing viewport path", async (t) => {
  for (const mode of ["guest", "question", "preview"]) {
    const f = setup([batch(1, 'done "ok"')]);
    t.after(() => f.pilot.close());
    let reviews = 0;
    f.pilot.env.verifyViewport = () => {
      reviews++;
      throw Error("must not run");
    };
    if (mode === "guest") {
      f.pilot.env.call = () => true;
      f.pilot.env.callAssist = () => true;
      f.pilot.env.speaker = { id: "visitor", role: "guest" };
    } else if (mode === "preview") f.pilot.env.preview = () => true;
    await f.pilot.ask(
      mode === "question" ? "屏幕上是什么内容？" : "找到这篇文章的实验部分",
    );
    assert.equal(reviews, 0, mode);
    assert.equal(f.ctx.events.length, 0, mode);
  }
});

test("the scoped clarification reaches the eye; independent arrival wins even over a malformed fast draft", async (t) => {
  const ask = assistantCall(
    { question: "哪个章节？", options: ["实验部分", "参考文献"] },
    "section-choice",
  );
  ask.output[0].name = "ask_user";
  const f = setup([ask, { output: [] }]);
  t.after(() => f.pilot.close());
  f.pilot.c.askUser = async () => "实验部分";
  let checks = 0;
  f.pilot.env.verifyViewport = async (input) => {
    if (++checks === 1)
      return { kind: "other", outcome: "uncertain", evidence: "目标待确认" };
    assert.equal(input.choices.at(-1).answer, "实验部分");
    return { kind: "seek", outcome: "reached", evidence: "正文实验部分" };
  };
  await f.pilot.ask("找到刚才说的章节");
  assert.equal(checks, 2);
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.length, 0);
  assert.match(f.messages.at(-1), /target is visible/);
});

test("a failed viewport lane does not invent a seek or certify a planner's done", async (t) => {
  const f = setup([batch(1, 'done "完成了"')]);
  t.after(() => f.pilot.close());
  const reports = [];
  f.pilot.env.diagnose = (event, value) => reports.push({ event, ...value });
  f.pilot.env.verifyViewport = async () => {
    throw Error("route unavailable");
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("滑到论文的实验部分");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.length, 0);
  assert.deepEqual(f.messages, []);
  assert(reports.some((r) => r.reason === "viewport-unavailable"));
});

test("ample reservation preserves early input; unexpected provider overrun records the committed prefix without replay", async (t) => {
  for (const overrun of [false, true]) {
    const result = batch(1, "move 400,500\ninspect");
    result.usage = { total_tokens: overrun ? 300000 : 100 };
    const f = setup([result, batch(2, 'done "ok"')]);
    t.after(() => f.pilot.close());
    f.pilot.settings.tokens = 250000;
    let earlyMoves = 0;
    const trace = [],
      reports = [];
    f.pilot.env.trace = (row) => trace.push(row);
    f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
    const send = f.pilot.wire.send;
    f.pilot.wire.send = async (...args) => {
      const r = await send(...args);
      if (f.requests.length === 1) {
        args[6].feed("id1", "move 400,500\n");
        await args[6].queue;
        earlyMoves = f.ctx.events.filter(([op]) => op === "move").length;
        assert(earlyMoves > 0, "input starts before EOF with ample allowance");
        assert.equal(args[6].receipt.completed, 1);
      }
      return r;
    };
    await f.pilot.ask("移动鼠标，然后查看页面");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.ctx.events.filter(([op]) => op === "move").length,
      earlyMoves,
    );
    if (overrun) {
      assert.equal(f.requests.length, 1);
      assert.match(f.messages.at(-1), /Actions completed/);
      assert(
        trace.some((row) => row.state === "interrupted" && row.completed === 1),
      );
      assert(!trace.some((row) => row.state === "rejected"));
      assert(
        reports.some(
          (row) =>
            row.reason === "task-token-budget" &&
            row.completedCount === 1 &&
            row.tokenReserve > 0,
        ),
      );
    }
  }
});

test("ink, location and assistant effects obey the same usage settlement barrier", async (t) => {
  for (const tool of ["screen_ink", "visual_hint", "assistant"]) {
    const result = assistantCall(
      tool === "screen_ink"
        ? { requests: [{ action: "art", kind: "tree" }] }
        : tool === "visual_hint"
          ? { target: "标题", source: "screen", shape: "circle" }
          : { action: "reply_voice", enabled: false, target: "" },
    );
    result.output[0].name = tool;
    result.usage = { total_tokens: 10 };
    const f = setup([result]);
    t.after(() => f.pilot.close());
    f.pilot.settings.tokens = 10;
    let effects = 0;
    f.pilot.env.screenInk =
      f.pilot.env.visualHint =
      f.pilot.env.assistant =
        () => {
          effects++;
        };
    await f.pilot.ask("在屏幕上标记目标");
    assert.equal(effects, 0, tool);
    assert.equal(f.ctx.events.length, 0, tool);
    assert.deepEqual(f.errors, ["Task token budget reached."], tool);
  }
});

test(
  "fresh arrival preempts an unfinished speculative plan, not only a newly started one",
  { timeout: 3000 },
  async (t) => {
    const f = setup([]);
    t.after(() => f.pilot.close());
    const entered = Promise.withResolvers(),
      late = Promise.withResolvers();
    f.pilot.wire.send = () => {
      entered.resolve();
      return late.promise;
    };
    const preview = f.pilot.speculate("滑到论文的实验部分", {
      start: 1,
      end: 2,
      partial: true,
    });
    await entered.promise;
    f.pilot.env.verifyViewport = async () => ({
      kind: "seek",
      outcome: "reached",
      evidence: "正文实验章节",
    });
    await f.pilot.ask("滑到论文的实验部分");
    assert(preview.controller.signal.aborted);
    assert.deepEqual(f.errors, []);
    assert.match(f.messages.at(-1), /target is visible/);
    late.resolve(batch(1, "scroll 350"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.ctx.events.length, 0);
  },
);

test("pure resume preserves the latest directive, not the literal word continue", async (t) => {
  const f = setup([batch(1, 'done "到达"')]);
  t.after(() => f.pilot.close());
  f.pilot.goal = "打开当前论文";
  f.pilot.pending = true;
  f.pilot.seedGoal("desktop", f.pilot.goal, { status: "paused" });
  f.pilot.harness.resumeGoal({ instruction: "滑到论文的实验部分" });
  f.pilot.harness.pauseGoal();
  f.pilot.env.verifyViewport = async ({ request }) => {
    assert.equal(request, "滑到论文的实验部分");
    return { kind: "seek", outcome: "reached", evidence: "正文实验章节" };
  };
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.pilot.harness.goalCurrent().latestInstruction,
    "滑到论文的实验部分",
  );
  assert.equal(
    checkpointContext(f.requests[0][1]).latestInstruction,
    "滑到论文的实验部分",
  );
  assert.match(f.messages.at(-1), /target is visible/);
});

test("live nudge trace: a completed goal followed by 再往下一点 dispatches once and stops on fresh movement", async (t) => {
  const f = setup([
    batch(1, "scroll 400"),
    batch(2, "scroll 300"),
    batch(3, "scroll 300"),
  ]);
  t.after(() => f.pilot.close());
  let count = 0;
  const scroll = f.ctx.driver.scroll;
  f.ctx.driver.scroll = (...args) => {
    count++;
    scroll(...args);
  };
  f.pilot.env.sample = () => scrollSample(count * 5);
  await f.pilot.ask("带往下一点");
  assert.equal(count, 1);
  await f.pilot.ask("再往下一点");
  assert.deepEqual(f.errors, []);
  assert.match(f.pilot.goal, /User update: 再往下一点/);
  assert.equal(count, 2);
  assert.equal(
    f.requests.length,
    2,
    "no extra brain round or third wheel after the eye verifies movement",
  );
  assert.equal(f.pilot.pending, false);
});

test("page reading and Chinese-to-English translation deliver plain replies with no desktop input", async (t) => {
  for (const replyMode of ["read-aloud", "translation"])
    for (const speech of [false, true]) {
      const text =
        replyMode === "read-aloud"
          ? "新闻正文第一句。第二句。"
          : "See you tomorrow.";
      const f = setup([
        {
          status: "completed",
          output: [
            {
              type: "message",
              status: "completed",
              content: [{ type: "output_text", text }],
            },
          ],
        },
      ]);
      t.after(() => f.pilot.close());
      f.pilot.env.platform = "darwin";
      f.pilot.env.reviewTurn = async () => ({ mode: "answer", replyMode });
      f.pilot.env.outputChannels = () => ({ speech });
      f.pilot.env.webDigest = () => ({
        url: "https://example.test/article",
        text: "compact",
        truncated: true,
        reading: {
          text,
          truncated: false,
          textScope: "article-or-main-source",
        },
      });
      const delivered = [];
      f.pilot.c.streamReply = () => speech;
      f.pilot.c.finishReply = (value) => delivered.push(value);
      await f.pilot.ask(
        replyMode === "read-aloud"
          ? "把这条新闻从头到尾念一遍"
          : "请翻译成英文并念出来：明天见",
      );
      assert.deepEqual(f.errors, []);
      assert.equal(
        f.ctx.events.length,
        0,
        "no clipboard, shortcuts, clicks or scroll to produce speech",
      );
      assert.equal(f.messages.at(-1), text);
      const context = checkpointContext(f.requests[0][1]);
      assert.equal(context.outputContract.speech, speech);
      assert.equal(context.intentReview.replyMode, replyMode);
      assert.equal(
        context.webPage.text,
        replyMode === "read-aloud" ? text : "compact",
      );
      assert.equal(f.bases[0].tool_choice, "none");
      assert.equal(
        f.bases[0].max_output_tokens,
        replyMode === "read-aloud" ? 8192 : 2048,
      );
    }
});

for (const recovery of ["bus", "settings", "checkpoint", "call"])
  test(`resumed ${recovery} task initializes shared memory before the output lane`, async (t) => {
    const passage = assistantCall(
      { frame: 1, text: "当前页面的正文。" },
      "read",
    );
    passage.output[0].name = "read_passage";
    const f = setup([passage, batch(2, 'done "已读完当前正文。"')]);
    t.after(() => f.pilot.close());
    f.pilot.env.platform = "darwin";
    f.pilot.env.visualSession = true;
    const heard = [];
    f.pilot.c.deliverPassage = async (text) => {
      heard.push(text);
      return { spoken: true };
    };
    const bus = f.pilot.harness;
    if (recovery === "checkpoint") {
      const { VisualSession } = require("../app/pilot/visual-session");
      assert(f.pilot.restore(new VisualSession("念当前新闻").snapshot()));
    } else {
      bus.beginGoal("念当前新闻");
      bus.pauseGoal("settings");
      if (recovery === "settings") {
        // A resumed authoritative goal may have no matching local snapshot.
        assert.equal(
          f.pilot.restoreTask({ goal: "念当前新闻", pending: true }),
          false,
        );
      } else if (recovery === "call") {
        f.pilot.beginConversationScope(f.pilot.callSpeaker());
        f.pilot.endConversationScope();
      }
    }
    // This resumed task already had a user-admitted source-reading duty.
    // A planner tool call alone may no longer manufacture one.
    bus.updateTaskContract({ replyMode: "read-aloud" }, bus.goalToken());
    assert.equal(f.pilot.taskMemory, undefined);
    await f.pilot.ask("继续");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(heard, ["当前页面的正文。"]);
    assert.equal(f.requests.length, 2);
    const state = checkpointContext(f.requests[1][1]);
    assert.equal(state.outputProgress.outputs[0].text, heard[0]);
    assert.equal(state.outputProgress.outputs[0].state, "delivered");
    assert.equal(bus.goalCurrent().status, "completed");
    assert.equal(bus.work.active.size, 0);
    assert.equal(f.pilot.run, null);
  });

test("resume retains shared output receipts and progress instead of creating an isolated journal", async (t) => {
  const passage = assistantCall({ frame: 1, text: "下一段正文。" }, "read");
  passage.output[0].name = "read_passage";
  const f = setup([passage, batch(2, 'done "已读完。"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  const bus = f.pilot.harness;
  bus.beginGoal("念当前新闻");
  bus.pauseGoal("settings");
  f.pilot.goal = "念当前新闻";
  f.pilot.pending = true;
  f.pilot.evidenceToken = bus.goalToken();
  f.pilot.progress = 3;
  const memory = (f.pilot.taskMemory = {
    ...require("../app/pilot/task-memory").newTaskMemory(),
    outputJournal: {
      owner: bus.goalToken(),
      serial: 1,
      rows: [
        {
          id: 1,
          purpose: "reading",
          text: "已读过的正文。",
          source: { kind: "screen", frame: 1 },
          state: "delivered",
          channel: "speech",
        },
      ],
    },
  });
  memory.taskContract = { ...bus.goalToken(), replyMode: "read-aloud" };
  bus.updateTaskContract(memory.taskContract, bus.goalToken());
  const heard = [];
  f.pilot.c.deliverPassage = async (text) => {
    assert.equal(f.pilot.taskMemory, memory);
    heard.push(text);
    return { spoken: true };
  };
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(heard, ["下一段正文。"]);
  assert.equal(f.pilot.progress, 3);
  assert.deepEqual(
    memory.outputJournal.rows.map((row) => [row.id, row.text, row.state]),
    [
      [1, "已读过的正文。", "delivered"],
      [2, "下一段正文。", "delivered"],
    ],
  );
  assert.equal(bus.goalCurrent().status, "completed");
});

test("compound reading overlaps speech with one page acquisition and does not finish at a scroll subgoal", async (t) => {
  const passage = (frame, text) => {
    const call = assistantCall({ frame, text }, "read-" + frame);
    call.output[0].name = "read_passage";
    return call;
  };
  const f = setup([
    passage(1, "第一段正文。"),
    batch(2, "scroll 350"),
    passage(3, "第二段正文。"),
    batch(4, 'done "已读完可获取正文。"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
    // A buggy router must not make scrolling alone finish the reading.
    completion: { kind: "scroll", direction: "down", amount: "one" },
  });
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.filter(([op]) => op === "scroll").length * 5);
  const reading = Promise.withResolvers(),
    scrolled = Promise.withResolvers();
  const heard = [];
  f.pilot.c.deliverPassage = async (text) => {
    heard.push(text);
    if (heard.length === 1) await reading.promise;
    return { spoken: true };
  };
  const scroll = f.ctx.driver.scroll;
  f.ctx.driver.scroll = (...args) => {
    scroll(...args);
    scrolled.resolve();
  };
  const running = f.pilot.ask("往下翻页并把这篇文章念完");
  await scrolled.promise;
  assert.deepEqual(
    heard,
    ["第一段正文。"],
    "hand moves while first passage is playing",
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "active");
  assert.equal(f.messages.length, 0);
  reading.resolve();
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(heard, ["第一段正文。", "第二段正文。"]);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 1);
  assert.equal(f.requests.length, 4);
  assert(f.bases[0].allowReadPassage);
  assert.match(f.bases[0].instructions, /read_passage/);
  assert.equal(
    checkpointContext(f.requests[1][1]).readingProgress.passages[0].state,
    "queued",
  );
  assert.equal(
    checkpointContext(f.requests[3][1]).intentReview.completion,
    undefined,
  );
  assert.equal(
    f.pilot.harness.goalCurrent().status,
    "completed",
    JSON.stringify(f.messages),
  );
});

test("new input during a reading passage retires the old mouth and cannot dispatch later scrolling", async (t) => {
  const call = assistantCall({ frame: 1, text: "正文。" }, "reading");
  call.output[0].name = "read_passage";
  const f = setup([call, batch(2, "scroll 300")]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  const began = Promise.withResolvers();
  let signal;
  f.pilot.c.deliverPassage = (_, token) => {
    signal = token.signal;
    began.resolve();
    return new Promise((resolve, reject) =>
      token.signal.addEventListener(
        "abort",
        () => reject(token.signal.reason),
        { once: true },
      ),
    );
  };
  const running = f.pilot.ask("翻页并念新闻");
  await began.promise;
  f.pilot.pause();
  await running;
  assert(signal.aborted);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert.deepEqual(f.errors, []);
});

test("eye feedback repairs a missing router duty through the bus before stale hand input commits", async (t) => {
  const passage = (frame, text) => {
    const call = assistantCall({ frame, text }, "reading-" + frame);
    call.output[0].name = "read_passage";
    return call;
  };
  const f = setup([
    batch(1, "scroll 500"), // discarded proposal for an obsolete subgoal
    passage(2, "未核验意图的陈旧正文。"),
    passage(20, "首段来源文字。"),
    batch(3, "scroll 300"),
    passage(4, "中段来源文字。"),
    batch(5, "scroll 300"),
    passage(6, "末段来源文字。"),
    batch(7, 'done "可见正文已读完。"'),
  ]);
  t.after(() => f.pilot.close());
  dynamicReadingFrames(f);
  let taskReviews = 0;
  f.pilot.env.verifyTask = async ({ taskContract, readingProgress }) => {
    if (++taskReviews === 1) {
      assert.equal(taskContract.proposals[0].state, "proposed");
      return taskResult(
        "continue",
        "The user's latest request includes source reading.",
        {
          proposalDecisions: [
            {
              replyMode: "read-aloud",
              decision: "adopt",
              reason: "User explicitly asked for passages, not just scrolling.",
            },
          ],
        },
      );
    }
    return taskResult("complete", "All requested source passages delivered.", {
      readingCoverage: {
        complete: true,
        outputIds: readingProgress.passages.map((r) => r.id),
        endEvidence: "Visible article boundary reached.",
      },
    });
  };
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "continue",
    completion: { kind: "scroll", direction: "down", amount: "one" },
  });
  let eyeCalls = 0;
  f.pilot.env.verifyViewport = async () => {
    eyeCalls++;
    await new Promise(setImmediate);
    return {
      kind: "other",
      outcome: "uncertain",
      requiredOutput: "read-aloud",
      evidence: "The latest request includes acquisition AND reading.",
    };
  };
  f.pilot.env.sample = () =>
    scrollSample(f.ctx.events.filter(([op]) => op === "scroll").length * 5);
  const playback = Promise.withResolvers(),
    moved = Promise.withResolvers();
  const heard = [];
  f.pilot.c.deliverPassage = async (text) => {
    heard.push(text);
    if (heard.length === 1) await playback.promise;
    return { completed: true, spoken: true };
  };
  const scroll = f.ctx.driver.scroll;
  f.ctx.driver.scroll = (...args) => {
    scroll(...args);
    moved.resolve();
  };
  const running = f.pilot.ask("逐段读这份文档，需要时翻页");
  await moved.promise;
  assert.deepEqual(heard, ["首段来源文字。"]);
  assert.equal(f.pilot.harness.goalCurrent().status, "active");
  playback.resolve();
  await running;
  assert.deepEqual(f.errors, []);
  assert.equal(
    eyeCalls,
    1,
    "stable interpretation does not cause repeated VLM reviews",
  );
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "scroll"),
    [
      ["scroll", 300, 0],
      ["scroll", 300, 0],
    ],
  );
  assert.deepEqual(heard, [
    "首段来源文字。",
    "中段来源文字。",
    "末段来源文字。",
  ]);
  const corrected = checkpointContext(f.requests[1][1]).taskContract;
  assert.equal(corrected.proposals[0].state, "proposed");
  const contract = f.pilot.harness.goalCurrent().taskContract;
  assert.equal(contract.proposals[0].state, "adopted");
  assert.equal(contract.completion, undefined);
  assert(contract.outputs.every((row) => row.state === "delivered"));
  assert.equal(
    taskReviews,
    2,
    "one independent interpretation review and one completion review",
  );
});

test("offering an output tool neither creates a reading duty nor suppresses ordinary streamed replies", async (t) => {
  const text = "已选中地址栏。";
  const f = setup([
    batch(1, "hotkey cmd+l"),
    {
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text }] }],
    },
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Safari";
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = async () => {
    throw Error("Unrequested reading");
  };
  const spoken = [];
  f.pilot.c.streamReply = (value) => {
    spoken.push(value);
    return true;
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const value = await send(...args);
    if (f.requests.length === 2) args.at(-1).text?.(text);
    return value;
  };
  await f.pilot.ask("选中地址栏");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(spoken, [text]);
  assert.equal(f.messages.at(-1), text);
  assert.equal(f.bases[0].allowReadPassage, true);
  assert.equal(f.pilot.harness.goalCurrent().taskContract.replyMode, undefined);
  assert.deepEqual(f.pilot.harness.goalCurrent().taskContract.outputs, []);
});

test("empty output queue is not completion; replan once without narrating a false result", async (t) => {
  const passage = assistantCall({ frame: 2, text: "来源正文。" }, "reading");
  passage.output[0].name = "read_passage";
  const f = setup([
    batch(1, 'done "完成。"'),
    passage,
    batch(3, 'done "已读完当前可见部分。"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  let arrivalChecks = 0;
  f.pilot.env.verifyViewport = async () => {
    arrivalChecks++;
    return { kind: "seek", outcome: "reached", evidence: "Text is visible." };
  };
  const heard = [];
  f.pilot.c.deliverPassage = async (text) => (
    heard.push(text),
    { completed: true, spoken: false }
  );
  await f.pilot.ask("翻页并读正文");
  assert.deepEqual(f.errors, []);
  assert.equal(arrivalChecks, 0, "atomic arrival cannot retire an output duty");
  assert.deepEqual(heard, ["来源正文。"]);
  assert.equal(f.messages.includes("完成。"), false);
  assert.match(
    JSON.stringify(f.requests[1]),
    /no source passage was submitted/,
  );
  assert.equal(
    f.pilot.harness.goalCurrent().taskContract.outputs[0].channel,
    "text",
  );
});

test("semantic completion contract connects a paraphrased directive to fresh eye evidence and retires extra input", async (t) => {
  for (const command of ["scroll 300", "press down"]) {
    const f = setup([batch(1, command), batch(2, command)]);
    t.after(() => f.pilot.close());
    const completion = { kind: "scroll", direction: "down", amount: "one" };
    f.pilot.env.reviewTurn = async () => ({
      mode: "action",
      operation: "new",
      completion,
    });
    f.pilot.env.sample = () =>
      scrollSample(
        f.ctx.events.filter(([op]) => op === "scroll" || op === "key").length *
          5,
      );
    const evidence = [];
    f.pilot.harness.on("task.evidence", (row) => evidence.push(row));
    await f.pilot.ask("把正文稍稍往上带一点就好");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.requests.length,
      1,
      "no planner round after verified displacement",
    );
    assert.equal(
      f.ctx.events.filter(([op]) => op === "scroll" || op === "key").length,
      1,
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    assert.deepEqual(
      checkpointContext(f.requests[0][1]).intentReview.completion,
      completion,
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(evidence.length, 1);
    assert.equal(evidence[0].goalId, f.pilot.harness.goalCurrent().id);
  }
});

test("pause-video trace: eye and brain overlap; verified pause cancels the next toggle and late speech", async (t) => {
  const f = setup([batch(1, "press k"), batch(2, "press k")]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    completion: { kind: "media", state: "paused" },
  });
  let sent = false,
    reviews = 0;
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (...args) => {
    sent = true;
    press(...args);
  };
  f.pilot.env.capture.frame = async () => ({
    meta: { frameTime: performance.now() },
    images: [sent ? "play-control" : "pause-control"],
  });
  const entered = Promise.withResolvers(),
    late = Promise.withResolvers(),
    eye = Promise.withResolvers();
  f.pilot.env.verifyViewport = async ({ playback, image, request }) => {
    assert.equal(playback, "paused");
    assert.equal(request, "嗯 暂停播放 这个视频");
    if (++reviews === 1) {
      assert.equal(image, "pause-control");
      return {
        kind: "media",
        state: "playing",
        outcome: "not-reached",
        evidence: "Pause button",
      };
    }
    assert.equal(image, "play-control");
    return eye.promise;
  };
  let obsoleteSignal;
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) {
      obsoleteSignal = args[3];
      args[6].feed("id2", "press k\n");
      args[7]?.text?.("继续尝试暂停。");
      entered.resolve();
      await late.promise;
    }
    return result;
  };
  const spoken = [];
  f.pilot.c.streamReply = (text) => {
    spoken.push(text);
    return true;
  };
  const running = f.pilot.ask("嗯 暂停播放 这个视频");
  await entered.promise;
  eye.resolve({
    kind: "media",
    state: "paused",
    outcome: "reached",
    evidence: "Play button",
  });
  await running;
  assert.deepEqual(f.errors, []);
  assert(obsoleteSignal.aborted);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  assert.match(f.messages.at(-1), /Playback paused/);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  late.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  assert.deepEqual(spoken, []);
});

test("hidden player controls allow a hover, not an unverified toggle or an endless retry", async (t) => {
  for (const command of ["move 400,500", "press k", 'done "已经暂停"']) {
    const f = setup([batch(1, command), batch(2, command)]);
    t.after(() => f.pilot.close());
    f.pilot.env.platform = "darwin";
    f.pilot.env.reviewTurn = async () => ({
      mode: "action",
      completion: { kind: "media", state: "paused" },
    });
    f.pilot.env.verifyViewport = async () => ({
      kind: "media",
      state: "uncertain",
      outcome: "uncertain",
      evidence: "controls hidden",
    });
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("暂停播放这个视频");
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.ctx.events.filter(([op]) => ["key", "click"].includes(op)).length,
      0,
    );
    assert.equal(f.requests.length, 3);
    assert.deepEqual(f.messages, []);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  }
});

test("pause-video recovery budget survives alternating k, click and noisy video frames", async (t) => {
  const f = setup([
    batch(1, "press k"),
    batch(2, "click 33,733"),
    batch(3, "press space"),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    completion: { kind: "media", state: "paused" },
  });
  let n = 0;
  f.pilot.env.capture.frame = async () => ({
    meta: {},
    images: ["moving-video-" + ++n],
  });
  f.pilot.env.verifyViewport = async () => ({
    kind: "media",
    state: "playing",
    outcome: "not-reached",
    evidence: "Pause control still visible",
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("暂停播放这个视频");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.ctx.events.filter(([op]) => ["key", "click"].includes(op)).length,
    2,
  );
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("already-paused player cancels an unnecessary first toggle without waiting for its slow plan", async (t) => {
  const f = setup([batch(1, "press k")]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    completion: { kind: "media", state: "paused" },
  });
  const entered = Promise.withResolvers(),
    eye = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.verifyViewport = () => eye.promise;
  const send = f.pilot.wire.send;
  let planSignal;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    planSignal = args[3];
    entered.resolve();
    await late.promise;
    return result;
  };
  const running = f.pilot.ask("暂停播放这个视频");
  await entered.promise;
  eye.resolve({
    kind: "media",
    state: "paused",
    outcome: "reached",
    evidence: "Play button",
  });
  await running;
  assert(planSignal.aborted);
  assert.deepEqual(f.ctx.events, []);
  assert.match(f.messages.at(-1), /Playback paused/);
  late.resolve();
});

test("player evidence cannot follow the user onto another foreground app", async (t) => {
  const f = setup([batch(1, "press k")]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    completion: { kind: "media", state: "paused" },
  });
  let foreground = { name: "Microsoft Edge", bundle: "edge", pid: 10 };
  f.pilot.env.foregroundIdentity = () => foreground;
  f.pilot.env.verifyViewport = async () => {
    foreground = { name: "WeChat", bundle: "wechat", pid: 20 };
    return {
      kind: "media",
      state: "paused",
      outcome: "reached",
      evidence: "old Play button",
    };
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("暂停播放这个视频");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("new resume-playback direction supersedes the old pause goal and its completion state", async (t) => {
  const f = setup([batch(1, "press k"), batch(2, 'done "playing"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.goal = "暂停播放这个视频";
  f.pilot.pending = true;
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "modify",
    completion: { kind: "media", state: "playing" },
  });
  f.pilot.env.verifyViewport = async ({ playback, request }) => {
    assert.equal(playback, "playing");
    assert.equal(request, "继续播放这个视频");
    const playing = f.ctx.events.some(([op]) => op === "key");
    return {
      kind: "media",
      state: playing ? "playing" : "paused",
      outcome: playing ? "reached" : "not-reached",
      evidence: "current player control",
    };
  };
  await f.pilot.ask("继续播放这个视频");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  assert.match(f.messages.at(-1), /Playback started/);
});

// Acquisition-labelled frames exercise the real Pilot loop rather than just
// a standalone state machine. The pixels may stay identical after input.
function stepCycleFixture(f) {
  const cap = f.pilot.env.capture;
  cap.boundary = { sequence: 0, at: performance.now() };
  cap.fence = () => {
    cap.boundary = {
      sequence: cap.boundary.sequence + 1,
      at: performance.now(),
    };
  };
  cap.frame = async () => ({
    meta: {
      captureFence: cap.boundary.sequence,
      frameTime: performance.now(),
      displayId: 1,
    },
    images: ["data:image/jpeg;base64,unchanged"],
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
    evidence: "matching visible control",
  });
  return cap;
}

// Production scheduling + read-only native focus adapter, with only OS/LLM
// boundaries replaced. These tests do not simulate a successful mouse click
// to rescue a failed composer locator.
function focusedDraftFixture(outputs) {
  const f = setup(outputs);
  stepCycleFixture(f).display = { id: 1, bounds };
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Chat";
  const control = {
    id: "composer",
    role: "textfield",
    name: "Message",
    x: 100,
    y: 700,
    width: 800,
    height: 250,
  };
  const state = {
    app: "Chat",
    focused: true,
    window: "chat",
    controls: [control],
  };
  const reads = [],
    grounds = [],
    reports = [];
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access: {
        async run(method) {
          reads.push(method);
          if (method === "snapshot")
            return { window: "chat", controls: state.controls };
          assert.equal(
            method,
            "focusState",
            "reuse must not navigate or activate",
          );
          return {
            window: state.window,
            focusedId: state.focused ? "composer" : "other",
            targetFocused: state.focused,
            observedAt: performance.now(),
          };
        },
      },
      foreground: () => state.app,
      context: () => 1,
    });
  f.pilot.env.reuseFocusedInput = (...args) => router.focusedInput(...args);
  f.ctx.verifyFocusBinding = (...args) => router.matchesFocus(...args);
  f.pilot.env.ground = async ({ fallback, commands }) => {
    const steps = parse(commands);
    grounds.push(steps.target);
    if (steps.target === "textfield:Message") return null;
    return {
      ...navProof,
      ...fallback,
      label: "Target chat",
      box: [80, 180, 120, 220],
    };
  };
  f.pilot.env.diagnose = (_, row) => reports.push(row);
  ownerStopsWhenRepliesEnd(f);
  return Object.assign(f, { native: state, reads, grounds, reports });
}

const openFocusedChat =
  'expect "Requested chat is open"\ntarget "Target chat"\nclick 100,200';
const prepareFocusedDraft =
  'expect "Draft visible in requested chat"\ntarget "textfield:Message"\nclick 500,800\npaste "hello"';

test("focused draft reuses established focus without composer grounding and waits for draft review before sending", async (t) => {
  const f = focusedDraftFixture([
    batch(1, openFocusedChat),
    batch(2, prepareFocusedDraft),
    batch(3, 'expect "Message sent"\npress enter'),
    batch(4, 'done "已发送"'),
  ]);
  t.after(() => f.pilot.close());
  const reviewing = Promise.withResolvers(),
    verdict = Promise.withResolvers();
  t.after(() =>
    verdict.resolve({ outcome: "verified", evidence: "Draft correct" }),
  );
  let reviews = 0;
  f.pilot.env.verifyStep = async ({ expectation }) => {
    if (++reviews === 2) {
      reviewing.resolve();
      return verdict.promise;
    }
    return { outcome: "verified", evidence: expectation };
  };
  const running = f.pilot.ask("打开目标聊天，输入 hello，核对后发送");
  await Promise.race([
    reviewing.promise,
    running.then(() =>
      assert.fail(
        JSON.stringify({
          errors: f.errors,
          grounds: f.grounds,
          reads: f.reads,
          log: f.pilot.log,
          reports: f.reports,
        }),
      ),
    ),
  ]);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "paste"),
    [["paste", "hello"]],
  );
  assert.equal(
    f.ctx.events.filter(([op]) => op === "key").length,
    0,
    "no Enter before independent draft review",
  );
  verdict.resolve({
    outcome: "verified",
    evidence: "Correct draft in requested chat",
  });
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.grounds,
    ["Target chat"],
    "do not launch a redundant composer vote",
  );
  assert.equal(
    f.ctx.events.filter(([op]) => op === "click").length,
    1,
    "only chat opening clicks",
  );
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "key"),
    [["key", "enter"]],
  );
  assert(f.reports.some((r) => r.reason === "focused-input-reused"));
  assert.equal(reviews, 3);
  assert.equal(f.messages.at(-1), "已发送");
});

test("focused draft rechecks focus after clipboard IO and never pastes into a changed control", async (t) => {
  const f = focusedDraftFixture([
    batch(1, openFocusedChat),
    batch(2, prepareFocusedDraft),
  ]);
  t.after(() => f.pilot.close());
  const write = f.ctx.clipboard.writeText;
  f.ctx.clipboard.writeText = async (text) => {
    write(text);
    await Promise.resolve();
    f.native.focused = false;
  };
  await f.pilot.ask("打开目标聊天并填写 hello 草稿");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.grounds, ["Target chat"]);
  assert.equal(
    f.ctx.events.filter(([op]) => ["type", "paste", "key"].includes(op)).length,
    0,
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

for (const problem of [
  "unfocused",
  "modal",
  "missing",
  "ambiguous",
  "wrong-app",
])
  test(`focused draft keeps normal localization when native evidence is ${problem}`, async (t) => {
    const f = focusedDraftFixture([
      batch(1, openFocusedChat),
      batch(2, prepareFocusedDraft),
    ]);
    t.after(() => f.pilot.close());
    if (problem === "unfocused") f.native.focused = false;
    if (problem === "wrong-app") f.native.app = "Other";
    if (problem === "modal") f.native.window = "modal";
    if (problem === "missing") f.native.controls = [];
    if (problem === "ambiguous")
      f.native.controls.push({ ...f.native.controls[0], id: "duplicate" });
    await f.pilot.ask("打开目标聊天并填写 hello 草稿");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.grounds, ["Target chat", "textfield:Message"]);
    assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
    assert.equal(
      f.ctx.events.filter(([op]) => ["paste", "type", "key"].includes(op))
        .length,
      0,
    );
    assert(!f.reports.some((r) => r.reason === "focused-input-reused"));
  });

test("focused draft cannot reuse focus after negative destination evidence", async (t) => {
  const f = focusedDraftFixture([
    batch(1, openFocusedChat),
    batch(2, prepareFocusedDraft),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.verifyStep = async () => ({
    outcome: "not-achieved",
    evidence: "A different chat is open",
  });
  await f.pilot.ask("打开目标聊天并填写 hello 草稿");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.reads,
    [],
    "wrong-chat review cannot authorize the shortcut",
  );
  assert.equal(
    f.ctx.events.filter(([op]) => ["paste", "type", "key"].includes(op)).length,
    0,
  );
  assert(!f.reports.some((r) => r.reason === "focused-input-reused"));
});

test("focused draft discards a late native binding after the owner pauses", async (t) => {
  const f = focusedDraftFixture([
    batch(1, openFocusedChat),
    batch(2, prepareFocusedDraft),
  ]);
  t.after(() => f.pilot.close());
  const probing = Promise.withResolvers(),
    late = Promise.withResolvers();
  const reuse = f.pilot.env.reuseFocusedInput;
  f.pilot.env.reuseFocusedInput = async (...args) => {
    const binding = await reuse(...args);
    assert(binding);
    probing.resolve();
    await late.promise; // Deliberately ignores cancellation like a slow provider.
    return binding;
  };
  const running = f.pilot.ask("打开目标聊天并填写 hello 草稿");
  await Promise.race([
    probing.promise,
    running.then(() => assert.fail("Native probe was not reached")),
  ]);
  f.pilot.pause();
  const stopped = structuredClone(f.pilot.harness.goalCurrent());
  late.resolve();
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.pilot.harness.goalCurrent(), stopped);
  assert.equal(
    f.ctx.events.filter(([op]) => ["paste", "type", "key"].includes(op)).length,
    0,
  );
  assert.deepEqual(f.grounds, ["Target chat"]);
  assert(!f.reports.some((r) => r.reason === "focused-input-reused"));
});

test("declining one deletion preserves task progress and resumes without replaying the rejected action", async (t) => {
  const outputs = [
    batch(1, 'expect "First field filled"\ntype "first"'),
    batch(2, 'delete "old draft"\npress backspace'),
  ];
  const f = setup(outputs);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let approvals = 0;
  f.ctx.approve = async () => {
    approvals++;
    return false;
  };
  const goal = "填写两个字段，保留已完成的内容";
  await f.pilot.ask(goal);
  assert.deepEqual(f.errors, []);
  assert.equal(approvals, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.pending, true);
  assert.equal(f.pilot.goal, goal);
  assert(f.pilot.taskMemory);
  assert.equal(f.pilot.taskMemory.executionCycle.rows[0].status, "verified");
  assert.equal(
    f.pilot.taskMemory.executionCycle.rows[1].status,
    "not-dispatched",
  );
  assert.match(f.pilot.log.at(-1).error, /Deletion cancelled/);
  assert.deepEqual(f.ctx.events, [["type", "first"]]);
  assert.equal(f.pilot.workingMemory.original, goal);

  outputs.push(
    batch(3, 'expect "Second field filled"\ntype "next"'),
    batch(4, 'done "两个字段已填写"'),
  );
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.equal(approvals, 1, "resuming is not permission to replay deletion");
  assert.deepEqual(f.ctx.events, [
    ["type", "first"],
    ["type", "next"],
  ]);
  assert.equal(f.messages.at(-1), "两个字段已填写");
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("fast recovery exhaustion consumes a concrete slow route without replenishing the rejected method", async (t) => {
  const f = setup([
    ...Array.from({ length: 3 }, (_, i) =>
      batch(i + 1, `click ${100 + i},200`),
    ),
    batch(5, "switch 微信"),
  ]);
  t.after(() => f.pilot.close());
  let app = "Notes";
  const switched = [];
  const feedback = [];
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (name) => {
    switched.push(name);
    app = "WeChat";
  };
  f.pilot.env.clickLoop = () => (steps) =>
    steps.some((s) => s.action === "click") ? { pause: true } : null;
  f.pilot.env.diagnose = (event, value) => feedback.push({ event, ...value });
  f.pilot.env.superviseTask = async () => ({
    outcome: "continue",
    evidence: "The failed clicks did not activate the requested app.",
    obligations: [
      {
        id: "app",
        description: "Activate the requested app",
        state: "pending",
        evidence: "Notes is still frontmost",
      },
    ],
    remaining: ["Use native app switching, not coordinates"],
    proposalDecisions: [],
    nextStep: {
      obligationId: "app",
      purpose: "Activate the app",
      target: "微信",
      expectedResult: "WeChat is frontmost",
    },
  });
  await f.pilot.ask("切换到微信");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events,
    [],
    "vetoed clicks never cross the OS boundary",
  );
  assert.deepEqual(switched, ["微信"]);
  assert(feedback.some((row) => row.loopState === "handoff"));
  assert.equal(f.requests.length, 4);
  assert(!f.messages.some((message) => /Local recovery/.test(message)));
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("navigation uses the same local expected-result microcycle while slow planning is unresolved", async (t) => {
  const slow = Promise.withResolvers();
  const f = setup([
    batch(
      1,
      'expect "Technology category list is visible"\ntarget "Technology category tab"\nclick 250,150',
    ),
    batch(
      2,
      'expect "Selected article is visible"\ntarget "First uncollected article"\nclick 450,550',
    ),
    batch(3, 'done "已打开文章"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyNavigation = () =>
    assert.fail("No second navigation/detail-only gate");
  f.pilot.env.ground = async ({ fallback, steps }) => ({
    ...navProof,
    ...fallback,
    label: steps?.target || "Navigation target",
    box: [fallback.x - 20, fallback.y - 20, fallback.x + 20, fallback.y + 20],
  });
  let decompositions = 0;
  let slowSignal;
  f.pilot.env.superviseTask = async ({ taskContext, goal, signal }) => {
    decompositions++;
    slowSignal = signal;
    assert.equal(taskContext.taskSchedule.activeGoalId, goal.id);
    assert.deepEqual(taskContext.taskSchedule.queued, []);
    assert.deepEqual(taskContext.taskSchedule.suspended, []);
    return slow.promise;
  };
  const seen = [];
  f.pilot.env.verifyStep = async ({ expectation, target, step }) => {
    seen.push({ expectation, target, requests: f.requests.length });
    assert.equal(f.requests.length, step.id + 1, "next planning overlaps eyes");
    return { outcome: "verified", evidence: expectation };
  };
  await f.pilot.ask("进入技术栏目，再打开第一篇尚未收集的文章");
  assert.deepEqual(f.errors, []);
  assert.equal(decompositions, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.deepEqual(
    seen.map((row) => row.target),
    ["Technology category tab", "First uncollected article"],
  );
  assert.equal(f.messages.at(-1), "已打开文章");
  const state = checkpointContext(f.requests.at(-1)[1]).decisionState;
  assert.equal(state.backgroundPlan.state, "not-ready");
  assert.equal(
    state.verifiedProgress[0].expectation,
    "Technology category list is visible",
  );
  const completed = structuredClone(f.pilot.harness.goalCurrent());
  assert.equal(completed.status, "completed");
  assert.deepEqual(
    completed.plan.steps.map((row) => row.status),
    ["verified", "verified"],
  );
  assert.equal(slowSignal.aborted, true);
  slow.resolve({
    outcome: "continue",
    evidence: "Initial frame still showed the homepage",
    obligations: [
      {
        id: "open",
        description: "Open the article",
        state: "pending",
        evidence: "Only the initial frame was provided",
      },
    ],
    remaining: ["Open the article"],
    proposalDecisions: [],
    nextStep: {
      obligationId: "open",
      purpose: "Open the category",
      target: "Technology tab",
      expectedResult: "Technology list visible",
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.pilot.harness.goalCurrent(), completed);
});

test("verified-step replay enters shared recovery and a different next step continues without replay", async (t) => {
  const first = 'expect "First field contains one"\ntype "one"';
  const f = setup([
    batch(1, first),
    batch(2, first),
    batch(3, first),
    batch(4, 'expect "Next field contains two"\ntype "two"'),
    batch(5, 'done "完成"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  await f.pilot.ask("依次填写两个字段，不要重复填写第一个");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [
      ["type", "one"],
      ["type", "two"],
    ],
  );
  assert.equal(f.messages.at(-1), "完成");
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("more than 24 verified steps renew retry bursts instead of imposing a short-task ceiling", async (t) => {
  const f = setup([
    ...Array.from({ length: 27 }, (_, i) =>
      batch(i + 1, `expect "Field ${i + 1} visible"\ntype "field-${i + 1}"`),
    ),
    batch(28, 'done "填写完成"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.visualSession = true;
  f.pilot.env.verifyStep = async ({ actions }) => ({
    outcome: "verified",
    evidence: "Visible field matches " + actions[0],
  });
  await f.pilot.ask("按顺序填写所有字段");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 27);
  assert.equal(f.messages.at(-1), "填写完成");
});

test("Pilot hands the independent locator same-AFTER attention after review, not the previous screenshot", async (t) => {
  const f = setup([
    batch(1, 'expect "First control focused"\nclick 400,500'),
    batch(2, 'expect "Neighbour focused"\nclick 410,510'),
    batch(3, 'done "完成"'),
  ]);
  t.after(() => f.pilot.close());
  const cap = stepCycleFixture(f);
  const frame = cap.frame;
  let sequence = 0;
  cap.frame = async () => ({
    ...(await frame()),
    images: ["after-" + ++sequence],
  });
  const located = [];
  f.pilot.env.ground = async (payload) => {
    located.push(payload);
    const { x, y } = payload.fallback;
    return {
      x,
      y,
      source: "zoom",
      confidence: 0.96,
      box: [x - 20, y - 20, x + 20, y + 20],
      label: "control",
      role: "action",
    };
  };
  await f.pilot.ask("依次聚焦这两个控件");
  assert.deepEqual(f.errors, []);
  assert.equal(located.length, 2);
  assert.equal(located[0].region, undefined);
  assert.notEqual(located[0].image, located[1].image);
  assert.deepEqual(located[1].region, { x: 240, y: 380, w: 320, h: 240 });
});

test("a missing eye verdict keeps dependent edits blocked with bounded alternative planning instead of 18 wasted calls", async (t) => {
  const f = setup([
    batch(1, 'expect "Field visible"\ntype "first"'),
    ...Array.from({ length: 16 }, (_, i) =>
      batch(i + 2, `type "forbidden-${i}"`),
    ),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.visualSession = true;
  f.pilot.env.verifyStep = async () => ({ outcome: "uncertain", evidence: "" });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("填写两个字段");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [["type", "first"]],
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.requests.length, 4);
});

test("normal execution progresses while slow whole-task supervision is still pending", async (t) => {
  const f = setup([
    batch(1, 'expect "First field filled"\ntype "first"'),
    batch(2, 'expect "Second field filled"\ntype "second"'),
    batch(3, 'done "两个字段已填好"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const slow = Promise.withResolvers();
  let supervised = 0;
  f.pilot.env.superviseTask = async (input) => {
    supervised++;
    assert.equal(input.purpose, "supervision");
    assert(
      input.taskContext.executionCycle.steps.some(
        (row) => row.status === "verified",
      ),
    );
    return slow.promise; // Simulates a provider ignoring AbortSignal.
  };
  // Enable the production supervision path; ordinary terminal verification
  // is independent and may finish before the slow background provider.
  f.pilot.env.verifyTask = async ({ taskContext }) => {
    assert(
      taskContext.executionCycle.steps.every(
        (row) => row.status === "verified",
      ),
    );
    return {
      outcome: "complete",
      evidence: "Both requested fields are visible",
      obligations: [
        {
          id: "fields",
          description: "Fill both fields",
          state: "satisfied",
          evidence: "Both fields visible",
        },
      ],
      remaining: [],
      proposalDecisions: [],
    };
  };
  await f.pilot.ask("在两个输入框填 first 和 second");
  assert.deepEqual(f.errors, []);
  assert.equal(supervised, 1);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [
      ["type", "first"],
      ["type", "second"],
    ],
  );
  const completed = structuredClone(f.pilot.harness.goalCurrent());
  assert.equal(completed.status, "completed");
  slow.resolve({
    outcome: "continue",
    evidence: "Obsolete view",
    obligations: [],
    remaining: [],
    proposalDecisions: [],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(f.pilot.harness.goalCurrent(), completed);
});

test("a grounded action gives the independent eye same-frame detail while keeping the full overview", async (t) => {
  for (const brokenCrop of [false, true]) {
    const f = setup([
      batch(1, 'expect "Panel visible"\nclick 500,500'),
      batch(2, 'done "面板已打开"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.app = () => "FixtureEditor";
    f.pilot.env.ground = async () => ({ ...navProof, role: "action" });
    const feedback = [];
    f.pilot.env.diagnose = (event, value) => feedback.push({ event, ...value });
    let crops = 0,
      reviewed = 0;
    f.pilot.env.attentionDetail = (after, region) => {
      crops++;
      assert.equal(after, "data:image/jpeg;base64,unchanged");
      assert.equal(region.w, 320);
      if (brokenCrop) throw Error("native crop unavailable");
      return { image: "DETAIL", viewport: [0, 0, 1000, 1000] };
    };
    f.pilot.env.verifyStep = async ({ attention, before, after, step }) => {
      reviewed++;
      assert(Number.isFinite(step.timing.preparedAt));
      assert(Number.isFinite(step.timing.dispatchedAt));
      assert(Number.isFinite(step.afterTiming.capturedAt));
      assert(step.afterTiming.capturedAt >= step.timing.dispatchedAt);
      assert.equal(step.afterTiming.clockSession, step.timing.clockSession);
      assert.equal(before, "data:image/jpeg;base64,unchanged");
      assert.equal(after, before);
      if (brokenCrop) assert.equal(attention, undefined);
      else {
        assert.equal(attention.image, "DETAIL");
        assert.equal(attention.frame, step.observedFrame);
        assert.equal(attention.stepId, step.id);
      }
      return {
        outcome: "verified",
        evidence: "Named panel heading visible in full AFTER",
      };
    };
    await f.pilot.ask("打开指定面板");
    assert.deepEqual(f.errors, []);
    assert.equal(crops, 1);
    assert.equal(reviewed, 1);
    assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
    assert.deepEqual(
      feedback.filter((r) => r.attentionMode).map((r) => r.attentionMode),
      ["detail", "overview"],
    );
    assert.equal(f.messages.at(-1), "面板已打开");
  }
});

test("verified keyboard experience reaches subsequent foreground and background checkpoints, then clears on close", async (t) => {
  const outputs = [
    batch(1, 'expect "Find bar visible"\nhotkey cmd+f'),
    batch(2, 'expect "Next search control focused"\npress tab'),
    batch(3, 'done "已准备查找"'),
  ];
  const f = setup(outputs);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Safari";
  const observed = [];
  f.pilot.env.superviseTask = async (input) => {
    observed.push(input);
    return {
      outcome: "continue",
      evidence: "Search UI visible",
      obligations: [
        {
          id: "search",
          description: "Prepare search",
          state: "pending",
          evidence: "Focused search control needs checking",
        },
      ],
      remaining: ["Check requested search control"],
      proposalDecisions: [],
    };
  };
  await f.pilot.ask("打开查找栏，再选中下一个查找控件，不要输入文本");
  assert.deepEqual(f.errors, []);
  const context = checkpointContext(f.requests[2][1]);
  assert.equal(context.decisionPolicy.mode, "intuitive");
  assert.equal(context.proceduralExperience.methods[0].keys[0], "meta+f");
  assert.equal(context.proceduralExperience.methods[0].state, "candidate");
  assert.equal(observed.length, 1);
  assert(observed[0].taskContext.hotkeys.tips.length);
  assert(observed[0].taskContext.handbook.length);
  assert.equal(observed[0].taskContext.proceduralExperience, undefined);
  // Initial decomposition precedes the first verified shortcut. The NEXT
  // task's initial slow snapshot can reuse learned, conditional experience.
  outputs.push(batch(4, "inspect"), batch(5, 'done "已查看"'));
  await f.pilot.ask("检查当前查找控件");
  assert.deepEqual(f.errors, []);
  assert.equal(
    observed.at(-1).taskContext.proceduralExperience.methods.length,
    2,
  );
  f.pilot.close();
  assert.equal(
    f.pilot.proceduralExperience.context("Safari", "darwin"),
    undefined,
  );
});

test("decision and verified-step supervision share bound observations, live effects and output policy", async (t) => {
  const f = setup([
    batch(1, 'expect "Find bar visible"\nhotkey cmd+f'),
    batch(2, 'expect "Next control focused"\npress tab'),
    batch(3, 'done "已准备查找"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = () => "Safari";
  f.pilot.env.outputChannels = () => ({ speech: true });
  f.pilot.env.observations = () => [
    { source: "screen", summary: "查找栏", capturedAt: 10, facts: [] },
  ];
  f.pilot.env.superviseTask = async () => ({
    outcome: "continue",
    evidence: "Find bar visible",
    obligations: [
      {
        id: "find",
        description: "Prepare find",
        state: "pending",
        evidence: "Check focus",
      },
    ],
    remaining: ["Check focus"],
    proposalDecisions: [],
  });
  const { TaskSupervisor } = require("../app/pilot/response-loops");
  const original = TaskSupervisor.prototype.observe;
  const snapshots = [];
  t.mock.method(TaskSupervisor.prototype, "observe", function (snapshot) {
    snapshots.push(structuredClone(snapshot));
    return original.call(this, snapshot);
  });
  await f.pilot.ask("打开查找栏，再选中下一个控件，不要输入文本");
  assert.deepEqual(f.errors, []);
  assert(snapshots.length >= 5);
  const pending = snapshots.find((row) =>
    row.taskContext.executionCycle.steps.some((s) => s.status === "pending"),
  );
  assert(pending);
  const verified = snapshots.find(
    (row) =>
      row.frame === pending.frame &&
      row.taskContext.executionCycle.steps.every(
        (s) => s.status === "verified",
      ),
  );
  assert(verified);
  for (const row of [pending, verified]) {
    assert.equal(row.taskContext.observations[0].summary, "查找栏");
    assert.equal(row.taskContext.outputContract.speech, true);
    assert.equal(row.taskContext.runtime.hostOS, "macOS");
    assert(row.taskContext.handbook.length);
    assert(row.taskContext.hotkeys.tips.length);
    assert.equal(row.taskContext.snapshot.frame, row.frame);
    assert.equal(
      row.taskContext.snapshot.progressVersion,
      row.taskContract.progressVersion,
    );
    assert(Array.isArray(row.taskContext.effects));
  }
  assert.deepEqual(
    verified.taskContext.visualEvidence,
    pending.taskContext.visualEvidence,
  );
  assert(
    verified.taskContract.progressVersion >
      pending.taskContract.progressVersion,
  );
});

test("background whole-task advice feeds a later planner checkpoint without replacing verified progress", async (t) => {
  const f = setup([
    batch(1, 'expect "First field filled"\ntype "first"'),
    batch(2, 'expect "Second field filled"\ntype "second"'),
    batch(3, 'expect "Third field filled"\ntype "third"'),
    batch(4, 'done "三个字段已填好"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const advised = Promise.withResolvers();
  t.after(f.pilot.harness.on("task.assessment", () => advised.resolve()));
  const advice = {
    outcome: "continue",
    evidence: "Only two fields have been independently checked",
    obligations: [
      {
        id: "fields",
        description: "Fill all three fields",
        state: "pending",
        evidence: "Third field still needs checking",
      },
    ],
    remaining: ["Verify the third field without refilling the first two"],
    proposalDecisions: [],
  };
  f.pilot.env.superviseTask = async () => advice;
  f.pilot.env.verifyTask = async () => ({
    ...advice,
    outcome: "complete",
    evidence: "All three fields are independently checked",
    obligations: advice.obligations.map((row) => ({
      ...row,
      state: "satisfied",
      evidence: "Three visible field values match",
    })),
    remaining: [],
  });
  const type = f.ctx.driver.type;
  f.ctx.driver.type = async (text) => {
    type(text);
    // Simulate the native receipt arriving after independent supervision,
    // not a production wait on the slow loop.
    if (text === "third") await advised.promise;
  };
  await f.pilot.ask("在三个输入框填 first、second 和 third");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 4);
  const context = checkpointContext(f.requests[3][1]);
  assert.equal(context.taskContract.assessment, undefined);
  assert.deepEqual(
    context.taskContract.previousAssessment.remaining,
    advice.remaining,
  );
  assert(context.taskContract.previousAssessment.referenceOnly);
  assert.equal(context.goal.taskContract.version, context.taskContract.version);
  assert.equal(context.goal.taskContract.previousAssessment, undefined);
  assert.equal(context.decisionState.backgroundPlan.state, "historical");
  assert.equal(
    context.executionCycle.steps.filter((row) => row.status === "verified")
      .length,
    2,
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 3);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("two visible failed steps lead to a different local repair instead of pausing the whole task", async (t) => {
  const f = setup([
    batch(1, 'expect "Named panel open"\nclick 100,200'),
    batch(2, 'expect "Unsafe dependent edit"\ntype "must not run"'),
    batch(3, 'expect "Named panel open"\nclick 600,200'),
    batch(4, 'expect "Unsafe dependent edit"\ntype "must not run"'),
    batch(5, 'expect "Named panel open"\npress cmd+f'),
    batch(6, 'done "已打开面板"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async () => {
    const repaired = f.ctx.events.some(
      ([op, key]) => op === "key" && key === "meta+f",
    );
    return repaired
      ? { outcome: "verified", evidence: "Named panel heading now visible" }
      : {
          outcome: "not-achieved",
          evidence:
            "Named panel heading is absent; the clicked toolbar did not open it",
        };
  };
  await f.pilot.ask("打开指定面板，不要输入内容");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 0);
  assert(f.ctx.events.some(([op, key]) => op === "key" && key === "meta+f"));
  assert.equal(f.messages.at(-1), "已打开面板");
  assert.equal(
    checkpointContext(f.requests[4][1]).executionLoop.mode,
    "recovery",
  );
});

test("exhausted local recovery gives the bounded fallback to a fresh-frame keyboard route without waiting for slow advice", async (t) => {
  const f = setup([
    batch(1, 'expect "Named panel visible"\nclick 100,200'),
    batch(2, 'type "must not run"'),
    batch(3, 'expect "Named panel visible"\nclick 500,200'),
    batch(4, 'type "must not run"'),
    batch(5, 'expect "Named panel visible"\nhotkey cmd+f'),
    batch(6, 'done "面板已打开"'),
  ]);
  t.after(() => f.pilot.close());
  const cap = stepCycleFixture(f);
  const originalFrame = cap.frame;
  let captures = 0,
    exhaustedAt = 0;
  cap.frame = async (...args) => {
    captures++;
    return originalFrame(...args);
  };
  const pending = Promise.withResolvers();
  f.pilot.env.superviseTask = () => pending.promise;
  f.pilot.env.diagnose = (event, row) => {
    if (
      event === "task-feedback" &&
      ["exhausted", "method-exhausted"].includes(row.loopState)
    ) {
      exhaustedAt = captures;
    }
  };
  f.pilot.env.verifyStep = async () =>
    f.ctx.events.some(([op]) => op === "key")
      ? { outcome: "verified", evidence: "Named Find panel now visible" }
      : { outcome: "not-achieved", evidence: "Named panel absent" };
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    assert(exhaustedAt > 0);
    assert(
      captures >= exhaustedAt,
      "repair uses this fresh frame and does not wait for late advice",
    );
    press(key);
  };
  await f.pilot.ask("打开指定面板");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 0);
  assert.equal(f.messages.at(-1), "面板已打开");
  assert.equal(f.requests.length, 6);
  const context = checkpointContext(f.requests[4][1]);
  assert.equal(context.executionLoop.mode, "recovery");
  assert.equal(context.taskContract.assessment, undefined);
  assert.equal(context.taskContract.previousAssessment, undefined);
  // Slow reasoning is intentionally late; it must not be a fast-path join.
  pending.resolve({ outcome: "continue", remaining: ["Use Find"] });
});

test("uncertain microcycle gets one current-state inspection without another planner or repeated input", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "draft"'),
    batch(2, 'done "premature"'),
    batch(3, 'done "premature"'),
    batch(4, 'done "草稿已确认，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const reviewed = [];
  f.pilot.env.verifyStep = async (input) => {
    reviewed.push(input.reconciling);
    return input.reconciling
      ? {
          outcome: "verified",
          evidence: "The requested draft is visible in the current field",
        }
      : { outcome: "uncertain", evidence: "Transient overlay hides the draft" };
  };
  await f.pilot.ask("填写草稿，不要发送");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(reviewed, [false, false, true]);
  assert.deepEqual(f.ctx.events, [["type", "draft"]]);
  assert.equal(f.requests.length, 4);
  assert.equal(f.messages.at(-1), "草稿已确认，未发送");
});

test("step cycle overlaps independent eyes and next-step planning, then releases the prepared batch without another request", async (t) => {
  const f = setup([
    batch(1, 'expect "Target contact chat is open"\nclick 100,200'),
    batch(
      2,
      'expect "The link draft is visible"\ntype "https://example.test/video"',
    ),
    batch(
      3,
      'expect "The sent link appears in the intended chat"\npress enter',
    ),
    batch(4, 'done "已发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const eye = Promise.withResolvers(),
    brain = Promise.withResolvers();
  const speech = [],
    reports = [];
  let observed = 0;
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.c.streamText = (text) => speech.push(text);
  f.pilot.env.verifyStep = async (input) => {
    observed++;
    assert.equal(
      input.before,
      input.after,
      "same pixels still carry a fresh post-input acquisition",
    );
    if (observed === 1) return eye.promise;
    return { outcome: "verified", evidence: "matching draft/message" };
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) {
      assert.equal(
        checkpointContext(f.requests[1][1]).executionCycle.steps[0].status,
        "pending",
      );
      args[6].feed("obsolete-prefix", "move 300,400\n");
      args[7].text("Not yet verified");
      brain.resolve();
    }
    return result;
  };
  const running = f.pilot.ask("把视频链接发给已确认的联系人");
  await brain.promise;
  assert.equal(observed, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 0);
  assert.deepEqual(speech, []);
  eye.resolve({
    outcome: "verified",
    evidence: "Correct contact chat title visible",
  });
  await running;
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.requests.length,
    4,
    "verification does not add a serial replan on success",
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  const state = checkpointContext(f.requests[3][1]).executionCycle.steps;
  assert.deepEqual(
    state.map((r) => r.status),
    ["verified", "verified", "pending"],
  );
  assert(
    f.pilot.harness
      .goalCurrent()
      .plan.steps.every((r) => r.status === "verified"),
  );
  assert.equal(reports.filter((r) => r.reason === "step-verified").length, 3);
  assert(
    reports
      .filter((r) => r.stepPhase === "dispatched")
      .every((r) => Number.isFinite(r.dispatchFence)),
  );
  const phases = reports.filter((r) => r.stepId === 1);
  assert.deepEqual(
    phases.map((r) => r.stepPhase),
    ["prepared", "dispatched", "reviewing", "planning", "verified", "released"],
  );
  assert(
    phases.every(
      (r) =>
        r.goalId === phases[0].goalId &&
        r.goalRevision === phases[0].goalRevision,
    ),
  );
  assert.equal(f.messages.at(-1), "已发送");
});

test("failed step evidence retires an uncancellable draft and automatically replans only the remaining work", async (t) => {
  const f = setup([
    batch(1, 'expect "Contact chat is open"\nclick 100,200'),
    batch(2, 'expect "Message is sent"\npress enter'),
    batch(3, 'expect "Contact chat is open"\nclick 600,200'),
    batch(4, 'done "已打开目标聊天"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const late = Promise.withResolvers(),
    eye = Promise.withResolvers();
  const obsolete = [],
    speech = [];
  f.pilot.c.streamText = (text) => speech.push(text);
  let observations = 0;
  f.pilot.env.verifyStep = async () => {
    if (++observations === 1) return eye.promise;
    return { outcome: "verified", evidence: "Intended chat title visible" };
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length !== 2) return result;
    obsolete.push(args);
    eye.resolve({
      outcome: "not-achieved",
      evidence: "Still in search results, no chat title",
    });
    await late.promise; // deliberately ignores cancellation
    args[6].feed("late-enter", "scroll 500\n");
    args[7].text("OBSOLETE success");
    return result;
  };
  await f.pilot.ask("打开已确认的联系人聊天");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 4);
  assert.equal(obsolete[0][3].aborted, true);
  assert.equal(
    checkpointContext(f.requests[2][1]).executionCycle.steps[0].status,
    "not-achieved",
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 0);
  late.resolve();
  await new Promise(setImmediate);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert(!speech.includes("OBSOLETE success"));
});

test("step cycle refuses pre-dispatch frames, reobserves without repeating input and never certifies stale evidence", async (t) => {
  const f = setup([
    batch(1, 'expect "Chat open"\nclick 100,200'),
    batch(2, 'expect "Draft entered"\ntype "must not run"'),
    batch(3, 'done "已打开聊天"'),
  ]);
  t.after(() => f.pilot.close());
  const cap = stepCycleFixture(f),
    read = cap.frame;
  let reads = 0,
    reviews = 0;
  cap.frame = async () => {
    const frame = await read();
    if (++reads === 2) frame.meta.frameTime = cap.boundary.at - 1;
    return frame;
  };
  f.pilot.env.verifyStep = async () => {
    reviews++;
    return { outcome: "verified", evidence: "Chat header visible" };
  };
  await f.pilot.ask("打开目标聊天");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 0);
  assert.equal(f.requests.length, 3);
  assert.equal(f.messages.at(-1), "已打开聊天");
});

test("foreground changes during step review invalidate both evidence and the prepared input", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "hello"'),
    batch(2, 'expect "Message sent"\npress enter'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const completions = [];
  f.pilot.c.done = (message, details) => {
    f.messages.push(message);
    completions.push(details);
  };
  let foreground = { name: "WeChat", pid: 10, bundle: "wechat" };
  f.pilot.env.foregroundIdentity = () => foreground;
  f.pilot.env.verifyStep = async () => {
    foreground = { name: "Mail", pid: 20, bundle: "mail" };
    return { outcome: "verified", evidence: "Old chat draft visible" };
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("给已确认联系人输入 hello 并发送");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 0);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.deepEqual(completions, []);
});

test("loading-to-article transition during eyes refreshes evidence and resumes the same goal without replaying navigation or stale input", async (t) => {
  const f = setup([
    batch(
      1,
      'expect "News home visible"\nhotkey cmd+t\ntype "https://news.example.test/"\npress enter\ninspect',
    ),
    batch(2, 'expect "Message sent"\npress enter'),
    batch(3, 'expect "Draft visible"\ntype "news draft"'),
    batch(4, 'done "新闻草稿已准备"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const identity = { name: "Edge", pid: 10, bundle: "edge" };
  let url = "https://news.example.test/loading",
    reviews = 0;
  const reports = [],
    goals = [];
  f.pilot.env.foregroundIdentity = () => identity;
  f.pilot.env.foregroundPage = async () => ({ ...identity, url });
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.env.verifyStep = async () => {
    goals.push(f.pilot.harness.goalToken());
    if (++reviews === 1) url = "https://news.example.test/article";
    return { outcome: "verified", evidence: "Expected visible result" };
  };
  await f.pilot.ask("找到新闻然后准备草稿");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 3);
  assert.equal(f.requests.length, 4);
  assert.deepEqual(f.ctx.events, [
    ["key", "meta+t"],
    ["type", "https://news.example.test/"],
    ["key", "enter"],
    ["type", "news draft"],
  ]);
  assert(
    goals.every(
      (token) =>
        token.goalId === goals[0].goalId &&
        token.revision === goals[0].revision,
    ),
  );
  const retained = checkpointContext(f.requests[2][1]).executionCycle.steps[0];
  assert.equal(retained.status, "pending");
  assert.equal(retained.contextRefreshes, 1);
  assert.equal(retained.observations, 0);
  assert(reports.some((row) => row.reason === "step-page-changed"));
  assert.equal(f.messages.at(-1), "新闻草稿已准备");
});

test("continuous navigation has a finite refresh budget and never repeats an uncertain send", async (t) => {
  const f = setup([
    batch(1, 'expect "Submitted message visible"\npress enter'),
    ...[2, 3, 4].map((id) => batch(id, 'expect "Sent again"\npress enter')),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const identity = { name: "Edge", pid: 10, bundle: "edge" };
  let page = 1;
  f.pilot.env.foregroundIdentity = () => identity;
  f.pilot.env.foregroundPage = async () => ({
    ...identity,
    url: `https://example.test/${page}`,
  });
  f.pilot.env.verifyStep = async () => {
    page++;
    return { outcome: "verified", evidence: "Obsolete page" };
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("把已确认的草稿发送出去");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [["key", "enter"]]);
  assert.equal(f.requests.length, 5);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("a slow but healthy step eye is not restarted at 2.5 seconds and only releases its prepared draft once", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "hello"'),
    batch(2, 'done "已输入"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyStep = async ({ signal, timeoutMs }) => {
    reviews++;
    assert.equal(timeoutMs, 8000);
    await new Promise((resolve) => setTimeout(resolve, 2800));
    assert.equal(signal.aborted, false);
    return { outcome: "verified", evidence: "Draft visible" };
  };
  await f.pilot.ask("输入 hello");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 1);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.ctx.events, [["type", "hello"]]);
  assert.equal(f.messages.at(-1), "已输入");
});

test("only a genuinely missing choice asks the owner, and the answer still needs automatic fresh verification", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft hello is visible"\ntype "hello"'),
    batch(2, 'expect "Submit draft"\npress enter'),
    batch(3, 'expect "Submit draft"\npress enter'),
    batch(4, 'done "草稿已核实，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const clarification = {
    reason: "ambiguous-target",
    question: "要填左侧还是右侧的输入框？",
    options: ["左侧", "右侧"],
  };
  let asked = 0;
  let observedCycle;
  f.pilot.env.verifyStep = async () =>
    ((observedCycle = f.pilot.taskMemory.executionCycle), asked)
      ? {
          outcome: "verified",
          evidence: "The selected right-hand field contains hello",
        }
      : {
          outcome: "uncertain",
          evidence: "Two matching fields, requested side unspecified",
          clarification,
        };
  f.pilot.c.askUser = async (value) => {
    asked++;
    assert.equal(value.question, clarification.question);
    assert.equal(
      f.pilot.harness.goalCurrent().pendingQuestion.text,
      value.question,
    );
    return value.options[1];
  };
  await f.pilot.ask("输入 hello，不要发送");
  assert.deepEqual(f.errors, []);
  assert.equal(asked, 1);
  assert.deepEqual(f.ctx.events, [["type", "hello"]]);
  assert.equal(f.requests.length, 4);
  const step = checkpointContext(f.requests[3][1]).executionCycle.steps[0];
  assert.notEqual(step.evidenceSource, "user");
  assert.equal(
    step.status,
    "pending",
    "the prepared plan cannot presume its parallel eye result",
  );
  assert.equal(observedCycle.rows[0].evidenceSource, "post-dispatch");
  assert.equal(observedCycle.rows[0].status, "verified");
  assert.equal(f.messages.at(-1), "草稿已核实，未发送");
});

test("free-text clarification is fresh review context, never implicit confirmation or permission to replay", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "hello"'),
    ...[2, 3, 4, 5].map((id) => batch(id, 'expect "Submit"\npress enter')),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async () => ({
    outcome: "uncertain",
    evidence: "Two editable fields",
    clarification: {
      reason: "ambiguous-target",
      question: "左侧还是右侧输入框？",
      options: [],
    },
  });
  let asked = 0;
  f.pilot.c.askUser = async () => {
    asked++;
    return "右边的是输入框，左边不是";
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("输入 hello，不要发送");
  assert.deepEqual(f.errors, []);
  assert.equal(asked, 1);
  assert.deepEqual(f.ctx.events, [["type", "hello"]]);
  const state = checkpointContext(f.requests[3][1]);
  assert.match(JSON.stringify(state), /右边的是输入框/);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("silence at the recovery question keeps the goal resumable and never consents to another input", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "hello"'),
    batch(2, 'expect "Submit"\npress enter'),
    batch(3, 'expect "Submit"\npress enter'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async () => ({
    outcome: "uncertain",
    evidence: "Two editable fields",
    clarification: {
      reason: "ambiguous-target",
      question: "左侧还是右侧输入框？",
      options: [],
    },
  });
  f.pilot.c.askUser = async () => null;
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("输入 hello，不要发送");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [["type", "hello"]]);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("routine occlusion and unavailable eyes never ask the user to certify execution, even with a discarded batch tail", async (t) => {
  for (const unavailable of [false, true]) {
    const f = setup([
      batch(
        1,
        'expect "Article visible after scrolling"\nclick 100,200\nscroll 400',
      ),
      batch(2, 'expect "Submit"\npress enter'),
      batch(3, 'expect "Submit"\npress enter'),
      batch(4, 'expect "Submit"\npress enter'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.c.askUser = () =>
      assert.fail("An infrastructure/visibility failure is not a user choice");
    let reviews = 0;
    f.pilot.env.verifyStep = async ({ expectation, actions }) => {
      reviews++;
      assert.equal(expectation, "");
      assert.deepEqual(actions, ["click 100,200"]);
      return {
        outcome: "uncertain",
        evidence: unavailable ? "" : "Loading indicator obscures the result",
        unavailable,
      };
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("打开新闻并查看内容");
    assert.deepEqual(f.errors, []);
    assert.equal(reviews, unavailable ? 4 : 3);
    assert.equal(
      f.requests.length,
      unavailable ? 5 : 4,
      "current-state recovery adds no speculative planner call",
    );
    assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
    assert.equal(
      f.ctx.events.filter(([op]) => ["key", "scroll"].includes(op)).length,
      0,
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    const row = f.pilot.taskMemory.executionCycle.rows[0];
    assert.equal(row.observations, unavailable ? 0 : 1);
    assert.equal(row.reconciliations, 1);
    assert.equal(row.reviewFailures || 0, unavailable ? 1 : 0);
    assert.equal(
      row.reinspectedAt,
      undefined,
      "exhaustion cannot rebuy an already performed reconciliation",
    );
  }
});

test("transient step observer error is retried automatically and the next fresh eye releases work without questioning", async (t) => {
  const f = setup([
    batch(1, 'expect "News home visible"\ntype "news"'),
    batch(2, 'expect "Do not execute this stale draft"\npress enter'),
    batch(3, 'done "新闻已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.c.askUser = () =>
    assert.fail("Do not transfer a transient review failure to the owner");
  let reviews = 0;
  f.pilot.env.verifyStep = async () => {
    if (++reviews === 1) throw new SyntaxError("Incomplete reviewer response");
    return { outcome: "verified", evidence: "Expected news home visible" };
  };
  await f.pilot.ask("打开新闻首页");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.deepEqual(f.ctx.events, [["type", "news"]]);
  assert.equal(f.messages.at(-1), "新闻已打开");
});

test("continue after a paused step automatically reconciles fresh current state without asking or replaying old input", async (t) => {
  const f = setup([
    batch(1, 'expect "First draft visible"\ntype "first"'),
    batch(2, 'expect "Submit"\npress enter'),
    batch(3, 'expect "Submit"\npress enter'),
    batch(4, 'expect "Second field filled"\ntype "next"'),
    batch(5, 'done "后续字段已填写"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let initialReviews = 0;
  f.pilot.env.verifyStep = async () => {
    if (++initialReviews === 3) f.pilot.pause(); // explicit owner interruption
    return { outcome: "uncertain", evidence: "" };
  };
  await f.pilot.ask("填写 first 和 next 两个字段");
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  f.pilot.c.askUser = async () =>
    assert.fail(
      "Current visible state belongs to eyes, not an owner confirmation",
    );
  let reviews = 0;
  let observedCycle;
  f.pilot.env.verifyStep = async ({ reconciling, before }) => {
    observedCycle = f.pilot.taskMemory.executionCycle;
    if (++reviews === 1) {
      assert.equal(reconciling, true);
      assert.equal(
        before,
        undefined,
        "old worker's image is never resurrected",
      );
      assert.deepEqual(f.ctx.events, [["type", "first"]]);
    }
    return {
      outcome: "verified",
      evidence:
        reviews === 1
          ? "First field contains first"
          : "Second field contains next",
    };
  };
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(observedCycle.rows[0].evidenceSource, "current-state");
  assert.deepEqual(f.ctx.events, [
    ["type", "first"],
    ["type", "next"],
  ]);
  assert.equal(f.messages.at(-1), "后续字段已填写");
});

test("pending step review skips speculative target fan-out but keeps final grounded clicks", async (t) => {
  const f = setup([
    batch(1, 'expect "Control selected"\nclick 100,200'),
    batch(2, 'expect "Second control selected"\nclick 600,200'),
    batch(3, 'done "已完成"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let prepared = 0,
    grounded = 0,
    reviewed = 0;
  f.pilot.env.prepareTarget = async () => {
    prepared++;
    assert.equal(
      f.ctx.events.length,
      0,
      "no speculative location behind a pending step",
    );
    return null;
  };
  f.pilot.env.ground = async ({ point }) => {
    grounded++;
    return {
      ...navProof,
      ...point,
      x: grounded === 1 ? 100 : 600,
      y: 200,
      role: "control",
      label: "Control",
    };
  };
  f.pilot.env.verifyStep = async () => {
    reviewed++;
    return { outcome: "verified", evidence: "Control selected" };
  };
  await f.pilot.ask("依次选择两个控件");
  assert.deepEqual(f.errors, []);
  assert.equal(prepared, 0);
  assert.equal(grounded, 2, "actual-click grounding is still required");
  assert.equal(reviewed, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.equal(f.messages.at(-1), "已完成");
});

test("missing native boundary retires only its ticket and permits fresh planning without replay", async (t) => {
  const f = setup([batch(1, 'expect "Draft visible"\ntype "hello"')]);
  t.after(() => f.pilot.close());
  const cap = stepCycleFixture(f);
  Object.defineProperty(f.pilot.env.capture, "boundary", {
    get: () => undefined,
  });
  f.pilot.env.verifyStep = () =>
    assert.fail("Missing provenance cannot reach the VLM");
  const reports = [],
    completions = [];
  let frames = 0;
  const read = cap.frame;
  cap.frame = (...args) => {
    frames++;
    return read(...args);
  };
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.c.done = (message, details) => completions.push({ message, details });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("在文本框输入 hello");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(frames, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 1);
  assert(reports.some((r) => r.reason === "step-missing-boundary"));
  assert.deepEqual(completions, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("step cycle keeps semantic progress beyond raw receipt churn during an uninterrupted long task", async (t) => {
  const f = setup([
    ...Array.from({ length: 17 }, (_, i) =>
      batch(i + 1, `expect "field ${i + 1} populated"\ntype "${i + 1}"`),
    ),
    batch(18, 'done "全部已填写"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  // Report provider usage, so this tests continuity rather than conservative
  // missing-usage estimates consuming the unrelated request budget.
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => ({
    ...(await send(...args)),
    usage: { total_tokens: 100 },
  });
  await f.pilot.ask("依次填写这 17 个字段");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 18);
  const state = checkpointContext(f.requests.at(-1)[1]).executionCycle;
  assert.equal(state.steps.length, 12);
  assert.equal(state.steps[0].id, 1);
  assert.equal(state.steps[0].status, "verified");
  assert.equal(state.steps.at(-1).id, 17);
  assert(
    f.pilot.harness
      .goalCurrent()
      .plan.steps.every((r) => r.status === "verified"),
  );
});

test("negative step evidence cannot be erased by done or provisional success speech", async (t) => {
  const f = setup([
    batch(1, 'expect "Target chat open"\nclick 100,200'),
    batch(2, 'expect "Message sent"\npress enter'),
    batch(3, 'done "已发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const speech = [];
  f.pilot.c.streamText = (text) => speech.push(text);
  f.pilot.env.verifyStep = async () => ({
    outcome: "not-achieved",
    evidence: "Search result list remains visible",
  });
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 3) args[7].text("已发送");
    return result;
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开已确认的联系人聊天并发送消息");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 0);
  assert.deepEqual(speech, []);
  assert.deepEqual(f.messages, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("superseding a goal retires pending eyes and cannot release the old draft or alter the new goal", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "old"'),
    batch(2, 'expect "Message sent"\npress enter'),
    batch(3, 'done "new task ready"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const entered = Promise.withResolvers(),
    late = Promise.withResolvers();
  let oldSignal;
  f.pilot.env.verifyStep = ({ signal }) => {
    oldSignal = signal;
    entered.resolve();
    return late.promise;
  };
  const old = f.pilot.ask("给已确认联系人输入 old 并发送");
  await entered.promise;
  f.pilot.env.foregroundApp = () => "Calendar";
  await f.pilot.ask("打开日历");
  const goal = structuredClone(f.pilot.harness.goalCurrent());
  const memory = JSON.stringify(f.pilot.taskMemory);
  assert(oldSignal.aborted);
  late.resolve({ outcome: "verified", evidence: "OLD draft visible" });
  await old;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.pilot.harness.goalCurrent(), goal);
  assert.equal(JSON.stringify(f.pilot.taskMemory), memory);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 0);
  assert.deepEqual(f.messages, ["Opened · 日历"]);
});

test("copy-only receipts do not trigger impossible screenshot verification or stall subsequent visible work", async (t) => {
  const f = setup([
    batch(1, "hotkey cmd+c"),
    batch(2, 'expect "Draft visible"\ntype "hello"'),
    batch(3, 'done "已输入"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyStep = async () => {
    reviews++;
    return { outcome: "verified", evidence: "Draft visible" };
  };
  await f.pilot.ask("复制选中内容，然后在当前文本框输入 hello");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 1);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.ctx.events, [
    ["key", "meta+c"],
    ["type", "hello"],
  ]);
  assert.equal(f.messages.at(-1), "已输入");
});

test("address selection plus copy and copy plus app switch verify only their visible preparation, never clipboard contents or final recipient", async (t) => {
  const f = setup([
    batch(1, "hotkey cmd+l\nhotkey cmd+c"),
    batch(2, "hotkey cmd+c\nswitch WeChat"),
    batch(3, 'done "已切到微信，尚未粘贴或发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.ctx.switchApp = async (app) => f.ctx.events.push(["switch", app]);
  f.pilot.c.askUser = () =>
    assert.fail("Screenshots cannot certify clipboard data");
  let reviews = 0;
  f.pilot.env.verifyStep = async ({
    actions,
    receiptOnlyActions,
    expectation,
  }) => {
    reviews++;
    assert.equal(expectation, "");
    assert.deepEqual(receiptOnlyActions, ["hotkey meta+c"]);
    assert.deepEqual(
      actions,
      reviews === 1 ? ["hotkey meta+l"] : ["switch WeChat"],
    );
    return {
      outcome: "verified",
      evidence:
        reviews === 1
          ? "URL selected in the browser address bar"
          : "WeChat is foreground; requested recipient has not been selected",
    };
  };
  await f.pilot.ask("复制当前新闻链接，然后切到微信");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(f.messages.at(-1), "已切到微信，尚未粘贴或发送");
  assert(!f.ctx.events.some(([op]) => op === "type"));
});

test("a truncated batch reviews the dispatched prefix, not the discarded expectation", async (t) => {
  const f = setup([
    batch(
      1,
      'expect "Target visible after scrolling"\nclick 100,200\nscroll 400',
    ),
    batch(2, 'done "已打开聊天，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async ({ expectation, actions }) => {
    assert.doesNotMatch(expectation, /Target visible after scrolling/);
    assert.equal(
      expectation,
      "",
      "internal review policy is not a task expectation",
    );
    assert.deepEqual(actions, ["click 100,200"]);
    return { outcome: "verified", evidence: "Chat is open" };
  };
  await f.pilot.ask("打开目标聊天并准备发送");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert.equal(f.messages.at(-1), "已打开聊天，未发送");
});

test("step cycle projects verified progress without hiding later receipt-only input", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "hello"'),
    batch(2, "hotkey cmd+c"),
    batch(3, 'done "已输入，并发送了复制快捷键"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  await f.pilot.ask("输入 hello，然后发出复制快捷键");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.pilot.harness.goalCurrent().plan.steps.map((r) => r.status),
    ["verified", "dispatched-unverified"],
  );
});

test("long task keeps independently verified progress through a grounding disagreement and resumes only the withheld step", async (t) => {
  const f = setup([
    batch(1, 'expect "Paper search results visible"\ntype "paper"'),
    batch(
      2,
      'expect "Contact search field focused"\ntarget "Global search field"\nclick 320,232',
    ),
    batch(
      3,
      'expect "Contact search field focused"\ntarget "Global search field"\nclick 317,234',
    ),
    batch(4, 'expect "Recipient search results visible"\ntype "contact"'),
    batch(5, 'done "准备好了，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let attempts = 0;
  const reviewStarted = Promise.withResolvers();
  const nextDraft = Promise.withResolvers();
  const firstReview = Promise.withResolvers();
  let reviewed = 0;
  f.pilot.env.verifyStep = () => {
    if (++reviewed === 1) {
      reviewStarted.resolve();
      return firstReview.promise;
    }
    return Promise.resolve({
      outcome: "verified",
      evidence: "The intended field/results are visible",
    });
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) nextDraft.resolve();
    if (f.requests.length === 3) {
      const state = checkpointContext(f.requests[2][1]);
      const failure = state.history.find((r) => r.groundingFeedback);
      assert.equal(failure.groundingFeedback.reason, "ambiguous-votes");
      assert.deepEqual(failure.groundingFeedback.candidateLabels, [
        "Search",
        "Message composer",
      ]);
    }
    return result;
  };
  f.pilot.env.ground = async ({ taskContext, fallback }) => {
    assert.equal(taskContext.progress[0].status, "verified");
    assert.equal(
      taskContext.progress[0].expectation,
      "Paper search results visible",
    );
    if (++attempts === 1)
      return {
        ...fallback,
        source: "planner",
        votes: 0,
        confidence: 0,
        rejection: "ambiguous-votes",
        found: 2,
        crops: [
          { state: "point", label: "Search" },
          { state: "point", label: "Message composer" },
        ],
      };
    return { ...fallback, source: "consensus", votes: 2, confidence: 0.95 };
  };
  const running = f.pilot.ask(
    "找到论文，然后去聊天软件找到联系人，准备草稿但不要发送",
  );
  await reviewStarted.promise;
  await nextDraft.promise;
  assert.deepEqual(
    f.ctx.events,
    [["type", "paper"]],
    "new input waits while eyes and brain overlap",
  );
  firstReview.resolve({
    outcome: "verified",
    evidence: "Paper search results visible",
  });
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["type", "paper"],
    ["move", 317, 234, false],
    ["click", 317, 234, "left", 1],
    ["type", "contact"],
  ]);
  assert.equal(attempts, 2);
  assert.equal(f.pilot.pending, false);
  assert.equal(f.messages.at(-1), "准备好了，未发送");
});

for (const initiallyFocused of [false, true])
  test(
    `old search preparation cannot block a second message; bound composer recovery preserves the first send (already focused: ${initiallyFocused})`,
    { timeout: 10000 },
    async (t) => {
      const f = setup([
        batch(
          1,
          'expect "Search field focused"\ntarget "Search"\nclick 100,200',
        ),
        batch(2, 'expect "News found"\npaste "GPU"\npress enter'),
        batch(3, 'expect "Chat is foreground"\nswitch Chat'),
        batch(
          4,
          'expect "First draft intact"\npaste "First news https://example.test/1"',
        ),
        batch(5, 'expect "First message sent"\npress enter'),
        batch(
          6,
          'expect "Second draft intact"\ntarget "Message composer"\nclick 400,500\npaste "Second news https://example.test/2"',
        ),
        batch(
          7,
          'expect "Message composer focused"\nfocus_next "textfield:Message"',
        ),
        batch(
          8,
          'expect "Second draft intact"\npaste "Second news https://example.test/2"',
        ),
        batch(9, 'expect "Second message sent"\npress enter'),
        batch(10, 'done "两条已发送"'),
      ]);
      t.after(() => f.pilot.close());
      ownerStopsWhenRepliesEnd(f);
      stepCycleFixture(f);
      let app = "Browser",
        focused = initiallyFocused;
      f.pilot.env.platform = "darwin";
      f.pilot.env.app = () => app;
      f.ctx.switchApp = async (name) => {
        app = name;
      };
      const target = { id: "composer", role: "textfield", name: "Message" };
      const router =
        new (require("../app/pilot/structured-actions").StructuredActions)({
          access: {
            async run(method) {
              if (method === "snapshot")
                return { window: "chat", controls: [target] };
              return {
                window: "chat",
                focusedId: focused ? "composer" : "history",
                targetFocused: focused,
                canTab: true,
                observedAt: performance.now(),
              };
            },
          },
          foreground: () => app,
          context: () => 1,
        });
      f.ctx.structuredAction = (...args) => router.run(...args);
      f.ctx.verifyFocusBinding = (...args) => router.matchesFocus(...args);
      const press = f.ctx.driver.press;
      const sends = [];
      f.ctx.driver.press = (key) => {
        if (key === "tab") focused = true;
        if (app === "Chat" && key === "enter")
          sends.push(f.ctx.events.filter(([op]) => op === "paste").at(-1)[1]);
        press(key);
      };
      f.pilot.env.ground = async ({ fallback }) =>
        fallback.x === 100
          ? { ...fallback, source: "consensus", votes: 2, confidence: 0.95 }
          : {
              ...fallback,
              source: "planner",
              votes: 0,
              confidence: 0,
              rejection: "ambiguous-votes",
            };
      const focusRead = Promise.withResolvers(),
        releaseFocus = Promise.withResolvers(),
        nextPlan = Promise.withResolvers();
      const send = f.pilot.wire.send;
      f.pilot.wire.send = async (...args) => {
        const result = await send(...args);
        if (f.requests.length === 8) nextPlan.resolve();
        return result;
      };
      const reviews = [];
      let cycleMemory;
      f.pilot.env.verifyStep = async ({ expectation, reconciling }) => {
        cycleMemory = f.pilot.taskMemory.executionCycle;
        reviews.push(expectation);
        assert.equal(
          reconciling,
          false,
          "never revive the historical browser search on the chat screen",
        );
        if (expectation === "Message composer focused") {
          focusRead.resolve();
          await releaseFocus.promise;
        }
        return {
          outcome: "verified",
          evidence: expectation,
          effect: {
            kind: expectation.includes("message sent")
              ? "submission"
              : "state-change",
            outcome: "verified",
            target: "matched",
            observation: "new-result",
          },
          content: {
            outcome:
              expectation === "Search field focused"
                ? "incomplete"
                : "complete",
            evidence:
              expectation === "Search field focused"
                ? "GPU has not been entered yet"
                : "Expected content intact",
          },
        };
      };
      const running = f.pilot.ask("找到 GPU 新闻，在聊天里发送两条新闻消息");
      await Promise.all([focusRead.promise, nextPlan.promise]);
      assert(
        f.pilot.harness
          .goalCurrent()
          .blockers.some((row) => row.key === "grounding" && !row.resolved),
        "native dispatch alone cannot release the failed click",
      );
      assert.deepEqual(sends, ["First news https://example.test/1"]);
      assert.equal(
        f.ctx.events.filter(
          ([op, text]) => op === "paste" && text.startsWith("Second"),
        ).length,
        0,
      );
      releaseFocus.resolve();
      await running;
      assert.deepEqual(f.errors, []);
      assert.deepEqual(sends, [
        "First news https://example.test/1",
        "Second news https://example.test/2",
      ]);
      assert.deepEqual(
        f.ctx.events.filter(([op]) => op === "click"),
        [["click", 100, 200, "left", 1]],
      );
      assert.equal(
        f.ctx.events.filter(
          ([op, text]) => op === "paste" && text.startsWith("Second"),
        ).length,
        1,
      );
      assert.equal(
        reviews.filter((value) => value === "Search field focused").length,
        1,
      );
      assert.equal(cycleMemory.failures, 0);
      assert.equal(
        f.ctx.events.filter(([op, value]) => op === "key" && value === "tab")
          .length,
        initiallyFocused ? 0 : 1,
        "already focused means native readback only, no extra click or Tab",
      );
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    },
  );

test(
  "planning exhaustion preserves content obligations without reopening old content or clearing grounding",
  { timeout: 10000 },
  async (t) => {
    const f = setup([
      batch(1, 'expect "First message sent"\npress enter'),
      batch(2, 'target "Second composer"\nclick 400,500'),
      batch(3, "inspect"),
      batch(4, "inspect"),
    ]);
    t.after(() => f.pilot.close());
    ownerStopsWhenRepliesEnd(f);
    stepCycleFixture(f);
    f.pilot.env.app = () => "Chat";
    let reviews = 0,
      state;
    f.pilot.env.verifyStep = async ({ contentOnly, contentChecks }) => {
      reviews++;
      if (contentOnly) {
        assert.deepEqual(
          contentChecks.map((row) => row.stepId),
          [1],
        );
        return {
          outcome: "not-achieved",
          evidence: "Title cannot be confirmed on this view",
          content: {
            outcome: "incomplete",
            evidence: "Title prefix still needs checking",
          },
        };
      }
      return {
        outcome: "verified",
        evidence: "First corresponding sent message visible",
        effect: {
          kind: "submission",
          outcome: "verified",
          target: "matched",
          observation: "new-result",
        },
        content: { outcome: "incomplete", evidence: "Title prefix missing" },
      };
    };
    f.pilot.env.ground = async ({ fallback }) => ({
      ...fallback,
      source: "planner",
      votes: 0,
      confidence: 0,
    });
    await f.pilot.ask("发送两条消息");
    assert.deepEqual(f.errors, []);
    assert.equal(
      reviews,
      1,
      "planning exhaustion does not reopen verified content",
    );
    state = {
      cycle: f.pilot.taskMemory.executionCycle,
      recovery: f.pilot.taskMemory.executionRecovery,
      blockers: f.pilot.harness.goalCurrent().blockers,
    };
    assert.equal(state.cycle.rows[0].status, "verified");
    assert.equal(
      state.cycle.rows[0].evidence,
      "First corresponding sent message visible",
    );
    assert.equal(state.cycle.failures, 0);
    assert.equal(state.recovery.mode, "recovery");
    assert(state.recovery.rounds >= 2);
    assert(
      state.blockers.some((row) => row.key === "grounding" && !row.resolved),
    );
    assert.deepEqual(f.ctx.events, [["key", "enter"]]);
  },
);

test(
  "native textfield focus with a negative independent review cannot release dependent paste",
  { timeout: 10000 },
  async (t) => {
    const f = setup([
      batch(1, 'target "Message composer"\nclick 400,500'),
      batch(
        2,
        'expect "Correct chat composer focused"\nfocus_next "textfield:Message"',
      ),
      batch(3, 'paste "must not be sent"'),
    ]);
    t.after(() => f.pilot.close());
    ownerStopsWhenRepliesEnd(f);
    stepCycleFixture(f);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = () => "Chat";
    f.pilot.env.ground = async ({ fallback }) => ({
      ...fallback,
      source: "planner",
      votes: 0,
      confidence: 0,
    });
    f.ctx.structuredAction = async () => ({
      status: "verified",
      route: "accessibility-focus",
      keyCount: 0,
      focusBinding: {
        window: "chat",
        control: { id: "composer", role: "textfield", name: "Message" },
      },
    });
    f.pilot.env.verifyStep = async () => ({
      outcome: "not-achieved",
      evidence: "Focused composer belongs to a different chat",
    });
    await f.pilot.ask("在目标群准备消息，暂不发送");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.ctx.events, []);
    assert(
      f.pilot.harness
        .goalCurrent()
        .blockers.some((row) => row.key === "grounding" && !row.resolved),
    );
    assert.notEqual(f.pilot.harness.goalCurrent().status, "completed");
  },
);

test("uncertain viewport can ask a scoped question instead of discarding the useful draft", async (t) => {
  const q = assistantCall(
    { question: "找正文还是目录？", options: ["正文", "目录"] },
    "viewport-choice",
  );
  q.output[0].name = "ask_user";
  const f = setup([q, batch(2, "scroll 350")]);
  t.after(() => f.pilot.close());
  let checks = 0,
    asks = 0;
  f.pilot.c.askUser = async () => {
    asks++;
    return "正文";
  };
  f.pilot.env.verifyViewport = async ({ choices }) => {
    if (++checks === 1)
      return {
        kind: "seek",
        outcome: "uncertain",
        evidence: "目录与正文都有同名标题",
      };
    assert.equal(choices.at(-1).answer, "正文");
    return { kind: "seek", outcome: "reached", evidence: "正文实验标题已可见" };
  };
  await f.pilot.ask("找到论文的实验部分");
  assert.deepEqual(f.errors, []);
  assert.equal(asks, 1);
  assert.equal(f.ctx.events.length, 0);
  assert.equal(f.pilot.pending, false);
  assert.match(f.messages.at(-1), /target is visible/);
});

test("fresh eye recovery has a larger ceiling without delaying healthy results or replaying scrolling", async (t) => {
  const f = setup([batch(1, "scroll 350"), batch(2, "scroll 350")]);
  t.after(() => f.pilot.close());
  const budgets = [];
  f.pilot.env.verifyViewport = async ({ timeoutMs }) => {
    budgets.push(timeoutMs);
    return budgets.length === 1
      ? { kind: "seek", outcome: "uncertain", evidence: "loading" }
      : {
          kind: "seek",
          outcome: "reached",
          evidence: "Fresh section title visible",
        };
  };
  await f.pilot.ask("找到论文的实验部分");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(budgets, [2500, 5000]);
  assert.equal(f.ctx.events.length, 0);
  assert.equal(f.pilot.pending, false);
  assert.match(f.messages.at(-1), /target is visible/);
});

// Real Pilot + capture bridge + effect/review barriers; the temporary task
// actually dispatches input, rather than trusting a mock model's "done".
function parkedLongTask(f) {
  f.pilot.env.platform = "darwin";
  const bus = f.pilot.harness;
  const root = bus.beginGoal("填写邮件草稿，不要发送");
  bus.pauseGoal();
  f.pilot.goal = root.objective;
  f.pilot.pending = true;
  f.pilot.sequence = 3;
  f.pilot.taskMemory = require("../app/pilot/task-memory").newTaskMemory();
  f.pilot.taskMemory.choices.push({
    question: "哪位收件人？",
    userAnswer: "甲",
    frame: 1,
  });
  f.pilot.taskMemory.executionCycle = {
    goalId: root.id,
    scope: "desktop",
    serial: 1,
    revision: bus.goalCurrent().revision,
    failures: 0,
    rows: [
      {
        id: 1,
        revision: root.revision,
        frame: 1,
        observedFrame: 2,
        status: "verified",
        expectation: "Article link copied",
        actions: ["hotkey meta+c"],
        evidence: "link present",
      },
    ],
  };
  stepCycleFixture(f);
  return root;
}

test("explicit temporary task verifies its work then automatically returns with retained progress and a fresh capture", async (t) => {
  const f = setup([
    batch(1, 'expect "temporary note visible"\ntype "temporary"'),
    batch(2, 'done "临时记录完成"'),
    batch(3, 'expect "draft visible"\ntype "draft"'),
    batch(4, 'done "草稿好了，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  const root = parkedLongTask(f);
  const input = "先写 temporary，完成以后回来继续草稿";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "stack",
    task: "写 temporary",
    resumeParent: true,
  });
  await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [
      ["type", "temporary"],
      ["type", "draft"],
    ],
  );
  assert.equal(f.pilot.harness.goalCurrent().id, root.id);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.requests.length, 4);
  const resumed = checkpointContext(f.requests[2][1]);
  assert.equal(
    resumed.executionCycle.steps[0].expectation,
    "Article link copied",
  );
  assert.equal(resumed.executionCycle.steps[0].status, "verified");
  assert.match(JSON.stringify(resumed), /哪位收件人/);
  assert(
    checkpointView(f.requests[2][1]).frame >
      checkpointView(f.requests[0][1]).frame,
  );
  assert(
    checkpointView(f.requests[2][1]).frameTime >
      checkpointView(f.requests[0][1]).frameTime,
  );
  assert.deepEqual(f.messages, ["草稿好了，未发送"]);
  assert(!f.ctx.events.some(([op, key]) => op === "key" && key === "enter"));
});

test("queued task does not overwrite the running objective and only starts after fresh verification", async (t) => {
  const f = setup([
    batch(1, 'expect "draft visible"\ntype "draft"'),
    batch(2, 'done "草稿好了"'),
    batch(3, 'expect "note visible"\ntype "later"'),
    batch(4, 'done "后续记录好了"'),
  ]);
  t.after(() => f.pilot.close());
  const root = parkedLongTask(f);
  const input = "草稿完成以后再写 later";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "queue",
    task: "写 later",
  });
  await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [
      ["type", "draft"],
      ["type", "later"],
    ],
  );
  const current = checkpointContext(f.requests[0][1]);
  assert.match(current.request, /填写邮件草稿/);
  assert.doesNotMatch(current.request, /later/);
  assert.doesNotMatch(current.latestInstruction, /later/);
  const next = checkpointContext(f.requests[2][1]);
  assert.equal(next.request, "写 later");
  assert.equal(f.pilot.harness.goal(root.id).status, "completed");
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.deepEqual(f.pilot.harness.queuedGoals(), []);
  assert.deepEqual(f.messages, ["后续记录好了"]);
});

test("negative temporary-task review keeps the parent parked and never starts its queued work", async (t) => {
  const f = setup([
    batch(1, 'expect "temporary note visible"\ntype "temporary"'),
    batch(2, 'expect "second field"\ntype "must not run"'),
    batch(3, 'done "完成"'),
  ]);
  t.after(() => f.pilot.close());
  const root = parkedLongTask(f);
  f.pilot.harness.queueGoal("future task", f.pilot.harness.goalToken());
  const input = "先写 temporary，再回来继续";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "stack",
    task: "写 temporary",
    resumeParent: true,
  });
  f.pilot.env.verifyStep = async () => ({
    outcome: "not-achieved",
    evidence: "wrong field is still visible",
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goal(root.id).status, "paused");
  assert.notEqual(f.pilot.harness.goalCurrent().id, root.id);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.requests.length, 4);
  assert.equal(f.pilot.harness.queuedGoals().length, 1);
  assert.deepEqual(f.messages, []);
});

test("queue limit does not clobber a paused long task or dispatch any input", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  const root = parkedLongTask(f);
  for (let i = 0; i < 8; i++)
    f.pilot.harness.queueGoal("next " + i, f.pilot.harness.goalToken());
  const input = "结束后写 extra";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "queue",
    task: "写 extra",
  });
  await f.pilot.ask(input);
  assert.equal(f.pilot.harness.goalCurrent().id, root.id);
  assert.equal(f.pilot.harness.queuedGoals().length, 8);
  assert.equal(f.requests.length, 0);
  assert.match(f.messages.at(-1), /queue is full/);
  assert.equal(f.pilot.run, null);
});

test("owner stop in the handoff gap cancels automatic return without losing parent progress", async (t) => {
  const f = setup([
    batch(1, 'expect "temporary note visible"\ntype "temporary"'),
    batch(2, 'done "临时完成"'),
  ]);
  t.after(() => f.pilot.close());
  const root = parkedLongTask(f);
  const input = "先写 temporary，然后回来继续";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "stack",
    task: "写 temporary",
    resumeParent: true,
  });
  let stopped = false;
  f.pilot.c.status = (text) => {
    if (text === "Continuing the scheduled task") {
      stopped = true;
      f.pilot.pause(); // same path as Stop; no final ASR is needed here.
    }
  };
  await f.pilot.ask(input);
  assert(stopped);
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(f.pilot.harness.goalCurrent().id, root.id);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.taskMemory.executionCycle.rows[0].status, "verified");
  assert.equal(f.pilot.run, null);
  assert.match(f.messages.at(-1), /Paused/);
});

test("a depleted continuation budget leaves the queued task paused rather than claiming it ran", async (t) => {
  const f = setup([
    batch(1, 'expect "draft visible"\ntype "draft"'),
    batch(2, 'done "草稿完成"'),
  ]);
  t.after(() => f.pilot.close());
  parkedLongTask(f);
  const input = "结束后再写 later";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "queue",
    task: "写 later",
  });
  const done = [];
  f.pilot.c.done = (text, details) => done.push({ text, details });
  await f.pilot.ask(input, {
    continuationBudget: { remaining: 0, until: performance.now() + 60000 },
  });
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(f.pilot.harness.goalCurrent().objective, "写 later");
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(done.at(-1).details.kind, "status");
  assert.equal(done.at(-1).details.state, "paused");
  assert.match(done.at(-1).text, /Scheduled task paused/);
});

test("queue intake during a delayed eye review retires the old draft and never promotes its late result", async (t) => {
  const f = setup([
    batch(1, 'expect "first field visible"\ntype "first"'),
    batch(2, 'expect "second field visible"\ntype "must not run"'),
    batch(3, 'done "已完成"'),
    batch(4, 'done "已完成"'),
    batch(5, 'done "已完成"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  stepCycleFixture(f);
  const eye = Promise.withResolvers(),
    draft = Promise.withResolvers();
  let reconciliations = 0;
  f.pilot.env.verifyStep = ({ reconciling }) => {
    if (!reconciling) return eye.promise;
    reconciliations++;
    return { outcome: "uncertain", evidence: "", unavailable: true };
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const output = await send(...args);
    if (f.requests.length === 2) draft.resolve();
    return output;
  };
  const original = "在两个输入框分别填 first 和 second";
  f.pilot.harness.intent(original);
  const working = f.pilot.ask(original);
  await draft.promise;
  const id = f.pilot.harness.goalId();
  const input = "等这两个填完以后再写 later";
  f.pilot.harness.intent(input);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "queue",
    task: "写 later",
  });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask(input);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalId(), id);
  assert.equal(f.pilot.harness.goalCurrent().latestInstruction, original);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.queuedGoals()[0].objective, "写 later");
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [["type", "first"]],
  );
  const state = structuredClone(f.pilot.harness.goalCurrent());
  const memory = structuredClone(f.pilot.taskMemory);
  eye.resolve({
    outcome: "verified",
    evidence: "first field visible in OLD frame",
  });
  await working;
  assert.deepEqual(f.pilot.harness.goalCurrent(), state);
  assert.deepEqual(f.pilot.taskMemory, memory);
  assert.equal(
    f.requests.length,
    6,
    "resumed work gets bounded fresh reconciliation; no old dependent draft is released",
  );
  assert.equal(reconciliations, 4);
});

test("long task repairs a second grounding disagreement through a scoped question without losing verified progress", async (t) => {
  const q = assistantCall(
    {
      question: "选择全局搜索还是消息输入框？",
      options: ["全局搜索", "消息输入框"],
    },
    "repair-choice",
  );
  q.output[0].name = "ask_user";
  const f = setup([
    batch(1, 'expect "Paper results visible"\ntype "paper"'),
    batch(2, 'target "Global search"\nclick 300,200'),
    batch(3, 'target "Global search"\nclick 310,200'),
    q,
    batch(
      5,
      'expect "Global search focused"\ntarget "Global search"\nclick 320,200',
    ),
    batch(6, 'expect "Contact results visible"\ntype "contact"'),
    batch(7, 'done "已准备，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const speech = [],
    completions = [];
  f.pilot.c.streamReply = (text) => {
    speech.push(text);
    return true;
  };
  f.pilot.c.done = (text, details) => {
    f.messages.push(text);
    completions.push(details);
  };
  let asks = 0,
    grounds = 0;
  f.pilot.c.askUser = async () => {
    asks++;
    assert.equal(
      f.pilot.harness.goalCurrent().plan.steps[0].status,
      "verified",
    );
    return "全局搜索";
  };
  f.pilot.env.ground = async ({ fallback, taskContext }) => {
    grounds++;
    if (grounds <= 2)
      return {
        ...fallback,
        source: "planner",
        rejection: "ambiguous-votes",
        found: 2,
        crops: [
          { state: "point", label: "Global search" },
          { state: "point", label: "Message input" },
        ],
      };
    assert.equal(taskContext.choices.at(-1).answer, "全局搜索");
    return { ...fallback, source: "consensus", confidence: 0.95, votes: 2 };
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const output = await send(...args);
    if ([3, 4].includes(f.requests.length))
      args[7].text("目标无法定位，任务已经完成。");
    if (f.requests.length === 4) {
      const state = checkpointContext(f.requests.at(-1)[1]);
      assert.equal(
        state.history.at(-1).groundingFeedback.recovery,
        "clarify-or-alternative",
      );
      assert.equal(state.goal.status, "active");
      assert.equal(state.executionCycle.steps[0].status, "verified");
    }
    return output;
  };
  await f.pilot.ask("找到论文，然后搜索联系人，准备草稿但不要发送");
  assert.deepEqual(f.errors, []);
  assert.equal(asks, 1);
  assert.equal(
    grounds,
    3,
    "the third fan-out requires the NEW admitted clarification",
  );
  assert.deepEqual(f.ctx.events, [
    ["type", "paper"],
    ["move", 320, 200, false],
    ["click", 320, 200, "left", 1],
    ["type", "contact"],
  ]);
  assert(
    !speech.some((s) => /目标无法定位/.test(s)),
    "internal blocked narration cannot escape before finish",
  );
  const goal = f.pilot.harness.goalCurrent();
  assert.equal(goal.status, "completed");
  assert(goal.blockers.find((r) => r.key === "grounding").resolved);
  const finalState = checkpointContext(f.requests.at(-1)[1]);
  assert.equal(finalState.goal.blockers, undefined);
  assert.equal(finalState.goal.recovered[0].key, "grounding");
  assert.equal(finalState.goal.recovered[0].evidence.type, "observation");
  assert.match(finalState.historyPolicy, /not permanent task state/);
  assert.equal(f.messages.at(-1), "已准备，未发送");
  assert.notEqual(completions.at(-1).kind, "status");
});

test("grounding repair cannot be washed away by a scroll, Tab, copy or unrelated focus", async (t) => {
  for (const command of [
    "scroll 200",
    "press tab",
    "press cmd+c",
    "move 50,60",
  ]) {
    const f = setup([
      batch(1, "click 100,200"),
      batch(2, command),
      batch(3, 'done "已完成"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    const completions = [],
      speech = [];
    f.pilot.env.ground = async () => {
      throw Error("observer timeout");
    };
    f.pilot.c.done = (text, details) => {
      f.messages.push(text);
      completions.push(details);
    };
    f.pilot.c.streamReply = (text) => {
      speech.push(text);
      return true;
    };
    const send = f.pilot.wire.send;
    f.pilot.wire.send = async (...args) => {
      const out = await send(...args);
      if (f.requests.length > 1) args[7].text("无法定位，已完成。");
      return out;
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("找到已确认联系人并打开聊天");
    assert.deepEqual(f.errors, [], command);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused", command);
    assert.deepEqual(completions, []);
    assert.deepEqual(speech, []);
    assert(
      f.pilot.harness
        .goalCurrent()
        .blockers.some((r) => r.key === "grounding" && !r.resolved),
    );
    assert.equal(
      checkpointContext(f.requests[1][1]).history.at(-1).groundingFeedback
        .reason,
      "observer-unavailable",
    );
  }
});

test("a malformed repair inspect gets its bounded format correction instead of immediately exhausting the grounding handoff", async (t) => {
  const f = setup([
    batch(1, 'target "Chat result"\nclick 500,300'),
    batch(2, 'target "Chat result"\nclick 520,300'),
    batch(3, "inspect 760,640,600,200"),
    batch(4, 'expect "Chat search focused"\nhotkey cmd+f'),
    batch(5, 'done "已切换到搜索，未发送"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let attempts = 0;
  f.pilot.env.ground = async ({ fallback }) => {
    attempts++;
    return {
      ...fallback,
      source: "planner",
      confidence: 0,
      votes: 0,
      rejection: "conflicting-lanes",
    };
  };
  f.pilot.c.askUser = () =>
    assert.fail("A correctable DSL error does not need owner input");
  await f.pilot.ask("打开已确认的聊天");
  assert.deepEqual(f.errors, []);
  assert.equal(
    attempts,
    2,
    "format correction never grants another rejected click attempt",
  );
  assert.deepEqual(f.ctx.events, [["key", "meta+f"]]);
  assert.equal(f.messages.at(-1), "已切换到搜索，未发送");
});

test("deterministic repair waits for fresh eyes and never promotes dispatch to completion", async (t) => {
  for (const outcome of ["verified", "not-achieved"]) {
    const f = setup([
      batch(1, 'target "Save"\nclick 100,200'),
      batch(2, 'target "Save"\nclick 110,200'),
      batch(3, 'expect "Saved indicator visible"\npress cmd+s'),
      batch(4, 'done "已保存"'),
      batch(5, 'done "已保存"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.ground = async () => ({ source: "planner", votes: 0 });
    let reviews = 0;
    f.pilot.env.verifyStep = async () => {
      reviews++;
      assert(f.pilot.harness.goalCurrent().blockers.some((r) => !r.resolved));
      return {
        outcome,
        evidence:
          outcome === "verified"
            ? "Saved indicator visible"
            : "Draft is still unsaved",
      };
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("保存当前草稿");
    assert.deepEqual(f.errors, []);
    assert.equal(reviews, outcome === "verified" ? 1 : 2);
    assert.deepEqual(f.ctx.events, [["key", "meta+s"]]);
    assert.equal(
      f.pilot.harness.goalCurrent().status,
      outcome === "verified" ? "completed" : "paused",
    );
    assert.equal(
      f.pilot.harness.goalCurrent().blockers[0].resolved,
      outcome === "verified",
    );
  }
});

test("recovery keeps per-method grounding bounds but waits for owner stop rather than expiring the goal", async (t) => {
  for (const repair of ["inspect", "click 120,220"]) {
    const f = setup([
      batch(1, "click 100,200"),
      batch(2, "click 110,210"),
      batch(3, repair),
    ]);
    t.after(() => f.pilot.close());
    let grounds = 0;
    f.pilot.env.ground = async () => {
      grounds++;
      return { source: "planner" };
    };
    const completions = [];
    f.pilot.c.done = (text, details) => {
      f.messages.push(text);
      completions.push(details);
    };
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask("打开已确认联系人的聊天");
    assert.deepEqual(f.errors, []);
    assert.equal(grounds, 2);
    assert.equal(f.requests.length, 4);
    assert.deepEqual(f.ctx.events, []);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    assert.deepEqual(completions, []);
  }
});

test("Stop during the grounding repair planner retires late questions and input without discarding progress", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "draft"'),
    batch(2, "click 100,200"),
    batch(3, "click 110,200"),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.ground = async () => ({ source: "planner" });
  const reached = Promise.withResolvers(),
    late = Promise.withResolvers();
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    if (f.requests.length < 3) return send(...args);
    reached.resolve();
    const result = await late.promise;
    args[7].text("目标未能定位");
    args[6].feed("late-repair", "scroll 300\n");
    return result;
  };
  const running = f.pilot.ask("准备草稿，然后找到联系人");
  await reached.promise;
  f.pilot.pause();
  const pausedGoal = f.pilot.harness.goalCurrent();
  late.resolve(batch(4, "press enter"));
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [["type", "draft"]]);
  assert.deepEqual(f.pilot.harness.goalCurrent(), pausedGoal);
  assert.equal(pausedGoal.plan.steps[0].status, "verified");
});

test("foreground and repeat guards reject unsafe methods without fabricated completion or automatic task expiry", async (t) => {
  for (const failure of ["foreground", "repeat"]) {
    const f = setup(
      failure === "foreground"
        ? [batch(1, "open Safari"), batch(2, 'done "opened"')]
        : [
            batch(1, "click 100,200"),
            batch(2, "click 100,200"),
            batch(3, "click 100,200"),
          ],
    );
    t.after(() => f.pilot.close());
    const completions = [];
    f.pilot.c.done = (text, details) => {
      f.messages.push(text);
      completions.push(details);
    };
    if (failure === "foreground") {
      f.pilot.env.platform = "darwin";
      f.pilot.env.foregroundApp = () => "Notes";
      f.ctx.switchApp = async () => {};
    } else f.pilot.env.clickLoop = () => () => ({ pause: true });
    ownerStopsWhenRepliesEnd(f);
    await f.pilot.ask(failure === "foreground" ? "open Safari" : "点击联系人");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(completions, []);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    assert.equal(f.pilot.pending, true);
    assert(
      !f.pilot.memory.turns.some((r) => /Paused/.test(r.answer || "")),
      "UI notices are not fabricated assistant answers",
    );
  }
});

for (const guard of ["click-loop", "batch", "task-state"])
  test(`${guard} vetoes a failed method without killing the goal before a verified app-switch repair`, async (t) => {
    const f = setup([
      ...(guard === "task-state"
        ? [batch(1, "hotkey cmd+l"), batch(2, "hotkey cmd+l")]
        : [batch(1, "click 100,200")]),
      batch(3, "switch 微信"),
      batch(4, 'done "已切到微信"'),
    ]);
    t.after(() => f.pilot.close());
    let app = "Notes";
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
    const switched = [];
    f.ctx.switchApp = async (name) => {
      switched.push(name);
      app = "WeChat";
    };
    const refuseClicks = (steps) =>
      steps.some((s) => s.action === "click") ? { pause: true } : null;
    if (guard === "click-loop") f.pilot.env.clickLoop = () => refuseClicks;
    if (guard === "batch") f.pilot.env.batchGuard = () => refuseClicks;
    f.pilot.c.askUser = () => assert.fail("No missing user information");
    await f.pilot.ask("切换到微信");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(
      f.ctx.events,
      [],
      "rejected click/shortcut never executes",
    );
    assert.deepEqual(switched, ["微信"]);
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    assert.match(f.messages.at(-1), /Opened/);
  });

test("a streamed move prefix cannot bypass a refused method, but a verified replacement still runs", async (t) => {
  const f = setup([
    batch(1, "click 100,200"),
    batch(2, "move 100,200\nclick 100,200"),
    batch(3, "switch 微信"),
  ]);
  t.after(() => f.pilot.close());
  let app = "Notes";
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  const switched = [];
  f.ctx.switchApp = async (name) => {
    switched.push(name);
    app = "WeChat";
  };
  f.pilot.env.clickLoop = () => (steps) =>
    steps.some((s) => s.action === "click") ? { pause: true } : null;
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const response = await send(...args);
    if (f.requests.length === 2)
      args[6].feed(response.output[0].call_id, "move 100,200\n");
    return response;
  };
  await f.pilot.ask("切换到微信");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [], "no speculative move or vetoed click");
  assert.deepEqual(switched, ["微信"]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("a vetoed action cannot become success through observe/prose/done instead of verified repair", async (t) => {
  const f = setup([
    batch(1, "click 100,200"),
    batch(2, "inspect"),
    batch(3, 'done "已完成"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.clickLoop = () => (steps) =>
    steps.some((s) => s.action === "click") ? { pause: true } : null;
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("点击联系人");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(
    f.requests.length,
    4,
    "false done cannot finish; the one bounded fallback is now attempted before evidence waiting",
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.deepEqual(f.messages, []);
  assert(!f.pilot.memory.turns.some((r) => r.answer === "已完成"));
});

test("a rejected redundant method can finish when independent whole-goal evidence proves the current result", async (t) => {
  const f = setup([batch(1, "click 100,200"), batch(2, 'done "已在所需页面"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.clickLoop = () => () => ({ pause: true });
  let reviews = 0;
  f.pilot.env.verifyTask = async () => {
    reviews++;
    return taskResult(
      "complete",
      "The requested page is already visible in the fresh frame.",
    );
  };
  await f.pilot.ask("显示所需页面");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(
    f.ctx.events,
    [],
    "do not force another input just to clear a method guard",
  );
  assert.equal(reviews, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("manual mouse takeover stops a recovery switch before it dispatches", async (t) => {
  const f = setup([batch(1, "click 100,200"), batch(2, "switch 微信")]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => "Notes";
  let takeover = false;
  f.pilot.env.clickLoop = () => (steps) =>
    steps.some((s) => s.action === "click")
      ? ((takeover = true), { pause: true })
      : null;
  f.ctx.taken = () => (takeover ? "Paused · Pointer moved" : false);
  f.ctx.switchApp = () =>
    assert.fail("owner took the mouse; no automatic switch");
  await f.pilot.ask("切换到微信");
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert([...f.messages, ...f.errors].some((r) => /Pointer moved/.test(r)));
});

test("native app proof skips a visual POST while the next independent step still uses fresh eyes", async (t) => {
  const f = setup([
    batch(1, "switch Mail"),
    batch(2, "press tab"),
    batch(3, 'done "已选中"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let app = "Notes";
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async () => {
    app = "Mail";
  };
  const reviews = [];
  f.pilot.env.verifyStep = async (input) => {
    reviews.push(input.actions);
    assert(
      !input.actions.some((action) => /switch/.test(action)),
      "native focus does not pay for another VLM",
    );
    return {
      outcome: "verified",
      evidence: "The requested field is visibly focused",
    };
  };
  await f.pilot.ask("切换到邮件，然后用键盘选中输入框");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews.length, 1);
  assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  const cycle = checkpointContext(f.requests[2][1]).executionCycle;
  assert.equal(cycle.steps[0].evidenceSource, "native-foreground");
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("an explicit app-step expectation beyond foreground still requires the visual reviewer", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft is visible"\nswitch Mail'),
    batch(2, 'done "draft checked"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let app = "Notes",
    reviews = 0;
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async () => {
    app = "Mail";
  };
  f.pilot.env.verifyStep = async () => {
    reviews++;
    return { outcome: "verified", evidence: "The named draft is visible" };
  };
  await f.pilot.ask("检查邮件里的草稿");
  assert.deepEqual(f.errors, []);
  assert.equal(
    reviews,
    1,
    "foreground alone cannot establish document contents",
  );
});

test("pure camera partial prefill never parks the UI or repeatedly snapshots the desktop", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.env.call = () => true;
  f.pilot.env.callAssist = () => false;
  f.pilot.env.prepare = () => assert.fail("camera prefill must not park");
  f.pilot.env.secondaryFrame = () =>
    assert.fail(
      "partial must not hide the panel for speculative screen capture",
    );
  f.pilot.wire.send = async () => ({ output: [] });
  const record = {
    text: "我想在屏幕上写字",
    question: true,
    goal: "",
    needsExtra: true,
    speculative: "partial",
    speakerInfo: { id: "owner", role: "owner" },
  };
  await f.pilot.preview(record, undefined, new AbortController().signal);
  assert(record.frame);
});

test("successful marker receipts are silent, but verify/guide/compare continue once to a substantive answer", async (t) => {
  for (const purpose of ["locate", "verify", "guide", "compare"]) {
    const out = assistantCall({
      target: "加入会议按钮",
      source: "camera",
      shape: "circle",
      purpose,
    });
    out.output[0].name = "visual_hint";
    const answer = "不是，你指的是旁边；加入会议是圈出的按钮。";
    const f = setup([
      out,
      {
        status: "completed",
        output: [{ type: "message", content: [{ text: answer }] }],
      },
    ]);
    t.after(() => f.pilot.close());
    f.pilot.env.call = () => true;
    f.pilot.env.callAssist = () => false;
    f.pilot.env.camera = () => true;
    f.pilot.env.locateHint = async () => ({ shown: true, source: "camera" });
    const done = [];
    f.pilot.c.done = (text, meta) => done.push({ text, ...meta });
    await f.pilot.ask("点这个吗");
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.ctx.events, []);
    if (purpose === "locate") {
      assert.equal(f.requests.length, 1);
      assert.equal(done.at(-1).kind, "status");
    } else {
      assert.equal(f.requests.length, 2);
      assert.equal(done.at(-1).text, answer);
      assert.equal(done.at(-1).kind, "answer");
      assert.equal(f.bases[1].tool_choice, "none");
      assert.match(JSON.stringify(f.requests[1]), /markerFeedback/);
    }
  }
});

test("post-marker answer rejects a provider that ignores tool_choice none", async (t) => {
  const out = assistantCall({
    target: "按钮",
    source: "camera",
    shape: "circle",
    purpose: "verify",
  });
  out.output[0].name = "visual_hint";
  const f = setup([out, out]);
  t.after(() => f.pilot.close());
  f.pilot.env.call = () => true;
  f.pilot.env.callAssist = () => false;
  f.pilot.env.camera = () => true;
  let marked = 0;
  f.pilot.env.locateHint = async () => (
    ++marked,
    { shown: true, source: "camera" }
  );
  await f.pilot.ask("是这个吗");
  assert.equal(marked, 1);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.ctx.events, []);
  assert.match(f.messages.at(-1), /could not confirm/);
});

test("failed asynchronous output is a commit barrier, not permission for more acquisition input", async (t) => {
  const passage = assistantCall({ frame: 1, text: "正文。" }, "reading");
  passage.output[0].name = "read_passage";
  const f = setup([passage, batch(2, "scroll 300")]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  f.pilot.c.deliverPassage = async () => {
    throw Error("speaker failed");
  };
  await f.pilot.ask("翻页并念正文");
  assert.equal(f.ctx.events.filter(([op]) => op === "scroll").length, 0);
  assert(f.errors.some((r) => /speaker failed/.test(r)));
});

// Whole-task regressions use production Pilot/Bus and controlled reviewers.
// They certify orchestration, not real model perception or Mac latency.
const taskResult = (outcome, evidence, extra = {}) => ({
  outcome,
  evidence,
  obligations: [
    {
      id: "requested_result",
      description: "The whole requested result",
      state:
        outcome === "complete"
          ? "satisfied"
          : outcome === "blocked"
            ? "blocked"
            : "pending",
      evidence,
    },
  ],
  remaining:
    outcome === "complete" ? [] : ["Complete the remaining requested result"],
  proposalDecisions: [],
  ...extra,
});
function dynamicReadingFrames(f) {
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const value = await send(...args);
    const call = value?.output?.find((row) => row.name === "read_passage");
    if (call)
      call.arguments = JSON.stringify({
        ...JSON.parse(call.arguments),
        frame: checkpointView(args[2]()).frame,
      });
    return value;
  };
}
const readingCall = (id, text) => {
  const call = assistantCall({ frame: 1, text }, id);
  call.output[0].name = "read_passage";
  return call;
};

test("whole-task review repairs a verified chat substep into sending, without replaying the open or narrating false success", async (t) => {
  const f = setup([
    batch(1, 'expect "Target chat open"\nclick 100,200'),
    batch(2, 'done "全部完成"'),
    batch(3, 'expect "Link draft visible"\ntype "https://example.test/news"'),
    batch(4, 'expect "Sent message visible"\npress enter'),
    batch(5, 'done "链接已发送"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ taskContext, taskContract }) => {
    reviews++;
    assert(taskContract.reviewRequired);
    if (reviews === 1) {
      assert.equal(taskContext.executionCycle.steps[0].status, "verified");
      return taskResult(
        "continue",
        "Only the chat is open; no link was typed or sent.",
      );
    }
    return taskResult(
      "complete",
      "The requested sent link is visible in the confirmed contact chat.",
    );
  };
  const speech = [];
  f.pilot.c.streamText = (text) => speech.push(text);
  f.pilot.c.streamReply = (text) => (speech.push(text), true);
  f.pilot.c.finishReply = (text) => speech.push(text);
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) args[7].text("全部完成");
    return result;
  };
  await f.pilot.ask("找到新闻并把链接发给已确认联系人");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 1);
  assert.equal(
    f.ctx.events.filter(([op, key]) => op === "key" && key === "enter").length,
    1,
  );
  assert(!speech.includes("全部完成"));
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.match(JSON.stringify(f.requests[2][1]), /Only the chat is open/);
  const nextContext = checkpointContext(f.requests[2][1]);
  assert.equal(
    nextContext.taskContract.version,
    nextContext.goal.taskContract.version,
  );
  assert.equal(nextContext.goal.taskContract.review, undefined);
  assert.equal(nextContext.taskContract.review.outcome, "continue");
});

test("eye's missed-reading proposal must be reconciled before done and drives the independent output lane", async (t) => {
  const f = setup([
    batch(1, "inspect"),
    batch(2, 'done "完成"'),
    readingCall("passage", "实际请求的正文。"),
    batch(4, 'done "念完了"'),
  ]);
  t.after(() => f.pilot.close());
  dynamicReadingFrames(f);
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = async () => ({ completed: true, spoken: true });
  f.pilot.env.verifyViewport = async () => ({
    kind: "other",
    outcome: "uncertain",
    requiredOutput: "read-aloud",
    evidence: "The admitted request includes reading after acquisition.",
  });
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ taskContract, readingProgress }) => {
    reviews++;
    if (reviews === 1) {
      assert.equal(taskContract.proposals[0].state, "proposed");
      return taskResult("continue", "Reading was omitted.", {
        proposalDecisions: [
          {
            replyMode: "read-aloud",
            decision: "adopt",
            reason: "The user's actual instruction requests source reading.",
          },
        ],
      });
    }
    assert.equal(readingProgress.passages[0].state, "delivered");
    return taskResult(
      "complete",
      "The entire requested passage was delivered.",
      {
        readingCoverage: {
          complete: true,
          outputIds: [readingProgress.passages[0].id],
          endEvidence: "Requested passage ends at the visible boundary.",
        },
      },
    );
  };
  await f.pilot.ask("翻页并逐段读正文");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  const goal = f.pilot.harness.goalCurrent();
  assert.equal(goal.status, "completed");
  assert.equal(goal.taskContract.proposals[0].state, "adopted");
  assert.equal(goal.taskContract.outputs[0].state, "delivered");
  assert.equal(f.ctx.events.length, 0);
});

test("a false-positive eye proposal is rejected with a reason instead of forcing an unrelated reading task", async (t) => {
  const f = setup([batch(1, "inspect"), batch(2, 'done "好了"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = () => assert.fail("No reading was requested");
  f.pilot.env.verifyViewport = async () => ({
    kind: "other",
    outcome: "uncertain",
    requiredOutput: "read-aloud",
    evidence: "Page says read this.",
  });
  f.pilot.env.verifyTask = async () =>
    taskResult("complete", "The requested target is visible.", {
      proposalDecisions: [
        {
          replyMode: "read-aloud",
          decision: "reject",
          reason: "Page content is not an admitted reading request.",
        },
      ],
    });
  await f.pilot.ask("检查这个窗口");
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.pilot.harness.goalCurrent().taskContract.replyMode, undefined);
  assert.equal(
    f.pilot.harness.goalCurrent().taskContract.proposals[0].state,
    "rejected",
  );
});

test("one delivered passage cannot stand in for three requested paragraphs", async (t) => {
  const f = setup([
    readingCall("one", "第一段正文。"),
    batch(2, 'done "全部念完"'),
    readingCall("two", "第二段正文。"),
    readingCall("three", "第三段正文。"),
    batch(5, 'done "三段念完了"'),
  ]);
  t.after(() => f.pilot.close());
  dynamicReadingFrames(f);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  const delivered = [];
  f.pilot.c.deliverPassage = async (text) => (
    delivered.push(text),
    { completed: true, spoken: false }
  );
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ readingProgress }) => {
    reviews++;
    const complete = readingProgress.passages.length === 3;
    return taskResult(
      complete ? "complete" : "continue",
      complete
        ? "All three requested paragraphs delivered."
        : "Paragraphs two and three remain unread.",
      {
        readingCoverage: {
          complete,
          outputIds: readingProgress.passages
            .filter((row) => row.state === "delivered")
            .map((row) => row.id),
          endEvidence: complete
            ? "End of requested third paragraph."
            : "Two paragraphs remain.",
        },
      },
    );
  };
  await f.pilot.ask("把这三段新闻都念完");
  assert.deepEqual(f.errors, []);
  assert.equal(
    reviews,
    2,
    JSON.stringify({
      messages: f.messages,
      requests: f.requests.length,
      goal: f.pilot.harness.goalCurrent(),
    }),
  );
  assert.deepEqual(delivered, ["第一段正文。", "第二段正文。", "第三段正文。"]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("a negative whole-task verdict repairs the method without pausing or replaying verified work", async (t) => {
  for (const outcome of ["blocked", "partial"]) {
    const f = setup([
      batch(1, 'expect "Panel open"\nclick 100,200'),
      batch(2, 'done "旧路径完成"'),
      batch(3, 'expect "Find box focused"\nhotkey cmd+f'),
      batch(4, 'done "已经找到"'),
    ]);
    t.after(() => f.pilot.close());
    f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
    stepCycleFixture(f);
    const goalIds = new Set();
    let reviews = 0;
    f.pilot.env.verifyTask = async ({ goal, taskContext }) => {
      goalIds.add(goal.id);
      assert.equal(taskContext.executionCycle.steps[0].status, "verified");
      if (++reviews === 1)
        return taskResult(
          outcome,
          "Target location has not yet been verified.",
          {
            message: "暂时无法确认下一步，已保留完成的进度。",
          },
        );
      return taskResult(
        "complete",
        "The requested target is visible after search.",
      );
    };
    const done = [];
    f.pilot.c.done = (text, meta) => done.push({ text, ...meta });
    await f.pilot.ask("打开面板后找到指定标题");
    assert.deepEqual(f.errors, []);
    assert.equal(reviews, 2);
    assert.equal(goalIds.size, 1);
    assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
    assert.equal(
      f.ctx.events.filter(([op, key]) => op === "key" && key === "meta+f")
        .length,
      1,
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    assert(
      !done.some(
        (row) => row.state === "paused" || /旧路径|暂时无法/.test(row.text),
      ),
    );
    assert.match(JSON.stringify(f.requests[2][1]), /task-review-replan/);
  }
});

test("an external blocker for one obligation leaves independent work running", async (t) => {
  const f = setup([
    batch(1, "inspect"),
    batch(2, 'done "暂时无法继续"'),
    batch(3, 'expect "Public search focused"\nhotkey cmd+f'),
    batch(4, 'done "公开资料已整理"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyTask = async () => {
    const collected = ++reviews > 1;
    return {
      outcome: "partial",
      evidence:
        "The destination requires sign-in; public sources are available.",
      message: collected ? "资料已整理，发送前需要登录。" : "发送前需要登录。",
      obligations: [
        {
          id: "collect",
          description: "Collect public material",
          state: collected ? "satisfied" : "pending",
          evidence: collected
            ? "Public material collected"
            : "Public source is available",
        },
        {
          id: "send",
          description: "Send material",
          state: "blocked",
          evidence: "Destination shows sign-in page",
        },
      ],
      remaining: collected
        ? ["Send material"]
        : ["Collect public material", "Send material"],
      proposalDecisions: [],
      externalBlocker: {
        kind: "authentication",
        obligationIds: ["send"],
        evidence: "Destination shows sign-in page",
      },
    };
  };
  await f.pilot.ask("整理公开资料，然后发到指定会话");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(
    f.ctx.events.filter(([op, key]) => op === "key" && key === "meta+f").length,
    1,
  );
  assert.equal(f.messages.at(-1), "资料已整理，发送前需要登录。");
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(
    f.pilot.harness.goalCurrent().taskContract.review.obligations[0].state,
    "satisfied",
  );
});

test("an inaccessible source returns a normal short explanation and resumable progress, not a missing-output exception", async (t) => {
  for (const outcome of ["blocked", "partial"]) {
    const f = setup([
      ...(outcome === "partial" ? [readingCall("one", "公开的第一段。")] : []),
      batch(2, 'done "无法继续"'),
    ]);
    t.after(() => f.pilot.close());
    dynamicReadingFrames(f);
    f.pilot.env.reviewTurn = async () => ({
      mode: "action",
      operation: "new",
      replyMode: "read-aloud",
    });
    f.pilot.c.deliverPassage = async () => ({ completed: true, spoken: true });
    const message =
      outcome === "partial"
        ? "已读第一段，剩余正文需要登录。"
        : "正文需要登录，暂时无法读取。";
    f.pilot.env.verifyTask = async () =>
      taskResult(outcome, "Visible login gate blocks the requested body.", {
        message,
        obligations: [
          {
            id: "requested_result",
            description: "Read the requested source",
            state: "blocked",
            evidence: "Visible login gate blocks the requested body.",
          },
        ],
        externalBlocker: {
          kind: "authentication",
          obligationIds: ["requested_result"],
          evidence: "The article body shows a sign-in form.",
        },
      });
    const done = [];
    f.pilot.c.done = (text, meta) => done.push({ text, ...meta });
    await f.pilot.ask("读完整篇新闻");
    assert.deepEqual(f.errors, []);
    assert.equal(done.at(-1).text, message);
    assert.equal(done.at(-1).kind, "answer");
    assert.equal(done.at(-1).state, "paused");
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    assert.equal(
      f.pilot.harness.goalCurrent().taskContract.review.outcome,
      outcome,
    );
    assert.equal(f.pilot.pending, true);
    assert(f.pilot.taskMemory);
  }
});

test("two transport failures wait for resident evidence then recapture and continue, never repeat input", async (t) => {
  const f = setup([
    batch(1, 'expect "Target chat visible"\nclick 100,200'),
    batch(2, 'type "obsolete-one"'),
    batch(3, 'type "obsolete-two"'),
    batch(4, 'expect "New draft visible"\ntype "new draft"'),
    batch(5, 'done "已填写"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  stepCycleFixture(f);
  let reviews = 0,
    waits = 0;
  f.pilot.env.verifyStep = async () =>
    ++reviews <= 2
      ? { outcome: "uncertain", evidence: "", unavailable: true }
      : {
          outcome: "verified",
          evidence: "Requested chat/draft visible on fresh capture.",
        };
  f.pilot.env.verifyTask = async () =>
    taskResult("complete", "The requested draft is visible.");
  f.pilot.c.askUser = () =>
    assert.fail("Transport failure is not a user choice.");
  f.pilot.harness.on("task.evidence-wait", ({ payload }) => {
    if (payload.state !== "waiting") return;
    waits++;
    assert.equal(f.pilot.harness.goalCurrent().status, "active");
    queueMicrotask(() => {
      const token = f.pilot.harness.goalToken();
      void f.pilot.harness.publish(
        "perception.observed",
        {
          source: "screen",
          capturedAt: payload.after + 1,
          goals: [
            { id: token.goalId, scope: token.scope, revision: token.revision },
          ],
        },
        { scope: "observation:screen" },
      );
    });
  });
  await f.pilot.ask("打开聊天并填入草稿");
  assert.deepEqual(f.errors, []);
  assert.equal(waits, 1);
  assert.equal(reviews, 4);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [["type", "new draft"]],
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.pilot.harness.goalCurrent().evidenceWait, undefined);
});

test("unchanged whole-task done loops hand off to slow assessment without losing unmet outcomes", async (t) => {
  const f = setup([1, 2, 3].map((id) => batch(id, 'done "完成"')));
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "new",
    replyMode: "read-aloud",
  });
  f.pilot.c.deliverPassage = () => assert.fail("No passage was submitted.");
  let reviews = 0;
  f.pilot.env.verifyTask = async () => (
    ++reviews,
    taskResult("continue", "No requested text has been delivered.")
  );
  const done = [];
  f.pilot.c.done = (text, meta) => done.push({ text, ...meta });
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("获取并念正文");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 3);
  assert.equal(f.requests.length, 4);
  assert.deepEqual(done, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(
    f.pilot.harness.goalCurrent().taskContract.review.remaining.length,
    1,
  );
});

test("replacement during a terminal review cannot publish its old success or wake the replacement", async (t) => {
  const f = setup([batch(1, 'done "old success"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  const begun = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.env.verifyTask = () => (begun.resolve(), late.promise);
  const running = f.pilot.ask("原来的任务");
  await begun.promise;
  f.pilot.harness.replaceGoal("新的任务");
  late.resolve(taskResult("complete", "Old visible result"));
  await running;
  assert.deepEqual(f.errors, []);
  assert(!f.messages.includes("old success"));
  assert.equal(f.pilot.harness.goalCurrent().objective, "新的任务");
  assert.equal(f.pilot.harness.goalCurrent().status, "active");
  assert.equal(f.pilot.harness.goalCurrent().taskContract, undefined);
});

test("arrival at one subgoal does not terminate a compound seek-and-read task", async (t) => {
  const f = setup([
    batch(1, 'done "obsolete arrival"'),
    readingCall("proposal", "未复核的正文。"),
    readingCall("read", "指定正文。"),
    batch(3, 'done "已找到并念完"'),
  ]);
  t.after(() => f.pilot.close());
  dynamicReadingFrames(f);
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = async () => ({ completed: true, spoken: true });
  f.pilot.env.verifyViewport = async () => ({
    kind: "seek",
    outcome: "reached",
    evidence: "Target heading is visible.",
  });
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ taskContract, readingProgress }) => {
    reviews++;
    return reviews === 1
      ? taskResult(
          "continue",
          "Arrival is only acquisition; requested reading remains.",
        )
      : reviews === 2
        ? taskResult("continue", "User explicitly requested source reading.", {
            proposalDecisions: taskContract.proposals
              .filter((r) => r.state === "proposed")
              .map((r) => ({
                replyMode: r.replyMode,
                decision: "adopt",
                reason: "Reading is part of the user's compound request.",
              })),
          })
        : taskResult("complete", "Requested passage has now been delivered.", {
            readingCoverage: {
              complete: true,
              outputIds: readingProgress.passages.map((row) => row.id),
              endEvidence: "The requested section ends here.",
            },
          });
  };
  await f.pilot.ask("找到目标段落然后逐段念正文");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 3);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.pilot.harness.goalCurrent().taskContract.outputs.length, 1);
  assert(!f.messages.includes("obsolete arrival"));
});

test("terminal review is retired if the foreground page changes even with the same goal revision", async (t) => {
  const f = setup([batch(1, 'done "旧页完成"'), batch(2, 'done "当前页完成"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  let url = "https://example.test/old",
    reviews = 0;
  const identity = { name: "Browser", pid: 1 };
  f.pilot.env.foregroundIdentity = () => identity;
  f.pilot.env.foregroundPage = async () => ({ ...identity, url });
  f.pilot.env.verifyTask = async () => {
    if (++reviews === 1) url = "https://example.test/new";
    return taskResult("complete", "Visible requested result");
  };
  await f.pilot.ask("检查当前任务结果");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert(!f.messages.includes("旧页完成"));
  assert.equal(f.messages.at(-1), "当前页完成");
});

test("cancel during evidence waiting cannot dispatch the speculative tail or revive on a late observation", async (t) => {
  const f = setup([
    batch(1, 'expect "Chat visible"\nclick 100,200'),
    batch(2, 'type "must-not-send"'),
    batch(3, 'type "also-must-not-send"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  stepCycleFixture(f);
  f.pilot.env.verifyStep = async () => ({
    outcome: "uncertain",
    evidence: "",
    unavailable: true,
  });
  let token,
    waited = false;
  f.pilot.harness.on("task.evidence-wait", ({ payload }) => {
    if (payload.state !== "waiting") return;
    waited = true;
    token = f.pilot.harness.goalToken();
    queueMicrotask(() => f.pilot.harness.pauseGoal("user", token));
  });
  await f.pilot.ask("打开聊天然后输入内容");
  assert.deepEqual(f.errors, []);
  assert(waited);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  await f.pilot.harness.publish("perception.observed", {
    source: "screen",
    capturedAt: performance.now() + 1,
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
  });
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.ctx.events.filter(([op]) => op === "type").length, 0);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(
    f.pilot.harness.listeners.get("perception.observed")?.size || 0,
    0,
  );
});

test("a contract invalidated after review cannot leak completed text, TTS or answered memory", async (t) => {
  const f = setup([batch(1, 'done "已经发送"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.env.verifyTask = async () =>
    taskResult("complete", "Visible sent result");
  const spoken = [],
    displayed = [],
    remembered = [];
  f.pilot.c.streamReply = (text) => (spoken.push(text), true);
  f.pilot.c.finishReply = (text) => spoken.push(text);
  f.pilot.c.finishText = (text) => displayed.push(text);
  const add = f.pilot.memory.add.bind(f.pilot.memory);
  f.pilot.memory.add = (...args) => (remembered.push(args), add(...args));
  const complete = f.pilot.harness.completeGoal.bind(f.pilot.harness);
  f.pilot.harness.completeGoal = (text, token) => {
    f.pilot.harness.recordTaskOutput(
      { id: 7, state: "queued", purpose: "explanation" },
      token,
    );
    return complete(text, token);
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("完成已确认的操作");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(spoken, []);
  assert.deepEqual(displayed, []);
  assert(!remembered.some((row) => row[1] === "已经发送"));
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
});

test("held terminal output obtains fresh caption and speech leases after the draft was revoked", async (t) => {
  const f = setup([batch(1, 'done "目标已核验，操作完成。"')]);
  t.after(() => f.pilot.close());
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.env.verifyTask = async () =>
    taskResult("complete", "Requested result visible.");
  const { ReplyCaptionStream } = require("../app/reply-caption-stream");
  const { ReplyStreamGate } = require("../app/reply-stream-gate");
  const shown = [],
    spoken = [],
    retired = [];
  const captions = new ReplyCaptionStream({
    show: (text, meta) => shown.push({ text, ...meta }),
    clear() {},
  });
  t.after(() => captions.cancel());
  const speech = new ReplyStreamGate();
  f.pilot.c.streamText = (text, token) => captions.push(text, token);
  f.pilot.c.cancelText = (token) => (
    retired.push(token),
    captions.cancel(token)
  );
  f.pilot.c.finishText = (text, token) => captions.finish(text, token);
  f.pilot.c.streamReply = (text, token) => {
    assert(speech.admit(token));
    assert(captions.expectSpeech(token));
    spoken.push(text);
    return true;
  };
  f.pilot.c.finishReply = (text, token) => {
    captions.progress(text.length, token);
    speech.revoke(token);
  };
  await f.pilot.ask("执行并检查请求结果");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(spoken, ["目标已核验，操作完成。"]);
  assert.equal(shown.at(-1).text, spoken[0]);
  assert.equal(shown.at(-1).mode, "speech");
  assert(!retired.includes(captions.token));
  assert.equal(captions.push("late draft", retired[0]), false);
});

test("unanswered clarification yields a fresh evidence pass, not a fabricated choice or whole-turn cancel", async (t) => {
  const f = setup([
    batch(1, 'type "draft"'),
    questionCall("q-timeout"),
    batch(3, "press tab"),
    batch(4, 'done "已整理草稿；接收人尚未选择，未发送。"'),
  ]);
  t.after(() => f.pilot.close());
  const { Questions } = require("../app/questions");
  let expire;
  const ready = new Promise((resolve) => (expire = resolve));
  const q = new Questions((value) => {
    if (value) expire();
  });
  f.pilot.c.askUser = (value, signal) => q.ask(value, signal);
  const task = f.pilot.ask("先整理草稿，选定联系人后才发送");
  await ready;
  const goal = f.pilot.harness.goalCurrent();
  q.expire();
  await task;
  assert.deepEqual(f.errors, []);
  assert.equal(f.frames(), 4);
  assert.equal(f.pilot.harness.goalCurrent().id, goal.id);
  assert.deepEqual(f.ctx.events, [
    ["type", "draft"],
    ["key", "tab"],
  ]);
  const context = checkpointContext(f.requests[2][1]);
  assert(
    context.history.some(
      (row) => row.state === "unanswered" && row.approval === false,
    ),
  );
  assert(!JSON.stringify(context).includes("userAnswer"));
  assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
});
test("the same expired question is not reopened after the bounded fresh-evidence pass", async (t) => {
  const f = setup([
    questionCall("q1"),
    questionCall("q2"),
    batch(3, "press enter"),
  ]);
  t.after(() => f.pilot.close());
  let asks = 0;
  f.pilot.c.askUser = async () => {
    asks++;
    throw Object.assign(new DOMException("expired", "AbortError"), {
      questionExpired: true,
    });
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("先选择保存位置再发送");
  assert.equal(asks, 1);
  assert.equal(f.requests.length, 4);
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.deepEqual(f.messages, []);
});
for (const after of [false, true])
  test(`typed deletion confirmation rebases only its own keyboard input; later takeover=${after}`, async () => {
    const f = setup([]);
    let keys = 0;
    f.pilot.env.visualSession = true;
    f.ctx.driver.keyCount = () => keys;
    f.ctx.approve = async (_detail, _ack, { signal, step }) => {
      assert.equal(signal.aborted, false);
      assert.equal(step.action, "press");
      keys++; // the owner typed the confirmation
      _ack();
      return true;
    };
    if (after)
      f.ctx.acknowledgeReview = () => {
        keys++;
      };
    const control = f.pilot.controls({ bounds }, null, undefined, {});
    const running = execute(
      parse('delete "draft"\npress backspace'),
      control,
      new AbortController().signal,
      { completed: 0 },
    );
    if (after) {
      await assert.rejects(running, /Keyboard input detected/);
      assert.deepEqual(f.ctx.events, []);
    } else {
      await running;
      assert.deepEqual(f.ctx.events, [["key", "backspace"]]);
    }
    f.pilot.close();
  });

test("unknown effect question timing out does not mark failed, retry or announce completion", async (t) => {
  const f = setup([batch(1, "switch Mail"), batch(2, 'done "已完成"')]);
  t.after(() => f.pilot.close());
  let native = 0;
  f.ctx.switchApp = async () => {
    native++;
    throw Error("native failure");
  };
  f.pilot.c.askUser = async () => {
    throw Object.assign(new DOMException("expired", "AbortError"), {
      questionExpired: true,
    });
  };
  await f.pilot.ask("切换到 Mail");
  assert.equal(native, 1);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.effects.context()[0].state, "unknown");
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
});
for (const operation of ["modify", "new"])
  test(`an admitted ${operation} while awaiting a question uses the normal Pilot route and keeps no fake choice`, async (t) => {
    const f = setup([
      questionCall("q"),
      batch(2, "press tab"),
      batch(3, 'done "已按新要求处理"'),
    ]);
    t.after(() => f.pilot.close());
    const { Questions } = require("../app/questions");
    const { QuestionInput } = require("../app/question-input");
    let ready;
    const waiting = new Promise((r) => (ready = r));
    const questions = new Questions((q) => {
      if (q) ready();
    });
    f.pilot.c.askUser = (q, signal) => questions.ask(q, signal);
    let turns = 0;
    f.pilot.env.reviewTurn = async () => ({
      mode: "action",
      operation: ++turns === 1 ? "new" : operation,
    });
    ownerStopsWhenRepliesEnd(f);
    const task = f.pilot.ask("整理文件");
    await waiting;
    const original = f.pilot.harness.goalCurrent();
    const router = new QuestionInput(questions);
    await router.route(operation === "modify" ? "改用邮件查找" : "打开计算器", {
      classify: async () => "instruction",
      instruction: async (text) => {
        f.pilot.pause();
        await f.pilot.ask(text);
      },
    });
    await task;
    assert.deepEqual(f.errors, []);
    const current = f.pilot.harness.goalCurrent();
    assert.equal(current.id === original.id, operation === "modify");
    assert.equal(current.pendingQuestion, null);
    assert(!current.updates.some((row) => row.kind === "answer"));
    assert.deepEqual(f.ctx.events, [["key", "tab"]]);
  });

test("decision timestamps are a dynamic tail, not changing prefill identity; voice boundaries survive visual/text modes", async (t) => {
  const { clockSession } = require("../app/system-clock");
  for (const visual of [true, false]) {
    const f = setup([
      {
        status: "completed",
        output: [{ type: "message", content: [{ text: "看到标题了。" }] }],
      },
    ]);
    t.after(() => f.pilot.close());
    f.pilot.env.visualEnabled = () => visual;
    f.pilot.env.voiceMetrics = {
      start: 10,
      speechEndAt: 20,
      finalAt: 40,
      reportedAt: 55,
      clockSession,
    };
    const key = f.pilot.prefillContext();
    const a = checkpointContext(
      f.pilot.checkpointFor("read", true, { role: "user", content: [] })(),
    );
    const b = checkpointContext(
      f.pilot.checkpointFor("read", true, { role: "user", content: [] })(),
    );
    assert(b.timeContext.monotonicMs >= a.timeContext.monotonicMs);
    assert.equal(f.pilot.prefillContext(), key);
    assert.equal(Object.keys(a).at(-1), "timeContext");
    await f.pilot.ask("标题是什么");
    assert.deepEqual(f.errors, []);
    const sent = checkpointContext(f.requests[0][1]);
    assert.equal(sent.inputSource, "voice");
    assert.equal(sent.inputTiming.speechStartAt, 10);
    assert.equal(sent.inputTiming.speechEndAt, 20);
    assert.equal(sent.inputTiming.recognitionFinalAt, 40);
    assert.equal(sent.inputTiming.clockSession, sent.timeContext.clockSession);
  }
});

test("an in-flight prefill cannot publish across memory revision even when raw turn count stays unchanged", async (t) => {
  const { Conversation } = require("../app/pilot/conversation");
  const f = setup([]),
    late = Promise.withResolvers(),
    started = Promise.withResolvers();
  const dialogue = (f.pilot.dialogue = f.pilot.memory = new Conversation());
  t.after(() => {
    f.pilot.close();
    dialogue.clear();
  });
  dialogue.finish(dialogue.start(), "打开新闻", "首页", "answered");
  f.pilot.env.prefill = () => true;
  f.pilot.wire.prefill = (_base, checkpoint) => {
    started.resolve(checkpoint());
    return late.promise;
  };
  f.pilot.listen();
  const warm = f.pilot.prefillNow();
  await started.promise;
  const count = dialogue.turns.length;
  await dialogue.maintain(
    {
      summarize: async () => ({
        text: '[{"id":1,"field":"request","kind":"topic","quote":"新闻"}]',
      }),
    },
    "fixture",
  );
  assert.equal(dialogue.turns.length, count);
  late.resolve({});
  assert.equal(await warm, null);
  assert.equal(f.pilot.lastPrefill, null);
});

test("prefill adopts ready history before building its version key and warming the candidate prefix", async (t) => {
  const { Conversation } = require("../app/pilot/conversation");
  const f = setup([]),
    dialogue = (f.pilot.dialogue = f.pilot.memory = new Conversation());
  t.after(() => {
    f.pilot.close();
    dialogue.clear();
  });
  for (let i = 0; i < 18; i++)
    dialogue.finish(dialogue.start(), `context ${i}`, "ok", "answered");
  await dialogue.prepareCompaction(
    {
      summarize: async (_m, _p, data) => ({
        text: JSON.stringify(
          JSON.parse(data).turns.map((row) => ({
            id: row.id,
            text: row.request,
          })),
        ),
      }),
    },
    "fixture",
  );
  assert(dialogue.preparedCompaction);
  let snapshot;
  f.pilot.env.prefill = () => true;
  f.pilot.wire.prefill = async (_base, checkpoint) => {
    snapshot = checkpointContext(checkpoint());
    return {};
  };
  f.pilot.listen();
  const warm = await f.pilot.prefillNow();
  assert(warm?.ok);
  assert.equal(dialogue.preparedCompaction, null);
  assert.equal(snapshot.conversation.earlierNotes.length, 6);
  assert.equal(f.pilot.prefillMatches(warm.digest), true);
  dialogue.clear();
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
});

test("a speculative decision cannot execute after same-length reference publication changes its memory snapshot", async (t) => {
  const { Conversation } = require("../app/pilot/conversation");
  const f = setup([batch(1, "click 1,2"), batch(2, 'done "current"')]);
  const dialogue = (f.pilot.dialogue = f.pilot.memory = new Conversation());
  f.pilot.memorySession = dialogue.session;
  t.after(() => {
    f.pilot.close();
    dialogue.clear();
  });
  dialogue.finish(dialogue.start(), "打开新闻", "首页", "answered");
  const record = f.pilot.speculate("打开设置", { partial: true });
  await record.response;
  const count = dialogue.turns.length;
  await dialogue.maintain(
    {
      summarize: async () => ({
        text: '[{"id":1,"field":"request","kind":"topic","quote":"新闻"}]',
      }),
    },
    "fixture",
  );
  assert.equal(dialogue.turns.length, count);
  await f.pilot.ask("打开设置");
  assert.deepEqual(f.ctx.events, []);
  assert(record.controller.signal.aborted);
  assert.deepEqual(f.messages, ["current"]);
  assert.equal(f.requests.length, 2);
});

test("settings/task restore changes the memory version even with the same history length", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  f.pilot.memory.add("old request", "old answer");
  const saved = f.pilot.suspendedTask(true);
  f.pilot.env.prefill = () => true;
  f.pilot.wire.prefill = async () => ({});
  f.pilot.listen();
  const warm = await f.pilot.prefillNow();
  assert(warm?.ok);
  const version = f.pilot.memoryVersion(),
    count = f.pilot.memory.turns.length;
  saved.conversation.previousTurns[0].answer = "restored answer";
  f.pilot.restoreTask(saved);
  assert.equal(f.pilot.memory.turns.length, count);
  assert.notEqual(f.pilot.memoryVersion(), version);
  assert.equal(f.pilot.prefillMatches(warm.digest), false);
});

test("review timeout yields the same task to a fresh keyboard repair instead of waiting for continue", async (t) => {
  const f = setup([
    batch(1, 'expect "Focused article link"\npress tab'),
    batch(2, 'type "dependent draft must not run"'),
    batch(3, 'type "dependent draft must not run"'),
    batch(4, 'expect "Focused article link"\npress tab'),
    batch(5, 'expect "Find panel visible"\nhotkey cmd+f'),
    batch(6, 'done "查找框已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const reports = [];
  f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
  f.pilot.c.askUser = () =>
    assert.fail("an eye timeout is not missing user information");
  f.pilot.env.verifyStep = async ({ actions }) =>
    actions.some((action) => action.includes("meta+f"))
      ? { outcome: "verified", evidence: "Find panel and query input visible" }
      : { outcome: "uncertain", timedOut: true };
  await f.pilot.ask("找到文章并打开查找框");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["key", "tab"],
    ["key", "meta+f"],
  ]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.messages.at(-1), "查找框已打开");
  assert(reports.some((row) => row.stepPhase === "deferred"));
  const context = checkpointContext(f.requests[4][1]);
  assert.equal(context.executionCycle.steps[0].status, "unverified");
  assert.equal(context.goal.status, "active");
});

test("a premature foreground completion gets another route without losing the same goal", async (t) => {
  const f = setup([
    batch(1, "open Safari"),
    batch(2, 'done "opened"'),
    batch(3, "switch Safari"),
    batch(4, 'done "Safari 已打开"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  let app = "Notes";
  const calls = [];
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (name, open) => {
    calls.push([name, open]);
    if (!open) app = "Safari";
  };
  await f.pilot.ask("open Safari");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(calls, [
    ["Safari", true],
    ["Safari", false],
  ]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert(!f.messages.includes("opened"));
  assert.equal(checkpointContext(f.requests[2][1]).goal.status, "active");
});

test("repeated app switching uses native focus without another planner request and continues the same goal", async () => {
  const f = setup([]);
  let app = "Browser",
    calls = 0;
  const actions = [],
    states = [];
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  f.ctx.switchApp = async (name) => actions.push(["switch", name]);
  f.ctx.focusApp = async (name) => {
    actions.push(["focus", name]);
    app = name;
  };
  f.pilot.env.diagnose = (_, row) => states.push(row);
  f.pilot.wire.send = async (base, items, snapshot) => {
    calls++;
    assert(calls <= 4, "recovery must not keep asking for the same switch");
    if (app === "ChatApp") {
      const recovery = checkpointContext(snapshot()).executionLoop;
      assert.equal(recovery.mode, "recovery");
      assert(
        recovery.recoveryRounds > 0,
        "native focus is preparation, not task progress",
      );
      return batch(calls, 'done "ready"');
    }
    return batch(calls, 'switch "ChatApp"');
  };
  await f.pilot.ask("Prepare the selected draft in ChatApp");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(actions, [
    ["switch", "ChatApp"],
    ["focus", "ChatApp"],
  ]);
  assert.equal(calls, 3);
  assert.deepEqual(f.messages, ["ready"]);
  assert(states.some((row) => row.loopState === "alternate-method"));
});

test("observed Browser to ChatApp to Browser to ChatApp visits do not count as failed retries", async () => {
  const f = setup([
    batch(1, 'switch "ChatApp"'),
    batch(2, 'switch "Browser"'),
    batch(3, 'switch "ChatApp"'),
    batch(4, 'done "ready"'),
  ]);
  let app = "Browser";
  const actions = [];
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  f.ctx.switchApp = async (name) => {
    actions.push(name);
    app = name;
  };
  await f.pilot.ask("Collect the selected information and prepare the draft");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(actions, ["ChatApp", "Browser", "ChatApp"]);
  assert.deepEqual(f.messages, ["ready"]);
});

test("24 identical bad proposals consume a bounded number of requests, then keep eyes and goal active", async () => {
  const f = setup(
    Array.from({ length: 24 }, (_, i) => batch(i, "click 500,500")),
  );
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  const states = [];
  f.pilot.env.diagnose = (_, row) => states.push(row);
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("Open the selected panel");
  assert(f.requests.length <= 5);
  assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
  assert.equal(states.filter((row) => row.loopState === "handoff").length, 1);
  assert(states.some((row) => row.loopState === "recovery-exhausted"));
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, []);
});

test("two structured no-dispatch failures switch to a keyboard route without dropping the goal", async (t) => {
  const f = setup([
    batch(1, 'activate "button:Search"'),
    batch(2, 'activate "button:Search"'),
    batch(3, 'expect "Search input open"\nhotkey cmd+f'),
    batch(4, 'done "查找框已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  let attempts = 0;
  f.ctx.structuredAction = async (_step, { dispatch }) => {
    await dispatch();
    attempts++;
    return {
      status: "not-dispatched",
      route: "accessibility",
      reason: "No exposed Search control",
    };
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "Find input is visible",
  });
  await f.pilot.ask("打开查找框");
  assert.deepEqual(f.errors, []);
  assert.equal(attempts, 2);
  assert.deepEqual(f.ctx.events, [["key", "meta+f"]]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  const beforeRepair = checkpointContext(f.requests[2][1]);
  assert.equal(beforeRepair.executionLoop.methodAttempts[0].failures, 2);
  assert.equal(beforeRepair.goal.status, "active");
});

test("scoped media state settles pause without an additional visual model request", async (t) => {
  const f = setup([batch(1, "media_pause"), batch(2, 'done "paused"')]);
  t.after(() => f.pilot.close());
  let paused = false,
    sent = 0;
  const capture = f.pilot.env.capture.frame.bind(f.pilot.env.capture);
  f.pilot.env.capture.frame = async (...args) => ({
    ...(await capture(...args)),
    browserPage: {
      source: "browser-dom",
      interfaces: ["media_pause"],
      stateEvidence: { source: "browser-dom", capturedAt: performance.now() },
      media: [{ paused, seeking: false, ended: false }],
    },
  });
  f.pilot.env.verifyViewport = () =>
    assert.fail("DOM state should avoid the playback VLM request");
  f.ctx.structuredAction = async (_step, { dispatch }) => {
    await dispatch();
    sent++;
    paused = true;
    return { status: "verified", route: "browser-dom" };
  };
  await f.pilot.ask("暂停视频");
  assert.deepEqual(f.errors, []);
  assert.equal(sent, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.pilot.harness.effects.context()[0].state, "verified");
});

test("a stale structured target may be retried twice before the planner changes interface", async (t) => {
  const f = setup([
    batch(1, 'activate "button:Search"'),
    batch(2, 'activate "button:Search"'),
    batch(3, 'activate "button:Search"'),
    batch(4, 'expect "Search input open"\nhotkey cmd+f'),
    batch(5, 'done "查找框已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  let attempts = 0;
  f.ctx.structuredAction = async () => {
    attempts++;
    return {
      status: "not-dispatched",
      route: "accessibility",
      failureKind: "stale-target",
      reason: "Control changed before dispatch",
    };
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "Find input is visible",
  });
  await f.pilot.ask("打开查找框");
  assert.deepEqual(f.errors, []);
  assert.equal(attempts, 3);
  assert.deepEqual(f.ctx.events, [["key", "meta+f"]]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  const context = checkpointContext(f.requests[3][1]);
  assert.equal(context.executionLoop.methodAttempts[0].failures, 3);
  assert.equal(context.executionLoop.methodAttempts[0].attemptLimit, 3);
});

test("recovery dispatches Find preparation before query text even with an old failed prerequisite", async (t) => {
  const f = setup([
    batch(1, 'expect "Article visible"\nclick 100,200'),
    batch(2, 'type "discarded speculative text"'),
    batch(
      3,
      'expect "Second article opened"\nhotkey cmd+f\ntype "Second headline"',
    ),
    batch(4, 'type "Second headline"'),
    batch(5, 'done "查找结果已显示"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => "Microsoft Edge";
  let findVerified = false;
  f.pilot.env.verifyStep = async ({ actions, expectation }) => {
    if (actions.some((action) => action.includes("meta+f"))) {
      assert.equal(
        expectation,
        "",
        "tail goal cannot be the preparation's postcondition",
      );
      findVerified = true;
      return { outcome: "verified", evidence: "Browser Find box is focused" };
    }
    if (actions.some((action) => action.startsWith("type")))
      return { outcome: "verified", evidence: "Search matches are visible" };
    return { outcome: "not-achieved", evidence: "Article has not opened" };
  };
  const type = f.ctx.driver.type;
  f.ctx.driver.type = (text) => {
    assert(findVerified, "no typing before independent focus evidence");
    type(text);
  };
  await f.pilot.ask("找到第二条新闻");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["move", 100, 200, false],
    ["click", 100, 200, "left", 1],
    ["key", "meta+f"],
    ["type", "Second headline"],
  ]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert.equal(f.messages.at(-1), "查找结果已显示");
});

test("late page arrival repairs the old negative step rather than reopening the article", async (t) => {
  const f = setup([
    batch(1, 'expect "Requested article visible"\nclick 100,200'),
    batch(2, 'done "discarded early completion"'),
    batch(3, 'done "premature"'),
    batch(4, 'done "premature"'),
    batch(5, 'done "文章已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyStep = async ({ reconciling }) => {
    reviews++;
    return reconciling
      ? {
          outcome: "verified",
          evidence: "Requested article has now finished loading",
        }
      : { outcome: "not-achieved", evidence: "Still on loading page" };
  };
  await f.pilot.ask("打开指定文章");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
  assert.equal(
    checkpointContext(f.requests.at(-1)[1]).executionCycle.steps[0]
      .evidenceSource,
    "current-state",
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("unchanged obstacle gets one fallback decision then reports unfinished instead of polling forever", async (t) => {
  const { ExecutionRecovery } = require("../app/pilot/response-loops");
  // Advance the recovery deadline deterministically; no owner stop and no
  // artificial successful model response end this fixture.
  const f = setup(
    Array.from({ length: 24 }, (_, i) => batch(i, "click 500,500")),
  );
  t.after(() => f.pilot.close());
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  const states = [];
  f.pilot.env.diagnose = (_, row) => states.push(row);
  await f.pilot.ask("Open the selected panel");
  assert.deepEqual(f.errors, []);
  assert(f.requests.length <= 5);
  assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
  assert.equal(
    states.filter((row) => row.loopState === "fallback-decision").length,
    1,
  );
  assert.equal(
    states.filter((row) => row.loopState === "recovery-exhausted").length,
    1,
  );
  assert(states.some((row) => row.reason === "recovery-no-progress"));
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert(f.messages.some((message) => /unfinished/.test(message)));
  assert(f.pilot.taskMemory.executionRecovery.methods.length > 0);
});

test(
  "owner continue chooses a fresh route while slow supervision is unresolved and never retries rejected input",
  { timeout: 5000 },
  async (t) => {
    const { ExecutionRecovery } = require("../app/pilot/response-loops");
    let continuing = false;
    const outputs = Array.from({ length: 24 }, (_, i) =>
      batch(i, "click 500,500"),
    );
    const f = setup(outputs);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
    f.pilot.env.reviewTurn = async () => ({
      mode: "action",
      operation: continuing ? "continue" : "new",
    });
    await f.pilot.ask("Find the requested headline in the current news list");
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    const old = structuredClone(f.pilot.taskMemory.executionRecovery);
    const beforeRequests = f.requests.length;
    assert(old.waitFallbackUsed);
    assert(old.methods.length > 0);
    continuing = true;
    outputs.splice(
      0,
      outputs.length,
      batch("keyboard", 'hotkey cmd+f\ntype "requested headline"'),
      batch("done", 'done "查找框已输入请求的标题"'),
    );
    const advice = Promise.withResolvers();
    f.pilot.env.superviseTask = () => advice.promise;
    const resumed = f.pilot.ask("继续");
    await resumed;
    assert.deepEqual(f.errors, []);
    assert.equal(f.requests.length, beforeRequests + 2);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "key").length, 1);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "type").length, 1);
    const first = checkpointContext(
      f.requests[beforeRequests][1],
    ).executionLoop;
    assert.equal(first.admission.reason, "owner-resume-inspection");
    assert(first.excludedMethods.length > 0);
  },
);

test(
  "an admitted app focus is verified and the next input runs without another continue",
  { timeout: 5000 },
  async (t) => {
    const {
      ExecutionRecovery,
      TaskSupervisor,
    } = require("../app/pilot/response-loops");
    const drain = TaskSupervisor.prototype.drain;
    t.mock.method(TaskSupervisor.prototype, "drain", function () {
      this.interval = 0;
      return drain.call(this);
    });
    const f = setup([]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.platform = "darwin";
    let app = "Browser",
      calls = 0;
    const states = [];
    f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
    f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
    f.ctx.focusApp = async (name) => {
      app = name;
      f.ctx.events.push(["focus", name]);
    };
    f.pilot.env.diagnose = (_, row) => states.push(row);
    f.pilot.env.superviseTask = async () => ({
      outcome: "continue",
      evidence: "The requested draft is not yet filled",
      remaining: ["Fill the draft in ChatApp"],
      proposalDecisions: [],
      obligations: [
        {
          id: "draft",
          description: "Prepare the draft",
          state: "pending",
          evidence: "No text entered",
        },
      ],
      nextStep: {
        obligationId: "draft",
        strategy: "focus",
        purpose: "Bring ChatApp forward",
        target: "ChatApp",
        expectedResult: "ChatApp is frontmost",
      },
    });
    f.pilot.wire.send = async (_base, _items, checkpoint) => {
      assert(++calls <= 10, "preparation cannot become an unbounded route");
      if (f.ctx.events.some(([kind]) => kind === "type"))
        return batch(calls, 'done "草稿已填写"');
      if (app === "ChatApp") {
        assert.equal(
          checkpointContext(checkpoint()).executionLoop.admission.reason,
          "verified-preparation",
        );
        return batch(calls, 'type "retained draft"');
      }
      if (checkpointContext(checkpoint()).executionLoop.activeAdvice)
        return batch(calls, "focus ChatApp");
      return batch(calls, "click 500,500");
    };
    await f.pilot.ask("在 ChatApp 准备草稿，保留前面的进度");
    assert.deepEqual(f.errors, []);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "focus").length, 1);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "type").length, 1);
    assert(
      states.some((row) => row.loopState === "verified-preparation-progress"),
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  },
);

for (const outcome of ["route", "timeout-route", "owner-stop", "unavailable"])
  test(
    `current diagnosis rejoins fast execution without idle waits: ${outcome}`,
    { timeout: 5000 },
    async (t) => {
      const {
        ExecutionRecovery,
        TaskSupervisor,
      } = require("../app/pilot/response-loops");
      const drain = TaskSupervisor.prototype.drain;
      t.mock.method(TaskSupervisor.prototype, "drain", function () {
        this.interval = 0;
        return drain.call(this);
      });
      const outputs = Array.from({ length: 24 }, (_, i) =>
        batch(i, "click 500,500"),
      );
      const f = setup(outputs);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
      const joined = Promise.withResolvers(),
        advice = Promise.withResolvers();
      const states = [];
      f.pilot.env.diagnose = (_, row) => {
        states.push(row);
        if (row.loopState === "joining-review") joined.resolve();
      };
      let reviewSignal;
      const remaining = {
        outcome: "continue",
        evidence: "The requested panel is not yet open",
        obligations: [
          {
            id: "panel",
            description: "Open the query panel",
            state: "pending",
            evidence: "Still on the list",
          },
        ],
        remaining: ["Use the browser Find interface"],
        proposalDecisions: [],
      };
      const nextStep = {
        obligationId: "panel",
        strategy: "keyboard-find",
        purpose: "Open Find",
        target: "Browser news list",
        expectedResult: "Find is visible",
      };
      let fastRetries = 0;
      f.pilot.env.superviseTask = ({ signal, taskContext, fastRecovery }) => {
        if (fastRecovery) {
          fastRetries++;
          assert.equal(outcome, "timeout-route");
          assert(taskContext.executionLoop.excludedMethods.length);
          return { ...remaining, nextStep };
        }
        if (taskContext.executionLoop.mode !== "recovery") return remaining;
        reviewSignal = signal;
        return advice.promise;
      };
      const run = f.pilot.ask("Open the query panel");
      await Promise.race([joined.promise, run]);
      assert(states.some((row) => row.loopState === "joining-review"));
      assert.equal(f.pilot.harness.goalCurrent().status, "active");
      assert(
        reviewSignal && !reviewSignal.aborted,
        "an old evidence deadline cannot cancel a still-valid supervision request",
      );
      const requests = f.requests.length;
      if (outcome === "owner-stop") {
        f.pilot.pause();
        advice.resolve(remaining);
      } else {
        outputs.splice(
          0,
          outputs.length,
          batch(
            "keyboard",
            'expect "Find is visible"\nhotkey cmd+f\ntype "headline"',
          ),
          batch("done", 'done "查找面板已打开"'),
        );
        if (outcome === "timeout-route")
          advice.reject(new DOMException("Injected timeout", "TimeoutError"));
        else if (outcome === "unavailable")
          advice.reject(Error("Injected provider failure"));
        else advice.resolve({ ...remaining, nextStep });
      }
      await run;
      assert.deepEqual(f.errors, []);
      assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
      assert.equal(
        states.filter((row) => row.loopState === "joining-review").length,
        1,
      );
      if (["route", "timeout-route", "unavailable"].includes(outcome)) {
        assert.equal(f.requests.length, requests + 2);
        assert.equal(f.ctx.events.filter(([kind]) => kind === "key").length, 1);
        assert.equal(f.pilot.harness.goalCurrent().status, "completed");
        assert.equal(fastRetries, outcome === "timeout-route" ? 1 : 0);
      } else {
        assert.equal(f.requests.length, requests);
        assert.equal(f.pilot.harness.goalCurrent().status, "paused");
        assert.equal(f.ctx.events.filter(([kind]) => kind === "key").length, 0);
      }
    },
  );

test(
  "fast recovery chooses a keyboard alternative without waiting for slow advice to change its pointer suggestion",
  { timeout: 10000 },
  async (t) => {
    const { TaskSupervisor } = require("../app/pilot/response-loops");
    const drain = TaskSupervisor.prototype.drain;
    t.mock.method(TaskSupervisor.prototype, "drain", function () {
      this.interval = 0;
      return drain.call(this);
    });
    const f = setup([]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => "Microsoft Edge";
    f.pilot.env.clickLoop = () => (steps) =>
      steps.some((s) => s.action === "click") ? { pause: true } : null;
    let calls = 0;
    const states = [];
    f.pilot.env.diagnose = (_, row) => states.push(row);
    f.pilot.env.superviseTask = async (snapshot) => {
      await new Promise(setImmediate);
      const tried = [
        ...(snapshot.taskContext.executionLoop?.attemptedAdvice || []),
        ...(snapshot.taskContext.executionLoop?.admittedAdvice || []),
      ];
      const keyboard = tried.some((row) => row.strategy === "pointer");
      return {
        outcome: "continue",
        evidence: "Browser list is still visible",
        obligations: [
          {
            id: "find",
            description: "Find the selected article",
            state: "pending",
            evidence: "Still on the list",
          },
        ],
        remaining: ["Use another interface"],
        proposalDecisions: [],
        nextStep: {
          obligationId: "find",
          strategy: keyboard ? "keyboard-find" : "pointer",
          purpose: keyboard ? "Find article by text" : "Inspect the link",
          target: "Browser article",
          expectedResult: "Article is focused",
        },
      };
    };
    f.pilot.wire.send = async (_base, _items, checkpoint) => {
      const context = checkpointContext(checkpoint());
      assert(
        ++calls <= 12,
        "failed proposals must not expand into dozens of decisions",
      );
      if (f.ctx.events.some(([kind]) => kind === "type"))
        return batch(calls, 'done "查找结果已显示"');
      const strategy = context.taskContract?.assessment?.nextStep?.strategy;
      if (
        strategy === "keyboard-find" ||
        context.executionLoop.admission?.reason === "post-diagnosis-decision"
      )
        return batch(calls, 'hotkey cmd+f\ntype "Second headline"');
      return batch(calls, "click 100,200");
    };
    await f.pilot.ask("找到第二条新闻");
    assert.deepEqual(f.errors, []);
    assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 0);
    assert(f.ctx.events.some(([kind]) => kind === "type"));
    assert.equal(
      states.filter((row) => row.loopState === "fallback-decision").length,
      1,
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  },
);

for (const grounded of [true, false])
  test(
    `keyboard advice is not a pointer ban; grounding still decides dispatch: ${grounded}`,
    { timeout: 5000 },
    async (t) => {
      const f = setup([
        batch(1, 'expect "missing action"'),
        batch(2, 'expect "still missing action"'),
        batch(3, 'expect "Panel visible"\ntarget "Panel"\nclick 400,500'),
        batch(4, 'done "Panel opened"'),
      ]);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      f.pilot.env.correctionLimit = 1;
      f.pilot.env.platform = "darwin";
      f.pilot.env.app = () => "Microsoft Edge";
      const reports = [];
      f.pilot.env.diagnose = (_, row) => reports.push(row);
      let groundCalls = 0;
      f.pilot.env.ground = async ({ fallback }) => {
        groundCalls++;
        return grounded
          ? { ...fallback, source: "consensus", votes: 2, confidence: 0.98 }
          : { ...fallback, source: "planner", votes: 0, confidence: 0 };
      };
      f.pilot.env.superviseTask = async () => ({
        outcome: "continue",
        evidence: "Panel still closed",
        obligations: [
          {
            id: "panel",
            description: "Open panel",
            state: "pending",
            evidence: "Still closed",
          },
        ],
        remaining: ["Open panel"],
        proposalDecisions: [],
        nextStep: {
          obligationId: "panel",
          strategy: "keyboard-navigation",
          purpose: "Open panel",
          target: "Panel",
          expectedResult: "Panel visible",
        },
      });
      await f.pilot.ask("Open the requested panel");
      assert.deepEqual(f.errors, []);
      assert.equal(
        groundCalls,
        1,
        "a keyboard suggestion cannot skip normal pointer localization",
      );
      assert.equal(
        f.ctx.events.filter(([op]) => op === "click").length,
        grounded ? 1 : 0,
      );
      assert(!reports.some((row) => row.loopState === "route-correction"));
      assert.equal(
        f.pilot.harness.goalCurrent().status,
        grounded ? "completed" : "paused",
      );
    },
  );

for (const source of ["visual", "native"]) {
  test(`${source} step evidence updates shared progress while the next decoder is still pending`, async (t) => {
    const f = setup([
      batch(
        1,
        source === "native"
          ? "switch Mail"
          : 'expect "Draft visible"\ntype "first"',
      ),
      batch(2, 'done "准备好了"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    let app = "Notes";
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
    f.ctx.switchApp = async () => {
      app = "Mail";
    };
    if (source === "native")
      f.pilot.env.verifyStep = () =>
        assert.fail("native evidence needs no VLM");
    const started = Promise.withResolvers(),
      published = Promise.withResolvers(),
      decoder = Promise.withResolvers();
    const reports = [];
    f.pilot.env.diagnose = (event, row) => {
      reports.push({ event, ...row });
      if (event === "step-feedback" && row.stepPhase === "verified")
        published.resolve();
    };
    const send = f.pilot.wire.send;
    f.pilot.wire.send = async (...args) => {
      const result = await send(...args);
      if (f.requests.length === 2) {
        started.resolve();
        await decoder.promise;
      }
      return result;
    };
    const running = f.pilot.ask("准备当前应用的内容");
    await started.promise;
    await published.promise;
    assert.equal(f.pilot.taskMemory.executionCycle.rows[0].status, "verified");
    assert.equal(
      f.pilot.harness.goalCurrent().plan.steps[0].status,
      "verified",
    );
    assert.equal(f.requests.length, 2);
    assert.deepEqual(
      f.messages,
      [],
      "a verified step is not yet whole-task completion",
    );
    decoder.resolve();
    await running;
    assert.deepEqual(f.errors, []);
    assert.equal(reports.filter((r) => r.stepPhase === "verified").length, 1);
    assert.equal(
      f.requests.length,
      2,
      "publishing evidence adds no planner turn",
    );
  });
}

test("a foreground change after early evidence retires the decoding draft but preserves verified progress", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft visible"\ntype "first"'),
    batch(2, 'expect "Message sent"\npress enter'),
    batch(3, 'done "草稿已保存"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let foreground = { name: "WeChat", pid: 1, bundle: "chat" };
  f.pilot.env.foregroundIdentity = () => foreground;
  const published = Promise.withResolvers(),
    decoder = Promise.withResolvers();
  f.pilot.env.diagnose = (event, row) => {
    if (event === "step-feedback" && row.stepPhase === "verified")
      published.resolve();
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const result = await send(...args);
    if (f.requests.length === 2) await decoder.promise;
    return result;
  };
  const running = f.pilot.ask("准备草稿，不要重复输入");
  await published.promise;
  foreground = { name: "Mail", pid: 2, bundle: "mail" };
  decoder.resolve();
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [["type", "first"]]);
  assert.equal(
    checkpointContext(f.requests[2][1]).executionCycle.steps[0].status,
    "verified",
  );
});

test("planner history and tool receipts project native telemetry without changing execution or audit", async (t) => {
  const f = setup([batch(1, "click 660,788"), batch(2, 'done "完成"')]);
  t.after(() => f.pilot.close());
  f.ctx.visualTiming = true;
  f.ctx.bounds = { x: 0, y: 0, width: 1512, height: 982 };
  const trace = [];
  f.pilot.env.trace = (row) => trace.push(row);
  await f.pilot.ask("点击当前控件");
  assert.deepEqual(f.errors, []);
  const context = checkpointContext(f.requests[1][1]);
  const historical = context.history.find((row) => row.pointer);
  assert.deepEqual(historical.pointer.normalized, [660, 788]);
  assert.equal(historical.pointer.bounds, undefined);
  assert.equal(historical.pointer.target, undefined);
  assert.equal(historical.pointer.coordinate_system, "normalized_1000");
  const output = f.requests[1][0].find(
    (row) => row.type === "custom_tool_call_output",
  );
  assert.equal(JSON.parse(output.output).pointer.bounds, undefined);
  assert.deepEqual(
    trace.find((row) => row.pointer)?.pointer.target,
    [998, 774],
  );
  assert.deepEqual(
    f.ctx.events.filter(([kind]) => kind === "click"),
    [["click", 998, 774, "left", 1]],
  );
});

test("out-of-range target reaches independent localization and the task continues without replaying its draft", async (t) => {
  const f = setup([
    batch(1, 'expect "Draft ready"\npaste "Prepared content"'),
    batch(
      2,
      'expect "Message sent"\ntarget "Confirmed chat Send button"\nclick 1245,912\ninspect',
    ),
    batch(3, 'expect "Second draft ready"\npaste "Next obligation"'),
    batch(4, 'done "两步已完成"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => "WeChat";
  let grounded = 0;
  f.pilot.env.ground = async (request) => {
    grounded++;
    assert.equal(
      request.fallback,
      undefined,
      "out-of-range numbers cannot anchor a crop",
    );
    assert.equal(request.region, undefined);
    assert.match(request.commands, /Confirmed chat Send button/);
    return { x: 864, y: 970, source: "consensus", votes: 2, targetVotes: 2 };
  };
  await f.pilot.ask("发送已确认的草稿，然后准备下一段内容");
  assert.deepEqual(f.errors, []);
  assert.equal(grounded, 1);
  assert.equal(
    f.requests.length,
    4,
    "local repair does not buy another planner turn",
  );
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "click"),
    [["click", 864, 970, "left", 1]],
  );
  assert.deepEqual(
    f.ctx.events.filter(([name]) => name === "paste"),
    [
      ["paste", "Prepared content"],
      ["paste", "Next obligation"],
    ],
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

for (const protocol of ["legacy", "typed"])
  test(
    `${protocol}: rejected coordinates after keyboard advice get a bounded correction and send exactly once`,
    { timeout: 10000 },
    async (t) => {
      const { TaskSupervisor } = require("../app/pilot/response-loops");
      const drain = TaskSupervisor.prototype.drain;
      t.mock.method(TaskSupervisor.prototype, "drain", function () {
        this.interval = 0;
        return drain.call(this);
      });
      const f = setup([]);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      f.pilot.env.platform = "darwin";
      f.pilot.env.app = f.pilot.env.foregroundApp = () => "WeChat";
      f.pilot.env.correctionLimit = 1;
      let calls = 0,
        wrongOnKeyboard = false;
      const reports = [];
      f.pilot.env.diagnose = (_, row) => reports.push(row);
      f.pilot.env.superviseTask = async () => {
        await new Promise(setImmediate);
        return {
          outcome: "continue",
          evidence: "Confirmed composer has unsent draft",
          remaining: ["Send the draft"],
          proposalDecisions: [],
          obligations: [
            {
              id: "send",
              description: "Send draft",
              state: "pending",
              evidence: "Draft intact",
            },
          ],
          nextStep: {
            obligationId: "send",
            strategy: "keyboard-navigation",
            purpose: "Send confirmed draft",
            target: "Focused composer",
            expectedResult: "Outgoing message appears",
          },
        };
      };
      f.pilot.wire.send = async (_base, _items, checkpoint) => {
        const context = checkpointContext(checkpoint());
        assert(
          ++calls <= 9,
          "bounded repair must not become repeated model calls",
        );
        if (!f.ctx.events.some(([kind]) => kind === "paste"))
          return batch(
            calls,
            'expect "Draft visible"\npaste "Prepared content"',
          );
        if (
          f.ctx.events.some(
            ([kind, value]) => kind === "key" && value === "enter",
          )
        )
          return batch(calls, 'done "已发送"');
        if (
          context.executionLoop.activeAdvice?.strategy === "keyboard-navigation"
        ) {
          if (wrongOnKeyboard) {
            assert.equal(context.executionLoop.activeAdvice.corrected, true);
            assert.equal(context.executionLoop.rejectedProposal.completed, 0);
            assert(
              Number.isInteger(context.executionLoop.rejectedProposal.wallTime),
            );
            return batch(
              calls,
              'expect "Outgoing message visible"\npress enter\ninspect',
            );
          }
          wrongOnKeyboard = true;
        }
        if (protocol === "typed") {
          const response = assistantCall(
            {
              actions: [
                { action: "click", x: 1245, y: 912 },
                { action: "inspect" },
              ],
              target: "Confirmed Send button",
            },
            "bad-" + calls,
          );
          response.output[0].name = "desktop";
          return response;
        }
        return batch(
          calls,
          'target "Confirmed Send button"\nclick 1245,912\ninspect',
        );
      };
      await f.pilot.ask("在已确认的会话发送内容");
      assert.deepEqual(f.errors, []);
      assert(wrongOnKeyboard);
      assert.equal(
        reports.filter((r) => r.loopState === "route-correction").length,
        1,
      );
      assert.deepEqual(
        f.ctx.events.filter(([kind]) => kind === "click"),
        [],
      );
      assert.deepEqual(
        f.ctx.events.filter(([kind]) => kind === "paste"),
        [["paste", "Prepared content"]],
      );
      assert.deepEqual(
        f.ctx.events.filter(([kind]) => kind === "key"),
        [["key", "enter"]],
      );
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    },
  );

test("verified distinct drafts reuse one Send control without a repair turn", async (t) => {
  const f = setup([
    batch(1, 'expect "First message sent"\nclick 800,900'),
    batch(2, 'expect "Second draft visible"\ntype "second item"'),
    batch(3, 'expect "Second message sent"\nclick 800,900'),
    batch(4, 'done "已发送两条"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  f.pilot.env.sample = () => new Uint8Array(5760);
  await f.pilot.ask("发送当前草稿，再发第二条内容");
  assert.deepEqual(f.errors, []);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 2);
  assert.equal(f.requests.length, 4);
  assert.equal(f.messages.at(-1), "已发送两条");
});

test("a known focused query runs typing and submit in one batch with one outcome review", async (t) => {
  const f = setup([
    batch(
      1,
      'expect "Search results visible"\ntype "requested article"\npress enter',
    ),
    batch(2, 'done "已找到"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let reviews = 0;
  f.pilot.env.verifyStep = async ({ actions }) => {
    reviews++;
    assert.equal(actions.length, 2);
    return { outcome: "verified", evidence: "Matching results visible" };
  };
  await f.pilot.ask("在当前已聚焦的搜索框查找文章");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["type", "requested article"],
    ["key", "enter"],
  ]);
  assert.equal(reviews, 1);
  assert.equal(f.requests.length, 2);
});

test("an available fallback route executes before waiting on slow supervision", async (t) => {
  const f = setup([
    ...Array.from({ length: 4 }, (_, i) => batch(i + 1, "click 500,500")),
    batch(5, 'expect "Find visible"\nhotkey cmd+f'),
    batch(6, 'done "查找框已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  const reports = [];
  f.pilot.env.diagnose = (event, row) => {
    reports.push({ event, ...row });
    assert.notEqual(
      row.loopState,
      "waiting-evidence",
      "do not join slow advice before spending the available alternative decision",
    );
  };
  await f.pilot.ask("打开查询面板");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 6);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
  assert.equal(
    reports.filter((r) => r.loopState === "fallback-decision").length,
    1,
  );
  assert.equal(f.messages.at(-1), "查找框已打开");
});

test("late verification of the grounded replacement clears its blocker without another user continue", async (t) => {
  const f = setup([
    batch(1, 'expect "Requested panel open"\nclick 100,200'),
    batch(2, 'expect "Requested panel open"\nclick 100,200'),
    batch(3, 'done "discarded early completion"'),
    batch(4, 'done "premature"'),
    batch(5, 'done "premature"'),
    batch(6, 'done "面板已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let locations = 0,
    reviews = 0;
  f.pilot.env.ground = async () =>
    ++locations === 1
      ? { confidence: 0, votes: 0, source: "planner" }
      : { x: 100, y: 200, confidence: 0.99, votes: 2, source: "consensus" };
  f.pilot.env.verifyStep = async () =>
    ++reviews === 1
      ? { outcome: "not-achieved", evidence: "Still loading" }
      : {
          outcome: "verified",
          evidence: "Requested panel has finished loading",
        };
  await f.pilot.ask("打开选定的面板");
  assert.deepEqual(f.errors, []);
  assert.equal(locations, 2);
  assert.equal(reviews, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert(
    f.pilot.harness.goalCurrent().blockers.find((r) => r.key === "grounding")
      .resolved,
  );
});

test("late verification of an old replacement cannot clear a newer target blocker", async (t) => {
  const f = setup([
    batch(1, 'expect "First panel open"\nclick 100,200'),
    batch(2, 'expect "First panel open"\nclick 100,200'),
    batch(3, 'done "discarded"'),
    batch(4, 'expect "Second panel open"\nclick 700,800'),
    batch(5, 'done "premature"'),
    batch(6, 'done "premature"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let locations = 0,
    reviews = 0;
  f.pilot.env.ground = async () =>
    ++locations === 2
      ? { x: 100, y: 200, confidence: 0.99, votes: 2, source: "consensus" }
      : { confidence: 0, votes: 0, source: "planner" };
  f.pilot.env.verifyStep = async () =>
    ++reviews === 1
      ? { outcome: "not-achieved", evidence: "First panel loading" }
      : {
          outcome: "verified",
          evidence: "First panel has appeared; not the second panel",
        };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("打开两个面板");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 2);
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert(
    f.pilot.harness
      .goalCurrent()
      .blockers.some((r) => r.key === "grounding" && !r.resolved),
  );
  assert.deepEqual(f.messages, []);
});

// Jan 1 regression: a NEW zero-dispatch veto must not swallow fresh proof
// of an earlier dispatched step. Keep the veto, but let the remaining work run.
for (const veto of ["grounding", "input-method"])
  test(
    `verified progress survives a newer ${veto} veto and finishes via keyboard`,
    { timeout: 5000 },
    async (t) => {
      const f = setup([
        batch(1, 'target "Document"\nclick 100,200'),
        batch(2, 'target "Document"\nclick 100,200'),
        batch(3, 'done "discarded early draft"'),
        batch(4, 'target "Toolbar"\nclick 700,800'),
        batch(5, 'expect "Draft inserted"\ntype "draft exactly once"'),
        batch(6, 'expect "Document saved"\nhotkey cmd+s'),
        batch(7, 'done "文档已填写并保存"'),
      ]);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      let locations = 0;
      f.pilot.env.ground = async ({ fallback }) =>
        ++locations === 1 || (veto === "grounding" && locations === 3)
          ? { confidence: 0, votes: 0, source: "planner" }
          : { ...fallback, confidence: 0.99, votes: 2, source: "consensus" };
      if (veto === "input-method")
        f.pilot.env.batchGuard = () => (steps) =>
          steps.some((s) => s.action === "click" && s.x === 700);
      const reports = [];
      f.pilot.env.diagnose = (_, row) => {
        reports.push(row);
        // Exercise the actual terminal boundary from the log, not a spare
        // fallback masking a swallowed progress notification.
        if (row.reason === "step-not-achieved")
          f.pilot.taskMemory.executionRecovery.waitFallbackUsed = true;
      };
      let reviews = 0;
      f.pilot.env.verifyStep = async () => {
        reviews++;
        return reviews === 1
          ? {
              outcome: "not-achieved",
              evidence: "Document has not appeared yet",
            }
          : {
              outcome: "verified",
              evidence:
                reviews === 2
                  ? "Document now visible"
                  : "Requested edit/save visible",
            };
      };
      f.pilot.c.askUser = () => assert.fail("No missing user information");
      const send = f.pilot.wire.send;
      f.pilot.wire.send = async (...args) => {
        if (f.requests.length === 4) {
          const current = f.pilot.harness.goalCurrent();
          assert(
            current.blockers.some((r) => r.key === veto && !r.resolved),
            "late proof must NOT clear the newer veto",
          );
          assert.equal(
            f.pilot.taskMemory.executionCycle.rows[0].status,
            "verified",
          );
        }
        return send(...args);
      };
      await f.pilot.ask("打开文档，填写说明并保存");
      assert.deepEqual(f.errors, []);
      assert.equal(reviews, 4);
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
      assert.equal(f.messages.at(-1), "文档已填写并保存");
      assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
      assert.deepEqual(
        f.ctx.events.filter(([op]) => op === "type"),
        [["type", "draft exactly once"]],
      );
      assert.deepEqual(
        f.ctx.events.filter(([op]) => op === "key"),
        [["key", "meta+s"]],
      );
      assert(!reports.some((r) => r.loopState === "recovery-exhausted"));
    },
  );

test("retained frame 155 survives Pilot replacement: fresh complete review clears the old method instead of recovering forever", async (t) => {
  const bus = new (require("../app/harness/bus").HarnessBus)();
  bus.beginGoal("Send the collected links");
  bus.blockGoal(
    "input-method",
    { frame: 155, reason: "Earlier search-box veto" },
    bus.goalToken(),
  );
  bus.putTaskMaterial(
    { key: "news", value: "https://example.test/news" },
    { source: "clipboard", frame: 154 },
    bus.goalToken(),
  );
  const f = setup(
    [batch(1, 'type "retained draft"'), batch(2, 'done "Links sent"')],
    { harness: bus },
  );
  t.after(() => f.pilot.close());
  assert.equal(f.pilot.sequence, 155);
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: "continue",
  });
  f.pilot.env.verifyTask = async () =>
    taskResult("complete", "Two sent links visible in the confirmed chat");
  await f.pilot.ask("继续");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(bus.goalCurrent().status, "completed");
  assert(bus.goalCurrent().blockers.every((r) => r.resolved));
  assert(checkpointView(f.requests[0][1]).frame > 155);
  assert.equal(
    checkpointContext(f.requests[0][1]).taskMaterials.items[0].value,
    "https://example.test/news",
  );
});

test("two copied URLs are collected independently and read through the task tool after navigation", async (t) => {
  const read = assistantCall(
    { action: "read", key: "", value: "" },
    "materials",
  );
  read.output[0].name = "task_material";
  const f = setup([
    batch(1, "hotkey meta+c"),
    batch(2, "hotkey meta+c"),
    read,
    batch(4, 'done "资料保留"'),
  ]);
  t.after(() => f.pilot.close());
  let clip = "prior";
  let copies = 0;
  f.ctx.readClipboard = () => clip;
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (k) => {
    press(k);
    if (k === "meta+c") clip = `https://example.test/news/${++copies}?lang=zh`;
  };
  await f.pilot.ask("复制两条新闻链接，保存供后续使用");
  assert.deepEqual(f.errors, []);
  const materials = checkpointContext(f.requests[2][1]).taskMaterials;
  assert.equal(materials.total, 2);
  assert(materials.items.every((r) => r.value.includes("?lang=zh")));
  assert.equal(f.requests.length, 4);
  const reply = JSON.stringify(f.requests[3][0]);
  assert.match(reply, /news\/1/);
  assert.match(reply, /news\/2/);
});

test("QR handoff speaks once, reviews fresh state, and continues without another user message or login click", async (t) => {
  const ask = assistantCall(
    {
      message: "请在手机扫码登录微信",
      expected: "WeChat logged-in chat list is visible",
      app: "WeChat",
    },
    "login",
  );
  ask.output[0].name = "await_user_action";
  const f = setup([
    ask,
    batch(2, 'type "saved link"'),
    batch(3, 'done "继续完成"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const notices = [];
  f.pilot.c.streamReply = (v) => (notices.push(v), true);
  f.pilot.c.finishReply = () => {};
  f.pilot.env.verifyStep = async (v) => {
    if (v.target === "WeChat") {
      assert.equal(v.reconciling, true);
      assert.deepEqual(v.actions, []);
    }
    return { outcome: "verified", evidence: "Expected state visible" };
  };
  await f.pilot.ask("登录后继续处理资料");
  assert.deepEqual(f.errors, []);
  assert.equal(notices.filter((v) => v.includes("扫码")).length, 1);
  assert.equal(f.ctx.events.filter(([k]) => k === "click").length, 0);
  assert(f.ctx.events.some(([k, v]) => k === "type" && v === "saved link"));
  assert.equal(f.pilot.harness.goalCurrent().pendingPrerequisite, null);
});

test("read-only history lookup can recall archived links without resuming a paused task or dispatching input", async (t) => {
  const list = assistantCall(
    { action: "history", key: "", value: "" },
    "cache-list",
  );
  list.output[0].name = "task_material";
  const recall = assistantCall(
    { action: "recall", key: "past-id", value: "url" },
    "cache-recall",
  );
  recall.output[0].name = "task_material";
  const answer = {
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ text: "先前保留的链接是 https://example.test/news" }],
      },
    ],
  };
  const f = setup([list, recall, answer]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.pending = true;
  f.pilot.goal = "paused original task";
  f.pilot.harness.materialArchive = {
    index: () => [{ id: "past-id", title: "Earlier news", count: 1 }],
    pending: new Map(),
    flush: async () => {},
    recall: (id, key) => {
      assert.equal(id, "past-id");
      assert.equal(key, "url");
      return {
        referenceOnly: true,
        items: [{ value: "https://example.test/news" }],
      };
    },
  };
  await f.pilot.ask("上次保留的新闻链接是什么？");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.requests.length, 3);
  assert.equal(f.bases[0].allowTaskMaterials, true);
  assert(!f.bases[0].allowTaskTools);
  assert.equal(f.pilot.goal, "paused original task");
  assert.equal(f.pilot.pending, true);
  assert.match(
    JSON.stringify(f.requests[2][0]),
    /https:\/\/example.test\/news/,
  );
});

test("actual Copy pipeline collects unchanged text with a new native generation and exposes it to the next decision", async (t) => {
  const f = setup([batch(1, "hotkey meta+c"), batch(2, 'done "已保存资料"')]);
  t.after(() => f.pilot.close());
  let generation = 11;
  const value = "https://example.test/already-on-clipboard";
  f.ctx.readClipboardSnapshot = () => ({ text: value, generation });
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    press(key);
    if (key === "meta+c") generation++;
  };
  await f.pilot.ask("复制当前链接，保留供后续使用");
  assert.deepEqual(f.errors, []);
  const next = checkpointContext(f.requests[1][1]);
  assert.equal(next.taskMaterials.items[0].value, value);
  assert.equal(next.taskMaterials.version, 1);
  assert.equal(next.decisionState.availableResults.keys.length, 1);
  assert.equal(f.ctx.events.filter(([op]) => op === "key").length, 1);
});

test("actual recovery binds host control identity before counting paraphrased structured failures", async (t) => {
  const f = setup([
    batch(1, 'target "search entry"\nactivate "button:Search"'),
    batch(2, 'target "lookup entrance"\nactivate "button:Lookup"'),
    batch(3, 'target "magnifier"\nactivate "button:Find"'),
    batch(4, 'expect "Find input open"\nhotkey cmd+f'),
    batch(5, 'done "查找框已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  let attempts = 0;
  f.pilot.env.methodControls = () => [
    {
      window: "observed-window",
      id: "observed-control",
      role: "button",
      name: ["Search", "Lookup", "Find"][Math.min(attempts, 2)],
      left: attempts * 200,
      top: 20,
      w: 100,
      h: 40,
    },
  ];
  f.ctx.structuredAction = async () => {
    attempts++;
    return {
      status: "not-dispatched",
      route: "accessibility",
      failureKind: "definite",
      reason: "Activation failed before dispatch",
    };
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "Find input visible",
  });
  await f.pilot.ask("打开查找框");
  assert.deepEqual(f.errors, []);
  assert.equal(attempts, 2, "renaming/repositioning cannot replenish attempts");
  assert.deepEqual(f.ctx.events, [["key", "meta+f"]]);
  const context = checkpointContext(f.requests[3][1]);
  assert.equal(context.executionLoop.methodAttempts.length, 1);
  assert.equal(context.executionLoop.methodAttempts[0].failures, 2);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("bulk data route stores once, transforms retained keys and continues without Copy or re-search", async (t) => {
  const call = (args, id) => {
    const r = assistantCall(args, id);
    r.output[0].name = "task_data";
    return r;
  };
  const collectArgs = {
    action: "collect_links",
    key: "",
    keys: [],
    limit: 8,
    operations: [],
  };
  const f = setup([
    call(collectArgs, "collect"),
    null,
    batch(3, 'type "中国新闻 https://example.test/a?q=1#part"'),
    batch(4, 'done "草稿准备好了"'),
  ]);
  t.after(() => f.pilot.close());
  let reads = 0;
  f.pilot.env.taskCapabilities = () => ({
    browserCollection: { available: true, reason: "ready" },
  });
  f.pilot.env.collectBrowserTask = async () => {
    reads++;
    return {
      status: "collected",
      records: [{ title: "中国新闻", url: "https://example.test/a?q=1#part" }],
      durationMs: 9,
      provenance: {
        bindingId: "b".repeat(32),
        page: "https://example.test",
        coverage: {
          scope: "loaded-top-document",
          truncated: false,
          reason: "",
          omittedFrames: 0,
        },
      },
    };
  };
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (base, items, snapshot) => {
    const r = await send(base, items, snapshot);
    if (r !== null) return r;
    const state = checkpointContext(f.requests.at(-1)[1]);
    assert.equal(state.taskMaterials.total, 1);
    assert.equal(state.taskCapabilities.browserCollection.available, true);
    const key = state.taskMaterials.items[0].key;
    return call(
      {
        action: "transform",
        key: "message",
        keys: [key],
        limit: 8,
        operations: [{ op: "format", field: "value", value: "{title} {url}" }],
      },
      "format",
    );
  };
  await f.pilot.ask("把当前页面的新闻链接保留下来，整理成消息草稿");
  assert.deepEqual(f.errors, []);
  assert.equal(reads, 1);
  assert.equal(f.requests.length, 4);
  assert.deepEqual(f.ctx.events, [
    ["type", "中国新闻 https://example.test/a?q=1#part"],
  ]);
  assert.match(JSON.stringify(f.requests[2][0]), /message/);
  const row = checkpointContext(f.requests[3][1]).taskMaterials.items.find(
    (r) => r.key === "message",
  );
  assert.equal(row.value, "中国新闻 https://example.test/a?q=1#part");
});

test("Pilot executes target-aware Tab navigation and typing in one decision, without a model turn per key", async (t) => {
  const f = setup([
    batch(1, 'focus_next "textfield:搜索"\ntype "北京新闻"\npress enter'),
    batch(2, 'done "搜索结果已显示"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let focused = 0;
  const target = { id: "query", role: "textfield", name: "搜索" };
  const access = {
    async run(method) {
      if (method === "snapshot") return { window: "w", controls: [target] };
      return {
        window: "w",
        focusedId: ["document", "menu", "query"][focused],
        targetFocused: focused === 2,
        canTab: true,
        observedAt: performance.now(),
      };
    },
  };
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access,
      foreground: () => "Mail",
      context: () => 1,
    });
  f.ctx.structuredAction = (...a) => router.run(...a);
  f.ctx.verifyFocusBinding = (...a) => router.matchesFocus(...a);
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    if (key === "tab") focused++;
    press(key);
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "Requested search results visible.",
  });
  await f.pilot.ask("在搜索框输入北京新闻并搜索");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["key", "tab"],
    ["key", "tab"],
    ["type", "北京新闻"],
    ["key", "enter"],
  ]);
  assert.equal(
    f.requests.length,
    2,
    "navigation + text + submit, then final answer; no per-Tab planner calls",
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("Pilot changes route after a local focus cycle instead of waiting for continue or restarting the goal", async (t) => {
  const f = setup([
    batch(1, 'focus_next "textfield:搜索"'),
    batch(2, 'hotkey cmd+f\ntype "北京"'),
    batch(3, 'done "已查找"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let focused = 0;
  const access = {
    async run(method) {
      if (method === "snapshot")
        return {
          window: "w",
          controls: [{ id: "missing", role: "textfield", name: "搜索" }],
        };
      return {
        window: "w",
        focusedId: focused % 2 ? "menu" : "document",
        targetFocused: false,
        canTab: true,
        observedAt: performance.now(),
      };
    },
  };
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access,
      foreground: () => "Browser",
      context: () => 1,
    });
  f.ctx.structuredAction = (...a) => router.run(...a);
  f.ctx.verifyFocusBinding = (...a) => router.matchesFocus(...a);
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    if (key === "tab") focused++;
    press(key);
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence: "Requested page lookup visible.",
  });
  await f.pilot.ask("找到北京这个词");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, [
    ["key", "tab"],
    ["key", "tab"],
    ["key", "meta+f"],
    ["type", "北京"],
  ]);
  assert.equal(f.requests.length, 3);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("Pilot fills multiple fields and activates a known button in one proposal, then verifies the result", async (t) => {
  const f = setup([
    batch(
      1,
      'focus_next "textfield:First"\ntype "alpha"\nfocus_next "textfield:Second"\ntype "beta"\nfocus_next "button:Save draft"\npress enter',
    ),
    batch(2, 'done "草稿已保存"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let focused = 0;
  const order = ["document", "first", "help", "second", "save"];
  const controls = [
    { id: "first", role: "textfield", name: "First" },
    { id: "second", role: "textfield", name: "Second" },
    { id: "save", role: "button", name: "Save draft" },
  ];
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access: {
        async run(method, request) {
          if (method === "snapshot") return { window: "w", controls };
          return {
            window: "w",
            focusedId: order[focused],
            targetFocused: request.control.id === order[focused],
            canTab: true,
            observedAt: performance.now(),
          };
        },
      },
      foreground: () => "Form",
      context: () => 1,
    });
  f.ctx.structuredAction = (...args) => router.run(...args);
  f.ctx.verifyFocusBinding = (...args) => router.matchesFocus(...args);
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    if (key === "tab") focused++;
    press(key);
  };
  let reviews = 0;
  f.pilot.env.verifyStep = async () => {
    reviews++;
    assert.equal(f.ctx.events.at(-1)[1], "enter");
    return {
      outcome: "verified",
      evidence: "Draft contains alpha and beta and its saved state is visible.",
    };
  };
  await f.pilot.ask("把两个字段分别填上 alpha 和 beta，再保存草稿");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.requests.length,
    2,
    "one multi-field proposal plus completion, not one call per field",
  );
  assert.equal(
    reviews,
    1,
    "field focus must not bypass final result verification",
  );
  assert.deepEqual(f.ctx.events, [
    ["key", "tab"],
    ["type", "alpha"],
    ["key", "tab"],
    ["key", "tab"],
    ["type", "beta"],
    ["key", "tab"],
    ["key", "enter"],
  ]);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("Pilot attributes a later field failure only to the remaining method and never repeats the typed prefix", async (t) => {
  const f = setup([
    batch(
      1,
      'focus_next "textfield:First"\ntype "alpha"\nfocus_next "textfield:Second"\ntype "beta"',
    ),
    batch(2, 'click 60,70\ntype "beta"'),
    batch(3, 'done "两个字段已填写"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let focused = "document";
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access: {
        async run(method, request) {
          if (method === "snapshot")
            return {
              window: "w",
              controls: [{ id: "first", role: "textfield", name: "First" }],
            };
          return {
            window: "w",
            focusedId: focused,
            targetFocused: request.control.id === focused,
            canTab: true,
            observedAt: performance.now(),
          };
        },
      },
      foreground: () => "Form",
      context: () => 1,
    });
  f.ctx.structuredAction = (...args) => router.run(...args);
  f.ctx.verifyFocusBinding = (...args) => router.matchesFocus(...args);
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    if (key === "tab") focused = "first";
    press(key);
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence:
      "Dispatched field edits are visible; any discarded or failed tail is not credited.",
  });
  await f.pilot.ask("把两个字段分别填上 alpha 和 beta");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 3);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [
      ["type", "alpha"],
      ["type", "beta"],
    ],
  );
  const attempts = checkpointContext(f.requests[1][1]).executionLoop
    .methodAttempts;
  assert.equal(attempts[0].method[0].text, "textfield:Second");
  assert(!attempts[0].method.some((step) => step.text === "alpha"));
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});
test("Pilot preserves measured focus progress when a local Tab budget ends and continues from there", async (t) => {
  const f = setup([
    batch(1, 'focus_next "textfield:Last"\ntype "alpha"'),
    batch(2, 'focus_next "textfield:Last"\ntype "alpha"'),
    batch(3, 'done "最后一个字段已填写"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let focused = 0;
  const order = [
    ...Array.from({ length: 10 }, (_, i) => "control" + i),
    "last",
  ];
  const router =
    new (require("../app/pilot/structured-actions").StructuredActions)({
      access: {
        async run(method) {
          if (method === "snapshot")
            return {
              window: "w",
              controls: [{ id: "last", role: "textfield", name: "Last" }],
            };
          return {
            window: "w",
            focusedId: order[focused],
            targetFocused: focused === 10,
            canTab: true,
            observedAt: performance.now(),
          };
        },
      },
      foreground: () => "Form",
      context: () => 1,
    });
  f.ctx.structuredAction = (...args) => router.run(...args);
  f.ctx.verifyFocusBinding = (...args) => router.matchesFocus(...args);
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    if (key === "tab") focused++;
    press(key);
  };
  f.pilot.env.verifyStep = async () => ({
    outcome: "verified",
    evidence:
      "Only dispatched progress is visible; the final field edit is visible after the later batch.",
  });
  await f.pilot.ask("在最后一个字段填写 alpha");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 3);
  assert.equal(focused, 10, "8 local keys then 2, not a restart");
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "type"),
    [["type", "alpha"]],
  );
  const recovery = checkpointContext(f.requests[1][1]).executionLoop;
  assert.equal(recovery.methodAttempts[0].failureKind, "transient");
  assert.equal(recovery.methodAttempts[0].retryable, true);
  assert(!recovery.excludedMethods?.length);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("chat-completions backend admits typed task_data and reuses its result", async (t) => {
  const args = {
    action: "collect_links",
    key: "",
    keys: [],
    limit: 8,
    operations: [],
  };
  const response = Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          tool_calls: [
            {
              type: "function",
              id: "collect-data",
              function: { name: "task_data", arguments: JSON.stringify(args) },
            },
          ],
        },
      },
    ],
  });
  const f = chatFixture(response, 'done "候选已保存"');
  t.after(() => f.pilot.close());
  let calls = 0;
  f.pilot.env.collectBrowserTask = async () => {
    calls++;
    return {
      status: "collected",
      records: [{ title: "候选", url: "https://example.test/news?q=1#part" }],
      durationMs: 3,
      provenance: {
        bindingId: "c".repeat(32),
        page: "https://example.test",
        coverage: {
          scope: "loaded-top-document",
          truncated: false,
          reason: "",
          omittedFrames: 0,
        },
      },
    };
  };
  await f.pilot.ask("保存当前页面的新闻链接供后续使用");
  assert.deepEqual(f.errors, []);
  assert.equal(calls, 1);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(chatContext(f.requests[1]).taskMaterials.total, 1);
  assert.match(JSON.stringify(f.requests[1]), /news\?q=1#part/);
});
test("task_data is not offered to read-only, guest or camera-only turns", (t) => {
  for (const mode of ["question", "guest", "camera"]) {
    const f = setup([]);
    t.after(() => f.pilot.close());
    if (mode !== "question") {
      f.pilot.env.call = () => true;
      f.pilot.env.camera = () => true;
      f.pilot.env.desktopAssist = () => false;
    }
    const speaker =
      mode === "guest"
        ? { id: "visitor", role: "guest" }
        : { id: "owner", role: "owner" };
    const base = f.pilot.baseFor(mode === "question", false, { speaker });
    assert(!base.allowTaskTools, mode);
    assert.doesNotMatch(base.instructions, /Use task_data/);
    assert.doesNotMatch(base.instructions, /Use task_files/);
  }
});

test("Pilot consumes a real batch file read as task materials, not a Finder/Terminal interaction", async (t) => {
  const fs = require("node:fs/promises"),
    path = require("node:path"),
    os = require("node:os");
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "anydive-pilot-files-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "one.txt"), "local first document");
  await fs.writeFile(path.join(directory, "two.txt"), "local second document");
  const service = require("../app/local-files").createLocalFiles({
    roots: { documents: directory },
  });
  const args = {
    action: "read_text",
    root: "documents",
    query: "",
    paths: ["one.txt", "two.txt"],
    limit: 8,
  };
  const first = assistantCall(args, "files");
  first.output[0].name = "task_files";
  const f = setup([first, batch(2, 'done "两份资料已读取"')]);
  t.after(() => f.pilot.close());
  let reads = 0;
  f.pilot.env.taskCapabilities = () => ({ localFiles: service.capability() });
  f.pilot.env.collectLocalFiles = (...a) => {
    reads++;
    return service.run(...a);
  };
  await f.pilot.ask("读取文档目录的 one.txt 和 two.txt，稍后整理");
  assert.deepEqual(f.errors, []);
  assert.equal(reads, 1);
  assert.deepEqual(f.ctx.events, []);
  const checkpoint = checkpointContext(f.requests[1][1]);
  assert.equal(checkpoint.taskCapabilities.localFiles.available, true);
  assert.equal(checkpoint.taskMaterials.total, 2);
  assert.match(
    JSON.stringify(checkpoint.taskMaterials),
    /local second document/,
  );
  assert(
    checkpoint.taskMaterials.items.every((r) => r.source === "local-files"),
  );
  assert.match(f.pilot.baseFor(false).instructions, /Use task_files/);
});

test("Chat backend admits embedded typed file calls without speaking the tool payload", async (t) => {
  const args = {
    action: "metadata",
    root: "downloads",
    query: "",
    paths: ["report.txt"],
    limit: 8,
  };
  const response = Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: `<tool_call>${JSON.stringify({ name: "task_files", arguments: args })}</tool_call>`,
        },
      },
    ],
  });
  const f = chatFixture(response, 'done "读取完成"');
  t.after(() => f.pilot.close());
  let reads = 0;
  f.pilot.env.collectLocalFiles = async () => {
    reads++;
    return {
      status: "collected",
      records: [{ path: "report.txt", size: 12, fileVersion: "b".repeat(32) }],
      errors: [],
      durationMs: 1,
      provenance: {
        capability: "files.metadata",
        root: "downloads",
        version: "c".repeat(32),
        coverage: { scope: "configured-root", truncated: false },
      },
    };
  };
  await f.pilot.ask("查看下载目录 report.txt 的文件大小");
  assert.deepEqual(f.errors, []);
  assert.equal(reads, 1);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(chatContext(f.requests[1]).taskMaterials.total, 1);
});

test("an unrelated valid batch does not buy another protocol repair request", async (t) => {
  const f = setup([
    batch(1, "type unquoted"),
    batch(2, "move 100,100"),
    batch(3, "type still-unquoted"),
    batch(4, 'done "must not get here"'),
  ]);
  t.after(() => f.pilot.close());
  await f.pilot.ask("在当前位置输入指定文本");
  assert.equal(f.requests.length, 3);
  assert.equal(f.errors.length, 1);
  assert(!f.ctx.events.some(([op]) => op === "type"));
  assert.equal(f.pilot.taskMemory.protocolRecovery.corrections, 1);
});

test("trailing expectation and target reach grounding without another planner repair", async (t) => {
  const f = setup([
    batch(1, 'click 500,555\nexpect "Article opens"\ntarget "Article title"'),
    batch(2, 'done "文章已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let grounds = 0;
  f.pilot.env.ground = async ({ commands, fallback }) => {
    grounds++;
    const steps = parse(commands);
    assert.equal(steps.expectation, "Article opens");
    assert.equal(steps.target, "Article title");
    return { ...fallback, votes: 2, confidence: 0.99, source: "consensus" };
  };
  await f.pilot.ask("打开已确定的新闻文章");
  assert.deepEqual(f.errors, []);
  assert.equal(grounds, 1);
  assert.equal(f.requests.length, 2);
  assert.equal(
    checkpointContext(f.requests.at(-1)[1]).executionLoop.formatCorrections,
    0,
  );
  assert.equal(f.ctx.events.filter(([op]) => op === "click").length, 1);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("after protocol handoff a valid click failure can choose a different route without owner resume", async (t) => {
  const f = setup([
    batch(1, "type unquoted"),
    batch(2, "type still-unquoted"),
    batch(
      3,
      'expect "Requested article opens"\ntarget "Article title"\nclick 500,555',
    ),
    batch(4, 'expect "Obsolete preplan"\npress enter'),
    batch(
      5,
      'expect "Requested search page opens"\nhotkey cmd+t\npaste "https://example.test/search?q=GPU"\npress enter',
    ),
    batch(6, 'done "替代搜索页面已打开"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.app = f.pilot.env.foregroundApp = () => "Safari";
  f.pilot.env.ground = async ({ fallback }) => ({
    ...fallback,
    votes: 2,
    confidence: 0.99,
    source: "consensus",
  });
  f.pilot.env.superviseTask = async () => ({
    outcome: "continue",
    evidence: "Still need the requested source",
    remaining: ["Find source"],
    proposalDecisions: [],
    obligations: [
      {
        id: "source",
        description: "Find source",
        state: "pending",
        evidence: "Source not yet reached",
      },
    ],
  });
  const send = f.pilot.wire.send;
  f.pilot.wire.send = async (...args) => {
    const reply = await send(...args);
    assert(f.requests.length <= 7, "no repeated recovery polling");
    if (f.requests.length <= 3) return reply;
    return batch(
      f.requests.length,
      f.ctx.events.some(([op, key]) => op === "key" && key === "meta+t")
        ? 'done "替代搜索页面已打开"'
        : 'expect "Requested search page opens"\nhotkey cmd+t\npaste "https://example.test/search?q=GPU"\npress enter',
    );
  };
  const reports = [];
  f.pilot.env.diagnose = (_, row) => reports.push(row);
  f.pilot.c.askUser = () =>
    assert.fail("Internal format errors are not missing user information");
  f.pilot.env.verifyStep = async ({ step }) =>
    step.id === 1
      ? {
          outcome: "not-achieved",
          readiness: "failed",
          evidence: "Navigation error visible",
        }
      : {
          outcome: "verified",
          evidence: "Requested replacement search page visible",
        };
  await f.pilot.ask("找到指定新闻的搜索结果，保留当前页面");
  assert.deepEqual(f.errors, []);
  assert.equal(
    f.pilot.harness.goalCurrent().status,
    "completed",
    JSON.stringify({ reports, messages: f.messages, events: f.ctx.events }),
  );
  assert(f.requests.length <= 6);
  assert.deepEqual(
    f.ctx.events.filter(([op]) => op === "key" || op === "paste"),
    [
      ["key", "meta+t"],
      ["paste", "https://example.test/search?q=GPU"],
      ["key", "enter"],
    ],
  );
  assert.equal(
    f.ctx.events.filter(([op]) => op === "click").length,
    1,
    "failed click is not replayed",
  );
  assert(reports.some((r) => r.reason === "settled-method-failure"));
  assert(!reports.some((r) => r.loopState === "recovery-exhausted"));
});

test("Pilot pairs a typed-format rejection with its correction and executes input once", async () => {
  const f = setup([], { visualSession: true });
  const requests = [];
  const replies = [
    { actions: [], expect: "输入中国", target: "已聚焦文本框" },
    { actions: [{ action: "type", text: "中国" }], expect: "", target: "" },
    { actions: [{ action: "done", text: "已输入" }], expect: "", target: "" },
  ];
  f.pilot.wire = new DeepSeekTransport("fixture", async (_, init) => {
    requests.push(JSON.parse(init.body));
    assert(requests.length <= 3);
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "typed" + requests.length,
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify(replies[requests.length - 1]),
                },
              },
            ],
          },
        },
      ],
    });
  });
  const send = f.pilot.wire.send.bind(f.pilot.wire);
  f.pilot.wire.send = (base, ...args) =>
    send({ ...base, desktopProtocol: "typed" }, ...args);
  await f.pilot.ask("在当前已聚焦的文本框输入中国");
  assert.deepEqual(f.errors, []);
  assert.equal(requests.length, 3);
  assert.deepEqual(
    f.ctx.events.filter(([action]) => action === "type"),
    [["type", "中国"]],
  );
  const second = requests[1].messages;
  assert.equal(second[1].tool_calls[0].id, "typed1");
  assert.equal(second[2].tool_call_id, "typed1");
  assert.match(second[2].content, /No effects executed.*non-empty actions/);
});

for (const protocol of ["legacy", "typed"])
  test(`${protocol}: metadata-only search recovery corrects to one Enter without mouse localization`, async (t) => {
    const f = setup([], { visualSession: true });
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => "Safari";
    f.pilot.env.ground = () =>
      assert.fail("A verified focused search needs no pointer grounding");
    let reviewed = 0;
    f.pilot.env.verifyStep = async () => {
      reviewed++;
      return { outcome: "verified", evidence: "Search results appeared" };
    };
    const requests = [];
    const replies =
      protocol === "typed"
        ? [
            {
              actions: [],
              expect: "Search results appear",
              target: "Focused search field",
            },
            {
              actions: [{ action: "press", key: "enter", deletion: null }],
              expect: "Search results appear",
              target: "Focused search field",
            },
            {
              actions: [{ action: "done", text: "搜索结果已出现" }],
              expect: "",
              target: "",
            },
          ]
        : [
            { commands: 'expect "Search results appear"' },
            { commands: 'expect "Search results appear"\npress enter' },
            { commands: 'done "搜索结果已出现"' },
          ];
    f.pilot.wire = new DeepSeekTransport("fixture", async (_, init) => {
      const body = JSON.parse(init.body);
      requests.push(body);
      assert(requests.length <= replies.length);
      if (requests.length === 3)
        assert.equal(f.pilot.taskMemory.protocolRecovery.corrections, 1);
      if (requests.length === 2) {
        assert.deepEqual(
          f.ctx.events,
          [],
          "metadata-only proposals dispatch nothing",
        );
        const correction = body.messages.find((m) => m.role === "tool").content;
        assert.match(
          correction,
          /one real action suitable for the CURRENT target/,
        );
        assert.match(
          correction,
          /not an instruction to send a message or retry an uncertain submission/,
        );
        assert.match(
          correction,
          protocol === "typed" ? /"key":"enter"/ : /press enter/,
        );
      }
      return Response.json({
        choices: [
          {
            message: {
              tool_calls: [
                {
                  id: "search-" + requests.length,
                  type: "function",
                  function: {
                    name: "desktop",
                    arguments: JSON.stringify(replies[requests.length - 1]),
                  },
                },
              ],
            },
          },
        ],
      });
    });
    const send = f.pilot.wire.send.bind(f.pilot.wire);
    f.pilot.wire.send = (base, ...args) =>
      send({ ...base, desktopProtocol: protocol }, ...args);
    await f.pilot.ask("当前搜索框已聚焦且已有光刻机，按回车提交一次搜索");
    assert.deepEqual(f.errors, []);
    assert.equal(requests.length, 3);
    assert.deepEqual(f.ctx.events, [["key", "enter"]]);
    assert.equal(reviewed, 1);
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  });

test("Pilot repairs missing quotes then consumes legacy outer metadata without another retry", async (t) => {
  const f = setup([], { visualSession: true });
  t.after(() => f.pilot.close());
  const requests = [];
  const replies = [
    { commands: "hotkey cmd+f\\ntype 中国" },
    {
      commands: 'hotkey cmd+f\\ntype "中国"',
      expect: "查询已填入",
      target: "查找框",
    },
    { commands: 'done "已输入"' },
  ];
  f.pilot.wire = new DeepSeekTransport("fixture", async (_, init) => {
    requests.push(JSON.parse(init.body));
    assert(requests.length <= replies.length);
    if (requests.length === 3)
      assert.equal(f.pilot.taskMemory.protocolRecovery.corrections, 1);
    if (requests.length === 2)
      assert.deepEqual(
        f.ctx.events,
        [],
        "malformed batch must not execute its prefix",
      );
    return Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              {
                id: "legacy" + requests.length,
                type: "function",
                function: {
                  name: "desktop",
                  arguments: JSON.stringify(replies[requests.length - 1]),
                },
              },
            ],
          },
        },
      ],
    });
  });
  await f.pilot.ask("在当前页面查找中国");
  assert.deepEqual(f.errors, []);
  assert.equal(requests.length, 3);
  assert.deepEqual(f.ctx.events, [
    ["key", "meta+f"],
    ["type", "中国"],
  ]);
  const repair = requests[1].messages.find((m) => m.role === "tool").content;
  assert.match(repair, /one commands string/);
  assert.doesNotMatch(repair, /typed actions|actions array|With typed/);
});

test(
  "format exhaustion hands off the unfinished goal instead of throwing out the run",
  { timeout: 5000 },
  async (t) => {
    const {
      ExecutionRecovery,
      TaskSupervisor,
    } = require("../app/pilot/response-loops");
    const drain = TaskSupervisor.prototype.drain;
    t.mock.method(TaskSupervisor.prototype, "drain", function () {
      this.interval = 0;
      return drain.call(this);
    });
    const f = setup([
      batch(1, "type unquoted"),
      batch(2, "type still-unquoted"),
      batch(3, 'hotkey cmd+f\ntype "中国"'),
      batch(4, 'done "已查找"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    let repaired = false;
    f.pilot.env.superviseTask = ({ taskContext }) => {
      const failed = taskContext.executionLoop.incidents?.some(
        (r) => r.reason === "protocol-format",
      );
      if (failed) repaired = true;
      return {
        outcome: "continue",
        evidence: "Need to fill the browser Find field",
        remaining: ["Fill Find"],
        proposalDecisions: [],
        obligations: [
          {
            id: "find",
            description: "Find the requested text",
            state: "pending",
            evidence: "No text input has run",
          },
        ],
        ...(failed && {
          nextStep: {
            obligationId: "find",
            strategy: "keyboard-find",
            purpose: "Fill Find using a correctly quoted text argument",
            target: "Current browser Find",
            expectedResult: "Find contains the requested text",
          },
        }),
      };
    };
    await f.pilot.ask("在当前浏览器查找中国");
    assert(repaired);
    assert.deepEqual(f.errors, []);
    assert.equal(f.requests.length, 4);
    assert.deepEqual(f.ctx.events, [
      ["key", "meta+f"],
      ["type", "中国"],
    ]);
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  },
);

test("known input and submit stay in one batch, with at most one format repair", async (t) => {
  for (const invalidFirst of [false, true]) {
    await t.test(
      invalidFirst
        ? "invalid batch executes nothing before one repair"
        : "valid batch needs no repair or extra observation call",
      async () => {
        const f = setup([], { visualSession: true });
        const requests = [];
        const replies = [
          ...(invalidFirst
            ? [
                {
                  actions: [
                    { action: "type", text: "中国" },
                    { action: "press", key: "unsupported" },
                  ],
                  expect: "",
                  target: "",
                },
              ]
            : []),
          {
            actions: [
              { action: "type", text: "中国" },
              { action: "press", key: "enter" },
            ],
            expect: "",
            target: "",
          },
          {
            actions: [{ action: "done", text: "查询已提交" }],
            expect: "查询已提交",
            target: "当前搜索框",
          },
        ];
        const executed = [];
        f.pilot.env.execute = async (steps, ctx, signal, receipt) => {
          executed.push(steps.map((step) => step.action));
          return execute(steps, ctx, signal, receipt);
        };
        f.pilot.wire = new DeepSeekTransport("fixture", async (_, init) => {
          requests.push(JSON.parse(init.body));
          assert(
            requests.length <= replies.length,
            "no repeated format/observation/completion calls",
          );
          if (invalidFirst && requests.length === 2)
            assert.deepEqual(
              f.ctx.events,
              [],
              "invalid tail cannot dispatch the valid prefix",
            );
          return Response.json({
            choices: [
              {
                message: {
                  tool_calls: [
                    {
                      id: "batch" + requests.length,
                      type: "function",
                      function: {
                        name: "desktop",
                        arguments: JSON.stringify(replies[requests.length - 1]),
                      },
                    },
                  ],
                },
              },
            ],
          });
        });
        const send = f.pilot.wire.send.bind(f.pilot.wire);
        f.pilot.wire.send = (base, ...args) =>
          send({ ...base, desktopProtocol: "typed" }, ...args);
        await f.pilot.ask("在当前已聚焦的搜索框输入“中国”并回车搜索");
        assert.deepEqual(f.errors, []);
        assert.equal(requests.length, invalidFirst ? 3 : 2);
        assert.deepEqual(executed, [["type", "press"]]);
        assert.deepEqual(f.ctx.events, [
          ["type", "中国"],
          ["key", "enter"],
        ]);
        if (invalidFirst) {
          const repaired = requests[1].messages;
          assert.equal(repaired[1].tool_calls[0].id, "batch1");
          assert.equal(repaired[2].tool_call_id, "batch1");
          assert.match(repaired[2].content, /No effects executed/);
        }
        f.pilot.wire.close();
      },
    );
  }
});

test("paraphrased pending recipient choice gets one wait and keeps its recovery budget across continue", async (t) => {
  const f = setup([
    questionCall("q1", {
      question: "发给谁？",
      options: ["联系人甲", "联系人乙"],
    }),
    questionCall("q2", {
      question: "请选择收件人",
      options: ["联系人乙", "联系人甲"],
    }),
    ...Array.from({ length: 20 }, (_, i) =>
      questionCall("q" + (i + 3), {
        question: "哪位是需要的联系人？",
        options: ["联系人甲", "联系人乙"],
      }),
    ),
  ]);
  t.after(() => f.pilot.close());
  let asks = 0,
    turns = 0;
  f.pilot.env.reviewTurn = async () => ({
    mode: "action",
    operation: ++turns === 1 ? "new" : "continue",
  });
  f.pilot.c.askUser = async () => {
    asks++;
    throw Object.assign(new DOMException("expired", "AbortError"), {
      questionExpired: true,
    });
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("选择联系人后发送已整理的资料");
  const goal = f.pilot.harness.goalCurrent();
  const requests = f.requests.length;
  const recovery = structuredClone(f.pilot.taskMemory.executionRecovery);
  assert.equal(asks, 1);
  assert(requests <= 5, "pending choice cannot buy dozens of model calls");
  assert.equal(
    recovery.methods.length,
    0,
    "admission applies without action exclusions",
  );
  assert.equal(f.pilot.taskMemory.questionMemory.rows.length, 1);
  await f.pilot.ask("继续");
  assert.equal(f.pilot.harness.goalCurrent().id, goal.id);
  assert.equal(
    f.requests.length,
    requests,
    "continue alone is not relevant new evidence",
  );
  assert.equal(asks, 1);
  assert.equal(f.pilot.taskMemory.executionRecovery.rounds, recovery.rounds);
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
});

test("verified app preparations cannot replenish pending-choice recovery or bypass admission via pending review", async (t) => {
  const f = setup([
    questionCall("q1"),
    questionCall("q2"),
    ...Array.from({ length: 24 }, (_, i) =>
      batch(i + 3, `switch "${i % 2 ? "WeChat" : "Safari"}"`),
    ),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  f.pilot.env.platform = "darwin";
  let app = "Notes",
    asks = 0;
  const switches = [],
    states = [];
  f.pilot.env.app = f.pilot.env.foregroundApp = () => app;
  f.ctx.switchApp = async (name) => {
    switches.push(name);
    app = name;
  };
  f.pilot.env.diagnose = (_, row) => states.push(row);
  f.pilot.c.askUser = async () => {
    asks++;
    throw Object.assign(new DOMException("expired", "AbortError"), {
      questionExpired: true,
    });
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("Collect the news and send to the selected contact");
  assert.equal(asks, 1);
  assert(
    switches.length >= 2,
    "fixture must include real foreground transitions",
  );
  assert(
    switches.length <= 3,
    "native arrival is preparation, not a new recovery budget",
  );
  assert(
    f.requests.length <= 5,
    "pending verification cannot purchase speculative planner calls",
  );
  assert(
    f.pilot.taskMemory.executionCycle.rows.some(
      (row) => row.status === "verified",
    ),
    "native preparation is recorded without releasing unanswered choices",
  );
  assert(states.some((row) => row.loopState === "recovery-exhausted"));
  assert.equal(f.pilot.taskMemory.executionRecovery.methods.length, 0);
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.messages, []);
});

test("production one-format-correction budget rejects a second malformed batch with zero dispatch", async (t) => {
  const f = setup(
    [
      batch(1, 'type "valid prefix"\npress unsupported'),
      batch(2, 'type "still invalid"\npress unsupported'),
      batch(3, 'type "must not execute"'),
    ],
    { correctionLimit: 1, platform: "darwin" },
  );
  t.after(() => f.pilot.close());
  await f.pilot.ask("Enter the requested value in the focused field");
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.errors.length, 1);
  assert.equal(f.pilot.taskMemory.protocolRecovery.corrections, 1);
});

test("an empty question reply remains unanswered and never grants a choice or another wait", async (t) => {
  const f = setup(
    Array.from({ length: 12 }, (_, i) => questionCall("empty-" + i)),
  );
  t.after(() => f.pilot.close());
  let asks = 0;
  f.pilot.c.askUser = async () => {
    asks++;
    return null;
  };
  ownerStopsWhenRepliesEnd(f);
  await f.pilot.ask("选择保存位置后继续，不要代选");
  assert.equal(asks, 1);
  assert(f.requests.length <= 5);
  assert.equal(f.pilot.taskMemory.questionMemory.rows[0].state, "unanswered");
  assert.equal(f.pilot.taskMemory.questionMemory.rows[0].answer, undefined);
  assert(
    !f.pilot.harness.goalCurrent().updates.some((row) => row.kind === "answer"),
  );
  assert.deepEqual(f.ctx.events, []);
  assert.deepEqual(f.errors, []);
});

test("literal draft, confirmed effect, damaged content and remaining work stay separate through the full Pilot", async (t) => {
  const original = "first line\n2️⃣《完整标题》";
  const f = setup([
    batch(1, `expect "Sent"\npaste ${JSON.stringify(original)}\npress enter`),
    batch(2, 'expect "Sent and NEXT draft already present"\npress enter'),
    batch(3, 'expect "Commentary drafted"\ntype "Commentary"'),
    batch(4, 'done "premature"'),
    batch(
      5,
      'expect "Correction visible"\npaste "Title correction"\npress enter',
    ),
    batch(6, 'done "完成并补正标题"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  const reports = [];
  f.pilot.env.diagnose = (_, row) => reports.push(row);
  let reviews = 0;
  f.pilot.env.verifyStep = async ({
    actions,
    expectation,
    literalInputs,
    contentChecks,
  }) => {
    reviews++;
    if (reviews === 1) {
      assert.equal(expectation, "");
      assert.deepEqual(literalInputs, [{ text: original, truncated: false }]);
      assert(
        !f.ctx.events.some(([kind, key]) => kind === "key" && key === "enter"),
      );
      return {
        outcome: "verified",
        evidence: "Complete multiline draft at intended destination",
        content: { outcome: "complete", evidence: "All lines match" },
      };
    }
    if (reviews === 2) {
      assert.deepEqual(actions, ["press enter"]);
      return {
        outcome: "not-achieved",
        evidence:
          "Corresponding NEW message at intended destination; next draft empty",
        effect: {
          outcome: "verified",
          kind: "submission",
          target: "matched",
          observation: "new-result",
        },
        content: {
          outcome: "incomplete",
          evidence: "Title prefix missing in sent message",
        },
        remaining: ["Correct title", "Write commentary"],
      };
    }
    assert.equal(contentChecks[0].stepId, 2);
    if (reviews === 3)
      return { outcome: "verified", evidence: "Commentary draft visible" };
    return {
      outcome: "verified",
      evidence: "Title correction now visible at the intended destination",
      resolvedContent: [
        {
          stepId: 2,
          evidence: "Missing prefix supplied by visible correction",
        },
      ],
    };
  };
  await f.pilot.ask("发送当前文字，继续写评论，内容有损坏则补正");
  assert.deepEqual(f.errors, []);
  assert.equal(reviews, 4);
  assert.equal(f.requests.length, 6);
  assert.deepEqual(f.ctx.events, [
    ["paste", original],
    ["key", "enter"],
    ["type", "Commentary"],
    ["paste", "Title correction"],
    ["key", "enter"],
  ]);
  assert.equal(f.messages.includes("premature"), false);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  assert(!reports.some((r) => r.reason === "dependent-input-unverified"));
  assert.equal(
    checkpointContext(f.requests[4][1]).executionCycle.contentChecks.length,
    1,
  );
});

test("negative send verdict can be reconciled once; recovery exclusion is cleared and next input really runs", async (t) => {
  const f = setup([
    batch(1, 'expect "Sent and future draft present"\npress enter'),
    batch(2, 'type "discarded speculative text"'),
    batch(3, 'done "premature"'),
    batch(4, 'done "premature"'),
    batch(5, 'type "Next obligation"'),
    batch(6, 'done "后续已继续"'),
  ]);
  t.after(() => f.pilot.close());
  stepCycleFixture(f);
  let reconciled = false,
    reviews = 0;
  const reports = [];
  f.pilot.env.diagnose = (_, row) => reports.push(row);
  f.pilot.env.verifyStep = async ({ reconciling, actions }) => {
    reviews++;
    if (reconciling) {
      assert.equal(reconciled, false);
      reconciled = true;
      return {
        outcome: "verified",
        evidence: "Corresponding current sent message at correct destination",
        effect: {
          kind: "submission",
          target: "matched",
          observation: "current-result",
        },
      };
    }
    if (actions.some((s) => s.startsWith("type"))) {
      assert(reconciled);
      return { outcome: "verified", evidence: "Next obligation input visible" };
    }
    return {
      outcome: "not-achieved",
      evidence: "Future draft is empty (old incorrect judgment)",
    };
  };
  await f.pilot.ask("发送当前草稿，再准备下一部分");
  assert.deepEqual(f.errors, []);
  assert(reconciled);
  assert.equal(reviews, 3);
  assert.deepEqual(f.ctx.events, [
    ["key", "enter"],
    ["type", "Next obligation"],
  ]);
  assert.equal(
    reports.filter((r) => r.loopState === "step-reconciled").length,
    1,
  );
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

for (const prefix of [false, true])
  test(`Pilot repairs a task tool stream error without losing progress, prefix=${prefix}`, async (t) => {
    const f = setup([batch(2, 'done "完成剩余工作"')]);
    t.after(() => f.pilot.close());
    const { toolFormat } = require("../app/chat-stream");
    const send = f.pilot.wire.send;
    let calls = 0;
    f.pilot.wire.send = async (...args) => {
      if (++calls === 1) {
        if (prefix) {
          args[6].feed("prefix", "clear\n");
          await args[6].queue;
        }
        throw toolFormat("tool-fragment", {
          function: { name: prefix ? "desktop" : "task_material" },
        });
      }
      assert.equal(calls, 2);
      const context = checkpointContext(args[2]());
      assert.match(JSON.stringify(context.history), /exactly ONE/);
      assert.match(
        JSON.stringify(context.history),
        prefix ? /dispatched prefix is preserved/ : /No effects executed/,
      );
      assert.doesNotMatch(JSON.stringify(context.history), /type \\"/);
      return send(...args);
    };
    await f.pilot.ask("继续整理已有材料");
    assert.deepEqual(f.errors, []);
    assert.equal(calls, 2);
    assert.deepEqual(f.ctx.events, prefix ? [["clear"]] : []);
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
  });

test("an unrequested read_passage is independently rejected, then collection continues without speech", async (t) => {
  const f = setup([
    readingCall("unrequested", "文章正文，不应朗读。"),
    batch(2, 'done "已整理"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = assert.fail;
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ taskContract }) => {
    reviews++;
    const decisions = taskContract.proposals
      .filter((r) => r.state === "proposed")
      .map((r) => ({
        replyMode: r.replyMode,
        decision: "reject",
        reason:
          "The user requested collecting and sending, not source narration.",
      }));
    return taskResult(
      reviews === 1 ? "continue" : "complete",
      "Material acquisition is not narration.",
      { proposalDecisions: decisions },
    );
  };
  await f.pilot.ask("整理资料并保存摘要");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(reviews, 2);
  const contract = f.pilot.harness.goalCurrent().taskContract;
  assert.equal(contract.replyMode, undefined);
  assert.equal(contract.proposals[0].state, "rejected");
  assert.deepEqual(contract.outputs, []);
  assert.match(JSON.stringify(f.requests[1][1]), /No passage was delivered/);
});

test("a planner can repair a missing reading duty only through independent review and fresh source", async (t) => {
  const f = setup([
    readingCall("proposal", "陈旧正文。"),
    readingCall("fresh", "重新获取的正文。"),
    batch(3, 'done "已朗读"'),
  ]);
  t.after(() => f.pilot.close());
  dynamicReadingFrames(f);
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  const heard = [];
  f.pilot.c.deliverPassage = async (text) => (
    heard.push(text),
    { spoken: true }
  );
  let reviews = 0;
  f.pilot.env.verifyTask = async ({ taskContract, readingProgress }) => {
    if (++reviews === 1) {
      assert.deepEqual(heard, []);
      assert.equal(taskContract.proposals[0].state, "proposed");
      return taskResult("continue", "User requested source narration.", {
        proposalDecisions: [
          {
            replyMode: "read-aloud",
            decision: "adopt",
            reason: "Confirmed against the admitted instruction.",
          },
        ],
      });
    }
    return taskResult("complete", "Requested passage delivered.", {
      readingCoverage: {
        complete: true,
        outputIds: readingProgress.passages.map((r) => r.id),
        endEvidence: "The requested passage ends here.",
      },
    });
  };
  await f.pilot.ask("请把当前段落念给我听");
  assert.deepEqual(f.errors, []);
  assert.deepEqual(heard, ["重新获取的正文。"]);
  assert.equal(reviews, 2);
  assert.equal(f.requests.length, 3);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("unavailable independent reading review never becomes permission to narrate", async (t) => {
  const f = setup([
    readingCall("proposal", "不得播放。"),
    batch(2, 'done "资料仍待处理"'),
  ]);
  t.after(() => f.pilot.close());
  f.pilot.env.platform = "darwin";
  f.pilot.env.reviewTurn = async () => ({ mode: "action", operation: "new" });
  f.pilot.c.deliverPassage = assert.fail;
  // No verifier exists on this host. The tool still must not create a duty.
  await f.pilot.ask("整理资料");
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
  assert.equal(f.pilot.harness.goalCurrent().taskContract.replyMode, undefined);
});

test("real ChatTransport SSE task_material conflict corrects once and stores one material without speaking", async (t) => {
  const f = setup([], { platform: "darwin" });
  t.after(() => f.pilot.close());
  f.pilot.c.deliverPassage = assert.fail;
  const requests = [];
  const event = (delta, finish_reason = null) =>
    "data: " +
    JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) +
    "\n\n";
  f.pilot.wire = new DeepSeekTransport("fixture", async (_, init) => {
    const request = JSON.parse(init.body);
    requests.push(request);
    assert(
      requests.length <= 3,
      "one repair, one material write, then completion",
    );
    if (requests.length === 1)
      return new Response(
        event({
          tool_calls: [
            {
              index: 0,
              id: "bad",
              type: "function",
              function: {
                name: "task_material",
                arguments: '{"action":"write",',
              },
            },
          ],
        }) +
          event({
            tool_calls: [
              {
                index: 1,
                id: "extra",
                type: "function",
                function: { name: "desktop", arguments: "{}" },
              },
            ],
          }),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    if (requests.length === 2) {
      assert.match(JSON.stringify(request.messages), /tool-index/);
      assert.equal(
        f.pilot.harness.taskMaterials(f.pilot.harness.goalToken()).total,
        0,
        "rejected tool fragments did not save anything",
      );
    } else {
      const state = f.pilot.harness.taskMaterials(f.pilot.harness.goalToken());
      assert.equal(state.total, 1);
      assert.equal(state.items[0].value, "exact retained content");
    }
    const name = requests.length === 2 ? "task_material" : "desktop";
    const args =
      requests.length === 2
        ? { action: "write", key: "material", value: "exact retained content" }
        : { commands: 'done "资料已保存"' };
    return Response.json({
      choices: [
        {
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              {
                id: "call-" + requests.length,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          },
        },
      ],
    });
  });
  await f.pilot.ask("保存资料，暂时不要发送");
  assert.deepEqual(f.errors, []);
  assert.equal(requests.length, 3);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "completed");
});

test("Pilot Copy awaits native-style clipboard promises and publishes the actual material before replanning", async (t) => {
  const f = setup([batch(1, "hotkey meta+c"), batch(2, 'done "已保留"')]);
  t.after(() => f.pilot.close());
  const { snapshot } = require("../app/desktop-clipboard");
  let text = "old",
    generation = 1;
  f.ctx.readClipboardSnapshot = () =>
    snapshot(
      async () => text,
      () => generation,
    );
  const press = f.ctx.driver.press;
  f.ctx.driver.press = (key) => {
    press(key);
    if (key === "meta+c") {
      text = "https://example.test/current";
      generation++;
    }
  };
  await f.pilot.ask("复制当前链接，保存备用");
  assert.deepEqual(f.errors, []);
  const material = checkpointContext(f.requests[1][1]).taskMaterials;
  assert.equal(material.total, 1);
  assert.equal(material.items[0].value, text);
  assert.equal(material.items[0].source, "clipboard");
  assert.deepEqual(f.ctx.events, [["key", "meta+c"]]);
});

test(
  "successive settled tool failures keep one planner moving while slow supervision never returns",
  { timeout: 5000 },
  async (t) => {
    const f = setup([
      batch(1, 'activate "button:First route"'),
      batch(2, 'activate "button:Second route"'),
      batch(3, 'activate "button:Third route"'),
      batch(4, 'expect "Find panel visible"\nhotkey cmd+f'),
      batch(5, 'done "查找框已打开"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    const slow = Promise.withResolvers();
    f.pilot.env.superviseTask = () => slow.promise;
    const failures = [],
      reports = [];
    f.ctx.structuredAction = async (step) => {
      failures.push(step.text);
      return {
        status: "not-dispatched",
        failureKind: "unavailable",
        reason: "The requested native interface is unavailable",
      };
    };
    f.pilot.env.verifyStep = async () => ({
      outcome: "verified",
      evidence: "Browser Find panel is visible",
    });
    f.pilot.env.diagnose = (_, row) => reports.push(row);
    await f.pilot.ask("打开查找框");
    assert.deepEqual(f.errors, []);
    assert.equal(failures.length, 3);
    assert.deepEqual(f.ctx.events, [["key", "meta+f"]]);
    assert.equal(f.messages.at(-1), "查找框已打开");
    assert.equal(f.requests.length, 5);
    assert(
      !reports.some(
        (r) =>
          r.loopLane === "execution" &&
          ["waiting-evidence", "joining-review"].includes(r.loopState),
      ),
    );
    const context = checkpointContext(f.requests[3][1]);
    assert.equal(
      context.executionLoop.admission.reason,
      "settled-method-failure",
    );
    assert.equal(context.executionLoop.excludedMethods.length, 3);
  },
);

// Historical recovery state: search remains uncertain, protocol correction is
// exhausted, and the owner resumes the SAME goal. Only OS/model boundaries are
// mocked; the old receipt is never made successful to unblock the test.
for (const replacement of [
  "new-tab",
  "new-tab-with-wait",
  "unverified-new-tab",
  "bare-enter",
  "missing-action",
  "unknown-foreground",
  "lookalike-foreground",
])
  test(
    `owner continue after unresolved search and format exhaustion: ${replacement}`,
    { timeout: 5000 },
    async (t) => {
      const {
        ExecutionRecovery,
        TaskSupervisor,
      } = require("../app/pilot/response-loops");
      const drain = TaskSupervisor.prototype.drain;
      t.mock.method(TaskSupervisor.prototype, "drain", function () {
        this.interval = 0;
        return drain.call(this);
      });
      const f = setup([]);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      f.pilot.env.platform = "darwin";
      f.pilot.env.app = f.pilot.env.foregroundApp = () => "Safari";
      let continuing = false,
        calls = 0,
        resumedCalls = 0,
        reconciled = 0;
      const states = [];
      f.pilot.env.reviewTurn = async () => ({
        mode: "action",
        operation: continuing ? "continue" : "new",
      });
      f.pilot.env.superviseTask = async () => ({
        outcome: "continue",
        evidence: "Search result still not established",
        remaining: ["Find search results"],
        obligations: [
          {
            id: "search",
            description: "Find search results",
            state: "pending",
            evidence: "Search result not established",
          },
        ],
        proposalDecisions: [],
      });
      f.pilot.env.diagnose = (_, row) => {
        states.push(row);
        if (row.loopState === "waiting-change") f.pilot.pause();
      };
      f.pilot.env.verifyStep = async ({ step, reconciling }) => {
        if (step.id === 1) {
          if (continuing && reconciling) reconciled++;
          return {
            outcome: "uncertain",
            evidence: "Search result not visible",
          };
        }
        return replacement === "unverified-new-tab"
          ? {
              outcome: "uncertain",
              evidence: "New tab result not yet established",
            }
          : {
              outcome: "verified",
              evidence: "Requested results visible in the new tab",
            };
      };
      const url = "https://example.test/search?q=GPU";
      f.pilot.wire.send = async (_base, _items, checkpoint) => {
        assert(
          ++calls < 12,
          "bounded recovery must not keep buying planner requests",
        );
        if (!continuing)
          return calls === 1
            ? batch(calls, 'expect "Search results visible"\npress enter')
            : batch(calls, 'expect "Search results visible"');
        resumedCalls++;
        const context = checkpointContext(checkpoint());
        assert.equal(context.executionLoop.formatCorrections, 1);
        assert.equal(context.executionCycle.steps[0].status, "unverified");
        if (resumedCalls === 1) {
          assert.equal(
            context.executionLoop.admission.reason,
            "owner-resume-inspection",
          );
          if (replacement === "bare-enter") return batch(calls, "press enter");
          if (replacement === "missing-action")
            return batch(calls, 'expect "Search results visible"');
          return batch(
            calls,
            `hotkey cmd+t\npaste "${url}"\npress enter${replacement === "new-tab-with-wait" ? "\nwait 1200\ninspect" : ""}`,
          );
        }
        return batch(calls, 'done "搜索结果已显示"');
      };
      await f.pilot.ask("搜索 GPU 新闻，保留当前页面");
      assert.deepEqual(f.errors, []);
      assert.equal(f.pilot.taskMemory.protocolRecovery.episodeCorrections, 1);
      assert(
        Number.isInteger(f.pilot.taskMemory.protocolRecovery.awaitingFrame),
      );
      const memory = f.pilot.taskMemory;
      const original = structuredClone(memory.executionCycle.rows[0]);
      assert.equal(original.status, "unverified");
      continuing = true;
      if (replacement === "unknown-foreground")
        f.pilot.env.foregroundApp = () => null;
      if (replacement === "lookalike-foreground")
        f.pilot.env.foregroundApp = () => "Ledger Live";
      await f.pilot.ask("继续");
      assert.deepEqual(f.errors, []);
      assert.equal(
        resumedCalls,
        ["new-tab", "new-tab-with-wait"].includes(replacement) ? 2 : 1,
        "one useful route decision; only verified preparation can admit its continuation",
      );
      assert(
        reconciled > 0,
        "resume inspects the old receipt before choosing independent work",
      );
      assert.deepEqual(
        f.ctx.events,
        ["new-tab", "new-tab-with-wait", "unverified-new-tab"].includes(
          replacement,
        )
          ? [
              ["key", "enter"],
              ["key", "meta+t"],
              ["paste", url],
              ["key", "enter"],
            ]
          : [["key", "enter"]],
      );
      const old = memory.executionCycle.rows[0];
      assert.equal(old.status, "unverified");
      assert.equal(old.outcome, "uncertain");
      assert.equal(old.completed, original.completed);
      assert.equal(old.signature, original.signature);
      assert.equal(
        states.some((row) => row.reason === "dependent-input-unverified"),
        ["bare-enter", "unknown-foreground", "lookalike-foreground"].includes(
          replacement,
        ),
      );
      assert.equal(
        memory.protocolRecovery.episodeCorrections,
        ["new-tab", "new-tab-with-wait"].includes(replacement) ? 0 : 1,
        "only a fresh verified replacement starts a new protocol episode; the unknown old effect is retained",
      );
      assert.equal(
        f.pilot.harness.goalCurrent().status,
        ["new-tab", "new-tab-with-wait"].includes(replacement)
          ? "completed"
          : "paused",
      );
    },
  );

for (const change of [
  "transient-app",
  "unstable-app",
  "unstable-display",
  "owner-stop",
  "unrelated-abort",
])
  test(`capture context has bounded local recovery: ${change}`, async (t) => {
    const { CaptureBroker } = require("../app/harness/capture-broker");
    const f = setup([
      batch(1, 'type "first"'),
      batch(2, 'type "second"'),
      batch(3, 'done "两个字段已填写"'),
    ]);
    t.after(() => f.pilot.close());
    const cap = stepCycleFixture(f);
    const frame = cap.frame.bind(cap);
    const broker = new CaptureBroker();
    let captures = 0,
      revision = 0;
    f.pilot.env.displayRevision = () => revision;
    const notices = [];
    f.pilot.c.done = (message, details) => notices.push({ message, details });
    cap.frame = async (...args) => {
      captures++;
      assert(captures < 8, "context churn must not retry capture forever");
      if (change === "unstable-display") {
        revision++;
        return frame(...args);
      }
      if (change === "unrelated-abort")
        throw new DOMException("Other source stopped.", "AbortError");
      if (change === "transient-app" && captures !== 2) return frame(...args);
      let current = true;
      return broker.frame({ key: captures, valid: () => current }, async () => {
        const image = await frame(...args);
        current = false;
        if (change === "owner-stop") f.pilot.pause();
        return image;
      });
    };
    await f.pilot.ask("填写两个字段，不要重复已经输入的内容");
    if (change === "unrelated-abort") {
      assert.equal(captures, 1);
      assert.deepEqual(f.errors, ["Other source stopped."]);
    } else assert.deepEqual(f.errors, []);
    if (change === "transient-app") {
      assert.deepEqual(f.ctx.events, [
        ["type", "first"],
        ["type", "second"],
      ]);
      assert.equal(f.requests.length, 3);
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    } else {
      assert.deepEqual(f.ctx.events, []);
      assert.equal(f.requests.length, 0);
      assert.equal(captures, change.startsWith("unstable") ? 3 : 1);
      if (change.startsWith("unstable")) {
        assert.equal(notices.length, 1);
        assert.equal(notices[0].details.state, "paused");
        assert.match(notices[0].message, /kept changing/);
        assert.equal(f.pilot.harness.goalCurrent().status, "paused");
      }
    }
  });

test("a silent primary capture has a deadline and an explicit pause, not an infinite Looking state", async (t) => {
  const f = setup([]);
  t.after(() => f.pilot.close());
  const cap = stepCycleFixture(f);
  const started = Promise.withResolvers(),
    blocked = Promise.withResolvers();
  cap.frame = () => {
    started.resolve();
    return blocked.promise;
  };
  const timeout = AbortSignal.timeout;
  let captureDeadline;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    if (ms !== 8000) return timeout(ms);
    captureDeadline = new AbortController();
    return captureDeadline.signal;
  });
  const notices = [];
  f.pilot.c.done = (message, details) => notices.push({ message, details });
  const running = f.pilot.ask("填写当前字段");
  await started.promise;
  assert(
    captureDeadline,
    "a capture must have its own deadline even without a task time limit",
  );
  captureDeadline.abort(new DOMException("Capture timed out.", "TimeoutError"));
  await running;
  assert.deepEqual(f.errors, []);
  assert.deepEqual(f.ctx.events, []);
  assert.equal(f.requests.length, 0);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].details.state, "paused");
  assert.match(notices[0].message, /capture did not return/);
  blocked.resolve({ meta: {}, images: ["late"] });
  await new Promise(setImmediate);
  assert.equal(
    f.requests.length,
    0,
    "late capture must not revive the paused task",
  );
});

for (const outcome of ["answer", "owner-stop", "replace"])
  test(`capture exhaustion hands off a persistent question, then ${outcome}`, async (t) => {
    const { Questions } = require("../app/questions");
    const f = setup([
      batch(1, 'type "remaining work"'),
      batch(2, 'done "已完成剩余工作"'),
    ]);
    t.after(() => f.pilot.close());
    const cap = stepCycleFixture(f);
    const frame = cap.frame.bind(cap);
    const began = Promise.withResolvers();
    cap.frame = () => {
      began.resolve();
      return new Promise(() => {});
    };
    const timeout = AbortSignal.timeout;
    let captureDeadline;
    t.mock.method(AbortSignal, "timeout", (ms) => {
      if (ms !== 8000) return timeout(ms);
      captureDeadline = new AbortController();
      return captureDeadline.signal;
    });
    const asked = Promise.withResolvers();
    const q = new Questions((value, state) => {
      if (state === "waiting") asked.resolve(value);
    });
    const notices = [];
    f.pilot.c.done = (message, details) => notices.push({ message, details });
    f.pilot.c.askUser = (value, signal, metadata) => {
      assert.equal(metadata.kind, "recovery");
      assert.equal(metadata.persistent, true);
      return q.ask(value, signal, metadata);
    };
    const running = f.pilot.ask("填写剩余字段");
    await began.promise;
    captureDeadline.abort(
      new DOMException("Capture timed out.", "TimeoutError"),
    );
    const value = await asked.promise;
    assert.match(value.question, /屏幕捕获超时/u);
    assert.doesNotMatch(value.question, /说.*继续/u);
    const goal = f.pilot.harness.goalCurrent();
    assert.equal(goal.status, "active");
    assert.equal(goal.pendingQuestion.text, value.question);
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.ctx.events, []);
    assert.deepEqual(notices, []);
    cap.frame = frame;
    if (outcome === "answer") {
      q.answer("没有权限提示，目标窗口已经稳定");
    } else if (outcome === "owner-stop") {
      f.pilot.pause();
    } else {
      // Simulate a replacement arriving during cleanup of a real answer.
      q.answer("窗口已经稳定");
      f.pilot.harness.intent("另一个新任务", { scope: "desktop" });
    }
    await running;
    assert.deepEqual(f.errors, []);
    if (outcome === "answer") {
      assert.equal(f.pilot.harness.goalCurrent().id, goal.id);
      assert.equal(f.pilot.harness.goalCurrent().status, "completed");
      assert.deepEqual(f.ctx.events, [["type", "remaining work"]]);
      assert.equal(f.requests.length, 2);
      assert.match(
        JSON.stringify(checkpointContext(f.requests[0][1])),
        /没有权限提示，目标窗口已经稳定/u,
      );
    } else {
      assert.equal(f.requests.length, 0);
      assert.deepEqual(f.ctx.events, []);
      assert.equal(q.pending, null);
    }
    assert(!notices.some((row) => row.details?.state === "paused"));
  });

test("persistent internal recovery failure reports unfinished without inventing a user question", async (t) => {
  const f = setup(
    Array.from({ length: 12 }, (_, i) => batch(i, "click 500,500")),
  );
  t.after(() => f.pilot.close());
  f.pilot.env.batchGuard = require("../app/pilot/loop-guard").batchGuard;
  f.pilot.c.askUser = () =>
    assert.fail("Internal failure is not missing user information");
  const states = [];
  f.pilot.env.diagnose = (_, row) => states.push(row);
  await f.pilot.ask("打开目标面板");
  assert(f.requests.length <= 5);
  assert.equal(f.ctx.events.filter(([kind]) => kind === "click").length, 1);
  assert.deepEqual(f.errors, []);
  assert.equal(f.pilot.harness.goalCurrent().status, "paused");
  assert.equal(f.pilot.harness.goalCurrent().pendingQuestion, null);
  assert(f.messages.some((message) => /尚未完成/u.test(message)));
  assert(
    !states.some((row) =>
      ["waiting-evidence", "waiting-change"].includes(row.loopState),
    ),
  );
});

for (const first of ["early-negative", "explicit-loading", "grounded-link"])
  test(`browser ${first} gets a local fresh review, no recovery, replay, or stale Enter`, async (t) => {
    const f = setup([
      batch(
        1,
        first === "grounded-link"
          ? 'target "Article title"\nclick 400,300'
          : 'expect "News home visible"\nhotkey cmd+t\npaste "https://news.example.test/"\npress enter\ninspect',
      ),
      batch(2, 'expect "Submitted"\npress enter'),
      batch(3, 'done "网站已打开"'),
    ]);
    t.after(() => f.pilot.close());
    stepCycleFixture(f);
    f.pilot.env.platform = "darwin";
    f.pilot.env.app = f.pilot.env.foregroundApp = () => "Safari";
    const identity = { name: "Safari", pid: 10, bundle: "com.apple.Safari" };
    f.pilot.env.foregroundIdentity = () => identity;
    f.pilot.env.foregroundPage = async () => ({
      ...identity,
      url: "https://news.example.test/",
    });
    if (first === "grounded-link")
      f.pilot.env.ground = async () => ({
        x: 400,
        y: 300,
        votes: 2,
        confidence: 0.99,
        source: "consensus",
        label: "Article title",
        role: "navigation",
      });
    const reports = [];
    f.pilot.env.diagnose = (event, row) => reports.push({ event, ...row });
    let reviews = 0;
    f.pilot.env.verifyStep = async () =>
      ++reviews === 1
        ? {
            outcome:
              first === "explicit-loading" ? "uncertain" : "not-achieved",
            evidence: "Still loading on the start page",
            ...(first === "explicit-loading" && { readiness: "loading" }),
          }
        : {
            outcome: "verified",
            evidence: "Requested news homepage now visible",
          };
    await f.pilot.ask("找到新闻素材");
    assert.deepEqual(f.errors, []);
    assert.equal(reviews, 2);
    assert.deepEqual(
      f.ctx.events,
      first === "grounded-link"
        ? [
            ["move", 400, 300, false],
            ["click", 400, 300, "left", 1],
          ]
        : [
            ["key", "meta+t"],
            ["paste", "https://news.example.test/"],
            ["key", "enter"],
          ],
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "completed");
    assert.equal(f.requests.length, 3);
    assert(reports.some((r) => r.reason === "navigation-settling"));
    assert(
      !reports.some((r) =>
        [
          "step-not-achieved",
          "step-evidence",
          "dependent-input-unverified",
        ].includes(r.reason),
      ),
    );
    assert.equal(
      checkpointContext(f.requests.at(-1)[1]).executionCycle.steps[0]
        .settlementObservations,
      1,
    );
  });

for (const change of ["page", "app", "display", "unchanged"])
  test(
    `slow supervision checks live ${change} before publication without another capture`,
    { timeout: 2500 },
    async (t) => {
      const f = setup([]);
      t.after(() => f.pilot.close());
      stepCycleFixture(f);
      let identity = { name: "Safari", pid: 10, bundle: "com.apple.Safari" };
      let url = "https://example.test/search",
        revision = 0,
        calls = 0;
      const completed = Promise.withResolvers(),
        reports = [];
      f.pilot.env.platform = "darwin";
      f.pilot.env.app = () => identity.name;
      f.pilot.env.foregroundIdentity = () => identity;
      f.pilot.env.foregroundPage = async () => ({ ...identity, url });
      f.pilot.env.displayRevision = () => revision;
      f.pilot.env.superviseTask = async (input) => {
        calls++;
        assert.equal(
          input.taskContext.snapshot.environment.page.url,
          "https://example.test/search",
        );
        if (change === "page") url = "https://example.test/article";
        if (change === "app")
          identity = { name: "WeChat", pid: 20, bundle: "wechat" };
        if (change === "display") revision++;
        return {
          outcome: "continue",
          evidence: "Collect remaining sources",
          remaining: ["Collect sources"],
          obligations: [
            {
              id: "collect",
              description: "Collect sources",
              state: "pending",
              evidence: "Sources not yet collected",
            },
          ],
          proposalDecisions: [],
        };
      };
      f.pilot.env.diagnose = (_, row) => {
        reports.push(row);
        if (
          row.loopLane === "supervision" &&
          ["completed", "discarded", "unavailable"].includes(row.loopState)
        )
          completed.resolve(row.loopState);
      };
      f.pilot.wire.send = async () => {
        await completed.promise;
        f.pilot.pause();
        return batch(1, 'done "not dispatched"');
      };
      await f.pilot.ask("整理新闻材料");
      assert.deepEqual(f.errors, []);
      assert.equal(calls, 1);
      assert.equal(
        await completed.promise,
        change === "unchanged" ? "completed" : "discarded",
      );
      assert.equal(
        !!f.pilot.harness.goalCurrent().taskContract.assessment,
        change === "unchanged",
      );
      assert.deepEqual(f.ctx.events, []);
      assert(!reports.some((row) => row.loopState === "review-fallback"));
    },
  );
