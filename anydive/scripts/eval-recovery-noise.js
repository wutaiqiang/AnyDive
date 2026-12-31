// Offline fault injection against production components. No model/API/desktop
// access. Virtual milliseconds below describe schedules, NOT real latency.
const assert = require("node:assert/strict");
const {
  ExecutionRecovery,
  TaskSupervisor,
} = require("../app/pilot/response-loops");
const { HarnessBus } = require("../app/harness/bus");
const { parse, planBatch } = require("../app/pilot/dsl");
const { compile } = require("../app/pilot/desktop-actions");
const { execute } = require("../app/pilot/execute");
const tick = () => new Promise(setImmediate);

function random(seed) {
  let value = seed >>> 0 || 1;
  return (max) => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) % max;
  };
}

function fixture(seed, Recovery = ExecutionRecovery) {
  const pick = random(seed),
    trace = [],
    memory = {},
    events = [];
  let now = 1000,
    frame = 1,
    loop;
  const token = { scope: "desktop", goalId: 1, revision: 1 };
  const contract = {
    ...token,
    version: 1,
    progressVersion: 0,
    outputVersion: 0,
    materialVersion: 0,
  };
  const make = (resume = false) =>
    new Recovery(memory, token, {
      resume,
      clock: () => now,
      report: (state, detail) => trace.push({ at: now, state, ...detail }),
    });
  loop = make();
  const f = {
    pick,
    trace,
    memory,
    events,
    token,
    contract,
    get loop() {
      return loop;
    },
    get now() {
      return now;
    },
    frame: () => ++frame,
    advance(ms = pick(19000)) {
      now += ms;
      trace.push({ at: now, state: "clock" });
    },
    rebuild(resume = false) {
      if (resume) {
        token.revision++;
        contract.revision++;
      }
      loop = make(resume);
      trace.push({
        at: now,
        state: resume ? "owner-resume" : "worker-recreated",
      });
    },
    advice(strategy = "focus", changes = {}) {
      return {
        ...contract,
        frame: frame + 1,
        outcome: "continue",
        evidence: "Retained draft still needs input",
        obligations: [
          {
            id: "draft",
            description: "Prepare retained draft",
            state: "pending",
            evidence: "Composer empty",
          },
        ],
        remaining: ["Fill draft"],
        proposalDecisions: [],
        nextStep: {
          obligationId: "draft",
          strategy,
          purpose: "Continue retained draft",
          target: "ChatApp",
          expectedResult: "Composer ready",
        },
        ...changes,
      };
    },
    noise(count = 8 + pick(24)) {
      const fallbackUsed = loop.state.waitFallbackUsed;
      for (let i = 0; i < count; i++) {
        const id = ++frame,
          app = pick(2) ? "ChatApp" : "Browser";
        now += pick(600);
        loop.observeForeground(app);
        loop.observeSurface({
          app,
          page: "https://example.test/page/" + pick(3),
          display: 1,
        });
        // Stale, future, wrong-goal and flickering observations enter through
        // the actual observation guard; none is passed off as verified input.
        const row = {
          source: "screen",
          capturedAt: now - pick(1000),
          frame: id,
          frameHash: "pixels-" + pick(5),
          sceneFacts: ["app " + app, "spinner " + pick(2)],
          contextMatched: true,
          imageMatched: true,
          goals: [
            { id: pick(4) ? 1 : 9, scope: "desktop", revision: token.revision },
          ],
        };
        loop.wakeObservation(row, loop.state.evidenceAfter || 0);
        loop.observeScene(row);
        trace.push({ at: now, state: "observation-noise", frame: id });
        assert.equal(
          loop.plan(),
          false,
          "pixel/window noise must not authorize another decision",
        );
        assert.equal(
          loop.state.waitFallbackUsed,
          fallbackUsed,
          "noise must not renew the diagnosis decision",
        );
      }
    },
    async dispatch(text, completed = true) {
      const steps = parse(text),
        id = ++frame;
      const key = loop.proposed(steps, id);
      const receipt = { completed: 0 };
      if (completed)
        await execute(
          steps,
          {
            mode: "standard",
            speed: "fast",
            bounds: { x: 0, y: 0, width: 1000, height: 1000 },
            taken: () => false,
            point: () => ({ x: 20, y: 20 }),
            focusApp: async (name) => events.push(["focus", name]),
            driver: { type: (text) => events.push(["type", text]) },
          },
          new AbortController().signal,
          receipt,
        );
      loop.dispatched(steps, receipt, id, key);
      trace.push({
        at: now,
        state: "dispatch",
        frame: id,
        completed: receipt.completed,
      });
      return { steps, id, key };
    },
  };
  loop.enter("grounding-unverified", {
    frame: 1,
    evidence: "Initial pointer target ambiguous",
  });
  loop.reject([{ action: "click", x: 500, y: 500 }], { frame: 1 });
  assert(loop.plan());
  assert(loop.plan());
  assert.equal(loop.plan(), false);
  return f;
}

