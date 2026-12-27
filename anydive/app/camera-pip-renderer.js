/* global anydive */
const frame = document.getElementById("frame");
let epoch = -1,
  sequence = -1;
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
  document.documentElement.classList.toggle(
    "mirrored",
    value.mirrored === true,
  );
  if (value.epoch !== epoch) liveHint.clear();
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
const liveHint = new AnyDiveLiveCameraHint.Overlay({
  document,
  svg: document.getElementById("hint"),
  label: document.getElementById("label"),
  source: () => frame,
  marker: window.AnyDiveVisualHint,
  report: (value) => anydive.send("locationHintReceipt", value),
  visible: () => frame.getBoundingClientRect().width > 0,
});
function showHint(value) {
  liveHint.show(value);
}
anydive.on("cameraPipHint", showHint);
document.getElementById("close").onclick = () =>
  anydive.invoke("cameraPip", { action: "close" });
