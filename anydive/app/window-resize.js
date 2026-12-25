(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WindowResize = api;
})(globalThis, function () {
  // The native panel is centred horizontally and anchored at its top. Use
  // screen coordinates: resizing changes client coordinates under the pointer.
  function bind(element, { axes = "xy", size, resize, end, reset }) {
    let drag;
    element.onpointerdown = (event) => {
      if (event.button !== 0 || drag) return;
      drag = {
        id: event.pointerId,
        x: event.screenX,
        y: event.screenY,
        size: size(),
      };
      element.setPointerCapture(event.pointerId);
      event.preventDefault();
    };
    element.onpointermove = (event) => {
      if (drag?.id !== event.pointerId) return;
      resize({
        ...drag.size,
        width: axes.includes("x")
          ? drag.size.width + (event.screenX - drag.x) * 2
          : drag.size.width,
        height: axes.includes("y")
          ? drag.size.height + event.screenY - drag.y
          : drag.size.height,
      });
    };
    const finish = (event) => {
      if (!drag || (event.type !== "blur" && drag.id !== event.pointerId))
        return;
      const { id, size: initial } = drag;
      drag = null;
      if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
      end?.(initial);
    };
    element.onpointerup =
      element.onpointercancel =
      element.onlostpointercapture =
        finish;
    element.ownerDocument?.defaultView?.addEventListener("blur", finish);
    element.onkeydown = (event) => {
      if (event.key === "Home") {
        event.preventDefault();
        reset?.();
        return;
      }
      const x = { ArrowLeft: -40, ArrowRight: 40 }[event.key];
      const y = { ArrowUp: -40, ArrowDown: 40 }[event.key];
      if (!(axes.includes("x") && x) && !(axes.includes("y") && y)) return;
      event.preventDefault();
      const initial = size();
      resize({
        ...initial,
        width: axes.includes("x") && x ? initial.width + x : initial.width,
        height: axes.includes("y") && y ? initial.height + y : initial.height,
      });
      end?.(initial);
    };
    element.ondblclick = (event) => {
      event.preventDefault();
      reset?.();
    };
  }
  return { bind };
});
