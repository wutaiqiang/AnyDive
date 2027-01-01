const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ExecutionRecovery,
  TaskSupervisor,
  contractContext,
} = require("../app/pilot/response-loops");
const { HarnessBus } = require("../app/harness/bus");
const { ScrollFeedback } = require("../app/pilot/scroll-feedback");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const token = { scope: "desktop", goalId: 1, revision: 1 };
const assessment = {
  outcome: "continue",
  evidence: "Only the beginning of the requested range is visible.",
  obligations: [
    {
      id: "range",
      description: "Summarize the entire requested range",
      state: "pending",
      evidence: "The ending boundary has not been collected.",
    },
  ],
  remaining: ["Collect the rest of the range before summarizing"],
  proposalDecisions: [],
};
const sample = (progressVersion = 2, frame = 5) => ({
  goal: { id: 1, scope: "desktop", revision: 1 },
  taskContract: { ...token, version: 1, progressVersion, outputVersion: 0 },
  frame,
  image: "current-frame",
  taskContext: {
    executionCycle: { steps: [{ status: "verified" }, { status: "verified" }] },
  },
});

test("current scoped advice returns only one recovery decision, not proof or unlimited retries", () => {
  const loop = new ExecutionRecovery({}, token);
  const contract = { ...token, version: 3 };
  const value = {
    ...assessment,
    version: 3,
    frame: 8,
    nextStep: {
      purpose: "Repair app activation",
      target: "native app focus",
      expectedResult: "Requested app becomes frontmost",
    },
  };
  loop.enter("grounding-unverified", { frame: 7 });
  assert(loop.plan());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  for (const change of [
    { frame: 6 },
    { frame: undefined },
    { frame: NaN },
    { version: 2 },
    { outcome: "complete" },
    { remaining: [] },
  ])
    assert.equal(loop.advice({ ...value, ...change }, contract), false);
  for (const change of [{ scope: "camera" }, { goalId: 2 }, { revision: 2 }])
    assert.equal(loop.advice(value, { ...contract, ...change }), false);
  assert(loop.advice(value, contract));
  assert.equal(loop.state.mode, "recovery");
  assert.equal(loop.state.progressKeys.length, 0);
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  loop.enter("step-not-achieved", { frame: 10 });
  assert.equal(loop.advice({ ...value, frame: 11 }, contract), false);
  assert.equal(loop.plan(), false);
  loop.progress("step:3", { frame: 12, evidence: "Named panel now visible" });
  loop.enter("grounding-unverified", { frame: 13 });
  assert(
    loop.advice({ ...value, frame: 14 }, contract),
    "real progress permits a later bounded recovery",
  );
});

test("recovery can join the latest urgent advice after an obsolete in-flight snapshot", async (t) => {
  const old = Promise.withResolvers(),
    latest = Promise.withResolvers();
  const frames = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: ({ frame }) => (frame === 5 ? old.promise : latest.promise),
    publish: (_, input) => {
      frames.push(input.frame);
      return true;
    },
  });
  t.after(() => loop.close());
  loop.observe(sample(2, 5));
  await tick();
  const current = sample(2, 8);
  current.urgent = true;
  current.taskContext.executionLoop = {
    mode: "recovery",
    incidents: [{ reason: "grounding-unverified", frame: 8 }],
  };
  loop.observe(current);
  let done = false;
  const joining = loop.waitForAdvice().then(() => {
    done = true;
  });
  old.resolve(assessment);
  await tick();
  assert.equal(
    done,
    false,
    "old advice must not hide the newer active request",
  );
  latest.resolve(assessment);
  await joining;
  assert.deepEqual(frames, [8], "superseded advice is not published");
});

test("cancellation releases recovery joining and prevents late advice publication", async () => {
  const pending = Promise.withResolvers();
  const loop = new TaskSupervisor({
    assess: () => pending.promise,
    publish: () => assert.fail("late advice"),
  });
  loop.observe(sample());
  await tick();
  const waiting = loop.waitForAdvice();
  loop.close();
  await waiting;
  pending.resolve(assessment);
  await tick();
});

test("joining old and new advice shares one deadline rather than refilling its wait budget", async (t) => {
  const old = Promise.withResolvers(),
    latest = Promise.withResolvers();
  const deadline = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  let waitBudgets = 0;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    if (ms !== 2500) return nativeTimeout(ms);
    waitBudgets++;
    return deadline.signal;
  });
  const loop = new TaskSupervisor({
    interval: 0,
    assess: ({ frame }) => (frame === 5 ? old.promise : latest.promise),
    publish: () => true,
  });
  t.after(() => loop.close());
  loop.observe(sample(2, 5));
  await tick();
  loop.observe(sample(4, 8));
  const waiting = loop.waitForAdvice();
  old.resolve(assessment);
  await tick();
  deadline.abort(new DOMException("Budget spent", "TimeoutError"));
  await waiting;
  assert.equal(waitBudgets, 1);
  assert(
    loop.running,
    "ending the join alone does not cancel independent ongoing supervision",
  );
  loop.close();
  latest.resolve(assessment);
  await tick();
});

test("recovery budgets belong to current progress, not screenshots or repeated guards", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  assert(loop.plan());
  loop.enter("grounding-unverified", { frame: 1 });
  assert(loop.plan());
  loop.enter("scroll-unverified", { frame: 2 });
  assert(loop.plan());
  loop.enter("grounding-unverified", { frame: 3 });
  assert.equal(loop.plan(), false);
  assert.equal(loop.progress("dispatch:1", {}), false);
  assert.equal(loop.plan(), false);
  assert(
    loop.progress("step:1", {
      evidence: "Named chat title is visible",
      frame: 4,
    }),
  );
  assert.equal(loop.context().mode, "working");
  loop.enter("step-not-achieved", { frame: 5 });
  assert.equal(loop.progress("step:1", { evidence: "Old proof" }), false);
  assert.equal(loop.context().mode, "recovery");
  // Same scoped epoch preserves its recovery budget; an admitted new turn
  // starts fresh, not a recaptured frame or an unrelated camera observer.
  assert.equal(new ExecutionRecovery(memory, token).state, loop.state);
  assert.equal(
    new ExecutionRecovery(memory, { ...token, revision: 2 }).context().mode,
    "working",
  );
});

test("handoff preserves unresolved methods and progress without certifying or finishing the task", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  loop.enter("grounding-unverified", {
    frame: 1,
    evidence: "No matching target",
  });
  loop.plan();
  loop.plan();
  assert.equal(loop.plan(), false);
  const incidents = structuredClone(loop.state.incidents);
  loop.handoff(4);
  assert.equal(loop.context().mode, "recovery");
  assert.equal(loop.context().handoffVersion, 1);
  assert.deepEqual(loop.state.incidents, incidents);
  assert.deepEqual(loop.state.progressKeys, []);
  assert.equal(loop.plan(), false);
  assert.equal(loop.handoff(5), false);
  assert.equal(loop.context().handoffVersion, 1);
});

test("same-fault recovery handoffs refresh slow supervision without treating every frame as a new request", async (t) => {
  const calls = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: async (input) => (calls.push(input), assessment),
    publish: () => true,
  });
  t.after(() => loop.close());
  const current = sample(0, 1);
  current.urgent = true;
  current.taskContext.executionCycle.steps = [];
  current.taskContext.executionLoop = {
    mode: "recovery",
    incidents: [{ reason: "grounding-unverified", frame: 1 }],
    handoffVersion: 0,
  };
  loop.observe(current);
  await tick();
  current.frame++;
  loop.observe(current);
  await tick();
  assert.equal(calls.length, 1);
  current.taskContext.executionLoop.handoffVersion = 1;
  loop.observe(current);
  await tick();
  assert.equal(calls.length, 2);
});

test("old pending review is historical after instruction/progress/output changes", () => {
  const review = {
    version: 2,
    progressVersion: 3,
    outputVersion: 0,
    remaining: ["Send the old sticker"],
  };
  const contract = { version: 2, progressVersion: 3, outputVersion: 0, review };
  assert.deepEqual(contractContext(contract).review, review);
  for (const key of ["version", "progressVersion", "outputVersion"]) {
    const projected = contractContext({
      ...contract,
      [key]: contract[key] + 1,
    });
    assert.equal(projected.review, undefined);
    assert(projected.previousReview.referenceOnly);
    assert.deepEqual(projected.previousReview.remaining, review.remaining);
  }
  assert.equal(
    contract.review,
    review,
    "projection never mutates the authority ledger",
  );
});

test("late slow advice becomes historical after newer progress/output without losing its route suggestion", () => {
  const advice = {
    ...assessment,
    version: 2,
    progressVersion: 3,
    outputVersion: 4,
    frame: 5,
    referenceOnly: true,
  };
  const contract = {
    version: 2,
    progressVersion: 3,
    outputVersion: 4,
    assessment: advice,
  };
  assert.deepEqual(contractContext(contract).assessment, advice);
  for (const key of ["version", "progressVersion", "outputVersion"]) {
    const projected = contractContext({
      ...contract,
      [key]: contract[key] + 1,
    });
    assert.equal(projected.assessment, undefined);
    assert(projected.previousAssessment.referenceOnly);
    assert.deepEqual(projected.previousAssessment.remaining, advice.remaining);
    assert.match(
      projected.previousAssessment.policy,
      /never redo a completed step/,
    );
  }
  assert.deepEqual(contract.assessment, advice);
});

test("native focus feedback resolves only the focus fault, not another failed prerequisite", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("focus-unavailable", { frame: 1 });
  loop.enter("grounding-unverified", { frame: 2 });
  assert(loop.resolved("focus-unavailable", { frame: 3 }));
  assert.equal(loop.context().mode, "recovery");
  assert.equal(loop.context().incidents.length, 1);
  assert.equal(loop.context().incidents[0].reason, "grounding-unverified");
});

