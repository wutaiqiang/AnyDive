(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.WindowDrag = api;
})(globalThis, function () {
  // Native app-region drag consumes click events. Use a captured pointer for
  // the orb's click action and the persistent settings grip instead.
  function bind(element, send, click, options = {}) {
    const ignore = options.ignore || null;
    let drag,
      suppressClick = false;
    element.onpointerdown = (event) => {
      if (event.button !== 0) return;
      // A drag surface often contains the real controls (text field, mic,
      // call buttons). Never steal their pointer events.
      if (ignore && event.target?.closest?.(ignore)) return;
      drag = {
        id: event.pointerId,
        x: event.screenX,
        y: event.screenY,
        moved: false,
      };
      suppressClick = false;
      element.setPointerCapture(event.pointerId);
      send("start");
      event.preventDefault();
    };
    element.onpointermove = (event) => {
      if (drag?.id !== event.pointerId) return;
      drag.moved ||=
        Math.hypot(event.screenX - drag.x, event.screenY - drag.y) >= 4;
      if (drag.moved) send("move");
    };
    const end = (event) => {
      if (drag?.id !== event.pointerId) return;
      suppressClick = drag.moved || event.type !== "pointerup";
      drag = null;
      send("end");
    };
    element.onpointerup =
      element.onpointercancel =
      element.onlostpointercapture =
        end;
    element.onclick = (event) => {
      if (!suppressClick || event.detail === 0) click?.(event);
      suppressClick = false;
    };
  }
  return { bind };
});
