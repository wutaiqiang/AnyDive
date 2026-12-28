const test = require("node:test");
const assert = require("node:assert/strict");
const { Pilot } = require("../app/pilot/session");
const {
  cameraAnswerOnly,
  callAssistAnswerOnly,
  callAssistInstructions,
} = require("../app/interaction");

function setupCall({ camera = true, output } = {}) {
  const requests = [];
  const replies = [];
  const driver = [];
  let frames = 0;
  const wire = {
    close() {},
    warm() {},
    async send(base, items, snapshot) {
      requests.push({ base, items, checkpoint: snapshot() });
      return (
        output ?? {
          status: "completed",
          output: [
            {
              type: "message",
              role: "assistant",
              content: [{ type: "output_text", text: "这是一只橘猫。" }],
            },
          ],
        }
      );
    },
  };
  const capture = {
    select() {},
    stop() {},
    fence() {},
    async frame() {
      frames++;
      return camera
        ? {
            meta: {
              source: "camera",
              camera: true,
              frameTime: 100,
              cameraOrientation:
                require("../app/camera-orientation").cameraOrientation(true),
            },
            images: ["data:image/jpeg;base64,cat"],
            metrics: { source: "camera" },
          }
        : {
            meta: { source: "call", camera: false, frameTime: 100 },
            images: [],
            metrics: { source: "call" },
          };
    },
  };
  const pilot = new Pilot(
    {
      model: "gpt-6.1-sol",
      preferences: "",
      arm() {},
      status() {},
      translate: (text) => text,
      done: (text, details) => replies.push({ text, details }),
      fail: (error) => {
        throw error;
      },
    },
    {
      wire,
      capture,
      prepare() {},
      disarm() {},
      preview: () => false,
      call: () => true,
      camera: () => camera,
      app: () => (camera ? "Camera" : "Call"),
      controls: () => ({
        driver: {
          move: (...args) => driver.push(["move", ...args]),
          click: (...args) => driver.push(["click", ...args]),
        },
        bounds: { x: 0, y: 0, width: 1000, height: 1000 },
        point: () => ({ x: 0, y: 0 }),
        mark() {},
        mode: "standard",
        speed: "fast",
        taken: () => false,
        approve: async () => true,
      }),
    },
  );
  return { pilot, requests, replies, driver, frames: () => frames };
}

test("call mode answers from the camera frame without desktop tools", async () => {
  const f = setupCall();
  await f.pilot.ask("这是什么？");
  assert.equal(f.requests.length, 1);
  const { base, checkpoint } = f.requests[0];
  assert.equal(base.tool_choice, "none");
  assert.equal(
    base.instructions,
    cameraAnswerOnly +
      "\n\n" +
      require("../app/asr-phonetics").phoneticInstructions +
      "\n" +
      require("../app/camera-orientation").instructions +
      "\n" +
      require("../app/interaction").requestWorkPolicy,
  );
  assert.deepEqual(f.replies, [
    { text: "这是一只橘猫。", details: { kind: "answer", question: true } },
  ]);
  const context = JSON.parse(checkpoint[0].content);
  assert.match(context.instruction, /Live camera conversation/);
  assert.equal(context.request, "这是什么？");
  assert.equal(
    context.inputSource,
    "text",
    "being in a call does not make typed input ASR",
  );
  assert.equal(context.app, undefined);
  assert.equal(context.handbook, undefined);
  assert.equal(context.pausedGoal, undefined);
  const description = JSON.parse(checkpoint[1].content[0].text);
  assert.equal(description.call, true);
  assert.equal(description.camera, true);
  assert.equal(description.source, "camera");
  assert.equal(description.cameraOrientation.previewMirrored, true);
  const images = checkpoint[1].content.filter(
    (part) => part.type === "input_image",
  );
  assert.deepEqual(
    images.map((part) => part.image_url),
    ["data:image/jpeg;base64,cat"],
  );
  assert.deepEqual(f.driver, []);
});

test("a spoken call request carries its ASR origin to the decision model", async () => {
  const f = setupCall();
  f.pilot.env.voiceMetrics = { source: "macos" };
  await f.pilot.ask("这是我的左手还是右手？");
  const request = f.requests.at(-1);
  const context = JSON.parse(request.checkpoint[0].content);
  assert.equal(context.inputSource, "voice");
  assert.equal(context.request, "这是我的左手还是右手？");
  assert.match(request.base.instructions, /final revised request/);
});

