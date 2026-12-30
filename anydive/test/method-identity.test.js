const test = require("node:test");
const assert = require("node:assert/strict");
const { bind } = require("../app/pilot/method-identity");
const { ExecutionRecovery } = require("../app/pilot/response-loops");
const token = { scope: "desktop", goalId: 1, revision: 1 };
const control = (more = {}) => ({
  window: "window-a",
  id: "control-a",
  role: "button",
  name: "Search",
  left: 10,
  top: 10,
  w: 200,
  h: 100,
  ...more,
});
function attempt(x, y, target, controls) {
  const steps = [{ action: "click", x, y }];
  steps.target = target;
  bind(steps, controls);
  return steps;
}
test("same measured control stays excluded across moved coordinates, paraphrases and model handoff", () => {
  const memory = {};
  let loop = new ExecutionRecovery(memory, token);
  const first = attempt(20, 20, "search box", [control()]);
  loop.failed(first, {
    frame: 1,
    attempt: "a",
    retryable: true,
    evidence: "Did not open",
  });
  const second = attempt(620, 620, "lookup entrance", [
    control({ left: 600, top: 600 }),
  ]);
  assert.equal(first[0].controlIdentity, second[0].controlIdentity);
  assert(loop.retry(second));
  loop.failed(second, {
    frame: 2,
    attempt: "b",
    retryable: true,
    evidence: "Still did not open",
  });
  loop.handoff(3);
  loop = new ExecutionRecovery(memory, token);
  const third = attempt(700, 650, "magnifier icon", [
    control({ left: 600, top: 600 }),
  ]);
  assert(loop.excluded(third));
  assert.equal(loop.state.attempts.length, 1);
  assert.equal(loop.state.attempts[0].failures, 2);
  const wrapped = [
    { action: "inspect" },
    ...third,
    { action: "hotkey", text: "meta+f" },
  ];
  assert(loop.excluded(wrapped));
});
test("different measured control/window/action is not merged by shared target wording or coordinates", () => {
  const loop = new ExecutionRecovery({}, token);
  const failed = attempt(20, 20, "same caption", [control()]);
  loop.failed(failed, {
    frame: 1,
    attempt: "a",
    evidence: "Unsupported",
    retryable: false,
  });
  for (const other of [
    control({ id: "control-b" }),
    control({ window: "window-b" }),
  ])
    assert.equal(
      loop.excluded(attempt(20, 20, "same caption", [other])),
      undefined,
    );
  const secondary = attempt(20, 20, "same caption", [control()]);
  secondary[0].action = "right";
  assert.equal(loop.excluded(secondary), undefined);
});
test("ambiguous/missing controls never create a guessed identity or trust a model-carried ID", () => {
  for (const controls of [[], [control(), control({ id: "other" })]]) {
    const steps = [
      { action: "click", x: 20, y: 20, controlIdentity: "f".repeat(32) },
    ];
    bind(steps, controls);
    assert.equal(steps[0].controlIdentity, undefined);
  }
});
test("structured activation identity follows observed control, not paraphrased labels; press/hotkey aliases share a budget", () => {
  const loop = new ExecutionRecovery({}, token);
  const a = [{ action: "activate", text: "button:Search" }];
  bind(a, [control()]);
  loop.failed(a, {
    frame: 1,
    attempt: "a",
    retryable: false,
    evidence: "No AX action",
  });
  const b = [{ action: "activate", text: "button:Lookup" }];
  bind(b, [control({ name: "Lookup" })]);
  assert(loop.excluded(b));
  const keyboard = [{ action: "hotkey", text: "meta+f" }];
  loop.failed(keyboard, {
    frame: 2,
    attempt: "b",
    retryable: false,
    evidence: "Unavailable here",
  });
  assert(loop.excluded([{ action: "press", text: "meta+f" }]));
});

test("same stated purpose cannot exclude a genuinely different key or scroll direction", () => {
  for (const [first, alternative] of [
    [
      { action: "press", text: "tab" },
      { action: "hotkey", text: "meta+f" },
    ],
    [
      { action: "scroll", dy: 100 },
      { action: "scroll", dy: -100 },
    ],
  ]) {
    const loop = new ExecutionRecovery({}, token);
    const failed = [first];
    failed.target = "Find the requested item";
    loop.failed(failed, {
      frame: 1,
      attempt: "a",
      evidence: "No result",
      retryable: false,
    });
    const next = [alternative];
    next.target = failed.target;
    assert.equal(loop.excluded(next), undefined);
  }
});
