const test = require("node:test");
const assert = require("node:assert/strict");
const streams = require("../docs/information-flow/review-streams");
const video = require("../docs/information-flow/review-video");
const row = (event, at, value = {}) => ({
  event,
  time: new Date(at).toISOString(),
  session: "synthetic",
  ...value,
});

test("video chooses an actually supported container, preferring MP4", () => {
  assert.equal(video.format({}), null);
  assert.equal(video.format({ isTypeSupported: () => false }), null);
  assert.equal(video.format({ isTypeSupported: () => true }).extension, "mp4");
  const webm = video.format({
    isTypeSupported: (mime) => mime === "video/webm",
  });
  assert.deepEqual(webm, { mime: "video/webm", extension: "webm" });
});

test("video timing shares replay compression and keeps opening/final holds", () => {
  const items = streams.rows({
    events: [0, 1000, 100000].map((at) => ({
      record: row("voice-partial", at),
    })),
  });
  const plan = video.plan(items, 4);
  assert.deepEqual(plan.offsets, [1000, 1250, 3250]);
  assert.equal(plan.duration, 4750);
  assert.equal(video.positionAt(plan, 0), 0);
  assert.equal(video.positionAt(plan, 1249), 0);
  assert.equal(video.positionAt(plan, 1250), 1);
  assert.equal(video.positionAt(plan, plan.duration), 2);
  assert.equal(video.plan(items, 123).speed, 4);
});

test("video refuses empty or unbounded exports instead of allocating forever", () => {
  assert.throws(() => video.plan([]), /没有可导出/);
  const items = streams.rows({
    events: Array.from({ length: 100 }, (_, i) => ({
      record: row("voice-partial", i * 60000),
    })),
  });
  assert.throws(() => video.plan(items, 1), /超过 3 分钟/);
});

test("video summaries do not reveal future responses or guess missing model requests", () => {
  const request = row("model-payload", 10, {
    traceId: 7,
    state: "request",
    requestProfile: "fast",
    interactionSource: "screen",
    requestBody: {
      body: {
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  inputs: [{ phase: "partial", text: "在屏幕" }],
                }),
              },
            ],
          },
        ],
      },
    },
  });
  const response = row("model-payload", 30, {
    traceId: 7,
    state: "completed",
    recordSequence: 3,
    responseBody: { body: { content: "FUTURE_RESPONSE" } },
  });
  const data = {
    requests: [{ request, responses: [response] }],
    events: [
      { record: row("voice-admission", 5, { state: "admitted", traceId: 7 }) },
      { record: row("voice-partial", 30, { recordSequence: 2 }) },
    ],
  };
  const items = streams.rows(data);
  assert.match(video.preview(data, items, 0).trace, /尚无模型请求/);
  assert.match(video.preview(data, items, 1).input, /partial: 在屏幕/);
  assert.doesNotMatch(
    JSON.stringify(video.preview(data, items, 2)),
    /FUTURE_RESPONSE/,
  );
  assert.match(video.preview(data, items, 3).output, /FUTURE_RESPONSE/);
});

test("export filenames use a bounded safe case id, not private prompt text", () => {
  const name = video.filename(
    "../../标题<script>",
    "webm",
    new Date("2026-12-27T00:00:00Z"),
  );
  assert.match(name, /^anydive-flow-2026-12-27-[\w-]+\.webm$/);
  assert.ok(video.filename("x".repeat(1000), "mp4").length < 120);
});

test("unsupported recording fails before opening any capture tracks", async () => {
  await assert.rejects(
    video.record({ requests: [], events: [] }, { canvas: {} }),
    /浏览器不支持/,
  );
});