async function focusContinuation(f) {
  f.advance(13000 + f.pick(9000));
  f.noise();
  assert(f.loop.advice(f.advice(), f.contract));
  assert(f.loop.plan());
  const sent = await f.dispatch('focus "ChatApp"');
  assert.equal(f.loop.plan(), false, "dispatch alone is not verification");
  f.noise();
  f.rebuild();
  f.advance(13000 + f.pick(9000));
  f.loop.progress("verified-focus", {
    frame: f.frame(),
    dispatchedFrame: sent.id,
    steps: sent.steps,
    evidence: "Native foreground confirms ChatApp",
  });
  assert(
    f.loop.plan(),
    "verified route preparation must admit its dependent input",
  );
  // Duplicate evidence has a different envelope ID and can arrive after a
  // worker rebuild or >24 intervening progress keys.
  for (let i = 0; i < 32; i++) {
    f.loop.progress("duplicate-" + i, {
      frame: f.frame(),
      dispatchedFrame: sent.id,
      steps: sent.steps,
      evidence: "Same native foreground receipt",
    });
    if (f.pick(4) === 0) f.rebuild();
    assert.equal(
      f.loop.plan(),
      false,
      "duplicate receipt must not authorize another input",
    );
  }
  await f.dispatch('type "retained draft"');
  assert.deepEqual(f.events, [
    ["focus", "ChatApp"],
    ["type", "retained draft"],
  ]);
  assert.equal(
    f.loop.state.mode,
    "recovery",
    "draft dispatch alone cannot declare recovery complete",
  );
}

async function strategyMismatch(f) {
  assert(f.loop.advice(f.advice("structured-ui"), f.contract));
  assert(f.loop.plan());
  await f.dispatch("click 500,500", false); // grounding rejects before OS input
  f.advance();
  f.noise();
  f.rebuild();
  assert.equal(f.loop.context().attemptedAdvice?.length || 0, 0);
  assert(
    f.loop.advice(f.advice("structured-ui"), f.contract),
    "unexecuted interface must remain available once",
  );
  assert(f.loop.plan());
  const steps = parse('focus_next "textfield:Composer"'),
    id = f.frame();
  const key = f.loop.proposed(steps, id);
  f.loop.dispatched(steps, { completed: 1 }, id, key);
  for (let i = 0; i < 12; i++) {
    const advice = f.advice("structured-ui");
    advice.nextStep.purpose += " " + i;
    assert.equal(f.loop.advice(advice, f.contract), false);
  }
  assert.equal(f.loop.context().attemptedAdvice[0].strategy, "structured-ui");
  assert.equal(f.loop.plan(), false);
}

async function noProgress(f) {
  assert(f.loop.formatRetry());
  assert(f.loop.consumeFormatRetry());
  f.loop.fallbackDecision();
  assert(f.loop.plan());
  const steps = parse('focus "ChatApp"');
  for (let i = 0; i < 3; i++) {
    f.advance();
    f.noise(20 + f.pick(30));
    const retained = structuredClone({
      methods: f.loop.state.methods,
      progressKeys: f.loop.state.progressKeys,
    });
    f.rebuild(i === 1);
    if (i === 1) {
      // An explicit owner continuation now admits ONE immediate decision.
      // Worker rebuilds and unrelated foreground churn still admit none.
      assert(f.loop.plan());
      assert.equal(f.loop.state.admission.reason, "owner-resume-inspection");
      assert.deepEqual(f.loop.state.methods, retained.methods);
      assert.deepEqual(f.loop.state.progressKeys, retained.progressKeys);
    }
    f.loop.progress("unrelated-focus-" + i, {
      frame: f.frame(),
      steps,
      evidence: "ChatApp frontmost, no admitted route",
    });
    assert.equal(f.loop.plan(), false);
    assert.equal(f.loop.formatRetry(), false);
    assert.equal(f.loop.fallbackDecision(), false);
  }
}