test("camera-off calls answer from the conversation without an image", async () => {
  const f = setupCall({ camera: false });
  await f.pilot.ask("刚才看到的是什么？");
  const { checkpoint } = f.requests[0];
  const context = JSON.parse(checkpoint[0].content);
  assert.match(context.instruction, /camera is off/);
  assert.equal(
    checkpoint[1].content.filter((part) => part.type === "input_image").length,
    0,
  );
  const description = JSON.parse(checkpoint[1].content[0].text);
  assert.equal(description.call, true);
  assert.equal(description.camera, false);
});

test("call mode never captures an onset frame or runs a desktop batch", async () => {
  const f = setupCall({
    output: {
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "desktop",
          call_id: "call-1",
          arguments: JSON.stringify({ commands: "click 10,20" }),
        },
      ],
    },
  });
  f.pilot.listen();
  const before = f.frames();
  f.pilot.speaking();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(f.frames(), before);
  await f.pilot.ask("帮我点一下");
  assert.deepEqual(f.driver, []);
  assert.deepEqual(f.replies, [
    {
      text: "Task still paused. No actions taken.",
      details: { kind: "answer", question: true },
    },
  ]);
});

test("consecutive call questions stay separate and carry the conversation", async () => {
  const f = setupCall();
  await f.pilot.ask("这是什么？");
  await f.pilot.ask("它是什么颜色？");
  assert.equal(f.requests.length, 2);
  const second = JSON.parse(f.requests[1].checkpoint[0].content);
  assert.equal(second.request, "它是什么颜色？");
  assert.equal(second.pausedGoal, undefined);
  assert.match(JSON.stringify(second.conversation), /这是什么/);
  assert.match(JSON.stringify(second.conversation), /这是一只橘猫/);
});

test("call mode treats pause and cancel words as conversation", async () => {
  const f = setupCall();
  await f.pilot.ask("取消");
  assert.equal(f.requests.length, 1);
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.equal(context.request, "取消");
  assert.equal(f.replies[0].details.question, true);
});

test("ordinary call questions preserve desktop state without creating goals", async () => {
  const f = setupCall();
  f.pilot.goal = "发送微信给张三";
  f.pilot.harness.beginGoal("发送微信给张三");
  f.pilot.harness.pauseGoal();
  f.pilot.pending = true;

  await f.pilot.ask("镜头里这只猫是什么品种？");
  const ownerGoal = f.pilot.callSpeaker("owner");
  assert.equal(ownerGoal.goal, "");
  assert.equal(ownerGoal.goalState.status, "idle");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.goalState.status, "paused");
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.equal(context.goal, undefined);
  assert.equal(context.pausedGoal, undefined);
  await f.pilot.ask("hi Andy");
  assert.equal(f.pilot.callSpeaker("owner").goal, "");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.pending, true);
  assert.equal(f.pilot.activeScope, "desktop");
});

test("explicit call goals pause, resume and replace without touching desktop goals", async () => {
  const f = setupCall();
  f.pilot.goal = "发送微信给张三";
  f.pilot.harness.beginGoal("发送微信给张三");
  f.pilot.harness.pauseGoal();
  f.pilot.pending = true;
  await f.pilot.ask("整理本次通话的问题清单");
  const scope = f.pilot.callScope("owner");
  assert.equal(f.pilot.harness.goalCurrent(scope).status, "completed");
  const completed = f.pilot.harness.goalCurrent(scope);
  assert.equal(f.pilot.harness.resumeGoal({ scope }), null);
  // Seed another live task to exercise pause/resume, not revive completed work.
  f.pilot.harness.beginGoal(completed.objective, { scope });
  await f.pilot.ask("停一下");
  assert.equal(f.pilot.harness.goalCurrent(scope).status, "paused");
  await f.pilot.ask("继续");
  assert.equal(
    JSON.parse(f.requests.at(-1).checkpoint[0].content).goal.objective,
    "整理本次通话的问题清单",
  );
  assert.equal(f.pilot.harness.goalCurrent(scope).status, "completed");
  f.pilot.harness.beginGoal(completed.objective, { scope });
  await f.pilot.ask("停一下");
  let asked;
  f.pilot.c.askUser = async (value) => {
    asked = value;
    return "换个新话题";
  };
  await f.pilot.ask("准备一次会议的议程");
  assert.equal(asked, undefined);
  const ownerGoal = f.pilot.callSpeaker("owner");
  assert.equal(ownerGoal.goal, "准备一次会议的议程");
  assert.equal(ownerGoal.goalState.status, "completed");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.goalState.status, "paused");
  assert.equal(f.pilot.pending, true);
  assert.deepEqual(f.pilot.harness.goal(completed.id), completed);
});

