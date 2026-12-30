const test = require("node:test");
const assert = require("node:assert/strict");
const { StepCycle } = require("../app/pilot/step-cycle");
const { parse, planBatch } = require("../app/pilot/dsl");
const { parse: evidence, review } = require("../app/pilot/step-review");

test("expect is bounded metadata, not a desktop input or a bypass around DSL barriers", () => {
  const steps = parse('expect "Search results are visible"\ntype "Alice"');
  assert.deepEqual(steps, [{ action: "type", text: "Alice" }]);
  assert.equal(steps.expectation, "Search results are visible");
  for (const input of [
    'click 1,2\nexpect "too late"',
    'expect "one"\nexpect "two"\nclick 1,2',
    'expect "success"\ndone "finished"',
    'expect "two\\nlines"\nclick 1,2',
    'expect "' + "x".repeat(321) + '"\nclick 1,2',
  ])
    assert.throws(() => parse(input));
  assert.throws(() => planBatch('expect "No commands"'));
  const planned = planBatch(
    'expect "Next page"\nclick 1,2\nscroll 400',
    "darwin",
  );
  assert.equal(planned.steps.expectation, "Next page");
  assert.equal(planned.steps.length, 1);
  assert.match(planned.discarded, /scroll/);
});

function setup() {
  const memory = {};
  const token = { goalId: 1, revision: 2, scope: "desktop" };
  const cycle = new StepCycle(memory, token);
  const id = cycle.begin({
    expectation: "The intended chat is open",
    steps: parse("click 100,200"),
    frame: { frame: 1 },
    image: "private pixels",
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: 1, requested: 1 },
    { sequence: 3, at: 100 },
  );
  return { memory, cycle, token };
}

test("an unknown structured dispatch stays pending even with completed=0", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const id = cycle.begin({
    steps: parse('activate "button:Send"'),
    frame: { frame: 1 },
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    {
      completed: 0,
      requested: 1,
      error: "Native result unavailable",
      effectIds: [9],
      effects: [{ id: 9, state: "unknown" }],
    },
    { sequence: 3, at: 100 },
  );
  assert.equal(cycle.pending.row.status, "pending");
  assert.equal(cycle.pending.row.actions.length, 1);
  assert.deepEqual(cycle.pending.effectIds, [9]);
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  assert(ticket.fresh);
  assert.equal(
    cycle.settle(ticket, {
      outcome: "verified",
      evidence: "Sent message visible",
    }).status,
    "verified",
  );
});

test("post-dispatch frame identity, not changed pixels, gates step verification", () => {
  for (const [frame, revision] of [
    [{ frame: 1, captureFence: 3, frameTime: 101 }, 0],
    [{ frame: 2, captureFence: 2, frameTime: 101 }, 0],
    [{ frame: 2, captureFence: 3, frameTime: 99 }, 0],
    [{ frame: 2, captureFence: 3, frameTime: 101 }, 1],
    [{ frame: 2 }, 0],
  ]) {
    const { cycle } = setup();
    const ticket = cycle.ticket(frame, revision);
    assert.equal(ticket.fresh, false);
    const row = cycle.settle(ticket, {
      outcome: "verified",
      evidence: "STALE",
    });
    assert.equal(row.status, "pending");
    assert.equal(row.evidence, "");
  }
  const { cycle, memory } = setup();
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  assert(ticket.fresh);
  assert.equal(
    cycle.settle(ticket, {
      outcome: "verified",
      evidence: "Chat header matches",
    }).status,
    "verified",
  );
  assert.equal(cycle.pending, null);
  assert.doesNotMatch(JSON.stringify(memory), /private pixels/);
  assert.equal(
    cycle.settle(ticket, { outcome: "not-achieved", evidence: "late" }),
    null,
  );
});

test("new worker keeps historical progress but cannot restore old image/commit authority", () => {
  const { cycle, memory, token } = setup();
  const next = new StepCycle(memory, { ...token, revision: 3 });
  assert.equal(next.pending, null);
  assert.equal(next.context().steps[0].status, "interrupted");
  const other = new StepCycle(memory, { ...token, goalId: 2 });
  assert.deepEqual(other.context().steps, []);
  assert.equal(cycle.token.goalId, 1);
});