test("normal progress triggers slow supervision concurrently and coalesces newer observations", async () => {
  const first = Promise.withResolvers();
  const calls = [],
    publications = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: async (input) => {
      calls.push(input);
      return calls.length === 1 ? first.promise : assessment;
    },
    publish: (value, input) => {
      publications.push(input.frame);
      return value;
    },
  });
  loop.observe(sample(0));
  assert.equal(
    calls.length,
    0,
    "no extra whole-task request for short hot-path work",
  );
  loop.observe(sample(2, 5));
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].purpose, "supervision");
  // The execution loop keeps moving while the slow model is pending.
  loop.observe(sample(4, 6));
  loop.observe(sample(6, 7));
  for (let frame = 8; frame < 30; frame++) loop.observe(sample(6, frame));
  assert.equal(calls.length, 1, "single flight, not one POST per frame");
  first.resolve(assessment);
  await tick();
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].taskContract.progressVersion, 6);
  assert.deepEqual(publications, [29]);
  loop.close();
});

test("initial decomposition starts concurrently once; unchanged frames do not restart the slow brain", async (t) => {
  const reply = Promise.withResolvers();
  const calls = [];
  const loop = new TaskSupervisor({
    assess: (input) => (calls.push(input), reply.promise),
    publish: () => true,
  });
  t.after(() => loop.close());
  const initial = { ...sample(0, 1), bootstrap: true };
  initial.taskContext.executionCycle.steps = [];
  loop.observe(initial);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].taskContract.progressVersion, 0);
  for (let frame = 2; frame <= 12; frame++) loop.observe({ ...initial, frame });
  assert.equal(loop.pending, null);
  reply.resolve(assessment);
  await tick();
  loop.observe({ ...initial, frame: 13 });
  await tick();
  assert.equal(calls.length, 1);
});

test("the latest pending supervision wakes after cooldown without another frame or input", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const calls = [];
  const loop = new TaskSupervisor({
    clock: () => Date.now(),
    assess: async (input) => {
      calls.push(input);
      return assessment;
    },
    publish: () => true,
  });
  t.after(() => loop.close());
  loop.observe(sample(2, 5));
  await tick();
  loop.observe(sample(4, 6));
  for (let frame = 7; frame <= 20; frame++) loop.observe(sample(4, frame));
  assert.equal(calls.length, 1);
  t.mock.timers.tick(3999);
  await tick();
  assert.equal(calls.length, 1);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].frame, 20, "uses the newest coalesced evidence");
  t.mock.timers.tick(20000);
  await tick();
  assert.equal(calls.length, 2, "no polling with an empty mailbox");
});

test("supervision cooldown is cancelled on source shutdown or close", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  for (const stop of ["source", "close"]) {
    const source = new AbortController();
    let calls = 0;
    const loop = new TaskSupervisor({
      signal: source.signal,
      clock: () => Date.now(),
      assess: async () => {
        calls++;
        return assessment;
      },
      publish: () => true,
    });
    t.after(() => loop.close());
    loop.observe(sample(2));
    await tick();
    loop.observe(sample(4));
    assert(loop.pending);
    if (stop === "source") source.abort();
    else loop.close();
    assert.equal(loop.pending, null);
    assert.equal(loop.timer, null);
    t.mock.timers.tick(20000);
    await tick();
    assert.equal(calls, 1);
  }
});

test("delivered output alone drives supervision; queued or interrupted speech does not", async (t) => {
  const calls = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: async (input) => {
      calls.push(input);
      return assessment;
    },
    publish: () => true,
  });
  t.after(() => loop.close());
  const input = sample(0);
  input.taskContext.executionCycle.steps = [];
  input.taskContract.outputs = [
    { id: 1, state: "queued" },
    { id: 2, state: "interrupted" },
  ];
  input.taskContract.outputVersion = 3;
  loop.observe(input);
  await tick();
  assert.equal(calls.length, 0);
  input.taskContract.outputs = [
    { id: 3, state: "delivered" },
    { id: 4, state: "delivered" },
  ];
  input.taskContract.outputVersion = 7;
  loop.observe(input);
  await tick();
  assert.equal(calls.length, 1);
  input.taskContract.outputs.push({ id: 5, state: "queued" });
  input.taskContract.outputVersion++;
  loop.observe(input);
  input.taskContract.outputs[2].state = "interrupted";
  input.taskContract.outputVersion++;
  loop.observe(input);
  await tick();
  assert.equal(calls.length, 1, "outputVersion is not proof of delivery");
  input.taskContract.outputs.push(
    { id: 6, state: "delivered" },
    { id: 7, state: "delivered" },
  );
  input.taskContract.outputVersion += 2;
  loop.observe(input);
  await tick();
  assert.equal(calls.length, 2);
});

test("new local feedback wakes supervision after normal progress without one request per error frame", async (t) => {
  const calls = [];
  const loop = new TaskSupervisor({
    assess: async (input) => {
      calls.push(input);
      return assessment;
    },
    publish: () => true,
  });
  t.after(() => loop.close());
  loop.observe(sample(2));
  await tick();
  const input = sample(2, 6);
  input.urgent = true;
  input.taskContext.executionLoop = {
    mode: "recovery",
    incidents: [{ reason: "step-not-achieved", frame: 6 }],
  };
  loop.observe(input);
  await tick();
  assert.equal(
    calls.length,
    2,
    "normal supervision does not disable later recovery advice",
  );
  for (let frame = 7; frame < 20; frame++) {
    input.frame = frame;
    input.taskContext.executionLoop.incidents[0].frame = frame;
    loop.observe(input);
  }
  await tick();
  assert.equal(calls.length, 2, "recapture is not a new fault");
});

test("slow supervision cannot publish after stop even when the provider ignores cancellation", async () => {
  const reply = Promise.withResolvers();
  const loop = new TaskSupervisor({
    assess: () => reply.promise,
    publish: () => assert.fail("Late slow result must not reach the task"),
  });
  loop.observe(sample());
  await tick();
  loop.close();
  reply.resolve(assessment);
  await tick();
  assert.equal(loop.pending, null);
});

test("supervision is advisory, revision-fenced, and does not require a blocking final review", () => {
  const bus = new HarnessBus();
  bus.beginGoal(
    "Summarize the range from the identified image to the latest message",
  );
  const current = bus.goalToken();
  bus.updateTaskContract({}, current);
  const snapshot = { ...bus.goalCurrent().taskContract, frame: 5 };
  assert.equal(
    bus.recordTaskAssessment(
      assessment,
      { ...snapshot, scope: "camera" },
      current,
    ),
    null,
  );
  const result = bus.recordTaskAssessment(assessment, snapshot, current);
  assert(result.referenceOnly);
  let goal = bus.goalCurrent();
  assert.equal(goal.status, "active");
  assert.equal(goal.taskContract.reviewRequired, undefined);
  assert.equal(goal.taskContract.review, undefined);
  assert.equal(goal.taskContract.version, snapshot.version);
  bus.resumeGoal({
    instruction: "Stop sending stickers; reply to the incoming message",
  });
  assert.equal(bus.recordTaskAssessment(assessment, snapshot, current), null);
  goal = bus.goalCurrent();
  assert.equal(goal.updates.at(-1).text, goal.latestInstruction);
  assert.equal(goal.updates.at(-1).revision, goal.revision);
});

test("a clarification correction updates the same goal and invalidates older interpretation", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Reply to the selected contact");
  const current = bus.goalToken();
  bus.updateTaskContract({}, current);
  const snapshot = { ...bus.goalCurrent().taskContract, frame: 5 };
  bus.recordGoalAnswer(
    {
      question: "Which reply?",
      userAnswer: "First remove the leftover draft; do not send it",
    },
    current,
  );
  assert.match(
    bus.goalCurrent().latestInstruction,
    /remove the leftover draft/,
  );
  assert.equal(bus.goalCurrent().revision, current.revision);
  assert.equal(bus.recordTaskAssessment(assessment, snapshot, current), null);
  assert.equal(
    bus.recordGoalAnswer(
      { question: "Old question", userAnswer: "yes" },
      { ...current, revision: 0 },
    ),
    null,
  );
});

test("background advice keeps its evidence age and cannot replace a newer assessment", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Read from this message to the latest reply");
  const current = bus.goalToken();
  bus.updateTaskContract({}, current);
  const old = { ...bus.goalCurrent().taskContract, frame: 5 };
  bus.setGoalPlan(
    { steps: [{ text: "range start", status: "verified" }] },
    current,
  );
  // Progress during inference is allowed: advice stays historical, not proof.
  const accepted = bus.recordTaskAssessment(assessment, old, current);
  assert.equal(accepted.progressVersion, 0);
  assert.equal(bus.goalCurrent().taskContract.progressVersion, 1);
  const fresh = { ...bus.goalCurrent().taskContract, frame: 7 };
  assert(bus.recordTaskAssessment(assessment, fresh, current));
  assert.equal(bus.recordTaskAssessment(assessment, old, current), null);
  assert.equal(bus.goalCurrent().taskContract.assessment.frame, 7);
});

test("delayed next-step advice cannot undo progress, consume queued work or survive a steer", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Collect the requested range, then summarize it");
  const current = bus.goalToken();
  bus.updateTaskContract({}, current);
  bus.queueGoal("Later, open a different app", current);
  const queue = bus.queuedGoals();
  const old = { ...bus.goalCurrent().taskContract, frame: 5 };
  const plan = {
    steps: [{ text: "First item collected", status: "verified" }],
  };
  bus.setGoalPlan(plan, current);
  const nextStep = {
    obligationId: "range",
    purpose: "Find the remaining boundary",
    target: "Current document",
    expectedResult: "The ending boundary is visible",
  };
  assert(bus.recordTaskAssessment({ ...assessment, nextStep }, old, current));
  const goal = bus.goalCurrent();
  assert.equal(goal.status, "active");
  assert.deepEqual(goal.plan.steps, plan.steps);
  assert.deepEqual(bus.queuedGoals(), queue);
  const state = require("../app/pilot/decision-state").decisionState(goal, {
    steps: [],
  });
  assert.equal(state.backgroundPlan.state, "historical");
  assert.equal(state.backgroundPlan.nextStep, undefined);
  bus.updateGoal("Only collect the second paragraph; do not summarize yet");
  assert.equal(
    bus.recordTaskAssessment({ ...assessment, nextStep }, old, current),
    null,
  );
  assert.deepEqual(bus.queuedGoals(), queue);
});

