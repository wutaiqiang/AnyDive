const test = require("node:test");
const assert = require("node:assert/strict");
const { Pilot } = require("../app/pilot/session");
const { cameraAnswerOnly } = require("../app/interaction");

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
            meta: { source: "camera", camera: true, frameTime: 100 },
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
  assert.equal(base.instructions, cameraAnswerOnly + "\n");
  assert.deepEqual(f.replies, [
    { text: "这是一只橘猫。", details: { kind: "answer", question: true } },
  ]);
  const context = JSON.parse(checkpoint[0].content);
  assert.match(context.instruction, /Live camera conversation/);
  assert.equal(context.request, "这是什么？");
  assert.equal(context.app, undefined);
  assert.equal(context.handbook, undefined);
  assert.equal(context.pausedGoal, undefined);
  const description = JSON.parse(checkpoint[1].content[0].text);
  assert.equal(description.call, true);
  assert.equal(description.camera, true);
  assert.equal(description.source, "camera");
  const images = checkpoint[1].content.filter(
    (part) => part.type === "input_image",
  );
  assert.deepEqual(
    images.map((part) => part.image_url),
    ["data:image/jpeg;base64,cat"],
  );
  assert.deepEqual(f.driver, []);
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

test("call goals track continue, modify and pause without touching a desktop task", async () => {
  const f = setupCall();
  f.pilot.goal = "发送微信给张三";
  f.pilot.goalState.start("发送微信给张三");
  f.pilot.goalState.pause();
  f.pilot.pending = true;

  await f.pilot.ask("镜头里这只猫是什么品种？");
  assert.equal(f.pilot.callGoal, "镜头里这只猫是什么品种？");
  assert.equal(f.pilot.callGoalState.status, "active");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.goalState.status, "paused");
  let context = JSON.parse(f.requests[0].checkpoint[0].content);
  assert.equal(context.goal.objective, "镜头里这只猫是什么品种？");
  assert.equal(context.pausedGoal, undefined);

  await f.pilot.ask("继续");
  assert.equal(f.pilot.callGoal, "镜头里这只猫是什么品种？");
  assert.equal(f.pilot.callGoalState.status, "active");
  assert.equal(
    JSON.parse(f.requests[1].checkpoint[0].content).goal.objective,
    "镜头里这只猫是什么品种？",
  );

  await f.pilot.ask("停一下");
  assert.equal(f.pilot.callGoalState.status, "paused");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.pending, true);
});

test("a paused call topic asks before switching and keeps desktop goals intact", async () => {
  const f = setupCall();
  f.pilot.goal = "发送微信给张三";
  f.pilot.goalState.start("发送微信给张三");
  f.pilot.goalState.pause();
  f.pilot.pending = true;
  await f.pilot.ask("镜头里这只猫是什么品种？");
  await f.pilot.ask("停一下");
  let asked;
  f.pilot.c.askUser = async (value) => {
    asked = value;
    return "换个新话题";
  };
  await f.pilot.ask("请你介绍一下今天的主要新闻内容");
  assert.match(asked.question, /已暂停/);
  assert.deepEqual(asked.options, ["继续刚才的话题", "换个新话题"]);
  assert.equal(f.pilot.callGoal, "请你介绍一下今天的主要新闻内容");
  assert.equal(f.pilot.callGoalState.status, "active");
  assert.equal(f.pilot.goal, "发送微信给张三");
  assert.equal(f.pilot.goalState.status, "paused");
  assert.equal(f.pilot.pending, true);
});