test("interrupted steps reconcile current state using fresh acquisition, not a fabricated before frame or dispatch boundary", () => {
  const { memory, token } = setup();
  const cycle = new StepCycle(memory, { ...token, revision: 3 });
  assert(cycle.resume(7));
  assert.equal(cycle.pending.image, undefined);
  assert.equal(cycle.pending.boundary, undefined);
  assert.equal(cycle.missingBoundary, false);
  const at = cycle.pending.resumedAt;
  assert.equal(
    cycle.ticket({ frame: 1, frameTime: at - 1, captureFence: 0 }, 7).fresh,
    false,
  );
  assert.equal(
    cycle.ticket({ frame: 1, frameTime: at + 1, captureFence: 0 }, 8).fresh,
    false,
  );
  const ticket = cycle.ticket(
    { frame: 1, frameTime: at + 1, captureFence: 0 },
    7,
  );
  assert(ticket.fresh);
  assert(ticket.reconciling);
  const result = cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Intended chat header visible now",
  });
  assert.equal(result.evidenceSource, "current-state");
  assert.equal(cycle.completionBlocked, false);
});

test("failed/stale reviews cannot retain questions or count as visible mismatch evidence", () => {
  const { cycle } = setup();
  const clarification = {
    reason: "ambiguous-target",
    question: "哪个联系人？",
    options: ["甲", "乙"],
  };
  const one = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  cycle.settle(one, {
    outcome: "uncertain",
    evidence: "Two matching names",
    clarification,
  });
  assert.equal(
    cycle.pending.row.clarification.question,
    clarification.question,
  );
  const two = cycle.ticket({ frame: 3, captureFence: 3, frameTime: 102 }, 0);
  const row = cycle.settle(two, {
    outcome: "verified",
    evidence: "not usable",
    unavailable: true,
    clarification,
  });
  assert.equal(row.status, "pending");
  assert.equal(row.observations, 1);
  assert.equal(row.reviewFailures, 1);
  assert.equal(row.clarification, undefined);
  assert.equal(row.evidence, "");
});

test("resuming a step cannot substitute a camera or another display for the original desktop source", () => {
  const memory = {};
  const token = { goalId: 1, revision: 1, scope: "desktop" };
  const first = new StepCycle(memory, token);
  first.begin({
    steps: parse('type "hello"'),
    frame: { frame: 1, lane: "screen", displayId: 1 },
    image: "private-before",
  });
  const next = new StepCycle(memory, { ...token, revision: 2 });
  next.resume(0);
  const sample = {
    frame: 2,
    frameTime: next.pending.resumedAt + 1,
    captureFence: 1,
    lane: "screen",
    displayId: 1,
  };
  assert.equal(next.ticket(sample, 0).fresh, true);
  assert.equal(next.ticket({ ...sample, lane: "camera" }, 0).fresh, false);
  assert.equal(next.ticket({ ...sample, displayId: 2 }, 0).fresh, false);
});

test("only actual dispatched prefixes are supplied to the eye after partial input", () => {
  const cycle = new StepCycle({}, { goalId: 1, scope: "desktop", revision: 1 });
  const id = cycle.begin({
    steps: parse('type "hello"\npress enter'),
    frame: { frame: 1 },
    image: "before",
  });
  cycle.dispatched(
    id,
    { completed: 1, requested: 2, interrupted: true },
    { sequence: 1, at: 10 },
  );
  assert.deepEqual(cycle.pending.row.actions, ["type [5 chars]"]);
  assert.equal(cycle.pending.row.partial, true);
});

test("navigation during review retires only the sample, not the dispatched receipt or remaining goal", () => {
  const { cycle } = setup();
  const pending = cycle.pending;
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  const row = cycle.defer(ticket);
  assert.equal(row.contextRefreshes, 1);
  assert.equal(row.observations, 0);
  assert.equal(row.status, "pending");
  assert.equal(cycle.pending, pending);
  assert.equal(cycle.completionBlocked, true);
  assert.equal(
    cycle.settle(ticket, { outcome: "verified", evidence: "late old page" }),
    null,
  );
  const fresh = cycle.ticket({ frame: 3, captureFence: 4, frameTime: 102 }, 0);
  assert.equal(
    cycle.settle(fresh, {
      outcome: "verified",
      evidence: "Current page shows expected result",
    }).status,
    "verified",
  );
  assert.equal(cycle.completionBlocked, false);
});