test("scroll recovery allows one different moderate probe without erasing uncertain evidence", () => {
  const feedback = new ScrollFeedback();
  feedback.result = "unknown";
  feedback.uncertain = 1;
  feedback.lastInput = "wheel";
  feedback.lastAttempt = {
    sentAt: 10,
    input: "wheel",
    x: 600,
    y: 300,
    dy: 420,
  };
  assert.equal(feedback.armRepair(9), false);
  assert(feedback.armRepair(20));
  assert(feedback.violation({ action: "scroll", x: 600, y: 300, dy: 400 }));
  assert(feedback.violation({ action: "scroll", x: 800, y: 600, dy: -400 }));
  assert(feedback.violation({ action: "scroll", x: 800, y: 600, dy: 900 }));
  const changed = { action: "scroll", x: 800, y: 600, dy: 400 };
  assert.equal(feedback.violation(changed), null);
  feedback.sent(changed, { x: 800, y: 600 });
  assert.equal(feedback.uncertain, 1);
  assert(feedback.violation(changed), "pending dispatch cannot be overwritten");
  feedback.pending = null;
  feedback.result = "unknown";
  assert.equal(
    feedback.armRepair(30),
    false,
    "not an unlimited new coordinate allowance",
  );
});

test("24 repeated decisions and handoffs retain the same exclusion and do not replenish retries", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const steps = [{ action: "switch", text: "WeChat" }];
  loop.enter("input-method", { frame: 1, evidence: "Foreground unchanged" });
  loop.reject(steps, { frame: 1, evidence: "Foreground unchanged" });
  loop.plan();
  loop.plan();
  for (let frame = 2; frame <= 25; frame++) {
    loop.reject(steps, { frame, evidence: "Foreground unchanged" });
    loop.enter("input-method", { frame });
    loop.handoff(frame);
    assert.equal(loop.plan(), false);
    assert(loop.excluded([{ action: "inspect" }, ...steps]));
    assert.equal(
      loop.advice(
        { ...assessment, frame, version: 1 },
        { ...token, version: 1 },
      ),
      false,
    );
  }
  assert.equal(loop.state.methods.length, 1);
  assert.equal(loop.state.methods[0].rejections, 25);
  assert.equal(loop.context().handoffVersion, 1);
  const resumed = new ExecutionRecovery(memory, token);
  assert(resumed.excluded(steps));
  assert.equal(resumed.plan(), false);
});

test("recovery selects a different native interface once without manufacturing external effects", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("input-method", { frame: 1 });
  loop.reject([{ action: "switch", text: "WeChat" }], { frame: 1 });
  assert.equal(loop.route({ focus: true }), 'focus "WeChat"');
  loop.handoff(2);
  assert.equal(loop.route({ focus: true }), null);
  loop.reject([{ action: "focus", text: "WeChat" }], { frame: 2 });
  assert.equal(loop.route({ focus: true, switchApp: true }), null);
  assert.equal(loop.context().excludedMethods.length, 2);
  loop.enter("step-evidence", { frame: 3, pendingEffect: true });
  assert.equal(loop.route({ focus: true, app: "Safari" }), null);
});

test("native app visits release only preparation exclusions, not unknown submission methods", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.observeForeground("Safari");
  loop.enter("input-method", { frame: 1 });
  const prep = [{ action: "switch", text: "WeChat" }];
  const send = [{ action: "press", text: "enter" }];
  loop.reject(prep, { frame: 1 });
  loop.reject(send, { frame: 2 });
  loop.handoff(3);
  assert.equal(loop.observeForeground("Safari"), false);
  assert(loop.excluded(prep));
  assert(loop.observeForeground("WeChat"));
  assert.equal(loop.excluded(prep), undefined);
  assert(loop.excluded(send));
  loop.admittedUpdate();
  assert(loop.excluded(send), "an answer is not delivery evidence");
});

test("bound scene changes inform supervision but do not buy another decision or clear a failed method", () => {
  const loop = new ExecutionRecovery({}, token);
  const row = {
    source: "screen",
    imageMatched: true,
    contextMatched: true,
    frameHash: "before",
    frame: 1,
    sceneFacts: ["List page"],
  };
  loop.observeScene(row);
  loop.enter("input-method", { frame: 1 });
  const click = [{ action: "click", x: 200, y: 300 }];
  loop.reject(click, { frame: 1 });
  loop.plan();
  loop.plan();
  loop.handoff(2);
  assert.equal(loop.observeScene({ ...row, frame: 2 }), false);
  assert.equal(
    loop.observeScene({ ...row, frameHash: "cursor-only", frame: 2 }),
    false,
  );
  assert.equal(
    loop.observeScene({
      ...row,
      imageMatched: false,
      sceneFacts: ["Article page"],
      frameHash: "new",
    }),
    false,
  );
  assert.equal(loop.plan(), false);
  assert.equal(
    loop.observeScene({
      ...row,
      sceneFacts: ["Article page"],
      frameHash: "new",
      frame: 3,
    }),
    false,
  );
  assert.equal(loop.plan(), false);
  assert(loop.excluded(click));
});

test("a focus repair never certifies progress by activating the already frontmost app", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("input-method", { frame: 1 });
  loop.reject([{ action: "switch", text: "WeChat" }], { frame: 1 });
  assert.equal(loop.route({ focus: true, app: "WeChat" }), null);
  loop.reject([{ action: "click", x: 200, y: 200 }], { frame: 2 });
  assert.equal(loop.route({ focus: true, app: "WeChat" }), null);
});

test("one definite failed attempt permits one corrected retry across handoff; the second requires a different method", () => {
  const memory = {};
  let loop = new ExecutionRecovery(memory, token);
  const steps = [{ action: "activate", text: "button:Search" }];
  assert(
    loop.failed(steps, {
      frame: 1,
      attempt: "a",
      evidence: "No input dispatched",
      retryable: true,
    }),
  );
  loop.handoff(2);
  loop = new ExecutionRecovery(memory, token);
  assert.equal(loop.excluded(steps), undefined);
  assert(loop.retry(steps));
  assert.equal(loop.retry(steps), false);
  assert.equal(
    loop.failed(steps, {
      frame: 2,
      attempt: "a",
      evidence: "Same receipt",
      retryable: true,
    }),
    false,
  );
  assert.equal(loop.state.attempts[0].failures, 1);
  assert.equal(
    loop.failed(steps, {
      frame: 3,
      attempt: "b",
      evidence: "Still unsupported",
      retryable: true,
    }),
    false,
  );
  loop.handoff(4);
  loop.admittedUpdate();
  assert(loop.excluded([{ action: "inspect" }, ...steps]));
  assert.equal(loop.retry(steps), false);
  assert.equal(loop.state.attempts[0].failures, 2);
  assert.equal(
    loop.excluded([{ action: "hotkey", text: "meta+f" }]),
    undefined,
  );
});

test("semantic target groups coordinate changes; unrelated progress does not reset another obstacle", () => {
  const loop = new ExecutionRecovery({}, token);
  const a = [{ action: "click", x: 100, y: 100 }];
  a.target = "Named search control";
  const b = [{ action: "click", x: 300, y: 400 }];
  b.target = a.target;
  loop.failed(a, {
    frame: 1,
    attempt: "a",
    target: a.target,
    evidence: "missed",
    retryable: true,
  });
  assert(loop.retry(b));
  loop.failed(b, {
    frame: 2,
    attempt: "b",
    target: b.target,
    evidence: "missed again",
    retryable: true,
  });
  loop.progress("other", {
    frame: 3,
    evidence: "Independent draft complete",
    steps: [{ action: "type", text: "draft" }],
  });
  assert(loop.excluded(a));
  loop.observeForeground("Browser");
  loop.observeForeground("Notes");
  assert(loop.excluded(a));
});

test("transient pre-dispatch failures let the model choose two retries, with a cross-handoff cap", () => {
  const memory = {};
  const steps = [{ action: "activate", text: "button:Search" }];
  let loop = new ExecutionRecovery(memory, token);
  for (let n = 1; n <= 3; n++) {
    assert.equal(
      loop.failed(steps, {
        frame: n,
        attempt: `attempt:${n}`,
        evidence: "Control changed before input",
        retryable: true,
        failureKind: "stale-target",
      }),
      n < 3,
    );
    loop.handoff(n);
    loop = new ExecutionRecovery(memory, token);
    assert.equal(loop.retry(steps), n < 3);
    assert.equal(
      loop.retry(steps),
      false,
      "one failure cannot grant two dispatched retries",
    );
  }
  assert(loop.excluded(steps));
  assert.equal(loop.context().methodAttempts[0].attemptLimit, 3);
  assert.equal(loop.context().methodAttempts[0].retriesRemaining, 0);
  assert.equal(
    loop.excluded([{ action: "hotkey", text: "meta+f" }]),
    undefined,
  );
});

test("unsupported and ambiguous interfaces switch routes immediately; unknown effects grant no retries", () => {
  for (const failureKind of [
    "unavailable",
    "ambiguous",
    "invalid",
    "unknown",
  ]) {
    const loop = new ExecutionRecovery({}, token);
    const steps = [{ action: "activate", text: "button:Send" }];
    assert.equal(
      loop.failed(steps, {
        frame: 1,
        attempt: "first",
        evidence: "Adapter result",
        retryable: true,
        failureKind,
      }),
      false,
    );
    assert.equal(loop.retry(steps), false);
    if (failureKind === "unknown") assert.deepEqual(loop.state.attempts, []);
    else assert(loop.excluded(steps));
    assert.equal(
      loop.state.mode,
      failureKind === "unknown" ? "working" : "recovery",
    );
  }
});

