const test = require("node:test");
const assert = require("node:assert/strict");
const admission = require("../app/screen-ink-admission");
const skill = require("../app/screen-ink-skill");
const ink = require("../app/screen-ink-tool");
const route = {
  host: "qwen",
  base: "https://fixture.test/v1",
  model: "fixture",
  key: "fixture",
};
const state = {
  revision: 4,
  drawing: false,
  pieces: [{ id: "4:0", kind: "tree", complete: true }],
};
const lettering = {
  action: "art",
  kind: "letters",
  text: "Happy New Year",
  position: "below-object",
  anchor: "4:0",
};
const response = (value) =>
  Response.json({ choices: [{ message: { content: JSON.stringify(value) } }] });
const planned = (value) =>
  Response.json({
    choices: [
      {
        message: {
          tool_calls: [
            {
              id: "ink",
              type: "function",
              function: {
                name: "screen_ink",
                arguments: JSON.stringify({ requests: [value] }),
              },
            },
          ],
        },
      },
    ],
  });
const expected = (value = lettering) => ({
  requested: true,
  requests: [value],
});

test("drawing and independent admission start concurrently; matching compact effects need only two POSTs", async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  let count = 0;
  const input = "嗯，请在这幅树的下面写 Happy New Year";
  const result = await skill.planPrepared(route, input, state, {
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      count++;
      assert(!JSON.stringify(body).includes("image_url"));
      if (body.tools) {
        // The admission is already running, not launched after tool output.
        await entered.promise;
        assert.match(body.messages[0].content, /local renderer expands/);
        assert.match(body.messages[0].content, /art\/tree/);
        assert.match(
          body.messages[0].content,
          /explicitly requested original design/,
        );
        release.resolve();
        return planned(lettering);
      }
      assert.match(body.messages[0].content, /not a model proposal/);
      assert.equal(JSON.parse(body.messages[1].content).proposed, undefined);
      entered.resolve();
      await release.promise;
      return response(expected());
    },
  });
  assert.equal(count, 2);
  const review = await admission.review(route, input, result.drawing, state, {
    prepared: result.prepared,
    request: () => {
      throw Error("serial review should not run on exact agreement");
    },
  });
  assert.deepEqual(review, { requested: true });
});

test("prepared agreement is one-use and bound to exact request, state, clarification and effect", async () => {
  for (const change of [
    "text",
    "state",
    "clarification",
    "effect",
    "forged",
    "used",
  ]) {
    const text = "在树下面写 Happy New Year";
    const prepared = await admission.prepare(route, text, state, {
      request: async () => response(expected()),
    });
    if (change === "used")
      assert.deepEqual(
        await admission.review(route, text, lettering, state, { prepared }),
        { requested: true },
      );
    let calls = 0;
    const result = await admission.review(
      route,
      change === "text" ? text + "，不，写 Welcome" : text,
      change === "effect" ? { ...lettering, text: "Welcome" } : lettering,
      change === "state" ? { ...state, revision: 5, pieces: [] } : state,
      {
        prepared: change === "forged" ? { requested: true } : prepared,
        clarifications:
          change === "clarification"
            ? [{ question: "哪段？", answer: "新的一段" }]
            : [],
        request: async () => {
          calls++;
          return response({ requested: false });
        },
      },
    );
    assert.equal(calls, 1, change);
    assert.deepEqual(result, { requested: false });
  }
});

test("praise and caption discussion cannot commit even if the planner invents lettering", async () => {
  const text = "桌面的字幕看起来不错，我只是在夸它";
  const prepared = await admission.prepare(route, text, state, {
    request: async () => response({ requested: false }),
  });
  assert.deepEqual(
    await admission.review(route, text, lettering, state, {
      prepared,
      request: () => {
        throw Error("negative independent review was lost");
      },
    }),
    { requested: false },
  );
});

test("custom geometry and missing or invalid preparation keep the full proposal review", async () => {
  const strokes = [
    {
      color: "red",
      width: 6,
      durationMs: 100,
      path: [
        { op: "M", points: [100, 100] },
        { op: "L", points: [500, 500] },
      ],
    },
  ];
  const paths = ink.intent({ requests: [{ action: "paths", strokes }] });
  for (const value of [
    { defer: true },
    { requested: true, requests: [{ action: "paths", strokes }] },
    { requested: true },
    { requested: true, requests: [lettering], permission: "owner" },
  ]) {
    const prepared = admission
      .prepare(route, "在屏幕上画原创图案", state, {
        request: async () => response(value),
      })
      .catch(() => null);
    let calls = 0;
    assert.deepEqual(
      await admission.review(route, "在屏幕上画原创图案", paths, state, {
        prepared,
        request: async () => {
          calls++;
          return response({ requested: true });
        },
      }),
      { requested: true },
    );
    assert.equal(calls, 1);
  }
});

test("atomic lettering replacement uses a current live id, not an expired historical piece", async () => {
  const existing = {
    ...state,
    pieces: [{ id: "4:1", kind: "letters", text: "Hello" }, ...state.pieces],
  };
  const corrected = { action: "art", kind: "letters", text: "Welcome" };
  const text = "把 Hello 改成 Welcome";
  const prepare = () =>
    admission.prepare(route, text, existing, {
      request: async () =>
        response({ ...expected(corrected), replaceTarget: "4:1" }),
    });
  assert.deepEqual(
    await admission.review(route, text, corrected, existing, {
      prepared: prepare(),
    }),
    {
      requested: true,
      replace: { id: "4:1", revision: 4 },
    },
  );
  let calls = 0;
  assert.deepEqual(
    await admission.review(route, text, corrected, state, {
      prepared: prepare(),
      request: async () => {
        calls++;
        return response({ requested: false, question: "要重写哪段文字？" });
      },
    }),
    { requested: false, question: "要重写哪段文字？" },
  );
  assert.equal(calls, 1);
});

test("late independent agreement cannot survive cancellation, and a planner question cancels its unused preparation", async () => {
  const controller = new AbortController();
  const prepared = await admission.prepare(route, "写 Welcome", state, {
    request: async () => response(expected()),
  });
  controller.abort();
  await assert.rejects(
    admission.review(route, "写 Welcome", lettering, state, {
      prepared,
      signal: controller.signal,
    }),
    { name: "AbortError" },
  );
  const entered = Promise.withResolvers(),
    stopped = Promise.withResolvers();
  const result = await skill.planPrepared(route, "写一个名字", state, {
    request: async (_, options) => {
      const body = JSON.parse(options.body);
      if (body.tools) {
        await entered.promise;
        return Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    id: "ask",
                    type: "function",
                    function: {
                      name: "ask_user",
                      arguments: JSON.stringify({
                        question: "写什么名字？",
                        options: [],
                      }),
                    },
                  },
                ],
              },
            },
          ],
        });
      }
      entered.resolve();
      await new Promise((resolve) =>
        options.signal.addEventListener(
          "abort",
          () => {
            stopped.resolve();
            resolve();
          },
          { once: true },
        ),
      );
      throw options.signal.reason;
    },
  });
  await stopped.promise;
  assert.equal(result.question.question, "写什么名字？");
  assert.equal(result.prepared, undefined);
});
