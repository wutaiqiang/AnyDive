// Keep the original buttons/handlers. The macOS command bar has a scrollable
// control strip; the text field and its submit/microphone button stay fixed.
(() => {
  let mounted;
  globalThis.CommandToolbar = {
    mount(command, translate) {
      if (mounted) {
        mounted.label(translate);
        return mounted.scroll;
      }
      const group = document.createElement("div");
      group.id = "commandTools";
      group.setAttribute("role", "group");
      const scroll = document.createElement("div");
      scroll.id = "commandToolsScroll";
      const previous = document.createElement("button");
      const next = document.createElement("button");
      for (const [button, id, arrow] of [
        [previous, "commandToolsPrevious", "‹"],
        [next, "commandToolsNext", "›"],
      ]) {
        button.id = id;
        button.type = "button";
        button.className = "toolbarScroll";
        button.textContent = arrow;
        button.hidden = true;
        button.setAttribute("aria-controls", scroll.id);
      }
      command.insertBefore(group, document.getElementById("callButton"));
      group.append(previous, scroll, next);
      for (const id of [
        "callButton",
        "vision",
        "captionTranslate",
        "modeBadge",
        "gameButton",
        "replyAudio",
        "taskStatus",
        "gear",
        "pinPanel",
        "stop",
        "quit",
      ])
        scroll.append(document.getElementById(id));
      const update = () => {
        // Including arrow width in the fit test avoids a show/hide feedback
        // loop when the strip is right on the overflow threshold.
        const overflow = scroll.scrollWidth > group.clientWidth + 1;
        previous.hidden = next.hidden = !overflow;
        const max = scroll.scrollWidth - scroll.clientWidth;
        previous.disabled = scroll.scrollLeft <= 1;
        next.disabled = scroll.scrollLeft >= max - 1;
      };
      const move = (amount) => {
        scroll.scrollLeft += amount;
        update();
      };
      previous.onclick = () => move(-Math.max(80, scroll.clientWidth * 0.75));
      next.onclick = () => move(Math.max(80, scroll.clientWidth * 0.75));
      scroll.addEventListener("scroll", update);
      scroll.addEventListener(
        "wheel",
        (event) => {
          if (event.ctrlKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY))
            return;
          const before = scroll.scrollLeft;
          move(
            event.deltaY *
              (event.deltaMode === 1
                ? 16
                : event.deltaMode === 2
                  ? scroll.clientWidth
                  : 1),
          );
          if (scroll.scrollLeft !== before) event.preventDefault();
        },
        { passive: false },
      );
      scroll.addEventListener("focusin", (event) => {
        // Native keyboard focus reveals offscreen controls without scrolling
        // the surrounding settings/call panel or moving the native window.
        const box = event.target.getBoundingClientRect();
        const port = scroll.getBoundingClientRect();
        if (box.left < port.left) move(box.left - port.left - 4);
        else if (box.right > port.right) move(box.right - port.right + 4);
      });
      new ResizeObserver(update).observe(group);
      new MutationObserver(update).observe(scroll, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["hidden", "class"],
      });
      mounted = {
        scroll,
        label(tr) {
          group.setAttribute(
            "aria-label",
            tr("Command controls · Scroll horizontally"),
          );
          previous.title = tr("Previous controls · Scroll left");
          next.title = tr("More controls · Scroll right");
          for (const button of [previous, next])
            button.setAttribute("aria-label", button.title);
        },
      };
      mounted.label(translate);
      update();
      return scroll;
    },
  };
})();