test("step memory is bounded, preserves verified milestones and rejects unverifiable success", () => {
  const memory = {};
  const cycle = new StepCycle(memory, {
    goalId: 1,
    scope: "desktop",
    revision: 1,
  });
  for (let i = 1; i <= 30; i++) {
    const id = cycle.begin({
      expectation: `item ${i} visible`,
      steps: parse(`type "${i}"`),
      frame: { frame: i },
      image: "pixels",
      displayRevision: 0,
    });
    cycle.dispatched(
      id,
      { completed: 1, requested: 1 },
      { sequence: i, at: i },
    );
    const ticket = cycle.ticket(
      { frame: i + 1, captureFence: i, frameTime: i + 1 },
      0,
    );
    assert.equal(
      cycle.settle(ticket, { outcome: "verified", evidence: "matching item" })
        .status,
      "verified",
    );
  }
  const rows = cycle.context().steps;
  assert.equal(rows.length, 12);
  assert.equal(rows[0].id, 1);
  assert.equal(rows.at(-1).id, 30);
  assert.doesNotMatch(JSON.stringify(cycle.context()), /signature|pixels/);
  assert(cycle.replays(parse('type "30"'), "item 30 visible"));
  assert(!cycle.replays(parse('type "31"'), "item 31 visible"));
});

test("review output cannot request tools, smuggle plans or assert success without evidence", () => {
  assert.equal(
    evidence({ content: '{"outcome":"verified","evidence":"draft visible"}' })
      .outcome,
    "verified",
  );
  for (const message of [
    { content: '{"outcome":"verified","evidence":""}' },
    { content: '{"outcome":"verified","evidence":"yes","commands":"click"}' },
    { content: '{"outcome":"verified","evidence":"yes"}', tool_calls: [{}] },
  ])
    assert.throws(() => evidence(message));
  const clarification = {
    reason: "ambiguous-target",
    question: "哪个联系人？",
    options: ["甲", "乙"],
  };
  assert.equal(
    evidence({
      content: JSON.stringify({
        outcome: "uncertain",
        evidence: "Two matching recipients",
        clarification,
      }),
    }).clarification.question,
    clarification.question,
  );
  for (const value of [
    { outcome: "verified", evidence: "Visible", clarification },
    { outcome: "uncertain", evidence: "", clarification },
    {
      outcome: "uncertain",
      evidence: "Network failed",
      clarification: { ...clarification, reason: "timeout" },
    },
  ])
    assert.throws(() => evidence({ content: JSON.stringify(value) }));
});

test("negative evidence blocks completion until new verified progress, including across copy and worker restart", () => {
  const { cycle, memory, token } = setup();
  cycle.settle(cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0), {
    outcome: "not-achieved",
    evidence: "Search results, not the intended chat",
  });
  assert.equal(cycle.pending, null);
  assert(cycle.completionBlocked);
  assert.equal(cycle.begin({ steps: parse("hotkey cmd+c") }), null);
  assert(cycle.completionBlocked);
  const resumed = new StepCycle(memory, { ...token, revision: 3 });
  assert(resumed.completionBlocked);
  const id = resumed.begin({
    expectation: "The intended chat is open",
    steps: parse("click 600,200"),
    frame: { frame: 3 },
    image: "new pixels",
    displayRevision: 0,
  });
  resumed.dispatched(
    id,
    { completed: 1, requested: 1 },
    { sequence: 4, at: 102 },
  );
  resumed.settle(
    resumed.ticket({ frame: 4, captureFence: 4, frameTime: 103 }, 0),
    {
      outcome: "verified",
      evidence: "Intended chat header visible",
    },
  );
  assert.equal(resumed.completionBlocked, false);
});

test("a prepared but undispatched step is not evidence of success", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const id = cycle.begin({ steps: parse('type "hello"'), frame: { frame: 1 } });
  cycle.dispatched(id, { completed: 0, requested: 1, error: "cancelled" });
  assert.equal(cycle.pending, null);
  assert(cycle.completionBlocked);
});

