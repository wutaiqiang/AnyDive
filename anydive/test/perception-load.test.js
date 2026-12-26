const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { HarnessBus } = require("../app/harness/bus");
const { PerceptionContext } = require("../app/harness/perception-context");
const { VisualPerception } = require("../app/harness/visual-perception");
const { modelScheduler } = require("../app/harness/scheduler");

// Virtual wall time, real observer -> model-request -> scheduler -> HTTP
// parser -> bus/cache. Only the endpoint and sensors are simulated. Latency
// bands/overlap reflect private traces; NO private text, images or identifiers
// are fixtures. These are race/load regressions, not Mac/VLM accuracy tests.
function rig(t, { delay = () => 800, response, ...options } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 10000;
  const clock = () => now;
  const harness = new HarnessBus({ clock });
  const inputs = new PerceptionContext({ harness, clock });
  const keys = { screen: "display:1", camera: "camera:1" };
  const enabled = { screen: true, camera: true };
  const requests = [],
    reports = [],
    published = [];
  const original = global.fetch;
  global.fetch = async (_url, init) => {
    const body = JSON.parse(init.body);
    const context = JSON.parse(body.messages[1].content[0].text);
    const row = {
      source: context.source,
      context,
      at: now,
      signal: init.signal,
    };
    requests.push(row);
    // Intentionally non-cooperative: transport cancellation must still detach
    // the caller, release its lease and suppress the eventual HTTP response.
    await new Promise((resolve) => setTimeout(resolve, delay(row)));
    return (
      response?.(row) ??
      Response.json({
        choices: [
          {
            message: {
              content: JSON.stringify({
                summary: `${context.source} frame ${context.frame.sequence}`,
                facts: [context.inputs.at(-1)?.text || "no query"],
                uncertainty: "",
              }),
            },
          },
        ],
      })
    );
  };
  const perception = new VisualPerception({
    harness,
    clock,
    sourceKey: (source) => keys[source],
    enabled: (source) => enabled[source],
    context: (source) =>
      inputs.snapshot(source, {
        scopes: ["desktop"],
        goals: [harness.goalCurrent("desktop")],
      }),
    route: () => ({
      host: "ollama",
      base: "https://example.test/v1",
      model: "fixture",
    }),
    report: (row) => reports.push(row),
    ...options,
  });
  harness.on("perception.observed", ({ payload }) => published.push(payload));
  t.after(async () => {
    perception.reset();
    await tick();
    global.fetch = original;
    assert.equal(modelScheduler.snapshot().active, 0);
    assert.equal(modelScheduler.snapshot().queued, 0);
  });
  const advance = async (ms) => {
    for (let n = 0; n < ms; n += 20) {
      const step = Math.min(20, ms - n);
      now += step;
      t.mock.timers.tick(step);
      await tick();
    }
  };
  const frame = (source, sequence) =>
    perception.offer(source, {
      sequence,
      at: now,
      url: `synthetic:${source}:${sequence}`,
    });
  const input = (phase, value, channel = "microphone") => {
    inputs.record({
      admitted: true,
      phase,
      value,
      channel,
      speaker: { id: "owner", role: "owner" },
      scope: "desktop",
      sources: ["screen", "camera"],
    });
    perception.refresh();
  };
  return {
    perception,
    harness,
    inputs,
    keys,
    enabled,
    requests,
    reports,
    published,
    advance,
    frame,
    input,
    now: clock,
  };
}

test("continuous ASR corrections cannot starve either eye under delayed HTTP and camera frame pressure", async (t) => {
  // Includes the ~0.7-1.1 s grounding latency range seen in a real trace.
  const f = rig(t, { delay: (r) => (r.source === "screen" ? 800 : 1070) });
  f.harness.beginGoal("inspect visible cards", { scope: "desktop" });
  for (let n = 0; n < 60; n++) {
    f.frame("camera", n + 1);
    if (n % 12 === 0) f.frame("screen", n + 1);
    if (n % 2 === 0) f.input("partial", `select candidate ${n}`);
    await f.advance(100);
    for (const source of ["screen", "camera"]) {
      const lane = f.perception.lane(source);
      assert(!lane.pending || lane.pending === lane.latest);
    }
  }
  for (const source of ["screen", "camera"]) {
    const rows = f.published.filter((r) => r.source === source);
    assert(
      rows.length >= 4,
      `${source}: no useful scene while user kept speaking`,
    );
    assert(rows.every((r) => r.contextMatched === false));
    assert(rows.every((r) => r.facts.length === 0));
    assert(rows.every((r) => r.analyzedAt - r.capturedAt <= 5000));
  }
  f.input("final", "select the second card");
  f.harness.beginGoal("select the second card", { scope: "desktop" });
  for (let n = 60; n < 90; n++) {
    f.frame("camera", n + 1);
    if (n % 12 === 0) f.frame("screen", n + 1);
    await f.advance(100);
  }
  const ready = f.perception.read(["screen", "camera"]);
  assert.equal(ready.length, 2);
  assert(ready.every((r) => r.contextMatched));
  assert(ready.every((r) => r.facts[0] === "select the second card"));
  assert(f.requests.length < 22, "frame rate must not become request rate");
  assert.equal(f.harness.effects.rows.size, 0);
  assert.equal(f.harness.input.snapshot().active, false);
  t.diagnostic(
    JSON.stringify({
      requests: f.requests.length,
      observations: f.published.length,
      contextChanged: f.published.filter((r) => !r.contextMatched).length,
    }),
  );
});

