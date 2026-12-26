const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { GameMode } = require("../app/game-mode");
const image = "data:image/jpeg;base64,AAAA";
function fixture(t, remote = false) {
  let now = 0,
    pid = 41,
    clicks = 0,
    keyCount = 0,
    point = { x: 200, y: 200 };
  const worker = new EventEmitter(),
    sent = [],
    states = [],
    tickets = [],
    effects = [];
  worker.postMessage = (value) => sent.push(value);
  worker.terminate = () => {
    worker.terminated = true;
  };
  const target = {
    pid,
    id: 7,
    stamp: "content",
    x: 100,
    y: 100,
    width: 600,
    height: 400,
  };
  const driver = {
    active: () => pid,
    clickCount: () => clicks,
    keyCount: () => keyCount,
    move: (p, dragging) => {
      point = p;
      effects.push(["move", dragging]);
    },
    mouseButton: (p, down) => effects.push([down ? "down" : "up", p]),
    click: () => effects.push(["click"]),
    press: (key) => effects.push(["key", key]),
  };
  const mode = new GameMode({
    worker,
    now: () => now,
    driver,
    cursor: () => point,
    trusted: () => true,
    route: () =>
      remote
        ? {
            host: "compatible",
            base: "https://example.invalid",
            model: "fixture",
          }
        : null,
    state: (v) => states.push(v),
    sample: (v) => tickets.push(v),
    select() {},
    overlay() {},
    focus: (id) => {
      pid = id;
    },
  });
  mode.lane.detect = async () => ({ hands: [] });
  t.after(() => mode.close());
  worker.emit("message", { type: "ready" });
  mode.target = target;
  mode.region = { x: 110, y: 110, width: 500, height: 300 };
  mode.configure({ action: "drag", trigger: "continuous", mirror: true });
  const frame = (extra = {}) => {
    now += 33;
    mode.tick();
    const ticket = tickets.at(-1);
    assert(mode.frame(ticket.id, ticket.epoch, image, ticket.sessionId));
    worker.emit("message", {
      id: ticket.id,
      target,
      hands: [{ x: 0.5, y: 0.5, confidence: 0.99 }],
      ...extra,
    });
  };
  const active = () => {
    frame();
    frame();
    frame();
    mode.activate();
    frame();
    assert.equal(mode.session.phase, "active");
    frame();
    frame();
  };
  return {
    mode,
    worker,
    target,
    sent,
    states,
    tickets,
    effects,
    frame,
    active,
    advance: (ms) => (now += ms),
    foreground: (n) => (pid = n),
    physical: () => clicks++,
    key: () => keyCount++,
  };
}
test("local tracking mode makes no VLM calls and enables only after fresh target validation", (t) => {
  const f = fixture(t);
  let calls = 0;
  f.mode.lane.detect = async () => {
    calls++;
    throw Error("must not run");
  };
  f.frame();
  f.frame();
  f.frame();
  assert.deepEqual(f.effects, []);
  f.mode.activate();
  assert.deepEqual(f.effects, []);
  f.frame();
  f.frame();
  f.frame();
  assert.equal(f.effects.filter((e) => e[0] === "down").length, 1);
  assert.equal(calls, 0);
});
test("one frame credit and one native request at a time, never a worker backlog", (t) => {
  const f = fixture(t);
  f.mode.tick();
  const ticket = f.tickets.at(-1);
  f.mode.tick();
  assert.equal(f.tickets.length, 1);
  assert(f.mode.frame(ticket.id, ticket.epoch, image, ticket.sessionId));
  assert.equal(
    f.mode.frame(ticket.id, ticket.epoch, image, ticket.sessionId),
    false,
  );
  f.advance(200);
  f.mode.tick();
  assert.equal(f.tickets.length, 1);
  assert.equal(f.sent.length, 1);
});
test("wrong session, old epoch and oversized frames cannot reach the worker", (t) => {
  const f = fixture(t);
  f.mode.tick();
  const a = f.tickets.at(-1);
  assert.equal(f.mode.frame(a.id, a.epoch, image, a.sessionId - 1), false);
  assert.equal(f.mode.frame(a.id, a.epoch - 1, image, a.sessionId), false);
  assert.equal(
    f.mode.frame(
      a.id,
      a.epoch,
      "data:image/jpeg;base64," + "A".repeat(700000),
      a.sessionId,
    ),
    false,
  );
  assert.equal(f.sent.length, 0);
});
test("camera starvation expires a drag without another detection result", (t) => {
  const f = fixture(t);
  f.active();
  f.advance(200);
  f.mode.tick();
  assert.equal(f.mode.session.phase, "paused");
  assert.equal(f.effects.at(-1)[0], "up");
});
test("focus and real HID takeover release the held button", (t) => {
  for (const takeover of ["foreground", "physical", "key"]) {
    const f = fixture(t);
    f.active();
    f[takeover](99);
    f.mode.tick();
    assert.equal(f.mode.session.phase, "paused");
    assert.equal(f.effects.at(-1)[0], "up");
  }
});
test("same-process window, title or bounds changes reject the next motion", (t) => {
  for (const change of [{ id: 8 }, { stamp: "new-tab" }, { width: 601 }]) {
    const f = fixture(t);
    f.active();
    f.frame({ target: { ...f.target, ...change } });
    assert.equal(f.mode.session.phase, "paused");
    assert.equal(f.effects.at(-1)[0], "up");
  }
});
test("late worker results after pause cannot restart movement", (t) => {
  const f = fixture(t);
  f.active();
  f.advance(33);
  f.mode.tick();
  const ticket = f.tickets.at(-1);
  f.mode.frame(ticket.id, ticket.epoch, image, ticket.sessionId);
  f.mode.pause("escape");
  const count = f.effects.length;
  f.worker.emit("message", {
    id: ticket.id,
    target: f.target,
    hands: [{ x: 0.8, y: 0.8, confidence: 1 }],
  });
  assert.equal(f.effects.length, count);
  assert.equal(f.mode.session.phase, "paused");
});
test("VLM gestures require both a configured route and explicit frame-sharing consent", (t) => {
  const local = fixture(t),
    remote = fixture(t, true);
  const rule = { action: "click", trigger: "ok", mirror: true };
  assert.throws(() => local.mode.configure(rule), /Confirm/);
  assert.throws(
    () => local.mode.configure({ ...rule, consent: true }),
    /Configure a vision/,
  );
  assert.throws(() => remote.mode.configure(rule), /Confirm/);
  remote.mode.configure({ ...rule, consent: true });
  assert.equal(remote.mode.session.rule.trigger, "ok");
});
test("expired VLM admission pauses even while local tracking remains healthy", (t) => {
  const f = fixture(t, true);
  f.mode.configure({
    action: "click",
    trigger: "ok",
    mirror: true,
    consent: true,
  });
  f.frame();
  f.frame();
  f.frame();
  f.mode.gesture = { gesture: "five", at: 0, route: f.mode.routeKey() };
  f.mode.activate();
  f.frame();
  assert.equal(f.mode.session.phase, "active");
  f.mode.gesture = null;
  f.mode.tick();
  assert.equal(f.mode.session.phase, "paused");
  assert(!f.effects.some((e) => e[0] === "click"));
});
test("worker failure and close release once and revoke further frame admission", (t) => {
  const f = fixture(t);
  f.active();
  f.worker.emit("error", Error("private native path"));
  assert.equal(f.effects.at(-1)[0], "up");
  assert.equal(f.mode.snapshot().phase, "off");
  assert.equal(f.worker.terminated, true);
  const count = f.effects.length;
  f.mode.close();
  f.mode.tick();
  assert.equal(f.effects.length, count);
  assert(!JSON.stringify(f.states).includes("private"));
});

