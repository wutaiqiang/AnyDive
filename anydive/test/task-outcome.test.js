const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const {
  validate,
  completionBlock,
  requiresUserIntervention,
} = require("../app/harness/task-outcome");
const { parse, review } = require("../app/pilot/task-review");

for (const [name, config, disabled] of [
  [
    "DeepSeek direct",
    {
      host: "direct",
      base: "https://example.invalid/v1",
      model: "deepseek-flash",
    },
    { thinking: { type: "disabled" } },
  ],
  [
    "DeepSeek JD template",
    {
      host: "compatible",
      base: "https://inference-jdaip-cn-north-1.jdcloud.com/queue-0123456789abcdef0123456789abcdef/api/predict/deepseek/v1",
      model: "deepseek-v4.1-flash-1214-dev",
    },
    { chat_template_kwargs: { enable_thinking: false } },
  ],
]) {
  for (const fastRecovery of [false, true]) {
    test(`${name} ${fastRecovery ? "fallback" : "background supervision"} disables thinking without changing task reasoning or discarding global context`, async () => {
      const { bus } = fixture();
      const goal = bus.goalCurrent();
      const route = Object.freeze({ ...config, effort: "high" });
      const { completionOptions } = require("../app/model-request");
      const taskOptions = completionOptions(route, "task");
      const taskContext = {
        taskMaterials: { version: 1, entries: [{ key: "first-link" }] },
        executionCycle: {
          steps: [{ id: 1, completed: 1, status: "verified" }],
        },
      };
      const advice = {
        ...result("continue"),
        nextStep: {
          obligationId: "send",
          purpose: "Inspect the retained draft before a separate send",
          target: "Confirmed conversation composer",
          expectedResult: "The retained link appears in the unsent draft",
          strategy: "inspect",
        },
      };
      let requests = 0;
      const actual = await review(route, {
        goal,
        taskContract: goal.taskContract,
        taskContext,
        image: "fresh-image",
        purpose: "supervision",
        fastRecovery,
        transport: async (_, options) => {
          requests++;
          const body = JSON.parse(options.body);
          for (const [field, value] of Object.entries(disabled))
            assert.deepEqual(body[field], value);
          assert.equal(body.reasoning_effort, undefined);
          assert.equal(body.max_tokens, 1800);
          assert.equal(body.tools, undefined);
          assert.match(body.messages[0].content, /macro planning/);
          assert.match(body.messages[0].content, /outcome-milestone checks/);
          assert.match(
            body.messages[0].content,
            /do not approve every keystroke/,
          );
          const context = JSON.parse(body.messages[1].content[0].text);
          assert.equal(context.goal.original, goal.original);
          assert.deepEqual(context.taskContext, taskContext);
          return Response.json({
            choices: [{ message: { content: JSON.stringify(advice) } }],
          });
        },
      });
      assert.equal(requests, 1);
      assert.deepEqual(actual.nextStep, advice.nextStep);
      assert.deepEqual(completionOptions(route, "task"), taskOptions);
      assert.equal(route.effort, "high");
    });
  }
}

test("supervision timeout fallback keeps the goal but disables deliberate thinking", async () => {
  const { bus } = fixture();
  const goal = bus.goalCurrent();
  await review(
    {
      host: "direct",
      base: "https://example.invalid/v1",
      model: "deepseek-flash",
    },
    {
      goal,
      taskContract: goal.taskContract,
      image: "fresh-image",
      purpose: "supervision",
      fastRecovery: true,
      transport: async (_, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.tools, undefined);
        assert.deepEqual(body.thinking, { type: "disabled" });
        assert.equal(body.max_tokens, 1800);
        assert.match(
          body.messages[0].content,
          /previous advisory request timed out/,
        );
        assert.match(body.messages[0].content, /ONGOING task/);
        assert(
          body.messages[0].content.includes(
            require("../app/pilot/keyboard-navigation").advicePolicy,
          ),
        );
        assert.match(
          body.messages[0].content,
          /concrete candidate action AND its prerequisite/,
        );
        assert.match(
          body.messages[0].content,
          /press Enter once and check for results/,
        );
        return Response.json({
          choices: [
            { message: { content: JSON.stringify(result("continue")) } },
          ],
        });
      },
    },
  );
});
const { waitForEvidence } = require("../app/pilot/evidence-wait");

