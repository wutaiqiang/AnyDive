const { validScene, colors } = window.AnyDiveScreenInk;
const surface = document.getElementById("ink");
let latest = null;
let frame = 0;
function render(scene) {
  if (!validScene(scene) || (latest && scene.revision < latest.revision))
    return;
  const previous = new Set(latest?.strokes.map((s) => s.id));
  latest = scene;
  cancelAnimationFrame(frame);
  surface.replaceChildren();
  surface.setAttribute("viewBox", `0 0 ${scene.width} ${scene.height}`);
  for (const stroke of scene.strokes) {
    const [x1, y1, x2, y2] = stroke.points.map(
      (n, i) => (n * (i % 2 ? scene.height : scene.width)) / 1000,
    );
    const node = document.createElementNS(
      "http://www.w3.org/2000/svg",
      stroke.shape === "circle"
        ? "ellipse"
        : stroke.shape === "box"
          ? "rect"
          : "path",
    );
    node.dataset.stroke = stroke.id;
    node.setAttribute("stroke", colors[stroke.color]);
    const attributes =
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
    for (const [key, value] of Object.entries(attributes))
      node.setAttribute(key, value);
    surface.append(node);
    if (
      !previous.has(stroke.id) &&
      !matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      const length = node.getTotalLength();
      node.animate(
        [
          { strokeDasharray: `${length} ${length}`, strokeDashoffset: length },
          { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0 },
        ],
        { duration: 300, fill: "none" },
      );
    }
  }
  frame = requestAnimationFrame(() => {
    if (latest !== scene) return;
    anydive.send("inkRendered", {
      revision: scene.revision,
      count: surface.childElementCount,
      width: innerWidth,
      height: innerHeight,
    });
  });
}
anydive.on("ink", render);
window.addEventListener("resize", () => {
  if (latest) render(latest);
});
