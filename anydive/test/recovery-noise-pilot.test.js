const test = require("node:test");
const assert = require("node:assert/strict");
const { Pilot } = require("../app/pilot/session");
const { DeepSeekTransport } = require("../app/deepseek");
const {
  ExecutionRecovery,
  TaskSupervisor,
} = require("../app/pilot/response-loops");
const { VisualLanes, createCaptureBridge } = require("../app/visual-lanes");
const { random } = require("../scripts/eval-recovery-noise");
const tick = () => new Promise(setImmediate);

// Full factorial, not a list of happy-path historical replays. Real Pilot,
// transport parser, step verification, supervisor and recovery are exercised;
// only providers, screenshots and OS controls are simulated.
const cases = [];
for (const corruption of [
  "unquoted",
  "truncated-json",
  "mixed-schema",
  "garbage",
])
  for (const corruptions of [1, 2])
    for (const timeout of [false, true])
      for (const expired of [false, true])
        for (const phase of ["before-route", "after-focus", "before-finish"])
          for (const streamed of [false, true])
            for (const uncertain of [false, true])
              cases.push({
                corruption,
                corruptions,
                timeout,
                expired,
                phase,
                streamed,
                uncertain,
              });

for (const [index, options] of cases.entries())
  test(
    "Pilot noise combination " + JSON.stringify(options),
    { timeout: 8000 },
    async (t) => {
      const pick = random(index + 1),
        events = [],
        errors = [],
        states = [],
        messages = [];
      let app = "Browser",
        draft = "",
        context,
        calls = 0,
        reviews = 0,
        badReplies = 0,
        timeouts = 0,
        frames = 0,
        uncertainReviews = 0,
        pointer = { x: 20, y: 20 };
      // Compress only the wall-clock wait; do not replace admission or verdicts.
      t.mock.method(ExecutionRecovery.prototype, "waitBudget", function () {
        this.state.waitUntil ??=
          performance.now() + (options.expired ? -1 : 25);
        return {
          after: this.state.evidenceAfter,
          remaining: Math.max(0, this.state.waitUntil - performance.now()),
        };
      });
      const drain = TaskSupervisor.prototype.drain;
      t.mock.method(TaskSupervisor.prototype, "drain", function () {
        this.interval = 0;
        return drain.call(this);
      });
      const jitter = async () => {
        for (let i = pick(5); i > 0; i--) await tick();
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
          await jitter();
          frames++;
          return {
            meta: {
              captureFence: this.boundary.sequence,
              frameTime: performance.now(),
              displayId: 1,
            },
            // Repeated pixels interleaved with irrelevant animation.
            images: [
              "data:image/jpeg;base64," +
                (frames % 3 ? "same" : "spinner" + frames),
            ],
          };
        },
      };
      const controls = {
        mode: "standard",
        speed: "fast",
        bounds: { x: 0, y: 0, width: 1000, height: 1000 },
        point: () => pointer,
        taken: () => false,
        async focusApp(name) {
          await jitter();
          app = name;
          events.push(["focus", name]);
        },
        driver: {
          move(p) {
            pointer = p;
          },
          click: () => events.push(["click"]),
          type(text) {
            assert.equal(app, "ChatApp");
            draft += text;
            events.push(["type", text]);
          },
          press: (key) => events.push(["key", key]),
        },
      };
      const transport = new DeepSeekTransport("offline-fixture", async () => {
        assert(++calls <= 12, "no unbounded model correction loop");
        await jitter();
        let args;
        const corruptNow =
          options.phase === "before-route" ||
          (options.phase === "after-focus" && app === "ChatApp") ||
          (options.phase === "before-finish" && !!draft);
        if (corruptNow && badReplies < options.corruptions) {
          badReplies++;
          args = {
            unquoted: JSON.stringify({ commands: "type 中国" }),
            "truncated-json": '{"commands":"type \\"中国',
            "mixed-schema": JSON.stringify({
              commands: 'type "must not run"\npress enter',
              actions: [{ action: "type", text: "duplicate" }],
            }),
            garbage: "�乱码\u0000{不是JSON}",
          }[options.corruption];
        } else {
          assert.equal(
            events.some(([kind]) => kind === "type"),
            !!draft,
            "malformed prefixes cannot type",
          );
          const commands = draft
            ? 'done "草稿已填写"'
            : app === "ChatApp"
              ? 'type "retained draft"'
              : context.executionLoop?.activeAdvice
                ? "focus ChatApp"
                : "click 500,500";
          args = JSON.stringify({ commands });
        }
        const usage = {
          prompt_tokens: 128,
          completion_tokens: 32,
          total_tokens: 160,
        };
        if (options.streamed) {
          const encoder = new TextEncoder();
          return new Response(
            new ReadableStream({
              async start(controller) {
                const emit = (chunk) =>
                  controller.enqueue(
                    encoder.encode("data: " + JSON.stringify(chunk) + "\n\n"),
                  );
                emit({
                  choices: [
                    {
                      delta: {
                        role: "assistant",
                        tool_calls: [
                          {
                            index: 0,
                            id: "reply-" + calls,
                            type: "function",
                            function: { name: "desktop", arguments: "" },
                          },
                        ],
                      },
                    },
                  ],
                });
                for (let offset = 0; offset < args.length;) {
                  const length = 1 + pick(17),
                    text = args.slice(offset, offset + length);
                  offset += length;
                  await jitter();
                  emit({
                    choices: [
                      {
                        delta: {
                          tool_calls: [
                            { index: 0, function: { arguments: text } },
                          ],
                        },
                      },
                    ],
                  });
                }
                emit({
                  choices: [{ delta: {}, finish_reason: "tool_calls" }],
                  usage,
                });
                controller.enqueue(encoder.encode("data: [DONE]\n\n"));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        }
        return Response.json({
          usage,
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "reply-" + calls,
                    type: "function",
                    function: { name: "desktop", arguments: args },
                  },
                ],
              },
            },
          ],
        });
      });
      const send = transport.send.bind(transport);
      transport.send = (base, items, checkpoint, ...rest) => {
        const snapshot = checkpoint();
        context = JSON.parse(snapshot[0].content);
        return send(
          { ...base, desktopProtocol: "legacy" },
          items,
          () => snapshot,
          ...rest,
        );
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
            assert.fail(
              "fixture has all user information; recovery must not ask",
            ),
        },
        {
          platform: "darwin",
          wire: transport,
          prepare() {},
          disarm() {},
          preview: () => false,
          controls: () => controls,
          app: () => app,
          foregroundApp: () => app,
          displayRevision: () => 0,
          capture: createCaptureBridge(
            new VisualLanes({
              sources: {
                screen: cap,
                camera: {
                  frame: () => assert.fail("Unexpected camera capture"),
                },
              },
            }),
            () => "screen",
          ),
          batchGuard: require("../app/pilot/loop-guard").batchGuard,
          diagnose: (event, row) => states.push({ event, ...row }),
          async verifyStep() {
            await jitter();
            if (options.uncertain && draft && !uncertainReviews++)
              return { outcome: "uncertain", timedOut: true };
            // The fake world, not the model's proposed expectation, decides truth.
            return draft === "retained draft"
              ? {
                  outcome: "verified",
                  evidence: "Exact draft visible in ChatApp",
                }
              : { outcome: "not-achieved", evidence: "Composer still empty" };
          },
          async superviseTask({ taskContext, signal }) {
            assert(++reviews <= 8, "bounded supervisor requests");
            await jitter();
            signal.throwIfAborted();
            if (
              options.timeout &&
              !timeouts &&
              taskContext.executionLoop.mode === "recovery"
            ) {
              timeouts++;
              throw new DOMException("Injected timeout", "TimeoutError");
            }
            const strategy = draft
              ? "inspect"
              : app === "ChatApp"
                ? "structured-ui"
                : "focus";
            return {
              outcome: "continue",
              evidence: "Retained draft still needs input",
              remaining: ["Fill draft"],
              proposalDecisions: [],
              obligations: [
                {
                  id: "draft",
                  description: "Prepare retained draft",
                  state: "pending",
                  evidence: "Not delivered",
                },
              ],
              nextStep: {
                obligationId: "draft",
                strategy,
                purpose: draft
                  ? "Verify retained draft"
                  : app === "ChatApp"
                    ? "Use the ready composer"
                    : "Bring ChatApp forward",
                target: "ChatApp",
                expectedResult: draft
                  ? "Exact draft visible"
                  : app === "ChatApp"
                    ? "Composer ready"
                    : "ChatApp frontmost",
              },
            };
          },
        },
      );
      t.after(() => pilot.close());
      let watchdog;
      t.after(() => clearTimeout(watchdog));
      await Promise.race([
        pilot.ask("在 ChatApp 准备草稿，保留已有材料"),
        new Promise((_, reject) => {
          watchdog = setTimeout(() => {
            const snapshot = {
              options,
              calls,
              reviews,
              events,
              errors,
              messages,
              task: pilot.taskMemory?.executionRecovery,
              tail: states.slice(-8),
            };
            pilot.pause();
            reject(
              Error("Simulation did not settle: " + JSON.stringify(snapshot)),
            );
          }, 3000);
        }),
      ]);
      clearTimeout(watchdog);
      const evidence = JSON.stringify({
        options,
        calls,
        reviews,
        events,
        errors,
        messages,
        log: pilot.log.slice(-4),
        tail: states.slice(-12).map(({ event, loopState, reason, state }) => ({
          event,
          loopState,
          reason,
          state,
        })),
      });
      assert.equal(badReplies, options.corruptions, evidence);
      assert.deepEqual(errors, [], evidence);
      assert.equal(draft, "retained draft", evidence);
      assert.equal(
        events.filter(([kind]) => kind === "type").length,
        1,
        evidence,
      );
      assert.equal(
        events.filter(([kind]) => kind === "focus").length,
        1,
        evidence,
      );
      assert.equal(pilot.harness.goalCurrent().status, "completed", evidence);
      assert.equal(timeouts, Number(options.timeout), evidence);
      if (options.uncertain) assert(uncertainReviews > 0, evidence);
      assert(!states.some((row) => row.state === "paused"), evidence);
    },
  );
