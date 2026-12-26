(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrbComposer = api;
})(globalThis, () => {
  // Native footprint and CSS share these values; only the circle and field
  // consume clicks. The space between/beside them remains click-through.
  const geometry = Object.freeze({
    width: 248,
    height: 124,
    inset: 12,
    diameter: 60,
    inputTop: 80,
    inputHeight: 32,
  });
  function contains(x, y, width = geometry.width) {
    return (
      Math.hypot(x - width / 2, y - geometry.inset - geometry.diameter / 2) <=
        geometry.diameter / 2 ||
      (x >= geometry.inset &&
        x <= width - geometry.inset &&
        y >= geometry.inputTop &&
        y <= geometry.inputTop + geometry.inputHeight)
    );
  }
  function bind({ form, field, expanded, submit, refresh }) {
    let composing = false;
    field.addEventListener("compositionstart", () => {
      composing = true;
    });
    field.addEventListener("compositionend", () => {
      composing = false;
    });
    field.addEventListener("keydown", (event) => {
      if (
        event.key === "Enter" &&
        (composing || event.isComposing || event.keyCode === 229)
      )
        event.preventDefault();
    });
    field.addEventListener("input", () => {
      expanded.value = field.value;
      refresh();
    });
    expanded.addEventListener("input", () => {
      field.value = expanded.value;
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!composing && submit(field.value)) field.value = expanded.value;
    });
  }
  return { geometry, contains, bind };
});
