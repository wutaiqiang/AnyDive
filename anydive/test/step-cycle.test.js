const test = require("node:test");
const assert = require("node:assert/strict");
const { StepCycle } = require("../app/pilot/step-cycle");
const { parse, planBatch } = require("../app/pilot/dsl");
const { parse: evidence, review } = require("../app/pilot/step-review");

function verifiedStep(
  cycle,
  commands,
  { app = "Browser", content, kind = "state-change" } = {},
) {
  const frame = cycle.memory.serial * 2 + 1;
  const id = cycle.begin({
    steps: parse(commands),
    frame: { frame, app },
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: parse(commands).length, requested: parse(commands).length },
    { sequence: frame, at: frame },
  );
  cycle.settle(
    cycle.ticket(
      { frame: frame + 1, frameTime: frame + 1, captureFence: frame, app },
      0,
    ),
    {
      outcome: "verified",
      evidence: "The dispatched effect is visible at its target",
      effect: {
        outcome: "verified",
        kind,
        target: "matched",
        observation: "new-result",
      },
      ...(content && { content }),
    },
  );
  return id;
}

test("verified preparation has no permanent future-content obligation, but edits and submissions do", () => {
  for (const [commands, kind, retained] of [
    ["click 100,200", "state-change", false],
    ["focus Browser", "state-change", false],
    ['focus_next "textfield:Search"', "state-change", false],
    ["press tab\nwait 200", "state-change", false],
    ["press escape", "state-change", false],
    ["hotkey cmd+t", "state-change", false],
    ["hotkey cmd+l", "state-change", false],
    ["press tab", "submission", true],
    ["press space", "state-change", true],
    ["hotkey cmd+s", "state-change", true],
    ["click 100,200", "submission", true],
    ['click 100,200\npaste "draft"', "state-change", true],
    ["press enter", "state-change", true],
    ['delete "item"\nclick 100,200', "state-change", true],
  ]) {
    const cycle = new StepCycle(
      {},
      { goalId: 1, revision: 1, scope: "desktop" },
    );
    verifiedStep(cycle, commands, {
      kind,
      content: {
        outcome: "incomplete",
        evidence: "Content still needs checking",
      },
    });
    assert.equal(cycle.contentChecks.length > 0, retained, commands);
    assert.equal(cycle.completionBlocked, retained, commands);
    assert.equal(cycle.memory.rows[0].status, "verified");
  }
});

test("historical content cannot be revived as the current prerequisite after newer verified work", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const old = verifiedStep(cycle, "click 100,200", {
    app: "Browser",
    kind: "submission",
    content: {
      outcome: "incomplete",
      evidence: "A delivered title needs repair",
    },
  });
  verifiedStep(cycle, 'paste "new draft"', { app: "Chat" });
  for (const app of ["Browser", "Chat"])
    assert.equal(
      cycle.reinspect({ frame: 8, frameTime: 8, captureFence: 3, app }, 0),
      false,
    );
  assert.equal(cycle.needsRepair, false);
  assert.equal(
    cycle.memory.rows.find((row) => row.id === old).status,
    "verified",
  );
  assert.equal(
    cycle.contentChecks.length,
    1,
    "a delivered-content obligation remains explicit",
  );
  assert.equal(cycle.completionBlocked, true);
});

test("current content reinspection is bound to the observed app, not another foreground", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  verifiedStep(cycle, "press enter", {
    app: "Chat",
    kind: "submission",
    content: { outcome: "incomplete", evidence: "Title prefix missing" },
  });
  assert.equal(
    cycle.reinspect(
      { frame: 3, frameTime: 3, captureFence: 1, app: "Browser" },
      0,
    ),
    false,
  );
  assert.equal(cycle.memory.rows[0].reinspectedAt, undefined);
  assert.equal(cycle.needsRepair, false);
});

