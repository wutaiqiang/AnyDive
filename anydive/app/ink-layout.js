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