test("verified relevant focus repair permits a fourth attempt, never resets failures or grants a fifth", () => {
  const memory = {},
    steps = [{ action: "activate", text: "button:Search" }];
  let loop = new ExecutionRecovery(memory, token);
  loop.observeForeground("Browser");
  loop.observeSurface({ app: "Browser", page: "https://example.test" });
  for (let n = 1; n <= 3; n++) {
    loop.failed(steps, {
      frame: n,
      attempt: String(n),
      evidence: "Foreground changed before dispatch",
      retryable: true,
      failureKind: "stale-context",
    });
    if (n < 3) assert(loop.retry(steps));
  }
  assert(loop.excluded(steps));
  loop.progress("wrong-app", {
    frame: 4,
    evidence: "Notes focused",
    steps: [{ action: "focus", text: "Notes" }],
  });
  assert(loop.excluded(steps));
  loop.progress("correct-app", {
    frame: 5,
    evidence: "Browser focused",
    steps: [{ action: "focus", text: "Browser" }],
  });
  assert.equal(loop.excluded(steps), undefined);
  loop = new ExecutionRecovery(memory, token);
  assert(loop.retry(steps));
  loop.failed(steps, {
    frame: 6,
    attempt: "4",
    evidence: "Still no input",
    retryable: true,
    failureKind: "stale-context",
  });
  loop.progress("focus-again", {
    frame: 7,
    evidence: "Browser focused",
    steps: [{ action: "focus", text: "Browser" }],
  });
  loop.handoff(8);
  loop.admittedUpdate();
  assert(loop.excluded(steps));
  assert.equal(loop.retry(steps), false);
  assert.equal(loop.state.attempts[0].failures, 4);
});

test("a newer asynchronous scene is retained without refilling main planning", () => {
  const loop = new ExecutionRecovery({}, token, { clock: () => 200 });
  const click = [{ action: "click", x: 300, y: 300 }];
  loop.enter("input-method", { frame: 1 });
  loop.reject(click, { frame: 1 });
  loop.plan();
  loop.plan();
  const row = {
    source: "screen",
    contextMatched: true,
    imageMatched: false,
    capturedAt: 101,
    frameHash: "different-from-attached-image",
    sceneFacts: ["New panel visible"],
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
  };
  assert.equal(loop.wakeObservation({ ...row, capturedAt: 99 }, 100), false);
  assert.equal(loop.wakeObservation({ ...row, goals: [] }, 100), false);
  assert.equal(loop.wakeObservation(row, 100), false);
  assert.equal(loop.state.scene.hash, row.frameHash);
  assert.equal(loop.plan(), false);
  assert(loop.excluded(click));
  assert.equal(loop.wakeObservation(row, 100), false);
});

test("failed methods are scoped to the measured surface, not arbitrary screenshot hashes", () => {
  const loop = new ExecutionRecovery({}, token);
  const click = [{ action: "click", x: 100, y: 200 }];
  loop.observeSurface({
    app: "Browser",
    page: "https://example.test/one",
    display: 1,
  });
  loop.reject(click, { frame: 1 });
  assert(loop.excluded(click));
  loop.observeSurface({
    app: "Browser",
    page: "https://example.test/two",
    display: 1,
  });
  assert.equal(loop.excluded(click), undefined);
  loop.observeSurface({
    app: "Browser",
    page: "https://example.test/one",
    display: 1,
  });
  assert(
    loop.excluded(click),
    "visiting another app/page does not erase unresolved history",
  );
  loop.progress("new-page", {
    frame: 4,
    evidence: "Independent eye verified destination",
    newSurface: true,
  });
  assert(
    loop.excluded(click),
    "a verified page arrival alone cannot erase a failed method on this same measured page",
  );
});

test("a second distinct slow route wakes recovery without refilling failed inputs", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const contract = {
    ...token,
    version: 2,
    progressVersion: 3,
    outputVersion: 0,
  };
  const advice = (strategy, purpose = strategy, frame = 10) => ({
    ...assessment,
    version: 2,
    progressVersion: 3,
    outputVersion: 0,
    frame,
    nextStep: {
      obligationId: "range",
      strategy,
      purpose,
      target: "Current browser article",
      expectedResult: "Next article visible",
    },
  });
  const failed = [{ action: "click", x: 200, y: 300 }];
  loop.failed(failed, {
    frame: 4,
    attempt: "step:1",
    evidence: "Wrong panel opened",
    retryable: false,
  });
  loop.plan();
  loop.plan();
  assert(loop.advice(advice("pointer"), contract));
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  assert.equal(
    loop.advice(
      advice("pointer", "Same route phrased differently", 11),
      contract,
    ),
    false,
  );
  assert(
    loop.advice(
      advice("keyboard-find", "Find title without coordinates", 12),
      contract,
    ),
  );
  assert(loop.plan());
  assert(loop.excluded(failed));
  assert.equal(loop.state.attempts[0].failures, 1);
  assert.equal(loop.state.progressKeys.length, 0);
  const resumed = new ExecutionRecovery(memory, token);
  assert.equal(
    resumed.advice(advice("keyboard-find", "Paraphrase", 13), contract),
    false,
  );
  assert.equal(
    resumed.advice(advice("structured-ui", "Read control", 3), contract),
    false,
  );
});

test("advice route diversity is bounded even when a model changes words and targets", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("input-method", { frame: 1 });
  let accepted = 0;
  for (let n = 0; n < 30; n++) {
    accepted += Number(
      loop.advice(
        {
          ...assessment,
          version: 1,
          frame: n + 2,
          nextStep: {
            purpose: `proposal ${n}`,
            target: `target ${n}`,
            expectedResult: "Panel opens",
          },
        },
        { ...token, version: 1 },
      ),
    );
    loop.handoff(n + 2);
  }
  assert.equal(
    accepted,
    1,
    "untyped paraphrases share one route, not four different routes",
  );
  assert.equal(loop.state.progressKeys.length, 0);
});

test("one obstacle retains its evidence watermark and exclusions through diagnosis, not idle timers", () => {
  let now = 100;
  const memory = {};
  let loop = new ExecutionRecovery(memory, token, { clock: () => now });
  loop.enter("input-method", { frame: 1 });
  const blocked = [{ action: "press", text: "enter" }];
  loop.reject(blocked, { frame: 1 });
  loop.plan();
  loop.plan();
  now = 5000;
  loop.handoff(9);
  loop = new ExecutionRecovery(memory, token, { clock: () => now });
  assert.equal(loop.state.evidenceAfter, 100);
  assert.equal(
    loop.wakeObservation(
      {
        source: "screen",
        contextMatched: true,
        capturedAt: 101,
        frameHash: "new-scene",
        sceneFacts: ["Find panel visible"],
        goals: [
          { id: token.goalId, scope: token.scope, revision: token.revision },
        ],
      },
      loop.state.evidenceAfter,
    ),
    false,
  );
  assert.equal(loop.plan(), false);
  assert(loop.fallbackDecision());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  assert.equal(loop.fallbackDecision(), false);
  assert(loop.excluded(blocked));
});

test("unavailable diagnosis cannot swallow one fresh decision or refill failed inputs", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const failed = [{ action: "click", x: 500, y: 500 }];
  assert.equal(loop.fallbackDecision(), false);
  loop.enter("input-method", { frame: 1 });
  loop.reject(failed, { frame: 1 });
  loop.plan();
  loop.plan();
  assert(loop.fallbackDecision());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  assert(loop.excluded(failed));
  const resumed = new ExecutionRecovery(memory, token);
  assert.equal(resumed.fallbackDecision(), false);
  assert(resumed.excluded(failed));
});

test("an admitted owner resume permits one decision without refunding attempts or format repair", () => {
  let now = 100;
  const memory = {};
  const loop = new ExecutionRecovery(memory, token, { clock: () => now });
  const failed = [{ action: "click", x: 500, y: 500 }];
  loop.enter("input-method", { frame: 15, evidence: "Article did not open" });
  loop.reject(failed, { frame: 15 });
  loop.plan();
  loop.plan();
  loop.fallbackDecision();
  loop.plan();
  loop.formatRetry();
  loop.state.adviceRoutes.push({ key: "already-tried-route" });
  now = 24100;
  const before = structuredClone(loop.state);
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true, clock: () => now },
  );
  assert.equal(resumed.context().fallbackDecisionUsed, true);
  assert.equal(resumed.plan(), true);
  assert.equal(resumed.state.admission.reason, "owner-resume-inspection");
  assert.equal(resumed.plan(), false);
  assert.equal(resumed.fallbackDecision(), false);
  assert(resumed.excluded(failed));
  for (const key of [
    "rounds",
    "methods",
    "attempts",
    "adviceRoutes",
    "progressKeys",
  ])
    assert.deepEqual(resumed.state[key], before[key]);
  assert.equal(resumed.canCorrectFormat(), false);
  now += 13000;
  const restored = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true, clock: () => now },
  );
  assert.equal(restored.plan(), false, "same revision cannot renew a decision");
});

