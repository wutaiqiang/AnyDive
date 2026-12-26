// Original center-line lettering, not text outlines or a downloaded font.
// Each array is one pen-down stroke. Only numeric M/L/Q/C paths leave here.
const hanzi = require("./hanzi-ink");
const { template } = require("./ink-templates");
const L = (...points) =>
  points.reduce(
    (a, _, i) =>
      i % 2 ? a : [...a, [i ? "L" : "M", points[i], points[i + 1]]],
    [],
  );
const P = (...commands) => commands;
const alphabet = {
  A: [L(5, 100, 40, 0, 75, 100), L(19, 62, 61, 62)],
  B: [
    L(8, 100, 8, 0),
    P(["M", 8, 0], ["L", 43, 0], ["C", 80, 0, 80, 48, 43, 48], ["L", 8, 48]),
    P(["M", 43, 48], ["C", 85, 48, 85, 100, 43, 100], ["L", 8, 100]),
  ],
  C: [
    P(
      ["M", 74, 14],
      ["C", 60, -0, 18, -0, 9, 31],
      ["C", -1, 70, 16, 102, 47, 100],
      ["Q", 64, 100, 75, 86],
    ),
  ],
  D: [
    L(8, 100, 8, 0),
    P(["M", 8, 0], ["L", 32, 0], ["C", 91, 0, 91, 100, 32, 100], ["L", 8, 100]),
  ],
  E: [L(74, 0, 8, 0, 8, 100, 74, 100), L(8, 48, 61, 48)],
  F: [L(74, 0, 8, 0, 8, 100), L(8, 48, 61, 48)],
  G: [
    P(
      ["M", 74, 15],
      ["C", 55, -1, 17, 0, 8, 34],
      ["C", -1, 73, 20, 103, 52, 99],
      ["Q", 68, 97, 76, 86],
      ["L", 76, 56],
      ["L", 46, 56],
    ),
  ],
  H: [L(8, 0, 8, 100), L(74, 0, 74, 100), L(8, 50, 74, 50)],
  I: [L(12, 0, 70, 0), L(41, 0, 41, 100), L(12, 100, 70, 100)],
  J: [
    L(25, 0, 74, 0),
    P(["M", 62, 0], ["L", 62, 72], ["C", 62, 110, 6, 110, 6, 77]),
  ],
  K: [L(8, 0, 8, 100), L(74, 0, 8, 54), L(34, 33, 77, 100)],
  L: [L(8, 0, 8, 100, 76, 100)],
  M: [L(6, 100, 6, 0, 41, 60, 76, 0, 76, 100)],
  N: [L(8, 100, 8, 0, 74, 100, 74, 0)],
  O: [
    P(
      ["M", 41, 0],
      ["C", -4, 0, -4, 100, 41, 100],
      ["C", 86, 100, 86, 0, 41, 0],
    ),
  ],
  P: [
    L(8, 100, 8, 0),
    P(["M", 8, 0], ["L", 44, 0], ["C", 85, 0, 85, 51, 44, 51], ["L", 8, 51]),
  ],
  Q: [
    P(
      ["M", 41, 0],
      ["C", -4, 0, -4, 100, 41, 100],
      ["C", 86, 100, 86, 0, 41, 0],
    ),
    L(50, 73, 82, 107),
  ],
  R: [
    L(8, 100, 8, 0),
    P(["M", 8, 0], ["L", 44, 0], ["C", 85, 0, 85, 50, 44, 50], ["L", 8, 50]),
    L(42, 50, 78, 100),
  ],
  S: [
    P(
      ["M", 74, 13],
      ["C", 56, -8, 9, -2, 9, 24],
      ["C", 9, 57, 74, 41, 74, 76],
      ["C", 74, 106, 25, 110, 6, 88],
    ),
  ],
  T: [L(4, 0, 78, 0), L(41, 0, 41, 100)],
  U: [
    P(["M", 8, 0], ["L", 8, 68], ["C", 8, 111, 74, 111, 74, 68], ["L", 74, 0]),
  ],
  V: [L(5, 0, 41, 100, 77, 0)],
  W: [L(1, 0, 19, 100, 41, 40, 63, 100, 81, 0)],
  X: [L(5, 0, 77, 100), L(77, 0, 5, 100)],
  Y: [L(5, 0, 41, 51, 77, 0), L(41, 51, 41, 100)],
  Z: [L(5, 0, 77, 0, 5, 100, 77, 100)],
  a: [
    P(
      ["M", 65, 44],
      ["C", 54, 20, 5, 30, 5, 65],
      ["C", 5, 108, 65, 108, 65, 65],
    ),
    L(65, 34, 65, 100),
  ],
  b: [
    L(8, 0, 8, 100),
    P(
      ["M", 8, 49],
      ["C", 24, 15, 75, 30, 75, 67],
      ["C", 75, 108, 23, 108, 8, 84],
    ),
  ],
  c: [
    P(
      ["M", 69, 43],
      ["C", 44, 15, 5, 34, 5, 67],
      ["C", 5, 105, 44, 110, 69, 89],
    ),
  ],
  d: [
    P(
      ["M", 68, 48],
      ["C", 48, 18, 5, 32, 5, 67],
      ["C", 5, 108, 52, 109, 68, 82],
    ),
    L(68, 0, 68, 100),
  ],
  e: [
    P(
      ["M", 6, 64],
      ["L", 70, 64],
      ["C", 70, 20, 6, 20, 6, 65],
      ["C", 6, 103, 47, 109, 70, 89],
    ),
  ],
  f: [
    P(["M", 63, 5], ["C", 38, -6, 22, 7, 22, 33], ["L", 22, 100]),
    L(3, 37, 58, 37),
  ],
  g: [
    P(
      ["M", 68, 45],
      ["C", 48, 18, 5, 32, 5, 64],
      ["C", 5, 102, 53, 105, 68, 78],
    ),
    P(["M", 68, 34], ["L", 68, 97], ["C", 68, 137, 24, 139, 8, 121]),
  ],
  h: [
    L(8, 0, 8, 100),
    P(["M", 8, 54], ["C", 25, 17, 70, 28, 70, 56], ["L", 70, 100]),
  ],
  i: [L(39, 9, 39, 11), L(39, 36, 39, 100)],
  j: [
    L(49, 9, 49, 11),
    P(["M", 49, 36], ["L", 49, 105], ["Q", 49, 135, 15, 127]),
  ],
  k: [L(8, 0, 8, 100), L(68, 34, 8, 72), L(35, 55, 73, 100)],
  l: [P(["M", 30, 0], ["L", 30, 86], ["Q", 30, 102, 51, 100])],
  m: [
    L(4, 35, 4, 100),
    P(["M", 4, 49], ["C", 18, 21, 39, 30, 39, 53], ["L", 39, 100]),
    P(["M", 39, 49], ["C", 52, 21, 78, 30, 78, 53], ["L", 78, 100]),
  ],
  n: [
    L(8, 35, 8, 100),
    P(["M", 8, 51], ["C", 24, 19, 71, 27, 71, 56], ["L", 71, 100]),
  ],
  o: [
    P(
      ["M", 40, 32],
      ["C", -5, 32, -5, 100, 40, 100],
      ["C", 85, 100, 85, 32, 40, 32],
    ),
  ],
  p: [
    L(8, 34, 8, 133),
    P(
      ["M", 8, 49],
      ["C", 24, 15, 75, 30, 75, 66],
      ["C", 75, 106, 23, 108, 8, 81],
    ),
  ],
  q: [
    P(
      ["M", 68, 47],
      ["C", 48, 18, 5, 30, 5, 65],
      ["C", 5, 104, 52, 106, 68, 80],
    ),
    L(68, 34, 68, 133),
  ],
  r: [L(13, 34, 13, 100), P(["M", 13, 55], ["Q", 30, 22, 66, 35])],
  s: [
    P(
      ["M", 68, 41],
      ["C", 45, 21, 9, 30, 9, 47],
      ["C", 9, 69, 68, 58, 68, 82],
      ["C", 68, 106, 24, 107, 6, 92],
    ),
  ],
  t: [
    P(["M", 29, 10], ["L", 29, 82], ["Q", 29, 108, 62, 94]),
    L(5, 36, 62, 36),
  ],
  u: [
    P(["M", 8, 34], ["L", 8, 74], ["C", 8, 109, 54, 109, 69, 80]),
    L(69, 34, 69, 100),
  ],
  v: [L(5, 34, 40, 100, 75, 34)],
  w: [L(1, 34, 19, 100, 41, 48, 63, 100, 81, 34)],
  x: [L(8, 34, 73, 100), L(73, 34, 8, 100)],
  y: [
    L(5, 34, 40, 99),
    P(["M", 75, 34], ["L", 36, 118], ["Q", 29, 138, 8, 128]),
  ],
  z: [L(8, 34, 73, 34, 8, 100, 73, 100)],
  0: [
    P(["M", 41, 0], ["C", 2, 0, 2, 100, 41, 100], ["C", 80, 100, 80, 0, 41, 0]),
  ],
  1: [L(20, 20, 43, 0, 43, 100), L(17, 100, 70, 100)],
  2: [
    P(
      ["M", 8, 22],
      ["C", 8, -8, 73, -8, 73, 24],
      ["Q", 73, 40, 8, 100],
      ["L", 77, 100],
    ),
  ],
  3: [
    P(
      ["M", 9, 12],
      ["C", 27, -6, 72, -4, 72, 23],
      ["Q", 72, 48, 37, 48],
      ["C", 88, 43, 89, 100, 44, 100],
      ["Q", 20, 102, 7, 88],
    ),
  ],
  4: [L(58, 100, 58, 0, 5, 68, 79, 68)],
  5: [
    P(
      ["M", 73, 0],
      ["L", 13, 0],
      ["L", 8, 47],
      ["C", 34, 24, 78, 44, 74, 72],
      ["C", 69, 109, 28, 109, 6, 88],
    ),
  ],
  6: [
    P(
      ["M", 70, 10],
      ["C", 21, -18, -4, 54, 12, 85],
      ["C", 29, 119, 78, 100, 74, 70],
      ["C", 71, 40, 24, 40, 9, 67],
    ),
  ],
  7: [L(5, 0, 77, 0, 30, 100)],
  8: [
    P(
      ["M", 41, 47],
      ["C", -5, 26, 10, 0, 41, 0],
      ["C", 72, 0, 87, 26, 41, 47],
      ["C", -10, 67, 1, 100, 41, 100],
      ["C", 81, 100, 92, 67, 41, 47],
    ),
  ],
  9: [
    P(
      ["M", 72, 34],
      ["C", 70, -12, 4, -9, 8, 31],
      ["C", 10, 63, 53, 66, 72, 38],
      ["C", 81, 77, 48, 117, 13, 91],
    ),
  ],
  ".": [L(40, 98, 40, 100)],
  ",": [P(["M", 42, 98], ["Q", 44, 112, 32, 121])],
  "!": [L(41, 0, 41, 71), L(41, 98, 41, 100)],
  "?": [
    P(
      ["M", 8, 22],
      ["C", 8, -10, 73, -7, 73, 23],
      ["C", 73, 43, 41, 44, 41, 69],
    ),
    L(41, 98, 41, 100),
  ],
  "+": [L(8, 52, 74, 52), L(41, 20, 41, 84)],
  "-": [L(8, 52, 74, 52)],
  "'": [L(55, 0, 43, 25)],
};
alphabet.ü = [...alphabet.u, L(22, 9, 22, 11), L(58, 9, 58, 11)];
alphabet.Ü = [
  ...alphabet.U.map((path) =>
    path.map((c) => [c[0], ...c.slice(1).map((n, i) => (i % 2 ? n + 16 : n))]),
  ),
  L(22, 1, 22, 3),
  L(58, 1, 58, 3),
];
const letteringPattern =
  /^[A-Za-zÜü0-9 .,!?+\-':;()，。！？：；（）\p{Script=Han}]+$/u;
const punctuation = {
  "，": ",",
  "。": ".",
  "！": "!",
  "？": "?",
  "：": ":",
  "；": ";",
  "（": "(",
  "）": ")",
};
alphabet[":"] = [L(41, 30, 41, 32), L(41, 80, 41, 82)];
alphabet[";"] = [L(41, 30, 41, 32), L(41, 80, 30, 100)];
alphabet["("] = [P(["M", 55, 0], ["Q", 5, 50, 55, 100])];
alphabet[")"] = [P(["M", 25, 0], ["Q", 75, 50, 25, 100])];
function glyph(char) {
  return alphabet[punctuation[char] || char] || hanzi.paths(char);
}
function normalizeLetteringText(value) {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFD")
    .replace(/u\u0308/gu, "ü")
    .replace(/U\u0308/gu, "Ü")
    .replace(/\p{M}+/gu, "")
    .replace(/[’‘`]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();
}
function isLetteringText(value) {
  const text = normalizeLetteringText(value);
  return (
    !!text &&
    Array.from(text).length <= 32 &&
    letteringPattern.test(text) &&
    [...text].every((char) => char === " " || !!glyph(char))
  );
}
function ring(x, y, r) {
  return P(
    ["M", x, y - r],
    ["C", x + r * 1.34, y - r, x + r * 1.34, y + r, x, y + r],
    ["C", x - r * 1.34, y + r, x - r * 1.34, y - r, x, y - r],
  );
}
function tree() {
  const strokes = [];
  const add = (path, color = "green", width = 4, effect) =>
    strokes.push({
      path,
      color,
      // Bold screen-sized pen strokes; still bounded by validStroke's 10 px cap.
      width: Math.min(10, width * 1.5),
      ...(effect && { effect }),
    });
  add(
    P(
      ["M", 458, 790],
      ["L", 458, 911],
      ["Q", 500, 929, 542, 911],
      ["L", 542, 790],
    ),
    "red",
    5,
  );
  add(
    P(
      ["M", 500, 180],
      ["Q", 470, 248, 383, 338],
      ["Q", 500, 362, 617, 338],
      ["Q", 530, 248, 500, 180],
    ),
  );
  add(
    P(
      ["M", 395, 343],
      ["Q", 375, 405, 292, 518],
      ["Q", 500, 551, 708, 518],
      ["Q", 625, 405, 605, 343],
    ),
  );
  add(
    P(
      ["M", 304, 520],
      ["Q", 270, 630, 175, 777],
      ["Q", 500, 833, 825, 777],
      ["Q", 730, 630, 696, 520],
    ),
  );
  // Branch texture follows the same stroke engine as all other drawings.
  for (const [x, y, dx, dy] of [
    [485, 238, -45, 55],
    [522, 256, 40, 49],
    [480, 402, -73, 70],
    [544, 421, 58, 64],
    [462, 592, -94, 116],
    [575, 615, 92, 115],
  ])
    add(
      P(["M", x, y], ["Q", x + dx * 0.55, y + dy * 0.65, x + dx, y + dy]),
      "green",
      3,
    );
  add(
    P(["M", 396, 322], ["Q", 444, 354, 500, 328], ["Q", 556, 300, 603, 330]),
    "red",
    6,
  );
  add(
    P(["M", 325, 489], ["Q", 409, 535, 500, 492], ["Q", 586, 450, 672, 502]),
    "red",
    6,
  );
  add(
    P(["M", 218, 752], ["Q", 350, 811, 500, 758], ["Q", 650, 704, 782, 772]),
    "red",
    6,
  );
  for (const [x, y, r, color] of [
    [477, 295, 12, "red"],
    [539, 315, 11, "red"],
    [392, 467, 15, "red"],
    [518, 445, 14, "red"],
    [597, 486, 13, "white"],
    [338, 700, 17, "red"],
    [473, 728, 15, "red"],
    [652, 718, 17, "red"],
  ])
    add(ring(x, y, r), color, 5, "twinkle");
  // A red Santa cap, with a folded tip, white brim and pom-pom. Hatching is
  // drawn stroke-by-stroke too: no image, filled SVG or separate animation.
  add(
    P(
      ["M", 442, 145],
      ["C", 456, 105, 463, 30, 511, 30],
      ["C", 554, 26, 592, 55, 600, 94],
      ["L", 581, 106],
      ["Q", 568, 70, 540, 76],
      ["L", 550, 145],
      ["Z"],
    ),
    "red",
    6,
  );
  for (const [x, y, cx, cy, ex, ey] of [
    [455, 130, 470, 80, 501, 50],
    [470, 134, 488, 80, 518, 46],
    [490, 135, 507, 85, 536, 55],
    [513, 135, 528, 96, 542, 76],
  ])
    add(P(["M", x, y], ["Q", cx, cy, ex, ey]), "red", 6);
  add(
    P(
      ["M", 434, 147],
      ["Q", 500, 137, 564, 147],
      ["L", 564, 175],
      ["Q", 500, 184, 434, 175],
      ["Z"],
    ),
    "white",
    7,
  );
  add(ring(602, 112, 18), "white", 7);
  add(P(["M", 241, 938], ["Q", 500, 965, 759, 938]), "white", 3);
  return { width: 1000, height: 1000, strokes };
}
function lettering(text, columns = 12) {
  const value = normalizeLetteringText(text);
  if (typeof text !== "string" || !isLetteringText(value))
    throw Error(
      "Stroke lettering supports the bundled Chinese characters, A–Z, a–z and digits (up to 32 characters); unavailable characters cannot be drawn.",
    );
  const rows = [];
  let rest = value;
  columns = Math.max(4, Math.min(32, Math.round(columns)));
  while (rest.length > columns) {
    const at = rest.lastIndexOf(" ", columns),
      end = at > 3 ? at : columns;
    rows.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  rows.push(rest);
  // Mixed text needs a full ideograph cell; don't squeeze Han strokes into
  // Latin side bearings. All scripts share one scale/baseline per scene.
  const advance = /\p{Script=Han}/u.test(value) ? 120 : 100;
  const width = Math.max(...rows.map((r) => r.length)) * advance;
  const strokes = [];
  rows.forEach((row, line) =>
    [...row].forEach((char, col) => {
      for (const path of glyph(char) || []) {
        const x =
            (width - row.length * advance) / 2 +
            col * advance +
            (advance - (/\p{Script=Han}/u.test(char) ? 100 : 82)) / 2,
          y = line * 165 + 10;
        strokes.push({
          color: "red",
          width: 6,
          path: path.map((c) => [
            c[0],
            ...c.slice(1).map((n, i) => n + (i % 2 ? y : x)),
          ]),
        });
      }
    }),
  );
  return { width, height: rows.length * 165, strokes };
}
// Prefer a readable single line when the real caption area has room; do not
// force a 15-character greeting into two rows just because it exceeds 12.
function letteringForRegion(text, region) {
  const columns = [...new Set([32, 20, 16, 12, 8, 6, 4])];
  let best;
  for (const count of columns) {
    const drawing = lettering(text, count);
    const scale = Math.min(
      region.width / drawing.width,
      region.height / drawing.height,
    );
    if (!best || scale > best.scale) best = { ...drawing, scale };
    if (scale * 100 >= 28) return { ...drawing, scale };
  }
  return best;
}
function animateAtPace(strokes, kind) {
  if (!["tree", "letters"].includes(kind)) return strokes;
  const budget = kind === "tree" ? 4200 : 2600;
  const pauses = Math.max(0, strokes.length - 1) * 18;
  const minimum = strokes.length * 80;
  const excess = strokes.reduce((sum, s) => sum + s.durationMs - 80, 0);
  const ratio = excess
    ? Math.min(1, Math.max(0, budget - pauses - minimum) / excess)
    : 1;
  return strokes.map((s) => ({
    ...s,
    durationMs: 80 + Math.floor((s.durationMs - 80) * ratio),
  }));
}
function artwork(request, bounds) {
  const region = request.region || {
    x: bounds.width * 0.14,
    y: bounds.height * 0.12,
    width: bounds.width * 0.72,
    height: bounds.height * 0.76,
  };
  const drawing =
    request.kind === "tree"
      ? tree()
      : request.kind === "letters"
        ? letteringForRegion(request.text, {
            ...region,
            height: Math.min(region.height, bounds.height * 0.48),
          })
        : request.kind === "heart"
          ? {
              width: 1000,
              height: 1000,
              strokes: [
                {
                  color: "red",
                  width: 5,
                  path: P(
                    ["M", 500, 850],
                    ["C", 380, 760, 135, 555, 135, 330],
                    ["C", 135, 105, 405, 80, 500, 295],
                    ["C", 595, 80, 865, 105, 865, 330],
                    ["C", 865, 555, 620, 760, 500, 850],
                  ),
                },
              ],
            }
          : template(request.kind);
  if (!drawing) throw Error("Unsupported screen annotation.");
  const scale = Math.min(
    region.width / drawing.width,
    Math.min(
      region.height,
      bounds.height * (request.kind === "letters" ? 0.48 : 0.76),
    ) / drawing.height,
  );
  const left = region.x + (region.width - drawing.width * scale) / 2,
    top = region.y + (region.height - drawing.height * scale) / 2;
  const strokes = drawing.strokes.map((s) => {
    let length = 0,
      last;
    for (const c of s.path)
      for (let i = 1; i < c.length; i += 2) {
        if (last) length += Math.hypot(c[i] - last[0], c[i + 1] - last[1]);
        last = [c[i], c[i + 1]];
      }
    return {
      shape: "path",
      artKind: request.kind,
      ...(s.effect && { effect: s.effect }),
      color: s.color,
      width: s.width,
      durationMs: Math.max(
        110,
        Math.min(650, Math.round((length * scale) / 0.6)),
      ),
      path: s.path.map((c) => [
        c[0],
        ...c
          .slice(1)
          .map((n, i) =>
            Math.round(
              (((i % 2 ? top : left) + n * scale) * 1000) /
                (i % 2 ? bounds.height : bounds.width),
            ),
          ),
      ]),
    };
  });
  return animateAtPace(strokes, request.kind);
}
module.exports = {
  artwork,
  letteringForRegion,
  lettering,
  alphabet,
  normalizeLetteringText,
  isLetteringText,
};