for (const outcome of ["not-achieved", "uncertain"])
  test(`a ${outcome} content reinspection cannot downgrade a verified send or block independent input`, () => {
    const cycle = new StepCycle(
      {},
      { goalId: 1, revision: 1, scope: "desktop" },
    );
    verifiedStep(cycle, "press enter", {
      app: "Chat",
      kind: "submission",
      content: { outcome: "incomplete", evidence: "Title prefix missing" },
    });
    const original = structuredClone(cycle.memory.rows[0]);
    const frame = { frame: 3, frameTime: 3, captureFence: 1, app: "Chat" };
    assert(cycle.reinspect(frame, 0));
    cycle.settle(cycle.ticket(frame, 0), {
      outcome,
      evidence: "The title cannot be confirmed on this view",
      effect: {
        outcome,
        kind: "submission",
        target: "uncertain",
        observation: "none",
      },
      content: {
        outcome: "incomplete",
        evidence: "Title still needs checking",
      },
    });
    const row = cycle.memory.rows[0];
    assert.equal(row.status, "verified");
    assert.equal(row.outcome, original.outcome);
    assert.equal(row.evidence, original.evidence);
    assert.deepEqual(row.effect, original.effect);
    assert.equal(cycle.pending, null);
    assert.equal(cycle.needsRepair, false);
    assert.equal(cycle.memory.failures, 0);
    assert.equal(cycle.contentChecks.length, 1);
    assert(cycle.replays(parse("press enter"), "different expectation"));
    assert.equal(
      cycle.reinspect({ ...frame, frame: 4, frameTime: 4 }, 0),
      false,
    );
  });

test("changing apps while a content-only review is pending retains the confirmed effect", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  verifiedStep(cycle, "press enter", {
    app: "Chat",
    kind: "submission",
    content: { outcome: "uncertain", evidence: "Title too small to read" },
  });
  assert(
    cycle.reinspect(
      { frame: 3, frameTime: 3, captureFence: 1, app: "Chat" },
      0,
    ),
  );
  const ticket = cycle.ticket(
    { frame: 4, frameTime: 4, captureFence: 1, app: "Browser" },
    0,
  );
  assert.equal(ticket.fresh, false);
  cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Unrelated page text",
    content: { outcome: "complete", evidence: "Unrelated content" },
  });
  assert.equal(cycle.memory.rows[0].status, "verified");
  assert.equal(cycle.contentChecks.length, 1);
  assert.equal(cycle.needsRepair, false);
});

test("reinspection uses the verified destination app, not the app before switching", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const id = cycle.begin({
    steps: parse("switch Chat"),
    frame: { frame: 1, app: "Browser" },
    displayRevision: 0,
  });
  cycle.dispatched(id, { completed: 1, requested: 1 }, { sequence: 1, at: 1 });
  cycle.settle(
    cycle.ticket({ frame: 2, frameTime: 2, captureFence: 1, app: "Chat" }, 0),
    {
      outcome: "verified",
      evidence: "Chat foreground",
      content: { outcome: "uncertain", evidence: "Legacy content to inspect" },
    },
  );
  assert.equal(cycle.memory.rows[0].observedApp, "Chat");
  for (const app of [undefined, "Browser"])
    assert.equal(
      cycle.reinspect({ frame: 3, frameTime: 3, captureFence: 1, app }, 0),
      false,
    );
  assert.equal(
    cycle.reinspect(
      { frame: 3, frameTime: 3, captureFence: 1, app: "Chat" },
      0,
    ),
    true,
  );
});

test("partial or semantically unconfirmed preparation never erases content obligations", () => {
  for (const patch of [
    { partial: true },
    { effect: undefined },
    {
      effect: {
        kind: "state-change",
        target: "uncertain",
        observation: "none",
      },
    },
  ]) {
    const cycle = new StepCycle(
      {},
      { goalId: 1, revision: 1, scope: "desktop" },
    );
    verifiedStep(cycle, "click 100,200", {
      content: { outcome: "incomplete", evidence: "Still needs inspection" },
    });
    Object.assign(cycle.memory.rows[0], patch);
    assert.equal(cycle.contentChecks.length, 1);
    assert.equal(cycle.completionBlocked, true);
  }
});