test("owner resume after format handoff admits one decision without refunding the protocol episode", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const failed = [{ action: "click", x: 500, y: 500 }];
  loop.enter("step-evidence-exhausted", { frame: 10, pendingEffect: true });
  loop.reject(failed, { frame: 10 });
  assert(loop.formatRetry());
  loop.consumeFormatRetry();
  loop.handoffFormat(12, "Only expect; missing an executable action");
  assert.equal(loop.plan(), false);
  assert.equal(loop.continuePlanning("dispatch-failed"), false);
  const protocol = structuredClone(loop.protocol);
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(resumed.plan(), true);
  assert.equal(resumed.state.admission.reason, "owner-resume-inspection");
  assert.equal(resumed.plan(), false);
  assert.equal(resumed.canCorrectFormat(), false);
  assert.equal(resumed.consumeFormatRetry(), false);
  assert.deepEqual(resumed.protocol, protocol);
  assert(resumed.excluded(failed));
  const restored = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(
    restored.plan(),
    false,
    "same revision cannot refill the decision",
  );
  assert(
    restored.fallbackDecision(),
    "one diagnosis decision, not renewed format credit",
  );
  assert.equal(restored.canCorrectFormat(), false);
});

test("owner resume after format handoff does not answer a pending user choice", () => {
  const memory = {
    questionMemory: { ...token, rows: [{ state: "unanswered" }] },
  };
  const loop = new ExecutionRecovery(memory, token);
  loop.formatRetry();
  loop.handoffFormat(12, "Missing action");
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(resumed.plan(), false);
  assert.equal(resumed.canCorrectFormat(), false);
  assert.equal(resumed.protocol.awaitingFrame, 12);
});

test("a valid later protocol retires only the format latch, not progress or unknown effects", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const unknown = [{ action: "press", text: "enter" }];
  loop.enter("step-evidence-exhausted", { frame: 10, pendingEffect: true });
  loop.reject(unknown, { frame: 10 });
  loop.formatRetry();
  loop.consumeFormatRetry();
  loop.handoffFormat(12, "Bad metadata order");
  loop.fallbackDecision();
  loop.plan();
  assert.equal(
    loop.acceptedFormat(11),
    false,
    "old proposals cannot clear a newer fault",
  );
  assert.equal(loop.protocol.awaitingFrame, 12);
  assert.equal(loop.acceptedFormat(13), true);
  assert.equal(loop.protocol.awaitingFrame, undefined);
  assert.equal(
    loop.canCorrectFormat(),
    false,
    "not a new formatting allowance",
  );
  assert.equal(loop.plan(), false, "parsing is not progress or a new decision");
  assert.equal(loop.fallbackDecision(), false);
  assert(loop.excluded(unknown));
  assert(loop.state.incidents.some((r) => r.pendingEffect));
  assert.deepEqual(loop.state.progressKeys, []);
  loop.failed([{ action: "click", x: 500, y: 555 }], {
    frame: 14,
    attempt: "step:2",
    evidence: "Requested page not reached",
    retryable: false,
  });
  assert(
    loop.plan(),
    "a new settled execution failure can choose an alternative",
  );
  assert.equal(loop.state.admission.reason, "settled-method-failure");
  assert.equal(loop.plan(), false);
  loop.failed([{ action: "click", x: 500, y: 555 }], {
    frame: 15,
    attempt: "step:2",
    evidence: "Duplicate failure",
    retryable: false,
  });
  assert.equal(
    loop.plan(),
    false,
    "duplicate receipts cannot keep scheduling work",
  );
  loop.handoffFormat(16, "Another malformed proposal");
  assert.equal(loop.acceptedFormat(13), false);
  assert.equal(loop.protocol.awaitingFrame, 16);
});

test("recovery joins one already-started supervision request, not a rolling queue", async (t) => {
  const first = Promise.withResolvers(),
    later = Promise.withResolvers();
  const frames = [];
  const supervisor = new TaskSupervisor({
    interval: 0,
    assess: ({ frame }) => (frame === 5 ? first.promise : later.promise),
    publish: (_, input) => {
      frames.push(input.frame);
      return true;
    },
  });
  t.after(() => supervisor.close());
  supervisor.observe(sample(2, 5));
  await tick();
  supervisor.observe(sample(4, 6));
  let settled = false;
  const joined = supervisor.waitForCurrentAdvice().then(() => {
    settled = true;
  });
  await tick();
  assert.equal(settled, false);
  first.resolve(assessment);
  await joined;
  assert.deepEqual(frames, [], "joining the old request does not publish it");
  assert(supervisor.running, "the later request remains independent");
  supervisor.close();
  later.resolve(assessment);
  await tick();
  assert.deepEqual(frames, [], "cancelled late advice cannot publish");
});

test("continue is not an answer to a pending scoped recipient choice", () => {
  const memory = {
    questionMemory: { ...token, rows: [{ state: "unanswered" }] },
  };
  const loop = new ExecutionRecovery(memory, token);
  loop.enter("pending-choice", { frame: 1 });
  loop.plan();
  loop.plan();
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(resumed.plan(), false);
  memory.questionMemory.rows[0].state = "answered";
  const answered = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true },
  );
  assert(answered.plan());
  assert.equal(answered.plan(), false);
});

test("joining current supervision keeps its original timeout and rejects late publication", async (t) => {
  const deadline = new AbortController(),
    pending = Promise.withResolvers();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  let budgets = 0;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    if (ms !== 12000) return nativeTimeout(ms);
    budgets++;
    return deadline.signal;
  });
  const supervisor = new TaskSupervisor({
    assess: () => pending.promise,
    publish: () => assert.fail("timed out advice cannot publish"),
  });
  t.after(() => supervisor.close());
  supervisor.observe(sample());
  await tick();
  const joined = supervisor.waitForCurrentAdvice();
  deadline.abort(new DOMException("Expired", "TimeoutError"));
  assert.equal((await joined).state, "unavailable");
  assert.equal(budgets, 1, "joining never starts a new model deadline");
  pending.resolve(assessment);
  await tick();
});

test("one diagnosis decision survives worker replacement and owner resume", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  loop.enter("input-method", { frame: 1 });
  loop.plan();
  loop.plan();
  assert(loop.fallbackDecision());
  assert(loop.plan());
  const restored = new ExecutionRecovery(memory, token);
  assert.equal(restored.fallbackDecision(), false);
  assert.equal(restored.plan(), false);
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true },
  );
  assert(resumed.plan());
  assert.equal(resumed.fallbackDecision(), false);
  assert.equal(resumed.plan(), false);
});

test("a transient review failure gets one fast advisory retry, not refunded action budgets", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  loop.enter("grounding-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  loop.formatRetry();
  const timeout = new DOMException("deadline", "TimeoutError");
  assert.equal(loop.retryReview(Error("bad credentials")), false);
  assert(loop.retryReview(timeout));
  assert.equal(loop.plan(), false);
  assert.equal(loop.canCorrectFormat(), false);
  loop.observeSurface({ app: "Safari" });
  loop.observeSurface({ app: "WeChat" });
  loop.handoff(2);
  assert.equal(
    new ExecutionRecovery(memory, token).retryReview(timeout),
    false,
  );
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true },
  );
  assert(resumed.retryReview(timeout));
  assert.equal(
    resumed.plan(),
    true,
    "owner update, not review retry, admits this decision",
  );
  assert.equal(resumed.plan(), false);
});

test("format repair renews only after a verified milestone, never app churn or continuation", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  assert(loop.formatRetry());
  loop.handoffFormat(2, "Missing text quotes; no input dispatched");
  assert.equal(loop.plan(), false);
  assert(loop.fallbackDecision());
  assert(loop.plan());
  assert.equal(loop.canCorrectFormat(), false);
  loop.progress("focus:3", {
    frame: 3,
    evidence: "Safari frontmost",
    steps: [{ action: "focus", text: "Safari" }],
  });
  assert.equal(loop.canCorrectFormat(), false);
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 3 },
    { resume: true },
  );
  assert.equal(resumed.canCorrectFormat(), false);
  resumed.progress("material:article-1", {
    frame: 5,
    evidence: "A new requested article and its URL are saved",
  });
  assert(resumed.formatRetry());
  assert.equal(
    resumed.protocol.corrections,
    2,
    "cumulative telemetry is retained",
  );
  assert.equal(resumed.protocol.episodeCorrections, 1);
});

test("verified preparation of an admitted route advances once without replenishing failed methods", () => {
  let now = 100;
  const loop = new ExecutionRecovery({}, token, { clock: () => now });
  loop.enter("grounding-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  const contract = { ...token, version: 1 };
  const advice = {
    ...assessment,
    version: 1,
    frame: 2,
    nextStep: {
      obligationId: "range",
      strategy: "focus",
      purpose: "Bring ChatApp forward",
      target: "ChatApp",
      expectedResult: "ChatApp is frontmost",
    },
  };
  assert(loop.advice(advice, contract));
  assert(loop.plan());
  const steps = [{ action: "focus", text: "ChatApp" }];
  const key = loop.proposed(steps, 3);
  loop.dispatched(steps, { completed: 1 }, 3, key);
  assert.equal(loop.plan(), false, "dispatch alone cannot buy continuation");
  now += 1500;
  loop.progress("step:focus", {
    frame: 4,
    dispatchedFrame: 3,
    evidence: "Native foreground confirms ChatApp",
    steps,
  });
  assert(loop.plan());
  assert.equal(loop.context().admission.reason, "verified-preparation");
  loop.progress("duplicate-focus", {
    frame: 5,
    dispatchedFrame: 3,
    evidence: "Same foreground",
    steps,
  });
  assert.equal(
    loop.plan(),
    false,
    "another receipt for the same preparation cannot loop",
  );
  assert.equal(loop.advice({ ...advice, frame: 6 }, contract), false);
});

test("structured suggestion followed by pointer input is not recorded as an attempted structured route", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("grounding-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  const contract = { ...token, version: 1 };
  const advice = {
    ...assessment,
    version: 1,
    frame: 2,
    nextStep: {
      obligationId: "range",
      strategy: "structured-ui",
      purpose: "Use the composer control",
      target: "ChatApp composer",
      expectedResult: "Composer focused",
    },
  };
  assert(loop.advice(advice, contract));
  assert(loop.plan());
  const pointer = [{ action: "click", x: 500, y: 500 }];
  const key = loop.proposed(pointer, 3);
  loop.dispatched(pointer, { completed: 0 }, 3, key);
  assert.deepEqual(loop.context().attemptedAdvice, []);
  assert.equal(loop.context().admittedAdvice[0].proposalMismatch, true);
  assert(loop.advice({ ...advice, frame: 4 }, contract));
  assert(loop.plan());
  const structured = [{ action: "focus_next", text: "textfield:Composer" }];
  const corrected = loop.proposed(structured, 5);
  loop.dispatched(structured, { completed: 1 }, 5, corrected);
  assert.equal(loop.context().attemptedAdvice[0].strategy, "structured-ui");
  assert.equal(loop.advice({ ...advice, frame: 6 }, contract), false);
  assert.equal(loop.state.adviceRoutes.length, 1);
});

test("a repeatedly diverging proposal can readmit the untried route only once", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("grounding-unverified", { frame: 1 });
  const contract = { ...token, version: 1 };
  const advice = {
    ...assessment,
    version: 1,
    frame: 2,
    nextStep: {
      strategy: "structured-ui",
      purpose: "Use controls",
      target: "ChatApp",
      expectedResult: "Input focused",
    },
  };
  assert(loop.advice(advice, contract));
  loop.proposed([{ action: "click", x: 10, y: 10 }], 3);
  assert(loop.advice({ ...advice, frame: 4 }, contract));
  loop.proposed([{ action: "click", x: 20, y: 20 }], 5);
  assert.equal(loop.advice({ ...advice, frame: 6 }, contract), false);
});

