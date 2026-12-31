// One place that describes what a desktop action means.
//
// The planner only sees screenshots, so every action is evaluated against the
// same questions: does it send input, does it invalidate the screenshot the
// planner is currently reading, does it need a browser, is it a toggle or a
// structural shortcut that must not repeat silently? Keeping these answers in
// one table replaces per-case keyword rules across the planner loop.

const MARKERS = new Set([
  "label",
  "box",
  "circle",
  "highlight",
  "arrow",
  "line",
  "clear",
]);
const PASSIVE = new Set(["observe", "inspect", "sleep", "wait", "display"]);
const POINTER = new Set([
  "click",
  "double",
  "right",
  "drag",
  "down",
  "up",
  "activate",
]);
const TEXT = new Set(["type", "paste"]);
const APP_SWITCH = new Set(["open", "switch", "open_url"]);
const TOGGLE_KEYS = new Set(["space", "volumeup", "volumedown", "mute"]);
const BROWSER_NAVIGATION = new Set([
  "meta+l",
  "meta+t",
  "meta+r",
  "meta+w",
  "meta+shift+t",
  "meta+shift+w",
  "meta+[",
  "meta+]",
  "ctrl+t",
  "ctrl+r",
  "ctrl+w",
  "ctrl+l",
]);
// Application bundle names that expose a browser address bar and tab model.
const BROWSERS = [
  "safari",
  "chrome",
  "googlechrome",
  "chromium",
  "microsoftedge",
  "edge",
  "firefox",
  "arc",
  "brave",
  "bravebrowser",
  "opera",
  "vivaldi",
  "360browser",
  "qqbrowser",
  "sogou",
  "quark",
  "yandex",
];

function normalizeChord(step) {
  const raw =
    typeof step?.text === "string" ? step.text.trim().toLowerCase() : "";
  if (!raw || !["hotkey", "press"].includes(step.action)) return "";
  return raw
    .replace(/^"(.*)"$/u, "$1")
    .split("+")
    .map((part) => {
      const key = part.trim();
      if (key === "cmd" || key === "command") return "meta";
      if (key === "control") return "ctrl";
      if (key === "option" || key === "opt") return "alt";
      if (key === "spacebar") return "space";
      return key;
    })
    .join("+");
}

// Tab is not one universal operation: distinguish controls, app-defined
// groups (browser tabs), and the OS app switcher. Include held modifiers so
// keydown/press/keyup cannot bypass the same observation boundary.
function navigationSteps(steps) {
  const held = new Set();
  const result = [];
  steps.forEach((step, index) => {
    if (!step) return;
    if (step.action === "keydown") held.add(step.text);
    if (step.action === "keyup") held.delete(step.text);
    if (step.action === "release") held.clear();
    const chord = normalizeChord(step);
    if (!chord) return;
    const parts = new Set([...held, ...chord.split("+")]);
    if (!parts.delete("tab")) return;
    parts.delete("shift");
    const kind = !parts.size
      ? "control"
      : parts.size === 1 && parts.has("ctrl")
        ? "group"
        : parts.size === 1 && (parts.has("meta") || parts.has("alt"))
          ? "app"
          : null;
    if (kind)
      result.push({
        index,
        kind,
        chord: [...new Set([...held, ...chord.split("+")])].join("+"),
      });
  });
  return result;
}

function normalizedApp(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\.app$/u, "")
    .replace(/[\s._-]+/gu, "");
}

// Capability model for the foreground app. Unknown apps return browser:null so
// a missing AX/app probe never blocks a valid command.
function capabilities(app) {
  const value = normalizedApp(app);
  if (!value) return { known: false, browser: null, addressBar: null };
  const browser = BROWSERS.some((name) => value.includes(name));
  return { known: true, browser, addressBar: browser };
}

function knownBrowser(app) {
  return (
    BROWSERS.includes(normalizedApp(app)) ||
    !!require("../browser-tabs").browserFor(app)
  );
}

// A shortcut is not a browser identity: Cmd+T also exists in terminals and
// editors. Bind only the explicit URL-navigation batch, not ordinary URL
// messages or every use of a shared shortcut, to a measured browser.
function browserNavigationInput(steps) {
  return steps.some(
    (step, index) =>
      /^(?:meta|ctrl)\+(?:t|l)$/u.test(normalizeChord(step)) &&
      steps
        .slice(index + 1)
        .some(
          (next) => TEXT.has(next.action) && /^https?:\/\//iu.test(next.text),
        ),
  );
}

function browserNavigationPrecondition(steps, { app } = {}) {
  if (!browserNavigationInput(steps) || knownBrowser(app)) return null;
  return {
    code: "browser-target-unverified",
    reason: `This batch would type a website URL, but the measured foreground is ${app || "unknown"}, not a verified browser. No URL or submit key may be sent there.`,
    hint: "Use the supplied open_url interface for the requested website, or focus/switch a known browser in a separate batch, verify its native foreground identity, then navigate. Do not paste into the current chat or clear its draft.",
  };
}

