// Scheduler contracts, independent of any one app, page or news workflow.
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ExecutionRecovery,
  TaskSupervisor,
} = require("../app/pilot/response-loops");
const { waitForEvidence } = require("../app/pilot/evidence-wait");
const { HarnessBus } = require("../app/harness/bus");
const { Pilot } = require("../app/pilot/session");
const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");
const tick = () => new Promise((resolve) => setImmediate(resolve));
const token = { scope: "desktop", goalId: 1, revision: 1 };
const recommendation = (strategy = "structured-ui") => ({
  version: 1,
  frame: 2,
  outcome: "continue",
  evidence: "A required field is empty",
  remaining: ["Fill the remaining field"],
  proposalDecisions: [],
  obligations: [
    {
      id: "edit",
      description: "Fill the field",
      state: "pending",
      evidence: "Empty",
    },
  ],
  nextStep: {
    obligationId: "edit",
    strategy,
    purpose: "Reach the remaining field",
    target: "Editor",
    expectedResult: "Field ready",
  },
});
function recoveryFixture() {
  const memory = {};
  const loop = new ExecutionRecovery(memory, token);
  loop.enter("target-unverified", { frame: 1 });
  loop.reject([{ action: "click", x: 20, y: 30 }], {
    frame: 1,
    evidence: "Wrong control",
  });
  assert(loop.plan());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  assert(loop.advice(recommendation(), { ...token, version: 1 }));
  assert(loop.plan());
  return { loop, memory };
}

test("one route crosses several verified preparation boundaries; reconstruction preserves its permits and failures", () => {
  let { loop, memory } = recoveryFixture();
  const preparations = [
    [{ action: "focus", text: "Editor" }],
    [{ action: "hotkey", text: "meta+l" }],
    [{ action: "focus_next", text: "textfield:Destination" }],
  ];
  for (let i = 0; i < preparations.length; i++) {
    const steps = preparations[i],
      frame = 10 + i * 2;
    const key = loop.proposed(steps, frame);
    loop.dispatched(steps, { completed: steps.length }, frame, key);
    assert.equal(loop.plan(), false, "input dispatch is not progress");
    loop.progress("verified:" + frame, {
      steps,
      dispatchedFrame: frame,
      frame: frame + 1,
      evidence: "Independent observer confirms the preparation",
    });
    loop = new ExecutionRecovery(memory, token);
    assert(loop.plan(), "next dependent batch must not be truncated");
    assert.equal(loop.context().admission.reason, "verified-route-preparation");
    assert(loop.excluded([{ action: "click", x: 20, y: 30 }]));
  }
  assert.equal(
    loop.state.mode,
    "recovery",
    "preparation alone does not finish the obligation",
  );
  assert.equal(loop.context().activeAdvice.preparations.length, 3);
  // Repeating a previously verified preparation buys nothing, even with new frames.
  const key = loop.proposed(preparations[0], 20);
  loop.dispatched(preparations[0], { completed: 1 }, 20, key);
  loop.progress("repeated", {
    steps: preparations[0],
    dispatchedFrame: 20,
    frame: 21,
    evidence: "Same app focused again",
  });
  assert.equal(loop.plan(), false);
});

for (const invalid of [
  "not-dispatched",
  "wrong-frame",
  "stale-evidence",
  "interrupted",
  "passive",
])
  test(`route continuation requires its own successful receipt and fresh verification: ${invalid}`, () => {
    const { loop } = recoveryFixture();
    const steps = [
      { action: invalid === "passive" ? "observe" : "focus", text: "Editor" },
    ];
    const key = loop.proposed(steps, 10);
    loop.dispatched(
      steps,
      {
        completed: invalid === "not-dispatched" ? 0 : 1,
        interrupted: invalid === "interrupted",
      },
      10,
      key,
    );
    loop.progress("not-a-credit", {
      steps,
      dispatchedFrame: invalid === "wrong-frame" ? 9 : 10,
      frame: invalid === "stale-evidence" ? 10 : 11,
      evidence: "Observer text",
    });
    assert.equal(loop.plan(), false);
  });

