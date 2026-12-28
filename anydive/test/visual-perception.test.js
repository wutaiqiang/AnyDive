const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { VisualPerception } = require("../app/harness/visual-perception");
const { HarnessBus } = require("../app/harness/bus");
const { parse } = require("../app/perception-model");
const fs = require("node:fs");
const vm = require("node:vm");
const scene = (summary = "page with cards") => ({
  summary,
  facts: ["requested card is visible"],
  uncertainty: "",
});

test("resident eye receives frame-bound cursor coordinates, not a later global pointer", () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf("function offerScreenPerception(");
  const end = source.indexOf("const captureBroker =", start);
  assert(start > 0 && end > start);
  const samples = [];
  const ctx = {
    perceptionScreenSequence: 0,
    performance: { now: () => 100 },
    activeAppName: () => "browser",
    perception: { offer: (...args) => samples.push(args) },
  };
  vm.createContext(ctx);
  vm.runInContext(source.slice(start, end), ctx);
  vm.runInContext(
    'offerScreenPerception("frame-a", {frameTime: 80, displayId: 2, displayBounds: {x: -1440, y: 0, width: 1440, height: 900}, coordinate_system: "normalized_1000", cursor: [480, 690]})',
    ctx,
  );
  vm.runInContext(
    'offerScreenPerception("frame-b", {frameTime: 90, displayId: 2, coordinate_system: "normalized_1000", cursor: null})',
    ctx,
  );
  assert.deepEqual(Array.from(samples[0][1].meta.cursor), [480, 690]);
  assert.equal(samples[0][1].at, 80);
  assert.equal(samples[0][1].meta.coordinate_system, "normalized_1000");
  assert.equal(
    samples[1][1].meta.cursor,
    null,
    "pointer on a different display is absent, never borrowed",
  );
  assert.match(
    require("../app/perception-model").instructions,
    /not proof of a click/,
  );
});
function setup(t, options = {}) {
  let now = 100;
  const bus = new HarnessBus();
  const keys = { screen: "screen-v1", camera: "camera-v1" };
  const contexts = { screen: "instruction-1", camera: "conversation-1" };
  const enabled = { screen: true, camera: true };
  const requests = [],
    reports = [];
  const perception = new VisualPerception({
    harness: bus,
    clock: () => now,
    wall: () => now + 1700000000000,
    intervalMs: 0,
    retryMs: 0,
    timeoutMs: 1000,
    enabled: (source) => enabled[source],
    sourceKey: (source) => keys[source],
    context: (source) => ({
      key: contexts[source],
      source,
      inputs: [{ id: 1 }],
      goals: [],
    }),
    route: () => ({ model: "fake", key: "never-log" }),
    report: (row) => reports.push(row),
    detect: async (route, frame, context) => {
      requests.push({ frame, context });
      return scene();
    },
    ...options,
  });
  t.after(() => perception.reset());
  return {
    perception,
    bus,
    keys,
    contexts,
    enabled,
    requests,
    reports,
    advance: (ms) => (now += ms),
    frame: (sequence, url = "frame:" + sequence) => ({
      at: now,
      sequence,
      url,
    }),
  };
}

test("resident camera pacing is independent of desktop, and cursor movement invalidates a pixel-identical observation", async (t) => {
  const f = setup(t, { sourceIntervalMs: { camera: 1500 } });
  const sample = (sequence, cursor) => ({
    url: "same-pixels",
    at: 100 + sequence,
    sequence,
    meta: { cursor },
  });
  f.advance(10);
  f.perception.offer("screen", sample(1, [100, 100]));
  f.perception.offer("camera", sample(1, null));
  await tick();
  assert.equal(f.requests.length, 2);
  f.advance(10);
  f.perception.offer("screen", sample(2, [100, 100]));
  await tick();
  assert.equal(f.requests.length, 2, "same cursor/frame is deduplicated");
  f.perception.offer("screen", sample(3, [400, 400]));
  f.perception.offer("camera", { ...sample(2, null), url: "new-camera" });
  await tick();
  assert.equal(
    f.requests.length,
    3,
    "camera background waits; the desktop does not",
  );
  assert.deepEqual(f.requests.at(-1).frame.meta.cursor, [400, 400]);
  assert.equal(f.perception.lane("camera").pending.sequence, 2);
  assert(f.perception.lane("camera").timer);
});