test("the mapped cursor cannot click the controller's own floating UI", (t) => {
  const f = fixture(t);
  f.active();
  f.mode.blockedPoint = () => true;
  const count = f.effects.length;
  f.frame();
  assert.equal(f.mode.session.phase, "paused");
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    ["up"],
  );
});

test("a cancelled VLM request cannot re-admit gestures after pause", async (t) => {
  const f = fixture(t, true);
  let finish;
  f.mode.lane.detect = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  f.mode.configure({
    action: "click",
    trigger: "ok",
    mirror: true,
    consent: true,
  });
  f.frame();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(typeof finish, "function");
  f.mode.pause("escape");
  finish({ hands: [{ gesture: "ok", confidence: 0.99 }] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.mode.gesture, null);
  assert.equal(f.mode.session.phase, "paused");
  assert.deepEqual(f.effects, []);
});

test("a text key revokes a held gesture before committing once to a freshly checked target", async (t) => {
  const f = fixture(t);
  f.active();
  const count = f.effects.length;
  const pending = f.mode.executeCommand({ type: "key", key: "space" });
  assert.equal(f.effects[count][0], "up");
  assert.equal(f.mode.snapshot().phase, "commanding");
  const probe = f.sent.at(-1);
  assert(!probe.image);
  f.worker.emit("message", { id: probe.id, target: f.target });
  assert.equal(await pending, true);
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    ["up", "key"],
  );
  assert.equal(f.mode.session.phase, "paused");
});
test("pause while checking a command rejects its late target result", async (t) => {
  const f = fixture(t);
  const pending = f.mode.executeCommand({ type: "key", key: "space" });
  const probe = f.sent.at(-1);
  f.mode.pause("escape");
  f.worker.emit("message", { id: probe.id, target: f.target });
  assert.equal(await pending, false);
  assert.deepEqual(f.effects, []);
});
test("commands reject another window in the same application", async (t) => {
  const f = fixture(t);
  const pending = f.mode.executeCommand({ type: "key", key: "space" });
  const rejected = assert.rejects(pending, /target-changed/);
  f.worker.emit("message", {
    id: f.sent.at(-1).id,
    target: { ...f.target, id: 9 },
  });
  await rejected;
  assert.deepEqual(f.effects, []);
});
test("a cancelled swipe releases without replaying the rest of its path", async (t) => {
  const f = fixture(t);
  const pending = f.mode.executeCommand({ type: "swipe", dx: 120, dy: 0 });
  f.worker.emit("message", { id: f.sent.at(-1).id, target: f.target });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.effects.at(-1)[0], "down");
  f.mode.pause("escape");
  const count = f.effects.length;
  assert.equal(f.effects.at(-1)[0], "up");
  assert.equal(await pending, false);
  assert.equal(f.effects.length, count);
});
test("command input cannot click outside the selected region or through the controller", async (t) => {
  for (const outside of [true, false]) {
    const f = fixture(t);
    if (outside) f.mode.cursor = () => ({ x: 0, y: 0 });
    else f.mode.blockedPoint = () => true;
    const pending = f.mode.executeCommand({ type: "click" });
    const rejected = assert.rejects(
      pending,
      outside ? /inside the selected/ : /controller-overlap/,
    );
    f.worker.emit("message", { id: f.sent.at(-1).id, target: f.target });
    await rejected;
    assert.deepEqual(f.effects, []);
  }
});
test("a route change cannot reuse an earlier VLM gesture lease", (t) => {
  const f = fixture(t, true);
  f.mode.gesture = { gesture: "ok", at: 0, route: f.mode.routeKey() };
  assert(f.mode.freshGesture());
  f.mode.route = () => ({
    host: "other",
    base: "https://other.invalid",
    model: "fixture",
  });
  assert.equal(f.mode.freshGesture(), false);
});

