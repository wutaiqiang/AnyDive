(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.InputHistory = api;
})(globalThis, () => {
  // Renderer-session recall only: no new plaintext store, model context or
  // executable queue. Browsing can never submit a command or start audio.
  class History {
    constructor() {
      this.rows = [];
      this.characters = 0;
      this.reset();
    }
    reset() {
      this.browsing = null;
      this.index = 0;
      this.draft = "";
    }
    record(text) {
      if (
        typeof text !== "string" ||
        !text.trim() ||
        text.length > 100000 ||
        this.rows.at(-1) === text
      )
        return;
      this.rows.push(text);
      this.characters += text.length;
      while (this.rows.length > 100 || this.characters > 100000)
        this.characters -= this.rows.shift().length;
      // Do not move a user's history cursor/draft when ASR finishes in the
      // background. New entries become visible on the next browsing pass.
    }
    caption(data) {
      // Status notices and system-audio captions are not user messages.
      if (data?.final === true && data.source === "microphone")
        this.record(data.text);
    }
    move(direction, current) {
      if (!this.browsing) {
        if (direction !== -1 || !this.rows.length) return;
        this.browsing = this.rows.slice();
        this.index = this.browsing.length;
        this.draft = current;
      } else {
        // Editing a recalled entry is local to this browsing pass; it must
        // neither rewrite the original message nor discard the initial draft.
        this.browsing[this.index] = current;
      }
      this.index = Math.max(
        0,
        Math.min(this.browsing.length, this.index + direction),
      );
      if (this.index === this.browsing.length) {
        const draft = this.draft;
        this.reset();
        return draft;
      }
      return this.browsing[this.index];
    }
  }
  function bind({ fields, history, refresh, enabled = () => true }) {
    for (const field of fields) {
      let composing = false;
      field.addEventListener("compositionstart", () => (composing = true));
      field.addEventListener("compositionend", () => (composing = false));
      field.addEventListener("keydown", (event) => {
        if (
          !["ArrowUp", "ArrowDown"].includes(event.key) ||
          event.defaultPrevented ||
          composing ||
          event.isComposing ||
          event.keyCode === 229 ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !enabled()
        )
          return;
        const value = history.move(
          event.key === "ArrowUp" ? -1 : 1,
          field.value,
        );
        if (value === undefined) return;
        event.preventDefault();
        for (const input of fields) input.value = value;
        field.setSelectionRange?.(value.length, value.length);
        refresh();
      });
    }
  }
  return { History, bind };
});
