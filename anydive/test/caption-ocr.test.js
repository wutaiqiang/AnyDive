const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  grayOf,
  outlineMask,
  contrastMask,
  lines,
  confidence,
} = require("../app/caption-ocr-worker");
const { CaptionOcr } = require("../app/caption-ocr");

test("grayscale uses the same weights for RGBA and BGRA buffers", () => {
  const rgba = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255]);
  const bgra = new Uint8Array([0, 0, 255, 255, 0, 255, 0, 255]);
  const a = grayOf(rgba, 2, 1, false);
  const b = grayOf(bgra, 2, 1, true);
  assert.deepEqual(Array.from(a), [25, 153]);
  assert.deepEqual(Array.from(b), [25, 153]);
});

function frame(width, height, paint) {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const value = paint(x, y);
      const k = (y * width + x) * 4;
      data[k] = data[k + 1] = data[k + 2] = value;
    }
  return { data, width, height };
}

function ink(mask, width, height, x, y) {
  const size = width + 20;
  return mask[((y + 10) * size + x + 10) * 4] === 0;
}

test("only light glyphs enclosed by a dark outline survive a bright background", () => {
  // A 40x20 white bar with a dark border on an almost white background.
  const { data, width, height } = frame(120, 60, (x, y) => {
    if (x >= 30 && x < 70 && y >= 20 && y < 40) {
      const edge = x === 30 || x === 69 || y === 20 || y === 39;
      return edge ? 0 : 255;
    }
    return 220;
  });
  const gray = grayOf(data, width, height, false);
  const light = outlineMask(gray, width, height, false);
  assert.equal(ink(light, width, height, 50, 30), true);
  assert.equal(ink(light, width, height, 5, 5), false);
  assert.equal(ink(light, width, height, 100, 50), false);
  // The dark border itself is not text.
  assert.equal(ink(light, width, height, 30, 30), false);
});

test("dark text on a light page is found by the contrast fallback", () => {
  const { data, width, height } = frame(120, 60, (x, y) =>
    x >= 30 && x < 70 && y >= 27 && y < 33 ? 20 : 230,
  );
  const gray = grayOf(data, width, height, false);
  const dark = contrastMask(gray, width, height, false);
  assert.equal(ink(dark, width, height, 50, 30), true);
  assert.equal(ink(dark, width, height, 5, 5), false);
});

test("OCR words are joined into lines and weighted by length", () => {
  const words = [
    { text: "hello", confidence: 0.9, flags: 1 },
    { text: "world", confidence: 0.8, flags: 2 },
    { text: "next", confidence: 0.5, flags: 3 },
  ];
  assert.equal(lines(words), "hello world next");
  assert.ok(Math.abs(confidence(words) - 0.75) < 0.01);
  assert.equal(lines([{ text: "x", confidence: 0.1, flags: 2 }]), "");
});

test("the OCR worker wrapper resolves, times out and closes", async () => {
  const worker = new EventEmitter();
  worker.posted = [];
  worker.terminated = false;
  worker.postMessage = (message) => {
    worker.posted.push(message);
    queueMicrotask(() =>
      worker.emit("message", {
        id: message.id,
        text: "hello world",
        confidence: 0.9,
      }),
    );
  };
  worker.terminate = async () => {
    worker.terminated = true;
  };
  const ocr = new CaptionOcr({ worker: () => worker, timeout: 500 });
  const result = await ocr.recognize({
    width: 2,
    height: 1,
    data: new Uint8Array(8),
  });
  assert.deepEqual(result, { text: "hello world", confidence: 0.9 });
  assert.equal(worker.posted[0].bgra, true);
  ocr.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(worker.terminated, true);
  // A quiet worker times out with an empty result instead of rejecting.
  const silent = new EventEmitter();
  silent.postMessage = () => {};
  silent.terminate = async () => {};
  const hanging = new CaptionOcr({ worker: () => silent, timeout: 20 });
  assert.deepEqual(
    await hanging.recognize({ width: 1, height: 1, data: new Uint8Array(4) }),
    { text: "", confidence: 0 },
  );
  hanging.close();
});
