const fs = require("node:fs");
const path = require("node:path");
const zlib = require("node:zlib");
let data;
function medians(char) {
  if (!/\p{Script=Han}/u.test(char)) return null;
  data ??= JSON.parse(
    zlib
      .gunzipSync(
        fs.readFileSync(
          path.join(__dirname, "ink-data", "hanzi-medians.json.gz"),
        ),
        { maxOutputLength: 16 * 1024 ** 2 },
      )
      .toString("utf8"),
  );
  return data[char] || null;
}
function paths(char) {
  const strokes = medians(char);
  if (!strokes) return null;
  // The font's em square includes side bearings unlike the Latin center-line
  // alphabet. Normalize *visible* geometry isotropically to the same 100-unit
  // cap box; keep sparse characters (一/丨) sparse rather than stretching them.
  const points = strokes.flat();
  const xs = points.map(([x]) => x),
    ys = points.map(([, y]) => y);
  const left = Math.min(...xs),
    right = Math.max(...xs);
  const top = Math.max(...ys),
    bottom = Math.min(...ys);
  const width = right - left,
    height = top - bottom;
  const scale = 100 / Math.max(1, width, height);
  const xPad = (100 - width * scale) / 2;
  const yPad = (100 - height * scale) / 2;
  return strokes.map((points) =>
    points.map(([x, y], i) => [
      i ? "L" : "M",
      xPad + (x - left) * scale,
      yPad + (top - y) * scale,
    ]),
  );
}
module.exports = { medians, paths };
