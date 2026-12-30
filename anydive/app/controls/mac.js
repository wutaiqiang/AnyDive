const { randomUUID } = require("node:crypto");
const { cleanName } = require("./map");

const roles = new Map([
  ["AXButton", "button"],
  ["AXLink", "link"],
  ["AXCheckBox", "checkbox"],
  ["AXTab", "tab"],
  ["AXTabButton", "tab"],
  ["AXRadioButton", "radio"],
  ["AXMenuItem", "menuitem"],
  ["AXSwitch", "switch"],
  ["AXTextField", "textfield"],
  ["AXTextArea", "textfield"],
  ["AXRow", "row"],
]);
const containers = new Set([
  "AXGroup",
  "AXToolbar",
  "AXWebArea",
  "AXScrollArea",
  "AXSplitGroup",
  "AXTabGroup",
  "AXRadioGroup",
  "AXSheet",
  "AXDrawer",
  "AXPopover",
  "AXList",
  "AXTable",
  "AXOutline",
  "AXRow",
  "AXCell",
  "AXGrid",
  "AXMenu",
]);
const fields = ["id", "role", "name", "x", "y", "width", "height"];
const same = (a, b) => fields.every((key) => a[key] === b?.[key]);

function createAdapter(lib, { hostPid = process.pid } = {}) {
  const bind = (prototype) => lib.func(prototype);
  const trusted = bind("bool AXIsProcessTrusted(void)");
  const system = bind("void *AXUIElementCreateSystemWide(void)");
  const getPid = bind("int AXUIElementGetPid(void *, _Out_ int *)");
  const timeout = bind("int AXUIElementSetMessagingTimeout(void *, float)");
  const attribute = bind(
    "int AXUIElementCopyAttributeValue(void *, void *, _Out_ void **)",
  );
  const multiple = bind(
    "int AXUIElementCopyMultipleAttributeValues(void *, void *, uint32_t, _Out_ void **)",
  );
  const children = bind(
    "int AXUIElementCopyAttributeValues(void *, void *, long, long, _Out_ void **)",
  );
  const hit = bind(
    "int AXUIElementCopyElementAtPosition(void *, float, float, _Out_ void **)",
  );
  const actions = bind("int AXUIElementCopyActionNames(void *, _Out_ void **)");
  const perform = bind("int AXUIElementPerformAction(void *, void *)");
  const settable = bind(
    "int AXUIElementIsAttributeSettable(void *, void *, _Out_ uint8_t *)",
  );
  const unbox = bind("bool AXValueGetValue(void *, uint32_t, void *)");
  const retain = bind("void *CFRetain(void *)");
  const release = bind("void CFRelease(void *)");
  const equal = bind("bool CFEqual(void *, void *)");
  const type = bind("unsigned long CFGetTypeID(void *)");
  const bool = bind("bool CFBooleanGetValue(void *)");
  const length = bind("long CFStringGetLength(void *)");
  const makeString = bind(
    "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
  );
  const getString = bind(
    "bool CFStringGetCString(void *, void *, long, uint32_t)",
  );
  const makeArray = bind("void *CFArrayCreate(void *, void **, long, void *)");
  const count = bind("long CFArrayGetCount(void *)");
  const at = bind("void *CFArrayGetValueAtIndex(void *, long)");
  const elementType = bind("unsigned long AXUIElementGetTypeID(void)")();
  const arrayType = bind("unsigned long CFArrayGetTypeID(void)")();
  const stringType = bind("unsigned long CFStringGetTypeID(void)")();
  const booleanType = bind("unsigned long CFBooleanGetTypeID(void)")();
  const valueType = bind("unsigned long AXValueGetTypeID(void)")();
  const utf8 = 0x08000100;

  function string(ref) {
    if (!ref || type(ref) !== stringType || length(ref) > 96) return "";
    const buf = Buffer.alloc(384);
    if (!getString(ref, buf, buf.length, utf8)) return "";
    const text = buf.toString("utf8", 0, buf.indexOf(0));
    return text.length === length(ref) ? text : "";
  }
  function flag(ref) {
    return ref != null && type(ref) === booleanType ? bool(ref) : null;
  }
  function pid(el) {
    const out = [0];
    return el && type(el) === elementType && !getPid(el, out) ? out[0] : 0;
  }
  function bounds(position, size) {
    const point = new Float64Array(2),
      extent = new Float64Array(2);
    if (
      !position ||
      !size ||
      type(position) !== valueType ||
      type(size) !== valueType ||
      !unbox(position, 1, point) ||
      !unbox(size, 2, extent)
    )
      return null;
    const [x, y] = point,
      [width, height] = extent;
    return [x, y, width, height].every(Number.isFinite) &&
      width > 0 &&
      height > 0
      ? { x, y, width, height }
      : null;
  }

  let saved;
  function dispose() {
    if (!saved) return;
    for (const { el } of saved.items) release(el);
    for (const { el } of saved.focused || []) release(el);
    release(saved.win);
    saved = undefined;
  }

  function run(target, press, signal, detailed = false) {
    const reading = target === null;
    const editing = target === "focused-editable";
    const focusReading = target?.focusRead === true;
    const fail =
      reading || focusReading
        ? null
        : detailed
          ? { status: "not-dispatched" }
          : false;
    let posted = false;
    const previousSnapshot = saved;
    const deadline = performance.now() + (reading ? 160 : 240);
    const owned = [],
      keys = new Map();
    function check() {
      if (signal?.aborted || performance.now() >= deadline)
        throw Error("AX cancelled");
    }
    function own(ref) {
      if (!ref) throw Error("Missing AX result");
      owned.push(ref);
      return ref;
    }
    function key(name) {
      if (!keys.has(name)) keys.set(name, own(makeString(null, name, utf8)));
      return keys.get(name);
    }
    function copy(fn, el, ...args) {
      check();
      const out = [null];
      if (fn(el, ...args, out)) return null;
      return own(out[0]);
    }
    function read(el, ...names) {
      const id = names.join();
      if (!keys.has(id))
        keys.set(id, own(makeArray(null, names.map(key), names.length, null)));
      const values = copy(multiple, el, keys.get(id), 0);
      if (
        !values ||
        type(values) !== arrayType ||
        count(values) !== names.length
      )
        return [];
      return names.map((_, i) => at(values, i));
    }

    try {
      check();
      if (!trusted()) return fail;
      const desktop = own(system());
      function focus() {
        const app = copy(attribute, desktop, key("AXFocusedApplication"));
        const owner = pid(app);
        if (
          owner <= 0 ||
          owner === process.pid ||
          owner === hostPid ||
          timeout(app, 0.04)
        )
          return null;
        const [front, hidden, win] = read(
          app,
          "AXFrontmost",
          "AXHidden",
          "AXFocusedWindow",
        );
        if (
          flag(front) !== true ||
          flag(hidden) !== false ||
          pid(win) !== owner ||
          timeout(win, 0.04)
        )
          return null;
        const [role, minimized, pos, size] = read(
          win,
          "AXRole",
          "AXMinimized",
          "AXPosition",
          "AXSize",
        );
        const rect = bounds(pos, size);
        if (!rect || string(role) !== "AXWindow" || flag(minimized))
          return null;
        return { win, owner, rect };
      }
      const active = focus();
      if (!active) return fail;
      const { win, owner, rect } = active;
      const current = saved && saved.owner === owner && equal(saved.win, win);
      function stillFocused() {
        const latest = focus();
        return (
          latest?.owner === owner &&
          equal(latest.win, win) &&
          Object.keys(rect).every((key) => rect[key] === latest.rect[key])
        );
      }
      if (editing) {
        // This is a dispatch-time fact, not a cached screenshot or the
        // planner's claim about focus. Never read or export the field value.
        const focused = copy(attribute, desktop, key("AXFocusedUIElement"));
        if (!focused || pid(focused) !== owner || timeout(focused, 0.04))
          return false;
        const [role, subrole, enabled, hidden, parent] = read(
          focused,
          "AXRole",
          "AXSubrole",
          "AXEnabled",
          "AXHidden",
          "AXWindow",
        );
        if (
          !["AXTextField", "AXTextArea"].includes(string(role)) ||
          string(subrole) === "AXSecureTextField" ||
          flag(enabled) !== true ||
          flag(hidden) === true ||
          pid(parent) !== owner ||
          !equal(parent, win)
        )
          return false;
        const writable = [0];
        check();
        if (settable(focused, key("AXValue"), writable) || writable[0] !== 1)
          return false;
        if (!stillFocused()) return false;
        const latest = copy(attribute, desktop, key("AXFocusedUIElement"));
        check();
        return !!latest && equal(focused, latest);
      }
      function hitControl(el, x, y, allowDescendant = false) {
        const top = copy(hit, desktop, x, y);
        if (!top) return false;
        if (equal(el, top)) return true;
        if (pid(top) !== owner || timeout(top, 0.04)) return false;
        const [kind, parent] = read(top, "AXRole", "AXParent");
        if (
          !["AXStaticText", "AXImage"].includes(string(kind)) ||
          pid(parent) !== owner
        )
          return false;
        if (equal(el, parent)) return true;
        if (!allowDescendant) return false;
        // A list row's label sits a couple of containers below the row
        // (AXRow > AXCell > AXStaticText); climb a few parents to confirm.
        let node = parent;
        for (let depth = 0; depth < 3 && node; depth++) {
          [node] = read(node, "AXParent");
          if (!node || pid(node) !== owner) return false;
          if (equal(el, node)) return true;
        }
        return false;
      }

      // Read a row's visible label from its children without ever touching
      // AXValue or secure text fields. Chat/contact lists expose names on a
      // static-text child nested one container below the row.
      function childLabel(el, depth = 0) {
        if (!el || pid(el) !== owner || timeout(el, 0.04)) return "";
        const [kind, sub, title, description] = read(
          el,
          "AXRole",
          "AXSubrole",
          "AXTitle",
          "AXDescription",
        );
        if (string(sub) === "AXSecureTextField") return "";
        const label = cleanName(string(title) || string(description));
        if (label) return label;
        if (depth >= 1 || !containers.has(string(kind))) return "";
        const list =
          copy(children, el, key("AXVisibleChildren"), 0, 4) ||
          copy(children, el, key("AXChildren"), 0, 4);
        if (!list || type(list) !== arrayType) return "";
        for (let i = 0; i < Math.min(count(list), 4); i++) {
          const found = childLabel(at(list, i), depth + 1);
          if (found) return found;
        }
        return "";
      }

      let rowLabels = 0;
      function inspect(el, enqueue) {
        if (pid(el) !== owner || timeout(el, 0.04)) return null;
        const [kind, sub, hidden, enabled] = read(
          el,
          "AXRole",
          "AXSubrole",
          "AXHidden",
          "AXEnabled",
        );
        const role = string(kind),
          subrole = string(sub);
        if (
          flag(hidden) ||
          flag(enabled) === false ||
          subrole === "AXSecureTextField"
        )
          return null;
        const row = role === "AXRow";
        let kids = null;
        if (containers.has(role)) {
          kids = enqueue?.(el);
          if (!row) return null;
        }
        if (!roles.has(role) || (flag(enabled) !== true && !row)) return null;
        const isField = role === "AXTextField" || role === "AXTextArea";
        const [parent, pos, size, ...labels] = read(
          el,
          "AXWindow",
          "AXPosition",
          "AXSize",
          ...(isField
            ? ["AXDescription", "AXPlaceholderValue"]
            : ["AXTitle", "AXDescription"]),
        );
        if (pid(parent) !== owner || !equal(win, parent)) return null;
        const box = bounds(pos, size);
        if (!box) return null;
        if (
          box.x < rect.x ||
          box.x + box.width > rect.x + rect.width ||
          box.y < rect.y ||
          box.y + box.height > rect.y + rect.height
        )
          return null;
        let raw = "";
        for (const value of labels) {
          raw = string(value);
          if (raw) break;
        }
        let name = cleanName(raw);
        if (!name && row && !kids && rowLabels < 12)
          kids =
            copy(children, el, key("AXVisibleChildren"), 0, 4) ||
            copy(children, el, key("AXChildren"), 0, 4);
        if (!name && row && kids && rowLabels < 12) {
          rowLabels++;
          for (let i = 0; i < Math.min(count(kids), 4); i++) {
            name = childLabel(at(kids, i));
            if (name) break;
          }
        }
        if (!name) return null;
        if (!hitControl(el, box.x + box.width / 2, box.y + box.height / 2, row))
          return null;
        const canonical =
          subrole === "AXSwitch"
            ? "switch"
            : subrole === "AXTabButton"
              ? "tab"
              : roles.get(role);
        return { role: canonical, name, ...box };
      }

      if (focusReading) {
        // The snapshot holds native element identities. Read only focused
        // identity/role, never AXValue, selected text or private window titles.
        if (!current || saved.used || target.window !== saved.id) return null;
        const item = saved.items.find(({ control }) =>
          same(control, target.control),
        );
        if (!item) return null;
        const live = inspect(item.el);
        // Geometry may move while tabbing; stable element + role/label matter.
        if (
          !live ||
          live.role !== item.control.role ||
          live.name !== item.control.name
        )
          return null;
        const focused = copy(attribute, desktop, key("AXFocusedUIElement"));
        if (!focused || pid(focused) !== owner || timeout(focused, 0.04))
          return null;
        const [kind, sub, enabled, hidden, parent] = read(
          focused,
          "AXRole",
          "AXSubrole",
          "AXEnabled",
          "AXHidden",
          "AXWindow",
        );
        if (
          string(sub) === "AXSecureTextField" ||
          flag(hidden) === true ||
          flag(enabled) === false ||
          (!equal(focused, win) &&
            (pid(parent) !== owner || !equal(parent, win)))
        )
          return null;
        let match = saved.items.find((row) => equal(row.el, focused));
        let id = match?.control.id;
        if (!id) {
          const observed = (saved.focused ||= []);
          match = observed.find((row) => equal(row.el, focused));
          if (!match) {
            if (observed.length >= 16) return null;
            match = { el: retain(focused), id: randomUUID() };
            observed.push(match);
          }
          id = match.id;
        }
        if (!stillFocused()) return null;
        const latest = copy(attribute, desktop, key("AXFocusedUIElement"));
        check();
        if (!latest || !equal(latest, focused)) return null;
        const role = string(kind);
        return {
          window: saved.id,
          focusedId: id,
          targetFocused: equal(focused, item.el),
          canTab:
            (roles.has(role) && role !== "AXTextArea") ||
            [
              "AXWebArea",
              "AXWindow",
              "AXGroup",
              "AXScrollArea",
              "AXToolbar",
            ].includes(role),
          observedAt: performance.now(),
        };
      }

      if (!reading) {
        if (!current || saved.used || target?.window !== saved.id) return fail;
        const item = saved.items.find(({ control }) =>
          same(control, target.control),
        );
        if (!item || (press && !detailed && item.control.role !== "button"))
          return fail;
        const { el, control } = item;
        const action = key("AXPress");
        if (control.role === "button" || (detailed && press)) {
          const list = copy(actions, el);
          if (!list || type(list) !== arrayType || count(list) > 64)
            return fail;
          let supported = false;
          for (let i = 0; i < count(list); i++)
            if (equal(at(list, i), action)) supported = true;
          if (!supported) return fail;
        }
        const live = inspect(el);
        if (
          !live ||
          !same({ id: control.id, ...live }, control) ||
          !stillFocused()
        )
          return fail;
        if (press) saved.used = true;
        check();
        if (!press) return true;
        posted = true;
        const ok = perform(el, action) === 0;
        return detailed ? { status: ok ? "dispatched" : "unknown" } : ok;
      }

      const queue = [],
        items = [];
      function enqueue(el) {
        const room = 256 - queue.length;
        if (!room) return null;
        const list =
          copy(children, el, key("AXVisibleChildren"), 0, room) ||
          copy(children, el, key("AXChildren"), 0, room);
        if (!list || type(list) !== arrayType) return null;
        for (let i = 0; i < Math.min(room, count(list)); i++)
          queue.push(at(list, i));
        return list;
      }
      enqueue(win);
      for (const el of queue) {
        if (items.length >= 64 || performance.now() > deadline - 30) break;
        const data = inspect(el, enqueue);
        if (!data || items.some((item) => equal(item.el, el))) continue;
        const previous =
          current && saved.items.find((item) => equal(item.el, el));
        items.push({
          el,
          control: { id: previous?.control.id ?? randomUUID(), ...data },
        });
      }
      if (!stillFocused()) return null;
      check();
      const id = current ? saved.id : randomUUID();
      dispose();
      saved = { owner, id, win: retain(win), items };
      for (const item of items) retain(item.el);
      return {
        window: id,
        controls: items.map(({ control }) => ({ ...control })),
      };
    } catch {
      return detailed && posted ? { status: "unknown" } : fail;
    } finally {
      if (reading && saved === previousSnapshot) dispose();
      while (owned.length) release(owned.pop());
    }
  }
  return {
    editableFocus: ({ signal } = {}) => run("focused-editable", false, signal),
    snapshot: ({ signal } = {}) => run(null, false, signal),
    matches: (target) => run(target ?? {}, false, target?.signal),
    press: (target) => run(target ?? {}, true, target?.signal),
    activate: (target) => run(target ?? {}, true, target?.signal, true),
    focusState: (target) =>
      run({ ...target, focusRead: true }, false, target?.signal),
    dispose,
  };
}

function loadAdapter(options) {
  if (process.type !== "utility" || !process.parentPort)
    throw Error("Native AX access requires the isolated utility process.");
  const lib = require("koffi").load(
    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",
  );
  return createAdapter(lib, options);
}
module.exports = { createAdapter, loadAdapter };