test("step reviewer uses the actual model adapter, bounded output, correlation and cancellation", async () => {
  const controller = new AbortController();
  const step = {
    id: 3,
    goalId: 6,
    revision: 2,
    scope: "desktop",
    dispatchedFrame: 10,
    observedFrame: 11,
  };
  let payload;
  const route = {
    host: "ollama",
    base: "http://localhost:11434/v1",
    model: "fixture",
  };
  const result = await review(route, {
    step,
    expectation: "Intended chat open",
    target: "Confirmed contact search result",
    actions: ["click 100,200"],
    partial: false,
    request: "Send to the confirmed contact",
    before: "before",
    after: "after",
    signal: controller.signal,
    transport: async (url, options) => {
      payload = JSON.parse(options.body);
      return Response.json({
        choices: [
          {
            message: {
              content:
                '{"outcome":"verified","evidence":"Chat header matches"}',
            },
          },
        ],
      });
    },
  });
  assert.equal(result.outcome, "verified");
  assert.equal(payload.max_tokens, 512);
  assert.equal(payload.tools, undefined);
  const content = payload.messages[1].content;
  assert.deepEqual(JSON.parse(content[0].text).step, step);
  assert.equal(
    JSON.parse(content[0].text).target,
    "Confirmed contact search result",
  );
  assert.equal(JSON.parse(content[0].text).expectation, "Intended chat open");
  assert.match(
    payload.messages[0].content,
    /category\/tab can succeed at its corresponding list/,
  );
  assert.match(
    payload.messages[0].content,
    /target is a proposed immediate control, not proof/,
  );
  assert.deepEqual(
    content.slice(1).map((part) => part.image_url.url),
    ["before", "after"],
  );
  controller.abort();
  await assert.rejects(
    review(route, {
      before: "before",
      after: "after",
      signal: controller.signal,
      transport: async () => {
        throw Error("Must not reach network after cancellation");
      },
    }),
    { name: "AbortError" },
  );
});

test("microcycle preserves preparation, real dispatch, capture and review times without fabricating success", () => {
  const { cycle } = setup();
  const before = cycle.context().steps[0];
  const preparedAt = before.timing.preparedAt;
  assert.equal(before.timing.dispatchedAt, 100);
  assert.equal(
    before.timing.clockSession,
    require("../app/system-clock").clockSession,
  );
  assert.equal(before.reviewTiming, undefined);
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  const row = cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Target header visible",
  });
  assert.equal(row.timing.preparedAt, preparedAt);
  assert.equal(row.timing.dispatchedAt, 100);
  assert.equal(row.reviewTiming.capturedAt, 101);
  assert(row.reviewTiming.reviewedAt >= preparedAt);
  assert.equal(row.reviewTiming.clockSession, row.timing.clockSession);
  assert.equal(row.status, "verified");
  const missing = new StepCycle(
    {},
    { goalId: 2, revision: 1, scope: "desktop" },
  );
  const id = missing.begin({ steps: parse("click 1,2"), frame: { frame: 1 } });
  missing.dispatched(id, { requested: 1, completed: 1 });
  const result = missing.settle(missing.ticket({ frame: 2 }, undefined), {
    outcome: "verified",
    evidence: "cannot prove a fresh sample",
  });
  assert.equal(result.timing.dispatchedAt, undefined);
  assert.equal(result.reviewTiming.capturedAt, undefined);
  assert.equal(result.status, "pending");
  assert.equal(result.evidence, "");
});

test("an inconclusive step releases planning, not its receipt or success state", () => {
  const { cycle } = setup();
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  const original = cycle.pending.row;
  const row = cycle.releaseForRecovery("step-review-timeout");
  assert.equal(cycle.pending, null);
  assert.equal(row.status, "unverified");
  assert.equal(row.outcome, "uncertain");
  assert.equal(row.frame, original.frame);
  assert(cycle.completionBlocked);
  assert.equal(
    cycle.settle(ticket, { outcome: "verified", evidence: "late" }),
    null,
  );
  const next = cycle.begin({
    steps: parse("hotkey cmd+f"),
    frame: { frame: 3 },
  });
  assert(next > row.id, "a materially different fresh-frame repair can start");
  assert.equal(cycle.context().steps[0].status, "unverified");
});

