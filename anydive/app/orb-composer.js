(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrbComposer = api;
})(globalThis, () => {
  // Native footprint and CSS share these values; only the circle and field
  // consume clicks. The space between/beside them remains click-through.
  const geometry = Object.freeze({
    width: 208,
    height: 124,
    inset: 12,
    diameter: 60,
    inputTop: 80,
    inputHeight: 32,
  });
  function contains(x, y, width = geometry.width, inputVisible = true) {
    return (
      Math.hypot(x - width / 2, y - geometry.inset - geometry.diameter / 2) <=
        geometry.diameter / 2 ||
      (inputVisible &&
        x >= geometry.inset &&
        x <= width - geometry.inset &&
        y >= geometry.inputTop &&
        y <= geometry.inputTop + geometry.inputHeight)
    );
  }
  function compositionGuard(field) {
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
    return () => composing;
  }
  function bind({ form, field, expanded, submit, refresh }) {
    const composing = compositionGuard(field);
    field.addEventListener("input", () => {
      expanded.value = field.value;
      refresh();
    });
    expanded.addEventListener("input", () => {
      field.value = expanded.value;
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (!composing() && submit(field.value)) field.value = expanded.value;
    });
  }
  function activation({
    single,
    double,
    interval = () => 500,
    revision = () => 0,
  }) {
    let timer;
    const cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    return {
      cancel,
      click(event = {}) {
        cancel();
        if (event.detail === 0) return single(); // keyboard has no double-click ambiguity
        if (event.detail > 1) return; // dblclick owns this sequence
        const before = revision();
        const wait = Number(interval());
        timer = setTimeout(
          () => {
            timer = null;
            if (revision() === before) single();
          },
          (Number.isFinite(wait) && wait > 0 && wait <= 5000 ? wait : 500) + 40,
        );
      },
      double() {
        cancel();
        double();
      },
    };
  }
  return { geometry, contains, bind, activation, compositionGuard };
});