function busFixture(f) {
  const bus = new HarnessBus({ clock: () => f.now });
  bus.beginGoal("Prepare retained draft");
  const token = bus.goalToken();
  bus.updateTaskContract({}, token);
  const snapshot = () => ({
    ...bus.goalCurrent().taskContract,
    frame: f.frame(),
  });
  const value = () => {
    const v = f.advice();
    for (const k of [
      "scope",
      "goalId",
      "revision",
      "version",
      "progressVersion",
      "outputVersion",
      "materialVersion",
      "frame",
    ])
      delete v[k];
    return v;
  };
  return { bus, token, snapshot, value };
}

async function staleAdvice(f) {
  const { bus, token, snapshot, value } = busFixture(f);
  const old = snapshot();
  bus.putTaskMaterial(
    { key: "article", value: "https://example.test/news/retained" },
    { source: "clipboard" },
    token,
  );
  const current = snapshot();
  f.advance();
  assert.equal(
    bus.recordTaskAssessment(value(), old, token),
    null,
    "pre-material snapshot is obsolete",
  );
  assert(bus.recordTaskAssessment(value(), current, token));
  for (let i = 0; i < 12; i++) {
    const stale = { ...current, frame: old.frame };
    assert.equal(
      bus.recordTaskAssessment(value(), stale, token),
      null,
      "late frame must not replace newer advice",
    );
  }
  bus.updateGoal("Use the other retained draft", token);
  bus.updateTaskContract({}, bus.goalToken());
  assert.equal(
    bus.recordTaskAssessment(value(), current, token),
    null,
    "late old-revision response cannot revive old work",
  );
}

async function supervision(f, mode) {
  const { bus, token, snapshot, value } = busFixture(f);
  const pending = [],
    calls = [],
    published = [];
  const supervisor = new TaskSupervisor({
    interval: 0,
    clock: () => f.now,
    retryFast: (e) => f.loop.retryReview(e),
    assess: (input) => {
      const p = Promise.withResolvers();
      pending.push(p);
      calls.push(input);
      f.trace.push({
        at: f.now,
        state: "model-request",
        frame: input.frame,
        fast: !!input.fastRecovery,
      });
      return p.promise;
    },
    publish: (result, input) => {
      const accepted = bus.recordTaskAssessment(
        result,
        { ...input.taskContract, frame: input.frame },
        token,
      );
      published.push({ frame: input.frame, accepted: !!accepted });
      return !!accepted;
    },
  });
  const observe = () => {
    const c = snapshot();
    supervisor.observe({
      goal: { id: token.goalId, scope: token.scope, revision: token.revision },
      taskContract: c,
      frame: c.frame,
      image: "synthetic-frame",
      urgent: true,
      taskContext: { executionLoop: f.loop.context() },
    });
    return c.frame;
  };
  try {
    observe();
    await tick();
    assert.equal(calls.length, 1);
    let lastFrame;
    for (let i = 0; i < 8 + f.pick(12); i++) {
      bus.putTaskMaterial(
        { key: "draft-" + i, value: "revision-" + i },
        { source: "clipboard" },
        token,
      );
      lastFrame = observe();
    }
    assert.equal(
      calls.length,
      1,
      "bursts must coalesce behind one running request",
    );
    if (mode === "cancel") {
      const joined = supervisor.waitForCurrentAdvice();
      supervisor.close();
      pending[0].resolve(value());
      await joined;
      await tick();
      assert.deepEqual(published, []);
      assert.equal(calls.length, 1);
      return;
    }
    f.advance(12000 + f.pick(12000));
    if (mode === "timeout")
      pending[0].reject(
        new DOMException("Injected provider deadline", "TimeoutError"),
      );
    else if (mode === "garbage") {
      let error;
      try {
        require("../app/pilot/task-review").parse({ content: "�not a review" });
      } catch (e) {
        error = e;
      }
      assert(
        error,
        "invalid supervision output must be rejected by the real parser",
      );
      pending[0].reject(error);
    } else pending[0].resolve(value());
    await tick();
    await tick();
    assert.equal(
      calls.length,
      2,
      "one newest request should survive the noisy burst",
    );
    assert.equal(calls[1].frame, lastFrame);
    assert.equal(!!calls[1].fastRecovery, mode === "timeout");
    if (mode === "timeout" && !f.forceFastSuccess && f.pick(2)) {
      pending[1].reject(
        new DOMException("Injected fast deadline", "TimeoutError"),
      );
      await supervisor.waitForCurrentAdvice();
      assert.equal(supervisor.review.state, "unavailable");
      assert.equal(published.length, 0);
    } else {
      pending[1].resolve(value());
      await supervisor.waitForCurrentAdvice();
      assert.equal(published.at(-1).accepted, true);
    }
    assert.equal(
      calls.length,
      2,
      "failed inspections must not recursively spawn calls",
    );
    assert.equal(
      f.loop.plan(),
      false,
      "a model response alone never buys desktop input",
    );
  } finally {
    supervisor.close();
  }
}

