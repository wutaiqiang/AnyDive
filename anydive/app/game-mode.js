const path = require("node:path");
const {
  MotionSession,
  mapping,
  rectangle,
  sameTarget,
  MAX_AGE_MS,
  keys,
} = require("./game-motion");
const { setTimeout: delay } = require("node:timers/promises");
const { GestureLane } = require("./gesture-vlm");
const { GameDialogue, signature } = require("./game-dialogue");
let sessionSequence = 0;

// The UI owns camera permissions; this controller owns the exclusive input
// lease. The native worker cannot inject events. Neither lane queues frames.
class GameMode {
  constructor({
    worker,
    resourcesPath,
    now = () => performance.now(),
    driver,
    cursor,
    trusted,
    route,
    state,
    sample,
    select,
    overlay,
    focus,
    blockedPoint = () => false,
    report = () => {},
  }) {
    Object.assign(this, {
      now,
      driver,
      cursor,
      trusted,
      route,
      state,
      sample,
      select,
      overlay,
      focus,
      blockedPoint,
      report,
    });
    this.epoch = 1;
    this.sessionId = ++sessionSequence;
    this.serial = 0;
    this.dialogue = new GameDialogue({ route });
    this.phase = "loading";
    this.session = new MotionSession({
      now,
      emit: (effect) => this.effect(effect),
    });
    this.worker =
      worker ||
      new (require("node:worker_threads").Worker)(
        path.join(__dirname, "game-tracking-worker.js"),
        { workerData: { resourcesPath } },
      );
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.ready.catch(() => {});
    this.bootTimer = setTimeout(() => this.fail("tracking-unavailable"), 4000);
    this.worker.on("message", (message) => this.receive(message));
    this.worker.on("error", () => this.fail("tracking-unavailable"));
    this.worker.on("exit", () => {
      if (!this.closed) this.fail("tracking-unavailable");
    });
    this.lane = new GestureLane({
      intervalMs: 120,
      maxAgeMs: 1000,
      clock: now,
      isCurrent: (context) =>
        !this.closed &&
        context?.epoch === this.epoch &&
        context?.route === this.routeKey() &&
        this.session.rule?.trigger !== "continuous",
      onResult: (tracked, context) => {
        this.gesture = {
          gesture: tracked.stable ? tracked.gesture : "none",
          at: this.lane.lastAt,
          route: context.route,
        };
      },
      onError: () => {
        this.gesture = null;
        if (this.session.phase === "active") this.pause("gesture-failed");
      },
    });
    this.timer = setInterval(() => this.tick(), 25);
    this.timer.unref?.();
    this.publish();
  }
  routeKey() {
    const r = this.route();
    return r ? JSON.stringify([r.host, r.base, r.model]) : "";
  }
  freshGesture() {
    return (
      !!this.gesture &&
      this.gesture.route === this.routeKey() &&
      this.now() - this.gesture.at <= 1200
    );
  }
  snapshot() {
    return {
      sessionId: this.sessionId,
      epoch: this.epoch,
      phase:
        this.phase === "ready"
          ? this.commandToken
            ? "commanding"
            : this.planning
              ? "planning"
              : this.arming
                ? "arming"
                : this.session.phase === "off"
                  ? "setup"
                  : this.session.phase
          : this.phase,
      reason: this.reason || this.session.reason || "",
      selected: !!this.region,
      point: this.session.point,
      held: this.session.held,
      latencyMs: this.latencyMs,
      gesture: this.gesture?.gesture || "none",
      rule: this.session.rule,
      consent: this.consent === true,
      conversation: this.conversation || "",
      proposal: this.proposal
        ? {
            id: this.proposal.id,
            summary: this.proposal.value.summary,
            operation: signature(this.proposal.value),
          }
        : null,
      bindings: [...this.dialogue.bindings].map(([name, command]) =>
        signature({ kind: "binding", name, command }),
      ),
      revision: this.session.revision,
      canActivate:
        this.session.phase === "preview" &&
        this.session.goodFrames >= 3 &&
        this.session.released &&
        !this.session.pressed &&
        this.now() - this.session.lastAt <= MAX_AGE_MS &&
        (this.session.rule?.trigger === "continuous" || this.freshGesture()),
    };
  }
  publish() {
    this.state(this.snapshot());
    if (!this.closed && this.region)
      this.overlay({
        ...this.snapshot(),
        region: this.region,
        target: this.target,
      });
  }
  invalidate() {
    this.dialogue.cancel();
    this.proposal = null;
    this.conversation = "";
    this.planning = null;
    this.epoch++;
    this.ticket = null;
    this.arming = null;
    this.commandToken = null;
    this.gesture = null;
    this.lane.reset();
  }
  pause(reason = "paused") {
    this.invalidate();
    try {
      this.session.pause(reason);
    } catch {
      reason = "release-failed";
    }
    this.reason = reason;
    this.report({ state: "paused", reason });
    this.publish();
  }
  fail(reason) {
    if (this.closed) return;
    this.rejectReady?.(
      Error("Local motion tracker unavailable. Build the updated macOS app."),
    );
    this.close(reason);
  }
  close(reason = "closed") {
    if (this.closed) return;
    this.closed = true;
    this.invalidate();
    this.dialogue.reset();
    clearTimeout(this.bootTimer);
    clearInterval(this.timer);
    this.rejectReady?.(Error("Air control closed."));
    this.probeReject?.(Error("Air control closed."));
    try {
      this.session.close();
    } catch {}
    this.phase = "off";
    this.reason = reason;
    this.worker.terminate()?.catch?.(() => {});
    this.overlay(null);
    this.report({ state: "ended", reason });
    this.publish();
  }
  async chooseTarget() {
    await this.ready;
    this.pause("select-target");
    this.dialogue.reset();
    this.phase = "selecting";
    this.region = null;
    this.overlay(null);
    this.publish();
    const epoch = this.epoch;
    await new Promise((resolve) => setTimeout(resolve, 3000));
    if (this.closed || epoch !== this.epoch) return;
    // Do not queue a target probe behind a stuck native frame.
    if (this.nativePending) throw Error("Motion tracker is busy. Try again.");
    const target = await this.probe();
    if (this.closed || epoch !== this.epoch) return;
    if (!target || target.pid === process.pid || !rectangle(target)) {
      this.phase = "ready";
      this.reason = "target-missing";
      this.publish();
      return;
    }
    this.target = target;
    this.select(target, epoch);
  }
  regionSelected(region, epoch) {
    if (
      this.closed ||
      epoch !== this.epoch ||
      this.phase !== "selecting" ||
      !rectangle(region)
    )
      return false;
    const t = this.target;
    if (
      !t ||
      region.x < t.x ||
      region.y < t.y ||
      region.x + region.width > t.x + t.width ||
      region.y + region.height > t.y + t.height
    )
      return false;
    this.region = { ...region };
    this.phase = "ready";
    this.reason = "";
    this.publish();
    return true;
  }
  configure(value) {
    if (this.closed || !this.region)
      throw Error("Select the target area first.");
    const rule = mapping(value);
    if (rule.trigger !== "continuous" && value.consent !== true)
      throw Error("Confirm camera-frame sharing for VLM gestures.");
    if (rule.trigger !== "continuous" && !this.route())
      throw Error("Configure a vision model before using VLM gestures.");
    this.invalidate();
    this.session.configure(rule, this.region);
    this.consent = value.consent === true;
    this.reason = "";
    this.publish();
  }
  preview() {
    this.invalidate();
    this.session.preview();
    this.reason = "";
    this.publish();
  }
  async consult(text) {
    if (this.closed || this.phase !== "ready" || !this.region)
      throw Error("Select the target area first.");
    this.pause("new-command");
    const epoch = this.epoch,
      route = this.routeKey();
    const current = () =>
      !this.closed && this.epoch === epoch && this.routeKey() === route;
    this.planning = { epoch };
    this.publish();
    try {
      const value = await this.dialogue.propose(text, this.session.rule);
      if (!current()) return null;
      this.conversation = value.summary;
      if (value.kind !== "question")
        this.proposal = {
          id: ++this.serial,
          epoch,
          route,
          until: this.now() + 30000,
          value,
        };
      return value;
    } catch (error) {
      if (current()) throw error;
      return null;
    } finally {
      if (this.planning?.epoch === epoch) {
        this.planning = null;
        this.publish();
      }
    }
  }
  takeProposal(id) {
    const p = this.proposal;
    if (
      this.closed ||
      !p ||
      p.id !== id ||
      p.epoch !== this.epoch ||
      p.route !== this.routeKey() ||
      this.now() > p.until
    )
      throw Error(
        "The game proposal expired. Please describe the operation again.",
      );
    this.pause("confirmed");
    return p.value;
  }
  // Text and admitted owner finals use the same exclusive lease as motion.
  // They revoke camera/VLM epochs first and never resume gestures implicitly.
  async executeCommand(value) {
    if (this.closed || this.phase !== "ready" || !this.region || !this.target)
      throw Error("Select the target area first.");
    if (!this.trusted()) throw Error("Accessibility permission is required.");
    if (
      !value ||
      !["move", "swipe", "click", "key"].includes(value.type) ||
      (value.type === "key" && !keys.has(value.key)) ||
      (["move", "swipe"].includes(value.type) &&
        (![value.dx, value.dy].every(Number.isFinite) ||
          Math.abs(value.dx) + Math.abs(value.dy) > 500))
    )
      throw Error("Unsupported game command.");
    this.pause("new-command");
    const token = (this.commandToken = { epoch: this.epoch });
    const current = () =>
      !this.closed && this.commandToken === token && token.epoch === this.epoch;
    const start = this.cursor();
    this.clicks = this.driver.clickCount?.();
    this.keyCount = this.driver.keyCount?.();
    this.expected = null;
    this.publish();
    const verifyTarget = async () => {
      const at = this.now();
      const target = await this.probe();
      if (!current()) return false;
      if (
        this.now() - at > MAX_AGE_MS ||
        (token.ready && this.now() > token.until)
      )
        throw Error("stale-frame");
      if (!sameTarget(this.target, target)) throw Error("target-changed");
      token.lastVerified = this.now();
      return true;
    };
    try {
      this.focus(this.target.pid);
      const deadline = this.now() + 1200;
      while (
        current() &&
        this.driver.active() !== this.target.pid &&
        this.now() < deadline
      )
        await delay(15);
      if (!current()) return false;
      if (this.driver.active() !== this.target.pid)
        throw Error("target-changed");
      if (this.nativePending) throw Error("Motion tracker is busy. Try again.");
      if (!(await verifyTarget())) return false;
      const blocked = this.guard();
      if (blocked) throw Error(blocked);
      token.ready = true;
      token.until = this.now() + 600;
      const r = this.region;
      const inside = (p) =>
        p.x >= r.x && p.y >= r.y && p.x < r.x + r.width && p.y < r.y + r.height;
      if (value.type === "key") this.effect({ type: "key", key: value.key });
      else if (value.type === "click") {
        if (!inside(start))
          throw Error(
            "Move the pointer inside the selected area before clicking.",
          );
        this.effect({ type: "click", point: start });
      } else {
        const from = inside(start)
          ? start
          : {
              x: r.x + Math.floor(r.width / 2),
              y: r.y + Math.floor(r.height / 2),
            };
        const to = {
          x: Math.max(r.x, Math.min(r.x + r.width - 1, from.x + value.dx)),
          y: Math.max(r.y, Math.min(r.y + r.height - 1, from.y + value.dy)),
        };
        if (value.type === "move")
          this.effect({ type: "move", point: to, dragging: false });
        else {
          this.effect({ type: "move", point: from, dragging: false });
          this.session.held = true;
          this.effect({ type: "down", point: from });
          for (let i = 1; i <= 10; i++) {
            await delay(16);
            if (!current()) return false;
            if (!(await verifyTarget())) return false;
            this.effect({
              type: "move",
              dragging: true,
              point: {
                x: Math.round(from.x + ((to.x - from.x) * i) / 10),
                y: Math.round(from.y + ((to.y - from.y) * i) / 10),
              },
            });
          }
        }
      }
      return true;
    } catch (error) {
      if (current())
        this.pause(
          [
            "physical-input",
            "target-changed",
            "controller-overlap",
            "stale-frame",
          ].includes(error.message)
            ? error.message
            : "input-failed",
        );
      throw error;
    } finally {
      if (current()) this.pause("command-complete");
    }
  }
  calibrate() {
    this.invalidate();
    this.session.calibrate();
    this.reason = "";
    this.publish();
  }
  activate() {
    if (!this.trusted()) throw Error("Accessibility permission is required.");
    const s = this.session;
    if (
      s.phase !== "preview" ||
      !s.point ||
      s.goodFrames < 3 ||
      !s.released ||
      s.pressed ||
      this.now() - s.lastAt > MAX_AGE_MS
    )
      throw Error("Preview one open hand before enabling input.");
    if (s.rule.trigger !== "continuous" && !this.freshGesture())
      throw Error("Wait for a fresh VLM gesture result.");
    this.arming = {
      epoch: this.epoch,
      since: this.now(),
      until: this.now() + 1200,
    };
    this.ticket = null;
    this.focus(this.target.pid);
    this.publish();
  }
  probe() {
    const id = ++this.serial;
    this.nativePending = { id, at: this.now(), probe: true };
    return new Promise((resolve, reject) => {
      this.probeResolve = resolve;
      this.probeReject = reject;
      this.worker.postMessage({ id, pid: this.driver.active() });
    });
  }
  guard() {
    if (!this.trusted() || this.driver.active() !== this.target?.pid)
      return "target-changed";
    if (
      this.driver.clickCount?.() !== this.clicks ||
      this.driver.keyCount?.() !== this.keyCount
    )
      return "physical-input";
    if (this.expected && this.now() - this.movedAt > 55) {
      const p = this.cursor();
      if (Math.hypot(p.x - this.expected.x, p.y - this.expected.y) > 60)
        return "physical-input";
    }
    return "";
  }
  effect(event) {
    // Releases always run, including after focus loss; never warp to an old
    // target on release, and never release buttons not held by this session.
    if (event.type === "up")
      return this.driver.mouseButton(this.cursor(), false);
    const blocked = this.guard();
    if (blocked) throw Error(blocked);
    if (event.point && this.blockedPoint(event.point))
      throw Error("controller-overlap");
    if (event.type === "move") {
      this.driver.move(event.point, event.dragging);
      this.expected = event.point;
      this.movedAt = this.now();
    } else if (event.type === "down")
      this.driver.mouseButton(event.point, true);
    else if (event.type === "click") this.driver.click(event.point, "left", 1);
    else if (event.type === "key") this.driver.press(event.key);
  }
  tick() {
    if (this.closed) return;
    if (
      this.proposal &&
      (this.now() > this.proposal.until ||
        this.proposal.route !== this.routeKey())
    )
      return this.pause("proposal-expired");
    if (this.nativePending && this.now() - this.nativePending.at > 2500)
      return this.fail("tracking-timeout");
    const previous = this.session.phase;
    try {
      this.session.tick();
      if (this.commandToken?.ready) {
        if (
          this.now() - this.commandToken.lastVerified > MAX_AGE_MS ||
          this.now() > this.commandToken.until
        )
          return this.pause("stale-frame");
        const blocked = this.guard();
        if (blocked) return this.pause(blocked);
      }
      if (this.session.phase === "active") {
        const blocked = this.guard();
        if (blocked) return this.pause(blocked);
        if (this.session.rule.trigger !== "continuous" && !this.freshGesture())
          return this.pause("gesture-stale");
      }
      if (this.arming && this.now() >= this.arming.until)
        return this.pause("target-changed");
      if (previous !== this.session.phase) {
        if (this.session.phase === "paused")
          return this.pause(this.session.reason);
        this.publish();
      }
      if (this.ticket && this.now() - this.ticket.at > MAX_AGE_MS)
        this.ticket = null;
      if (this.arming && this.driver.active() !== this.target.pid) return;
      if (
        this.phase === "ready" &&
        ["preview", "active", "calibrating"].includes(this.session.phase) &&
        !this.ticket &&
        !this.nativePending &&
        this.now() - (this.lastRequested ?? -Infinity) >= 33
      ) {
        this.lastRequested = this.now();
        this.ticket = { id: ++this.serial, at: this.now(), epoch: this.epoch };
        this.sample({
          id: this.ticket.id,
          epoch: this.epoch,
          sessionId: this.sessionId,
        });
      }
    } catch (error) {
      this.pause(
        ["physical-input", "target-changed", "controller-overlap"].includes(
          error.message,
        )
          ? error.message
          : "input-failed",
      );
    }
  }
  frame(id, epoch, image, sessionId) {
    const ticket = this.ticket;
    if (
      this.closed ||
      sessionId !== this.sessionId ||
      !ticket ||
      ticket.id !== id ||
      epoch !== this.epoch ||
      ticket.epoch !== epoch ||
      this.nativePending ||
      this.now() - ticket.at > MAX_AGE_MS
    )
      return false;
    if (
      typeof image !== "string" ||
      image.length > 700000 ||
      !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(image)
    )
      return false;
    this.nativePending = { ...ticket, image };
    this.worker.postMessage({ id, image, pid: this.driver.active() });
    return true;
  }
  receive(message) {
    if (this.closed) return;
    if (message.type === "unavailable")
      return this.fail("tracking-unavailable");
    if (message.type === "ready") {
      clearTimeout(this.bootTimer);
      this.phase = "ready";
      this.resolveReady();
      return this.publish();
    }
    const job = this.nativePending;
    if (!job || job.id !== message.id) return;
    this.nativePending = null;
    if (job.probe) {
      const resolve = this.probeResolve;
      this.probeResolve = this.probeReject = null;
      return resolve?.(message.target);
    }
    this.ticket = null;
    if (job.epoch !== this.epoch) return;
    if (this.arming && job.at < this.arming.since) return;
    if (message.error) return this.pause("tracking-failed");
    if (this.now() - job.at > MAX_AGE_MS) {
      if (this.session.phase === "active" || this.arming)
        this.pause("stale-frame");
      return;
    }
    if (
      (this.session.phase === "active" || this.arming) &&
      !sameTarget(this.target, message.target)
    )
      return this.pause("target-changed");
    this.latencyMs = Math.round(this.now() - job.at);
    const hands = Array.isArray(message.hands) ? message.hands : [];
    const gesture = this.freshGesture() ? this.gesture.gesture : "none";
    try {
      this.session.offer(
        { hands: hands.map((h) => ({ ...h, gesture })) },
        job.at,
      );
      if (this.session.phase === "paused")
        return this.pause(this.session.reason);
      if (!this.session.point && this.session.phase !== "calibrating") {
        this.gesture = null;
        this.lane.reset();
      } else if (
        this.session.phase !== "calibrating" &&
        this.session.rule.trigger !== "continuous"
      ) {
        const route = this.route();
        if (route)
          void this.lane.offer(job.image, route, {
            epoch: this.epoch,
            route: this.routeKey(),
          });
      }
      if (
        this.arming &&
        this.session.goodFrames >= 3 &&
        this.session.released &&
        !this.session.pressed
      ) {
        this.clicks = this.driver.clickCount?.();
        this.keyCount = this.driver.keyCount?.();
        this.expected = null;
        this.session.activate();
        this.arming = null;
        this.report({ state: "started", reason: "confirmed" });
      }
      this.publish();
    } catch (error) {
      this.pause(
        ["physical-input", "target-changed", "controller-overlap"].includes(
          error.message,
        )
          ? error.message
          : "input-failed",
      );
    }
  }
}
module.exports = { GameMode };
