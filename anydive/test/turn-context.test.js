const test = require("node:test"),
  assert = require("node:assert/strict");
const { turnContext } = require("../app/pilot/turn-context");
const speaker = { id: "owner", role: "owner", name: "测试主人" };
const goal = { scope: "desktop", goalId: 1, revision: 1 };
const row = (id, request, answer = "") => ({
  id,
  time: 10000 + id,
  status: "answered",
  speakerIdentity: speaker,
  goal,
  request,
  answer,
});

test("local drawing referents survive in the semantic lane without carrying expired ids or leaking to guests", () => {
  const state = {
    drawing: false,
    pieces: [],
    recent: [
      {
        kind: "letters",
        text: "2027年新年快乐",
        visible: false,
        referenceOnly: true,
        id: "expired",
        other: "PRIVATE",
      },
    ],
  };
  const context = turnContext({
    speaker,
    scope: "desktop",
    screenDrawingState: state,
  });
  assert.deepEqual(context.screenDrawingState.recent, [
    {
      kind: "letters",
      text: "2027年新年快乐",
      visible: false,
      referenceOnly: true,
    },
  ]);
  assert(!JSON.stringify(context).includes("expired"));
  assert.equal(
    turnContext({
      speaker: { id: "guest1", role: "guest" },
      screenDrawingState: state,
    }).screenDrawingState,
    undefined,
  );
});

test("routing reuses recent literal dialogue and choices, not only a repeated paused goal", () => {
  const conversation = {
    previousTurns: [
      row(1, "搜索林明的谷歌学术", "请输入正确拼写"),
      row(2, "用 Lin Ming", "搜索结果有两个同名学者"),
      row(3, "第二个，示例大学那个", "当前是林明的个人主页"),
      { ...row(4, "他引用最高的论文是哪一篇"), status: "paused" },
    ],
    workingContext: {
      references: [
        { id: 3, field: "answer", kind: "person", quote: "林明" },
        { id: 3, field: "answer", kind: "person", quote: "编造的名字" },
      ],
    },
  };
  const context = turnContext({
    goal: "他引用最高的论文是哪一篇",
    previousTurn: "他引用最高的论文是哪一篇",
    status: "paused",
    speaker,
    conversation,
    memory: {
      choices: [{ question: "哪一个？", userAnswer: "第二个，示例大学那个" }],
      edits: [{ frame: 2, actions: ["click"], interrupted: true }],
    },
  });
  assert.equal(
    context.conversation.previousTurns[2].answer,
    "当前是林明的个人主页",
  );
  assert.equal(context.choices[0].userAnswer, "第二个，示例大学那个");
  assert.equal(context.conversation.references.length, 1);
  assert.equal(context.conversation.references[0].quote, "林明");
  assert.equal(context.dispatched[0].effect, "unverified");
  assert(Object.isFrozen(context));
  assert(
    Object.isFrozen(context.conversation.previousTurns[0].speakerIdentity),
  );
  assert(!Object.isFrozen(conversation.previousTurns[0].speakerIdentity));
  conversation.previousTurns[2].answer = "later mutation";
  assert.equal(
    context.conversation.previousTurns[2].answer,
    "当前是林明的个人主页",
  );
  assert.equal(context.goal, "他引用最高的论文是哪一篇");
});

test("cancelled work, another speaker and another scope do not become routing antecedents", () => {
  const context = turnContext({
    speaker,
    conversation: {
      previousTurns: [
        row(1, "旧的操作不要恢复"),
        { ...row(2, "取消"), status: "cancelled" },
        {
          ...row(3, "来宾的目标"),
          speakerIdentity: { id: "guest", role: "guest" },
        },
        { ...row(4, "摄像头的聊天"), goal: { ...goal, scope: "call:1:owner" } },
        { ...row(5, "preview target"), status: "preview" },
        row(6, "当前阅读的人物", "示例学者"),
      ],
      workingContext: {
        references: [
          { id: 1, field: "request", kind: "topic", quote: "旧的操作" },
        ],
      },
    },
  });
  assert.deepEqual(
    context.conversation.previousTurns.map((v) => v.id),
    [6],
  );
  assert.deepEqual(context.conversation.references, []);
  assert.doesNotMatch(
    JSON.stringify(context),
    /来宾的目标|摄像头的聊天|旧的操作/,
  );
});

test("cached eyes are source/time labeled, redacted and never carry raw images, commands or target claims", () => {
  const context = turnContext({
    speaker,
    key: "fixture-secret-value",
    screenDigest: {
      summary:
        "这是主页 api_key=fixture-secret-value https://fixture.invalid/private",
      controls: [["link", "林明的论文", 999, 888]],
      frame: 4,
      analyzedAt: 123,
      raw: "data:image/png;base64,private",
    },
    observations: [
      { source: "camera", summary: "wrong source" },
      {
        source: "screen",
        sequence: 7,
        capturedAt: 120,
        wallTime: 1720000000000,
        summary: "搜索结果有两个林明。",
        contextMatched: false,
        facts: ["旧问题的目标已找到"],
        uncertainty: "context changed",
        image: "data:image/png;base64,private",
        tools: ["click 999,888"],
      },
    ],
  });
  assert.equal(context.observations.length, 1);
  assert.equal(context.observations[0].wallTime, 1720000000000);
  assert.equal(context.observations[0].summary, "搜索结果有两个林明。");
  assert.deepEqual(context.observations[0].facts, []);
  assert.deepEqual(context.screenDigest.labels, ["林明的论文"]);
  assert.doesNotMatch(
    JSON.stringify(context),
    /fixture-secret|private|999|888|wrong source|旧问题/,
  );
});

test("noisy context stays bounded without freezing or dumping the memory store", () => {
  const long = "噪声".repeat(2000);
  const conversation = {
    previousTurns: Array.from({ length: 30 }, (_, i) => row(i + 1, long, long)),
  };
  const context = turnContext({
    speaker,
    goal: long,
    previousTurn: long,
    conversation,
    memory: {
      choices: Array.from({ length: 8 }, (_, i) => ({
        question: long + i,
        userAnswer: long,
        options: [long, long, long, long],
      })),
      edits: Array.from({ length: 8 }, (_, i) => ({
        frame: i,
        actions: Array(8).fill("scroll"),
      })),
    },
    screenDigest: { summary: long, controls: Array(40).fill(["label", long]) },
    observations: Array(10).fill({
      source: "screen",
      summary: long,
      uncertainty: long,
      contextMatched: true,
      facts: [long, long, long],
    }),
  });
  assert(JSON.stringify(context).length <= 7000);
  assert(context.conversation.previousTurns.length > 0);
  assert(context.conversation.previousTurns.length <= 6);
  assert(!Object.isFrozen(conversation.previousTurns));
});