test("two eyes recover after nine grounding calls plus foreground preemption; only latest pending frame runs", async (t) => {
  const f = rig(t, { delay: () => 2800 });
  f.frame("screen", 1);
  f.frame("camera", 1);
  await f.advance(40);
  const held = await Promise.all(
    Array.from({ length: 9 }, () =>
      modelScheduler.acquire({
        resource: "https://example.test",
        priority: "P1",
      }),
    ),
  );
  const extra = await Promise.all(
    Array.from({ length: 2 }, () =>
      modelScheduler.acquire({
        resource: "https://example.test",
        priority: "P1",
      }),
    ),
  );
  await f.advance(100);
  assert.equal(f.requests.filter((r) => r.signal.aborted).length, 1);
  assert(f.reports.some((r) => r.state === "cancelled"));
  assert(f.reports.every((r) => r.state !== "failed"));
  for (let n = 2; n <= 20; n++) {
    f.frame("screen", n);
    f.frame("camera", n);
    await f.advance(100);
  }
  held.concat(extra).forEach((lease) => lease.release());
  for (let n = 21; n <= 60; n++) {
    f.frame("screen", n);
    f.frame("camera", n);
    await f.advance(100);
  }
  for (const source of ["screen", "camera"]) {
    const rows = f.published.filter((r) => r.source === source && r.frame > 1);
    assert(rows.length > 0, `${source} never recovered after foreground work`);
    assert(rows.every((r) => r.analyzedAt - r.capturedAt <= 5000));
  }
  // 2.8 s/request can leave gaps in a 5 s capture-age cache, especially after
  // waiting for foreground capacity. Do not "fix" this by rejuvenating stale
  // frames, nor claim a usable snapshot is guaranteed at every instant.
  assert(
    f.perception
      .read(["screen", "camera"])
      .every((r) => f.now() - r.capturedAt <= 5000),
  );
  assert(f.requests.length <= 6, "obsolete frames became a FIFO");
  assert(
    !f.published.some(
      (r) =>
        r.source === f.requests.find((r) => r.signal.aborted).source &&
        r.frame === 1,
    ),
  );
  assert.equal(f.perception.snapshot().screen.failures, 0);
  assert.equal(f.perception.snapshot().camera.failures, 0);
});

test("late results retain capture age and cannot cross a display/camera generation or source opt-out", async (t) => {
  const f = rig(t, { delay: () => 2500 });
  f.frame("screen", 1);
  f.frame("camera", 1);
  await f.advance(1000);
  f.keys.screen = "display:2";
  f.frame("screen", 2);
  f.enabled.camera = false;
  f.harness.invalidateSource("camera");
  await f.advance(2600);
  assert.equal(f.published.length, 1);
  assert.equal(f.published[0].source, "screen");
  assert.equal(f.published[0].frame, 2);
  assert.equal(f.published[0].capturedAt, 11000);
  assert.equal(f.perception.read(["camera"]).length, 0);
  await f.advance(2500);
  assert.deepEqual(f.perception.read(["screen"]), []);
});

test("transient provider outage probes again without toggling the source, with a bounded retry budget", async (t) => {
  let healthy = false;
  const f = rig(t, {
    delay: () => 100,
    retryMs: 200,
    circuitCooldownMs: 1000,
    maxCircuitProbes: 2,
    response: () => (healthy ? undefined : Response.json({}, { status: 503 })),
  });
  for (let n = 1; n <= 9; n++) {
    f.frame("screen", n);
    await f.advance(100);
  }
  assert.equal(f.requests.length, 3);
  assert.equal(f.perception.snapshot().screen.circuitOpen, true);
  healthy = true;
  for (let n = 10; n <= 30; n++) {
    f.frame("screen", n);
    await f.advance(100);
  }
  assert.equal(f.perception.read(["screen"]).length, 1);
  assert.equal(f.perception.snapshot().screen.circuitOpen, false);
  assert.equal(f.perception.snapshot().screen.failures, 0);
});

test("a sustained outage exhausts half-open probes instead of retrying forever", async (t) => {
  const f = rig(t, {
    delay: () => 20,
    intervalMs: 100,
    retryMs: 100,
    circuitCooldownMs: 200,
    maxCircuitProbes: 2,
    response: () => Response.json({}, { status: 503 }),
  });
  for (let n = 1; n <= 100; n++) {
    f.frame("screen", n);
    await f.advance(100);
  }
  assert.equal(f.requests.length, 5); // 3 failures + 2 probes
  assert.equal(f.perception.snapshot().screen.retryAfterMs, null);
  assert.equal(f.perception.snapshot().screen.circuitOpen, true);
  assert.equal(f.published.length, 0);
});

test("an over-deadline camera request does not stall screen or publish its late HTTP body", async (t) => {
  const f = rig(t, { delay: (r) => (r.source === "camera" ? 5200 : 800) });
  for (let n = 1; n <= 60; n++) {
    f.frame("camera", n);
    if (n % 10 === 1) f.frame("screen", n);
    await f.advance(100);
  }
  assert(f.published.filter((r) => r.source === "screen").length >= 5);
  assert(!f.published.some((r) => r.source === "camera"));
  assert.equal(f.requests.filter((r) => r.source === "camera").length, 1);
  assert.equal(f.perception.snapshot().camera.failures, 1);
  assert(f.reports.some((r) => r.source === "camera" && r.state === "failed"));
});
