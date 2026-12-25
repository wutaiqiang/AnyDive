const test = require("node:test");
const assert = require("node:assert/strict");
const {
  detectGesture,
  parseGesture,
  GestureLane,
  sameContext,
} = require("../app/gesture-vlm");
const image = "data:image/jpeg;base64,AAAA";
const pose = { gesture: "two", confidence: 0.95, ambiguous: false };
const result = { hands: [{ gesture: "two", confidence: 0.95 }] };
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("gesture perception sends one image and JSON, never desktop tools", async () => {
  let body;
  const reply = await detectGesture(
    { base: "https://example.com/v1", model: "vision" },
    image,
    {
      request: async (_, options) => {
        body = JSON.parse(options.body);
        return {
          ok: true,
          json: async () => ({
            choices: [{ message: { content: JSON.stringify(pose) } }],
          }),
        };
      },
    },
  );
  assert.deepEqual(reply, result);
  assert.equal(body.tools, undefined);
  assert.equal(body.tool_choice, undefined);
  assert.equal(body.messages[1].content[0].image_url.url, image);
  assert.deepEqual(body.response_format, { type: "json_object" });
});

test("malformed, ambiguous, unbounded confidence and action outputs fail closed", () => {
  for (const content of [
    "two",
    "```json\n{}\n```",
    "null",
    JSON.stringify({ ...pose, ambiguous: true }),
    JSON.stringify({ ...pose, confidence: "0.99" }),
    JSON.stringify({ ...pose, confidence: 1.2 }),
    JSON.stringify({ ...pose, click: [1, 2] }),
    JSON.stringify({ ...pose, gesture: "tap" }),
  ])
    assert.deepEqual(parseGesture({ content }), { hands: [] });
  assert.deepEqual(
    parseGesture({ content: JSON.stringify(pose), tool_calls: [{}] }),
    { hands: [] },
  );
});

test("only stable frames from the same question, goal revision and route can answer", async () => {
  let now = 100,
    current = { question: {}, revision: 1, route: "vision-a" };
  const rows = [];
  const lane = new GestureLane({
    clock: () => now,
    detect: async () => result,
    isCurrent: (context) => sameContext(current, context),
    onResult: (row) => rows.push(row),
  });
  await lane.offer(image, {}, current);
  now += 600;
  await lane.offer(image, {}, current);
  assert.equal(rows[1].stable, true);
  current = { ...current, revision: 2 };
  now += 600;
  await lane.offer(image, {}, current);
  assert.equal(rows[2].stable, false);
  current = { ...current, question: {} };
  now += 600;
  await lane.offer(image, {}, current);
  assert.equal(rows[3].stable, false);
});

test("busy camera frames are dropped; reset cancels and late replies cannot answer the next question", async () => {
  let resolve,
    signal,
    calls = 0;
  const rows = [];
  const lane = new GestureLane({
    detect: async (_, __, options) => {
      signal = options.signal;
      calls++;
      return new Promise((done) => {
        resolve = done;
      });
    },
    onResult: (row) => rows.push(row),
  });
  const old = lane.offer(image, {}, { question: 1 });
  await tick();
  assert.equal(await lane.offer(image, {}, { question: 1 }), false);
  lane.reset();
  assert.equal(await old, false);
  assert.equal(signal.aborted, true);
  resolve(result);
  await tick();
  assert.deepEqual(rows, []);
  lane.detect = async () => result;
  assert.equal(await lane.offer(image, {}, { question: 2 }), true);
  assert.equal(rows[0].stable, false);
  assert.equal(calls, 1);
});

test("expiry, context replacement and non-cooperating backends cannot hold the lane", async () => {
  let current = { question: 1 },
    now = 100,
    resolve;
  const rows = [];
  const lane = new GestureLane({
    maxAgeMs: 20,
    clock: () => now,
    detect: () =>
      new Promise((done) => {
        resolve = done;
      }),
    isCurrent: (value) => sameContext(value, current),
    onResult: (row) => rows.push(row),
  });
  const pending = lane.offer(image, {}, current);
  await tick();
  current = { question: 2 };
  resolve(result);
  assert.equal(await pending, false);
  now += 600;
  assert.equal(await lane.offer(image, {}, current), false);
  assert.equal(lane.active, null);
  resolve(result);
  await tick();
  assert.deepEqual(rows, []);
});

test("a completed result that exceeded the frame age budget is not published", async () => {
  let now = 0;
  const lane = new GestureLane({
    maxAgeMs: 100,
    clock: () => now,
    detect: async () => {
      now = 101;
      return result;
    },
    onResult: () => assert.fail("stale frame"),
  });
  assert.equal(await lane.offer(image, {}, {}), false);
});

test("an unsupported JSON response format fails closed without tool calls or blind retries", async () => {
  let requests = 0;
  await assert.rejects(
    detectGesture(
      { base: "https://example.com/v1", model: "incompatible-vision" },
      image,
      {
        request: async (_, options) => {
          requests++;
          const body = JSON.parse(options.body);
          assert.deepEqual(body.response_format, { type: "json_object" });
          assert.equal(body.tools, undefined);
          return { ok: false, status: 400 };
        },
      },
    ),
    /returned 400/,
  );
  assert.equal(requests, 1);
});
