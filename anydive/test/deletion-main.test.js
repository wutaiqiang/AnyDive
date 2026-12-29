const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  vm = require("node:vm");
const { Questions } = require("../app/questions");
const { QuestionInput } = require("../app/question-input");
const { execute } = require("../app/pilot/execute");
const { parse } = require("../app/pilot/dsl");
const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
const { createRequire } = require("node:module");
function fixture() {
  let active = 200;
  const events = [];
  const c = {
    epoch: 1,
    process: { pid: 100 },
    mac: true,
    windows: false,
    previous: 999,
    questionId: 0,
    driver: { active: () => active },
    visibility: { park: () => events.push("park") },
    bar: {
      isDestroyed: () => false,
      isFocused: () => active === 100,
      blur: () => events.push("blur"),
    },
    focusPrevious: async (_ms, _signal, target) => {
      events.push(["focus", target]);
      active = target;
      return true;
    },
    release: assert.fail,
    delay: async () => {},
    readReply: () => {},
    diagnose: () => {},
    tr: (s) => s,
    require: createRequire(require.resolve("../app/main")),
    performance,
    DOMException,
    speechTurn: { stop() {} },
    speakerDirectory: { owner: () => ({ id: "owner", role: "owner" }) },
    taskStatus: { start() {} },
    recordPerceptionInput() {},
    scoped: () => false,
    interruptCurrentTurn: assert.fail,
    turnStopCommand: () => false,
    pauseWindowsTask: assert.fail,
    stop: assert.fail,
  };
  c.questions = new Questions((prompt) => {
    if (prompt) {
      c.questionId++;
      active = 100;
    }
  });
  c.questionInput = new QuestionInput(c.questions);
  vm.createContext(c);
  for (const [from, to] of [
    ["async function askUser(", 'ipcMain.on("narrationState"'],
    ["async function approveDeletion(", "function tracePointer"],
  ])
    vm.runInContext(source.slice(source.indexOf(from), source.indexOf(to)), c);
  return {
    c,
    events,
    get active() {
      return active;
    },
    set active(v) {
      active = v;
    },
  };
}
test("actual main confirmation uses conversation, restores captured app not stale previous, and dispatches once", async () => {
  const f = fixture(),
    actions = [],
    control = new AbortController();
  const ctx = {
    driver: { press: (key) => actions.push([key, f.active]) },
    point: () => ({ x: 10, y: 10 }),
    bounds: { x: 0, y: 0, width: 100, height: 100 },
    taken: () => false,
    approve: f.c.approveDeletion,
  };
  const run = execute(
    parse('delete "draft"\npress backspace'),
    ctx,
    control.signal,
    { completed: 0 },
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(f.c.questions.pending.kind, "deletion");
  await f.c.answerQuestion("Delete", { explicit: true });
  await run;
  assert.deepEqual(actions, [["backspace", 200]]);
  assert.deepEqual(f.events, ["park", "blur", ["focus", 200]]);
});
test("actual main rejects focus switches or a superseded epoch after confirming", async () => {
  for (const reason of ["focus", "epoch"]) {
    const f = fixture(),
      control = new AbortController();
    const rejected = assert.rejects(
      f.c.approveDeletion("draft", () => {}, { signal: control.signal }),
    );
    if (reason === "focus") f.active = 300;
    else f.c.epoch++;
    await f.c.answerQuestion("Delete", { explicit: true });
    await rejected;
    assert(!f.events.some((row) => Array.isArray(row) && row[0] === "focus"));
  }
});
test("actual Cancel option declines only this deletion, not via the global stop route", async () => {
  const f = fixture();
  const approval = f.c.approveDeletion("draft", () => {}, {
    signal: new AbortController().signal,
  });
  await f.c.answerQuestion("Cancel", { explicit: true });
  assert.equal(await approval, false);
  assert.deepEqual(f.events, []);
});

test("deletion question belongs to the same Goal ledger and retires only its own question", async () => {
  const f = fixture(),
    events = [];
  const token = { scope: "desktop", goalId: 4, revision: 2 };
  f.c.harness = {
    setGoalQuestion: (value, t) => {
      events.push(["waiting", t, value.options]);
      return { pendingQuestion: { id: 19 } };
    },
    clearGoalQuestion: (t) => events.push(["retired", t]),
  };
  const pending = f.c.approveDeletion("draft", () => {}, {
    token,
    signal: new AbortController().signal,
  });
  assert.equal(events[0][0], "waiting");
  await f.c.answerQuestion("Delete", { explicit: true });
  assert.equal(await pending, true);
  assert.equal(events[1][0], "retired");
  assert.equal(events[1][1].questionId, 19);
  assert.equal(events[1][1].goalId, 4);
  assert.equal(events[1][1].revision, 2);
});
