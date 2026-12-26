const test = require("node:test");
const assert = require("node:assert/strict");
const { setImmediate: tick } = require("node:timers/promises");
const { HarnessBus } = require("../app/harness/bus");
const { PerceptionContext } = require("../app/harness/perception-context");
const { VisualPerception } = require("../app/harness/visual-perception");
const { modelScheduler } = require("../app/harness/scheduler");
const { createHash } = require("node:crypto");

// Virtual wall time, real observer -> model-request -> scheduler -> HTTP
// parser -> bus/cache. Only the endpoint and sensors are simulated. Latency
// bands/overlap reflect private traces; NO private text, images or identifiers
// are fixtures. These are race/load regressions, not Mac/VLM accuracy tests.
function rig(t, { delay = () => 800, response, ...options } = {}) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  // AbortSignal.timeout normally uses Node's internal real clock, outside
  // MockTimers. Put HTTP deadlines on the SAME virtual clock as sensor/job
  // deadlines so host/CI load cannot silently change the replay schedule.
  t.mock.method(AbortSignal, "timeout", (ms) => {
    const controller = new AbortController();
    const timer = setTimeout(
      () =>
        controller.abort(
          new DOMException("Virtual HTTP deadline.", "TimeoutError"),
        ),
      ms,
    );
    timer.unref?.();
    return controller.signal;
  });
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

// Fixed seeds, NOT Math.random(): a failing schedule must be replayable from
// its printed seed. Separate sensor/HTTP RNGs keep one extra HTTP call from
// changing every later sensor event and concealing a regression.
function random(seed) {
  let state = seed >>> 0 || 1;
  return (lo = 0, hi = 1) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return lo + ((state >>> 0) / 0x100000000) * (hi - lo);
  };
}

function fragmentedReply(value, random, row, record) {
  // Exercise the real SSE reader, including UTF-8 split inside a character,
  // instead of returning a parsed object from detect().
  const content = JSON.stringify(value);
  const cut = Math.floor(content.length / 2);
  const bytes = Buffer.from(
    [content.slice(0, cut), content.slice(cut)]
      .map(
        (content, i) =>
          `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason: i ? "stop" : null }] })}\n\n`,
      )
      .join(""),
  );
  let closed = false;
  const timers = [];
  const stream = new ReadableStream({
    start(controller) {
      let after = 0;
      for (let offset = 0; offset < bytes.length;) {
        const end = Math.min(bytes.length, offset + Math.floor(random(1, 75)));
        const chunk = bytes.subarray(offset, end);
        offset = end;
        after += Math.floor(random(5, 70));
        timers.push(
          setTimeout(() => {
            if (!closed) controller.enqueue(chunk);
          }, after),
        );
      }
      timers.push(
        setTimeout(() => {
          if (!closed) {
            closed = true;
            controller.close();
            record("body-ended", {
              source: row.source,
              frame: row.context.frame.sequence,
            });
          }
        }, after + 1),
      );
    },
    cancel() {
      closed = true;
      timers.forEach(clearTimeout);
      record("body-cancelled", {
        source: row.source,
        frame: row.context.frame.sequence,
      });
    },
  });
  return new Response(stream, {
    headers: { "Content-Type": "text/event-stream" },
  });
}

const noiseSeeds = process.env.ANYDIVE_NOISE_SEEDS
  ? process.env.ANYDIVE_NOISE_SEEDS.split(",").map((s) => {
      const n = Number(s);
      assert(
        Number.isInteger(n) && n >= 0 && n <= 0xffffffff,
        "Invalid noise seed",
      );
      return n;
    })
  : [5, 0xa11d, 0x5eed, 0xdec26];

