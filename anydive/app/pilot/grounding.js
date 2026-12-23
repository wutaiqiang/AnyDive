const { chatCompletions } = require("../model-request");

const instructions = `You locate one click target in a screenshot crop for a desktop assistant.
First decide whether the target is visible in this crop. If it is missing, cut off, or ambiguous, the answer is no.
If no target is visible, return {"found":false} and nothing else.
If the target is visible, return {"found":true,"x":0,"y":0,"confidence":0.0} with integer coordinates.
Coordinates use normalized_1000 inside THIS CROP: integers 0..1000, origin top left, X increases rightward, Y downward.
Use the user's goal and action context to identify the target. Never guess. Do not plan or execute actions.
Return one JSON object only, in that field order, with no Markdown or commentary.`;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function layout(columns = 2, rows = 2, overlap = 0.2) {
  const axis = (count) => {
    const n = clamp(Math.round(Number(count) || 2), 1, 4);
    if (n === 1) return [{ start: 0, size: 1 }];
    const o = clamp(Number(overlap) || 0, 0, 0.4);
    const size = 1 / (n - (n - 1) * o);
    const step = (1 - size) / (n - 1);
    return Array.from({ length: n }, (_, i) => ({
      start: i === n - 1 ? 1 - size : i * step,
      size,
    }));
  };
  const result = [];
  for (const y of axis(rows)) {
    for (const x of axis(columns)) {
      const left = Math.round(x.start * 1000),
        top = Math.round(y.start * 1000);
      result.push({
        x: left,
        y: top,
        w: Math.min(1000 - left, Math.max(1, Math.round(x.size * 1000))),
        h: Math.min(1000 - top, Math.max(1, Math.round(y.size * 1000))),
      });
    }
  }
  return result;
}

// Pick a grid from the real captured resolution so every crop keeps useful
// detail. Four crops is the floor; large displays grow to 6-9 crops, capped
// to keep latency and API cost bounded.
function gridForSize(
  width,
  height,
  { target = 1100, min = 2, max = 4, maxCrops = 9 } = {},
) {
  const axis = (size) =>
    clamp(Math.ceil(Math.max(1, Number(size) || 1) / target), min, max);
  let columns = axis(width),
    rows = axis(height);
  while (columns * rows > maxCrops) {
    if (columns >= rows && columns > min) columns--;
    else if (rows > min) rows--;
    else break;
  }
  return { columns, rows, crops: columns * rows };
}

// The Settings option picks how many grounding crops run in parallel.
// "auto" keeps the resolution-based grid; a fixed count uses the matching
// rectangle (rotated for portrait displays). One route reads the whole screen
// in a single call and still falls back to the planner's coordinate.
const routeGrids = new Map([
  [1, [1, 1]],
  [2, [2, 1]],
  [4, [2, 2]],
  [6, [3, 2]],
  [9, [3, 3]],
]);
function normalizeRoutes(value) {
  const count = Number(value);
  return routeGrids.has(count) ? String(count) : "auto";
}
function gridForRoutes(value, width = 1600, height = 900) {
  const pair = routeGrids.get(Number(value));
  if (!pair) return gridForSize(width, height);
  const [columns, rows] = width < height ? [pair[1], pair[0]] : pair;
  return { columns, rows, crops: columns * rows };
}

function localToGlobal(region, point) {
  return {
    x: clamp(region.x + (point.x * region.w) / 1000, 0, 1000),
    y: clamp(region.y + (point.y * region.h) / 1000, 0, 1000),
  };
}

function parsePoint(value) {
  let text = typeof value === "string" ? value.trim() : "";
  if (!text) return null;
  text = text
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
      parsed = JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  if (parsed.found === false || parsed.none === true) return { found: false };
  const x = Number(parsed.x),
    y = Number(parsed.y);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    x < 0 ||
    x > 1000 ||
    y < 0 ||
    y > 1000
  )
    return null;
  const raw = Number(parsed.confidence);
  return {
    found: true,
    x: Math.round(x),
    y: Math.round(y),
    confidence: Number.isFinite(raw) ? clamp(raw, 0, 1) : 0.5,
  };
}

function contentText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  return value
    .map((part) => (typeof part === "string" ? part : part?.text || ""))
    .join("");
}