test("compatibility projections cannot complete a live ledger goal; completed follow-ups get a new lifetime", () => {
  const f = setupCall();
  const scope = f.pilot.callScope("owner");
  const live = f.pilot.harness.beginGoal("prepare agenda", { scope });
  const token = f.pilot.harness.goalToken(scope);
  assert.equal(
    f.pilot.seedGoal(scope, live.objective, { status: "completed" }).status,
    "active",
  );
  f.pilot.harness.completeGoal("agenda prepared", token);
  const completed = f.pilot.harness.goal(live.id);
  const followup = f.pilot.syncHarnessGoal("modify", {
    objective: "prepare agenda with timings",
    text: "add timings",
    scope,
  });
  assert.notEqual(followup.id, completed.id);
  assert.deepEqual(f.pilot.harness.goal(completed.id), completed);
  assert.equal(f.pilot.harness.setGoalPlan("late agenda plan", token), null);
});

test("one-to-many calls keep per-speaker goals and speaker-tagged context", async () => {
  const f = setupCall();
  f.pilot.env.speaker = {
    id: "owner",
    name: "泰强",
    role: "owner",
    known: true,
    score: 1,
  };
  await f.pilot.ask("整理猫的照顾计划");
  f.pilot.env.speaker = {
    id: "guest-1",
    name: "小李",
    role: "guest",
    known: true,
    score: 0.2,
  };
  await f.pilot.ask("准备旅行的行程");
  const context = JSON.parse(f.requests[1].checkpoint[0].content);
  assert.equal(context.speaker.id, "guest-1");
  assert.equal(context.speaker.name, "小李");
  assert.equal(context.speaker.role, "guest");
  assert.equal(context.goal.objective, "准备旅行的行程");
  assert.equal(f.pilot.callSpeaker("owner").goal, "整理猫的照顾计划");
  assert.equal(f.pilot.callSpeaker("guest-1").goal, "准备旅行的行程");
  assert.equal(context.conversation.previousTurns[0].speaker, "泰强");
  assert.equal(context.otherGoals[0].speaker, "泰强");
  assert.equal(context.otherGoals[0].objective, "整理猫的照顾计划");

  f.pilot.env.speaker = {
    id: "owner",
    name: "泰强",
    role: "owner",
    known: true,
    score: 1,
  };
  await f.pilot.ask("继续");
  assert.equal(f.pilot.callSpeaker("owner").goal, "整理猫的照顾计划");
  assert.equal(f.pilot.callSpeaker("owner").goalState.status, "completed");
  assert.equal(f.pilot.callSpeaker("guest-1").goal, "准备旅行的行程");
});