test("an in-flight swipe rechecks window identity before every segment", async (t) => {
  const f = fixture(t);
  const pending = f.mode.executeCommand({ type: "swipe", dx: 120, dy: 0 });
  const rejected = assert.rejects(pending, /target-changed/);
  f.worker.emit("message", { id: f.sent.at(-1).id, target: f.target });
  const nextProbe = await new Promise((resolve) => {
    f.worker.postMessage = (value) => {
      f.sent.push(value);
      resolve(value);
    };
  });
  assert.equal(f.effects.at(-1)[0], "down");
  f.worker.emit("message", {
    id: nextProbe.id,
    target: { ...f.target, stamp: "new-page" },
  });
  await rejected;
  assert.equal(f.effects.at(-1)[0], "up");
  assert.equal(f.effects.filter((e) => e[0] === "move").length, 1);
});
test("a hung command target probe expires held input independently of worker completion", async (t) => {
  const f = fixture(t);
  const pending = f.mode.executeCommand({ type: "swipe", dx: 120, dy: 0 });
  f.worker.emit("message", { id: f.sent.at(-1).id, target: f.target });
  const nextProbe = await new Promise((resolve) => {
    f.worker.postMessage = (value) => {
      f.sent.push(value);
      resolve(value);
    };
  });
  f.advance(200);
  f.mode.tick();
  assert.equal(f.effects.at(-1)[0], "up");
  f.worker.emit("message", { id: nextProbe.id, target: f.target });
  assert.equal(await pending, false);
});

