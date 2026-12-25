const { validScene, colors, timeline } = window.AnyDiveScreenInk;
const surface = document.getElementById("ink");
const strokes = document.getElementById("inkStrokes");
const tip = document.getElementById("inkTip");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
let latest = null,
  frame = 0,
  startedRevision = -1;
const nodes = new Map();
function receipt(name, scene) {
  if (latest !== scene) return;
  anydive.send(name, {
    revision: scene.revision,
    count: strokes.childElementCount,
    width: innerWidth,
    height: innerHeight,
  });
}
function render(scene) {
  if (!validScene(scene) || (latest && scene.revision <= latest.revision))
    return;
  latest = scene;
  cancelAnimationFrame(frame);
  tip.style.visibility = "hidden";
  surface.dataset.drawing = "false";
  nodes.clear();
  strokes.replaceChildren();
  surface.setAttribute("viewBox", `0 0 ${scene.width} ${scene.height}`);
  const playing = new Set(scene.play ?? scene.strokes.map((s) => s.id));
  for (const stroke of scene.strokes) {
    const node = document.createElementNS(
      "http://www.w3.org/2000/svg",
      stroke.shape === "circle"
        ? "ellipse"
        : stroke.shape === "box"
          ? "rect"
          : "path",
    );
    node.dataset.stroke = stroke.id;
    node.dataset.group = stroke.group || 0;
    node.dataset.complete = String(!playing.has(stroke.id));
    if (stroke.effect === "twinkle") node.classList.add("twinkle");
    if (scene.fading?.includes(stroke.group)) node.classList.add("fading");
    node.setAttribute("stroke", colors[stroke.color]);
    node.style.strokeWidth = stroke.width ?? 5;
    let attributes;
    if (stroke.shape === "path") {
      // Only validated opcodes/numbers, never a model-provided SVG string.
      attributes = {
        d: stroke.path
          .map(
            (c) =>
              c[0] +
              c
                .slice(1)
                .map(
                  (n, i) => (n * (i % 2 ? scene.height : scene.width)) / 1000,
                )
                .join(" "),
          )
          .join(" "),
      };
    } else {
      const [x1, y1, x2, y2] = stroke.points.map(
        (n, i) => (n * (i % 2 ? scene.height : scene.width)) / 1000,
      );
      attributes =
        stroke.shape === "circle"
          ? {
              cx: (x1 + x2) / 2,
              cy: (y1 + y2) / 2,
              rx: Math.abs(x2 - x1) / 2,
              ry: Math.abs(y2 - y1) / 2,
            }
          : stroke.shape === "box"
            ? {
                x: Math.min(x1, x2),
                y: Math.min(y1, y2),
                width: Math.abs(x2 - x1),
                height: Math.abs(y2 - y1),
              }
            : { d: `M${x1},${y1} L${x2},${y2}` };
      if (stroke.shape === "arrow") {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        attributes.d += ` M${x2 - 18 * Math.cos(angle - 0.5)},${y2 - 18 * Math.sin(angle - 0.5)} L${x2},${y2} L${x2 - 18 * Math.cos(angle + 0.5)},${y2 - 18 * Math.sin(angle + 0.5)}`;
      }
    }
    for (const [key, value] of Object.entries(attributes))
      node.setAttribute(key, value);
    node.style.visibility = playing.has(stroke.id) ? "hidden" : "visible";
    strokes.append(node);
    nodes.set(stroke.id, node);
  }
  frame = requestAnimationFrame(() => receipt("inkRendered", scene));
}
function play(value) {
  const scene = latest;
  if (
    !scene ||
    value?.revision !== scene.revision ||
    startedRevision === scene.revision
  )
    return;
  startedRevision = scene.revision;
  cancelAnimationFrame(frame);
  const rows = timeline(scene.strokes, scene.play),
    began = performance.now();
  const prepared = rows.map((row) => ({
    ...row,
    node: nodes.get(row.id),
  }));
  surface.dataset.drawing = "true";
  let cursor = 0,
    tipVisible = false;
  const showTip = (visible) => {
    if (tipVisible === visible) return;
    tipVisible = visible;
    tip.style.visibility = visible ? "visible" : "hidden";
  };
  function step(now) {
    if (latest !== scene) return;
    const elapsed = motion.matches ? Infinity : now - began;
    // Advance once through the timeline. Completed/future strokes do not
    // participate in each frame and we only measure the active SVG path.
    while (cursor < prepared.length && elapsed >= prepared[cursor].end) {
      const row = prepared[cursor++];
      row.node.style.visibility = "visible";
      row.node.dataset.complete = "true";
      row.node.style.strokeDasharray = "none";
    }
    const row = prepared[cursor];
    if (row && elapsed >= row.start) {
      if (!row.active) {
        row.length = row.node.getTotalLength();
        row.node.style.strokeDasharray = `${row.length} ${row.length}`;
        row.node.style.visibility = "visible";
        tip.setAttribute("fill", row.node.getAttribute("stroke"));
        row.active = true;
      }
      const progress = Math.max(
        0,
        Math.min(1, (elapsed - row.start) / row.duration),
      );
      row.node.style.strokeDashoffset = row.length * (1 - progress);
      const point = row.node.getPointAtLength(row.length * progress);
      tip.setAttribute("cx", point.x);
      tip.setAttribute("cy", point.y);
      showTip(true);
    } else showTip(false);
    if (elapsed >= (rows.at(-1)?.end || 0)) {
      surface.dataset.drawing = "false";
      receipt("inkFinished", scene);
    } else frame = requestAnimationFrame(step);
  }
  step(began);
}
anydive.on("ink", render);
anydive.on("inkPlay", play);
anydive.on("inkFade", (value) => {
  if (
    !latest ||
    value?.revision !== latest.revision ||
    !Array.isArray(value.groups)
  )
    return;
  for (const node of nodes.values())
    if (value.groups.includes(Number(node.dataset.group)))
      node.classList.add("fading");
});
window.addEventListener("resize", () => {
  if (latest) receipt("inkRendered", latest);
});