test("unavailable, deferred and released content-only checks retain confirmed effects and unrelated failures", () => {
  for (const method of ["unavailable", "defer", "release"]) {
    const cycle = new StepCycle(
      {},
      { goalId: 1, revision: 1, scope: "desktop" },
    );
    verifiedStep(cycle, "press enter", {
      app: "Chat",
      kind: "submission",
      content: { outcome: "incomplete", evidence: "Missing title prefix" },
    });
    const original = structuredClone(cycle.memory.rows[0]);
    cycle.memory.failures = 1;
    const frame = { frame: 3, frameTime: 3, captureFence: 1, app: "Chat" };
    assert(cycle.reinspect(frame, 0));
    const ticket = cycle.ticket(frame, 0);
    if (method === "unavailable") cycle.settle(ticket, { unavailable: true });
    else if (method === "defer") cycle.defer(ticket);
    else cycle.releaseForRecovery("review deadline");
    assert.equal(cycle.pending, null);
    assert.equal(cycle.memory.failures, 1);
    assert.equal(cycle.memory.rows[0].status, "verified");
    assert.deepEqual(cycle.memory.rows[0].effect, original.effect);
    assert.equal(cycle.memory.rows[0].evidence, original.evidence);
    assert.equal(cycle.contentChecks.length, 1);
    assert.equal(
      cycle.reinspect({ ...frame, frame: 4, frameTime: 4 }, 0),
      false,
    );
  }
});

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

test("effect confirmation is independent of content and future work; completion awaits explicit content repair", () => {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const id = cycle.begin({
    expectation: "sent and NEXT draft present",
    target: "Group A",
    steps: parse("press enter"),
    frame: { frame: 1 },
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: 1, requested: 1 },
    { sequence: 1, at: 100 },
  );
  const verdict = {
    outcome: "verified",
    evidence: "New corresponding message in Group A, draft cleared",
    effect: {
      kind: "submission",
      target: "matched",
      observation: "new-result",
    },
    content: { outcome: "incomplete", evidence: "Second title prefix missing" },
    remaining: ["Repair title", "Write commentary", "Send sticker"],
  };
  let ticket = cycle.ticket({ frame: 2, frameTime: 101, captureFence: 1 }, 0);
  const result = cycle.settle(ticket, verdict);
  assert.equal(result.status, "verified");
  assert.equal(
    cycle.needsRepair,
    false,
    "no failed prerequisite blocks new commentary",
  );
  assert.equal(
    cycle.completionBlocked,
    true,
    "confirmed send is not content approval",
  );
  assert(cycle.replays(parse("press enter"), "different expectation"));
  assert.deepEqual(
    cycle.contentChecks.map((v) => v.stepId),
    [id],
  );
  for (let i = 2; i <= 16; i++) {
    const next = cycle.begin({
      steps: parse(`type "remaining ${i}"`),
      frame: { frame: i },
      displayRevision: 0,
    });
    cycle.dispatched(
      next,
      { completed: 1, requested: 1 },
      { sequence: i, at: 100 + i },
    );
    ticket = cycle.ticket(
      { frame: i + 1, frameTime: 101 + i, captureFence: i },
      0,
    );
    cycle.settle(ticket, {
      outcome: "verified",
      evidence: "Another draft visible",
    });
  }
  assert(
    cycle.contentChecks.some((v) => v.stepId === id),
    "receipt churn cannot drop content defect",
  );
  const next = cycle.begin({
    steps: parse('type "corrected title"'),
    frame: { frame: 20 },
    displayRevision: 0,
  });
  cycle.dispatched(
    next,
    { completed: 1, requested: 1 },
    { sequence: 20, at: 120 },
  );
  ticket = cycle.ticket({ frame: 21, frameTime: 121, captureFence: 20 }, 0);
  cycle.settle(ticket, {
    outcome: "verified",
    evidence: "Correction visible at Group A",
    resolvedContent: [
      { stepId: id, evidence: "Corrected second title visible in Group A" },
    ],
  });
  assert.equal(cycle.contentChecks.length, 0);
  assert.equal(cycle.completionBlocked, false);
});

