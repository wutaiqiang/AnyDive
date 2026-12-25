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

test("natural-language proposals pause input and require a fresh explicit confirmation", async (t) => {
  const f = fixture(t, true);
  f.active();
  f.mode.dialogue.propose = async () => ({
    kind: "command",
    summary: "向右移动一点",
    command: { type: "move", dx: 80, dy: 0 },
  });
  const count = f.effects.length;
  await f.mode.consult("帮我稍微往右挪一点");
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    ["up"],
  );
  const proposed = f.mode.snapshot().proposal;
  assert.equal(proposed.operation, "move (80, 0) px");
  assert.throws(() => f.mode.takeProposal(proposed.id + 1), /expired/);
  const value = f.mode.takeProposal(proposed.id);
  assert.equal(value.command.dx, 80);
  assert.throws(() => f.mode.takeProposal(proposed.id), /expired/);
  assert.deepEqual(
    f.effects.slice(count).map((e) => e[0]),
    ["up"],
  );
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
