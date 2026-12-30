const test = require("node:test");
const assert = require("node:assert/strict");
const { Pilot } = require("../app/pilot/session");
const { StepCycle } = require("../app/pilot/step-cycle");
const { parse: commands } = require("../app/pilot/dsl");
const { parse: evidence } = require("../app/pilot/step-review");
const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");

// 2026-12-30: both summaries were sent, but an expectation also demanded an
// untyped future commentary draft. The negative verdict then blocked that
// very draft. Keep model/OS responses simulated; use real Pilot scheduling,
// capture fences, evidence parsing, recovery admission and input execution.
const wrongExpectation = "已发送摘要，输入框只剩尚未输入的锐评";
const title = "2️⃣《英伟达只投不做的生意，这家中国公司想接住》";
const damaged = "做的生意，这家中国公司想接住》";
const verdict = (observation, content = "complete") => ({
  outcome: "not-achieved", // No future draft: the old, overly broad judgment.
  evidence: "OpenSkyDive 中对应的摘要已发送，输入框为空，后续锐评尚未输入",
  effect: {
    outcome: "verified",
    kind: "submission",
    target: "matched",
    observation,
  },
  content: {
    outcome: content,
    evidence: content === "complete" ? title : `缺少标题前缀：${damaged}`,
  },
  remaining: ["准备锐评"],
});

function fixture(t, key, noise) {
  const events = [],
    errors = [],
    messages = [],
    reports = [],
    snapshots = [];
  let draft = title,
    sent = [],
    calls = 0,
    reviews = 0;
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
  const controls = {
    mode: "standard",
    speed: "fast",
    bounds: { x: 0, y: 0, width: 1000, height: 1000 },
    point: () => ({ x: 20, y: 20 }),
    taken: () => false,
    driver: {
      press(actual) {
        events.push(["key", actual]);
        // This is a configurable fake app, not a claim about WeChat defaults.
        if (actual === key) {
          sent.push(draft);
          draft = "";
        } else draft += "\n";
      },
      type(text) {
        events.push(["type", text]);
        draft += text;
      },
    },
  };
  const pilot = new Pilot(
    {
      model: "gpt-6.1-sol",
      preferences: "",
      arm() {},
      status() {},
      translate: (s) => s,
      done: (s) => messages.push(s),
      fail: (s) => errors.push(s),
      askUser: () =>
        assert.fail("No missing user choice; inspect the sent result"),
    },
    {
      platform: "darwin",
      prepare() {},
      disarm() {},
      preview: () => false,
      controls: () => controls,
      displayRevision: () => 0,
      capture: createCaptureBridge(
        new VisualLanes({
          sources: {
            screen: cap,
            camera: { frame: () => assert.fail("Unexpected camera") },
          },
        }),
        () => "screen",
      ),
      diagnose: (event, row) => reports.push({ event, ...row }),
      async superviseTask() {
        const complete = sent.length === 1 && draft === "后续锐评";
        return {
          outcome: complete ? "complete" : "continue",
          evidence: complete
            ? "摘要已发送且锐评草稿可见"
            : "摘要已发送，锐评草稿仍为空",
          remaining: complete ? [] : ["准备锐评"],
          proposalDecisions: [],
          obligations: [
            {
              id: "commentary",
              description: "准备锐评草稿",
              state: complete ? "satisfied" : "pending",
              evidence: complete ? "锐评草稿可见" : "草稿为空",
            },
          ],
        };
      },
      wire: {
        close() {},
        async send(base, items, snapshot) {
          assert(
            ++calls <= 10,
            "Repeated planners cannot buy endless recovery",
          );
          const context = JSON.parse(snapshot()[0].content);
          snapshots.push(context);
          const confirmed = context.executionCycle?.steps.some(
            (s) => s.effect?.outcome === "verified",
          );
          const command = !sent.length
            ? `expect ${JSON.stringify(wrongExpectation)}\npress ${key}`
            : !confirmed
              ? 'done "premature"'
              : !draft
                ? 'type "后续锐评"'
                : 'done "摘要已发送，锐评草稿已准备"';
          return {
            status: "completed",
            output: [
              {
                type: "function_call",
                name: "desktop",
                call_id: `case-${calls}`,
                arguments: JSON.stringify({ commands: command }),
              },
            ],
          };
        },
      },
      async verifyStep(context) {
        assert(
          ++reviews <= 3,
          "At most one fresh recheck before remaining work",
        );
        if (context.actions.some((action) => action.startsWith("type"))) {
          assert.equal(draft, "后续锐评");
          return evidence({
            content: JSON.stringify({
              outcome: "verified",
              evidence: "锐评草稿现在可见",
            }),
          });
        }
        assert.deepEqual(sent, [title]);
        if (reviews === 1) {
          if (noise === "negative")
            return evidence({
              content: JSON.stringify({
                outcome: "not-achieved",
                evidence: "未来的锐评草稿为空",
              }),
            });
          if (noise === "uncertain")
            return evidence({
              content: JSON.stringify({
                outcome: "uncertain",
                evidence: "气泡被遮挡，需要新画面",
              }),
            });
          if (noise === "garbage")
            return evidence({ content: '�乱码{"outcome":' });
          if (noise === "timeout")
            throw new DOMException("Injected observer timeout", "TimeoutError");
        }
        return evidence(
          {
            content: JSON.stringify(
              verdict(context.reconciling ? "current-result" : "new-result"),
            ),
          },
          context,
        );
      },
    },
  );
  pilot.env.verifyTask = pilot.env.superviseTask;
  t.after(() => pilot.close());
  return {
    pilot,
    events,
    errors,
    messages,
    reports,
    snapshots,
    get sent() {
      return sent;
    },
    get calls() {
      return calls;
    },
    get reviews() {
      return reviews;
    },
  };
}