test("old bubbles, wrong targets, stale frames and invented repair IDs never pass the evidence contract", () => {
  const base = {
    outcome: "verified",
    evidence: "Green message visible",
    effect: {
      kind: "submission",
      target: "matched",
      observation: "new-result",
    },
  };
  for (const patch of [
    { effect: { ...base.effect, target: "mismatched" } },
    { effect: { ...base.effect, target: "uncertain" } },
    { effect: { ...base.effect, observation: "current-result" } },
    { effect: { ...base.effect, observation: "none" } },
    { resolvedContent: [{ stepId: 99, evidence: "imagined" }] },
  ])
    assert.throws(() =>
      evidence({ content: JSON.stringify({ ...base, ...patch }) }),
    );
  assert.equal(
    evidence(
      {
        content: JSON.stringify({
          ...base,
          effect: { ...base.effect, observation: "current-result" },
        }),
      },
      { reconciling: true },
    ).outcome,
    "verified",
  );
  const { cycle } = setup();
  const stale = cycle.ticket({ frame: 2, captureFence: 2, frameTime: 101 }, 0);
  cycle.settle(stale, {
    ...base,
    content: { outcome: "incomplete", evidence: "Old bad text" },
  });
  assert.equal(cycle.contentChecks.length, 0);
  assert(cycle.pending);
});

test("owner continue admits one fresh read-only reconciliation of a negative receipt, never old input", () => {
  const { cycle, memory, token } = setup();
  cycle.settle(cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0), {
    outcome: "not-achieved",
    evidence: "Expected next draft absent",
  });
  const resumed = new StepCycle(memory, {
    ...token,
    revision: token.revision + 1,
  });
  assert(resumed.resume(0));
  assert.equal(resumed.pending.steps, undefined);
  const at = resumed.pending.resumedAt;
  resumed.settle(
    resumed.ticket({ frame: 3, frameTime: at + 1, captureFence: 4 }, 0),
    { outcome: "verified", evidence: "Actual earlier effect confirmed now" },
  );
  assert.equal(resumed.needsRepair, false);
  assert.equal(resumed.resume(0), false);
  const rebuilt = new StepCycle(memory, {
    ...token,
    revision: token.revision + 1,
  });
  assert.equal(rebuilt.resume(0), false);
});

test("typed effect outcome, not an erroneous future expectation, drives the local verdict", () => {
  const { cycle } = setup();
  const value = {
    outcome: "not-achieved",
    evidence: "Actual corresponding submission visible; future draft absent",
    effect: {
      outcome: "verified",
      kind: "submission",
      target: "matched",
      observation: "new-result",
    },
    content: { outcome: "incomplete", evidence: "Title prefix missing" },
    remaining: ["Next draft"],
  };
  assert.equal(
    evidence({ content: JSON.stringify(value) }).outcome,
    "verified",
  );
  const row = cycle.settle(
    cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0),
    value,
  );
  assert.equal(row.status, "verified");
  assert.equal(cycle.needsRepair, false);
  assert.equal(cycle.completionBlocked, true);
});

test("unclear content receives at most one fresh read-only double check without replaying input", () => {
  const { cycle } = setup();
  cycle.settle(cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0), {
    outcome: "verified",
    evidence: "Submission visible",
    content: { outcome: "uncertain", evidence: "Text too small to read" },
  });
  const frame = { frame: 3, captureFence: 3, frameTime: 102 };
  assert(cycle.reinspect(frame, 0));
  assert.equal(cycle.pending.steps, undefined);
  cycle.settle(cycle.ticket(frame, 0), {
    outcome: "verified",
    evidence: "Corresponding text now readable",
    content: { outcome: "complete", evidence: "Full title matches" },
  });
  assert.equal(cycle.contentChecks.length, 0);
  assert.equal(cycle.completionBlocked, false);
  assert.equal(
    cycle.reinspect({ ...frame, frame: 4, frameTime: 103 }, 0),
    false,
  );
});