// Keep typed values and the planner's proposed click coordinate out of the
// independent grounding request. The crop models must locate the target from
// the goal and visible screen rather than simply echoing the planner.
function commandContext(commands) {
  const lines = String(commands || "")
    .split(/\r?\n/)
    .slice(0, 16)
    .map((line) => line.trim())
    .filter(Boolean);
  const at = lines.findIndex((line) =>
    /^(click|double|right)(?:\s|$)/.test(line),
  );
  const beforeClick =
    at < 0
      ? []
      : lines.slice(0, at).map((line) => {
          const [verb] = line.split(/\s+/);
          return ["type", "paste"].includes(verb)
            ? verb + ' "[text]"'
            : line.slice(0, 120);
        });
  return {
    beforeClick,
    nextAction: at < 0 ? "" : lines[at].split(/\s+/)[0],
  };
}

function weightedPoint(items) {
  const values = items.map((item) => ({
    x: item.x,
    y: item.y,
    weight: Math.max(0.05, item.confidence),
  }));
  const median = (key) => {
    values.sort((a, b) => a[key] - b[key]);
    const total = values.reduce((sum, item) => sum + item.weight, 0);
    let seen = 0;
    for (const item of values) {
      seen += item.weight;
      if (seen >= total / 2) return item[key];
    }
    return values.at(-1)[key];
  };
  return { x: median("x"), y: median("y") };
}

// Crop results are mapped to the full display before clustering. Missing
// answers are counted but do not vote for a coordinate. A candidate that
// agrees with the planner refines it; multiple agreeing crops can override it;
// one isolated crop needs useful confidence and must not conflict with an
// equally strong cluster.
function fuse(
  candidates = [],
  fallback,
  { tolerance = 40, plannerTolerance = 70, total = candidates.length } = {},
) {
  const valid = candidates
    .filter(
      (item) =>
        item?.state === "point" &&
        Number.isFinite(item.x) &&
        Number.isFinite(item.y),
    )
    .map((item) => ({
      ...item,
      confidence: clamp(Number(item.confidence) || 0, 0, 1),
    }));
  const none = candidates.filter((item) => item?.state === "none").length;
  const invalid = candidates.filter((item) => item?.state === "invalid").length;
  const failed = candidates.filter((item) =>
    ["error", "cancelled"].includes(item?.state),
  ).length;
  const planner =
    fallback && Number.isFinite(fallback.x) && Number.isFinite(fallback.y)
      ? {
          x: Math.round(clamp(fallback.x, 0, 1000)),
          y: Math.round(clamp(fallback.y, 0, 1000)),
        }
      : null;
  const clusters = [];
  for (const item of [...valid].sort((a, b) => b.confidence - a.confidence)) {
    let best = null,
      bestDistance = Infinity;
    for (const cluster of clusters) {
      const d = distance(cluster, item);
      if (d <= tolerance && d < bestDistance) {
        best = cluster;
        bestDistance = d;
      }
    }
    if (best) {
      best.items.push(item);
      const point = weightedPoint(best.items);
      best.x = point.x;
      best.y = point.y;
    } else {
      clusters.push({ items: [item], x: item.x, y: item.y });
    }
  }
  for (const cluster of clusters) {
    cluster.score = cluster.items.reduce(
      (sum, item) => sum + Math.max(0.05, item.confidence),
      0,
    );
    cluster.confidence = cluster.score / cluster.items.length;
    cluster.votes = cluster.items.length;
  }
  clusters.sort((a, b) => b.score - a.score);
  const base = {
    cropCount: total,
    settled: candidates.length,
    answered: valid.length + none,
    found: valid.length,
    none,
    invalid,
    failed,
  };
  const chosen = (source, cluster) => ({
    ...base,
    x: Math.round(clamp(cluster.x, 0, 1000)),
    y: Math.round(clamp(cluster.y, 0, 1000)),
    confidence: clamp(cluster.confidence || 0, 0, 1),
    source,
    votes: cluster.votes || 0,
  });
  if (!valid.length)
    return planner
      ? { ...base, ...planner, confidence: 0, source: "planner", votes: 0 }
      : null;
  const top = clusters[0];
  const second = clusters[1];
  if (planner && distance(top, planner) <= plannerTolerance)
    return chosen("refined", top);
  if (
    top.votes >= 2 &&
    top.score >= 1 &&
    (!second || top.score >= second.score * 1.35)
  )
    return chosen("consensus", top);
  if (
    top.votes === 1 &&
    top.items[0].confidence >= 0.75 &&
    (!second || top.score >= second.score * 1.5)
  )
    return chosen("single", top);
  return planner
    ? { ...base, ...planner, confidence: 0, source: "planner", votes: 0 }
    : null;
}

