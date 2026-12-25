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
  return strokes.map((points) =>
    points.map(([x, y], i) => [
      i ? "L" : "M",
      Math.max(1, Math.min(99, (x * 100) / 1024)),
      Math.max(1, Math.min(110, ((900 - y) * 100) / 1024)),
    ]),
  );
}
module.exports = { medians, paths };
