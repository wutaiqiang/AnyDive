const canvas = document.getElementById("canvas");
const context = canvas.getContext("2d");
let scene,
  start,
  trail = [];
function draw(region) {
  if (canvas.width !== innerWidth) canvas.width = innerWidth;
  if (canvas.height !== innerHeight) canvas.height = innerHeight;
  context.clearRect(0, 0, innerWidth, innerHeight);
  if (!scene) return;
  if (scene.selecting) {
    context.fillStyle = "#00000030";
    context.fillRect(0, 0, innerWidth, innerHeight);
  }
  const origin = scene.origin || { x: 0, y: 0 };
  const r = region || scene.region;
  if (r) {
    context.strokeStyle = "#49dcb1";
    context.lineWidth = 2;
    context.strokeRect(r.x - origin.x, r.y - origin.y, r.width, r.height);
  }
  if (!scene.point) {
    trail = [];
    return;
  }
  trail.push(scene.point);
  trail = trail.slice(-10);
  context.strokeStyle = scene.held ? "#ffd43b" : "#49dcb1";
  context.lineWidth = 3;
  context.beginPath();
  trail.forEach((p, i) =>
    context[i ? "lineTo" : "moveTo"](p.x - origin.x, p.y - origin.y),
  );
  context.stroke();
  context.beginPath();
  context.arc(
    scene.point.x - origin.x,
    scene.point.y - origin.y,
    9,
    0,
    Math.PI * 2,
  );
  context.stroke();
}
anydive.on("gameScene", (value) => {
  if (value?.epoch !== scene?.epoch) {
    trail = [];
    start = null;
  }
  scene = value;
  document.getElementById("hint").textContent = value?.selecting
    ? value.label
    : "";
  draw();
});
const point = (e) => ({
  x: Math.max(0, Math.min(innerWidth, e.clientX)),
  y: Math.max(0, Math.min(innerHeight, e.clientY)),
});
const rect = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});
canvas.onpointerdown = (e) => {
  if (!scene?.selecting || e.button !== 0) return;
  start = point(e);
  canvas.setPointerCapture(e.pointerId);
};
canvas.onpointermove = (e) => {
  if (start) draw(rect(start, point(e)));
};
canvas.onpointerup = (e) => {
  if (!start || !scene?.selecting) return;
  const region = rect(start, point(e));
  start = null;
  canvas.releasePointerCapture(e.pointerId);
  if (region.width >= 40 && region.height >= 40)
    anydive.send("gameRegion", {
      epoch: scene.epoch,
      region,
      width: innerWidth,
      height: innerHeight,
    });
};
canvas.onpointercancel = () => {
  start = null;
  draw();
};
