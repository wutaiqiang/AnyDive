// OCR worker for live subtitle translation. Screens are preprocessed into
// black text on white so the bundled English model can read video captions
// that sit on arbitrary, noisy backgrounds.
const { parentPort } = require("node:worker_threads");
const { readFileSync } = require("node:fs");
const { dirname, join } = require("node:path");
const { gunzipSync } = require("node:zlib");

const padding = 10;

function grayOf(data, width, height, bgra) {
  const gray = new Uint8Array(width * height);
  for (let i = 0; i < gray.length; i++) {
    const k = i * 4;
    const r = data[k + (bgra ? 2 : 0)];
    const g = data[k + 1];
    const b = data[k + (bgra ? 0 : 2)];
    gray[i] = (r + g * 6 + b * 3) / 10;
  }
  return gray;
}

function integral(values, width, height) {
  const stride = width + 1;
  const sum = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += values[y * width + x];
      sum[(y + 1) * stride + x + 1] = sum[y * stride + x + 1] + row;
    }
  }
  return sum;
}

function nearby(binary, width, height, radius) {
  const stride = width + 1;
  const sum = integral(binary, width, height);
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius),
      bottom = Math.min(height, y + radius + 1);
    const a = top * stride,
      b = bottom * stride;
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius),
        right = Math.min(width, x + radius + 1);
      out[y * width + x] =
        sum[b + right] - sum[b + left] - sum[a + right] + sum[a + left] > 0
          ? 1
          : 0;
    }
  }
  return out;
}

function blank(width, height) {
  const out = new Uint8ClampedArray(
    (width + padding * 2) * (height + padding * 2) * 4,
  );
  out.fill(255);
  return out;
}

function paint(out, width, x, y) {
  const k = ((y + padding) * (width + padding * 2) + x + padding) * 4;
  out[k] = out[k + 1] = out[k + 2] = 0;
}

// Video captions are usually light glyphs enclosed by a dark outline. Keep
// bright components that sit inside that outline; a bright sky or a white
// slide is one large component without a dark border and is dropped.
function outlineMask(gray, width, height, dark) {
  const out = blank(width, height);
  const total = width * height;
  const darkPixels = new Uint8Array(total);
  const bright = new Uint8Array(total);
  for (let i = 0; i < gray.length; i++) {
    darkPixels[i] = dark ? (gray[i] > 170 ? 1 : 0) : gray[i] < 105 ? 1 : 0;
    bright[i] = dark ? (gray[i] < 85 ? 1 : 0) : gray[i] > 195 ? 1 : 0;
  }
  const surrounded = nearby(darkPixels, width, height, 3);
  const seen = new Uint8Array(total);
  const stack = new Int32Array(total);
  const members = new Int32Array(total);
  const neighbor = new Int32Array(4);
  for (let start = 0; start < bright.length; start++) {
    if (!bright[start] || seen[start]) continue;
    let size = 0,
      top = 0;
    seen[start] = 1;
    stack[top++] = start;
    let boundary = 0,
      outlined = 0;
    while (top > 0) {
      const i = stack[--top];
      if (size < 6000) members[size] = i;
      size++;
      const x = i % width,
        y = (i / width) | 0;
      let edge = false;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        edge = true;
      }
      const left = x > 0 ? i - 1 : -1;
      const right = x < width - 1 ? i + 1 : -1;
      const up = y > 0 ? i - width : -1;
      const down = y < height - 1 ? i + width : -1;
      neighbor[0] = left;
      neighbor[1] = right;
      neighbor[2] = up;
      neighbor[3] = down;
      for (let k = 0; k < 4; k++) {
        const j = neighbor[k];
        if (j < 0) continue;
        if (!bright[j]) edge = true;
        else if (!seen[j]) {
          seen[j] = 1;
          stack[top++] = j;
        }
      }
      if (edge) {
        boundary++;
        if (surrounded[i]) outlined++;
      }
    }
    if (size < 4 || size > 6000 || !boundary || outlined / boundary < 0.45)
      continue;
    for (let i = 0; i < size; i++) {
      const value = members[i];
      paint(out, width, value % width, (value / width) | 0);
    }
  }
  return out;
}