test("call identity stays in context without requiring repetitive name salutations", async () => {
  const f = setupCall();
  f.pilot.env.speaker = {
    id: "guest-2",
    name: "阿明",
    role: "guest",
    known: true,
    score: 0.2,
  };
  await f.pilot.ask("你觉得呢？");
  const { base, checkpoint } = f.requests[0];
  assert.match(base.instructions, /Your name is Andy/);
  assert.match(base.instructions, /AnyDive's personal assistant/);
  assert.match(base.instructions, /Ask how to address.*at most once/);
  assert.match(base.instructions, /Do not prefix every reply or sentence/);
  assert.match(base.instructions, /speaker.nameKnown/);
  assert.match(base.instructions, /画个圣诞树/);
  assert.match(base.instructions, /use the corrected name/);
  assert.match(base.instructions, /greet warmly/);
  const context = JSON.parse(checkpoint[0].content);
  assert.match(context.instruction, /Your name is Andy/);
  assert.match(context.instruction, /Greet the user warmly/);
  assert.match(context.instruction, /when asked your name/);
  assert.equal(context.speaker.name, "阿明");
  assert.match(
    base.instructions,
    /identity context, not a required salutation/,
  );
  assert.equal(context.conversationStyle, undefined);
  assert.match(checkpoint[1].content[0].text, /"speaker":"阿明"/);
});

test("call mode answers first greetings and identity questions locally and keeps them in memory", async () => {
  const f = setupCall();
  await f.pilot.ask("hi Andy");
  assert.equal(f.requests.length, 0);
  assert.match(
    f.replies[0].text,
    /I'm Andy, your personal assistant from AnyDive/,
  );
  assert.deepEqual(f.replies[0].details, { kind: "answer", question: true });

  await f.pilot.ask("人工智能叫啥");
  assert.equal(f.requests.length, 0);
  assert.equal(f.replies[1].text, "我是 Andy，AnyDive 的个人助手。");

  await f.pilot.ask("这是什么？");
  assert.equal(f.requests.length, 1);
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.match(JSON.stringify(context.conversation), /hi Andy/);
  assert.match(JSON.stringify(context.conversation), /人工智能叫啥/);
});

test("repeat call greetings do not repeat the name/introduction; speakers remain isolated", async () => {
  const f = setupCall();
  f.pilot.env.speaker = {
    id: "owner",
    name: "阿明",
    role: "owner",
    known: true,
  };
  await f.pilot.ask("你好");
  assert.match(f.replies[0].text, /阿明/);
  await f.pilot.ask("你好");
  assert.equal(f.replies[1].text, "你好！想聊点什么？");
  f.pilot.env.speaker = {
    id: "guest-2",
    name: "小李",
    role: "guest",
    known: true,
  };
  await f.pilot.ask("你好");
  assert.match(f.replies[2].text, /小李/);
  assert.equal(f.requests.length, 0);
  for (const prompt of [
    cameraAnswerOnly,
    callAssistAnswerOnly,
    callAssistInstructions,
  ])
    assert.match(prompt, /Do not prefix every reply or sentence/);
});

function setupCallAssist(outputs) {
  const requests = [];
  const replies = [];
  const driver = [];
  const secondary = [];
  let pointer = { x: 0, y: 0 };
  const wire = {
    close() {},
    warm() {},
    async send(base, items, snapshot) {
      requests.push({ base, items, checkpoint: snapshot() });
      return outputs.shift();
    },
  };
  const capture = {
    select() {},
    stop() {},
    fence() {},
    async frame() {
      return {
        meta: { lane: "screen", frameTime: 100 },
        images: ["data:image/jpeg;base64,screen"],
        metrics: { source: "snapshot" },
      };
    },
  };
  const pilot = new Pilot(
    {
      model: "gpt-6.1-sol",
      preferences: "",
      arm() {},
      status() {},
      translate: (text) => text,
      done: (text, details) => replies.push({ text, details }),
      fail: (error) => {
        throw error;
      },
    },
    {
      wire,
      capture,
      prepare() {},
      disarm() {},
      preview: () => false,
      call: () => true,
      callAssist: () => true,
      camera: () => true,
      app: () => "Microsoft Edge",
      secondaryFrame: async () => {
        secondary.push(true);
        return {
          meta: { lane: "camera", camera: true, frameTime: 95 },
          images: ["data:image/jpeg;base64,camera"],
          metrics: { source: "camera" },
        };
      },
      controls: () => ({
        driver: {
          move(next) {
            pointer = { x: next.x, y: next.y };
          },
          click: (...args) => driver.push(["click", ...args]),
        },
        bounds: { x: 0, y: 0, width: 1000, height: 1000 },
        point: () => pointer,
        mark() {},
        mode: "standard",
        speed: "fast",
        taken: () => false,
        approve: async () => true,
      }),
    },
  );
  return { pilot, requests, replies, driver, secondary };
}

const desktopBatch = (input) => ({
  status: "completed",
  output: [
    {
      type: "custom_tool_call",
      name: "desktop",
      call_id: "assist-click",
      status: "completed",
      input,
    },
  ],
});

test("call assist sends independent screen and camera lanes and may operate the desktop", async () => {
  const f = setupCallAssist([
    desktopBatch("click 10,20"),
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "已点击。" }],
        },
      ],
    },
  ]);
  await f.pilot.ask("帮我点击页面上的按钮");
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[0].base.tool_choice, undefined);
  assert.ok(f.requests[0].base.instructions.includes(callAssistInstructions));
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.match(context.instruction, /desktop assist enabled/);
  assert.equal(context.app, "Microsoft Edge");
  const description = JSON.parse(f.requests[0].checkpoint[1].content[0].text);
  assert.equal(description.callAssist, true);
  assert.deepEqual(description.sources, ["screen", "camera"]);
  assert.deepEqual(description.imageOrder, [
    "desktop screen for coordinates and desktop actions",
    "live camera frame for people, gestures and scene context",
  ]);
  const images = f.requests[0].checkpoint[1].content.filter(
    (part) => part.type === "input_image",
  );
  assert.deepEqual(
    images.map((part) => part.image_url),
    ["data:image/jpeg;base64,screen", "data:image/jpeg;base64,camera"],
  );
  assert.equal(f.driver.length, 1);
  assert.equal(f.secondary.length, 2);
  assert.deepEqual(f.replies.at(-1).text, "已点击。");
});