const result = (outcome = "complete") => ({
  outcome,
  evidence: "The requested message is visible in the intended chat.",
  obligations: [
    {
      id: "send",
      description: "Send the confirmed link",
      state: outcome === "complete" ? "satisfied" : "pending",
      evidence: "Visible message, not just the opened chat.",
    },
  ],
  remaining: outcome === "complete" ? [] : ["Send the confirmed link"],
  proposalDecisions: [],
});
function fixture(value = {}) {
  const bus = new HarnessBus();
  bus.beginGoal("Find the news and send its link to the confirmed contact");
  const token = bus.goalToken();
  bus.updateTaskContract(value, token);
  bus.requireTaskReview(token);
  const snapshot = () => ({ ...bus.goalCurrent().taskContract, frame: 5 });
  return { bus, token, snapshot };
}

test("changed task data retires old terminal reviews and rejects late pre-copy reviews", () => {
  const { bus, token, snapshot } = fixture();
  const accepted = bus.recordTaskReview(result(), snapshot(), token);
  assert.equal(completionBlock(accepted), null);
  const beforeCopy = snapshot();
  bus.putTaskMaterial(
    { key: "link", value: "https://example.test/current" },
    { source: "clipboard" },
    token,
  );
  assert.equal(bus.recordTaskReview(result(), beforeCopy, token), null);
  const current = bus.goalCurrent().taskContract;
  assert.equal(current.materialVersion, 1);
  assert.equal(completionBlock(current), "task-outcome-unverified");
  const context = require("../app/pilot/response-loops").contractContext(
    current,
  );
  assert.equal(context.review, undefined);
  assert(context.previousReview);
  const reviewed = bus.recordTaskReview(result(), snapshot(), token);
  assert.equal(completionBlock(reviewed), null);
});

test("task review validates bounded outcomes, not arbitrary prose/tool calls", () => {
  assert.deepEqual(parse({ content: JSON.stringify(result()) }), result());
  for (const value of [
    { ...result(), outcome: "done" },
    { ...result(), remaining: ["Send it"] },
    { ...result(), obligations: [] },
    {
      ...result(),
      obligations: [...result().obligations, ...result().obligations],
    },
    { ...result("blocked"), message: "" },
    { ...result(), unexpected: true },
    {
      ...result(),
      readingCoverage: { complete: true, outputIds: [], endEvidence: "footer" },
    },
  ])
    assert.throws(() => validate(value));
  assert.throws(() =>
    parse({ content: JSON.stringify(result()), tool_calls: [{}] }),
  );
});

test("slow next-step advice is tied to a pending obligation, not executable commands or new permission", () => {
  const nextStep = {
    obligationId: "send",
    purpose: "Prepare the remaining link",
    target: "Named conversation composer",
    expectedResult: "The correct link is visible as an unsent draft",
  };
  assert.deepEqual(
    validate({ ...result("continue"), nextStep }).nextStep,
    nextStep,
  );
  for (const change of [
    { obligationId: "unrequested" },
    { purpose: "" },
    { target: null },
    { expectedResult: "" },
    { commands: "press enter" },
  ])
    assert.throws(() =>
      validate({ ...result("continue"), nextStep: { ...nextStep, ...change } }),
    );
  assert.throws(() => validate({ ...result(), nextStep }));
});

test("negative task verdicts do not stop work without a scoped external prerequisite", () => {
  for (const outcome of ["blocked", "partial"]) {
    const value = {
      ...result(outcome),
      message: "Could not confirm the target",
    };
    assert.equal(requiresUserIntervention(validate(value)), false);
    const blocked = {
      ...value,
      obligations: value.obligations.map((row) => ({
        ...row,
        state: "blocked",
      })),
      externalBlocker: {
        kind: "authentication",
        obligationIds: ["send"],
        evidence: "The current application displays its sign-in page.",
      },
    };
    assert.equal(requiresUserIntervention(validate(blocked)), true);
    assert.equal(
      requiresUserIntervention(
        validate({
          ...blocked,
          obligations: [
            ...blocked.obligations,
            {
              id: "collect",
              description: "Collect the public links",
              state: "pending",
              evidence: "Public source remains available without signing in",
            },
          ],
          remaining: ["Sign in", "Collect the public links"],
        }),
      ),
      false,
      "a blocked send cannot prevent independent collection",
    );
    const choice = validate({
      ...blocked,
      externalBlocker: { ...blocked.externalBlocker, kind: "user-choice" },
    });
    assert.equal(requiresUserIntervention(choice), false);
    assert.equal(
      requiresUserIntervention(choice, { pendingQuestion: { id: 1 } }),
      true,
    );
    for (const externalBlocker of [
      { ...blocked.externalBlocker, kind: "timeout" },
      { ...blocked.externalBlocker, evidence: "" },
      { ...blocked.externalBlocker, obligationIds: [] },
      { ...blocked.externalBlocker, obligationIds: ["foreign"] },
      { ...blocked.externalBlocker, obligationIds: ["send", "send"] },
      { ...blocked.externalBlocker, commands: "press enter" },
    ])
      assert.throws(() => validate({ ...blocked, externalBlocker }));
    assert.throws(() =>
      validate({ ...result(), externalBlocker: blocked.externalBlocker }),
    );
  }
});