async function groundScreenshot({
  image,
  goal,
  commands,
  fallback,
  signal,
  columns = 2,
  rows = 2,
  overlap = 0.2,
  quorum = 0.8,
  graceMs = 600,
  deadlineMs = 5000,
  crop,
  ask,
}) {
  const regions = layout(columns, rows, overlap);
  const minimum = Math.max(
    1,
    Math.min(
      regions.length,
      Math.round(regions.length * clamp(Number(quorum) || 0.8, 0.1, 1)),
    ),
  );
  const local = new AbortController();
  const combined = signal
    ? AbortSignal.any([signal, local.signal])
    : local.signal;
  const results = new Array(regions.length);
  let answered = 0;
  let positive = 0;
  let graceTimer = null;
  let deadlineTimer = null;
  let quorumDone = false;
  let resolveQuorum;
  const reached = new Promise((resolve) => {
    resolveQuorum = resolve;
  });
  const finishQuorum = () => {
    if (quorumDone) return;
    quorumDone = true;
    if (graceTimer) clearTimeout(graceTimer);
    if (deadlineTimer) clearTimeout(deadlineTimer);
    resolveQuorum();
  };
  if (Number(deadlineMs) > 0) {
    // Bound the worst case: a single stalled crop must not delay the click
    // beyond the deadline. Whatever settled so far still goes through fuse().
    deadlineTimer = setTimeout(() => {
      local.abort();
      finishQuorum();
    }, Number(deadlineMs));
  }
  const maybeQuorum = () => {
    if (quorumDone || answered < minimum) return;
    if (positive > 0 || !(Number(graceMs) > 0)) return finishQuorum();
    // All returned crops currently say "no target". Give the remaining
    // crops a short grace window in case one of them is the only positive.
    if (!graceTimer) {
      graceTimer = setTimeout(finishQuorum, Number(graceMs));
    }
  };
  const tasks = regions.map(async (region, index) => {
    let result;
    try {
      const url = crop(image, region);
      if (!url) {
        result = { crop: index + 1, region, state: "error", detail: "crop" };
      } else {
        const raw = await ask({
          crop: url,
          region,
          index: index + 1,
          total: regions.length,
          goal,
          commands,
          signal: combined,
        });
        const point = parsePoint(raw);
        if (!point) {
          result = { crop: index + 1, region, state: "invalid", output: raw };
        } else if (!point.found) {
          result = { crop: index + 1, region, state: "none", output: raw };
        } else {
          const global = localToGlobal(region, point);
          result = {
            crop: index + 1,
            region,
            state: "point",
            x: Math.round(global.x),
            y: Math.round(global.y),
            confidence: point.confidence,
            output: raw,
          };
        }
      }
    } catch (error) {
      if (signal?.aborted) throw error;
      result = {
        crop: index + 1,
        region,
        state: local.signal.aborted ? "cancelled" : "error",
        detail: error?.message,
      };
    }
    results[index] = result;
    if (["point", "none"].includes(result.state)) {
      answered++;
      if (result.state === "point") positive++;
      maybeQuorum();
    }
    return result;
  });
  await Promise.race([Promise.allSettled(tasks), reached]);
  if (graceTimer) clearTimeout(graceTimer);
  if (deadlineTimer) clearTimeout(deadlineTimer);
  signal?.throwIfAborted?.();
  const crops = results.filter(Boolean);
  if (crops.length < regions.length) local.abort();
  const fused = fuse(crops, fallback, { total: regions.length });
  if (!fused) return null;
  return {
    ...fused,
    crops: crops
      .slice()
      .sort((a, b) => a.crop - b.crop)
      .map((item) => ({
        crop: item.crop,
        state: item.state,
        x: item.x,
        y: item.y,
        confidence: item.confidence,
        output:
          typeof item.output === "string"
            ? item.output.slice(0, 300)
            : undefined,
        detail:
          typeof item.detail === "string"
            ? item.detail.slice(0, 160)
            : undefined,
      })),
  };
}

function createCropAsk(route, { request = fetch, timeoutMs = 12000 } = {}) {
  return async ({ crop, index, total, goal, commands, signal }) => {
    const result = await chatCompletions(route, {
      messages: [
        { role: "system", content: instructions },
        {
          role: "user",
          content: [
            {
              type: "text",
              text: JSON.stringify({
                goal: String(goal || "").slice(0, 1200),
                context: commandContext(commands),
                crop: index,
                cropCount: total,
                find: "coordinate of the first click, double-click, or right-click action",
              }),
            },
            { type: "image_url", image_url: { url: crop } },
          ],
        },
      ],
      profile: "fast",
      signal,
      timeoutMs,
      request,
      label: route.name || "vision",
      stream: false,
    });
    return contentText(result.message?.content);
  };
}

module.exports = {
  instructions,
  layout,
  gridForSize,
  gridForRoutes,
  normalizeRoutes,
  localToGlobal,
  parsePoint,
  contentText,
  commandContext,
  fuse,
  groundScreenshot,
  createCropAsk,
};