test("distinct preparations have a route-local cap, not an entire-task cap", () => {
  const { loop } = recoveryFixture();
  for (let i = 0; i <= loop.context().routePreparationCap; i++) {
    const steps = [{ action: "focus_next", text: `textfield:Field${i}` }],
      frame = 10 + i * 2;
    const key = loop.proposed(steps, frame);
    loop.dispatched(steps, { completed: 1 }, frame, key);
    loop.progress(`field:${i}`, {
      steps,
      dispatchedFrame: frame,
      frame: frame + 1,
      evidence: "Named native control focused",
    });
    assert.equal(loop.plan(), i < loop.context().routePreparationCap);
  }
  loop.progress("output:1", {
    frame: 30,
    evidence: "Requested file content saved and read back",
  });
  for (let i = 0; i < 100; i++)
    assert(loop.plan(), "healthy task has no recovery-round ceiling");
});

test("dormant wait has no polling deadline; late scoped advice wakes it and user stop wins", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const bus = new HarnessBus();
  bus.beginGoal("Prepare and export the report");
  const current = bus.goalToken();
  bus.updateTaskContract({}, current);
  let ready = false,
    settled = false;
  const waiting = waitForEvidence({
    bus,
    token: current,
    timeoutMs: null,
    assessmentReady: () => ready,
  }).then((r) => {
    settled = true;
    return r;
  });
  t.mock.timers.tick(60 * 60 * 1000);
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(bus.goalCurrent().status, "active");
  ready = true;
  await bus.publish(
    "task.assessment",
    {},
    { ...current, revision: current.revision + 1 },
  );
  assert.equal(settled, false);
  await bus.publish("task.assessment", {}, current);
  assert.equal(await waiting, "advice");
  const parkedAgain = waitForEvidence({ bus, token: current, timeoutMs: null });
  const rejected = assert.rejects(parkedAgain);
  bus.pauseGoal("owner-stop", current);
  await rejected;
  assert.equal(bus.listeners.get("task.assessment")?.size || 0, 0);
  assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
});

