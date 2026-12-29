const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const policy = require("../app/model-timeouts");

function configure(t, value) {
  policy.configure(() => value);
  t.after(() => policy.configure(null));
}

test("timeout settings have finite bounds, migrate old configs and serialize in seconds", (t) => {
  assert.deepEqual(policy.normalize(undefined), {
    requestSeconds: 90,
    visualSeconds: 0,
  });
  assert.deepEqual(
    policy.normalize({ requestSeconds: Infinity, visualSeconds: -2 }),
    policy.defaults,
  );
  for (const value of [
    null,
    [],
    {},
    { requestSeconds: 0, visualSeconds: 0 },
    { requestSeconds: 301, visualSeconds: 8 },
    { requestSeconds: "90", visualSeconds: 8 },
    { requestSeconds: NaN, visualSeconds: 8 },
    { requestSeconds: 90, visualSeconds: 0.5 },
    { requestSeconds: 90, visualSeconds: 61 },
  ])
    assert.throws(() => policy.validate(value));
  const saved = JSON.parse(
    JSON.stringify(policy.validate({ requestSeconds: 120, visualSeconds: 8 })),
  );
  configure(t, saved);
  assert.equal(policy.requestMs(), 120000);
  assert.equal(policy.visualMs(4500), 8000);
  saved.visualSeconds = 0;
  assert.equal(policy.visualMs(4500), 4500);
});

test("real main and Inkling observation requests get the saved deadlines without sending settings to the model", async (t) => {
  const values = { requestSeconds: 120, visualSeconds: 8 };
  configure(t, values);
  const deadlines = [];
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, "timeout", (ms) => {
    deadlines.push(ms);
    return nativeTimeout(ms);
  });
  const bodies = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              summary: "Page",
              facts: [],
              sceneFacts: [],
              uncertainty: "",
            }),
          },
        },
      ],
    });
  });
  const route = {
    host: "inkling",
    model: "Inkling-2-Small",
    base: "https://example.test/v1",
  };
  await require("../app/model-request").chatCompletions(route, {
    messages: [],
  });
  assert.equal(deadlines.at(-1), 120000);
  values.requestSeconds = 30;
  await require("../app/model-request").chatCompletions(route, {
    messages: [],
  });
  assert.equal(deadlines.at(-1), 30000);
  await require("../app/perception-model").observe(
    route,
    { sequence: 1, at: 0, url: "fixture-image" },
    { source: "screen" },
    new AbortController().signal,
  );
  assert.equal(deadlines.at(-1), 8000);
  assert.equal(
    bodies.at(-1).max_tokens,
    2048,
    "timeout does not change Inkling's separate output budget",
  );
  for (const body of bodies) assert.equal(body.modelTimeouts, undefined);
});

test("review deadlines and their shared outer budget honor a custom visual ceiling without refilling a step", (t) => {
  const values = { requestSeconds: 90, visualSeconds: 20 };
  configure(t, values);
  const budget = require("../app/pilot/review-budget");
  assert.equal(budget.reviewBudget(), 20000);
  assert.equal(budget.reviewBudget(3), 20000);
  assert.equal(budget.boundedReviewBudget(19000), 19000);
  assert.equal(budget.boundedStepReviewBudget(25000), 20000);
  const step = {};
  assert.equal(budget.stepReviewBudget(step, 100), 20000);
  assert.equal(step.reviewDeadline, 30100);
  values.visualSeconds = 60;
  assert.equal(budget.stepReviewBudget(step, 25100), 5000);
  assert.equal(budget.stepReviewBudget(step, 30100), 0);
  assert.equal(budget.stepReviewBudget({}, 30100), 60000);
});

test("resident outer timer no longer cuts an eight-second observation at 4.8 seconds; timestamps stay original", async (t) => {
  configure(t, { requestSeconds: 90, visualSeconds: 8 });
  const pending = Promise.withResolvers();
  let now = 100;
  const timers = [];
  const nativeTimer = setTimeout;
  t.mock.method(globalThis, "setTimeout", (fn, ms, ...args) => {
    timers.push(ms);
    return nativeTimer(fn, ms, ...args);
  });
  const eye =
    new (require("../app/harness/visual-perception").VisualPerception)({
      clock: () => now,
      intervalMs: 0,
      route: () => ({}),
      sourceKey: () => "scope-1",
      context: (source) => ({ source, key: "goal-1", goals: [], inputs: [] }),
      detect: () => pending.promise,
    });
  t.after(() => eye.reset());
  eye.offer("screen", { sequence: 1, at: 100, url: "frame" });
  await new Promise(setImmediate);
  assert(timers.includes(8300));
  assert(!timers.includes(4800));
  now = 6500;
  pending.resolve({
    summary: "Page",
    facts: [],
    sceneFacts: [],
    uncertainty: "",
  });
  await new Promise(setImmediate);
  const row = eye.read(["screen"])[0];
  assert.equal(
    row.capturedAt,
    100,
    "longer timeout must not rejuvenate old evidence",
  );
  now = 8601;
  assert.deepEqual(eye.read(["screen"]), []);
});

test("settings renderer restores, validates and resets timeout fields", () => {
  const source = fs.readFileSync(require.resolve("../app/setup"), "utf8");
  const snippet = source.slice(
    source.indexOf("function renderModelTimeouts()"),
    source.indexOf("const effortLabels"),
  );
  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, { value: "" });
    return nodes.get(id);
  };
  const context = vm.createContext({
    $,
    pilotZh: () => true,
    tr: (s) => s,
    prefs: { modelTimeouts: { requestSeconds: 120, visualSeconds: 8 } },
  });
  vm.runInContext(snippet, context);
  context.renderModelTimeouts();
  assert.equal($("modelRequestSeconds").value, "120");
  assert.equal($("modelVisualSeconds").value, "8");
  assert.match($("modelTimeoutHint").textContent, /单次请求.*不是任务总时限/);
  assert.equal(context.selectedModelTimeouts().visualSeconds, 8);
  for (const value of ["", "0.5", "61", "Infinity"]) {
    $("modelVisualSeconds").value = value;
    assert.throws(() => context.selectedModelTimeouts());
  }
  $("resetModelTimeouts").onclick();
  assert.equal(context.selectedModelTimeouts().requestSeconds, 90);
  assert.equal(context.selectedModelTimeouts().visualSeconds, 0);
});