test("natural-language proposals require editing before play and a fresh explicit confirmation", async (t) => {
  const f = fixture(t, true);
  f.active();
  f.mode.editRules();
  f.mode.dialogue.propose = async () => ({
    kind: "command",
    summary: "向右移动一点",
    command: { type: "move", dx: 80, dy: 0 },
  });
  const count = f.effects.length;
  await f.mode.consult("帮我稍微往右挪一点");
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    [],
  );
  const proposed = f.mode.snapshot().proposal;
  assert.equal(proposed.operation, "move (80, 0) px");
  assert.throws(() => f.mode.takeProposal(proposed.id + 1), /expired/);
  const value = f.mode.takeProposal(proposed.id);
  assert.equal(value.command.dx, 80);
  assert.throws(() => f.mode.takeProposal(proposed.id), /expired/);
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    [],
  );
});

test("playing locks negotiation and configuration without interrupting active hand input", async (t) => {
  const f = fixture(t);
  f.active();
  const count = f.effects.length,
    epoch = f.mode.epoch;
  assert.equal(f.mode.snapshot().playing, true);
  f.mode.dialogue.propose = () => {
    throw Error("must not call a model");
  };
  await assert.rejects(f.mode.consult("帮我跳跃"), /Rules are locked/);
  assert.throws(
    () =>
      f.mode.configure({ action: "move", trigger: "continuous", mirror: true }),
    /Rules are locked/,
  );
  assert.throws(() => f.mode.calibrate(), /Rules are locked/);
  assert.throws(() => f.mode.takeProposal(1), /Rules are locked/);
  await assert.rejects(f.mode.chooseTarget(), /Rules are locked/);
  assert.equal(f.mode.epoch, epoch);
  assert.equal(f.effects.length, count);
  assert.equal(f.mode.session.phase, "active");
  f.mode.pause("escape");
  assert.equal(f.mode.playing, true);
  f.mode.preview();
  assert.equal(f.mode.playing, true);
  assert.throws(() => f.mode.calibrate(), /Rules are locked/);
  f.mode.editRules();
  assert.equal(f.mode.playing, false);
  f.mode.configure({ action: "move", trigger: "continuous", mirror: true });
});
test("text-only play needs a target, not a camera; start never injects input", (t) => {
  const f = fixture(t);
  f.mode.session.rule = null;
  f.mode.startPlaying();
  assert.equal(f.mode.playing, true);
  assert.deepEqual(f.effects, []);
  f.mode.editRules();
  f.mode.region = null;
  assert.throws(() => f.mode.startPlaying(), /Select/);
});
test("pending pre-game proposals and calibration cannot be silently accepted by start", async (t) => {
  const f = fixture(t);
  let finish;
  f.mode.dialogue.propose = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = f.mode.consult("用空格跳跃");
  assert.throws(() => f.mode.startPlaying(), /Finish or cancel/);
  finish({
    kind: "binding",
    summary: "proposal",
    name: "跳跃",
    command: { type: "key", key: "space" },
  });
  await pending;
  assert.throws(() => f.mode.startPlaying(), /Finish or cancel/);
  assert.throws(() => f.mode.activate(), /Finish or cancel/);
  f.mode.pause();
  f.mode.preview();
  f.mode.calibrate();
  assert.throws(() => f.mode.startPlaying(), /Finish or cancel/);
  assert.equal(f.mode.playing, false);
});
test("consent may be withdrawn while locked and cannot be resurrected by preview or late VLM", async (t) => {
  const f = fixture(t, true);
  let finish;
  f.mode.lane.detect = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  f.mode.configure({
    action: "click",
    trigger: "ok",
    mirror: true,
    consent: true,
  });
  f.frame();
  await new Promise((r) => setImmediate(r));
  f.mode.startPlaying();
  f.mode.revokeConsent();
  finish({ hands: [{ gesture: "ok", confidence: 1 }] });
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mode.consent, false);
  assert.equal(f.mode.playing, true);
  assert.equal(f.mode.gesture, null);
  assert.throws(() => f.mode.preview(), /Confirm camera/);
  assert.throws(() => f.mode.activate(), /Confirm camera/);
  assert.deepEqual(f.effects, []);
  f.mode.editRules();
  f.mode.configure({
    action: "click",
    trigger: "ok",
    mirror: true,
    consent: true,
  });
  assert.equal(f.mode.consent, true);
});
test("a batch saves all validated rules without input, or none if mapping consent is missing", (t) => {
  const f = fixture(t, true);
  const value = {
    bindings: [
      { name: "攻击", command: { type: "key", key: "q" } },
      { name: "跳跃", command: { type: "key", key: "space" } },
    ],
    mapping: { action: "click", trigger: "ok" },
  };
  const old = f.mode.session.rule;
  assert.throws(() => f.mode.applyProfile(value), /Confirm camera/);
  assert.equal(f.mode.dialogue.bindings.size, 0);
  assert.deepEqual(f.mode.session.rule, old);
  f.mode.configure({
    action: "click",
    trigger: "ok",
    mirror: true,
    consent: true,
  });
  f.mode.applyProfile(value);
  assert.equal(f.mode.dialogue.bindings.size, 2);
  assert.deepEqual(f.effects, []);
  f.mode.startPlaying();
  assert.throws(() => f.mode.applyProfile(value), /Rules are locked/);
});
test("a full binding table rejects an entire new batch before changing the hand mapping", (t) => {
  const f = fixture(t);
  for (let i = 0; i < 12; i++)
    f.mode.dialogue.bind(`技能${i}`, { type: "key", key: "q" });
  const old = f.mode.session.rule;
  assert.throws(
    () =>
      f.mode.applyProfile({
        bindings: [{ name: "跳跃", command: { type: "key", key: "space" } }],
        mapping: { action: "move", trigger: "continuous" },
      }),
    /At most 12/,
  );
  assert.equal(f.mode.session.rule, old);
  assert.equal(f.mode.dialogue.bindings.size, 12);
  assert.equal(f.mode.dialogue.lookup("跳跃"), undefined);
});
test("new input or a changed route cannot resurrect an old language proposal", async (t) => {
  const f = fixture(t, true);
  let finish;
  f.mode.dialogue.propose = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = f.mode.consult("帮我移动");
  f.mode.pause("new-command");
  finish({
    kind: "command",
    summary: "move",
    command: { type: "move", dx: 50, dy: 0 },
  });
  assert.equal(await pending, null);
  assert.equal(f.mode.snapshot().proposal, null);
  f.mode.dialogue.propose = async () => ({
    kind: "binding",
    summary: "绑定",
    name: "跳跃",
    command: { type: "key", key: "space" },
  });
  await f.mode.consult("跳跃用空格");
  const id = f.mode.proposal.id;
  f.mode.route = () => ({ host: "compatible", model: "changed" });
  assert.throws(() => f.mode.takeProposal(id), /expired/);
});

