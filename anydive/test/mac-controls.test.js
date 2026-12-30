const test = require("node:test");
const assert = require("node:assert/strict");
const { createAdapter } = require("../app/controls/mac");

function fixture(t, options) {
  const point = (x, y) => ({ kind: 1, pair: [x, y] });
  const size = (w, h) => ({ kind: 2, pair: [w, h] });
  const pid = process.pid + 1;
  const win = {
    pid,
    AXRole: "AXWindow",
    AXTitle: "private window",
    AXPosition: point(-800, 0),
    AXSize: size(800, 600),
    AXChildren: [],
  };
  const app = { pid, AXFrontmost: true, AXHidden: false, AXFocusedWindow: win };
  const desktop = { AXFocusedApplication: app };
  const state = {
    trusted: true,
    app,
    win,
    desktop,
    performed: [],
    reads: [],
    hits: [],
  };
  function add(overrides = {}) {
    const el = {
      pid,
      AXRole: "AXButton",
      AXTitle: "Save",
      AXWindow: win,
      AXEnabled: true,
      AXPosition: point(-750 + 100 * win.AXChildren.length, 75.5),
      AXSize: size(80, 30),
      actions: ["AXPress"],
      ...overrides,
    };
    win.AXChildren.push(el);
    return el;
  }
  const button = add();
  const refs = new Map();
  function retain(ref) {
    refs.set(ref, (refs.get(ref) || 0) + 1);
    return ref;
  }
  function put(out, value) {
    if (value == null) return -25205;
    out[0] = retain(value);
    return 0;
  }
  const api = {
    CFGetTypeID: (ref) =>
      Array.isArray(ref) ? "array" : ref.kind ? "value" : typeof ref,
    AXUIElementGetTypeID: () => "object",
    CFArrayGetTypeID: () => "array",
    CFBooleanGetTypeID: () => "boolean",
    CFStringGetTypeID: () => "string",
    AXValueGetTypeID: () => "value",
    CFBooleanGetValue: (flag) => flag.valueOf(),
    CFStringCreateWithCString: (_, name) => retain(name),
    CFStringGetLength: (text) => text.length,
    CFStringGetCString: (text, buf) => buf.write(text) > 0,
    CFArrayCreate: (_, keys) => retain(keys),
    CFArrayGetCount: (list) => list.length,
    CFArrayGetValueAtIndex: (list, i) => list[i],
    CFEqual: (a, b) => a === b,
    CFRetain: retain,
    CFRelease(ref) {
      const n = refs.get(ref);
      if (n === 1) refs.delete(ref);
      else refs.set(ref, n - 1);
    },
    AXValueGetValue(ref, kind, out) {
      if (ref.kind !== kind) return false;
      out.set(ref.pair);
      return true;
    },
    AXIsProcessTrusted: () => state.trusted,
    AXUIElementCreateSystemWide: () => retain(desktop),
    AXUIElementSetMessagingTimeout: (el, seconds) =>
      +(el === desktop || seconds > 0.04),
    AXUIElementGetPid(el, out) {
      out[0] = el.pid;
      return 0;
    },
    AXUIElementCopyAttributeValue(el, key, out) {
      state.onFocus?.();
      return put(out, el[key]);
    },
    AXUIElementCopyMultipleAttributeValues(el, keys, _, out) {
      state.reads.push({ el, keys });
      return put(
        out,
        keys.map((key) => el[key]),
      );
    },
    AXUIElementCopyAttributeValues(el, key, start, limit, out) {
      return put(out, el[key]?.slice(start, start + limit));
    },
    AXUIElementCopyElementAtPosition(_, x, y, out) {
      state.hits.push([x, y]);
      return put(
        out,
        state.overlay ||
          win.AXChildren.find((el) => {
            const [left, top] = el.AXPosition.pair,
              [width, height] = el.AXSize.pair;
            return left + width / 2 === x && top + height / 2 === y;
          }),
      );
    },
    AXUIElementCopyActionNames: (el, out) => put(out, el.actions),
    AXUIElementPerformAction(el, name) {
      state.performed.push([el, name]);
      return state.result || 0;
    },
    AXUIElementIsAttributeSettable(el, key, out) {
      assert.equal(key, "AXValue");
      out[0] = el.writable === true ? 1 : 0;
      return el.settableError || 0;
    },
  };
  const adapter = createAdapter(
    {
      func: (proto) => api[proto.match(/(\w+)\(/)[1]],
    },
    options,
  );
  t.after(() => {
    adapter.dispose();
    assert.equal(refs.size, 0, "all copied and retained references released");
  });
  return Object.assign(state, adapter, { button, add });
}

function target(ax) {
  const { window, controls } = ax.snapshot();
  return { window, control: controls[0] };
}

test("isolated AX reader excludes both itself and the owning UI before traversing controls", (t) => {
  const hostPid = process.pid + 100;
  const ax = fixture(t, { hostPid });
  for (const pid of [process.pid, hostPid]) {
    ax.app.pid = pid;
    assert.equal(ax.snapshot(), null);
    assert.equal(ax.editableFocus(), false);
  }
  assert.deepEqual(ax.reads, []);
  assert.deepEqual(ax.hits, []);
  assert.deepEqual(ax.performed, []);
});

test("an owning-app overlay is an occlusion, not proof that the underlying target is hittable", (t) => {
  const hostPid = process.pid + 100;
  const ax = fixture(t, { hostPid }),
    request = target(ax);
  ax.overlay = { pid: hostPid, AXRole: "AXButton", AXTitle: "AnyDive" };
  assert.equal(ax.matches(request), false);
  assert.equal(ax.activate(request).status, "not-dispatched");
  assert.deepEqual(ax.performed, []);
  assert(!ax.reads.some(({ el }) => el === ax.overlay));
});

test("AX identity survives a moved/relabelled control without treating a different element as the same method", (t) => {
  const ax = fixture(t);
  const first = target(ax);
  ax.button.AXTitle = "Lookup";
  ax.button.AXPosition.pair = [-400, 250];
  const moved = target(ax);
  assert.equal(moved.window, first.window);
  assert.equal(moved.control.id, first.control.id);
  assert.notEqual(moved.control.name, first.control.name);
  assert.notEqual(moved.control.x, first.control.x);
  ax.win.AXChildren = [];
  ax.add({ AXTitle: "Lookup", AXPosition: { kind: 1, pair: [-400, 250] } });
  const replacement = target(ax);
  assert.equal(replacement.window, moved.window);
  assert.notEqual(replacement.control.id, moved.control.id);
});

test("editable focus is native, writable, same-window and never reads field contents", (t) => {
  const ax = fixture(t);
  const field = ax.add({
    AXRole: "AXTextField",
    writable: true,
    AXValue: "private draft",
  });
  ax.desktop.AXFocusedUIElement = field;
  assert.equal(ax.editableFocus(), true);
  assert.equal(ax.performed.length, 0);
  assert(ax.reads.every(({ keys }) => !keys.includes("AXValue")));
  const earlier = ax.snapshot();
  assert.equal(ax.editableFocus(), true);
  assert.deepEqual(
    ax.snapshot(),
    earlier,
    "focus reads must not invalidate AX control snapshots",
  );
});

test("focus navigation reads native identity without exporting values or invalidating the snapshot", (t) => {
  const ax = fixture(t);
  const field = ax.add({
    AXRole: "AXTextField",
    AXTitle: "",
    AXDescription: "Search",
    AXValue: "private draft",
    writable: true,
  });
  const snapshot = ax.snapshot();
  const target = {
    window: snapshot.window,
    control: snapshot.controls.find((c) => c.name === "Search"),
  };
  ax.desktop.AXFocusedUIElement = ax.button;
  const before = ax.focusState(target);
  assert.equal(before.targetFocused, false);
  assert.equal(before.canTab, true);
  ax.desktop.AXFocusedUIElement = field;
  const after = ax.focusState(target);
  assert.equal(after.targetFocused, true);
  assert.equal(after.focusedId, target.control.id);
  assert(Number.isFinite(after.observedAt));
  assert(ax.reads.every(({ keys }) => !keys.includes("AXValue")));
  assert(!JSON.stringify(after).includes("private"));
  assert.deepEqual(ax.snapshot(), snapshot);
  assert.equal(ax.performed.length, 0);
});

test("focus identities tolerate geometry changes, but not target relabel/disable or a new window", (t) => {
  const ax = fixture(t),
    bound = target(ax);
  ax.desktop.AXFocusedUIElement = ax.button;
  ax.button.AXPosition.pair = [-450, 180];
  assert.equal(ax.focusState(bound).targetFocused, true);
  ax.button.AXTitle = "Different purpose";
  assert.equal(ax.focusState(bound), null);
  ax.button.AXTitle = "Save";
  ax.button.AXEnabled = false;
  assert.equal(ax.focusState(bound), null);
  ax.button.AXEnabled = true;
  ax.app.AXFocusedWindow = { ...ax.win };
  assert.equal(ax.focusState(bound), null);
});

test("unlisted focus identities are stable; editors are not safe Tab navigation surfaces", (t) => {
  const ax = fixture(t),
    bound = target(ax);
  const editor = ax.add({
    AXRole: "AXTextArea",
    AXTitle: "",
    AXValue: "private",
    writable: true,
  });
  ax.desktop.AXFocusedUIElement = editor;
  const a = ax.focusState(bound),
    b = ax.focusState(bound);
  assert.equal(a.focusedId, b.focusedId);
  assert.equal(a.canTab, false);
  ax.desktop.AXFocusedUIElement = ax.win;
  const document = ax.focusState(bound);
  assert.equal(document.canTab, true);
  assert.notEqual(document.focusedId, a.focusedId);
  editor.AXSubrole = "AXSecureTextField";
  ax.desktop.AXFocusedUIElement = editor;
  assert.equal(ax.focusState(bound), null);
});

test("native focus evidence is discarded on a focus race or modal occlusion", (t) => {
  const ax = fixture(t),
    bound = target(ax);
  const other = ax.add({ AXTitle: "Cancel" });
  ax.desktop.AXFocusedUIElement = ax.button;
  let reads = 0;
  ax.onFocus = () => {
    if (++reads === 4) ax.desktop.AXFocusedUIElement = other;
  };
  assert.equal(ax.focusState(bound), null);
  ax.onFocus = null;
  ax.overlay = other;
  assert.equal(ax.focusState(bound), null);
});

test("editable proof rejects non-text, secure, read-only, hidden, wrong-window and changing focus", (t) => {
  const ax = fixture(t);
  const field = ax.add({ AXRole: "AXTextArea", writable: true });
  ax.desktop.AXFocusedUIElement = field;
  for (const patch of [
    { AXRole: "AXRow" },
    { AXSubrole: "AXSecureTextField" },
    { AXEnabled: false },
    { AXHidden: true },
    { writable: false },
    { settableError: -1 },
    { pid: -1 },
    { AXWindow: { pid: field.pid } },
  ]) {
    const original = { ...field };
    Object.assign(field, patch);
    assert.equal(ax.editableFocus(), false, JSON.stringify(patch));
    for (const k of Object.keys(patch)) {
      if (k in original) field[k] = original[k];
      else delete field[k];
    }
  }
  let probes = 0;
  ax.onFocus = () => {
    if (++probes === 4) ax.desktop.AXFocusedUIElement = ax.button;
  };
  assert.equal(ax.editableFocus(), false);
  ax.onFocus = undefined;
  ax.desktop.AXFocusedUIElement = field;
  const control = new AbortController();
  control.abort();
  assert.equal(ax.editableFocus({ signal: control.signal }), false);
  ax.trusted = false;
  assert.equal(ax.editableFocus(), false);
});

test("macOS returns stable opaque IDs and absolute logical coordinates", (t) => {
  const ax = fixture(t);
  const first = target(ax);
  assert.deepEqual(target(ax), first);
  assert.deepEqual(first.control, {
    id: first.control.id,
    role: "button",
    name: "Save",
    x: -750,
    y: 75.5,
    width: 80,
    height: 30,
  });
  assert.doesNotMatch(JSON.stringify(first), /private window/);
  assert.deepEqual(ax.hits[0], [-710, 90.5]);
  assert.equal(ax.matches(first), true);
  assert.deepEqual(ax.performed, []);
  assert.equal(ax.press(first), true);
  assert.deepEqual(ax.performed, [[ax.button, "AXPress"]]);
  assert.equal(ax.press(first), false);
  assert.deepEqual(target(ax), first);
  ax.dispose();
  assert.equal(ax.press(first), false);
});

test("macOS omits sensitive labels, fields, hidden and off-window controls", (t) => {
  const ax = fixture(t);
  const field = ax.add({
    AXRole: "AXTextField",
    AXValue: "private",
    AXChildren: [ax.button],
  });
  ax.add({ AXHidden: true });
  ax.add({ AXEnabled: false });
  ax.add({ AXTitle: "sk-private" });
  ax.add({ AXTitle: "Bearer abc" });
  ax.add({ AXWindow: { ...ax.win } });
  ax.add({ AXTitle: "Off screen", AXPosition: { kind: 1, pair: [1000, 0] } });
  assert.deepEqual(
    ax.snapshot().controls.map((c) => c.name),
    ["Save"],
  );
  for (const { el, keys } of ax.reads) {
    assert.ok(!keys.includes("AXValue"));
    if (el === field || el === ax.win) assert.ok(!keys.includes("AXTitle"));
  }
});

test("macOS exposes search fields and labeled list rows as controls", (t) => {
  const ax = fixture(t);
  const search = ax.add({
    AXRole: "AXTextField",
    AXPosition: { kind: 1, pair: [-680, 20] },
    AXSize: { kind: 2, pair: [200, 28] },
    AXDescription: "搜索",
    AXPlaceholderValue: "搜索",
    AXValue: "private query",
    AXTitle: "typed search",
  });
  ax.add({
    AXRole: "AXTextField",
    AXSubrole: "AXSecureTextField",
    AXTitle: "Password",
    AXPosition: { kind: 1, pair: [-680, 60] },
    AXSize: { kind: 2, pair: [200, 28] },
  });
  const contact = {
    pid: ax.app.pid,
    AXRole: "AXStaticText",
    AXTitle: "王磊",
    AXWindow: ax.win,
    AXEnabled: true,
    AXPosition: { kind: 1, pair: [-670, 124] },
    AXSize: { kind: 2, pair: [60, 20] },
  };
  const row = ax.add({
    AXRole: "AXRow",
    AXTitle: undefined,
    AXPosition: { kind: 1, pair: [-750, 110] },
    AXSize: { kind: 2, pair: [300, 48] },
    AXChildren: [contact],
  });
  assert.ok(row);
  const snapshot = ax.snapshot();
  const byRole = Object.fromEntries(
    snapshot.controls.map((control) => [control.role, control]),
  );
  assert.equal(byRole.textfield?.name, "搜索");
  assert.equal(byRole.row?.name, "王磊");
  assert.equal(
    snapshot.controls.some((control) => control.name === "Password"),
    false,
  );
  for (const { el, keys } of ax.reads) {
    if (el === search) {
      assert.ok(!keys.includes("AXValue"));
      assert.ok(!keys.includes("AXTitle"));
    }
  }
});

test("macOS rejects stale data, other windows, overlays and unsupported actions", (t) => {
  const ax = fixture(t);
  const request = target(ax);
  for (const key of Object.keys(request.control)) {
    const control = { ...request.control, [key]: "changed" };
    assert.equal(ax.press({ ...request, control }), false);
  }
  for (const [obj, key, value] of [
    [ax, "trusted", false],
    [ax.app, "pid", process.pid],
    [ax.app, "AXFrontmost", false],
    [ax.app, "AXHidden", true],
    [ax.app, "AXFocusedWindow", { ...ax.win }],
    [ax.win, "AXMinimized", true],
    [ax.button, "AXTitle", "Send"],
    [ax.button, "AXHidden", true],
    [ax.button, "AXEnabled", false],
    [ax.button, "AXRole", "AXLink"],
    [ax.button, "actions", []],
    [ax.button.AXPosition.pair, 0, -749],
    [ax.button.AXSize.pair, 1, 31],
    [ax, "overlay", { ...ax.button }],
  ]) {
    const old = obj[key];
    obj[key] = value;
    assert.equal(ax.matches(request), false, key);
    assert.equal(ax.press(request), false, key);
    obj[key] = old;
  }
  assert.deepEqual(ax.performed, []);
});

test("macOS distinguishes replacement controls and invalidates failed observations", (t) => {
  const ax = fixture(t);
  const first = target(ax);
  ax.win.AXChildren[0] = { ...ax.button };
  const next = target(ax);
  assert.equal(next.window, first.window);
  assert.notEqual(next.control.id, first.control.id);
  assert.equal(ax.press(first), false);
  assert.equal(ax.matches(next), true);
  ax.trusted = false;
  assert.equal(ax.snapshot(), null);
  ax.trusted = true;
  assert.equal(ax.press(next), false);
  assert.deepEqual(ax.performed, []);
});

test("macOS accepts a caption only as a direct child of its control", (t) => {
  const ax = fixture(t);
  const request = target(ax);
  ax.overlay = { pid: ax.app.pid, AXRole: "AXStaticText", AXParent: ax.button };
  assert.equal(ax.matches(request), true);
  ax.overlay.AXRole = "AXLink";
  assert.equal(ax.matches(request), false);
  ax.overlay.AXRole = "AXImage";
  ax.overlay.AXParent = { ...ax.button };
  assert.equal(ax.matches(request), false);
  assert.deepEqual(ax.performed, []);
});

test("macOS stops after cancellation or lost focus at the last check, never retries a timeout", (t) => {
  const ax = fixture(t);
  const request = target(ax);
  const signal = { aborted: false };
  let n = 0;
  ax.onFocus = () => {
    if (++n === 2) signal.aborted = true;
  };
  assert.equal(ax.press({ ...request, signal }), false);
  n = 0;
  ax.onFocus = () => {
    if (++n === 2) ax.app.AXFrontmost = false;
  };
  assert.equal(ax.press(request), false);
  assert.deepEqual(ax.performed, []);
  ax.app.AXFrontmost = true;
  ax.result = -25204;
  assert.equal(ax.press(request), false);
  assert.equal(ax.press(request), false);
  assert.equal(ax.performed.length, 1);
});

test("macOS limits traversal and never presses non-buttons", (t) => {
  const ax = fixture(t);
  ax.button.AXRole = "AXLink";
  for (let i = 0; i < 400; i++) ax.add({ AXRole: "AXStaticText" });
  const request = target(ax);
  assert.equal(request.control.role, "link");
  assert.equal(
    ax.reads.filter(({ keys }) => keys.includes("AXSubrole")).length,
    256,
  );
  assert.equal(ax.matches(request), true);
  assert.equal(ax.press(request), false);
  assert.deepEqual(ax.performed, []);
});

test("typed native activation supports exposed AXPress links and reports dispatch, not outcome", (t) => {
  const ax = fixture(t);
  const link = ax.add({ AXRole: "AXLink", AXTitle: "Next" });
  const snapshot = ax.snapshot();
  const request = {
    window: snapshot.window,
    control: snapshot.controls.find((c) => c.name === "Next"),
  };
  assert.deepEqual(ax.activate(request), { status: "dispatched" });
  assert.deepEqual(ax.performed, [[link, "AXPress"]]);
  assert.deepEqual(ax.activate(request), { status: "not-dispatched" });
});

test("typed AX activation distinguishes unsupported actions from uncertain native results", (t) => {
  const ax = fixture(t);
  ax.button.actions = [];
  assert.deepEqual(ax.activate(target(ax)), { status: "not-dispatched" });
  assert.equal(ax.performed.length, 0);
  ax.button.actions = ["AXPress"];
  ax.result = -25202;
  assert.deepEqual(ax.activate(target(ax)), { status: "unknown" });
  assert.equal(ax.performed.length, 1);
});