test("verified recovery ends a local replay veto without erasing the old uncertain receipt", () => {
  const { cycle } = setup();
  cycle.releaseForRecovery("observer-unavailable");
  assert(cycle.needsRepair);
  assert(cycle.repeatsUnverified(parse("click 100,200")));
  const id = cycle.begin({
    expectation: "Find panel visible",
    steps: parse("hotkey cmd+f"),
    frame: { frame: 3 },
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: 1, requested: 1 },
    { sequence: 4, at: 104 },
  );
  cycle.settle(cycle.ticket({ frame: 4, captureFence: 4, frameTime: 105 }, 0), {
    outcome: "verified",
    evidence: "Find field visible in the current page",
  });
  assert.equal(cycle.needsRepair, false);
  assert.equal(cycle.repeatsUnverified(parse("click 100,200")), false);
  assert.equal(cycle.context().steps[0].status, "unverified");
});

test("a settled early negative can be reinspected once against a later frame without replay", () => {
  const { cycle } = setup();
  cycle.settle(cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0), {
    outcome: "not-achieved",
    evidence: "Loading page still visible",
  });
  assert(cycle.needsRepair);
  assert.equal(cycle.reinspect({ frame: 2, frameTime: 101 }, 0), false);
  const frame = { frame: 3, frameTime: 150, captureFence: 3 };
  assert(cycle.reinspect(frame, 0));
  const ticket = cycle.ticket(frame, 0);
  assert(ticket.fresh);
  assert(ticket.reconciling);
  assert.equal(ticket.before, undefined);
  assert.equal(
    cycle.pending.steps,
    undefined,
    "old input authority is not restored",
  );
  const result = cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Requested page has finished loading",
  });
  assert.equal(result.evidenceSource, "current-state");
  assert.equal(cycle.needsRepair, false);
  assert.equal(
    cycle.reinspect({ frame: 4, frameTime: 200, captureFence: 3 }, 0),
    false,
  );
});

test("current-state reinspection does not turn uncertainty into success or repeat on every capture", () => {
  const { cycle } = setup();
  cycle.settle(cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0), {
    outcome: "not-achieved",
    evidence: "Not open",
  });
  const frame = { frame: 3, frameTime: 150, captureFence: 3 };
  assert(cycle.reinspect(frame, 0));
  cycle.settle(cycle.ticket(frame, 0), {
    outcome: "not-achieved",
    evidence: "Still not open",
  });
  assert.equal(
    cycle.reinspect({ frame: 4, frameTime: 200, captureFence: 3 }, 0),
    false,
  );
  assert(cycle.completionBlocked);
});

test("an already reconciled receipt cannot buy another inspection through recovery exhaustion", () => {
  const { cycle } = setup();
  assert(cycle.reconcileCurrent(0));
  const row = cycle.releaseForRecovery("step-evidence-exhausted");
  assert.equal(row.reconciliations, 1);
  assert.equal(row.status, "unverified");
  assert.equal(
    cycle.reinspect(
      { frame: 4, frameTime: performance.now() + 1, captureFence: 3 },
      0,
    ),
    false,
  );
  assert.equal(cycle.pending, null);
  assert(cycle.completionBlocked);
});

test("recovery splits browser preparation from dependent typing without weakening syntax or deletion checks", () => {
  const plan = planBatch(
    'expect "Open selected article"\ntarget "Article title"\nhotkey cmd+f\ntype "Second article"\npress enter',
    "darwin",
    false,
    true,
  );
  assert.equal(plan.commands, "hotkey cmd+f");
  assert.equal(plan.steps.expectation, undefined);
  assert.deepEqual(plan.steps, [{ action: "hotkey", text: "meta+f" }]);
  assert.match(plan.discarded, /type/);
  assert.equal(plan.barrier, "recovery-preparation");
  assert.throws(() =>
    planBatch("hotkey cmd+f\ntype invalid", "darwin", false, true),
  );
  assert.throws(() =>
    planBatch("hotkey cmd+f\nkeydown cmd", "darwin", false, true),
  );
  assert.equal(
    planBatch('type "not a focus repair"', "darwin", false, true).commands,
    undefined,
  );
});

test("generic verified structured evidence preserves adapter identity and progresses without another visual claim", () => {
  const { cycle } = setup();
  const ticket = cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0);
  const result = cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Native search field expanded",
    evidenceSource: "structured-state",
    adapterSource: "native-ax",
  });
  assert.equal(result.status, "verified");
  assert.equal(result.evidenceSource, "structured-state");
  assert.equal(result.adapterSource, "native-ax");
  assert.equal(cycle.pending, null);
});