test("explicit checkbox consent preserves a pre-game profile for one confirmation, but cannot unlock play", async (t) => {
  const f = fixture(t, true);
  const profile = {
    kind: "profile",
    summary: "confirm together",
    bindings: [{ name: "攻击", command: { type: "key", key: "q" } }],
    mapping: { action: "click", trigger: "ok" },
  };
  f.mode.dialogue.propose = async () => profile;
  await f.mode.consult("攻击用 Q，OK 点击");
  const proposal = f.mode.proposal;
  f.mode.allowConsent();
  assert.equal(f.mode.proposal, proposal);
  const before = f.states.length;
  f.mode.applyProfile(f.mode.takeProposal(proposal.id));
  const snapshots = f.states
    .slice(before)
    .filter((s) => s.rule?.trigger === "ok");
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].bindings[0], "攻击 → key q");
  assert.deepEqual(f.effects, []);
  f.mode.startPlaying();
  assert.throws(() => f.mode.allowConsent(), /Rules are locked/);
  f.mode.revokeConsent();
  assert.throws(() => f.mode.allowConsent(), /Rules are locked/);
});

test("an activated continuous mapping advances from frame events without a speech turn", (t) => {
  const f = fixture(t);
  f.active();
  const before = f.effects.length;
  const ticketCount = f.tickets.length;
  f.frame({ hands: [{ x: 0.62, y: 0.5, confidence: 0.99 }] });
  f.frame({ hands: [{ x: 0.66, y: 0.5, confidence: 0.99 }] });
  assert(f.effects.length > before);
  assert(f.tickets.length > ticketCount);
  assert.equal(
    f.effects.filter((e) => e[0] === "down").length,
    1,
    "held drag is not recommitted per frame",
  );
});
test("game-end watching is separate explicit consent, releases held input and never resumes automatically", async (t) => {
  const f = fixture(t, true);
  let captures = 0;
  f.mode.endWatch.capture = async () => {
    captures++;
    return { url: image, at: f.mode.now() };
  };
  f.mode.endWatch.detect = async () => "game-over";
  f.active();
  assert.equal(captures, 0); // Local-only gestures never silently upload screen frames.
  assert.throws(() => f.mode.allowEndWatch(), /locked/);
  f.mode.editRules();
  f.mode.allowEndWatch();
  f.mode.preview();
  f.active();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(captures, 1);
  // Keep offering current validated local frames during the interval.
  for (let i = 0; i < 48; i++) f.frame();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(captures, 2);
  assert.equal(f.mode.playing, false);
  assert.equal(f.mode.session.phase, "paused");
  assert.equal(f.mode.reason, "game-over");
  assert.equal(f.mode.session.held, false);
  assert.equal(f.effects.at(-1)[0], "up");
  const count = f.effects.length;
  for (let i = 0; i < 10; i++) f.mode.tick();
  assert.equal(f.effects.length, count);
});
test("withdrawing game-screen consent during play cancels detection without granting new input", async (t) => {
  const f = fixture(t, true);
  let resolve;
  f.mode.endWatch.capture = () => new Promise((r) => (resolve = r));
  f.mode.allowEndWatch();
  f.active();
  assert.ok(f.mode.endWatch.job);
  f.mode.revokeEndWatch();
  resolve({ url: image, at: f.mode.now() });
  await new Promise((r) => setImmediate(r));
  assert.equal(f.mode.endConsent, false);
  assert.equal(f.mode.endWatch.goal, null);
  assert.equal(f.mode.session.phase, "active");
  assert.notEqual(f.mode.reason, "game-over");
});

