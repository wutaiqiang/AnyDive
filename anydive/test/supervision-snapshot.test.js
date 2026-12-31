const test = require("node:test");
const assert = require("node:assert/strict");
const { supervisionSnapshot } = require("../app/pilot/supervision-snapshot");

function input() {
  const token = { scope: "desktop", goalId: 3, revision: 2 };
  const goal = {
    id: 3,
    scope: "desktop",
    revision: 2,
    status: "active",
    original: "打开新闻，读正文，再发给已确认的联系人",
    latestInstruction: "先别发，读到第二段就好",
    updates: [{ revision: 2, text: "先别发，读到第二段就好" }],
    notes: [{ text: '{"state":"unanswered","approval":false}' }],
    pendingQuestion: { id: 8, text: "删掉草稿吗？", askedAt: 98 },
    blockers: [{ key: "focus", resolved: true }],
    evidenceWait: { frame: 9 },
    taskContract: {
      ...token,
      version: 4,
      progressVersion: 2,
      outputVersion: 3,
      outputs: [
        { id: 1, state: "delivered", text: "第一段" },
        { id: 2, state: "interrupted", text: "第二段" },
      ],
    },
  };
  return {
    token,
    goal,
    shared: {
      goal: structuredClone(goal),
      runtime: { platform: "darwin" },
      outputContract: { text: true, speech: true },
      inputSource: "voice",
      speechPhonetics: { compact: "xinwen" },
      handbook: ["Safari"],
      hotkeys: { tips: ["cmd+f"] },
      observations: [
        { source: "camera", summary: "not attached" },
        {
          source: "screen",
          capturedAt: 80,
          contextMatched: true,
          facts: ["第二段可见"],
          sceneFacts: ["新闻标题"],
        },
      ],
      visualEvidence: [
        { source: "screen", capturedAt: 90, imageMatched: true },
        { source: "camera", attached: true },
      ],
      conversation: { workingContext: { topic: "这篇新闻" } },
      observationPolicy: "reference only",
      historyPolicy: "receipts are not permanent state",
    },
    description: { frame: 10, capturedAt: 90, app: "Safari" },
    image: "current-screen",
    stateAt: 110,
    executionCycle: { steps: [{ id: 1, status: "verified" }] },
    executionLoop: { mode: "working" },
    memory: {
      taskContract: { version: 1 },
      earlierChoices: [{ userAnswer: "前者" }],
      outputProgress: { outputs: [{ id: 2, state: "interrupted" }] },
    },
    effects: [{ id: 6, state: "unknown", action: "delete" }],
    history: [{ frame: 9, state: "executed" }],
    readingProgress: { outputs: [{ id: 1, state: "delivered" }] },
    proceduralExperience: { methods: [{ keys: ["meta+f"] }] },
  };
}

test("supervision consumes newly retained data, not a pre-copy checkpoint under a new contract version", () => {
  const value = input();
  value.shared.taskMaterials = { version: 0, index: [], items: [] };
  value.goal.taskContract.materialVersion = 1;
  assert.equal(
    supervisionSnapshot(value),
    null,
    "mixed data epochs are not a valid snapshot",
  );
  value.taskMaterials = {
    version: 1,
    index: [{ key: "article", source: "clipboard", version: 1 }],
    items: [{ key: "article", value: "https://example.test/article" }],
  };
  const fresh = supervisionSnapshot(value);
  assert.equal(fresh.taskContext.snapshot.materialVersion, 1);
  assert.equal(fresh.taskContract.materialVersion, 1);
  assert.equal(
    fresh.taskContext.taskMaterials.items[0].value,
    "https://example.test/article",
  );
  value.taskMaterials.items[0].value = "later update";
  assert.equal(
    fresh.taskContext.taskMaterials.items[0].value,
    "https://example.test/article",
  );
});