test("parking does not renew scene-only supervision; owner evidence can open a new inspection", () => {
  let now = 1000;
  const loop = new ExecutionRecovery({}, token, { clock: () => now });
  loop.enter("target-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  loop.state.sceneWakes = loop.limit;
  loop.park("recovery-review-unavailable");
  const row = {
    source: "screen",
    capturedAt: 1001,
    contextMatched: true,
    frameHash: "new-frame",
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
    sceneFacts: ["Export dialog is ready"],
  };
  now = 1010;
  loop.wakeObservation(
    { ...row, goals: [{ ...row.goals[0], revision: 99 }] },
    999,
  );
  assert.equal(loop.state.sceneEvidence, undefined);
  loop.wakeObservation(row, 999);
  assert.equal(
    loop.state.sceneEvidence,
    undefined,
    "waiting must not bypass the scene cap",
  );
  loop.admittedUpdate();
  loop.enter("target-unverified", { frame: 2 });
  loop.plan();
  loop.plan();
  loop.wakeObservation(row, 999);
  assert.equal(loop.state.sceneEvidence.version, 1);
  loop.wakeObservation(
    { ...row, frameHash: "recaptured", capturedAt: 1002 },
    999,
  );
  assert.equal(loop.state.sceneEvidence.version, 1);
  assert.equal(loop.plan(), false);
});

test("provider cancellation and authorization errors cannot masquerade as transient read failures", () => {
  const { loop } = recoveryFixture();
  for (const status of [400, 401, 402, 403, 404, 422])
    assert.equal(loop.retryReview({ status, retryable: true }), false);
  assert.equal(
    loop.retryReview({ name: "AbortError", retryable: true }),
    false,
  );
  assert(loop.retryReview({ status: 503 }));
  assert.equal(loop.retryReview({ status: 503 }), false);
});

test("a zero-dispatch format fault after route progress gets one scoped supervised repair, not another business attempt", () => {
  const memory = {};
  let loop = new ExecutionRecovery(memory, token);
  const contract = { ...token, version: 1 };
  loop.enter("target-unverified", { frame: 1 });
  loop.plan();
  loop.plan();
  const advice = recommendation("focus");
  assert(loop.advice(advice, contract));
  assert(loop.plan());
  const steps = [{ action: "focus", text: "Editor" }];
  const key = loop.proposed(steps, 3);
  loop.dispatched(steps, { completed: 1 }, 3, key);
  loop.progress("focused", {
    steps,
    dispatchedFrame: 3,
    frame: 4,
    evidence: "Native foreground is Editor",
  });
  assert(loop.plan());
  assert(loop.formatRetry());
  loop.consumeFormatRetry();
  loop.handoffFormat(6, "Malformed continuation; zero input dispatched");
  assert.equal(
    loop.advice({ ...advice, frame: 5 }, contract),
    false,
    "old advice cannot correct a new format fault",
  );
  assert(loop.advice({ ...advice, frame: 7 }, contract));
  assert(loop.plan());
  assert.equal(loop.context().admission.reason, "supervised-protocol-repair");
  assert.equal(loop.context().attemptedAdvice.length, 1);
  assert.equal(loop.context().attemptedAdvice[0].verification, "verified");
  loop = new ExecutionRecovery(memory, token);
  loop.handoffFormat(8, "Still malformed");
  assert.equal(loop.advice({ ...advice, frame: 9 }, contract), false);
  assert.equal(
    loop.plan(),
    false,
    "supervision/reconstruction cannot buy infinite repairs",
  );
});

const batch = (id, input) => ({
  status: "completed",
  output: [
    { type: "custom_tool_call", name: "desktop", call_id: "call-" + id, input },
  ],
});
function pilotFixture(t) {
  const events = [],
    errors = [],
    statuses = [],
    replies = [];
  let calls = 0,
    captures = 0;
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  let pointer = { x: 20, y: 20 };
  const controls = {
    bounds,
    mode: "standard",
    speed: "fast",
    taken: () => false,
    point: () => pointer,
    driver: {
      move: (p) => {
        pointer = p;
      },
      click: () => events.push("click"),
      press: (k) => events.push(k),
      type: (s) => events.push(s),
    },
  };
  const cap = {
    boundary: { sequence: 0, at: performance.now() },
    select() {},
    stop() {},
    fence() {
      this.boundary = {
        sequence: this.boundary.sequence + 1,
        at: performance.now(),
      };
    },
    async frame() {
      captures++;
      return {
        meta: {
          captureFence: this.boundary.sequence,
          frameTime: performance.now(),
          displayId: 1,
        },
        images: ["data:image/jpeg;base64,fixture"],
      };
    },
  };
  const capture = createCaptureBridge(
    new VisualLanes({
      sources: {
        screen: cap,
        camera: { frame: () => assert.fail("Unexpected camera access") },
      },
    }),
    () => "screen",
  );
  const pilot = new Pilot(
    {
      model: "gpt-6.1-sol",
      preferences: "",
      arm() {},
      translate: (s) => s,
      status: (s) => statuses.push(s),
      done: (s) => replies.push(s),
      fail: (e) => errors.push(e),
    },
    {
      platform: "darwin",
      capture,
      prepare() {},
      disarm() {},
      preview: () => false,
      controls: () => controls,
      app: () => "Microsoft Edge",
      foregroundApp: () => "Microsoft Edge",
      displayRevision: () => 0,
      verifyStep: async ({ actions }) =>
        events.includes("retained content")
          ? {
              outcome: "verified",
              evidence: "Required field contains the exact retained content",
            }
          : events.includes("meta+f") &&
              actions.some((s) => s.includes("meta+f"))
            ? {
                outcome: "verified",
                evidence: "The Find field is visibly focused",
              }
            : {
                outcome: "not-achieved",
                evidence: "Required field is still empty",
              },
      batchGuard: require("../app/pilot/loop-guard").batchGuard,
      wire: {
        close() {},
        async send() {
          assert(++calls < 12, "no empty recovery model loop");
          return batch(
            calls,
            events.includes("retained content")
              ? 'done "字段已填写"'
              : events.includes("meta+f")
                ? 'type "retained content"'
                : pilot.taskMemory?.executionRecovery?.activeAdviceKey
                  ? 'hotkey cmd+f\ntype "retained content"'
                  : "click 500,500",
          );
        },
      },
    },
  );
  t.after(() => pilot.close());
  return {
    pilot,
    events,
    errors,
    statuses,
    replies,
    calls: () => calls,
    captures: () => captures,
  };
}

for (const outcome of ["late-route", "owner-stop"])
  test(
    `Pilot preserves a long task across exhausted recovery and resumes on events: ${outcome}`,
    { timeout: 5000 },
    async (t) => {
      t.mock.method(ExecutionRecovery.prototype, "waitBudget", function () {
        return { after: this.state.evidenceAfter, remaining: 0 };
      });
      const drain = TaskSupervisor.prototype.drain;
      t.mock.method(TaskSupervisor.prototype, "drain", function () {
        this.interval = 0;
        return drain.call(this);
      });
      const f = pilotFixture(t),
        parked = Promise.withResolvers();
      const states = [];
      f.pilot.env.diagnose = (_, row) => {
        states.push(row);
        if (process.env.DEBUG_HORIZON) t.diagnostic(JSON.stringify(row));
        if (row.loopState === "waiting-change") parked.resolve();
      };
      let reviews = 0;
      f.pilot.env.superviseTask = async ({ taskContext }) => {
        reviews++;
        if (!taskContext.executionLoop.sceneEvidence)
          throw Error("Provider temporarily unavailable");
        const { frame, version, ...value } = recommendation("keyboard-find");
        return value;
      };
      const running = f.pilot.ask("填写尚未完成的报表字段，保留已整理的内容");
      await Promise.race([
        parked.promise,
        running.then(() =>
          assert.fail("Run ended before parking: " + JSON.stringify(f.errors)),
        ),
      ]);
      await tick();
      const goal = f.pilot.harness.goalCurrent();
      assert.equal(goal.status, "active");
      assert(f.pilot.run, "worker and supervisor must remain alive");
      assert(goal.evidenceWait, "resident eyes have an event subscription");
      const calls = f.calls(),
        captured = f.captures(),
        reviewed = reviews;
      for (let i = 0; i < 3; i++) await tick();
      assert.equal(f.calls(), calls);
      assert.equal(f.captures(), captured);
      assert.equal(reviews, reviewed);
      assert.deepEqual(f.replies, [], "no false finish/pause reply");
      if (outcome === "owner-stop") f.pilot.pause();
      else {
        await f.pilot.harness.publish(
          "perception.observed",
          {
            source: "screen",
            capturedAt: performance.now(),
            contextMatched: true,
            frameHash: "ready",
            sceneFacts: ["The report field is ready"],
            goals: [
              { id: goal.id, scope: goal.scope, revision: goal.revision },
            ],
          },
          { scope: "observation:screen" },
        );
      }
      await running;
      assert.deepEqual(f.errors, []);
      assert.equal(f.pilot.harness.goalCurrent().id, goal.id);
      assert.equal(
        f.pilot.harness.goalCurrent().status,
        outcome === "late-route" ? "completed" : "paused",
      );
      assert.equal(f.events.filter((v) => v === "click").length, 1);
      assert.equal(
        f.events.filter((v) => v === "retained content").length,
        outcome === "late-route" ? 1 : 0,
      );
      assert.equal(
        f.pilot.harness.listeners.get("perception.observed")?.size || 0,
        0,
      );
      assert(states.some((r) => r.loopState === "waiting-change"));
    },
  );

test(
  "Pilot's dormant event wait cannot turn twenty composer paraphrases into twenty supervision calls",
  { timeout: 5000 },
  async (t) => {
    t.mock.method(ExecutionRecovery.prototype, "waitBudget", function () {
      return { after: this.state.evidenceAfter, remaining: 0 };
    });
    const drain = TaskSupervisor.prototype.drain;
    t.mock.method(TaskSupervisor.prototype, "drain", function () {
      this.interval = 0;
      return drain.call(this);
    });
    const f = pilotFixture(t),
      parked = Promise.withResolvers();
    f.pilot.env.diagnose = (_, row) => {
      if (row.loopState === "waiting-change") parked.resolve();
    };
    let reviews = 0;
    f.pilot.env.superviseTask = async () => {
      reviews++;
      const { nextStep, frame, version, ...unchanged } = recommendation();
      return unchanged; // Repeating the status supplies no executable new route.
    };
    const running = f.pilot.ask("填写尚未完成的报表字段，保留已整理的内容");
    await Promise.race([
      parked.promise,
      running.then(() => assert.fail("Task ended before parking")),
    ]);
    await tick();
    const goal = f.pilot.harness.goalCurrent();
    const baseline = {
      reviews,
      calls: f.calls(),
      captures: f.captures(),
      events: [...f.events],
    };
    for (let i = 0; i < 20; i++) {
      await f.pilot.harness.publish(
        "perception.observed",
        {
          source: "screen",
          capturedAt: performance.now(),
          contextMatched: true,
          frameHash: "blinking-caret-" + i,
          sceneFacts: ["Input is still empty, description " + i],
          goals: [{ id: goal.id, scope: goal.scope, revision: goal.revision }],
        },
        { scope: "observation:screen" },
      );
      await tick();
      await tick();
    }
    assert.equal(reviews, baseline.reviews + 2);
    assert.equal(f.calls(), baseline.calls);
    assert.equal(f.captures(), baseline.captures);
    assert.deepEqual(
      f.events,
      baseline.events,
      "ambient prose must not dispatch input",
    );
    assert.equal(f.pilot.harness.goalCurrent().status, "active");
    assert(f.pilot.harness.goalCurrent().evidenceWait);
    assert.deepEqual(f.replies, []);
    f.pilot.pause();
    await running;
    assert.deepEqual(f.errors, []);
    assert.equal(
      f.pilot.harness.listeners.get("perception.observed")?.size || 0,
      0,
    );
  },
);

test(
  "exhausted recovery has a visible bounded exit without an owner stop",
  { timeout: 5000 },
  async (t) => {
    t.mock.method(ExecutionRecovery.prototype, "waitBudget", function () {
      return { after: this.state.evidenceAfter, remaining: 0 };
    });
    const drain = TaskSupervisor.prototype.drain;
    t.mock.method(TaskSupervisor.prototype, "drain", function () {
      this.interval = 0;
      return drain.call(this);
    });
    const f = pilotFixture(t),
      parked = Promise.withResolvers();
    const notices = [];
    f.pilot.c.done = (message, details) => notices.push({ message, details });
    f.pilot.env.diagnose = (_, row) => {
      if (row.loopState === "waiting-change") {
        t.mock.timers.enable({ apis: ["setTimeout"] });
        parked.resolve();
      }
    };
    f.pilot.env.superviseTask = async () => {
      const { nextStep, frame, version, ...unchanged } = recommendation();
      return unchanged;
    };
    let finished = false;
    const running = f.pilot
      .ask("填写尚未完成的报表字段，保留已整理的内容")
      .then(() => {
        finished = true;
      });
    await Promise.race([
      parked.promise,
      running.then(() => assert.fail("ended before bounded wait")),
    ]);
    await tick();
    const goal = f.pilot.harness.goalCurrent();
    const memory = f.pilot.taskMemory;
    const calls = f.calls(),
      events = [...f.events];
    // Changing pixels/prose are not progress and must not extend the deadline.
    for (let i = 0; i < 10; i++) {
      t.mock.timers.tick(1000);
      await f.pilot.harness.publish(
        "perception.observed",
        {
          source: "screen",
          capturedAt: performance.now(),
          contextMatched: true,
          frameHash: `caret-${i}`,
          sceneFacts: [`Field still empty ${i}`],
          goals: [{ id: goal.id, scope: goal.scope, revision: goal.revision }],
        },
        { scope: "observation:screen" },
      );
      await tick();
    }
    assert.equal(
      finished,
      false,
      "keep a short window for a genuine late route",
    );
    t.mock.timers.tick(5001);
    await tick();
    assert.equal(
      finished,
      true,
      "must not wait silently forever without a producer",
    );
    await running;
    assert.deepEqual(f.errors, []);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    assert.equal(f.pilot.harness.goalCurrent().id, goal.id);
    assert.equal(f.pilot.taskMemory, memory);
    assert.equal(notices.length, 1);
    assert.deepEqual(notices[0].details, { kind: "status", state: "paused" });
    assert.match(notices[0].message, /Progress|Completed work/);
    assert.match(notices[0].message, /continue|instruction/);
    assert.equal(f.pilot.run, null);
    assert.equal(f.calls(), calls);
    assert.deepEqual(f.events, events);
    assert.equal(
      f.pilot.harness.listeners.get("perception.observed")?.size || 0,
      0,
    );
    assert.equal(
      f.pilot.harness.listeners.get("task.assessment")?.size || 0,
      0,
    );
    // Retired observers/advice cannot restart the explicitly paused task.
    await f.pilot.harness.publish(
      "perception.observed",
      {
        source: "screen",
        capturedAt: performance.now(),
        contextMatched: true,
        frameHash: "late-ready",
        sceneFacts: ["The report field is ready"],
        goals: [{ id: goal.id, scope: goal.scope, revision: goal.revision }],
      },
      { scope: "observation:screen" },
    );
    await f.pilot.harness.publish("task.assessment", recommendation(), {
      scope: goal.scope,
      goalId: goal.id,
      revision: goal.revision,
    });
    await tick();
    assert.equal(f.pilot.run, null);
    assert.equal(f.pilot.harness.goalCurrent().status, "paused");
    assert.equal(f.calls(), calls);
    assert.deepEqual(f.events, events);
    assert.equal(notices.length, 1);
  },
);