// Fallback for captions without an outline: bright or dark text on the
// opposite background, selected by local contrast.
function contrastMask(gray, width, height, bright) {
  const out = blank(width, height);
  const stride = width + 1;
  const sum = integral(gray, width, height);
  const radius = Math.max(8, Math.min(24, Math.round(height / 20)));
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius),
      bottom = Math.min(height, y + radius + 1);
    const a = top * stride,
      b = bottom * stride;
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius),
        right = Math.min(width, x + radius + 1);
      const mean =
        (sum[b + right] - sum[b + left] - sum[a + right] + sum[a + left]) /
        ((right - left) * (bottom - top));
      const value = gray[y * width + x];
      const ink = bright
        ? value > 190 && value > mean + 24 && mean < 230
        : value < 90 && value < mean - 24 && mean > 40;
      if (ink) paint(out, width, x, y);
    }
  }
  return out;
}

function lines(words) {
  const result = [];
  let line = "";
  for (const word of words) {
    if (!word?.text?.trim() || word.confidence < 0.25) continue;
    line += (line ? " " : "") + word.text.trim();
    if (word.flags & 2) {
      result.push(line);
      line = "";
    }
  }
  if (line) result.push(line);
  return result.join(" ").replace(/\s+/g, " ").trim();
}

function confidence(words) {
  let weighted = 0,
    total = 0;
  for (const word of words) {
    const length = word?.text?.trim().length || 0;
    if (!length || word.confidence < 0.25) continue;
    weighted += word.confidence * length;
    total += length;
  }
  return total ? weighted / total : 0;
}

let opening;
let lastMask = 0;
async function engine() {
  if (!opening)
    opening = (async () => {
      const { createOCREngine, supportsFastBuild } =
        await import("tesseract-wasm");
      const wasm = supportsFastBuild()
        ? "tesseract-core.wasm"
        : "tesseract-core-fallback.wasm";
      const instance = await createOCREngine({
        wasmBinary: readFileSync(
          join(dirname(require.resolve("tesseract-wasm")), wasm),
        ),
      });
      instance.loadModel(
        gunzipSync(
          readFileSync(
            require.resolve("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"),
          ),
        ),
      );
      instance.setVariable("tessedit_pageseg_mode", "6");
      return instance;
    })();
  return opening;
}

async function recognize({ width, height, data, bgra }) {
  if (!width || !height || !data || data.length !== width * height * 4)
    return { text: "", confidence: 0 };
  const instance = await engine();
  const gray = grayOf(data, width, height, bgra);
  const read = (image) => {
    instance.loadImage({
      width: width + padding * 2,
      height: height + padding * 2,
      data: image,
    });
    instance.setVariable("tessedit_pageseg_mode", "6");
    const words = instance.getTextBoxes("word") || [];
    return { text: lines(words), confidence: confidence(words) };
  };
  const score = (value) =>
    value.text ? value.confidence * Math.min(1, value.text.length / 8) : 0;
  let best = { text: "", confidence: 0 };
  // Build masks lazily: computing all four up front wasted three passes on
  // every frame, and the mask that fits a video rarely changes between lines.
  const masks = [
    () => outlineMask(gray, width, height, false),
    () => outlineMask(gray, width, height, true),
    () => contrastMask(gray, width, height, true),
    () => contrastMask(gray, width, height, false),
  ];
  const order = [lastMask, ...[0, 1, 2, 3].filter((i) => i !== lastMask)];
  for (const index of order) {
    const result = read(masks[index]());
    if (score(result) > score(best)) best = result;
    if (best.text && best.confidence >= 0.72) {
      lastMask = index;
      break;
    }
  }
  return best;
}

if (parentPort)
  parentPort.on("message", async (message) => {
    const { id } = message;
    try {
      const result = await recognize(message);
      parentPort.postMessage({ id, ...result });
    } catch {
      parentPort.postMessage({ id, text: "", confidence: 0, failed: true });
    }
  });

module.exports = {
  grayOf,
  outlineMask,
  contrastMask,
  lines,
  confidence,
  recognize,
};