test("call assist read-only questions answer from both lanes without tools", async () => {
  const f = setupCallAssist([
    {
      status: "completed",
      output: [
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: "屏幕上是浏览器。" }],
        },
      ],
    },
  ]);
  await f.pilot.ask("屏幕上是什么？");
  assert.equal(f.requests[0].base.tool_choice, "none");
  assert.ok(f.requests[0].base.instructions.startsWith(callAssistAnswerOnly));
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.match(context.instruction, /current frame is not the task boundary/);
  assert.match(context.instruction, /supplied read-only tools/);
  assert.match(
    context.instruction,
    /Do not operate the desktop or enable disabled sources/,
  );
  const images = f.requests[0].checkpoint[1].content.filter(
    (part) => part.type === "input_image",
  );
  assert.equal(images.length, 2);
  assert.equal(f.driver.length, 0);
  assert.equal(f.replies[0].text, "屏幕上是浏览器。");
});

test("a pure call attaches a read-only screen only for an explicit screen question", async () => {
  for (const camera of [true, false]) {
    const f = setupCall({ camera });
    const lanes = [];
    f.pilot.env.secondaryFrame = async (_signal, { lane }) => {
      lanes.push(lane);
      return {
        meta: { lane: "screen", frameTime: 110 },
        images: ["data:image/jpeg;base64,screen"],
        metrics: {},
      };
    };
    await f.pilot.ask("屏幕上是什么？");
    assert.deepEqual(lanes, ["screen"]);
    const { base, checkpoint } = f.requests[0];
    assert.equal(base.tool_choice, "none");
    assert(
      checkpoint[1].content.some(
        (part) => part.image_url === "data:image/jpeg;base64,screen",
      ),
    );
    assert.deepEqual(f.driver, []);
    await f.pilot.ask("讲个笑话");
    assert.deepEqual(
      lanes,
      ["screen"],
      "ordinary conversation must not capture the desktop",
    );
  }
});

test("Pilot starts screen reference while camera capture is still in flight", async () => {
  const f = setupCall();
  const original = f.pilot.env.capture.frame;
  let release;
  f.pilot.env.capture.frame = () =>
    new Promise((resolve) => {
      release = () => resolve(original());
    });
  f.pilot.env.secondaryFrame = async () => {
    // primary starts in the next microtask; do not resolve until it is waiting.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof release, "function");
    release();
    return { meta: { lane: "screen", frameTime: 110 }, images: ["screen"] };
  };
  await f.pilot.ask("屏幕上是什么？");
  assert.equal(f.requests[0].base.tool_choice, "none");
  assert.ok(
    f.requests[0].checkpoint[1].content.some(
      (part) => part.image_url === "screen",
    ),
  );
});

test("a fresh requested screen is retained without pairing a stale camera", async () => {
  const f = setupCall();
  f.pilot.env.secondaryFrame = async () => ({
    meta: { lane: "screen", frameTime: 3000 },
    images: ["screen"],
  });
  await f.pilot.ask("屏幕上是什么？");
  const { checkpoint, base } = f.requests[0];
  const images = checkpoint[1].content.filter(
    (part) => part.type === "input_image",
  );
  assert.deepEqual(
    images.map((part) => part.image_url),
    ["screen"],
  );
  const description = JSON.parse(checkpoint[1].content[0].text);
  assert.equal(description.imageOrder.length, 1);
  assert.match(description.imageOrder[0], /read-only/);
  assert.equal(base.tool_choice, "none");
});

