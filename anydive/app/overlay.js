const marks = document.createElement("div");
marks.id = "marks";
document.body.append(marks);
const artLayer = document.createElement("div");
artLayer.id = "artLayer";
document.body.append(artLayer);
let subtitle = null;
let artLeaveTimer = 0;
function showSubtitle(value) {
  if (!value || (!value.translation && !value.source)) {
    subtitle?.remove();
    subtitle = null;
    return;
  }
  if (!subtitle) {
    subtitle = document.createElement("div");
    subtitle.id = "subtitle";
    const translation = document.createElement("div");
    translation.className = "translation";
    const source = document.createElement("div");
    source.className = "source";
    subtitle.append(translation, source);
    document.body.append(subtitle);
  }
  subtitle.classList.toggle("partial", !!value.partial);
  subtitle.querySelector(".translation").textContent = value.translation || "";
  subtitle.querySelector(".source").textContent = value.source || "";
}
anydive.on("subtitle", showSubtitle);
function showArt(value) {
  clearTimeout(artLeaveTimer);
  artLeaveTimer = 0;
  const current = artLayer.querySelector(".festiveArt");
  if (!value || !value.shape) {
    if (!current) {
      artLayer.replaceChildren();
      return;
    }
    current.classList.add("leaving");
    artLeaveTimer = setTimeout(() => {
      if (!artLayer.querySelector(".festiveArt:not(.leaving)"))
        artLayer.replaceChildren();
    }, 460);
    return;
  }
  const node = window.AnyDiveFestiveArt?.createElement(value.shape, {
    text: value.text,
  });
  if (!node) return;
  artLayer.replaceChildren(node);
}
anydive.on("art", showArt);
anydive.on("clear", () => marks.replaceChildren());
anydive.on("mark", (s) => {
  if (s.action === "pointer") return showPointer(s);
  if (s.location === true) {
    const outline = window.AnyDiveVisualHint.createMarker(
      document,
      [s.x, s.y, s.w, s.h],
      innerWidth,
      innerHeight,
      s.action,
    );
    if (!outline) return;
    const surface = document.createElementNS(
      "http://www.w3.org/2000/svg",
      "svg",
    );
    surface.setAttribute("class", "locationSurface");
    surface.setAttribute("viewBox", `0 0 ${innerWidth} ${innerHeight}`);
    surface.append(outline);
    marks.append(surface);
    return;
  }
  const el = document.createElement("div");
  el.className = s.action;
  if (s.action === "circle" || s.action === "highlight") {
    el.classList.add("box");
    if (s.action === "circle") el.style.borderRadius = "50%";
    else el.style.background = "#ffda3b60";
  }
  if (s.action === "arrow" || s.endpoints) {
    const dx = ((s.w - s.x) * innerWidth) / 1000,
      dy = ((s.h - s.y) * innerHeight) / 1000;
    Object.assign(el.style, {
      left: s.x / 10 + "vw",
      top: s.y / 10 + "vh",
      width: Math.hypot(dx, dy) + "px",
      height: "4px",
      background: "#267bff",
      transformOrigin: "left center",
      transform: "rotate(" + Math.atan2(dy, dx) + "rad)",
    });
    if (s.action === "arrow") el.classList.add("point");
    return marks.append(el);
  }
  Object.assign(el.style, {
    left: s.x / 10 + "vw",
    top: s.y / 10 + "vh",
    width: (s.w || 0) / 10 + "vw",
    height: (s.h || 0) / 10 + "vh",
  });
  if (s.action === "line") {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    line.setAttribute("width", "100%");
    line.setAttribute("height", "100%");
    line.innerHTML =
      '<line x2="100%" y2="100%" stroke="#267bff" stroke-width="5"/>';
    el.append(line);
  }
  marks.append(el);
  if (s.action === "label") return placeLabel(el, s);
  if (s.text) {
    const label = document.createElement("span");
    label.dir = "auto";
    label.textContent = s.text;
    el.append(label);
    const b = label.getBoundingClientRect();
    label.style.left = Math.min(0, innerWidth - b.right - 8) + "px";
    label.style.top =
      (b.top < 0 ? 8 - b.top : Math.min(0, innerHeight - b.bottom - 8)) + "px";
  }
});