for (const seed of noiseSeeds)
  test(`seeded noise: multi-stream timing, frame and transcript faults seed=${seed}`, async (t) => {
    const sensorRandom = random(seed);
    const httpRandom = random(seed ^ 0x9e3779b9);
    const journal = [];
    const coverage = {};
    let f,
      quiet = false;
    const record = (kind, extra = {}) => {
      coverage[kind] = (coverage[kind] || 0) + 1;
      journal.push({ at: f.now() - 10000, kind, ...extra });
    };
    f = rig(t, {
      // Accelerate ONLY recovery budgets for the virtual-time test, not the
      // production policy. Deadlines and evidence age remain production values.
      retryMs: 500,
      circuitCooldownMs: 1500,
      maxCircuitProbes: 3,
      delay(row) {
        const draw = httpRandom();
        const elapsed = f.now() - 10000;
        const burst = elapsed >= 7000 && elapsed < 10500;
        row.fault = quiet
          ? "ok"
          : burst && draw < 0.55
            ? "503"
            : draw < 0.07
              ? "late"
              : draw < 0.11
                ? "429"
                : draw < 0.14
                  ? "malformed"
                  : draw < 0.17
                    ? "tool"
                    : "ok";
        row.chunked = httpRandom() < 0.5;
        const latency = Math.floor(
          row.fault === "late"
            ? httpRandom(5100, 6500)
            : quiet
              ? httpRandom(100, 300)
              : httpRandom(250, 1500) + (burst ? httpRandom(800, 1800) : 0),
        );
        record("request", {
          source: row.source,
          frame: row.context.frame.sequence,
          fault: row.fault,
          latency,
          chunked: row.chunked,
        });
        return latency;
      },
      response(row) {
        record(row.signal.aborted ? "late-response" : "headers", {
          source: row.source,
          fault: row.fault,
        });
        if (["429", "503"].includes(row.fault))
          return Response.json({}, { status: Number(row.fault) });
        const value = {
          summary: `${row.source} 场景 ${row.context.frame.sequence}`,
          facts: [row.context.inputs.at(-1)?.text || "no query"],
          uncertainty: "",
        };
        if (row.fault === "malformed")
          return Response.json({
            choices: [{ message: { content: "{broken" } }],
          });
        if (row.fault === "tool")
          return Response.json({
            choices: [
              {
                message: {
                  content: JSON.stringify(value),
                  tool_calls: [
                    {
                      type: "function",
                      function: { name: "click", arguments: "{}" },
                    },
                  ],
                },
              },
            ],
          });
        return row.chunked
          ? fragmentedReply(value, httpRandom, row, record)
          : Response.json({
              choices: [{ message: { content: JSON.stringify(value) } }],
            });
      },
    });
    const sources = ["screen", "camera"];
    const seq = { screen: 0, camera: 0 };
    const generation = { screen: 1, camera: 1 };
    const nextFrame = { screen: 0, camera: 0 };
    const frames = new Map();
    let arrivals = [],
      nextInput = 0,
      inputNumber = 0,
      checked = 0,
      checkedRequests = 0,
      bursts = 0;
    const leases = new Set(),
      controls = [],
      foreground = [];
    let peakHttp = 0,
      peakQueued = 0;
    const frameAges = [];
    t.after(() => {
      controls.forEach((c) => c.abort());
      leases.forEach((lease) => lease.release());
    });
    function capture(source, elapsed) {
      const sequence = ++seq[source];
      const draw = sensorRandom();
      // A correlated camera dropout, plus independent random drops.
      if (
        !quiet &&
        ((source === "camera" && elapsed > 11000 && elapsed < 12500) ||
          draw < 0.1)
      ) {
        record("dropped-frame", { source, sequence });
        return;
      }
      const sample = {
        sequence,
        at: f.now(),
        url: `synthetic:${source}:${generation[source]}:${Math.floor(sequence / 3)}`,
      };
      if (!quiet && draw < 0.15) {
        sample.at += 1500;
        record("future-frame", { source });
      } else if (!quiet && draw < 0.2) {
        sample.at -= 6000;
        record("expired-frame", { source });
      }
      frames.set(`${source}:${sequence}`, {
        ...sample,
        sourceKey: f.keys[source],
      });
      arrivals.push({
        source,
        sample,
        at: f.now() + (quiet ? 0 : Math.floor(sensorRandom(0, 450))),
        sourceKey: f.keys[source],
      });
      if (!quiet && sensorRandom() < 0.2) {
        arrivals.push({
          source,
          sample,
          at: f.now() + Math.floor(sensorRandom(20, 800)),
          sourceKey: f.keys[source],
        });
        record("duplicated-frame", { source, sequence });
      }
    }
    function resetSource(source, enabled) {
      f.enabled[source] = enabled;
      f.keys[source] = `${source}:${++generation[source]}`;
      f.harness.invalidateSource(source);
      f.perception.reset(source);
      // Simulate the actual ingress generation fence. Delayed old capture
      // packets do not belong to the newly opened camera/display generation.
      arrivals = arrivals.filter((row) => row.source !== source);
      record("source-change", { source, enabled });
    }
    function burst(forceContention) {
      const count = forceContention ? 12 : Math.floor(sensorRandom(10, 13));
      record("foreground-burst", { count });
      for (let i = 0; i < count; i++) {
        const c = new AbortController();
        controls.push(c);
        foreground.push(
          modelScheduler
            .acquire({
              resource: "https://example.test",
              priority: "P1",
              signal: c.signal,
            })
            .then((lease) => {
              leases.add(lease);
              setTimeout(
                () => {
                  lease.release();
                  leases.delete(lease);
                },
                Math.floor(sensorRandom(200, 1100)),
              );
            }),
        );
      }
    }
    function check() {
      const s = modelScheduler.snapshot();
      peakHttp = Math.max(peakHttp, s.active);
      peakQueued = Math.max(peakQueued, s.queued);
      assert(s.active <= 12 && s.queued <= 32);
      assert.equal(f.harness.effects.rows.size, 0);
      assert.equal(f.harness.input.snapshot().active, false);
      // Check every outgoing body, not just successfully published responses:
      // a cancelled/failed request must not leak rejected or guest desktop input.
      for (const request of f.requests.slice(checkedRequests)) {
        assert(
          request.context.inputs.every((r) => !r.text.startsWith("REJECTED:")),
        );
        if (request.source === "screen")
          assert(
            request.context.inputs.every((r) => r.speaker.role === "owner"),
          );
      }
      checkedRequests = f.requests.length;
      for (const source of sources) {
        const lane = f.perception.lane(source);
        assert(!lane.pending || lane.pending === lane.latest);
        for (const row of f.perception.read([source])) {
          const frame = frames.get(`${source}:${row.frame}`);
          assert.equal(
            frame.sourceKey,
            f.keys[source],
            "old display/camera observation escaped",
          );
          assert.equal(
            row.capturedAt,
            frame.at,
            "a repeated frame rejuvenated evidence",
          );
          assert(
            f.now() - row.capturedAt >= 0 && f.now() - row.capturedAt <= 5000,
          );
          assert.equal(row.referenceOnly, true);
          assert.equal(row.commands, undefined);
          if (!row.contextMatched) assert.deepEqual(row.facts, []);
          else assert.equal(row.contextKey, f.perception.context(source).key);
        }
      }
      for (const row of f.published.slice(checked)) {
        const request = f.requests.findLast(
          (r) =>
            r.source === row.source &&
            r.context.frame.sequence === row.frame &&
            r.context.key === row.contextKey,
        );
        assert(request, "observation has no matching request lineage");
        assert(
          !request.signal.aborted,
          "cancelled HTTP published an observation",
        );
        assert(!["tool", "malformed", "429", "503"].includes(request.fault));
        assert(
          request.context.inputs.every((r) => !r.text.startsWith("REJECTED:")),
        );
        if (row.source === "screen")
          assert(
            request.context.inputs.every((r) => r.speaker.role === "owner"),
          );
        if (row.contextMatched)
          assert.equal(
            row.facts[0],
            request.context.inputs.at(-1)?.text || "no query",
          );
        else assert.deepEqual(row.facts, []);
        assert(row.analyzedAt - row.capturedAt <= 5000);
        frameAges.push(row.analyzedAt - row.capturedAt);
        record("published", {
          source: row.source,
          frame: row.frame,
          matched: row.contextMatched,
        });
      }
      checked = f.published.length;
    }
    try {
      f.harness.beginGoal("inspect visible objects", { scope: "desktop" });
      for (let elapsed = 0; elapsed < 30000; elapsed += 20) {
        // The first burst deliberately collides with a live HTTP lease. Later
        // bursts keep their random overlap; don't require luck for coverage.
        if (
          bursts < 3 &&
          elapsed >= [5000, 13500, 19000][bursts] &&
          (bursts > 0 || modelScheduler.snapshot().background > 0)
        ) {
          burst(bursts === 0);
          bursts++;
        }
        if (elapsed === 9000) resetSource("screen", true);
        if (elapsed === 15000) resetSource("camera", false);
        if (elapsed === 16300) resetSource("camera", true);
        if (elapsed === 23000) {
          quiet = true;
          f.inputs.clear("microphone");
          f.input("final", "select the second object", "text");
          f.harness.beginGoal("select the second object", { scope: "desktop" });
          record("quiet-window");
        }
        for (const source of sources)
          if (elapsed >= nextFrame[source]) {
            if (f.enabled[source]) capture(source, elapsed);
            nextFrame[source] =
              elapsed +
              Math.floor(
                sensorRandom(
                  source === "camera" ? 60 : 350,
                  source === "camera" ? 200 : 1100,
                ),
              );
          }
        arrivals.sort((a, b) => a.at - b.at);
        while (arrivals[0]?.at <= f.now()) {
          const { source, sample } = arrivals.shift();
          const prior = f.perception.lane(source).latest;
          const invalid =
            sample.at > f.now() ||
            f.now() - sample.at > 5000 ||
            (prior &&
              (sample.sequence < prior.sequence || sample.at < prior.at));
          const accepted = f.perception.offer(source, sample);
          if (invalid) assert.equal(accepted, false);
          record(accepted ? "frame-admitted" : "frame-rejected", {
            source,
            sequence: sample.sequence,
          });
        }
        // Natural pause followed by revisions, finals, guest speech and rejected
        // external audio. This simulates transcript/admission events, NOT audio
        // recognition or speaker-embedding accuracy.
        if (
          !quiet &&
          elapsed >= nextInput &&
          !(elapsed > 3500 && elapsed < 4600)
        ) {
          nextInput = elapsed + Math.floor(sensorRandom(80, 550));
          inputNumber++;
          if (inputNumber % 7 === 0) {
            const count = f.inputs.rows.length;
            assert.equal(
              f.inputs.record({
                admitted: false,
                channel: "microphone",
                value: `REJECTED:${inputNumber}`,
                sources,
              }),
              null,
            );
            assert.equal(f.inputs.rows.length, count);
            record("rejected-speech");
          } else if (inputNumber % 9 === 0) {
            f.inputs.record({
              admitted: true,
              channel: "microphone",
              value: `guest remark ${inputNumber}`,
              speaker: { id: "guest", role: "guest" },
              scope: "desktop",
              sources,
            });
            f.perception.refresh();
            record("guest-speech");
          } else {
            const final = inputNumber % 6 === 0;
            f.input(
              final ? "final" : "partial",
              [
                "first object",
                "no, second object",
                "然后……",
                "AnyDad",
                "AnyDive",
              ][inputNumber % 5],
            );
            if (final)
              f.harness.beginGoal(`corrected target ${inputNumber}`, {
                scope: "desktop",
              });
            record(final ? "final" : "partial");
          }
        }
        await f.advance(20);
        check();
      }
      await Promise.all(foreground);
      for (const source of sources) {
        const rows = f.published.filter(
          (r) => r.source === source && r.analyzedAt >= 33000,
        );
        assert(
          rows.length > 0,
          `${source} did not recover in the quiet window`,
        );
        assert(
          rows.some(
            (r) =>
              r.contextMatched && r.facts[0] === "select the second object",
          ),
        );
      }
      for (const kind of [
        "dropped-frame",
        "duplicated-frame",
        "future-frame",
        "expired-frame",
        "frame-rejected",
        "guest-speech",
        "rejected-speech",
        "partial",
        "final",
        "foreground-burst",
        "source-change",
      ])
        assert(coverage[kind] > 0, `seed did not exercise ${kind}`);
      assert(f.reports.some((r) => r.state === "cancelled"));
      assert(f.reports.some((r) => r.state === "failed"));
      const requestBudget =
        Math.ceil(30000 / f.perception.intervalMs) * sources.length +
        coverage["source-change"] +
        sources.length;
      assert(
        f.requests.length <= requestBudget,
        "sensor noise amplified into request flooding",
      );
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(journal))
        .digest("hex")
        .slice(0, 16);
      frameAges.sort((a, b) => a - b);
      t.diagnostic(
        JSON.stringify({
          seed,
          fingerprint,
          coverage,
          requests: f.requests.length,
          observations: f.published.length,
          peakHttp,
          peakQueued,
          frameAgeP95: frameAges[Math.ceil(frameAges.length * 0.95) - 1],
        }),
      );
    } catch (error) {
      t.diagnostic(
        JSON.stringify({ seed, coverage, lastEvents: journal.slice(-40) }),
      );
      throw error;
    } finally {
      // Release synthetic foreground leases even if an invariant fails midway;
      // the rig's after hook then checks the real process-wide scheduler.
      controls.forEach((c) => c.abort());
      leases.forEach((lease) => lease.release());
      await Promise.allSettled(foreground);
    }
  });
