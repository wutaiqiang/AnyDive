const test = require("node:test");
const assert = require("node:assert/strict");
const { TaskState } = require("../app/pilot/task-state");
const { parse } = require("../app/pilot/dsl");

test("both planner protocols prefer available interfaces, then explicit keys, then mouse", () => {
  const {
    inputPolicy,
    advicePolicy,
  } = require("../app/pilot/keyboard-navigation");
  const dsl = require("../app/pilot/dsl");
  assert(dsl.instructions.includes(inputPolicy));
  assert(dsl.pilotInstructions(true).includes(inputPolicy));
  assert(dsl.tool.description.includes(inputPolicy));
  assert(
    require("../app/pilot/desktop-actions").tool.description.includes(
      inputPolicy,
    ),
  );
  assert.match(
    inputPolicy,
    /then an explicit known keyboard operation, then grounded mouse input/,
  );
  assert.match(inputPolicy, /press Enter once instead of locating\/clicking/);
  assert.match(inputPolicy, /no arbitrary shell\/CLI/);
  assert.match(inputPolicy, /raw Tab requires a fresh focus observation/);
  assert.match(inputPolicy, /Use mouse input when/);
  assert.match(inputPolicy, /never grants send\/delete authority/);
  const recovery =
    new (require("../app/pilot/response-loops").ExecutionRecovery)(
      {},
      {
        scope: "desktop",
        goalId: 1,
        revision: 1,
      },
    );
  assert(recovery.context().admissionPolicy.includes(advicePolicy));
});

test("metadata-only corrections request an actual conditional key, without inventing or dispatching it", () => {
  const { planBatch } = require("../app/pilot/dsl");
  const { compile } = require("../app/pilot/desktop-actions");
  const { feedback } = require("../app/pilot/protocol-feedback");
  for (const protocol of ["legacy", "typed", "raw"]) {
    let error;
    try {
      if (protocol === "typed")
        compile({ actions: [], expect: "Search results" });
      else planBatch('expect "Search results"');
    } catch (caught) {
      error = caught;
    }
    assert.equal(error?.code, "missing-action");
    const hint = feedback(error, protocol);
    assert.match(hint, /one real action suitable for the CURRENT target/);
    assert.match(hint, /current field focus and Enter binding are established/);
    assert.match(
      hint,
      /not an instruction to send a message or retry an uncertain submission/,
    );
    assert.match(
      hint,
      /Existing effect, dependency and approval checks still apply/,
    );
    if (protocol === "typed")
      assert.match(hint, /"action":"press","key":"enter"/);
    else assert.match(hint, /press enter/);
    assert.doesNotMatch(hint, /type .*中国/);
  }
  for (const value of [{ actions: "enter" }, { actions: [], unexpected: true }])
    assert.throws(
      () => compile(value),
      (error) => error.code !== "missing-action",
    );
});

test("navigation feedback binds the dispatch and observation without promoting screen noise to focus proof", () => {
  const state = new TaskState("在微信搜索联系人", { app: "微信" });
  const tab = parse("press tab");
  state.after(tab, { completed: 1, frame: 7 });
  assert.equal(state.before(tab).code, "keyboard-navigation-unobserved");
  state.observe({ frame: 8, screenChanged: true });
  const snapshot = state.keyboardNavigation.context();
  assert.equal(snapshot.dispatchedFrame, 7);
  assert.equal(snapshot.observedFrame, 8);
  assert.equal(snapshot.pending, false);
  assert.equal(snapshot.attempts, 1);
  assert.match(snapshot.policy, /may only be animation/);
  assert.match(snapshot.policy, /not proof of activation/);
  assert.equal(state.completion(), null);
  state.after(tab, { completed: 1, frame: 8 });
  assert.equal(
    snapshot.attempts,
    1,
    "later dispatch must not mutate an in-flight request's snapshot",
  );
});

test("noisy frames and alternating Tab directions cannot reset a bounded exploration episode", () => {
  const state = new TaskState("在邮件中选择收件人", { app: "Mail" });
  for (let frame = 1; frame <= 4; frame++) {
    const steps = parse(`press ${frame % 2 ? "tab" : "shift+tab"}`);
    assert.equal(state.before(steps), null);
    state.after(steps, { completed: 1, frame });
    state.observe({ frame: frame + 1, screenChanged: true });
    state.after(parse("inspect"), { completed: 1, frame });
    state.after(parse("focus Mail", "darwin"), { completed: 1, frame });
  }
  assert.equal(
    state.before(parse("press tab")).code,
    "keyboard-navigation-limit",
  );
  assert.equal(state.before(parse("click 300,400")), null);
  state.after(parse("click 300,400"), { completed: 1, frame: 5 });
  assert.equal(state.keyboardNavigation.context(), undefined);
  assert.equal(state.before(parse("press tab")), null);
});

test("unchanged or unknown frames permit one retry, not indefinite cycling or restoring focus", () => {
  for (const screenChanged of [false, undefined]) {
    const state = new TaskState("找到邮件的搜索框", { app: "Mail" });
    for (let frame = 1; frame <= 2; frame++) {
      state.after(parse("press tab"), { completed: 1, frame });
      state.observe({ frame: frame + 1, screenChanged });
      state.after(parse("focus Mail", "darwin"), { completed: 1, frame });
    }
    assert.equal(
      state.before(parse("press shift+tab")).code,
      "keyboard-navigation-limit",
    );
    assert.match(state.keyboardNavigation.context().policy, /never infer/i);
  }
});

test("foreground app changes and inspections cannot reset app-switch cycling", () => {
  const state = new TaskState("切换到邮件", { app: "Safari" });
  const keys = parse("keydown cmd\npress tab\nkeyup cmd", "darwin");
  for (let frame = 1; frame <= 4; frame++) {
    state.after(keys, { completed: 3, frame });
    state.observe({
      frame: frame + 1,
      screenChanged: true,
      app: frame % 2 ? "微信" : "Safari",
    });
  }
  assert.equal(state.keyboardNavigation.context().kind, "app");
  assert.equal(state.before(keys).code, "keyboard-navigation-limit");
  assert.equal(state.before(parse("switch Mail")), null);
  state.after(parse("switch Mail"), { completed: 1, frame: 6 });
  assert.equal(state.keyboardNavigation.context(), undefined);
});

test("navigation tracks only dispatched prefixes, and a new goal clears old focus", () => {
  const state = new TaskState("在邮件中选择收件人", { app: "Mail" });
  state.after(parse("press tab\npress enter"), { completed: 1, frame: 4 });
  assert.equal(state.keyboardNavigation.context().pending, true);
  state.after(parse("press tab"), { completed: 0, frame: 5 });
  assert.equal(state.keyboardNavigation.context().attempts, 1);
  state.after(parse("press enter"), { completed: 0, error: "cancelled" });
  assert.equal(state.keyboardNavigation.context().attempts, 1);
  state.setGoal("去浏览器查新闻", { app: "Safari" });
  assert.equal(state.keyboardNavigation.context(), undefined);
});