test("fast review fallback consumes freshest same-goal snapshot and stops after its own failure", async (t) => {
  const pending = Promise.withResolvers();
  const calls = [],
    published = [];
  const loop = new ExecutionRecovery({}, token);
  loop.enter("grounding-unverified", { frame: 1 });
  const supervisor = new TaskSupervisor({
    interval: 0,
    retryFast: (e) => loop.retryReview(e),
    assess: (input) => {
      calls.push(input);
      if (input.fastRecovery)
        throw new DOMException("fast failed", "TimeoutError");
      return pending.promise;
    },
    publish: (value) => {
      published.push(value);
      return true;
    },
  });
  t.after(() => supervisor.close());
  supervisor.observe(sample(2, 5));
  await tick();
  supervisor.observe(sample(4, 6));
  const joined = supervisor.waitForCurrentAdvice();
  pending.reject(new DOMException("slow failed", "TimeoutError"));
  assert.equal((await joined).state, "unavailable");
  assert.deepEqual(
    calls.map((r) => [r.frame, !!r.fastRecovery]),
    [
      [5, false],
      [6, true],
    ],
  );
  assert.deepEqual(published, []);
  assert.equal(supervisor.pending, null);
  assert.equal(
    loop.retryReview(new DOMException("again", "TimeoutError")),
    false,
  );
});

test("new retained results wake slow supervision once without waiting for two GUI milestones", async (t) => {
  const seen = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: async (input) => (
      seen.push(input.taskContract.materialVersion),
      assessment
    ),
    publish: () => true,
  });
  t.after(() => loop.close());
  const first = sample(0, 1);
  first.bootstrap = true;
  first.taskContext.executionCycle.steps = [];
  first.taskContract.materialVersion = 0;
  loop.observe(first);
  await loop.waitForAdvice();
  const collected = structuredClone(first);
  collected.frame = 2;
  collected.taskContract.materialVersion = 1;
  collected.taskContext.taskMaterials = {
    version: 1,
    total: 1,
    items: [{ key: "source", value: "retained data" }],
  };
  loop.observe(collected);
  await loop.waitForAdvice();
  loop.observe({ ...collected, frame: 3 });
  await tick();
  assert.deepEqual(seen, [0, 1]);
  assert.equal(
    loop.lastProgress,
    0,
    "source data is not a verified GUI action",
  );
});

test("format repair cannot refund business rounds or reset through handoff, unrelated actions or worker/continue", () => {
  const memory = {};
  const first = new ExecutionRecovery(memory, token);
  first.enter("method-failed", { frame: 1, evidence: "No new result" });
  assert(first.plan());
  assert(first.plan());
  assert.equal(first.plan(), false);
  const rounds = first.state.rounds;
  assert(first.formatRetry());
  assert.equal(first.state.rounds, rounds);
  assert(first.consumeFormatRetry());
  assert.equal(first.consumeFormatRetry(), false);
  first.handoff(2);
  assert.equal(first.canCorrectFormat(), false);
  first.progress("unrelated", {
    frame: 3,
    evidence: "Safari is frontmost",
    steps: [{ action: "focus", text: "Safari" }],
  });
  assert.equal(first.canCorrectFormat(), false);
  const restored = new ExecutionRecovery(memory, { ...token, revision: 2 });
  assert.equal(restored.context().formatCorrections, 1);
  assert.equal(restored.formatRetry(), false);
  assert.equal(
    restored.consumeFormatRetry(),
    false,
    "restart cannot replay an old correction turn",
  );
  assert(
    new ExecutionRecovery(memory, { ...token, goalId: 2 }).canCorrectFormat(),
  );
});

test("Safari and WeChat foreground/page churn plus verified preparation never refill an exhausted obstacle", () => {
  const memory = {},
    loop = new ExecutionRecovery(memory, token);
  loop.enter("input-method", {
    frame: 1,
    evidence: "No eligible item collected",
  });
  loop.plan();
  loop.plan();
  const watermark = loop.state.evidenceAfter;
  for (let frame = 2; frame < 32; frame++) {
    const app = frame % 2 ? "Safari" : "WeChat";
    loop.observeForeground(app);
    loop.observeSurface({
      app,
      page: app === "Safari" ? "https://example.test/news" : "",
      display: 1,
    });
    loop.progress("foreground:" + frame, {
      frame,
      evidence: app + " is frontmost",
      steps: [{ action: "switch", text: app }],
    });
    loop.progress("navigation:" + frame, {
      frame,
      evidence: "Page reopened",
      newSurface: true,
    });
    assert.equal(
      loop.plan(),
      false,
      "window/page transitions cannot buy an API call",
    );
    assert.equal(loop.state.evidenceAfter, watermark);
  }
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(
    resumed.plan(),
    true,
    "owner continue admits one decision without treating app churn as progress",
  );
  assert.equal(resumed.plan(), false);
  resumed.progress("material:qualified-news", {
    frame: 33,
    evidence: "New eligible article and full URL retained",
  });
  assert(resumed.plan(), "accepted task result advances the loop");
});

test("each settled failure admits one decision, but duplicate receipts and app churn do not", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("input-method", { frame: 1 });
  loop.plan();
  loop.plan();
  for (let n = 0; n < 4; n++) {
    const steps = [{ action: "activate", text: "button:target" + n }];
    const failure = {
      frame: n + 2,
      attempt: String(n),
      evidence: "No progress",
      retryable: false,
    };
    loop.failed(steps, failure);
    assert(loop.plan());
    assert.equal(loop.state.admission.reason, "settled-method-failure");
    assert(loop.excluded(steps), "planning does not permit replay");
    assert.equal(loop.state.progressKeys.length, 0);
    assert.equal(loop.plan(), false);
    loop.failed(steps, failure);
    loop.observeSurface({ app: "Browser", page: "https://example.test/" + n });
    assert.equal(loop.plan(), false);
  }
});

test("unknown effects and exhausted format repair do not gain decisions from failure reports", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("input-method", { frame: 1 });
  loop.plan();
  loop.plan();
  loop.failed([{ action: "press", text: "enter" }], {
    frame: 2,
    attempt: "unknown-send",
    evidence: "Receipt lost after dispatch",
    failureKind: "unknown",
  });
  assert.equal(loop.plan(), false);
  loop.handoffFormat(3, "Repeated malformed proposal");
  assert.equal(loop.continuePlanning("dispatch-failed"), false);
  assert.equal(loop.plan(), false);
});

test("typed route identity survives target paraphrases while a new interface gets one admission", () => {
  const loop = new ExecutionRecovery({}, token, { clock: () => 250.49 });
  loop.enter("input-method", { frame: 1 });
  loop.plan();
  loop.plan();
  const contract = { ...token, version: 1 };
  const proposal = (strategy, target) => ({
    ...assessment,
    version: 1,
    frame: 3,
    nextStep: {
      obligationId: "range",
      strategy,
      purpose: "Different wording",
      target,
      expectedResult: "Required content collected",
    },
  });
  assert(loop.advice(proposal("pointer", "news link"), contract));
  assert(loop.plan());
  assert.equal(loop.context().admission.reason, "distinct-advisory-route");
  assert.equal(loop.context().admission.at, 250);
  for (const target of ["article", "same URL in new tab", "search again"])
    assert.equal(loop.advice(proposal("pointer", target), contract), false);
  assert.equal(loop.plan(), false);
  assert(loop.advice(proposal("keyboard-find", "search title"), contract));
  assert(loop.plan());
  assert.equal(loop.plan(), false);
});

test("scoped scene updates reach bounded async supervision without buying a main-planner round", async (t) => {
  let now = 500;
  const loop = new ExecutionRecovery({}, token, { clock: () => now });
  loop.enter("missing-target", { frame: 1 });
  loop.plan();
  loop.plan();
  const assessed = [];
  const supervisor = new TaskSupervisor({
    interval: 0,
    assess: async (input) => {
      assessed.push(input.taskContext.executionLoop.sceneEvidence);
      return assessment;
    },
    publish: () => true,
  });
  t.after(() => supervisor.close());
  const observe = () =>
    supervisor.observe({
      ...sample(0, 2),
      bootstrap: true,
      taskContext: {
        executionCycle: { steps: [] },
        executionLoop: loop.context(),
      },
    });
  observe();
  await supervisor.waitForAdvice();
  for (let i = 1; i <= 5; i++) {
    now += 10;
    const row = {
      source: "screen",
      capturedAt: now - 1,
      goals: [
        { id: token.goalId, scope: token.scope, revision: token.revision },
      ],
      contextMatched: true,
      frameHash: "frame-" + i,
      sceneFacts: ["visible panel " + i],
    };
    assert.equal(loop.wakeObservation(row, 100), false);
    assert.equal(loop.plan(), false, "new pixels do not fund the main model");
    observe();
    await supervisor.waitForAdvice();
  }
  assert.equal(
    assessed.length,
    3,
    "initial fault plus at most two changed-scene assessments",
  );
  assert.equal(assessed[1].capturedAt, 509);
  assert.equal(assessed[2].version, 2);
  assert.equal(loop.state.rounds, 2);
});

