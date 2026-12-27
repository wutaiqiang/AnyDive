const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {
  cameraOrientation,
  instructions,
} = require("../app/camera-orientation");
const { CameraCapture } = require("../app/pilot/camera-capture");

test("camera contract separates user/preview directions, anatomical sides and raw tool coordinates", () => {
  assert.deepEqual(cameraOrientation(true), {
    pixels: "camera_raw",
    coordinates: "raw_frame_normalized_1000",
    previewMirrored: true,
    userDirections: "preview",
    bodyDirections: "person_anatomical",
  });
  assert.equal(cameraOrientation(false).previewMirrored, false);
  assert.equal(cameraOrientation("true").previewMirrored, null);
  assert.match(instructions, /never mirror a returned box/);
  assert.match(instructions, /anatomical side, not image-left\/right/);
  assert.match(
    instructions,
    /Desktop images, coordinates and directions are unchanged/,
  );
});

test("preview toggles change frame context, never raw bytes, crop coordinates or capture freshness", async () => {
  let now = 100,
    mirror = false;
  const crops = [];
  const pixels = {
    isEmpty: () => false,
    getSize: () => ({ width: 1000, height: 500 }),
    crop: (rect) => {
      crops.push(rect);
      return pixels;
    },
    toJPEG: () => Buffer.from("crop"),
  };
  const capture = new CameraCapture({
    nativeImage: { createFromDataURL: () => pixels },
    now: () => now,
    mirrored: () => mirror,
  });
  capture.setEnabled(true);
  const url = "data:image/jpeg;base64,YQ==";
  capture.push(url);
  const before = await capture.frame();
  const sequence = capture.latest.sequence;
  mirror = true;
  now = 800;
  const updated = capture.refreshOrientation();
  assert.equal(updated.at, 100);
  assert.equal(updated.sequence, sequence);
  assert.equal(updated.url, url);
  assert.equal(updated.meta.cameraOrientation.previewMirrored, true);
  const after = await capture.frame();
  assert.deepEqual(after.images, before.images);
  assert.equal(after.meta.frameTime, 100);
  assert.equal(after.meta.cameraOrientation.previewMirrored, true);
  assert.equal(
    before.meta.cameraOrientation.previewMirrored,
    false,
    "old checkpoint immutable",
  );
  await capture.image({ x: 100, y: 200, w: 300, h: 400 });
  assert.deepEqual(crops[0], { x: 100, y: 100, width: 300, height: 200 });
});

test("production mirror toggle retires only old camera evidence and in-flight markers, preserving streams and rendered boxes", () => {
  const source = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const start = source.indexOf('  if (Object.hasOwn(next, "mirror"))');
  const stop = source.indexOf("  const change = ++callChangeSequence;", start);
  const calls = [];
  const cameraFrame = { at: 100, sequence: 7, url: "same" };
  const ctx = vm.createContext({
    config: { cameraMirror: false },
    configPath: "fixture",
    accounts: { write: () => calls.push("save") },
    cameraCaptureInstance: { refreshOrientation: () => cameraFrame },
    perception: {
      reset: (s) => calls.push(["reset", s]),
      offer: (...v) => calls.push(v),
    },
    sceneWatch: { pause: () => calls.push("pause-eyes-only") },
    locationHint: { source: "camera", presented: false },
    clearLocationHint: () => calls.push("clear-pending-marker"),
    voice: { same: true },
    dictation: { same: true },
  });
  vm.runInContext(
    "function toggle(next) {\n" + source.slice(start, stop) + "\n}",
    ctx,
  );
  const voice = ctx.voice,
    dictation = ctx.dictation;
  ctx.toggle({ mirror: true });
  assert.equal(ctx.config.cameraMirror, true);
  assert.deepEqual(calls.slice(1), [
    ["reset", "camera"],
    ["camera", cameraFrame],
    "pause-eyes-only",
    "clear-pending-marker",
  ]);
  assert.equal(ctx.voice, voice);
  assert.equal(ctx.dictation, dictation);
  calls.length = 0;
  ctx.locationHint.presented = true;
  ctx.toggle({ mirror: false });
  assert(
    !calls.includes("clear-pending-marker"),
    "already shown raw box survives and flips with the preview",
  );
  calls.length = 0;
  ctx.toggle({ mirror: false });
  assert.deepEqual(
    calls,
    ["save"],
    "unchanged direction does not restart observations",
  );
});