test("supervision history carries normalized pointer evidence but preserves native audit data", () => {
  const value = input();
  value.history[0].pointer = {
    state: "uncertain",
    normalized: [660, 788],
    bounds: { x: 0, y: 0, width: 1512, height: 982 },
    target: [998, 774],
    cursorAfter: [998, 774],
  };
  const snapshot = supervisionSnapshot(value);
  const pointer = snapshot.taskContext.history[0].pointer;
  assert.equal(pointer.bounds, undefined);
  assert.equal(pointer.target, undefined);
  assert.deepEqual(pointer.cursorAfter, [660, 788]);
  assert.equal(pointer.state, "uncertain");
  assert.equal(value.history[0].pointer.bounds.width, 1512);
});

test("one immutable supervision projection preserves questions, effects, delivery and bound screen evidence", () => {
  const value = input();
  const snapshot = supervisionSnapshot(value);
  assert.deepEqual(snapshot.goal.notes, value.goal.notes);
  assert.deepEqual(snapshot.goal.pendingQuestion, value.goal.pendingQuestion);
  assert.deepEqual(snapshot.goal.evidenceWait, value.goal.evidenceWait);
  assert.deepEqual(snapshot.goal.blockers, value.goal.blockers);
  assert.deepEqual(snapshot.taskContext.effects, value.effects);
  assert.equal(snapshot.taskContext.taskMemory.taskContract, undefined);
  assert.equal(snapshot.taskContract.outputs[1].state, "interrupted");
  assert.equal(
    snapshot.taskContext.taskMemory.outputProgress.outputs[0].state,
    "interrupted",
  );
  assert.equal(snapshot.taskContext.observations.length, 1);
  assert.equal(snapshot.taskContext.visualEvidence.length, 1);
  assert.equal(snapshot.taskContext.snapshot.capturedAt, 90);
  assert.equal(snapshot.taskContext.snapshot.stateAt, 110);
  assert.equal(snapshot.taskContext.snapshot.outputVersion, 3);
  assert.equal(snapshot.taskContext.workingContext.topic, "这篇新闻");
  assert.equal(snapshot.taskContext.runtime.platform, "darwin");
  value.goal.pendingQuestion.text = "new question";
  value.goal.taskContract.outputs[1].state = "delivered";
  value.executionCycle.steps[0].status = "pending";
  value.shared.observations[1].facts[0] = "new observation";
  assert.equal(snapshot.goal.pendingQuestion.text, "删掉草稿吗？");
  assert.equal(snapshot.taskContract.outputs[1].state, "interrupted");
  assert.equal(snapshot.taskContext.executionCycle.steps[0].status, "verified");
  assert.equal(snapshot.taskContext.observations[0].facts[0], "第二段可见");
});

test("before decision and after verification preserve the same schema without recapturing eyes", () => {
  const value = input();
  value.executionCycle.steps[0].status = "pending";
  const before = supervisionSnapshot(value);
  value.executionCycle.steps[0].status = "verified";
  value.goal.taskContract.progressVersion++;
  value.effects[0].state = "verified";
  value.goal.pendingQuestion = null;
  value.stateAt = 200;
  const after = supervisionSnapshot(value);
  assert.deepEqual(
    Object.keys(after.taskContext),
    Object.keys(before.taskContext),
  );
  assert.deepEqual(
    after.taskContext.observations,
    before.taskContext.observations,
  );
  assert.equal(after.taskContext.snapshot.capturedAt, 90);
  assert.equal(after.taskContext.snapshot.stateAt, 200);
  assert.equal(after.taskContext.snapshot.progressVersion, 3);
  assert.equal(before.taskContext.effects[0].state, "unknown");
  assert.equal(after.taskContext.effects[0].state, "verified");
  assert.equal(after.goal.pendingQuestion, null);
});