for (const key of ["enter", "meta+enter", "ctrl+enter"])
  for (const noise of ["negative", "uncertain", "garbage", "timeout"])
    test(
      `sent summary resumes without redispatch: ${key}, ${noise}`,
      { timeout: 5000 },
      async (t) => {
        const f = fixture(t, key, noise);
        let timer;
        t.after(() => clearTimeout(timer));
        await Promise.race([
          f.pilot.ask("发送现有摘要到 OpenSkyDive，再准备锐评草稿"),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              f.pilot.pause();
              reject(
                Error(
                  JSON.stringify({
                    calls: f.calls,
                    reviews: f.reviews,
                    events: f.events,
                    errors: f.errors,
                    tail: f.reports.slice(-8),
                  }),
                ),
              );
            }, 3000);
          }),
        ]);
        clearTimeout(timer);
        assert.deepEqual(f.errors, []);
        assert.deepEqual(f.sent, [title]);
        assert.deepEqual(
          f.events,
          [
            ["key", key],
            ["type", "后续锐评"],
          ],
          JSON.stringify({
            calls: f.calls,
            reviews: f.reviews,
            messages: f.messages,
            status: f.pilot.harness.goalCurrent().status,
            tail: f.reports.slice(-8),
          }),
        );
        assert.equal(f.reviews, 3);
        assert(!f.messages.includes("premature"));
        assert.equal(f.pilot.harness.goalCurrent().status, "completed");
        assert(
          f.snapshots.some((s) =>
            s.executionCycle?.steps.some(
              (row) => row.effect?.outcome === "verified",
            ),
          ),
        );
        if (noise === "negative")
          assert.equal(
            f.reports.filter((r) => r.loopState === "step-reconciled").length,
            1,
          );
      },
    );

function cycleFixture(key) {
  const cycle = new StepCycle({}, { goalId: 1, revision: 1, scope: "desktop" });
  const steps = commands(`press ${key}`);
  const id = cycle.begin({
    expectation: wrongExpectation,
    target: "OpenSkyDive",
    steps,
    frame: { frame: 48, displayId: 1, lane: "screen" },
    image: "before",
    displayRevision: 0,
  });
  cycle.dispatched(
    id,
    { completed: 1, requested: 1 },
    { sequence: 3, at: 100 },
  );
  const frame = {
    frame: 49,
    displayId: 1,
    lane: "screen",
    captureFence: 3,
    frameTime: 101,
  };
  return { cycle, steps, id, frame };
}

// Cross shortcut settings with evidence defects. A key receipt, empty draft or
// old bubble must never stand in for a corresponding result at the right chat.
for (const key of ["enter", "meta+enter", "ctrl+enter"])
  for (const fault of [
    "stale-frame",
    "old-fence",
    "wrong-display",
    "wrong-source",
    "old-bubble",
    "wrong-chat",
    "draft-only",
  ])
    test(`reject misleading send evidence: ${key}, ${fault}`, () => {
      const { cycle, frame } = cycleFixture(key);
      const value = verdict("new-result");
      if (fault === "stale-frame") frame.frame = 48;
      if (fault === "old-fence") frame.captureFence = 2;
      if (fault === "wrong-display") frame.displayId = 2;
      if (fault === "wrong-source") frame.lane = "camera";
      if (fault === "old-bubble") value.effect.observation = "current-result";
      if (fault === "wrong-chat") value.effect.target = "mismatched";
      if (fault === "draft-only") value.effect.observation = "none";
      cycle.settle(cycle.ticket(frame, 0), value);
      assert(cycle.pending);
      assert(cycle.completionBlocked);
      assert.equal(cycle.memory.rows[0].outcome, "uncertain");
      assert.equal(
        cycle.replays(commands(`press ${key}`), "changed prose"),
        false,
      );
    });

for (const content of ["incomplete", "uncertain"])
  for (const recheck of [
    "complete",
    "uncertain",
    "not-applicable",
    "malformed",
  ])
    test(`content obligation survives bounded recheck: ${content}, ${recheck}`, () => {
      const { cycle, steps, id, frame } = cycleFixture("enter");
      cycle.settle(
        cycle.ticket(frame, 0),
        evidence({ content: JSON.stringify(verdict("new-result", content)) }),
      );
      assert.equal(cycle.needsRepair, false);
      assert(cycle.completionBlocked);
      assert(cycle.replays(steps, "changed planner expectation"));
      const next = { ...frame, frame: 50, frameTime: 102 };
      assert(cycle.reinspect(next, 0));
      assert.equal(
        cycle.pending.steps,
        undefined,
        "Double check carries no input authority",
      );
      const value = verdict("current-result", recheck);
      if (recheck === "malformed") value.content = { outcome: "complete" };
      cycle.settle(cycle.ticket(next, 0), value);
      assert.equal(
        cycle.contentChecks.some((r) => r.stepId === id),
        recheck !== "complete",
      );
      assert.equal(cycle.completionBlocked, recheck !== "complete");
      assert.equal(
        cycle.reinspect({ ...next, frame: 51, frameTime: 103 }, 0),
        false,
      );
      if (cycle.pending)
        assert.equal(
          cycle.reconcileCurrent(0),
          false,
          "Bad JSON does not buy another reconciliation",
        );
    });
