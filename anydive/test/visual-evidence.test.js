const test = require("node:test");
const assert = require("node:assert/strict");
const {
  frameHash,
  bindObservations,
} = require("../app/harness/visual-evidence");
const { mergeFrames } = require("../app/visual-lanes");
const { Pilot } = require("../app/pilot/session");
const {
  requestSummaries,
  cleanSummaries,
} = require("../app/model-context-summary");
const screen = (url = "home", time = 100) => ({
  images: [url],
  meta: { lane: "screen", frameTime: time, cursor: [400, 200] },
});
const message = (frame, onset) =>
  Pilot.prototype.frameFor(frame, frame.meta, onset);
const row = (frame, source = "screen") => ({
  source,
  frame: 7,
  capturedAt: frame.meta.frameTime,
  frameHash: frameHash(frame.images[0], frame.meta),
  contextMatched: true,
  referenceOnly: true,
  sceneFacts: ["headline on the home page"],
  facts: ["the requested item is visible"],
});

test("bounded same-image observations accelerate the attached view without rejuvenating evidence", () => {
  const old = screen();
  const observation = row(old);
  const bound = bindObservations(
    message(screen("home", 200)),
    ["screen"],
    [observation],
  );
  assert.equal(bound.visualEvidence[0].background, "matched");
  assert.equal(bound.visualEvidence[0].capturedAt, 200);
  assert.equal(bound.visualEvidence[0].observationCapturedAt, 100);
  assert.deepEqual(bound.observations[0].facts, observation.facts);
  assert.equal(bound.observations[0].referenceOnly, true);
  assert.equal(
    observation.imageMatched,
    undefined,
    "shared result is not mutated",
  );
});

test("home → loading → article keeps earlier scene context but not old target facts", () => {
  const home = row(screen());
  for (const url of ["loading", "article"]) {
    const bound = bindObservations(
      message(screen(url, 200)),
      ["screen"],
      [home],
    );
    assert.equal(bound.visualEvidence[0].background, "reference");
    assert.equal(bound.observations[0].imageMatched, false);
    assert.deepEqual(bound.observations[0].facts, []);
    assert.deepEqual(bound.observations[0].sceneFacts, home.sceneFacts);
  }
});

test("cursor movement and newer results cannot bind to an earlier attached view", () => {
  const old = screen();
  for (const observation of [
    row({ ...old, meta: { ...old.meta, cursor: [401, 200] } }),
    row(screen("home", 101)),
  ]) {
    const bound = bindObservations(message(old), ["screen"], [observation]);
    assert.equal(bound.visualEvidence[0].background, "reference");
    assert.deepEqual(bound.observations[0].facts, []);
  }
});

test("a revised Goal can reuse scene labels but never query-specific facts", () => {
  const image = screen();
  const bound = bindObservations(
    message(image),
    ["screen"],
    [{ ...row(image), contextMatched: false }],
  );
  assert.equal(bound.visualEvidence[0].background, "scene-only");
  assert.deepEqual(bound.observations[0].facts, []);
  assert.deepEqual(bound.observations[0].sceneFacts, row(image).sceneFacts);
});

test("missing, expired or unavailable background work is not a missing attached image", () => {
  const bound = bindObservations(message(screen()), ["screen"], []);
  assert.equal(bound.visualEvidence[0].attached, true);
  assert.equal(bound.visualEvidence[0].background, "unavailable");
  assert.deepEqual(bound.observations, []);
});

test("a speech-onset reference never supplies a missing current camera or screen", () => {
  const onset = screen("old-screen");
  const bound = bindObservations(
    message({ images: [], meta: { source: "call", camera: false } }, onset),
    ["camera"],
    [{ ...row(onset), source: "camera" }],
  );
  assert.deepEqual(bound.observations, []);
  assert.equal(bound.visualEvidence[0].attached, false);
  assert.equal(bound.visualEvidence[0].background, "no-image");
});