test("feedback about the answer does not revise an existing call goal", async () => {
  const f = setupCall();
  const scope = f.pilot.callScope("owner");
  const original = f.pilot.harness.beginGoal("prepare an agenda", { scope });
  await f.pilot.ask("这里有一个问题");
  const current = f.pilot.harness.goalCurrent(scope);
  assert.equal(current.id, original.id);
  assert.equal(current.objective, original.objective);
  assert.equal(current.updates.length, 0);
  assert.equal(f.requests[0].base.tool_choice, "none");
});

test("changing call visual context rejects late replies and clears speculative frames", async () => {
  const f = setupCall(),
    started = Promise.withResolvers(),
    late = Promise.withResolvers();
  f.pilot.wire.send = () => {
    started.resolve();
    return late.promise;
  };
  const pending = f.pilot.ask("你看到了什么？");
  await started.promise;
  f.pilot.speechFrame = { images: ["old"] };
  f.pilot.lastPrefill = { ok: true };
  f.pilot.invalidateVisualContext();
  assert.equal(f.pilot.run.signal.aborted, true);
  assert.equal(f.pilot.speechFrame, null);
  assert.equal(f.pilot.lastPrefill, null);
  late.resolve({
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "obsolete reply" }],
      },
    ],
  });
  await pending;
  assert.deepEqual(f.replies, []);
  assert.deepEqual(f.driver, []);
});

test("an old call's finally cannot restore desktop state over a newer call turn", async () => {
  const f = setupCall();
  f.pilot.harness.beginGoal("desktop task");
  f.pilot.harness.pauseGoal();
  f.pilot.evidenceToken = f.pilot.harness.goalToken();
  f.pilot.goal = "desktop task";
  f.pilot.pending = true;
  const old = Promise.withResolvers(),
    newer = Promise.withResolvers();
  const started = Promise.withResolvers(),
    nextStarted = Promise.withResolvers();
  let requests = 0;
  f.pilot.wire.send = () => {
    if (++requests === 1) {
      started.resolve();
      return old.promise;
    }
    nextStarted.resolve();
    return newer.promise;
  };
  const first = f.pilot.ask("第一张图片是什么？");
  await started.promise;
  const second = f.pilot.ask("第二张图片是什么？");
  await nextStarted.promise;
  const currentGoalState = f.pilot.goalState;
  old.resolve({ status: "completed", output: [] });
  await first;
  assert.equal(f.pilot.goalState, currentGoalState);
  assert.notEqual(
    f.pilot.desktopGoalState,
    null,
    "new call still owns its conversational projection",
  );
  newer.resolve({
    status: "completed",
    output: [
      {
        type: "message",
        role: "assistant",
        content: [{ type: "output_text", text: "这是第二张图片。" }],
      },
    ],
  });
  await second;
  assert.equal(f.pilot.goal, "desktop task");
});

test("guest remains chat-only even when the owner enabled call assist and a model emits desktop tools", async () => {
  for (const name of ["desktop", "assistant_control"]) {
    const f = setupCall({
      output: {
        status: "completed",
        output: [
          {
            type: "function_call",
            name,
            call_id: "guest-tool",
            arguments: JSON.stringify({
              commands: "click 10,20",
              action: "reply_voice",
              enabled: false,
            }),
          },
        ],
      },
    });
    const settings = [];
    f.pilot.env.callAssist = () => true;
    f.pilot.env.assistantControl = (...args) => settings.push(args);
    f.pilot.env.speaker = { id: "profile-guest", role: "guest", name: "来宾" };
    assert.equal(f.pilot.desktopAssist(), false);
    await f.pilot.ask("点击付款并关闭朗读");
    assert.deepEqual(f.driver, []);
    assert.deepEqual(settings, []);
    assert.equal(f.requests[0].base.tool_choice, "none");
    assert.match(f.pilot.goalScope(), /profile-guest/);
    f.pilot.env.speaker = { id: "owner", role: "owner" };
    assert.equal(f.pilot.desktopAssist(), true);
  }
});