test("air-control preview does not acquire input, enabling cannot steal a Pilot lease", async (t) => {
  const f = fixture(t);
  const owner = await f.mode.input.acquire({ source: "pilot" });
  f.frame();
  f.frame();
  f.frame();
  assert.throws(() => f.mode.activate(), /input is busy/);
  assert(!f.mode.playing);
  assert.deepEqual(f.effects, []);
  owner.release();
  f.mode.activate();
  f.frame();
  f.frame();
  f.frame();
  assert(f.mode.session.held);
  assert(f.mode.input.snapshot().active);
  f.mode.preview();
  assert(!f.mode.input.snapshot().active);
  assert(f.effects.some(([name]) => name === "up"));
});

test("P0 bus cancellation releases the game's held mouse before another owner runs", async (t) => {
  const f = fixture(t);
  f.active();
  assert(f.mode.session.held);
  const next = assert.rejects(f.mode.input.acquire(), /cancelled/);
  f.mode.input.cancel();
  await next;
  assert(!f.mode.session.held);
  assert.equal(f.mode.session.phase, "paused");
  assert(!f.mode.input.snapshot().active);
  assert.equal(f.effects.at(-1)[0], "up");
});

test("a failed game mouse release blocks further native batches instead of dropping ownership", async (t) => {
  const f = fixture(t);
  f.active();
  f.mode.driver.mouseButton = () => {
    throw Error("native release failed");
  };
  f.mode.pause();
  assert(f.mode.session.held);
  assert(f.mode.input.snapshot().blocked);
  assert.equal(f.mode.reason, "release-failed");
  await assert.rejects(f.mode.input.acquire(), {
    code: "INPUT_RELEASE_UNCONFIRMED",
  });
});
test("loading a saved profile only stages one confirmation; applying replaces rules without input", (t) => {
  const f = fixture(t);
  f.mode.dialogue.bind("旧技能", { type: "key", key: "w" });
  f.mode.proposeProfile(
    { bindings: [{ name: "新技能", command: { type: "key", key: "q" } }] },
    "我的游戏",
  );
  assert.equal(f.mode.dialogue.lookup("新技能"), undefined);
  assert.equal(f.mode.snapshot().proposal !== null, true);
  assert.deepEqual(f.effects, []);
  const value = f.mode.takeProposal(f.mode.proposal.id);
  f.mode.applyProfile(value);
  assert.equal(f.mode.dialogue.lookup("旧技能"), undefined);
  assert.equal(f.mode.dialogue.lookup("新技能").key, "q");
  assert.equal(f.mode.session.rule, null);
  assert.deepEqual(f.effects, []);
  f.mode.startPlaying();
  assert.throws(() => f.mode.proposeProfile({ bindings: [] }), /locked/);
  assert.throws(() => f.mode.exportProfile(), /locked/);
});
test("multi-mapping continuous position still requires VLM consent and fresh gesture", (t) => {
  const f = fixture(t, true);
  const rule = {
    action: "move",
    trigger: "continuous",
    mirror: true,
    extras: [{ action: "key", trigger: "fist", key: "q" }],
  };
  assert.throws(() => f.mode.configure(rule), /Confirm/);
  f.mode.configure({ ...rule, consent: true });
  assert.equal(f.mode.needsGesture(), true);
  f.frame();
  f.frame();
  f.frame();
  assert.equal(f.mode.snapshot().canActivate, false);
});
test("held-key release failure poisons the shared input lease instead of admitting another owner", (t) => {
  const f = fixture(t);
  f.mode.acquireInput();
  f.mode.session.heldKey = { key: "w", until: 500, trigger: "fist" };
  f.mode.driver.keyButton = () => {
    throw Error("release failed");
  };
  f.mode.pause("lost-hand");
  assert.equal(f.mode.reason, "release-failed");
  assert.equal(f.mode.input.snapshot().blocked, true);
  f.mode.driver.keyButton = () => {}; // after-test cleanup can retry, but cannot unpoison the arbiter
});