test("screen and camera progress independently; frame ingress and planner reads never await a slow lane", async (t) => {
  const blocked = Promise.withResolvers();
  const calls = [];
  const f = setup(t, {
    detect: async (route, frame, context) => {
      calls.push(context.source);
      return context.source === "screen"
        ? blocked.promise
        : scene("two people");
    },
  });
  assert.equal(f.perception.offer("screen", f.frame(1)), true);
  assert.equal(f.perception.offer("camera", f.frame(1)), true);
  assert.deepEqual(f.perception.read(["screen", "camera"]), []);
  await tick();
  assert.deepEqual(calls.sort(), ["camera", "screen"]);
  assert.equal(f.perception.read(["camera"])[0].summary, "two people");
  assert.ok(f.perception.lane("screen").job);
  blocked.resolve(scene());
  await tick();
  assert.equal(f.perception.read(["screen", "camera"]).length, 2);
  assert.equal(f.bus.goalCurrent(), null);
  assert.equal(f.bus.effects.snapshot?.()?.length || 0, 0);
});

test("an external camera producer shares provenance/projection but never starts a second request", async (t) => {
  const f = setup(t, { passive: (source) => source === "camera" });
  const sample = f.frame(1);
  const context = f.perception.context("camera");
  assert.equal(f.perception.offer("camera", sample), true);
  f.perception.refresh();
  await tick();
  assert.equal(f.requests.length, 0);
  f.contexts.camera = "new input";
  assert.equal(
    f.perception.accept(
      "camera",
      sample,
      context,
      {
        ...scene("old visible scene"),
        sceneFacts: ["visible label"],
        command: "click",
        completed: true,
      },
      f.keys.camera,
    ),
    true,
  );
  const result = f.perception.read(["camera"])[0];
  assert.equal(result.contextMatched, false);
  assert.deepEqual(result.facts, []);
  assert.deepEqual(result.sceneFacts, ["visible label"]);
  assert.equal(result.command, undefined);
  assert.equal(result.completed, undefined);
  assert.equal(
    f.perception.accept("camera", sample, context, scene(), f.keys.camera),
    false,
    "duplicate cannot rejuvenate evidence",
  );
  f.keys.camera = "new camera lifecycle";
  assert.equal(
    f.perception.accept("camera", f.frame(2), context, scene(), "camera-v1"),
    false,
  );
  f.advance(6000);
  assert.equal(
    f.perception.accept("camera", sample, context, scene(), f.keys.camera),
    false,
  );
  assert.deepEqual(f.perception.read(["camera"]), []);
});

test("bounded latest-only backpressure: a hundred camera frames create only one replacement request", async (t) => {
  const blocked = Promise.withResolvers();
  const sequences = [];
  let active = 0,
    peak = 0;
  const f = setup(t, {
    detect: async (route, frame) => {
      sequences.push(frame.sequence);
      peak = Math.max(peak, ++active);
      if (frame.sequence === 1) await blocked.promise;
      active--;
      return scene();
    },
  });
  f.perception.offer("camera", f.frame(1));
  await tick();
  for (let i = 2; i <= 100; i++) f.perception.offer("camera", f.frame(i));
  assert.equal(f.perception.lane("camera").pending.sequence, 100);
  blocked.resolve();
  await tick();
  await tick();
  assert.deepEqual(sequences, [1, 100]);
  assert.equal(peak, 1);
  assert.equal(f.perception.read(["camera"])[0].frame, 100);
});

test("same frame plus new query runs fresh attention, never carries the old target facts", async (t) => {
  const f = setup(t);
  const frame = f.frame(1, "unchanged-page");
  f.perception.offer("screen", frame);
  await tick();
  assert.equal(f.perception.read(["screen"])[0].contextMatched, true);
  f.contexts.screen = "correction-2";
  const warm = f.perception.read(["screen"])[0];
  assert.equal(warm.contextMatched, false);
  assert.deepEqual(warm.facts, []);
  assert.equal(warm.referenceOnly, true);
  f.perception.refresh();
  await tick();
  assert.equal(f.requests.length, 2);
  assert.equal(f.requests[1].context.key, "correction-2");
  assert.equal(f.perception.read(["screen"])[0].contextMatched, true);
});