test("mixed sources and crops are bound by explicit source indices, not prose labels", () => {
  const desktop = screen();
  desktop.images.push("screen-detail");
  const camera = {
    images: ["hand"],
    meta: { lane: "camera", frameTime: 120, cursor: null },
  };
  for (const [first, second] of [
    [desktop, camera],
    [camera, desktop],
  ]) {
    const mixed = mergeFrames(first, second);
    mixed.meta.imageOrder = mixed.images.map(
      () => "deliberately unhelpful label",
    );
    const bound = bindObservations(
      message(mixed),
      ["screen", "camera"],
      [row(desktop), row(camera, "camera")],
    );
    assert.deepEqual(
      bound.visualEvidence.map((r) => r.background),
      ["matched", "matched"],
    );
    assert.equal(
      bound.visualEvidence.find((r) => r.source === "camera").imageIndex,
      first === desktop ? 2 : 0,
    );
    assert.equal(
      bound.visualEvidence.find((r) => r.source === "screen").capturedAt,
      100,
    );
  }
});

test("unlabeled mixed frames fail closed rather than guess which image is current", () => {
  const mixed = mergeFrames(screen(), {
    images: ["hand"],
    meta: { lane: "camera", frameTime: 100 },
  });
  delete mixed.meta.imageSources;
  const bound = bindObservations(
    message(mixed),
    ["screen", "camera"],
    [row(screen())],
  );
  assert.deepEqual(bound.observations, []);
  assert(bound.visualEvidence.every((r) => r.background === "no-image"));
});

test("actual request diagnostics preserve fractional timestamps and match IDs, never raw pixels or summaries", () => {
  const frame = screen("PRIVATE_IMAGE", 100.125);
  const evidence = bindObservations(message(frame), ["screen"], [row(frame)]);
  const summaries = requestSummaries({
    messages: [
      {
        role: "user",
        content: JSON.stringify({
          instruction: "Read the frame",
          request: "Find news",
          ...evidence,
        }),
      },
    ],
  });
  assert.equal(summaries[0].observations[0].capturedAt, 100.125);
  assert.equal(summaries[0].observations[0].imageMatched, true);
  assert.equal(summaries[0].visualEvidence[0].background, "matched");
  assert.equal(
    summaries[0].visualEvidence[0].frameHash,
    frameHash(frame.images[0], frame.meta),
  );
  assert.doesNotMatch(JSON.stringify(summaries), /PRIVATE_IMAGE|headline/);
  const clean = cleanSummaries([
    {
      messageIndex: 0,
      visualEvidence: [
        {
          source: "screen",
          background: "PRIVATE_REASON",
          frameHash: "PRIVATE_KEY",
          attached: "PRIVATE_BOOL",
          capturedAt: Infinity,
          summary: "PRIVATE_TEXT",
        },
      ],
    },
  ]);
  assert.deepEqual(clean[0].visualEvidence, [{ source: "screen" }]);
});

test("camera viewpoint changes invalidate directional observations even when pixels are identical, without changing desktop hashes", () => {
  const { cameraOrientation } = require("../app/camera-orientation");
  const view = (mirror) => ({
    images: ["same-pixels"],
    meta: {
      source: "camera",
      lane: "camera",
      frameTime: 100,
      cameraOrientation: cameraOrientation(mirror),
    },
  });
  const old = view(false),
    current = view(true);
  const observation = {
    ...row(old, "camera"),
    cameraOrientation: old.meta.cameraOrientation,
    sceneFacts: ["pen on the left"],
    summary: "pen on the left",
  };
  const bound = bindObservations(message(current), ["camera"], [observation]);
  assert.equal(bound.visualEvidence[0].background, "reference");
  assert.deepEqual(bound.observations[0].sceneFacts, []);
  assert.equal(bound.observations[0].summary, "");
  assert.deepEqual(bound.observations[0].facts, []);
  assert.match(bound.observations[0].uncertainty, /viewpoint changed/);
  assert.equal(
    bindObservations(message(old), ["camera"], [observation]).visualEvidence[0]
      .background,
    "matched",
  );
  assert.equal(
    frameHash("screen", {}),
    frameHash("screen", { frameTime: 900, displayId: 2 }),
  );
});