test("slow planning sees a bounded read-only schedule, not queued tasks as active obligations", () => {
  const value = input();
  value.taskSchedule = {
    suspended: [
      {
        id: 1,
        scope: "desktop",
        revision: 2,
        status: "paused",
        objective: "Earlier task",
        taskContract: { private: true },
      },
      { id: 2, scope: "camera", objective: "Another participant's task" },
      {
        id: value.goal.id,
        scope: "desktop",
        objective: "Not a suspended goal",
      },
    ],
    queued: Array.from({ length: 10 }, (_, id) => ({
      id,
      afterGoalId: value.goal.id,
      objective: "Later " + id,
      createdAt: id,
      commands: ["must not be projected"],
    })),
  };
  const snapshot = supervisionSnapshot(value);
  const schedule = snapshot.taskContext.taskSchedule;
  assert(snapshot.bootstrap);
  assert.equal(schedule.activeGoalId, value.goal.id);
  assert.equal(schedule.scope, "desktop");
  assert.equal(schedule.suspended.length, 1);
  assert.equal(schedule.suspended[0].taskContract, undefined);
  assert.equal(schedule.queued.length, 8);
  assert.equal(schedule.queued[0].commands, undefined);
  assert.match(schedule.policy, /not its obligations or nextStep/);
  value.taskSchedule.suspended[0].objective = "changed";
  value.taskSchedule.queued.reverse();
  assert.equal(schedule.suspended[0].objective, "Earlier task");
  assert.equal(schedule.queued[0].objective, "Later 0");
});

test("snapshot refuses another goal/scope/revision or ended task instead of mixing lifetimes", () => {
  for (const edit of [
    (v) => {
      v.goal.revision++;
    },
    (v) => {
      v.goal.id++;
    },
    (v) => {
      v.goal.scope = "camera";
    },
    (v) => {
      v.goal.status = "completed";
    },
    (v) => {
      v.shared.goal.revision--;
    },
    (v) => {
      v.goal.taskContract.revision++;
    },
    (v) => {
      v.description.frame = 0;
    },
    (v) => {
      v.image = null;
    },
  ]) {
    const value = input();
    edit(value);
    assert.equal(supervisionSnapshot(value), null);
  }
});

test("a new interpretation keeps old scene evidence but removes old query-specific facts", () => {
  const value = input();
  value.goal.taskContract.version++;
  const snapshot = supervisionSnapshot(value);
  assert.deepEqual(snapshot.taskContext.observations[0].facts, []);
  assert.equal(snapshot.taskContext.observations[0].contextMatched, false);
  assert.deepEqual(snapshot.taskContext.observations[0].sceneFacts, [
    "新闻标题",
  ]);
  assert.equal(snapshot.taskContext.observations[0].capturedAt, 80);
  assert.equal(value.shared.observations[1].contextMatched, true);
});

test("supervision keeps request/ASR timestamps and original capture separate from later state projection", () => {
  const value = input();
  value.shared.timeContext = require("../app/system-clock").decisionTime();
  value.shared.inputTiming = {
    clock: "process-monotonic-ms",
    speechStartAt: 1,
    recognitionFinalAt: 60,
  };
  value.goal.createdAt = 20;
  value.goal.updatedAt = 70;
  const out = supervisionSnapshot(value);
  assert.equal(out.goal.createdAt, 20);
  assert.equal(out.goal.updatedAt, 70);
  assert.deepEqual(out.taskContext.inputTiming, value.shared.inputTiming);
  assert.deepEqual(out.taskContext.timeContext, value.shared.timeContext);
  assert.equal(out.taskContext.snapshot.capturedAt, 90);
  assert.equal(out.taskContext.snapshot.stateAt, 110);
  assert.equal(
    out.taskContext.snapshot.clockSession,
    value.shared.timeContext.clockSession,
  );
  assert(Number.isFinite(out.taskContext.snapshot.stateWallTimeMs));
  value.shared.inputTiming.recognitionFinalAt = 900;
  assert.equal(out.taskContext.inputTiming.recognitionFinalAt, 60);
  delete value.description.capturedAt;
  assert.equal(
    supervisionSnapshot(value).taskContext.snapshot.capturedAt,
    undefined,
  );
});

test("supervision carries immutable native environment separate from screenshot timing", () => {
  const value = input();
  value.environment = {
    foreground: { pid: 10, name: "Safari", bundle: "safari" },
    page: { url: "https://example.test/search" },
    displayRevision: 1,
  };
  const snapshot = supervisionSnapshot(value);
  value.environment.page.url = "https://example.test/article";
  assert.equal(
    snapshot.taskContext.snapshot.environment.page.url,
    "https://example.test/search",
  );
  assert.equal(snapshot.taskContext.snapshot.capturedAt, 90);
});
