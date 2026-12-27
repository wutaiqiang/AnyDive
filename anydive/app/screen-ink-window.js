const { stroke, validScene, timeline } = require("./screen-ink");
const { artwork } = require("./ink-art");
const {
  safeArea,
  letteringRegion,
  inkBox,
  relativePositions,
  drawingRegion,
  batchRegions,
  fitPaths,
  occupied,
  intersect,
} = require("./ink-layout");

// Display-only transactions, not desktop input. A renderer-ready ACK reveals
// the window; a separate completion ACK proves the stroke sequence finished.
class ScreenInkWindow {
  constructor({
    createWindow,
    display,
    report = () => {},
    lifetime = () => 0,
    diagnose = () => {},
    captureVisible = () => false,
    now = Date.now,
  }) {
    Object.assign(this, {
      createWindow,
      display,
      report,
      lifetime,
      diagnose,
      captureVisible,
      now,
    });
    this.waiters = new Map();
    this.queue = [];
    this.report = (result, token, detail) => {
      if (detail === undefined) report(result, token);
      else report(result, token, detail);
      if (["drawn", "cleared", "stopped", "failed"].includes(result)) {
        const waiter = this.waiters.get(token);
        if (waiter) {
          this.waiters.delete(token);
          waiter({ result, detail });
        }
      }
    };
    this.revision = 0;
    this.sequence = 0;
    this.groupSequence = 0;
    this.strokes = [];
    this.expiries = new Map();
    this.pieceMetadata = new Map();
    this.recentPieces = new Map();
  }
  refreshCaptureProtection() {
    if (this.window && !this.window.isDestroyed())
      this.window.setContentProtection(!this.captureVisible());
  }
  snapshot({ history = false, scope = "desktop" } = {}) {
    const display = this.display();
    const key = JSON.stringify([
      display.id,
      display.bounds,
      display.scaleFactor,
    ]);
    const pieces = new Map();
    const geometry = new Map();
    for (const s of this.displayKey === key ? this.strokes : []) {
      if (this.expiries.get(s.group)?.fading) continue;
      const id = s.pieceId || `${s.group}:${s.artKind || s.shape}`;
      if (!pieces.has(id))
        pieces.set(id, {
          id,
          ...(this.pieceMetadata.get(id) || {}),
          kind: s.artKind || s.shape,
          complete: s.group !== this.pendingGroup,
        });
      if (!geometry.has(id)) geometry.set(id, []);
      geometry.get(id).push(s);
    }
    for (const [id, piece] of pieces) {
      const box = inkBox(geometry.get(id), display.bounds);
      if (box)
        piece.bounds = Object.fromEntries(
          Object.entries(box).map(([k, v]) => [k, Math.round(v)]),
        );
    }
    return {
      revision: this.revision,
      drawing: !!this.pendingGroup,
      coordinateSpace: "display-local-logical",
      display: {
        id: display.id,
        width: display.bounds.width,
        height: display.bounds.height,
      },
      pieces: [...pieces.values()],
      ...(history && {
        recent: [...this.recentPieces.values()]
          .filter(
            (p) =>
              p.display === key &&
              p.scope === scope &&
              this.now() - p.at >= 0 &&
              this.now() - p.at <= 120000,
          )
          .slice(-12)
          .map((p) => ({
            kind: p.kind,
            ...(p.text && { text: p.text }),
            ...(p.label && { label: p.label }),
            bounds: p.bounds,
            completedAt: p.at,
            visible: pieces.has(p.id),
            referenceOnly: true,
          })),
      }),
    };
  }
  ensureWindow(bounds) {
    if (this.window && !this.window.isDestroyed()) return;
    const window = this.createWindow(bounds);
    this.window = window;
    this.ready = false;
    window.setIgnoreMouseEvents(true);
    window.setContentProtection(!this.captureVisible());
    window.webContents.once("did-finish-load", () => {
      if (window !== this.window || window.isDestroyed()) return;
      this.ready = true;
      if (this.strokes.length) this.publish();
    });
    window.webContents.once("render-process-gone", () => this.fail(window));
    window.webContents.once("did-fail-load", () => this.fail(window));
  }
  prepare() {
    // No capture, model call, visible window or revision/goal change.
    try {
      this.ensureWindow(this.display().bounds);
    } catch {
      /* Cold fallback on demand. */
    }
  }
  applyAndWait(request, token, signal, valid) {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.waiters.delete(token);
        reject(signal.reason);
      };
      this.waiters.set(token, (receipt) => {
        signal?.removeEventListener("abort", abort);
        resolve(receipt);
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        this.apply(request, token, { signal, valid });
      } catch (error) {
        this.waiters.delete(token);
        signal?.removeEventListener("abort", abort);
        reject(error);
      }
    });
  }
  apply(
    request,
    token,
    { signal, valid = () => true, fromQueue = false } = {},
  ) {
    signal?.throwIfAborted();
    if (!valid()) throw new DOMException("Drawing superseded", "AbortError");
    if (
      !["draw", "art", "batch", "paths", "clear", "undo", "stop"].includes(
        request?.action,
      )
    )
      throw Error("Unsupported screen annotation.");
    if (request.action === "clear") {
      if (request.kind) {
        this.cancelPending();
        this.removeStrokes((s) => s.artKind === request.kind);
        for (const [id, piece] of this.recentPieces)
          if (piece.kind === request.kind) this.recentPieces.delete(id);
      } else this.clear();
      this.report("cleared", token);
      this.event("completed", "clear");
      return;
    }
    if (request.action === "stop") {
      this.cancelPending();
      this.report("stopped", token);
      return;
    }
    const display = this.display();
    const key = JSON.stringify([
      display.id,
      display.bounds,
      display.scaleFactor,
    ]);
    const bounds = { ...display.bounds };
    // Committed animations survive additive turns. Only explicit edits or a
    // source/display change supersede them; a queued request owns no pixels.
    const deferred =
      !!this.pendingGroup &&
      !request.replace &&
      ["draw", "art", "batch", "paths"].includes(request.action) &&
      key === this.displayKey &&
      token?.scope === this.token?.scope;
    const replacement = request.replace;
    if (
      replacement &&
      (replacement.revision !== this.revision ||
        this.displayKey !== key ||
        request.action !== "art" ||
        request.kind !== "letters" ||
        !this.snapshot().pieces.some(
          (p) => p.id === replacement.id && p.kind === "letters",
        ))
    )
      throw Error(
        "The lettering changed. Please request the correction again.",
      );
    let base = this.displayKey === key ? this.strokes : [];
    const interrupted = !!this.pendingGroup;
    // Only explicit cancellation/replacement or a changed display/scope can
    // supersede an unfinished transaction. Never fast-forward its old strokes.
    if (this.pendingGroup && !deferred)
      base = base.filter((s) => s.group !== this.pendingGroup);
    if (replacement) base = base.filter((s) => s.pieceId !== replacement.id);
    let additions = [],
      group = this.groupSequence + 1;
    const metadata = new Map();
    const markPiece = (strokes, item, index = 0) => {
      const pieceId = `${group}:${index}`;
      metadata.set(pieceId, {
        ...(item.kind === "letters" && { text: item.text }),
        ...(item.label && { label: item.label.slice(0, 80) }),
      });
      return strokes.map((s) => ({ ...s, pieceId }));
    };
    if (request.action === "undo") {
      if (!interrupted)
        base = base.filter((s) => s.group !== base.at(-1)?.group);
    } else if (request.action === "draw") {
      additions = markPiece(
        [stroke(request, this.sequence + 1, bounds)],
        request,
      );
    } else if (request.action === "art") {
      additions = markPiece(
        this.artStrokes(request, bounds, base, safeArea(display)),
        request,
      );
    } else if (request.action === "batch") {
      if (
        !Array.isArray(request.requests) ||
        request.requests.length < 2 ||
        request.requests.length > 4 ||
        request.requests.some(
          (r) => !r || !["art", "draw", "paths"].includes(r.action),
        )
      )
        throw Error("Unsupported screen annotation.");
      const reserved = batchRegions(
        request.requests,
        bounds,
        base,
        safeArea(display),
      );
      for (const [index, original] of request.requests.entries()) {
        const item = original.anchor?.startsWith("request:")
          ? {
              ...original,
              anchor: `${group}:${Number(original.anchor.slice(8))}`,
            }
          : original;
        const reserveCaption =
          item.kind === "tree" &&
          !item.position &&
          request.requests
            .slice(index + 1)
            .some(
              (r) =>
                r.kind === "letters" &&
                (!r.position || r.position === "auto-tree"),
            );
        const strokes =
          item.action === "paths"
            ? this.pathStrokes(
                item,
                bounds,
                [...base, ...additions],
                safeArea(display),
                reserved.get(index),
              )
            : item.action === "art"
              ? this.artStrokes(
                  item,
                  bounds,
                  [...base, ...additions],
                  safeArea(display),
                  reserveCaption,
                  reserved.get(index),
                )
              : [stroke(item, this.sequence + additions.length + 1, bounds)];
        additions.push(...markPiece(strokes, item, index));
      }
    } else {
      if (
        !Array.isArray(request.strokes) ||
        !request.strokes.length ||
        request.strokes.length > 256
      )
        throw Error("Unsupported screen annotation.");
      additions = markPiece(
        this.pathStrokes(request, bounds, base, safeArea(display)),
        request,
      );
    }
    // Validate before copying nested arrays or changing the existing scene.
    additions = additions.map((s, i) => ({
      shape: s?.shape,
      color: s?.color,
      width: s?.width,
      durationMs: s?.durationMs,
      ...(s?.artKind && { artKind: s.artKind }),
      ...(s?.pieceId && { pieceId: s.pieceId }),
      ...(s?.effect && { effect: s.effect }),
      ...(s?.shape === "path" ? { path: s.path } : { points: s?.points }),
      id: this.sequence + i + 1,
      group,
    }));
    const next = [...base, ...additions],
      play = additions.map((s) => s.id);
    if (
      !validScene({
        ...bounds,
        revision: this.revision + 1,
        strokes: next,
        play,
      })
    )
      throw Error("Screen annotation limit reached. Clear some marks first.");
    if (deferred) {
      this.pruneQueue();
      if (this.queue.length >= 4)
        throw Error(
          "Screen drawing queue is full. Wait or stop drawing first.",
        );
      const row = {
        request: structuredClone(request),
        token,
        signal,
        valid,
        key,
      };
      row.abort = () => this.dropQueued(row);
      this.queue.push(row);
      signal?.addEventListener("abort", row.abort, { once: true });
      this.event("queued", request.action);
      return;
    }
    // Validation precedes cancellation: a malformed replacement must not
    // erase accepted drawings or their admitted queue.
    if (!fromQueue) this.cancelQueue();
    if (this.displayKey !== key && this.window && !this.window.isDestroyed())
      this.window.hide();
    if (this.displayKey !== key) this.recentPieces.clear();
    if (replacement) this.recentPieces.delete(replacement.id);
    if (request.action === "undo") {
      const live = new Set(next.map((s) => s.pieceId));
      for (const s of this.strokes)
        if (!live.has(s.pieceId)) this.recentPieces.delete(s.pieceId);
    }
    if (this.pendingGroup) this.report("failed", this.token);
    this.displayKey = key;
    this.bounds = bounds;
    this.groupSequence = group;
    this.sequence += additions.length;
    this.strokes = next.map((s) => ({
      ...s,
      ...(s.path && { path: s.path.map((c) => [...c]) }),
      ...(s.points && { points: [...s.points] }),
    }));
    for (const [id, value] of metadata) this.pieceMetadata.set(id, value);
    this.pendingGroup = additions.length ? group : null;
    const requests = request.action === "batch" ? request.requests : [request];
    this.relatedGroups = requests.some(
      (r) =>
        r.kind === "letters" &&
        (!r.position ||
          ["auto-tree", "above-tree", "below-tree"].includes(r.position)),
    )
      ? [
          ...new Set(
            base
              .filter(
                (s) =>
                  s.artKind === "tree" && !this.expiries.get(s.group)?.fading,
              )
              .map((s) => s.group),
          ),
        ]
      : [];
    // Generic relative lettering shares the anchor's visibility lease too;
    // not just Christmas trees. Never extend an already-fading anchor.
    for (const item of requests)
      if (item.anchor && relativePositions.includes(item.position)) {
        for (const s of base)
          if (
            s.pieceId === item.anchor &&
            !this.expiries.get(s.group)?.fading &&
            !this.relatedGroups.includes(s.group)
          )
            this.relatedGroups.push(s.group);
      }
    this.play = play;
    this.startedAt = performance.now();
    this.pendingLifetime = Math.max(0, Math.min(30000, this.lifetime() || 0));
    this.syncExpiries();
    this.revision++;
    this.token = token;
    this.acknowledged = -1;
    this.completed = -1;
    this.event("started", request.action);
    clearTimeout(this.timer);
    if (!this.strokes.length) {
      this.publish();
      if (this.window && !this.window.isDestroyed()) this.window.hide();
      this.report("cleared", token);
      return;
    }
    this.deadline(3000);
    try {
      this.ensureWindow(bounds);
      this.window.setBounds(bounds);
      this.publish();
    } catch (error) {
      this.fail();
      throw error;
    }
  }
  artStrokes(
    request,
    bounds,
    base,
    area = safeArea({ bounds }),
    reserveCaption = false,
    reserved,
  ) {
    let region = reserved;
    const visible = base.filter((s) => !this.expiries.get(s.group)?.fading);
    if (request.kind === "letters") {
      region = letteringRegion(request, bounds, visible, area);
    } else if (reserved) {
      // A batch reserves space for every object before producing any strokes.
    } else if (reserveCaption && !visible.length) {
      region = {
        x: area.x + area.width * 0.1,
        y: area.y,
        width: area.width * 0.8,
        // Preserve the original tree scale. A short caption fits on one
        // line below it; it must not dictate a miniature tree.
        height: Math.min(
          bounds.height * 0.76,
          area.height - Math.max(80, area.height * 0.14),
        ),
      };
    } else if (
      relativePositions.includes(request.position) ||
      visible.length ||
      (request.position &&
        !(request.kind === "tree" && request.position === "center"))
    ) {
      region = drawingRegion(request, bounds, visible, area);
    }
    return artwork({ ...request, region }, bounds);
  }
  pathStrokes(request, bounds, base, area, reserved) {
    const visible = base.filter((s) => !this.expiries.get(s.group)?.fading);
    const box = inkBox(request.strokes, bounds);
    const collides =
      box && occupied(visible, bounds).some((b) => intersect(b, box));
    const region =
      reserved ||
      ((request.position || collides) &&
        drawingRegion(request, bounds, visible, area));
    return region ? fitPaths(request.strokes, bounds, region) : request.strokes;
  }
  fail(window = this.window) {
    if (window !== this.window) return;
    const token = this.token;
    const pending = !!this.pendingGroup;
    // Do not send cleanup IPC into a dead/hung renderer. A later request
    // creates a fresh window instead of timing out against the same one.
    this.window = null;
    this.ready = false;
    this.clear();
    if (window && !window.isDestroyed()) window.destroy();
    if (token !== undefined && !pending) this.report("failed", token);
    this.event("failed");
  }
  deadline(ms) {
    clearTimeout(this.timer);
    const revision = this.revision;
    this.timer = setTimeout(() => {
      if (revision !== this.revision || this.completed === revision) return;
      this.fail();
    }, ms);
    this.timer.unref?.();
  }
  publish() {
    if (!this.window || this.window.isDestroyed() || !this.ready) return;
    try {
      this.window.webContents.send("ink", {
        revision: this.revision,
        width: this.bounds.width,
        height: this.bounds.height,
        strokes: this.strokes,
        play: this.play || [],
        fading: [...this.expiries]
          .filter(([, e]) => e.fading)
          .map(([group]) => group),
      });
    } catch {
      this.fail();
    }
  }
  matches(event, value) {
    const window = this.window;
    return (
      window &&
      !window.isDestroyed() &&
      this.ready &&
      event.sender === window.webContents &&
      event.senderFrame === window.webContents.mainFrame &&
      value?.revision === this.revision &&
      value?.count === this.strokes.length &&
      value?.width === this.bounds.width &&
      value?.height === this.bounds.height
    );
  }
  accept(event, value) {
    if (
      !this.matches(event, value) ||
      this.acknowledged === this.revision ||
      !this.strokes.length
    )
      return false;
    this.acknowledged = this.revision;
    try {
      this.window.showInactive();
      this.deadline(
        (timeline(this.strokes, this.play).at(-1)?.end || 0) + 3000,
      );
      this.window.webContents.send("inkPlay", { revision: this.revision });
    } catch {
      this.fail();
      return false;
    }
    this.report("drawing", this.token);
    this.event("ready");
    return true;
  }
  finish(event, value) {
    if (
      !this.matches(event, value) ||
      this.acknowledged !== this.revision ||
      this.completed === this.revision
    )
      return false;
    clearTimeout(this.timer);
    const group = this.pendingGroup;
    this.completed = this.revision;
    this.pendingGroup = null;
    this.play = [];
    // The scene and the completion receipt share ids, labels and measured
    // bounds. Historical geometry survives fade, but is never a live anchor.
    const completedPieces = this.snapshot().pieces.filter((p) =>
      this.strokes.some((s) => s.group === group && s.pieceId === p.id),
    );
    if (this.token?.owner)
      for (const piece of completedPieces)
        this.recentPieces.set(piece.id, {
          ...piece,
          at: this.now(),
          display: this.displayKey,
          scope: this.token.scope || "desktop",
        });
    while (this.recentPieces.size > 12)
      this.recentPieces.delete(this.recentPieces.keys().next().value);
    this.report("drawn", this.token, {
      pieces: completedPieces,
      coordinateSpace: "display-local-logical",
      display: {
        id: this.display().id,
        width: this.bounds.width,
        height: this.bounds.height,
      },
      revision: this.revision,
    });
    this.event("completed");
    for (const anchor of [group, ...(this.relatedGroups || [])].filter(
      Boolean,
    )) {
      const previous = this.expiries.get(anchor);
      clearTimeout(previous?.timer);
      clearTimeout(previous?.fadeTimer);
      this.expiries.delete(anchor);
      if (!this.pendingLifetime) continue;
      const entry = {};
      this.expiries.set(anchor, entry);
      entry.timer = setTimeout(() => {
        if (this.expiries.get(anchor) !== entry) return;
        entry.due = true;
        this.flushExpiries();
      }, this.pendingLifetime);
      entry.timer.unref?.();
    }
    this.relatedGroups = [];
    this.drainQueue();
    this.flushExpiries();
    return true;
  }
  event(state, action) {
    this.diagnose({
      state,
      ...(action && { action }),
      count: this.strokes.length,
      inkRevision: this.revision,
      stage: "renderer",
      surface: "screen",
      ...(["ready", "completed"].includes(state) &&
        this.startedAt !== undefined && {
          durationMs: Math.round(performance.now() - this.startedAt),
        }),
    });
  }
  syncExpiries() {
    const livePieces = new Set(this.strokes.map((s) => s.pieceId));
    for (const id of this.pieceMetadata.keys())
      if (!livePieces.has(id)) this.pieceMetadata.delete(id);
    const groups = new Set(this.strokes.map((s) => s.group));
    for (const [group, e] of this.expiries)
      if (!groups.has(group)) {
        clearTimeout(e.timer);
        clearTimeout(e.fadeTimer);
        this.expiries.delete(group);
      }
  }
  dropQueued(row) {
    const index = this.queue.indexOf(row);
    if (index < 0) return;
    this.queue.splice(index, 1);
    row.signal?.removeEventListener("abort", row.abort);
    this.report("failed", row.token);
  }
  cancelQueue() {
    for (const row of [...this.queue]) this.dropQueued(row);
  }
  pruneQueue() {
    for (const row of [...this.queue])
      if (row.signal?.aborted || !row.valid()) this.dropQueued(row);
  }
  drainQueue() {
    this.pruneQueue();
    while (!this.pendingGroup && this.queue.length) {
      const row = this.queue.shift();
      row.signal?.removeEventListener("abort", row.abort);
      const display = this.display();
      const key = JSON.stringify([
        display.id,
        display.bounds,
        display.scaleFactor,
      ]);
      if (key !== row.key || row.signal?.aborted || !row.valid()) {
        this.report("failed", row.token);
        continue;
      }
      try {
        this.apply(row.request, row.token, { ...row, fromQueue: true });
      } catch {
        this.report("failed", row.token);
      }
    }
  }
  removeGroups(groups, options) {
    if (!groups.size) return;
    this.removeStrokes((s) => groups.has(s.group), options);
  }
  removeStrokes(matches, { expired = false } = {}) {
    const next = this.strokes.filter((s) => !matches(s));
    if (next.length === this.strokes.length) return;
    if (!expired)
      for (const s of this.strokes)
        if (matches(s)) this.recentPieces.delete(s.pieceId);
    this.strokes = next;
    this.syncExpiries();
    this.play = [];
    this.revision++;
    this.acknowledged = this.completed = this.revision;
    this.publish();
    if (!this.strokes.length && this.window && !this.window.isDestroyed())
      this.window.hide();
  }
  flushExpiries() {
    // Never restart another group's in-flight strokes to remove an older one.
    if (this.pendingGroup) return;
    const remove = new Set();
    for (const [group, entry] of this.expiries) {
      if (entry.finished) {
        remove.add(group);
        continue;
      }
      if (!entry.due || entry.fading) continue;
      entry.fading = true;
      try {
        this.window?.webContents.send("inkFade", {
          revision: this.revision,
          groups: [group],
        });
      } catch {
        this.fail();
        return;
      }
      entry.fadeTimer = setTimeout(() => {
        if (this.expiries.get(group) !== entry) return;
        entry.finished = true;
        this.flushExpiries();
      }, 450);
      entry.fadeTimer.unref?.();
    }
    if (remove.size) {
      this.removeGroups(remove, { expired: true });
      this.event("removed");
    }
  }
  cancelPending() {
    this.cancelQueue();
    if (!this.pendingGroup) return false;
    this.report("failed", this.token);
    this.strokes = this.strokes.filter((s) => s.group !== this.pendingGroup);
    this.pendingGroup = null;
    this.play = [];
    clearTimeout(this.timer);
    this.revision++;
    this.token = undefined;
    // No animated work survives this revision. Late ready/finish ACKs are inert.
    this.acknowledged = this.completed = this.revision;
    this.publish();
    this.syncExpiries();
    this.flushExpiries();
    this.event("cancelled");
    if (!this.strokes.length && this.window && !this.window.isDestroyed())
      this.window.hide();
    return true;
  }
  clear() {
    this.cancelQueue();
    if (this.pendingGroup) this.report("failed", this.token);
    clearTimeout(this.timer);
    this.revision++;
    this.strokes = [];
    this.recentPieces.clear();
    this.play = [];
    this.pendingGroup = null;
    this.syncExpiries();
    this.token = undefined;
    this.acknowledged = this.completed = this.revision;
    if (this.window && !this.window.isDestroyed()) {
      this.window.hide();
      this.publish();
    }
  }
  close() {
    this.clear();
    const window = this.window;
    this.window = null;
    if (window && !window.isDestroyed()) window.destroy();
  }
}
module.exports = { ScreenInkWindow };