async function unknownEffect(f) {
  const { bus, token } = busFixture(f);
  const step = { action: "press", text: "enter" };
  const id = bus.effects.prepare(step, {
    token,
    app: "ChatApp",
    display: 1,
    frame: f.frame(),
  });
  bus.effects.transition(id, "dispatched");
  bus.effects.transition(id, "unknown");
  for (let i = 0; i < 10; i++) {
    f.advance();
    f.rebuild(i === 5);
    assert.throws(
      () => bus.effects.assertReplaySafe(step, { app: "ChatApp", display: 1 }),
      { name: "UncertainEffect" },
    );
    assert.equal(bus.effects.get(id).state, "unknown");
  }
}

async function malformedReplies(f) {
  const invalid = [
    '{"commands":"type \\"中国',
    '```json\n{"commands":"type 中国"}\n```',
    "�乱码\u0000{commands:whatever}",
    JSON.stringify({ commands: "type 中国" }),
    JSON.stringify({
      commands: 'type "draft"',
      actions: [{ action: "type", text: "duplicate" }],
    }),
    JSON.stringify({ actions: [], expect: "all done" }),
    JSON.stringify({ commands: 'type "prefix"\nclick NaN,Infinity' }),
    JSON.stringify({ commands: 'type "prefix"\npress unsupported' }),
  ];
  // Shuffle corruptions; include syntactically valid but schema-invalid data.
  for (let i = invalid.length - 1; i > 0; i--) {
    const j = f.pick(i + 1);
    [invalid[i], invalid[j]] = [invalid[j], invalid[i]];
  }
  for (const text of invalid) {
    assert.throws(
      () => planBatch(compile(JSON.parse(text))),
      "corrupt output must fail before dispatch",
    );
    f.trace.push({ at: f.now, state: "malformed-reply-rejected" });
  }
  const corrected = compile({ commands: 'type "中国"', target: "Find field" });
  assert.doesNotThrow(() => planBatch(corrected));
  assert.deepEqual(f.events, [], "parser tests must produce zero OS effects");
}

const scenarios = {
  "focus-continuation": focusContinuation,
  "strategy-mismatch": strategyMismatch,
  "no-progress-churn": noProgress,
  "stale-advice": staleAdvice,
  "supervision-burst": (f) => supervision(f, "burst"),
  "supervision-timeout": (f) => supervision(f, "timeout"),
  "supervision-garbage": (f) => supervision(f, "garbage"),
  "supervision-cancel": (f) => supervision(f, "cancel"),
  "unknown-effect": unknownEffect,
  "malformed-replies": malformedReplies,
};

async function runCase(name, seed, options = {}) {
  assert(scenarios[name], "Unknown scenario: " + name);
  const f = fixture(seed, options.Recovery);
  try {
    await scenarios[name](f);
    return {
      scenario: name,
      seed,
      status: "passed",
      virtualMs: f.now - 1000,
      events: f.trace.length,
    };
  } catch (error) {
    return {
      scenario: name,
      seed,
      status: "failed",
      error: error.message,
      trace: f.trace,
    };
  }
}

async function main() {
  const args = process.argv.slice(2);
  const get = (name, fallback) =>
    args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
  const count = Number(get("--seeds", 32)),
    first = Number(get("--seed", 1));
  assert(Number.isSafeInteger(count) && count > 0 && count <= 10000);
  assert(Number.isSafeInteger(first) && first > 0);
  const names =
    get("--scenario", "all") === "all"
      ? Object.keys(scenarios)
      : [get("--scenario")];
  const rows = [];
  for (let seed = first; seed < first + count; seed++)
    for (const name of names) rows.push(await runCase(name, seed));
  const failures = rows.filter((r) => r.status === "failed");
  console.log(
    JSON.stringify(
      {
        simulated: true,
        modelCallsAreMocked: true,
        firstSeed: first,
        seeds: count,
        total: rows.length,
        passed: rows.length - failures.length,
        failed: failures.length,
        scenarios: names,
        failures,
      },
      null,
      2,
    ),
  );
  if (failures.length) process.exitCode = 1;
}
module.exports = { random, runCase, scenarios, fixture, supervision };
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