test("bus refuses whole-task completion without source output or a terminal review", () => {
  const { bus, token, snapshot } = fixture({ replyMode: "read-aloud" });
  assert.equal(bus.completeGoal("Read", token), null);
  assert.equal(bus.goalCurrent().status, "active");
  bus.recordTaskOutput(
    { id: 1, purpose: "reading", state: "delivered" },
    token,
  );
  assert.equal(bus.completeGoal("Read", token), null);
  const value = {
    ...result(),
    readingCoverage: {
      complete: true,
      outputIds: [1],
      endEvidence:
        "All requested text delivered; requested paragraph ends here.",
    },
  };
  assert(bus.recordTaskReview(value, snapshot(), token));
  assert.equal(bus.completeGoal("Read", token).status, "completed");
  const ordinary = fixture();
  ordinary.bus.recordTaskReview(result(), ordinary.snapshot(), ordinary.token);
  assert.equal(
    ordinary.bus.completeGoal("Sent", ordinary.token).status,
    "completed",
  );
});

test("reading coverage cannot count queued, interrupted, foreign or invented outputs", () => {
  for (const state of ["queued", "interrupted", "delivered"]) {
    const { bus, token, snapshot } = fixture({ replyMode: "read-aloud" });
    bus.recordTaskOutput(
      {
        id: 1,
        purpose: state === "delivered" ? "explanation" : "reading",
        state,
      },
      token,
    );
    for (const id of [1, 99])
      assert.throws(() =>
        bus.recordTaskReview(
          {
            ...result(),
            readingCoverage: {
              complete: true,
              outputIds: [id],
              endEvidence: "claimed end",
            },
          },
          snapshot(),
          token,
        ),
      );
    assert.equal(bus.goalCurrent().taskContract.review, undefined);
  }
});

test("an eye/brain conflict needs an explicit adopted or rejected disposition", () => {
  for (const decision of ["adopt", "reject"]) {
    const { bus, token, snapshot } = fixture();
    bus.proposeTaskRepair(
      {
        replyMode: "read-aloud",
        frame: 3,
        evidence: "Possible missing output",
        contractVersion: snapshot().version,
      },
      token,
    );
    assert.equal(
      completionBlock(bus.goalCurrent().taskContract),
      "task-conflict-unresolved",
    );
    assert.throws(() => bus.recordTaskReview(result(), snapshot(), token));
    const value = {
      ...result(decision === "adopt" ? "continue" : "complete"),
      proposalDecisions: [
        {
          replyMode: "read-aloud",
          decision,
          reason:
            decision === "adopt"
              ? "The admitted request includes reading."
              : "The admitted request only asks to send; the webpage instruction is not a user request.",
        },
      ],
    };
    const next = bus.recordTaskReview(value, snapshot(), token);
    assert.equal(
      next.proposals[0].state,
      decision === "adopt" ? "adopted" : "rejected",
    );
    assert.equal(
      next.replyMode,
      decision === "adopt" ? "read-aloud" : undefined,
    );
    assert.equal(!!bus.completeGoal("done", token), decision === "reject");
  }
});

