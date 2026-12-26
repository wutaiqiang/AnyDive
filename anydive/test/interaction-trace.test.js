const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const trace = require("../app/interaction-trace");
const diagnostics = require("../app/runtime-diagnostics");
const { fields } = require("../app/diagnostics");
const { startRequest, finishRequest } = require("../app/model-request");
const { NarrationPlayback } = require("../app/narration-playback");
const { InputArbiter } = require("../app/harness/input-arbiter");
test("independent inputs retain correlation across asynchronous work, without text or authority fields", async () => {
  const a = trace.create("voice"),
    b = trace.create("text");
  assert.notEqual(a.interactionId, b.interactionId);
  const results = await Promise.all(
    [a, b].map((v) =>
      trace.run({ ...v, text: "PRIVATE", authority: "control" }, async () => {
        await tick();
        return trace.current();
      }),
    ),
  );
  assert.deepEqual(results, [a, b]);
  assert.deepEqual(trace.current(), {});
  assert.deepEqual(fields({ ...a, text: "private", key: "SECRET" }), a);
});
test("a goal attaches to its own input and callbacks stay bound after a later input starts", () => {
  const a = trace.create("voice"),
    b = trace.create("text");
  let cb;
  trace.run(a, () => {
    trace.goal({ goalId: 7, revision: 3 });
    cb = trace.bind(() => trace.current());
  });
  trace.run(b, () => {
    assert.deepEqual(cb(), { ...a, goalId: 7, goalRevision: 3 });
    assert.deepEqual(trace.current(), b);
  });
});
test("ASR speculative and final callbacks share the originating merged utterance", async () => {
  const a = trace.create("voice"),
    seen = [];
  const cb = trace.callbacks({
    speculate: async () => {
      await tick();
      seen.push(trace.current());
    },
    final: () => seen.push(trace.current()),
  });
  await cb.speculate("PRIVATE", { interactionTrace: a });
  cb.final("PRIVATE", { interactionTrace: a });
  assert.deepEqual(seen, [a, a]);
});
test("native lease cancellation is attributed to its original input, never the interrupter", () => {
  const events = [],
    input = new InputArbiter({ report: (v) => events.push(v) }),
    a = trace.create("text"),
    b = trace.create("voice");
  const lease = trace.run(a, () => input.tryAcquire({ source: "pilot" }));
  trace.run(b, () => {
    input.cancel();
    lease.release();
  });
  assert(events.every((e) => e.interactionId === a.interactionId));
});
test("request payload and completion correlate with origin even when another input consumes response", async (t) => {
  const events = [];
  diagnostics.configure(
    (e, v) => events.push([e, v]),
    () => true,
    () => true,
  );
  t.after(() => diagnostics.configure());
  const a = trace.create("text"),
    b = trace.create("voice");
  const response = await trace.run(a, () =>
    startRequest({
      url: "https://example.invalid/chat/completions",
      headers: {},
      body: { model: "fixture", messages: [] },
      request: async () => new Response("{}", { status: 200 }),
    }),
  );
  trace.run(b, () =>
    finishRequest(response.response, null, {
      message: { role: "assistant", content: "ok" },
    }),
  );
  assert(
    events
      .filter(([e]) => e === "model-request" || e === "model-payload")
      .every(([, v]) => v.interactionId === a.interactionId),
  );
});
test("TTS first-play and finish ACK from renderer preserve input trace", async (t) => {
  const events = [];
  diagnostics.configure(
    (e, v) => events.push([e, v]),
    () => true,
  );
  t.after(() => diagnostics.configure());
  const a = trace.create("voice"),
    b = trace.create("text"),
    sent = [];
  const playback = new NarrationPlayback((v) => sent.push(v));
  const pending = trace.run(a, () =>
    playback.play(
      { samples: new Float32Array(160), sampleRate: 16000, speechId: 1 },
      new AbortController().signal,
    ),
  );
  trace.run(b, () => playback.receive({ id: sent[0].id, state: "ended" }));
  // Normal renderer ACK method differs by state; finish via trusted pending closure.
  if (playback.pending) trace.run(b, () => playback.pending.finish());
  await pending;
  assert(
    events
      .filter(([e]) => e === "voice-playback")
      .every(([, v]) => v.interactionId === a.interactionId),
  );
});

test("caption correlation lists are bounded numeric metadata and survive diagnostic redaction", () => {
  const a = trace.create("system"),
    b = trace.create("screen");
  const joined = trace.merge([a, b]);
  assert.deepEqual(fields(joined), joined);
  const dirty = fields({
    ...a,
    relatedInteractionIds: [
      b.interactionId,
      b.interactionId,
      "KEY",
      -1,
      Infinity,
      999999999999,
    ],
  });
  assert.deepEqual(dirty, joined);
  assert(!JSON.stringify(joined).includes("KEY"));
  assert.equal(
    trace.merge([
      a,
      ...Array.from({ length: 20 }, () => trace.create("system")),
    ]).relatedInteractionIds.length,
    5,
  );
});

test("screen semantic and digest analysis use one fresh observation origin instead of enabling command", async () => {
  const { ScreenSemantic } = require("../app/harness/screen-semantic");
  const seen = [];
  const enabling = trace.create("voice");
  const semantic = new ScreenSemantic({
    grab: async () => {
      seen.push(trace.current());
      return "frame";
    },
    analyze: async () => {
      seen.push(trace.current());
      return { summary: "bounded" };
    },
    onUpdate: () => seen.push(trace.current()),
  });
  await trace.run(enabling, () => semantic.refresh());
  assert.equal(seen.length, 3);
  assert(seen.every((v) => v.interactionSource === "screen"));
  assert.equal(new Set(seen.map((v) => v.interactionId)).size, 1);
  assert.notEqual(seen[0].interactionId, enabling.interactionId);
  semantic.stop();
});