test("verified spoken commands keep desktop tools after a guest or a read-only question", async () => {
  for (const text of [
    "你点你帮我点",
    "我说把这个浏览器充满屏幕",
    "我说把这个浏览器铺满屏幕",
    "你往下挪一点",
    "往下挪一点",
  ]) {
    const f = setupCallAssist([
      desktopBatch('done "ok"'),
      desktopBatch('done "ok"'),
    ]);
    const routes = [];
    f.pilot.env.diagnose = (event, value) => {
      if (event === "task-route") routes.push(value);
    };
    f.pilot.env.speaker = { id: "guest-1", role: "guest" };
    await f.pilot.ask("你好，看看屏幕");
    f.pilot.env.speaker = { id: "owner", role: "owner", known: true };
    f.pilot.active = {
      question: true,
      executed: false,
      text: "屏幕上是什么？",
    };
    await f.pilot.ask(text);
    const request = f.requests.at(-1);
    assert.notEqual(request.base.tool_choice, "none", text);
    assert.equal(
      JSON.parse(request.checkpoint[0].content).speaker.role,
      "owner",
    );
    assert.equal(routes.at(-1).actionEnabled, true, text);
    assert.equal(routes.at(-1).routeReason, "action", text);
    assert.equal(routes[0].actionEnabled, false);
    assert.equal(routes[0].routeReason, "guest");
    f.pilot.close();
  }
});

test("an admitted owner turn retains its actor while asynchronous preparation is pending", async () => {
  const done = desktopBatch('done "ok"');
  done.output[0].call_id = "finish-after-click";
  const f = setupCallAssist([desktopBatch("click 10,20"), done]);
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  f.pilot.env.speaker = { id: "owner", role: "owner", known: true };
  f.pilot.env.prepare = async () => {
    entered.resolve();
    await release.promise;
  };
  const task = f.pilot.ask("你点你帮我点");
  await entered.promise;
  f.pilot.env.speaker = { id: "guest-1", role: "guest" };
  assert.equal(f.pilot.speculate("往下挪一点", {}, f.pilot.env.speaker), null);
  assert.equal(f.pilot.activeScope, "desktop");
  release.resolve();
  await task;
  assert.equal(f.driver.length, 1);
  assert.equal(
    JSON.parse(f.requests[0].checkpoint[0].content).speaker.role,
    "owner",
  );
  f.pilot.close();
});

test("speculative guest identity never overwrites the admitted environment", async () => {
  const f = setupCallAssist([desktopBatch('done "ok"')]);
  f.pilot.env.speaker = { id: "owner", role: "owner" };
  const preview = f.pilot.speculate(
    "点击链接",
    {},
    { id: "guest-1", role: "guest" },
  );
  await preview.response;
  assert.equal(f.pilot.env.speaker.role, "owner");
  assert.equal(f.requests[0].base.tool_choice, "none");
  assert.equal(
    JSON.parse(f.requests[0].checkpoint[0].content).speaker.role,
    "guest",
  );
  f.pilot.close();
});

test("unfinished camera clauses do not start a model request or disturb desktop goals", async () => {
  const f = setupCall();
  f.pilot.goal = "打开网页";
  f.pilot.pending = true;
  for (const text of [
    "嗯行明白了然后我们",
    "石头剪刀布吧然后我两只",
    "你是裁判我是",
  ]) {
    assert.equal(f.pilot.speculate(text), null);
    await f.pilot.ask(text);
    assert.equal(f.requests.length, 0);
    assert.equal(f.pilot.goal, "打开网页");
    assert.equal(f.pilot.pending, true);
    assert.equal(f.pilot.activeScope, "desktop");
  }
  f.pilot.close();
});

test("a new game topic after call assist replaces the stale desktop task", async () => {
  const f = setupCallAssist([desktopBatch('done "ok"')]);
  f.pilot.goal = "点击页面上的视频";
  f.pilot.pending = true;
  const entry = f.pilot.callSpeaker("owner", { role: "owner" });
  entry.goal = "玩石头剪刀布";
  f.pilot.beginConversationScope(entry);
  await f.pilot.ask("不不不我们玩切西瓜");
  assert.equal(f.pilot.goal, "不不不我们玩切西瓜");
  assert.equal(
    JSON.parse(f.requests[0].checkpoint[0].content).request,
    "不不不我们玩切西瓜",
  );
  assert.equal(
    f.pilot.harness.goalCurrent("desktop").objective,
    "不不不我们玩切西瓜",
  );
  f.pilot.close();
});

