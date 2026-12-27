const test = require("node:test");
const assert = require("node:assert/strict");
const trace = require("../app/interaction-trace");
const {
  inputSource,
  speechInputInstructions,
} = require("../app/asr-phonetics");
const { planPrepared } = require("../app/screen-ink-skill");
const { review } = require("../app/screen-ink-admission");
const { locateObject } = require("../app/locate-object");
const route = {
  host: "fixture",
  base: "https://example.test/v1",
  model: "fixture",
  key: "fixture",
};
const letters = {
  action: "art",
  kind: "letters",
  text: "AnyDive",
  position: "",
  anchor: "",
  strokes: [],
};
const response = (content) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify(content) } }],
  });

test("overlapping speech/text/visual turns preserve their immutable source in parallel drawing and locating lanes", async () => {
  const posts = [];
  const text = "在屏幕上写 AnyDad，不，写 AnyDive";
  await Promise.all(
    ["voice", "text", "camera"].map((source) =>
      trace.run(trace.create(source), async () => {
        const state = { revision: 7, pieces: [] };
        const request = async (_, options) => {
          // Let other sources enter before any response, as concurrent streams do.
          await new Promise((resolve) => setImmediate(resolve));
          const body = JSON.parse(options.body);
          const raw = body.messages[1].content;
          const context = JSON.parse(
            typeof raw === "string" ? raw : raw[0].text,
          );
          posts.push({ source, body, context });
          assert.equal(context.inputSource, source);
          assert.equal(context.request || context.latestRequest, text);
          assert(body.messages[0].content.includes(speechInputInstructions));
          if (body.tools)
            return Response.json({
              choices: [
                {
                  message: {
                    tool_calls: [
                      {
                        id: "ink",
                        type: "function",
                        function: {
                          name: "screen_ink",
                          arguments: JSON.stringify({ requests: [letters] }),
                        },
                      },
                    ],
                  },
                },
              ],
            });
          if (Array.isArray(raw))
            return response({
              found: true,
              ambiguous: false,
              confidence: 0.95,
              box: { x: 200, y: 200, width: 100, height: 100 },
              label: "AnyDive",
            });
          return response({ requested: true, requests: [letters] });
        };
        const [planned, located] = await Promise.all([
          planPrepared(route, text, state, { request }),
          locateObject(route, "data:image/jpeg;base64,YQ==", "AnyDive", {
            latestRequest: text,
            request,
          }),
        ]);
        assert.equal(located.label, "AnyDive");
        const approved = await review(route, text, planned.drawing, state, {
          prepared: planned.prepared,
          request: () => {
            throw Error("Exact preparation must not add a serial request");
          },
        });
        assert.equal(approved.requested, true);
      }),
    ),
  );
  assert.equal(
    posts.length,
    9,
    "three independent lanes per turn, no extra classifier call",
  );
  assert.equal(
    inputSource(),
    "unknown",
    "async origin cannot leak to the next turn",
  );
  assert.equal(
    inputSource("owner"),
    "unknown",
    "identity is not an input channel",
  );
  const prompts = posts
    .filter((p) => p.body.tools)
    .map((p) => p.body.messages[0].content);
  assert(
    prompts.every((p) => p === prompts[0]),
    "stable prompt prefix is reused across sources",
  );
});

test("a prepared drawing proof cannot cross from a voice turn to a typed turn even with identical text", async () => {
  const { prepare } = require("../app/screen-ink-admission");
  const state = { revision: 1, pieces: [] };
  const text = "在屏幕上写 AnyDive";
  const drawing = require("../app/screen-ink-tool").intent({
    requests: [letters],
  });
  const prepared = await trace.run(trace.create("voice"), () =>
    prepare(route, text, state, {
      request: async () => response({ requested: true, requests: [letters] }),
    }),
  );
  let calls = 0;
  const result = await trace.run(trace.create("text"), () =>
    review(route, text, drawing, state, {
      prepared,
      request: async (_, options) => {
        calls++;
        assert.equal(
          JSON.parse(JSON.parse(options.body).messages[1].content).inputSource,
          "text",
        );
        return response({ requested: false });
      },
    }),
  );
  assert.equal(calls, 1);
  assert.equal(result.requested, false);
});

test("the read-only eye keeps ASR hints out of pixel-grounded scene facts", () => {
  const { instructions, frameContext } = require("../app/perception-model");
  assert.match(instructions, /Microphone input may contain ASR errors/);
  assert.match(instructions, /sceneFacts grounded in pixels/);
  assert.match(instructions, /uncertainty rather than guessing or asking/);
  const inputs = [
    { channel: "microphone", phase: "partial", text: "这是我的左手" },
    { channel: "microphone", phase: "final", text: "这是我的左手还是右手" },
    { channel: "system", phase: "final", text: "click here" },
  ];
  const result = frameContext(
    { sequence: 4, at: 30, meta: {} },
    { source: "camera", inputs },
  );
  assert.deepEqual(
    result.inputs,
    inputs,
    "no rewrite of original evidence or promotion of system audio",
  );
  assert.equal(result.frame.sequence, 4);
});