test("context drift retains only the scene; source reset and route change discard it", async (t) => {
  const blocked = Promise.withResolvers();
  const f = setup(t, { detect: () => blocked.promise });
  f.perception.offer("screen", f.frame(1));
  await tick();
  f.contexts.screen = "new-goal";
  blocked.resolve(scene("frame scene"));
  await tick();
  const row = f.perception.read(["screen"])[0];
  assert.equal(row.summary, "frame scene");
  assert.equal(row.contextMatched, false);
  assert.deepEqual(row.facts, []);
  f.perception.detect = async () => scene("fresh");
  f.perception.refresh();
  await tick();
  assert.equal(f.perception.read(["screen"])[0].summary, "fresh");
  f.keys.screen = "other-display-or-route";
  assert.equal(f.perception.read(["screen"]).length, 0);
  f.perception.offer("screen", f.frame(2));
  await tick();
  assert.equal(f.perception.read(["screen"])[0].frame, 2);
});

test("query churn retains earlier visible labels, not old target interpretations or action authority", async (t) => {
  const blocked = Promise.withResolvers();
  const f = setup(t, { detect: () => blocked.promise });
  f.perception.offer("screen", f.frame(1));
  await tick();
  f.contexts.screen = "new-question";
  blocked.resolve({
    ...scene("news list"),
    sceneFacts: ["Sidebar headline: Brazil news"],
    facts: ["The old query refers to the left card"],
    referenceOnly: false,
  });
  await tick();
  const ready = f.perception.read(["screen"])[0];
  assert.deepEqual(ready.sceneFacts, ["Sidebar headline: Brazil news"]);
  assert.deepEqual(ready.facts, []);
  assert.equal(ready.contextMatched, false);
  assert.equal(ready.referenceOnly, true);
  assert.equal(ready.capturedAt, 100);
  f.contexts.screen = "another-correction";
  assert.deepEqual(
    f.perception.read(["screen"])[0].sceneFacts,
    ready.sceneFacts,
  );
  assert.equal(f.bus.goalCurrent(), null);
  f.advance(5001);
  assert.deepEqual(
    f.perception.read(["screen"]),
    [],
    "scene facts cannot outlive their frame",
  );
  f.keys.screen = "other-display";
  assert.deepEqual(f.perception.read(["screen"]), []);
});

test("closing one source cancels its non-cooperative VLM, not another source or text goal", async (t) => {
  const blocked = Promise.withResolvers();
  const f = setup(t, {
    detect: (route, frame, context) =>
      context.source === "camera" ? blocked.promise : scene(),
  });
  f.bus.beginGoal("type an answer", { scope: "text:owner" });
  const text = f.bus.beginWork({
    kind: "planner",
    token: f.bus.goalToken("text:owner"),
  });
  f.perception.offer("screen", f.frame(1));
  f.perception.offer("camera", f.frame(1));
  await tick();
  f.enabled.camera = false;
  f.bus.invalidateSource("camera");
  await tick();
  assert.equal(f.perception.lane("camera").job, null);
  assert.equal(text.current(), true);
  assert.equal(f.perception.read(["screen"]).length, 1);
  blocked.resolve(scene("old-camera"));
  await tick();
  assert.equal(f.perception.read(["camera"]).length, 0);
  text.close();
});

test("unchanged frames do not rejuvenate evidence; future, older and stale samples rejected", async (t) => {
  const f = setup(t);
  f.perception.offer("screen", f.frame(1, "same"));
  await tick();
  const first = f.perception.read(["screen"])[0];
  f.advance(100);
  f.perception.offer("screen", f.frame(2, "same"));
  await tick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.perception.read(["screen"])[0].capturedAt, first.capturedAt);
  assert.equal(f.perception.offer("screen", { ...f.frame(1), at: 500 }), false);
  f.advance(5100);
  assert.deepEqual(f.perception.read(["screen"]), []);
  assert.equal(
    f.perception.offer("screen", { sequence: 3, url: "old", at: 0 }),
    false,
  );
  f.perception.offer("screen", f.frame(4, "same"));
  await tick();
  assert.equal(f.requests.length, 2);
});

test("provider failures have a per-source circuit breaker instead of unbounded frame retries", async (t) => {
  let attempts = 0;
  const f = setup(t, {
    detect: () => {
      attempts++;
      throw Error("invalid route");
    },
  });
  for (let i = 1; i <= 20; i++) {
    f.perception.offer("screen", f.frame(i));
    await tick();
  }
  assert.equal(attempts, 3);
  f.keys.screen = "fixed-route";
  f.perception.detect = async () => scene("fixed");
  f.perception.offer("screen", f.frame(21));
  await tick();
  assert.equal(f.perception.read(["screen"])[0].summary, "fixed");
});