test("malformed content metadata cannot undo a well-formed confirmed effect or waive content checking", () => {
  const { cycle } = setup();
  const value = evidence({
    content: JSON.stringify({
      outcome: "not-achieved",
      evidence: "New corresponding message at intended destination",
      effect: {
        outcome: "verified",
        kind: "submission",
        target: "matched",
        observation: "new-result",
      },
      content: { outcome: "complete" },
    }),
  });
  assert.equal(value.outcome, "verified");
  assert.equal(value.content.outcome, "uncertain");
  const row = cycle.settle(
    cycle.ticket({ frame: 2, captureFence: 3, frameTime: 101 }, 0),
    value,
  );
  assert.equal(row.status, "verified");
  assert.equal(cycle.needsRepair, false);
  assert.equal(cycle.completionBlocked, true);
});

function loadingCycle(
  command = 'hotkey cmd+t\npaste "https://example.test/"\npress enter\ninspect',
) {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const steps = parse(command);
  const id = cycle.begin({
    steps,
    frame: { frame: 1, app: "Safari" },
    image: "before",
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: steps.length, requested: steps.length },
    { sequence: 1, at: 1000 },
  );
  cycle.pending.reviewDeadline = 9000;
  const ticket = (at, frame = 2) =>
    cycle.ticket({ frame, frameTime: at, captureFence: 1, app: "Safari" }, 0);
  return { cycle, ticket };
}

test("early browser failure remains local until a fresh sample verifies it, with no replay or failure budget", () => {
  const { cycle, ticket } = loadingCycle();
  const pending = cycle.pending;
  const early = cycle.settle(
    ticket(1030),
    { outcome: "not-achieved", evidence: "Still on start page" },
    { app: "Safari", now: 1100 },
  );
  assert.equal(early.settling, true);
  assert.equal(early.settleAt, 1800);
  assert.equal(cycle.pending, pending);
  assert.equal(cycle.memory.failures, 0);
  assert.equal(early.observations, 0);
  assert.equal(pending.reviewDeadline, 9000);
  const final = cycle.settle(
    ticket(1900, 3),
    { outcome: "verified", evidence: "Requested homepage visible" },
    { app: "Safari", now: 2000 },
  );
  assert.equal(final.status, "verified");
  assert.equal(final.observations, 1);
  assert.equal(cycle.pending, null);
  assert.equal(cycle.memory.rows.length, 1);
});

test("grounded browser navigation gets a fresh sample without requiring model loading metadata", () => {
  const f = loadingCycle("click 400,300");
  f.cycle.pending.navigation = true;
  const row = f.cycle.settle(
    f.ticket(1200),
    { outcome: "not-achieved", evidence: "Still shows the article list" },
    { app: "Safari", now: 2700 },
  );
  assert.equal(row.settling, true);
  assert.equal(
    row.settleAt,
    2700,
    "the observer already paid the grace interval",
  );
  assert.equal(f.cycle.memory.failures, 0);
  assert.equal(f.cycle.pending.row.observations, 0);

  const unknown = loadingCycle("click 400,300");
  assert.equal(
    unknown.cycle.settle(
      unknown.ticket(1200),
      { outcome: "not-achieved", evidence: "Control still visible" },
      { app: "Safari", now: 2700 },
    ).settling,
    undefined,
    "an arbitrary click is not a known navigation",
  );
});