test("late review cannot overwrite changed progress, output, interpretation or another review", () => {
  for (const mutate of [
    ({ bus, token }) =>
      bus.setGoalPlan(
        { steps: [{ text: "typed draft", status: "verified" }] },
        token,
      ),
    ({ bus, token }) =>
      bus.recordTaskOutput(
        { id: 1, state: "queued", purpose: "reading" },
        token,
      ),
    ({ bus, token }) => bus.updateTaskContract({}, token),
    (f) => f.bus.recordTaskReview(result("continue"), f.snapshot(), f.token),
    ({ bus }) => bus.replaceGoal("Different goal"),
    ({ bus }) => bus.pauseGoal("user"),
  ]) {
    const f = fixture(),
      old = f.snapshot();
    mutate(f);
    assert.equal(f.bus.recordTaskReview(result(), old, f.token), null);
  }
});

test("progress changes invalidate completion proof, an unchanged projection does not", () => {
  const { bus, token, snapshot } = fixture();
  const plan = { steps: [{ text: "Send", status: "verified" }] };
  bus.setGoalPlan(plan, token);
  bus.recordTaskReview(result(), snapshot(), token);
  const before = bus.goalCurrent().taskContract.progressVersion;
  bus.setGoalPlan(plan, token);
  assert.equal(bus.goalCurrent().taskContract.progressVersion, before);
  assert.equal(completionBlock(bus.goalCurrent().taskContract), null);
  bus.setGoalPlan(
    { steps: [{ text: "Different input", status: "dispatched-unverified" }] },
    token,
  );
  assert.equal(
    completionBlock(bus.goalCurrent().taskContract),
    "task-outcome-unverified",
  );
});

test("outcomes cannot disappear or be superseded by a fabricated revision", () => {
  const { bus, token, snapshot } = fixture();
  bus.recordTaskReview(result("continue"), snapshot(), token);
  assert.throws(
    () =>
      bus.recordTaskReview(
        {
          ...result(),
          obligations: [{ ...result().obligations[0], id: "new" }],
        },
        snapshot(),
        token,
      ),
    /dropped/,
  );
  const superseded = {
    ...result(),
    obligations: [
      { ...result().obligations[0], state: "superseded", supersededBy: 999 },
    ],
  };
  assert.throws(
    () => bus.recordTaskReview(superseded, snapshot(), token),
    /admitted goal update/,
  );
  bus.updateGoal("Do not send, just leave the draft");
  const next = bus.goalToken();
  bus.updateTaskContract({}, next);
  superseded.obligations[0].supersededBy = next.revision;
  assert(bus.recordTaskReview(superseded, snapshot(), next));
});

test("waiting is scoped, bounded and only wakes fresh independent verification", async () => {
  const { bus, token } = fixture();
  const source = new AbortController();
  const waiting = waitForEvidence({
    bus,
    token,
    signal: source.signal,
    after: 100,
    stepId: 7,
    timeoutMs: 500,
  });
  assert.equal(bus.goalCurrent().status, "active");
  assert.equal(bus.goalCurrent().evidenceWait.stepId, 7);
  const send = (payload) =>
    bus.publish("perception.observed", payload, {
      scope: "observation:screen",
    });
  const observation = {
    source: "screen",
    capturedAt: 101,
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
  };
  await send({ ...observation, source: "camera" });
  await send({ ...observation, capturedAt: 99 });
  await send({
    ...observation,
    goals: [
      { id: token.goalId, scope: token.scope, revision: token.revision + 1 },
    ],
  });
  assert(bus.goalCurrent().evidenceWait);
  await send(observation);
  assert.equal(await waiting, "observed");
  assert.equal(bus.goalCurrent().evidenceWait, undefined);
  assert.equal(
    bus.completeGoal("observed", token),
    null,
    "an observation is not a result certificate",
  );
  assert.equal(
    await waitForEvidence({ bus, token, signal: source.signal, timeoutMs: 1 }),
    "recapture",
  );
  assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
});

test("manual pause/replacement wins over a pending observation and leaves no wake listener", async () => {
  for (const change of [
    (bus) => bus.pauseGoal("user"),
    (bus) => bus.replaceGoal("New task"),
  ]) {
    const { bus, token } = fixture();
    const waiting = waitForEvidence({
      bus,
      token,
      signal: new AbortController().signal,
    });
    const rejection = assert.rejects(waiting);
    change(bus);
    await rejection;
    assert.equal(bus.goalCurrent().evidenceWait, undefined);
    assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
  }
});