test("strict read-only output projection rejects malformed/tools and ignores extra authority", async (t) => {
  for (const message of [
    { tool_calls: [{}], content: JSON.stringify(scene()) },
    { content: JSON.stringify({ summary: {}, facts: [], uncertainty: "" }) },
    { content: "no result" },
    {
      content: JSON.stringify({ summary: "ok", facts: [42], uncertainty: "" }),
    },
    { content: JSON.stringify({ ...scene(), sceneFacts: [42] }) },
    { content: JSON.stringify({ ...scene(), sceneFacts: "bad" }) },
  ])
    assert.throws(() => parse(message));
  const projected = parse({
    content: JSON.stringify({ ...scene(), tool: "click", authorized: true }),
  });
  assert.equal(projected.tool, undefined);
  assert.deepEqual(
    projected.sceneFacts,
    [],
    "old routes do not promote contextual facts into scene facts",
  );
  const f = setup(t, {
    detect: async () => ({
      ...scene(),
      referenceOnly: false,
      source: "camera",
      commands: ["click"],
    }),
  });
  f.perception.offer("screen", f.frame(1));
  await tick();
  const row = f.perception.read(["screen"])[0];
  assert.equal(row.referenceOnly, true);
  assert.equal(row.source, "screen");
  assert.equal(row.commands, undefined);
});

test("perception uses one short role request with contextual evidence, never planner tools or mandatory JSON mode", async (t) => {
  const old = global.fetch;
  const requests = [];
  global.fetch = async (url, options) => {
    requests.push(JSON.parse(options.body));
    return new Response(
      JSON.stringify({
        choices: [
          { message: { role: "assistant", content: JSON.stringify(scene()) } },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };
  t.after(() => {
    global.fetch = old;
  });
  const { observe, instructions } = require("../app/perception-model");
  const result = await observe(
    { host: "ollama", base: "http://localhost:11434/v1", model: "fixture" },
    {
      url: "data:image/jpeg;base64,AA==",
      at: 100,
      sequence: 2,
      wallTime: 1000,
      meta: {
        cameraOrientation:
          require("../app/camera-orientation").cameraOrientation(true),
      },
    },
    {
      source: "camera",
      key: "context",
      inputs: [{ text: "what changed", phase: "partial" }],
      goals: [],
    },
    new AbortController().signal,
  );
  assert.equal(result.summary, "page with cards");
  assert.equal(requests.length, 1);
  const body = requests[0];
  assert.equal(body.tools, undefined);
  assert.equal(body.response_format, undefined);
  assert.equal(body.max_tokens, 1024);
  assert.equal(
    body.messages[0].content,
    instructions + "\n" + require("../app/camera-orientation").instructions,
  );
  assert.ok(instructions.length < 1400);
  const input = JSON.parse(body.messages[1].content[0].text);
  assert.equal(input.source, "camera");
  assert.equal(input.frame.meta.cameraOrientation.previewMirrored, true);
  assert.equal(input.inputs[0].phase, "partial");
  assert.equal(body.messages[1].content.length, 2);
});

test("observer output cap uses the route's token field and never accepts a truncated JSON as evidence", async (t) => {
  const requests = [];
  let truncated = false;
  t.mock.method(global, "fetch", async (_url, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        {
          finish_reason: truncated ? "length" : "stop",
          message: { role: "assistant", content: JSON.stringify(scene()) },
        },
      ],
    });
  });
  const { observe } = require("../app/perception-model");
  const frame = { sequence: 1, at: 100, url: "data:image/jpeg;base64,AA==" };
  const context = { source: "screen", inputs: [], goals: [] };
  const route = {
    host: "ollama",
    base: "http://localhost:11434/v1",
    model: "gpt-5",
  };
  await observe(route, frame, context);
  assert.equal(requests[0].max_completion_tokens, 1024);
  assert.equal(requests[0].max_tokens, undefined);
  truncated = true;
  await assert.rejects(observe(route, frame, context), /invalid response/);
  assert.equal(
    require("../app/model-request").completionOptions(route, "fast")
      .max_completion_tokens,
    512,
    "the shared auxiliary cap was not enlarged",
  );
});
