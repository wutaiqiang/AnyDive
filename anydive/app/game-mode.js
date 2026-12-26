const path = require("node:path");
const { GameEndWatch } = require("./game-end-watch");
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
const { GameDialogue, signature, profile } = require("./game-dialogue");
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
    captureGameFrame,
    input = new (require("./harness/input-arbiter").InputArbiter)(),
  }) {
    Object.assign(this, {
      now,
      input,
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
    this.playing = false;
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
        this.consent === true &&
        context?.epoch === this.epoch &&
        context?.route === this.routeKey() &&
        this.needsGesture(),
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
    this.endWatch = new GameEndWatch({
      capture: captureGameFrame,
      route,
      clock: now,
      current: (context) => this.endCurrent(context),
      report: (state) => this.report({ state, reason: "game-end-" + state }),
      ended: (reason, context) => {
        this.report({
          state:
            reason === "completed"
              ? "completed"
              : reason === "failed"
                ? "failed"
                : "cancelled",
          reason: "game-end-" + reason,
        });
        if (reason === "completed") {
          if (!this.endCurrent(context)) return;
          this.playing = false;
          this.pause("game-over");
        } else if (["budget", "failed"].includes(reason)) {
          this.endConsent = false;
          this.endNotice = reason;
          this.publish();
        }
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
  needsGesture(rule = this.session.rule) {
    return !!rule && (rule.trigger !== "continuous" || !!rule.extras?.length);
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
      playing: this.playing,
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
      held: this.session.held || !!this.session.heldKey,
      latencyMs: this.latencyMs,
      gesture: this.gesture?.gesture || "none",
      rule: this.session.rule,
      consent: this.consent === true,
      endConsent: this.endConsent === true,
      endNotice: this.endNotice || "",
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
        (!this.needsGesture() || this.freshGesture()),
    };
  }
  endCurrent(context) {
    return (
      !this.closed &&
      this.endConsent === true &&
      this.playing &&
      this.session.phase === "active" &&
      !this.arming &&
      !this.commandToken &&
      context?.epoch === this.epoch &&
      context.route === this.routeKey() &&
      this.driver.active() === this.target?.pid &&
      sameTarget(context.target, this.target) &&
      this.now() - this.targetVerifiedAt <= MAX_AGE_MS
    );
  }
  allowEndWatch() {
    this.requireEditing();
    if (!this.route())
      throw Error("Configure a vision model for game-end detection.");
    this.endConsent = true;
    this.endNotice = "";
    this.publish();
  }
  revokeEndWatch() {
    this.endConsent = false;
    this.endNotice = "";
    this.endWatch.stop("consent-revoked");
    this.publish();
  }
  syncEndWatch() {
    if (!this.endWatch) return;
    if (!this.endConsent || !this.playing || this.session.phase !== "active") {
      this.endWatch.stop("paused");
      return;
    }
    const context = {
      epoch: this.epoch,
      route: this.routeKey(),
      target: this.target && { ...this.target },
      region: this.region && { ...this.region },
    };
    if (!this.endCurrent(context)) return;
    const old = this.endWatch.goal?.context;
    if (!old || old.epoch !== context.epoch || old.route !== context.route)
      this.endWatch.start(context);
    void this.endWatch.offer();
  }
  publish() {
    this.syncEndWatch();
    this.state(this.snapshot());
    if (!this.closed && this.region)
      this.overlay({
        ...this.snapshot(),
        region: this.region,
        target: this.target,
      });
  }
  invalidate() {
    this.endWatch?.stop("paused");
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
  acquireInput() {
    const lease = this.input.tryAcquire({
      source: "game",
      check: () => {
        if (this.closed) throw Error("Air control closed.");
      },
    });
    if (!lease)
      throw Error(
        "Desktop input is busy. Pause it before enabling air control.",
      );
    this.inputLease = lease;
    this.inputAbort = () => this.pause("input-cancelled");
    lease.signal.addEventListener("abort", this.inputAbort, { once: true });
    return lease;
  }
  releaseInput() {
    const lease = this.inputLease;
    this.inputLease = null;
    lease?.signal.removeEventListener("abort", this.inputAbort);
    this.inputAbort = null;
    lease?.release({ clean: !this.session.held && !this.session.heldKey });
  }
  pause(reason = "paused") {
    this.invalidate();
    try {
      this.session.pause(reason);
    } catch {
      reason = "release-failed";
    } finally {
      this.releaseInput();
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
    this.playing = false;
    this.invalidate();
    this.dialogue.reset();
    clearTimeout(this.bootTimer);
    clearInterval(this.timer);
    this.rejectReady?.(Error("Air control closed."));
    this.probeReject?.(Error("Air control closed."));
    try {
      this.session.close();
    } catch {
    } finally {
      this.releaseInput();
    }
    this.phase = "off";
    this.reason = reason;
    this.worker.terminate()?.catch?.(() => {});
    this.overlay(null);
    this.report({ state: "ended", reason });
    this.publish();
  }
  async chooseTarget() {
    this.requireEditing();
    await this.ready;
    this.requireEditing();
    this.pause("select-target");
    this.dialogue.reset();
    this.session.rule = null;
    this.session.phase = "off";
    this.session.revision++;
    this.consent = false;
    this.endConsent = false;
    this.endNotice = "";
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
  prepareMapping(value) {
    if (this.closed || !this.region)
      throw Error("Select the target area first.");
    const rule = mapping(value);
    if (this.needsGesture(rule) && value.consent !== true)
      throw Error("Confirm camera-frame sharing for VLM gestures.");
    if (this.needsGesture(rule) && !this.route())
      throw Error("Configure a vision model before using VLM gestures.");
    return rule;
  }
  configure(value) {
    this.requireEditing();
    const rule = this.prepareMapping(value);
    this.invalidate();
    this.session.configure(rule, this.region);
    this.consent = value.consent === true;
    this.reason = "";
    this.publish();
  }
  preview() {
    this.requireConsent();
    this.pause("preview");
    this.session.preview();
    this.reason = "";
    this.publish();
  }
  async consult(text) {
    this.requireEditing();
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
    this.requireEditing();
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
  requireEditing() {
    if (this.closed) throw Error("Air control closed.");
    if (this.playing || this.commandToken || this.arming || this.inputLease)
      throw Error(
        'Rules are locked · Say "pause and edit controls" to change them.',
      );
  }
  requireConsent() {
    if (this.needsGesture()) {
      if (!this.consent)
        throw Error("Confirm camera-frame sharing for VLM gestures.");
      if (!this.route())
        throw Error("Configure a vision model before using VLM gestures.");
    }
  }
  revokeConsent() {
    // Consent withdrawal is always available, even with a locked profile.
    this.consent = false;
    this.pause("consent-revoked");
  }
  allowConsent() {
    this.requireEditing();
    // Only the local checkbox can grant consent, not a model/voice proposal.
    // Granting it does not enable input or discard a pending rule checklist.
    this.consent = true;
    this.publish();
  }
  requireStart() {
    if (this.closed || this.phase !== "ready" || !this.region || !this.target)
      throw Error("Select the target area first.");
    if (
      this.planning ||
      this.proposal ||
      this.conversation ||
      this.session.phase === "calibrating"
    )
      throw Error("Finish or cancel setup before starting play.");
  }
  startPlaying() {
    this.requireStart();
    if (this.playing) return;
    this.pause("rules-locked");
    this.playing = true;
    this.publish();
  }
  editRules() {
    if (this.closed) throw Error("Air control closed.");
    this.pause("edit-rules");
    this.playing = false;
    this.publish();
  }
  applyProfile(value) {
    this.requireEditing();
    if (!this.region) throw Error("Select the target area first.");
    const checked = profile(value);
    const bindings =
      value.replace === true
        ? new Map(checked.bindings.map((b) => [b.name, b.command]))
        : this.dialogue.prepareBindings(checked.bindings);
    // Validate every item and mapping permission before changing ANY rules.
    // Motion configure may throw on release; save bindings last and publish
    // only one complete snapshot, never half of the new profile.
    if (checked.mapping) {
      const rule = this.prepareMapping({
        ...checked.mapping,
        mirror: checked.mirror ?? this.session.rule?.mirror ?? true,
        consent: this.consent === true,
      });
      this.invalidate();
      this.session.configure(rule, this.region);
      this.reason = "";
    } else {
      this.invalidate();
      if (value.replace === true) this.session.close();
      else this.session.pause("rules-saved");
      this.reason = "rules-saved";
    }
    this.dialogue.bindings = bindings;
    this.publish();
  }
  exportProfile() {
    this.requireEditing();
    if (this.proposal || this.planning || this.conversation)
      throw Error("Confirm or cancel the pending rules first.");
    return profile({
      bindings: [...this.dialogue.bindings].map(([name, command]) => ({
        name,
        command,
      })),
      ...(this.session.rule
        ? { mapping: this.session.rule, mirror: this.session.rule.mirror }
        : {}),
    });
  }
  proposeProfile(value, label = "自定义映射") {
    this.requireEditing();
    if (!this.region) throw Error("Select the target area first.");
    const checked = profile(value);
    this.pause("profile-loaded");
    const summary = `${label}：请先核对当前游戏的实际键位。确认将替换本次规则，不会启用输入；仍须预览和启用。`;
    this.conversation = summary;
    this.proposal = {
      id: ++this.serial,
      epoch: this.epoch,
      route: this.routeKey(),
      until: this.now() + 60000,
      value: { kind: "profile", summary, ...checked, replace: true },
    };
    this.publish();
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
      (value.type === "click" &&
        value.button != null &&
        !["left", "right"].includes(value.button)) ||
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
      this.acquireInput().check();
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
        this.effect({
          type: "click",
          point: start,
          ...(value.button ? { button: value.button } : {}),
        });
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
    this.requireEditing();
    this.invalidate();
    this.session.calibrate();
    this.reason = "";
    this.publish();
  }
  activate() {
    this.requireStart();
    this.requireConsent();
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
    if (this.needsGesture() && !this.freshGesture())
      throw Error("Wait for a fresh VLM gesture result.");
    const lease = this.acquireInput();
    // Explicit enabling also locks the reviewed rules. Keep current preview
    // evidence, but revoke old ASR/frame tickets before acquiring input.
    if (!this.playing) {
      this.playing = true;
      this.epoch++;
      this.lane.reset();
    }
    this.arming = {
      epoch: this.epoch,
      since: this.now(),
      until: this.now() + 1200,
    };
    this.ticket = null;
    try {
      lease.check();
      this.focus(this.target.pid);
      this.publish();
    } catch (error) {
      this.pause("input-failed");
      throw error;
    }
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
    if (event.type === "keyUp") return this.driver.keyButton(event.key, false);
    if (!this.inputLease) throw Error("No game input lease.");
    this.inputLease.check();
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
    else if (event.type === "click")
      this.driver.click(event.point, event.button || "left", 1);
    else if (event.type === "key") this.driver.press(event.key);
    else if (event.type === "keyDown") this.driver.keyButton(event.key, true);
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
        if (this.needsGesture() && !this.freshGesture())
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
    this.nativePending.trace = require("./interaction-trace").create("camera");
    this.worker.postMessage({ id, image, pid: this.driver.active() });
    return true;
  }
  receive(message) {
    const job = this.nativePending;
    return require("./interaction-trace").run(
      job && job.id === message?.id ? job.trace || {} : {},
      () => this.receiveFrame(message),
    );
  }
  receiveFrame(message) {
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
    this.targetVerifiedAt = this.now();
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
        this.consent === true &&
        this.needsGesture()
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