test("a slow observer does not age an early screenshot into proof of navigation failure", () => {
  const f = loadingCycle();
  const early = f.cycle.settle(
    f.ticket(1200),
    {
      outcome: "not-achieved",
      evidence: "Old screenshot still shows the start page",
    },
    { app: "Safari", now: 6100 },
  );
  assert.equal(early.settling, true);
  assert.equal(
    early.settleAt,
    6100,
    "recapture now, do not sleep after the model wait",
  );
  assert.equal(f.cycle.pending.reviewDeadline, 9000, "no deadline extension");
  assert.equal(f.cycle.memory.failures, 0);
  const current = f.cycle.settle(
    f.ticket(6200, 3),
    {
      outcome: "not-achieved",
      evidence: "Fresh screenshot still shows the start page",
    },
    { app: "Safari", now: 6500 },
  );
  assert.equal(
    current.settling,
    undefined,
    "a genuinely late observation is not an early sample",
  );
  assert.equal(current.status, "not-achieved");
});

test("local browser settling is bounded by samples, shared deadline and explicit passive wait", () => {
  const { cycle, ticket } = loadingCycle();
  const result = {
    outcome: "uncertain",
    readiness: "loading",
    evidence: "Loading indicator visible",
  };
  for (const [at, frame] of [
    [1030, 2],
    [1900, 3],
  ]) {
    assert.equal(
      cycle.settle(ticket(at, frame), result, { app: "Safari", now: at + 100 })
        .settling,
      true,
    );
    assert.equal(cycle.memory.failures, 0);
    assert.equal(cycle.pending.reviewDeadline, 9000);
  }
  assert.equal(
    cycle.settle(ticket(2400, 4), result, { app: "Safari", now: 2500 })
      .settling,
    undefined,
  );
  assert.equal(cycle.pending.row.observations, 1);
  assert.equal(cycle.pending.row.settlementObservations, 2);
  for (const { command, now, capturedAt = 1030, deadline } of [
    {
      command:
        'hotkey cmd+t\npaste "https://example.test/"\npress enter\nwait 1800\ninspect',
      now: 1100,
    },
    { now: 5100, capturedAt: 5050 },
    { now: 1100, deadline: 1200 },
  ]) {
    const f = loadingCycle(command);
    if (deadline) f.cycle.pending.reviewDeadline = deadline;
    const r = f.cycle.settle(
      f.ticket(capturedAt),
      { outcome: "not-achieved", evidence: "Start page remains" },
      { app: "Safari", now },
    );
    assert.equal(r.settling, undefined);
    assert.equal(r.status, "not-achieved");
  }
});

test("settling never rewrites explicit errors, mismatches, sends, stale or partial evidence", () => {
  for (const variant of [
    "error",
    "mismatch",
    "send",
    "stale",
    "partial",
    "unknown-app",
    "unavailable",
    "reconciling",
  ]) {
    const f = loadingCycle(
      variant === "send" ? 'paste "hello"\npress enter' : undefined,
    );
    const result = { outcome: "not-achieved", evidence: "Visible failure" };
    if (variant === "error") result.readiness = "failed";
    if (variant === "mismatch")
      result.effect = {
        kind: "state-change",
        target: "mismatched",
        observation: "none",
        outcome: "not-achieved",
      };
    if (variant === "unavailable") result.unavailable = true;
    const ticket = f.ticket(1030);
    if (variant === "stale") ticket.fresh = false;
    if (variant === "partial") ticket.partial = true;
    if (variant === "reconciling") ticket.reconciling = true;
    const row = f.cycle.settle(ticket, result, {
      app: variant === "unknown-app" ? "Ledger Live" : "Safari",
      now: 1100,
    });
    assert.equal(row.settling, undefined, variant);
    assert.equal(row.settlementObservations, undefined, variant);
  }
  assert.throws(() =>
    evidence({
      content: JSON.stringify({
        outcome: "verified",
        evidence: "ready",
        readiness: "loading",
      }),
    }),
  );
  assert.throws(() =>
    evidence({
      content: JSON.stringify({
        outcome: "uncertain",
        evidence: "",
        readiness: "whatever",
      }),
    }),
  );
  assert.equal(
    evidence({
      content: JSON.stringify({
        outcome: "uncertain",
        evidence: "Loading",
        readiness: "loading",
      }),
    }).readiness,
    "loading",
  );
});