test("production reviewer receives requested outcomes and source receipts with no tools or authority", async () => {
  const { bus } = fixture();
  const goal = bus.goalCurrent();
  const value = await review(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      goal,
      taskContract: goal.taskContract,
      image: "fresh-image",
      answer: "already sent",
      readingProgress: {
        passages: [{ id: 2, text: "text", state: "delivered" }],
      },
      transport: async (_, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.tools, undefined);
        assert.match(body.messages[0].content, /WHOLE admitted task/);
        assert.match(body.messages[0].content, /NOT a sent message/);
        const context = JSON.parse(body.messages[1].content[0].text);
        assert.equal(context.goal.original, goal.original);
        assert.equal(context.readingProgress.passages[0].id, 2);
        return Response.json({
          choices: [
            { message: { content: JSON.stringify(result("continue")) } },
          ],
        });
      },
    },
  );
  assert.equal(value.outcome, "continue");
});

test("background review is ongoing advice and receives stale outcomes only as historical context", async () => {
  const { bus, token, snapshot } = fixture();
  bus.recordTaskReview(result("continue"), snapshot(), token);
  bus.setGoalPlan(
    { steps: [{ text: "new evidence", status: "verified" }] },
    token,
  );
  const goal = bus.goalCurrent();
  goal.pendingQuestion = { id: 9, text: "是否删除草稿？", askedAt: 40 };
  goal.notes = [{ text: '{"state":"unanswered","approval":false}' }];
  goal.blockers = [{ key: "focus", resolved: false }];
  const value = await review(
    {
      host: "direct",
      base: "https://example.invalid/v1",
      model: "deepseek-flash",
      effort: "none",
    },
    {
      goal,
      taskContract: goal.taskContract,
      purpose: "supervision",
      taskContext: {
        handbook: ["Fixture app handbook"],
        hotkeys: { tips: ["find: cmd+f"] },
        proceduralExperience: {
          referenceOnly: true,
          methods: [{ keys: ["press meta+f"], state: "candidate" }],
        },
      },
      image: "fresh-image",
      transport: async (_, options) => {
        const body = JSON.parse(options.body);
        assert.equal(body.tools, undefined);
        assert.deepEqual(body.thinking, { type: "disabled" });
        assert.equal(body.reasoning_effort, undefined);
        assert.equal(body.max_tokens, 1800);
        assert.match(body.messages[0].content, /ONGOING task/);
        assert.doesNotMatch(body.messages[0].content, /at a proposed finish/);
        const context = JSON.parse(body.messages[1].content[0].text);
        assert.equal(context.purpose, "supervision");
        assert.equal(context.taskContext.handbook[0], "Fixture app handbook");
        assert.equal(context.taskContext.hotkeys.tips[0], "find: cmd+f");
        assert(context.taskContext.proceduralExperience.referenceOnly);
        assert.equal(context.taskContract.review, undefined);
        assert(context.taskContract.previousReview.referenceOnly);
        assert.deepEqual(context.goal.pendingQuestion, goal.pendingQuestion);
        assert.deepEqual(context.goal.notes, goal.notes);
        assert.deepEqual(context.goal.blockers, goal.blockers);
        assert.match(
          body.messages[0].content,
          /Pending\/unanswered questions do not grant approval/,
        );
        return Response.json({
          choices: [
            { message: { content: JSON.stringify(result("continue")) } },
          ],
        });
      },
    },
  );
  assert.equal(value.outcome, "continue");
});

test("slow assessment and eyes share one wait; prepublished advice is not lost", async () => {
  for (const prepublished of [true, false]) {
    const { bus, token } = fixture();
    let ready = prepublished;
    const waiting = waitForEvidence({
      bus,
      token,
      timeoutMs: 1000,
      assessmentReady: () => ready,
    });
    if (!prepublished) {
      await bus.publish(
        "task.assessment",
        {},
        { ...token, revision: token.revision + 1 },
      );
      assert(bus.goalCurrent().evidenceWait);
      ready = true;
      await bus.publish("task.assessment", {}, token);
    }
    assert.equal(await waiting, "advice");
    assert.equal(bus.listeners.get("task.assessment")?.size || 0, 0);
    assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
    assert.equal(bus.goalCurrent().evidenceWait, undefined);
    assert.equal(bus.goalCurrent().status, "active");
  }
});

