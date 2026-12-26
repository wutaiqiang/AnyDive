// Renderer-owned help: native title bubbles are unreliable in transparent,
// frameless windows. One non-interactive tooltip serves pointer and keyboard.
(() => {
  const tip = document.createElement("div");
  tip.id = "anydiveTooltip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  document.body.append(tip);
  let active = null,
    timer = 0,
    title = null,
    pointer = null;
  const observer = new MutationObserver(() => {
    if (!active) return;
    if (active.hasAttribute("title")) {
      title = active.getAttribute("title");
      active.removeAttribute("title");
    }
    update();
  });
  function update() {
    if (!active?.getClientRects().length) return hide();
    tip.textContent = title || active.getAttribute("aria-label") || "";
    if (!tip.textContent) return hide();
    tip.hidden = false;
    const box = active.getBoundingClientRect(),
      size = tip.getBoundingClientRect();
    tip.style.left =
      Math.max(
        4,
        Math.min(
          innerWidth - size.width - 4,
          box.x + box.width / 2 - size.width / 2,
        ),
      ) + "px";
    tip.style.top =
      Math.max(
        4,
        Math.min(
          innerHeight - size.height - 4,
          box.top >= size.height + 8
            ? box.top - size.height - 6
            : box.bottom + 6,
        ),
      ) + "px";
  }
  function hide() {
    clearTimeout(timer);
    observer.disconnect();
    if (active) {
      if (title !== null && !active.hasAttribute("title"))
        active.setAttribute("title", title);
      const ids = (active.getAttribute("aria-describedby") || "")
        .split(/\s+/u)
        .filter((id) => id && id !== tip.id);
      if (ids.length) active.setAttribute("aria-describedby", ids.join(" "));
      else active.removeAttribute("aria-describedby");
    }
    active = null;
    title = null;
    tip.hidden = true;
  }
  function show(element, delay = 180) {
    if (element === active) return;
    hide();
    // The 64 px orb cannot contain a readable tooltip; its native title stays.
    if (!element || element.id === "immersiveOrb") return;
    active = element;
    title = element.getAttribute("title");
    timer = setTimeout(() => {
      if (!active) return;
      if (title !== null) active.removeAttribute("title");
      const ids = new Set(
        (active.getAttribute("aria-describedby") || "")
          .split(/\s+/u)
          .filter(Boolean),
      );
      ids.add(tip.id);
      active.setAttribute("aria-describedby", [...ids].join(" "));
      observer.observe(active, {
        attributes: true,
        attributeFilter: ["title", "aria-label"],
      });
      update();
    }, delay);
  }
  document.addEventListener("pointerover", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    show(
      active?.contains(event.target)
        ? active
        : event.target.closest?.("[title],button[aria-label]"),
    );
  });
  // A resize/scroll/state transition can hide a tip without the stationary
  // pointer leaving its button. Re-arm on movement, not just pointer entry.
  document.addEventListener("pointermove", (event) => {
    pointer = { x: event.clientX, y: event.clientY };
    if (!active) show(event.target.closest?.("[title],button[aria-label]"));
  });
  document.addEventListener("pointerout", (event) => {
    if (active && !active.contains(event.relatedTarget)) hide();
  });
  document.addEventListener("focusin", (event) =>
    show(event.target.closest?.("[title],button[aria-label]"), 0),
  );
  document.addEventListener("focusout", hide);
  document.addEventListener("pointerdown", hide);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
  document.addEventListener(
    "scroll",
    () => {
      // Focus auto-scroll and a toolbar's overflow layout can emit scroll AFTER
      // the hover/focus event. Hiding unconditionally loses the only show event.
      if (!active) return;
      const hovered =
        pointer &&
        active.contains(document.elementFromPoint(pointer.x, pointer.y));
      if (hovered || active === document.activeElement) {
        if (!tip.hidden) update();
      } else hide();
    },
    true,
  );
  window.addEventListener("resize", () => {
    if (!tip.hidden) update();
  });
})();
