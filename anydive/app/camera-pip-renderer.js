/* global anydive */
const frame = document.getElementById("frame");
let epoch = -1,
  sequence = -1,
  hintTimer,
  hintRevision = -1;
anydive.on("cameraPipFrame", (value) => {
  if (
    !value ||
    !Number.isSafeInteger(value.epoch) ||
    !Number.isSafeInteger(value.sequence) ||
    value.sequence < 0 ||
    value.epoch < epoch ||
    (value.epoch === epoch && value.sequence <= sequence)
  )
    return;
  if (
    typeof value.image !== "string" ||
    value.image.length > 900000 ||
    !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(value.image)
  )
    return;
  epoch = value.epoch;
  sequence = value.sequence;
  const acknowledge = () =>
    anydive.send("cameraPipAck", {
      epoch: value.epoch,
      sequence: value.sequence,
    });
  // A static scene can encode to identical bytes. Do not wait for an onload
  // that some renderers omit for an already-decoded identical URL.
  if (frame.getAttribute("src") === value.image && frame.complete) {
    acknowledge();
    return;
  }
  frame.onload = frame.onerror = () => {
    frame.onload = frame.onerror = null;
    acknowledge();
  };
  frame.src = value.image;
});
function showHint(value) {
  const svg = document.getElementById("hint"),
    label = document.getElementById("label");
  if (
    value &&
    (!Number.isSafeInteger(value.revision) ||
      value.revision <= hintRevision ||
      !window.AnyDiveVisualHint.validBox(value.box) ||
      ![value.width, value.height].every(
        (n) => Number.isInteger(n) && n > 0 && n <= 32768,
      ) ||
      typeof value.image !== "string" ||
      value.image.length > 8 * 1024 * 1024 ||
      !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(value.image))
  )
    return;
  clearTimeout(hintTimer);
  svg.replaceChildren();
  svg.hidden = label.hidden = true;
  if (!value) return;
  hintRevision = value.revision;
  svg.setAttribute("viewBox", `0 0 ${value.width} ${value.height}`);
  const image = document.createElementNS("http://www.w3.org/2000/svg", "image");
  image.setAttribute("href", value.image);
  image.setAttribute("width", value.width);
  image.setAttribute("height", value.height);
  const outline = window.AnyDiveVisualHint.createMarker(
    document,
    value.box,
    value.width,
    value.height,
    value.shape || "circle",
  );
  if (!outline) return;
  svg.append(image, outline);
  svg.hidden = label.hidden = false;
  hintTimer = setTimeout(
    () => showHint(null),
    window.AnyDiveVisualHint.cameraTTL(value.ttl),
  );
}
anydive.on("cameraPipHint", showHint);
document.getElementById("close").onclick = () =>
  anydive.invoke("cameraPip", { action: "close" });