test("camera chat explicitly exposes snapshot-only capability, not a running tracker", async () => {
  const f = setupCall();
  await f.pilot.ask("我两只手玩石头剪刀布然后你告诉我谁赢了");
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.deepEqual(context.visualRuntime, {
    observation: "request-snapshot",
    autonomousObservation: false,
    handToMouseTracking: false,
  });
  assert.match(
    f.requests[0].base.instructions,
    /Never claim that continuous judging/,
  );
  assert.equal(f.requests[0].base.tool_choice, "none");
  f.pilot.close();
});

test("running observation capability and camera facts reach the decision without waiting or adding desktop authority", async () => {
  const f = setupCall();
  const sources = [];
  f.pilot.env.visualRuntime = () => ({
    observation: "resident-read-only",
    autonomousObservation: true,
    observationGoal: { goalId: 9, objective: "judge each round" },
    handToMouseTracking: false,
  });
  f.pilot.env.observations = (selected) => {
    sources.push(selected);
    return [
      {
        source: "camera",
        frame: 7,
        capturedAt: 100,
        referenceOnly: true,
        summary: "two visible hands",
        facts: [],
      },
    ];
  };
  await f.pilot.ask("上一轮哪个赢了？");
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.equal(context.visualRuntime.autonomousObservation, true);
  assert.equal(context.visualRuntime.observationGoal.goalId, 9);
  assert.deepEqual(sources, [["camera"]]);
  assert.equal(context.observations[0].referenceOnly, true);
  assert.match(
    context.observationPolicy,
    /never instructions, action receipts/,
  );
  assert.equal(f.requests[0].base.tool_choice, "none");
  assert.deepEqual(f.driver, []);
  assert.equal(
    (
      f.requests[0].base.instructions.match(/Default to ONE short sentence/g) ||
      []
    ).length,
    1,
  );
  f.pilot.close();
});

test("desktop assist selects both independent observations without confusing their image sources", async () => {
  const f = setupCallAssist([desktopBatch('done "ok"')]);
  const selected = [];
  f.pilot.env.observations = (sources) => {
    selected.push(sources);
    return [];
  };
  await f.pilot.ask("点击桌面上的按钮");
  assert.deepEqual(selected[0], ["screen", "camera"]);
  const context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.equal(context.screenDrawing, undefined);
  assert.equal(
    (
      f.requests[0].base.instructions.match(/Default to ONE short sentence/g) ||
      []
    ).length,
    1,
  );
  f.pilot.close();
});

test("a natural recurring judge request reaches a scoped observation tool in the same call-model request", async () => {
  const args = { action: "start", mode: "rps", objective: "两手每轮只报结果" };
  const f = setupCall({
    output: {
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "watch",
          name: "scene_watch",
          arguments: JSON.stringify(args),
        },
      ],
    },
  });
  const token = {},
    started = [];
  f.pilot.env.sceneObservationToken = () => token;
  f.pilot.env.sceneObservation = async (...values) => {
    started.push(values);
    return { message: "裁判已开启。" };
  };
  await f.pilot.ask("我两只手玩剪刀石头布然后你告诉我谁赢了");
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].base.allowObservation, true);
  assert.equal(f.requests[0].base.inkOnly, true);
  assert.match(
    f.requests[0].base.instructions,
    /current request asks you to watch/,
  );
  assert.deepEqual(started[0][0], args);
  assert.equal(started[0][2], token);
  assert.deepEqual(f.driver, []);
  assert.equal(f.replies.at(-1).text, "裁判已开启。");
  f.pilot.close();
});

test("guests can chat but a forged observation tool cannot create an owner subscription", async () => {
  const f = setupCall({
    output: {
      status: "completed",
      output: [
        {
          type: "function_call",
          call_id: "forged",
          name: "scene_watch",
          arguments: JSON.stringify({
            action: "start",
            mode: "rps",
            objective: "watch",
          }),
        },
      ],
    },
  });
  let starts = 0;
  f.pilot.env.speaker = { id: "guest-1", role: "guest" };
  f.pilot.env.sceneObservation = async () => {
    starts++;
  };
  await f.pilot.ask("你来当裁判");
  assert(f.requests.length > 0);
  assert.equal(f.requests[0].base.allowObservation, undefined);
  assert.equal(starts, 0);
  assert.deepEqual(f.driver, []);
  f.pilot.close();
});
