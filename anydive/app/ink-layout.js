// Layout in display-local logical pixels, never global desktop coordinates.
// Occupancy describes our existing ink, not a claim of semantic screen vision.
const { letteringForRegion } = require("./ink-art");
const relativePositions = [
  "below-object",
  "above-object",
  "left-of-object",
  "right-of-object",
];
function inkBox(strokes, bounds) {
  const xs = [],
    ys = [];
  for (const s of strokes) {
    const paths = s.path || [["L", ...(s.points || [])]];
    for (const c of paths)
      for (let i = 1; i + 1 < c.length; i += 2) {
        xs.push((c[i] * bounds.width) / 1000);
        ys.push((c[i + 1] * bounds.height) / 1000);
      }
  }
  if (!xs.length) return null;
  const pad = 12; // Includes thick strokes and a visible gap.
  return {
    x: Math.min(...xs) - pad,
    y: Math.min(...ys) - pad,
    width: Math.max(...xs) - Math.min(...xs) + 2 * pad,
    height: Math.max(...ys) - Math.min(...ys) + 2 * pad,
  };
}
function safeArea(display) {
  const b = display.bounds,
    w = display.workArea || b;
  const x = Math.max(0, w.x - b.x),
    y = Math.max(0, w.y - b.y);
  return {
    x: x + 24,
    y: y + 24,
    width: Math.min(b.width, w.x - b.x + w.width) - x - 48,
    height: Math.min(b.height, w.y - b.y + w.height) - y - 48,
  };
}
function intersect(a, b) {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y);
  const width = Math.min(a.x + a.width, b.x + b.width) - x;
  const height = Math.min(a.y + a.height, b.y + b.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : null;
}
function freeAreas(area, obstacles) {
  let free = [area];
  for (const obstacle of obstacles) {
    free = free.flatMap((r) => {
      const cut = intersect(r, obstacle);
      if (!cut) return [r];
      return [
        { ...r, height: cut.y - r.y },
        {
          ...r,
          y: cut.y + cut.height,
          height: r.y + r.height - cut.y - cut.height,
        },
        { ...r, width: cut.x - r.x },
        {
          ...r,
          x: cut.x + cut.width,
          width: r.x + r.width - cut.x - cut.width,
        },
      ].filter((p) => p.width >= 30 && p.height >= 30);
    });
    // Deduplicate and bound work when the desktop contains many ink groups.
    free = [...new Map(free.map((r) => [JSON.stringify(r), r])).values()]
      .sort((a, b) => b.width * b.height - a.width * a.height)
      .slice(0, 128);
  }
  return free;
}
function letteringRegion(request, bounds, strokes, area) {
  const tree = inkBox(
    strokes.filter((s) => s.artKind === "tree"),
    bounds,
  );
  const grouped = new Map();
  for (const s of strokes) {
    const key = s.pieceId || `${s.group || 0}:${s.artKind || "mark"}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(s);
  }
  const obstacles = [...grouped.values()]
    .map((s) => inkBox(s, bounds))
    .filter(Boolean);

  let regions = [area];
  if (relativePositions.includes(request.position)) {
    const id = request.anchor;
    const anchor = inkBox(
      strokes.filter((s) => s.pieceId === id),
      bounds,
    );
    if (!id || !anchor)
      throw Error(
        "The referenced drawing is no longer visible. Choose a current drawing before placing lettering.",
      );
    const right = anchor.x + anchor.width,
      bottom = anchor.y + anchor.height;
    regions = [
      {
        "below-object": {
          ...area,
          y: bottom,
          height: area.y + area.height - bottom,
        },
        "above-object": { ...area, height: anchor.y - area.y },
        "left-of-object": { ...area, width: anchor.x - area.x },
        "right-of-object": {
          ...area,
          x: right,
          width: area.x + area.width - right,
        },
      }[request.position],
    ];
  } else if (
    request.position &&
    !["auto-tree", "above-tree", "below-tree"].includes(request.position)
  ) {
    const point = require("./screen-ink").positions[request.position];
    if (!point) throw Error("Unsupported lettering position.");
    const width = bounds.width * 0.44,
      height = bounds.height * 0.32;
    regions = [
      {
        x: (bounds.width * point[0]) / 1000 - width / 2,
        y: (bounds.height * point[1]) / 1000 - height / 2,
        width,
        height,
      },
    ];
  } else if (tree) {
    const bottom = tree.y + tree.height,
      right = tree.x + tree.width;
    regions = [
      { ...area, y: bottom, height: area.y + area.height - bottom },
      { ...area, x: right, width: area.x + area.width - right },
      { ...area, width: tree.x - area.x },
      { ...area, height: tree.y - area.y },
    ];
    if (request.position === "above-tree") regions = [regions[3]];
    if (request.position === "below-tree") regions = [regions[0]];
  } else if (["above-tree", "below-tree"].includes(request.position)) {
    throw Error("Draw a Christmas tree first, then add lettering beside it.");
  }
  const score = (r) =>
    letteringForRegion(request.text, {
      ...r,
      height: Math.min(r.height, bounds.height * 0.48),
    }).scale;
  for (const candidate of regions) {
    const clipped = intersect(candidate, area);
    if (!clipped) continue;
    const choices = freeAreas(clipped, obstacles).sort(
      (a, b) => score(b) - score(a),
    );
    // Prefer below, but never squeeze letters into an illegible sliver.
    const chosen = choices.find((r) => score(r) * 100 >= 22);
    if (chosen) return chosen;
  }
  throw Error(
    "Not enough clear space for readable lettering. Clear some drawings or choose another position.",
  );
}
module.exports = {
  inkBox,
  safeArea,
  letteringRegion,
  freeAreas,
  relativePositions,
};

// One geometry contract for templates, lettering and original paths. Local
// occupancy is stronger evidence than trying to rediscover our protected
// overlay in a screenshot. It never supplies coordinates for desktop input.
function occupied(strokes, bounds) {
  const groups = new Map();
  for (const s of strokes) {
    const key = s.pieceId || `${s.group || 0}:${s.artKind || s.shape}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  return [...groups.values()].map((ss) => inkBox(ss, bounds)).filter(Boolean);
}
function drawingRegion(request, bounds, strokes, area) {
  let region = area;
  if (relativePositions.includes(request.position)) {
    const box = inkBox(
      strokes.filter((s) => s.pieceId === request.anchor),
      bounds,
    );
    if (!request.anchor || !box)
      throw Error(
        "The referenced drawing is no longer visible. Choose a current drawing before placing another object.",
      );
    region = {
      "below-object": {
        ...area,
        y: box.y + box.height,
        height: area.y + area.height - box.y - box.height,
      },
      "above-object": { ...area, height: box.y - area.y },
      "left-of-object": { ...area, width: box.x - area.x },
      "right-of-object": {
        ...area,
        x: box.x + box.width,
        width: area.x + area.width - box.x - box.width,
      },
    }[request.position];
  } else if (request.position) {
    const point = require("./screen-ink").positions[request.position];
    if (!point) throw Error("Unsupported drawing position.");
    const width = bounds.width * 0.44,
      height = bounds.height * 0.32;
    region = {
      x: (bounds.width * point[0]) / 1000 - width / 2,
      y: (bounds.height * point[1]) / 1000 - height / 2,
      width,
      height,
    };
  }
  region = intersect(region, area);
  const free = region ? freeAreas(region, occupied(strokes, bounds)) : [];
  // Size floor prevents silently shrinking a second object into a speck.
  const best = free
    .filter((r) => Math.min(r.width, r.height) >= 100)
    .sort(
      (a, b) =>
        Math.min(b.width, b.height) - Math.min(a.width, a.height) ||
        b.width * b.height - a.width * a.height,
    )[0];
  if (!best)
    throw Error(
      "Not enough clear space for another drawing. Clear some drawings or choose another position.",
    );
  return {
    x: best.x + 12,
    y: best.y + 12,
    width: best.width - 24,
    height: best.height - 24,
  };
}
function batchRegions(requests, bounds, strokes, area) {
  const local = requests.filter((r) => /^request:[0-3]$/.test(r.anchor || ""));
  const automatic = requests
    .map((r, i) =>
      (!r.position || /^request:[0-3]$/.test(r.anchor || "")) &&
      r.kind !== "letters" &&
      ["art", "paths"].includes(r.action)
        ? i
        : -1,
    )
    .filter((i) => i >= 0);
  if (automatic.length < 2) return new Map();
  const region = drawingRegion({}, bounds, strokes, area);
  const vertical =
    local.length &&
    local.every((r) => ["below-object", "above-object"].includes(r.position));
  const reverse =
    local.length &&
    local.every((r) => ["above-object", "left-of-object"].includes(r.position));
  const columns = vertical ? 1 : automatic.length <= 2 ? automatic.length : 2;
  const rows = Math.ceil(automatic.length / columns),
    gap = 24;
  const width = (region.width - gap * (columns - 1)) / columns;
  const height = (region.height - gap * (rows - 1)) / rows;
  if (Math.min(width, height) < 100)
    throw Error("Not enough clear space for this drawing batch.");
  // Reserve room for the initial object; followers must still satisfy their
  // actual anchor geometry, never silently substitute the reserved cell.
  return new Map(
    automatic.flatMap((index, order) => {
      if (requests[index].position) return [];
      const n = reverse ? automatic.length - 1 - order : order;
      return [
        [
          index,
          {
            x: region.x + (n % columns) * (width + gap),
            y: region.y + Math.floor(n / columns) * (height + gap),
            width,
            height,
          },
        ],
      ];
    }),
  );
}
function fitPaths(strokes, bounds, region) {
  const box = inkBox(strokes, bounds);
  if (!box) throw Error("Unsupported screen annotation.");
  // Ignore the occupancy padding when preserving the original aspect ratio.
  const w = Math.max(1, box.width - 24),
    h = Math.max(1, box.height - 24);
  const scale = Math.min(region.width / w, region.height / h);
  const x = region.x + (region.width - w * scale) / 2,
    y = region.y + (region.height - h * scale) / 2;
  return strokes.map((s) => ({
    ...s,
    path: s.path.map((p) => [
      p[0],
      ...p
        .slice(1)
        .map((v, i) =>
          Math.round(
            ((i % 2
              ? y + ((v * bounds.height) / 1000 - box.y - 12) * scale
              : x + ((v * bounds.width) / 1000 - box.x - 12) * scale) *
              1000) /
              (i % 2 ? bounds.height : bounds.width),
          ),
        ),
    ]),
  }));
}
module.exports.drawingRegion = drawingRegion;
module.exports.batchRegions = batchRegions;
module.exports.fitPaths = fitPaths;
module.exports.occupied = occupied;
module.exports.intersect = intersect;