test("scene paraphrases cannot buy twenty more reviews; verified progress reopens the next obstacle", async (t) => {
  let now = 500;
  const memory = {};
  let loop = new ExecutionRecovery(memory, token, { clock: () => now });
  loop.enter("grounding-unverified", { frame: 1 });
  loop.reject([{ action: "click", x: 500, y: 800 }], {
    frame: 1,
    evidence: "Unverified composer",
  });
  loop.plan();
  loop.plan();
  const assessed = [];
  const supervisor = new TaskSupervisor({
    interval: 0,
    assess: async (input) => {
      assessed.push(input);
      return assessment;
    },
    publish: () => true,
  });
  t.after(() => supervisor.close());
  const observe = (progress = 0) =>
    supervisor.observe({
      ...sample(progress, 2),
      bootstrap: true,
      urgent: true,
      taskContext: {
        executionCycle: { steps: [] },
        executionLoop: loop.context(),
      },
    });
  observe();
  await supervisor.waitForAdvice();
  for (let i = 0; i < 20; i++) {
    now += 10;
    loop.wakeObservation(
      {
        source: "screen",
        capturedAt: now - 1,
        contextMatched: true,
        goals: [
          { id: token.goalId, scope: token.scope, revision: token.revision },
        ],
        frameHash: "caret-frame-" + i,
        sceneFacts: ["Composer still empty, wording " + i],
      },
      100,
    );
    observe();
    await supervisor.waitForAdvice();
    loop = new ExecutionRecovery(memory, token, { clock: () => now });
  }
  assert.equal(
    assessed.length,
    3,
    "initial fault + only the existing two scene reads",
  );
  assert.equal(loop.state.sceneWakes, loop.limit);
  assert.equal(loop.plan(), false);
  assert(loop.excluded([{ action: "click", x: 500, y: 800 }]));
  assert.equal(
    loop.state.mode,
    "recovery",
    "no completion or replay permission",
  );
  loop.progress("draft:verified", {
    frame: 30,
    evidence: "Independent draft review passed",
  });
  loop.enter("missing-send-control", { frame: 31 });
  observe(1);
  await supervisor.waitForAdvice();
  assert.equal(
    assessed.length,
    4,
    "a new verified result / fault is a real wake event",
  );
  assert.equal(loop.state.sceneWakes, 0);
  assert(loop.plan());
});

for (const failed of [false, true])
  test(`obsolete supervision ${failed ? "failure" : "result"} is discarded even below the next milestone threshold`, async (t) => {
    const reply = Promise.withResolvers(),
      calls = [],
      states = [];
    const supervisor = new TaskSupervisor({
      interval: 0,
      assess: (input) => {
        calls.push(input);
        return reply.promise;
      },
      publish: () => assert.fail("Old pre-chat advice must not publish"),
      retryFast: () => assert.fail("An obsolete read must not buy a fallback"),
      report: (state) => states.push(state),
    });
    t.after(() => supervisor.close());
    supervisor.observe({ ...sample(0, 1), bootstrap: true });
    await tick();
    supervisor.observe(sample(1, 2));
    assert.equal(
      supervisor.pending,
      null,
      "one milestone does not force a replacement model request",
    );
    const running = supervisor.waitForCurrentAdvice();
    if (failed) reply.reject(new DOMException("Late timeout", "TimeoutError"));
    else reply.resolve(assessment);
    assert.equal((await running).state, "discarded");
    assert.deepEqual(states, ["started", "discarded"]);
    assert.equal(calls.length, 1);
  });

test("a pointer proposal does not consume or gain permission from keyboard advice", () => {
  const memory = {};
  let loop = new ExecutionRecovery(memory, token);
  loop.enter("grounding-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  assert(
    loop.advice(
      {
        ...assessment,
        version: 1,
        frame: 2,
        nextStep: {
          strategy: "keyboard-navigation",
          purpose: "Focus composer",
          target: "Message",
          expectedResult: "Caret visible",
        },
      },
      { ...token, version: 1 },
    ),
  );
  assert(loop.plan());
  const steps = [
    { action: "press", text: "tab" },
    { action: "click", x: 500, y: 800 },
  ];
  loop.proposed(steps, 3);
  assert.equal(loop.consumeFormatRetry(), false);
  assert.equal(loop.plan(), false);
  assert.equal(loop.state.attempts.length, 0);
  assert.equal(loop.context().attemptedAdvice.length, 0);
  assert.equal(
    loop.excluded(steps),
    undefined,
    "a route preference is not a method veto",
  );
});

test("native browser preparation advances without falsely verifying a mismatched advisory destination", () => {
  for (const target of ["浏览器地址栏", "Safari"]) {
    const loop = new ExecutionRecovery({}, token);
    loop.enter("grounding-unverified", { frame: 1 });
    loop.plan();
    loop.plan();
    assert(
      loop.advice(
        {
          ...assessment,
          version: 1,
          frame: 2,
          nextStep: {
            strategy: "direct-navigation",
            purpose: "Open requested website",
            target,
            expectedResult: "Website visible",
          },
        },
        { ...token, version: 1 },
      ),
    );
    assert(loop.plan());
    const steps = [{ action: "focus", text: "Google Chrome" }];
    const key = loop.proposed(steps, 3);
    const row = loop.state.adviceRoutes.find((r) => r.key === key);
    assert.equal(row.targetMismatch, target === "Safari");
    assert.equal(row.proposalMismatch, target === "Safari");
    assert.equal(
      row.verification,
      undefined,
      "a plan is not native foreground evidence",
    );
    loop.dispatched(steps, { completed: 1 }, 3, key);
    assert.equal(loop.plan(), false, "dispatch alone cannot release input");
    loop.progress("step:browser-focus", {
      frame: 4,
      dispatchedFrame: 3,
      evidence: "Native foreground confirms Google Chrome",
      steps,
    });
    assert(
      loop.plan(),
      "verified preparation advances regardless of advisory target wording",
    );
    if (target !== "Safari")
      assert.equal(loop.context().admission.reason, "verified-preparation");
    assert.equal(loop.state.attempts.length, 0);
  }
});

test("renaming a pending obligation does not create another copy of the same recovery route", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.enter("missing-target", { frame: 1 });
  loop.plan();
  loop.plan();
  const contract = { ...token, version: 1 };
  const proposed = (id) => ({
    ...assessment,
    version: 1,
    frame: 2,
    obligations: [{ id, state: "pending" }],
    nextStep: {
      obligationId: id,
      strategy: "pointer",
      purpose: "Find the item",
      target: "headline",
      expectedResult: "Item retained",
    },
  });
  assert(loop.advice(proposed("find-news"), contract));
  assert(loop.plan());
  assert.equal(loop.advice(proposed("locate-news-renamed"), contract), false);
  assert.equal(loop.state.obligationId, "find-news");
  assert.equal(loop.plan(), false);
});

test("fresh reinspection clears only its own failed attempt and exclusion, including across resume", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  const send = [{ action: "press", text: "enter" }];
  const unrelated = [{ action: "click", x: 10, y: 10 }];
  loop.failed(send, {
    frame: 2,
    attempt: "step:1",
    evidence: "Incorrect future expectation",
  });
  loop.failed(unrelated, {
    frame: 3,
    attempt: "step:2",
    evidence: "Missed control",
  });
  assert(loop.excluded(send));
  const resumed = new ExecutionRecovery(
    memory,
    { ...token, revision: 2 },
    { resume: true },
  );
  assert.equal(
    resumed.reconcileStep(1, { frame: 2, evidence: "stale" }),
    undefined,
  );
  assert(resumed.excluded(send));
  const steps = resumed.reconcileStep(1, {
    frame: 4,
    evidence: "Corresponding sent message visible at intended target",
  });
  assert(steps);
  assert(!resumed.excluded(send));
  assert(resumed.excluded(unrelated));
  assert(
    resumed.progress("step:1", {
      frame: 4,
      dispatchedFrame: 1,
      evidence: "Confirmed current effect",
      steps,
    }),
  );
  assert(resumed.plan(), "remaining work receives a planning opportunity");
  assert(resumed.excluded(unrelated), "not a blanket failure reset");
});

test("late step progress admits planning without clearing a newer veto of the same method", () => {
  const loop = new ExecutionRecovery({}, token);
  const action = [{ action: "click", x: 400, y: 300 }];
  const unresolved = [{ action: "press", text: "enter" }];
  loop.reject(action, {
    frame: 0,
    evidence: "Earlier veto of these coordinates",
  });
  loop.enter("step-evidence", { frame: 2, pendingEffect: true });
  loop.failed(action, {
    frame: 2,
    attempt: "step:1",
    evidence: "Early negative",
  });
  loop.reject(action, {
    frame: 4,
    evidence: "New target cannot be established",
  });
  loop.reject(unresolved, {
    frame: 4,
    evidence: "Unknown send cannot be repeated",
  });
  loop.plan();
  loop.plan();
  loop.state.waitFallbackUsed = true;
  const steps = loop.reconcileStep(1, {
    frame: 5,
    evidence: "Earlier result is visible",
  });
  assert(
    loop.excluded(action),
    "newer independent veto survives reconciliation",
  );
  assert(
    loop.progress("step:1", {
      steps,
      dispatchedFrame: 1,
      frame: 5,
      evidence: "Earlier result is visible",
    }),
  );
  assert(loop.plan(), "real progress can advance remaining work");
  assert(
    loop.excluded(action),
    "progress is not authority for the newer action",
  );
  assert(
    loop.excluded(unresolved),
    "unknown send is not resolved by unrelated progress",
  );
  loop.enter("another-veto", { frame: 6 });
  loop.plan();
  loop.plan();
  assert.equal(
    loop.progress("step:1", {
      steps,
      dispatchedFrame: 1,
      frame: 7,
      evidence: "Duplicate result",
    }),
    false,
  );
  assert.equal(
    loop.plan(),
    false,
    "duplicate proof cannot keep reopening decisions",
  );
});

