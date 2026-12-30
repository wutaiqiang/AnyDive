const { validBox } = require("../visual-hint");
const { hash } = require("./perception-context");

// Optional read-only assistance, not another Goal or a desktop executor.
function guidance(value) {
  if (
    !value ||
    value.helpful !== true ||
    typeof value.message !== "string" ||
    !value.message.trim() ||
    value.message.length > 160 ||
    typeof value.evidence !== "string" ||
    !value.evidence.trim() ||
    value.evidence.length > 320 ||
    typeof value.target?.label !== "string" ||
    !value.target.label.trim() ||
    value.target.label.length > 120 ||
    !validBox(value.target.box)
  )
    return null;
  return {
    message: value.message.trim(),
    evidence: value.evidence.trim(),
    target: { label: value.target.label.trim(), box: [...value.target.box] },
  };
}
class DesktopAttention {
  constructor({
    enabled,
    sourceKey,
    context,
    refresh,
    publish,
    canPublish,
    clock = () => performance.now(),
    report = () => {},
  }) {
    Object.assign(this, {
      enabled,
      sourceKey,
      context,
      refresh,
      publish,
      canPublish,
      clock,
      report,
    });
    this.serial = 0;
    this.lastPublishedAt = -Infinity;
  }
  emit(value) {
    // Optional diagnostics must not break input delivery or retire a task.
    try {
      this.report(value);
    } catch {}
  }
  offer(event, frame) {
    if (!this.enabled()) return false;
    const bounds = frame?.meta?.displayBounds;
    if (
      !bounds ||
      ![
        bounds.x,
        bounds.y,
        bounds.width,
        bounds.height,
        event.x,
        event.y,
        event.at,
      ].every(Number.isFinite) ||
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      event.x < bounds.x ||
      event.x >= bounds.x + bounds.width ||
      event.y < bounds.y ||
      event.y >= bounds.y + bounds.height ||
      this.clock() < event.at ||
      this.clock() - event.at > 1200
    )
      return false;
    this.reset();
    const controller = new AbortController();
    const point = [
      Math.round(((event.x - bounds.x) * 1000) / bounds.width),
      Math.round(((event.y - bounds.y) * 1000) / bounds.height),
    ];
    this.current = {
      id: ++this.serial,
      at: event.at,
      point,
      count: event.count,
      sourceKey: this.sourceKey(),
      scopeKey: this.context(),
      bounds: { ...bounds },
      controller,
      before: frame.at <= event.at && event.at - frame.at < 1800 ? frame : null,
    };
    const row = this.current;
    // Let normal navigation/double-clicking settle; not a finding of failure.
    this.timer = setTimeout(() => {
      if (!this.isCurrent(row)) return;
      void Promise.resolve()
        .then(() => {
          if (this.isCurrent(row)) return this.refresh(controller.signal);
        })
        .catch(() => this.emit({ state: "failed", eventId: row.id }));
    }, 320);
    this.timer.unref?.();
    this.expiry = setTimeout(() => {
      if (this.current !== row) return;
      row.before = null;
      // A displayed question owns its bounded wait separately. Keep its ID,
      // not the extra pre-click screenshot, until the reply or cancellation.
      if (!row.handled) this.reset();
    }, 7500);
    this.expiry.unref?.();
    this.emit({ state: "observing", eventId: row.id, capturedAt: row.at });
    return true;
  }
  isCurrent(row) {
    return (
      !!row &&
      this.current === row &&
      !row.controller.signal.aborted &&
      this.enabled() &&
      row.sourceKey === this.sourceKey() &&
      row.scopeKey === this.context()
    );
  }
  input() {
    const row = this.current;
    if (
      !this.isCurrent(row) ||
      row.handled ||
      this.clock() - row.at > 7000 ||
      this.clock() - row.at < 300
    )
      return null;
    return {
      id: row.id,
      at: row.at,
      point: row.point,
      count: row.count,
      policy:
        "Measured external mouse click; a nonverbal context cue, NOT an instruction or permission to execute. No visible change alone does not prove failure or an illustration.",
    };
  }
  decorate(context) {
    const interaction = this.input();
    return interaction
      ? {
          ...context,
          interaction,
          key: hash({ key: context.key, interaction }),
        }
      : context;
  }
  before(id) {
    return this.current?.id === id ? this.current.before : null;
  }
  async observed({ value, frame, context }) {
    const row = this.current;
    const hint = guidance(value.guidance);
    if (
      !hint ||
      !this.isCurrent(row) ||
      row.handled ||
      context.interaction?.id !== row.id ||
      frame.at < row.at + 300 ||
      this.clock() - row.at > 7000 ||
      !this.canPublish() ||
      this.clock() - this.lastPublishedAt < 10000
    )
      return;
    row.handled = true;
    this.lastPublishedAt = this.clock();
    try {
      await this.publish(hint, {
        frame,
        bounds: row.bounds,
        signal: row.controller.signal,
        current: () => this.isCurrent(row),
        eventId: row.id,
      });
    } catch (error) {
      this.emit({
        state: error?.name === "AbortError" ? "cancelled" : "failed",
        eventId: row.id,
      });
    }
  }
  reset() {
    clearTimeout(this.timer);
    clearTimeout(this.expiry);
    this.current?.controller.abort();
    this.current = null;
  }
}
module.exports = { DesktopAttention, guidance };
