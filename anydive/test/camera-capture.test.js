const test = require("node:test");
const assert = require("node:assert/strict");
const { CameraCapture } = require("../app/pilot/camera-capture");

function fakeImage({ width = 1280, height = 720 } = {}) {
  const image = {
    isEmpty: () => false,
    getSize: () => ({ width: image.width, height: image.height }),
    crop: (rect) => fakeImage({ width: rect.width, height: rect.height }),
    toJPEG: () => Buffer.from("jpeg"),
    width,
    height,
  };
  return image;
}
const nativeImage = {
  createFromDataURL(dataUrl) {
    if (!String(dataUrl).startsWith("data:image/jpeg;base64,"))
      return { isEmpty: () => true, getSize: () => ({ width: 0, height: 0 }) };
    return fakeImage();
  },
};
const frame = (n = 1) =>
  "data:image/jpeg;base64," + Buffer.from("frame" + n).toString("base64");

test("camera capture stays empty until enabled and accepts only image data URLs", async () => {
  const capture = new CameraCapture({ nativeImage });
  assert.equal(capture.push(frame()), false);
  const off = await capture.frame();
  assert.deepEqual(off.images, []);
  assert.equal(off.meta.source, "call");
  assert.equal(off.meta.camera, false);

  capture.setEnabled(true);
  assert.equal(capture.push("not-an-image"), false);
  assert.equal(capture.push("data:text/plain;base64,aGk="), false);
  assert.equal(capture.push(frame()), true);
  const on = await capture.frame();
  assert.deepEqual(on.images, [frame()]);
  assert.equal(on.meta.source, "camera");
  assert.equal(on.meta.camera, true);
  assert.deepEqual(capture.display.bounds, {
    x: 0,
    y: 0,
    width: 1280,
    height: 720,
  });
});

test("camera capture crops regions and clears frames when disabled", async () => {
  const capture = new CameraCapture({ nativeImage });
  capture.setEnabled(true);
  capture.push(frame());
  const full = await capture.image(null);
  assert.equal(full.url, frame());
  const region = await capture.image({ x: 0, y: 0, w: 500, h: 500 });
  assert.match(region.url, /^data:image\/jpeg;base64,/);
  assert.equal(region.source, "camera");

  capture.setEnabled(false);
  assert.equal(await capture.image(null).then((shot) => shot.url), "");
  assert.equal(capture.push(frame(2)), false);
});

test("camera capture waits for the next frame and honors abort", async () => {
  const capture = new CameraCapture({ nativeImage });
  capture.setEnabled(true);
  const waiting = capture.frame();
  setTimeout(() => capture.push(frame(3)), 5);
  const shot = await waiting;
  assert.deepEqual(shot.images, [frame(3)]);

  capture.clear();
  const controller = new AbortController();
  const aborted = capture.wait(controller.signal);
  controller.abort();
  await assert.rejects(aborted);
  await assert.rejects(capture.wait(undefined, 10), /unavailable/);
});

test("reading a cached camera image does not rejuvenate its capture timestamp", async () => {
  let now = 100;
  const capture = new CameraCapture({ nativeImage, now: () => now });
  capture.setEnabled(true);
  capture.push(frame());
  now = 900;
  const shot = await capture.frame();
  assert.equal(shot.meta.frameTime, 100);
  assert.equal(shot.metrics.age, 800);
});