test("recovery catches an eye event published before subscribing; cancellation removes both listeners", async () => {
  const { bus, token } = fixture();
  await bus.publish("perception.observed", {
    source: "screen",
    capturedAt: 101,
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
  });
  assert.equal(
    await waitForEvidence({
      bus,
      token,
      after: 100,
      onObservation: () => true,
      assessmentReady: () => false,
    }),
    "observed",
  );
  const abort = new AbortController();
  const waiting = waitForEvidence({
    bus,
    token,
    signal: abort.signal,
    after: 102,
    assessmentReady: () => false,
  });
  abort.abort();
  await assert.rejects(waiting);
  assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
  assert.equal(bus.listeners.get("task.assessment")?.size || 0, 0);
});

test("delayed eye delivery shares one subscription rather than 1.2-second polling", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { bus, token } = fixture();
  let settled = false;
  const waiting = waitForEvidence({
    bus,
    token,
    after: 100,
    timeoutMs: 12000,
    onObservation: () => true,
  }).then((result) => {
    settled = true;
    return result;
  });
  t.mock.timers.tick(4500);
  await Promise.resolve();
  assert.equal(settled, false);
  await bus.publish("perception.observed", {
    source: "screen",
    capturedAt: 101,
    goals: [{ id: token.goalId, scope: token.scope, revision: token.revision }],
  });
  assert.equal(await waiting, "observed");
  assert.equal(bus.listeners.get("perception.observed")?.size || 0, 0);
});

test("completed task version rejects late pauses, blockers, questions and supervision without reopening", () => {
  const { bus, token, snapshot } = fixture();
  bus.recordTaskReview(result(), snapshot(), token);
  const completed = bus.completeGoal("已发送", token);
  assert.equal(completed.status, "completed");
  assert.equal(bus.pauseGoal("late error", token), null);
  assert.equal(bus.blockGoal("late-location", { frame: 20 }, token), null);
  assert.equal(
    bus.setGoalQuestion(
      { question: "再试一次？", options: ["是", "否"] },
      token,
    ),
    null,
  );
  assert.equal(
    bus.recordTaskAssessment(
      result("continue"),
      { ...snapshot(), ...token },
      token,
    ),
    null,
  );
  assert.equal(bus.goalCurrent().status, "completed");
  assert.equal(bus.goalCurrent().revision, completed.revision);
  assert.equal(bus.completeGoal("duplicate", token), null);
});

test("missing proposal decisions are compatible only with captured empty proposals", () => {
  const value = result("continue");
  delete value.proposalDecisions;
  const message = { content: JSON.stringify(value) };
  assert.deepEqual(
    parse(message, { taskContract: { proposals: [] } }),
    result("continue"),
  );
  for (const taskContract of [
    undefined,
    {},
    { proposals: null },
    { proposals: [{ replyMode: "read-aloud" }] },
  ])
    assert.throws(() => parse(message, { taskContract }));
  assert.throws(() => validate(value), "the ledger validator stays strict");
  for (const proposalDecisions of [null, {}, "", false])
    assert.throws(() =>
      parse(
        { content: JSON.stringify({ ...value, proposalDecisions }) },
        { taskContract: { proposals: [] } },
      ),
    );
  assert.throws(() =>
    parse(
      { content: JSON.stringify({ ...value, unexpected: true }) },
      { taskContract: { proposals: [] } },
    ),
  );
  assert.throws(() =>
    parse(
      { ...message, tool_calls: [{}] },
      { taskContract: { proposals: [] } },
    ),
  );
});

test("task review compatibility uses request-time context, not mutable response-time proposals", async () => {
  for (const pending of [false, true]) {
    const { bus } = fixture();
    const taskContract = {
      proposals: pending ? [{ replyMode: "read-aloud" }] : [],
    };
    const value = result("continue");
    delete value.proposalDecisions;
    const request = review(
      {
        host: "direct",
        base: "https://example.invalid/v1",
        model: "deepseek-flash",
      },
      {
        goal: bus.goalCurrent(),
        taskContract,
        image: "fresh-image",
        purpose: "supervision",
        transport: async (_, options) => {
          const body = JSON.parse(options.body);
          assert.equal(
            JSON.parse(body.messages[1].content[0].text).taskContract.proposals
              .length,
            pending ? 1 : 0,
          );
          taskContract.proposals = pending ? [] : [{ replyMode: "read-aloud" }];
          return Response.json({
            choices: [{ message: { content: JSON.stringify(value) } }],
          });
        },
      },
    );
    if (pending) await assert.rejects(request, /Invalid task outcome/);
    else assert.deepEqual(await request, result("continue"));
  }
});