test("each distinct verified preparation advances without a task-wide preparation cap", () => {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  loop.formatRetry();
  loop.consumeFormatRetry();
  loop.handoffFormat(1, "Missing action");
  const steps = require("../app/pilot/dsl").parse(
    'hotkey cmd+t\npaste "https://example.test/search"\npress enter',
  );
  const protocol = structuredClone(loop.protocol);
  const verify = (key, overrides = {}) =>
    loop.progress(key, {
      frame: 3,
      dispatchedFrame: 2,
      evidence: "Requested search page visible",
      steps,
      independentPreparation: true,
      ...overrides,
    });
  loop.dispatched(steps, { completed: steps.length }, 2);
  verify("stale", { frame: 2 });
  assert.equal(loop.plan(), false);
  verify("new-tab:1");
  assert(loop.plan());
  assert.equal(loop.state.admission.reason, "verified-preparation");
  assert.equal(loop.plan(), false);
  verify("new-tab:1");
  verify("same-route-different-frame", { frame: 5, dispatchedFrame: 4 });
  assert.equal(loop.plan(), false);
  for (let i = 1; i <= 12; i++) {
    const next = steps.map((s) =>
      s.action === "paste"
        ? { ...s, text: `https://example.test/search?q=${i}` }
        : s,
    );
    loop.dispatched(next, { completed: next.length }, 4 + i);
    verify(`new-tab:${i + 1}`, {
      steps: next,
      frame: 5 + i,
      dispatchedFrame: 4 + i,
    });
    assert(
      loop.plan(),
      "a freshly verified new step must continue after four preparations",
    );
    assert.equal(
      loop.plan(),
      false,
      "one receipt does not permit unlimited decisions",
    );
  }
  assert.equal(loop.protocol.corrections, protocol.corrections);
  assert.equal(
    loop.canCorrectFormat(),
    true,
    "new verified step has its own format correction",
  );
});

test("repeated handoffs and elapsed time cannot reopen a spent diagnosis decision", () => {
  let now = 1000;
  const memory = {};
  let loop = new ExecutionRecovery(memory, token, { clock: () => now });
  loop.enter("target-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  assert(loop.fallbackDecision());
  assert(loop.plan());
  for (let i = 0; i < 20; i++) {
    now += 15000;
    loop = new ExecutionRecovery(memory, token, { clock: () => now });
    loop.handoff(i + 2);
    assert.equal(loop.plan(), false);
    assert.equal(loop.fallbackDecision(), false);
  }
});

for (const change of [
  "page",
  "app",
  "display",
  "revision",
  "away-and-back",
  "dispatched-step",
])
  test(`slow advice is discarded after environment change: ${change}`, async (t) => {
    const reply = Promise.withResolvers(),
      published = [],
      calls = [];
    const loop = new TaskSupervisor({
      interval: 0,
      assess: (input) => (calls.push(input), reply.promise),
      publish: (_, input) => (published.push(input.frame), true),
    });
    t.after(() => loop.close());
    const initial = sample(0, 1);
    initial.bootstrap = true;
    initial.taskContext.executionCycle.steps = [];
    initial.taskContext.snapshot = {
      environment: {
        foreground: { name: "Safari", pid: 10, bundle: "safari" },
        page: { url: "https://example.test/search" },
        displayRevision: 0,
      },
    };
    loop.observe(initial);
    await tick();
    const changed = structuredClone(initial);
    changed.frame = 2;
    if (change === "dispatched-step")
      changed.taskContext.executionCycle.steps.push({
        id: 1,
        status: "pending",
        completed: 1,
      });
    else if (change === "revision") changed.goal.revision++;
    else if (change === "display")
      changed.taskContext.snapshot.environment.displayRevision++;
    else if (change === "app")
      changed.taskContext.snapshot.environment.foreground = {
        name: "WeChat",
        pid: 20,
        bundle: "wechat",
      };
    else
      changed.taskContext.snapshot.environment.page.url =
        "https://example.test/article";
    loop.observe(changed);
    if (change === "away-and-back") loop.observe({ ...initial, frame: 3 });
    reply.resolve(assessment);
    await loop.waitForAdvice();
    assert.deepEqual(published, [], "old scene must not become current advice");
    assert.equal(
      calls.length,
      1,
      "environment invalidation alone must not start a supervision loop",
    );
    assert.equal(loop.review.state, "discarded");
  });

test("slow advice checks live environment at publication, then rechecks its epoch", async (t) => {
  const check = Promise.withResolvers();
  const published = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: async () => assessment,
    validateCurrent: () => check.promise,
    publish: (_, input) => (published.push(input.frame), true),
  });
  t.after(() => loop.close());
  const first = { ...sample(0, 1), bootstrap: true };
  first.taskContext.executionCycle.steps = [];
  loop.observe(first);
  await tick();
  loop.observe({ ...first, goal: { ...first.goal, revision: 2 }, frame: 2 });
  check.resolve(true);
  await loop.waitForAdvice();
  assert.deepEqual(published, []);
});

test("surface-bound advice cannot unlock recovery after moving to another page", () => {
  const loop = new ExecutionRecovery({}, token);
  const contract = { ...token, version: 1 };
  loop.observeSurface({ app: "Safari", page: "https://example.test/search" });
  loop.enter("step-not-achieved", { frame: 1 });
  const advice = {
    ...assessment,
    version: 1,
    frame: 2,
    surface: loop.state.surfaceBase,
    nextStep: {
      purpose: "Submit existing search",
      target: "Safari search field",
      expectedResult: "Search results visible",
      strategy: "keyboard-navigation",
    },
  };
  loop.observeSurface({ app: "Safari", page: "https://example.test/article" });
  assert.equal(loop.advice(advice, contract), false);
  assert.equal(loop.state.adviceRoutes.length, 0);
});

test("read-only settling samples retire stale advice without buying new supervision", async (t) => {
  const reply = Promise.withResolvers(),
    published = [],
    calls = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: (input) => (calls.push(input), reply.promise),
    publish: (value) => (published.push(value), true),
  });
  t.after(() => loop.close());
  const first = { ...sample(0, 1), bootstrap: true };
  first.taskContext.executionCycle.steps = [];
  loop.observe(first);
  await tick();
  const next = structuredClone(first);
  next.taskContext.snapshot = {
    environment: { page: { url: "https://example.test/new" } },
  };
  loop.observe(next, { schedule: false });
  reply.resolve(assessment);
  await loop.waitForAdvice();
  assert.deepEqual(published, []);
  assert.equal(calls.length, 1);
});

test("reinspection of the same dispatched receipt does not obsolete useful rescue advice", async (t) => {
  const reply = Promise.withResolvers(),
    publications = [];
  const loop = new TaskSupervisor({
    interval: 0,
    assess: () => reply.promise,
    publish: (_, input) => (publications.push(input.frame), true),
  });
  t.after(() => loop.close());
  const first = { ...sample(0, 1), bootstrap: true };
  first.taskContext.executionCycle.steps = [
    { id: 1, completed: 1, status: "not-achieved" },
  ];
  loop.observe(first);
  await tick();
  for (const status of ["pending", "unverified", "not-achieved"]) {
    const next = structuredClone(first);
    next.frame++;
    next.taskContext.executionCycle.steps[0].status = status;
    loop.observe(next);
  }
  reply.resolve(assessment);
  await loop.waitForAdvice();
  assert.deepEqual(publications, [1]);
});

test("a new verified preparation owns its next diagnosis, but duplicate preparation and scene churn do not", () => {
  const loop = new ExecutionRecovery({}, token);
  loop.observeSurface({ app: "Editor" });
  loop.enter("input-method", { frame: 1 });
  const blocked = [{ action: "press", text: "enter" }];
  loop.reject(blocked, { frame: 1 });
  loop.plan();
  loop.plan();
  assert(loop.fallbackDecision());
  assert(loop.plan());
  loop.formatRetry();
  loop.consumeFormatRetry();
  const focus = [{ action: "focus", text: "Editor" }];
  loop.dispatched(focus, { completed: 1 }, 3);
  loop.progress("step:focus", {
    frame: 4,
    dispatchedFrame: 3,
    steps: focus,
    evidence: "Editor is frontmost",
  });
  assert(loop.plan());
  assert(
    loop.formatRetry(),
    "new verified preparation starts a fresh protocol episode",
  );
  loop.consumeFormatRetry();
  loop.handoffFormat(5, "Invalid next command; no dispatch");
  assert(
    loop.fallbackDecision(),
    "actual verified progress gets a local diagnosis",
  );
  assert(loop.plan());
  assert.equal(loop.canCorrectFormat(), false);
  assert(loop.excluded(blocked));
  loop.dispatched(focus, { completed: 1 }, 6);
  loop.progress("repeat:focus", {
    frame: 7,
    dispatchedFrame: 6,
    steps: focus,
    evidence: "Same Editor frontmost",
  });
  loop.observeForeground("Editor");
  loop.observeSurface({ app: "Editor" });
  assert.equal(loop.fallbackDecision(), false);
  assert.equal(loop.plan(), false);
  assert(loop.excluded(blocked));
});