function describe(step) {
  const action = step?.action || "";
  const chord = normalizeChord(step);
  const input =
    !MARKERS.has(action) &&
    !PASSIVE.has(action) &&
    action !== "move" &&
    action !== "done";
  const pointer = POINTER.has(action);
  const text = TEXT.has(action);
  const appSwitch =
    APP_SWITCH.has(action) || navigationSteps([step])[0]?.kind === "app";
  const focus = action === "focus";
  const scroll = action === "scroll";
  const submit = action === "press" && step?.text === "enter";
  const browserNavigation =
    ["hotkey", "press"].includes(action) && BROWSER_NAVIGATION.has(chord);
  const addressBar =
    ["hotkey", "press"].includes(action) && /^(?:meta|ctrl)\+l$/u.test(chord);
  const toggle =
    (action === "press" && TOGGLE_KEYS.has(chord)) ||
    (action === "hotkey" && TOGGLE_KEYS.has(chord));
  return {
    action,
    chord,
    input,
    pointer,
    text,
    appSwitch,
    focus,
    scroll,
    browserNavigation,
    submit,
    addressBar,
    toggle,
  };
}

// Narrow dependency proof, NOT a general input/approval bypass. A fresh tab
// establishes its own address field and leaves the unresolved old page alone.
// Existing repeat, effect, context and permission checks still run afterward.
function independentNavigation(steps, { app, platform } = {}) {
  if (
    // General capability hints accept partial names; a dependency exception
    // needs a positive native identity. "Ledger Live" contains "edge", but
    // must never inherit the new-tab/address-field proof of a browser.
    !knownBrowser(app) ||
    !["darwin", "win32", "linux"].includes(platform) ||
    steps.length < 3 ||
    steps.some((step) => step.deletion) ||
    normalizeChord(steps[0]) !==
      (platform === "darwin" ? "meta+t" : "ctrl+t") ||
    !TEXT.has(steps[1].action) ||
    steps[2].action !== "press" ||
    normalizeChord(steps[2]) !== "enter" ||
    passiveTailMs(steps.slice(3)) == null
  )
    return false;
  const text = steps[1].text;
  if (
    typeof text !== "string" ||
    !/^https?:\/\//iu.test(text) ||
    /[\s\p{Cc}]/u.test(text)
  )
    return false;
  try {
    const url = new URL(text);
    return !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

// Relative wait compiles to sleep; absolute wait_until retains internal wait.
// This exception accepts only a bounded observation tail, never another input.
function passiveTailMs(steps, now = performance.now()) {
  let total = 0;
  for (const step of steps) {
    if (step.action === "inspect") continue;
    if (
      !["sleep", "observe", "wait"].includes(step.action) ||
      !Number.isSafeInteger(step.ms) ||
      step.ms < 0
    )
      return null;
    const ms = step.action === "wait" ? Math.max(0, step.ms - now) : step.ms;
    total += ms;
    if (total > 5000) return null;
  }
  return total;
}

// A precondition failure means the action cannot work in the current app. It
// is returned to the model with the reason instead of being dispatched.
function precondition(step, context = {}) {
  const sem = describe(step);
  if (step.focusAnchor && capabilities(context.app).browser !== true)
    return {
      code: "browser-only",
      reason: "focusclick requires a verified foreground browser.",
      hint: "Use focus for window activation; never guess a blank anchor in another app.",
    };
  if (sem.addressBar) {
    const cap = capabilities(context.app);
    if (cap.known && !cap.browser)
      return {
        code: "browser-only",
        reason: `The address-bar shortcut (${sem.chord}) only works in a web browser, but ${context.app} is frontmost.`,
        hint: "Use the visible controls of the current app, or switch to the browser first.",
      };
  }
  if (sem.focus && context.platform && context.platform !== "darwin")
    return {
      code: "platform",
      reason: "The focus command is only available on macOS.",
      hint: "Use the visible window controls or switch NAME instead.",
    };
  return null;
}

// Locate the first point where a batch must stop so the planner can see the
// result of the previous action. A single batch cannot safely act on a page
// state that an earlier click, navigation or app switch has not shown yet.
function barrier(steps) {
  const { isFocusNavigation, continuation } = require("./focus-navigation");
  let appPending = false;
  let mutationPending = false;
  let scrollPending = false;
  let togglePending = false;
  let navigationPending = false;
  let multilinePending = false;
  let focusSequence = false,
    focusSubmitted = false;
  const navigation = new Map(navigationSteps(steps).map((s) => [s.index, s]));
  for (let i = 0; i < steps.length; i++) {
    const sem = describe(steps[i]);
    const releasing = ["keyup", "release"].includes(sem.action);
    if (multilinePending && sem.input && !releasing)
      return { index: i, reason: "multiline-draft" };
    // A second bound field is another local focus stage, not an unknown
    // click. The executor reacquires native identity in the SAME window.
    // Submission/activation still ends the predictable part of the workflow.
    const focusContinuation =
      focusSequence &&
      !focusSubmitted &&
      (isFocusNavigation(steps[i]) || continuation(steps[i]));
    if (
      i > 0 &&
      require("./structured-actions").isStructured(steps[i]) &&
      steps.slice(0, i).some((s) => describe(s).input) &&
      !focusContinuation
    )
      return { index: i, reason: "structured-target" };
    if (
      i > 0 &&
      steps.slice(0, i).some(require("./structured-actions").isStructured) &&
      sem.input &&
      !focusContinuation
    )
      return { index: i, reason: "structured-result" };
    if (i > 0) {
      if (
        navigationPending &&
        !releasing &&
        (sem.input || sem.action === "move" || sem.action === "done")
      )
        return { index: i, reason: "keyboard-navigation" };
      // A click, submit or navigation may have changed the page or focus.
      // Browser navigation shortcuts and app switches read that new state,
      // so wait for a fresh screenshot instead of acting on a stale frame.
      if (appPending && sem.input && !releasing)
        return { index: i, reason: "app-switch" };
      if (mutationPending && sem.toggle) return { index: i, reason: "toggle" };
      if (mutationPending && (sem.appSwitch || sem.focus))
        return { index: i, reason: "app-switch" };
      if (mutationPending && sem.browserNavigation)
        return { index: i, reason: "navigation" };
      if (mutationPending && sem.scroll) return { index: i, reason: "scroll" };
      // A scroll changes what is readable on screen. Give the planner a fresh
      // frame before it scrolls again or acts on content, so it can read in
      // order instead of jumping to the bottom in one blind batch.
      if (
        scrollPending &&
        (sem.scroll || sem.pointer || sem.text || sem.submit || sem.toggle)
      )
        return { index: i, reason: "scroll" };
      if (togglePending && sem.toggle) return { index: i, reason: "toggle" };
    }
    if (sem.appSwitch || sem.focus) appPending = true;
    if (require("./text-input").multiline(steps[i])) multilinePending = true;
    if (navigation.has(i)) navigationPending = true;
    if (isFocusNavigation(steps[i])) focusSequence = true;
    else if (focusSequence && ["enter", "space"].includes(sem.chord))
      focusSubmitted = true;
    if (sem.pointer || sem.submit || sem.browserNavigation)
      mutationPending = true;
    if (sem.scroll) scrollPending = true;
    if (sem.toggle) togglePending = true;
  }
  return null;
}

// Stable identity for repetition checks. Coordinates and text are included so
// a different target on the same screen is never mistaken for a repeat.
function signature(step) {
  const action = step?.action || "";
  const sem = describe(step);
  if (require("./focus-navigation").isFocusNavigation(step))
    return `${action}:${step.controlIdentity || String(step.text || "").trim()}`;
  if (["hotkey", "press"].includes(action)) return `${action}:${sem.chord}`;
  if (["open", "switch", "open_url", "focus"].includes(action))
    return `${action}:${String(step.text || "")
      .trim()
      .toLowerCase()}`;
  if (["click", "double", "right", "drag"].includes(action))
    return `${action}:${Math.round(Number(step.x) || 0)},${Math.round(Number(step.y) || 0)}`;
  if (["type", "paste"].includes(action))
    return `${action}:${String(step.text || "").slice(0, 60)}`;
  if (action === "scroll") return `scroll:${step.dy ?? 0},${step.dx ?? 0}`;
  return action;
}

// Structural shortcuts are single-shot inside a task unless the structured
// intent asks for several (for example "关闭所有标签页"). Repetition of a
// shortcut is not inferred from wording; it comes from parsed intent quantity.
function repeatKind(step) {
  const sem = describe(step);
  if (sem.chord === "meta+w" || sem.chord === "ctrl+w") return "close";
  if (
    sem.chord === "meta+r" ||
    sem.chord === "ctrl+r" ||
    (sem.action === "press" && sem.chord === "f5")
  )
    return "reload";
  if (sem.chord === "meta+t" || sem.chord === "ctrl+t") return "newTab";
  if (sem.chord === "meta+f" || sem.chord === "ctrl+f") return "find";
  if (sem.chord === "meta+l" || sem.chord === "ctrl+l") return "address";
  if (sem.chord === "meta+q" || sem.chord === "ctrl+q") return "quit";
  return "";
}

function isConsequential(step) {
  return describe(step).input;
}

module.exports = {
  navigationSteps,
  PASSIVE,
  MARKERS,
  describe,
  capabilities,
  precondition,
  barrier,
  signature,
  repeatKind,
  isConsequential,
  normalizeChord,
  independentNavigation,
  passiveTailMs,
  knownBrowser,
  browserNavigationInput,
  browserNavigationPrecondition,
};
