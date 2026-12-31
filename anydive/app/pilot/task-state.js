// Structured task state: goal → expectations → evidence → completion.
//
// A task no longer relies on wording rules for every case. The goal is parsed
// once into a compact intent with explicit expectations (open an app, open a
// URL, close one page, reload, toggle playback). Executed actions are matched
// against those expectations, and repeated actions are governed by observed
// effects (did the screen change?) and structural semantics (a close shortcut
// is single-shot unless the intent explicitly asks for several).
const {
  describe,
  capabilities,
  precondition,
  browserNavigationPrecondition,
  signature,
  repeatKind,
} = require("./action-semantics");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { ScrollFeedback } = require("./scroll-feedback");
const { KeyboardNavigation } = require("./keyboard-navigation");
const { validCompletion } = require("./completion-contract");
const { normalizeUrl } = require("../browser-tabs");
const pageAddress = (value) => normalizeUrl(value, { preserveFragment: true });
const {
  aliasesOf,
  normalize,
  installed,
  known,
  website,
} = require("../applications");

// Address/find shortcuts prepare an input, not a whole navigation/search.
// Compare their actual typed destination, without retaining it in telemetry.
// Changing a wait, expectation or comment must not disguise the same retry.
function preparedTarget(steps, kind) {
  if (!["address", "find"].includes(kind)) return null;
  const start = steps.findIndex((step) => repeatKind(step) === kind);
  if (start < 0) return null;
  const text = [];
  for (const step of steps.slice(start + 1)) {
    if (["type", "paste"].includes(step.action)) text.push(step.text);
    else if (!text.length && describe(step).chord === "meta+a") continue;
    else if (describe(step).input) break;
  }
  return text.length
    ? createHash("sha256").update(text.join("")).digest("hex")
    : null;
}

const actionVerbs =
  /(?:打开|開啟|开启|启动|啟動|关闭|關閉|点击|點擊|点开|點開|搜索|查找|输入|輸入|发送|發送|发给|複製|复制|切换|切換|选择|選擇|播放|暂停|暫停|刷新|滚动|滾動|open|launch|click|close|search|type|send|copy|switch|play|pause|refresh|reload|scroll)/iu;
const compound =
  /[，,;；]|然后|然後|随后|隨後|并且|並且|而且|接着|接著|之后|之後|\bthen\b|\band\b|\bafter\b|\bfollowed by\b/iu;
const numerals = {
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};
const CLOSE_OBJECT =
  /^(?:(?:这个|那個|那个|当前|當前|the|this|全部|所有)\s*)?(?:\d+|[一二两兩三四五六七八九十]\s*(?:个|個))?\s*(?:网页|網頁|页面|頁面|标签页|標籤頁|标签|標籤|窗口|tab|window|page|webpage|浏览器|瀏覽器|tabs|windows)?$/u;
const MEDIA_VERB =
  /^(?:请|請|请把|把|帮我|幫我)?\s*(播放|暂停|暫停|继续播放|繼續播放|停止播放|play|pause|resume)\s*(?:这个|這個|这|這|the)?\s*(视频|影片|电影|電影|音乐|音樂|音频|音訊|video|movie|music)?$/iu;
const scrollDown =
  /(?:往下|向下|下移|下滚|下滑|往下滑|向下滑|往下滚|向下滚|往下移|向下移|page\s*down|scroll\s*(?:down|wheel)|\bdown(?:ward)?\b)/iu;
const scrollUp =
  /(?:往上|向上|上移|上滚|上滑|往上滑|向上滑|往上滚|向上滚|往上移|向上移|page\s*up|scroll\s*up|\bup(?:ward)?\b)/iu;
const scrollWord =
  /(?:滑动|滚动|滑|滚|移动|挪动|翻页|scroll|page\s*(?:down|up))/iu;
const scrollMeta =
  /(?:操作|没做好|不好用|不行|不对|有问题|怎么|为什么|如何|什么|说过|之前|一直|太快|太多|吗|？|\?)/u;
const scrollSmall =
  /(?:一点|一下|一点点|稍微|些许|少量|小步|别太多|别滑多|别滚多|不要太多|不要滑多|a\s+little|a\s+bit|slightly)/iu;
const scrollFull =
  /(?:到底|到顶|到头|一屏|整页|整个页面|整个网页|全部|full\s*page|\bbottom\b|\btop\b)/iu;
// A named destination is not a displacement contract. Leave these to the
// semantic arrival eye; changed pixels alone must never mean target reached.
const scrollSeek =
  /(?:直到|直至|找到|找出|寻找|看到|看见|定位|\buntil\b|\bfind\b|\blocate\b|\breach\b|\blooking for\b)/iu;

function cleanGoal(goal) {
  const raw = String(goal || "")
    .trim()
    .replace(/[。.!！?？]+$/u, "")
    .replace(/\s+/g, " ");
  if (!raw || raw.includes("\n") || /User update:/i.test(raw)) return "";
  return raw;
}

function cleanTarget(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(
      /\b(?:the|app|application|website|web|site)\b|网页版|網頁版|网页端|網頁端|网页|網頁|网站|網站|应用|應用|本地版/gu,
      "",
    )
    .replace(/[\s"'“”‘’]+/gu, "");
}

function parseUrl(text) {
  const value = String(text || "").trim();
  if (!/^https?:\/\//iu.test(value)) return null;
  try {
    const url = new URL(value);
    return url.host.replace(/^www\./iu, "") + url.pathname.replace(/\/+$/u, "");
  } catch {
    return null;
  }
}

function sameTarget(a, b) {
  const ua = parseUrl(a);
  const ub = parseUrl(b);
  if (ua && ub)
    return ua === ub || ua.startsWith(ub + "/") || ub.startsWith(ua + "/");
  const x = cleanTarget(a);
  const y = cleanTarget(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x);
}

function expandAppNames(value) {
  const out = new Set();
  const add = (raw) => {
    const name = normalize(raw);
    if (!name) return;
    out.add(name);
    const compact = name.replace(/[\s._-]+/gu, "");
    if (compact) out.add(compact);
  };
  add(value);
  for (const alias of aliasesOf(value)) add(alias);
  return out;
}

// Compare the spoken app target with the frontmost bundle name. Returns true
// (match), false (confident mismatch) or null (cannot tell, so the caller
// must not assume a mistake).
function appMatch(target, app) {
  const raw = String(target || "").trim();
  if (!raw) return null;
  const actual = normalize(app);
  if (!actual) return null;
  // Some application names contain words such as "App". Compare the exact
  // normalized name before stripping conversational qualifiers; otherwise
  // an explicit launch of "My Custom App" can never be acknowledged.
  if (normalize(raw) === actual) return true;
  const actualNames = expandAppNames(actual);
  let recognized = false;
  for (const wanted of new Set([normalize(raw), normalize(cleanTarget(raw))])) {
    if (!wanted) continue;
    for (const name of expandAppNames(wanted))
      if (actualNames.has(name)) return true;
    recognized ||= known(wanted);
    try {
      const entry = installed.find?.(wanted);
      if (entry === null) return null; // ambiguous catalog name
      if (entry?.path) {
        recognized = true;
        const bundle = normalize(path.basename(entry.path, ".app"));
        for (const name of expandAppNames(bundle))
          if (actualNames.has(name)) return true;
      }
    } catch {}
  }
  return recognized ? false : null;
}

function knownApplication(target) {
  for (const name of new Set([
    normalize(target),
    normalize(cleanTarget(target)),
  ])) {
    if (!name) continue;
    try {
      if (installed.find?.(name)?.path) return true;
    } catch {}
    // A generic "open this page" is not an application launch. Sites which
    // legitimately fall back to a browser also need their own URL evidence,
    // not an impossible requirement that the site name be a native app.
    if (known(name) && !website(name)) return true;
  }
  return false;
}

function quantityOf(goal) {
  if (/全部|所有|整个|整個|\ball\b|\bevery\b|\beverything\b/iu.test(goal))
    return { mode: "all", count: Infinity };
  const match =
    /(\d+|[一二两兩三四五六七八九十])\s*(?:个|個|次|遍|张|張|页|頁|标签|標籤|窗口|tab|tabs|window|windows)/iu.exec(
      goal,
    );
  if (match) {
    const count = numerals[match[1]] ?? Number(match[1]);
    if (Number.isFinite(count) && count > 0) return { mode: "count", count };
  }
  return { mode: "one", count: 1 };
}

// Parse the goal into a compact structured intent. Anything compound or
// unrecognized stays "general" so the planner keeps full control.
function parseIntent(goal) {
  const raw = cleanGoal(goal);
  if (!raw || compound.test(raw)) return { kind: "general", goal: raw };
  if (scrollSeek.test(raw)) return { kind: "general", goal: raw };
  const open =
    /^(?:请|請)?(?:打开|開啟|开启|启动|啟動|切换到|切換到|切到|切换|切換|去|进入|進入|open|launch|switch to|switch|go to)\s*(?:一下)?\s*(.+)$/iu.exec(
      raw,
    );
  if (open) {
    const target = open[1].trim();
    if (
      target &&
      target.length <= 120 &&
      !actionVerbs.test(target) &&
      !scrollDown.test(target) &&
      !scrollUp.test(target)
    ) {
      const url =
        /^https?:\/\//iu.test(target) ||
        /网页版|網頁版|网页端|網頁端|网站|網站|website|\bweb\b/iu.test(target);
      return {
        kind: "open",
        target,
        url,
        quantity: quantityOf(raw),
        goal: raw,
      };
    }
    return { kind: "general", goal: raw };
  }
  const close = /^(?:请|請)?(?:关闭|關閉|关掉|關掉|close)\s*(.*)$/iu.exec(raw);
  if (close && CLOSE_OBJECT.test(close[1].trim()))
    return { kind: "close", quantity: quantityOf(raw), goal: raw };
  if (
    /^(?:请|請)?(?:刷新|重新加载|重新載入|refresh|reload)(?:一下|这个页面|這個頁面|网页|網頁|页面|頁面|page)?$/iu.test(
      raw,
    )
  )
    return { kind: "reload", quantity: { mode: "one", count: 1 }, goal: raw };
  const media = MEDIA_VERB.exec(raw);
  if (media)
    return {
      kind: "media",
      state: /暂停|暫停|停止|pause/iu.test(media[1]) ? "paused" : "playing",
      goal: raw,
    };
  // A short scroll instruction is one explicit action, not an open-ended
  // "keep scrolling until it looks right" loop. Parse the direction and
  // whether the user asked for a small nudge or a full-page jump.
  const down = scrollDown.test(raw);
  const up = scrollUp.test(raw);
  if (
    raw.length <= 60 &&
    !scrollMeta.test(raw) &&
    !scrollSeek.test(raw) &&
    down !== up &&
    (scrollWord.test(raw) || down || up)
  )
    return {
      kind: "scroll",
      direction: down ? "down" : "up",
      amount: scrollFull.test(raw) && !scrollSmall.test(raw) ? "all" : "one",
      goal: raw,
    };
  return { kind: "general", goal: raw };
}

function expectationsFor(intent) {
  if (intent.kind === "open")
    return [
      {
        kind: intent.url ? "open-url" : "open",
        target:
          intent.url && !/^https?:\/\//iu.test(intent.target)
            ? cleanTarget(intent.target)
            : intent.target,
        url: intent.url,
        done: false,
      },
    ];
  if (intent.kind === "close")
    return [
      { kind: "close", quantity: intent.quantity, progress: 0, done: false },
    ];
  if (intent.kind === "reload") return [{ kind: "reload", done: false }];
  if (intent.kind === "media")
    return [
      {
        kind: "media",
        state: intent.state,
        done: false,
      },
    ];
  if (intent.kind === "scroll")
    return [
      {
        kind: "scroll",
        direction: intent.direction,
        amount: intent.amount,
        done: false,
      },
    ];
  return [];
}

function matchesOpen(step, expectation) {
  if (expectation.kind === "open-url") {
    if (step.action !== "open_url") return false;
    // "打开小红书网页版" only names the site; any URL the model opens for
    // that explicit website request satisfies it.
    if (expectation.url && !/^https?:\/\//iu.test(expectation.target))
      return true;
    return sameTarget(step.text, expectation.target);
  }
  if (!["open", "switch", "open_url"].includes(step.action)) return false;
  return sameTarget(step.text, expectation.target);
}

const keyboardActions = new Set([
  "press",
  "hotkey",
  "keydown",
  "keyup",
  "type",
  "paste",
]);

// True when a batch only sent keyboard input to the frontmost app. If the
// next screenshot is unchanged, the app may not have keyboard focus — the
// classic reason a planner is tempted to click the page content.
function keyboardBatch(steps) {
  let keyboard = false;
  for (const step of steps) {
    const sem = describe(step);
    if (sem.pointer || sem.appSwitch || sem.focus) return false;
    if (keyboardActions.has(step.action)) keyboard = true;
  }
  return keyboard;
}

function singlePointClick(steps) {
  if (steps.some((step) => step.action === "move")) return false;
  const active = steps.filter((step) => describe(step).input);
  return (
    active.length === 1 &&
    ["click", "double", "right"].includes(active[0].action)
  );
}

class TaskState {
  constructor(
    goal,
    {
      clock = () => performance.now(),
      app = null,
      completion,
      compound = false,
    } = {},
  ) {
    this.clock = clock;
    this.app = app;
    this.setGoal(goal, { app, completion, compound });
  }
  setGoal(goal, { app = this.app, completion, compound = false } = {}) {
    this.rawGoal = String(goal || "");
    this.goal = cleanGoal(goal);
    this.outputRequired = compound;
    this.intent = compound
      ? { kind: "general", goal: this.goal }
      : validCompletion(completion)
        ? { ...completion, goal: this.goal }
        : parseIntent(this.goal);
    this.expectations = expectationsFor(this.intent);
    this.app = app;
    this.kinds = new Map();
    this.toggles = new Map();
    this.blocks = new Map();
    this.pending = null;
    this.lastDigest = undefined;
    this.screenChanged = undefined;
    this.ledger = [];
    this.achieved = null;
    this.focusHint = false;
    this.focusRestored = false;
    this.restoreFocus = false;
    this.openDispatched = false;
    this.openAttempted = false;
    this.scrollFeedback = new ScrollFeedback({ clock: this.clock });
    this.keyboardNavigation = new KeyboardNavigation();
    this.selectionPrepared = false;
    this.repair = null;
    this.mediaState = "uncertain";
    this.mediaAttempts = 0;
    this.mediaPreparations = 0;
  }
  blocked(key, reason, { pause = false } = {}) {
    const seen = (this.blocks.get(key) || 0) + 1;
    this.blocks.set(key, seen);
    return {
      block: true,
      code: key,
      reason,
      replan: seen === 1 && !pause,
      pause: pause || seen >= 2,
    };
  }
  requireOutput() {
    // A substep may still need foreground/scroll/focus verification, but may
    // no longer terminate a task that also owes output. Keep safety ledgers.
    this.outputRequired = true;
    this.achieved = null;
  }
  observe({
    digest,
    app,
    foreground = app,
    page,
    screenChanged,
    sample,
    frame,
    frameTime,
    display,
    identity,
    image,
  } = {}) {
    // A new frame revokes the prior player observation. Video motion is not
    // evidence of playing/paused; only the independent control-state eye may
    // fill this slot for the current frame.
    if (this.intent.kind === "media") {
      this.mediaState = "uncertain";
      for (const expected of this.expectations) expected.done = false;
    }
    const scrollResult = this.scrollFeedback.observe(sample, {
      page,
      app,
      frameTime,
      display,
      identity,
      image,
    });
    for (const expected of this.expectations)
      if (expected.kind === "scroll" && expected.amount === "one")
        expected.done = scrollResult === "moved";
    let changed = screenChanged;
    if (
      changed === undefined &&
      digest !== undefined &&
      this.lastDigest !== undefined
    )
      changed = digest !== this.lastDigest;
    if (digest !== undefined) this.lastDigest = digest;
    if (app) this.app = app;
    this.screenChanged = changed;
    this.keyboardNavigation.observe({ frame, screenChanged: changed });
    if (this.intent.url) this.verifyPage(page);
    // An app open/switch only counts as achieved once the frontmost app
    // matches the goal target. Until then keep a repair hint so the planner
    // restores the intended focus without closing user-owned work.
    const expectation = this.expectations.find((e) => e.kind === "open");
    if (foreground) {
      const match = appMatch(this.intent.target, foreground);
      if (expectation && match === true) {
        expectation.done = true;
        this.openDispatched = false;
        this.repair = null;
      } else if (expectation) {
        const previouslyObserved = expectation.done;
        expectation.done = false;
        if (this.openDispatched || previouslyObserved) {
          this.openDispatched = true;
          this.repair =
            match === false
              ? { expected: this.intent.target, actual: foreground }
              : null;
        }
      }
    } else if (expectation?.done) {
      expectation.done = false;
      this.achieved = null;
    }
    const pending = this.pending;
    if (pending) {
      if (pending.screenChanged === null)
        pending.screenChanged = changed ?? null;
      if (pending.toggle) {
        const toggle = this.toggles.get(pending.toggle);
        if (toggle && toggle.screenChanged === null)
          toggle.screenChanged = changed ?? null;
      }
      this.pending = null;
    }
    if (pending?.keyboardOnly && changed === false) {
      // Keyboard input did not reach the app: restore window focus without a
      // click and tell the planner not to click content to focus.
      this.focusHint = true;
      this.restoreFocus = true;
      this.focusRestored = false;
    } else if (changed === true) {
      this.focusHint = false;
      this.focusRestored = false;
    }
    const completion = this.completion();
    if (completion) return completion;
    return this.repair ? { repair: this.repair } : null;
  }
  // Called after a batch was dispatched: refuse to mark a simple app goal
  // complete when a different app is frontmost. The caller replans with
  // repairHintText() instead of reporting success.
  foregroundMatches(app) {
    return (
      this.intent.kind === "open" &&
      !this.intent.url &&
      appMatch(this.intent.target, app) === true
    );
  }
  verifyOpen(app) {
    if (this.intent.kind !== "open" || this.intent.url) return null;
    const expectation = this.expectations.find((e) => e.kind === "open");
    if (!expectation) return this.repair;
    if (!app) {
      expectation.done = false;
      this.achieved = null;
      return this.repair;
    }
    if (this.foregroundMatches(app)) {
      expectation.done = true;
      this.openDispatched = false;
      this.repair = null;
      return null;
    }
    expectation.done = false;
    this.openDispatched = true;
    this.repair =
      appMatch(this.intent.target, app) === false
        ? { expected: this.intent.target, actual: app }
        : null;
    return this.repair;
  }
  needsForegroundVerification() {
    if (this.intent.kind === "open" && this.intent.url)
      return !this.expectations.every((expectation) => expectation.done);
    return (
      this.intent.kind === "open" &&
      !this.intent.url &&
      (this.openAttempted || knownApplication(this.intent.target)) &&
      !this.expectations.every((expectation) => expectation.done)
    );
  }
  verifyPage(page) {
    if (this.intent.kind !== "open" || !this.intent.url) return;
    const expectation = this.expectations.find((e) => e.kind === "open-url");
    if (!expectation) return;
    const target = expectation.pendingUrl || pageAddress(expectation.target);
    const explicit = pageAddress(expectation.target);
    const actual = pageAddress(page?.url);
    expectation.done =
      !!target &&
      !!actual &&
      target === actual &&
      (!explicit || explicit === actual);
    if (expectation.done) {
      this.openDispatched = false;
      this.repair = null;
    } else this.achieved = null;
  }
  repairHintText() {
    if (!this.repair) return null;
    const { expected, actual } = this.repair;
    return (
      `The goal is to open ${expected}, but ${actual} is frontmost. ` +
      `Restore the intended foreground with switch ${expected}, then inspect. Only close an extra tab/window or undo an edit if the action receipt proves the agent created that specific reversible effect; never close user-owned work or blindly send undo. ` +
      `A sent message or payment is not rolled back by switching apps; report it and ask about supported recovery. ` +
      `Do not report the goal complete until ${expected} is frontmost.`
    );
  }
  scrollIntent() {
    if (this.intent.kind === "scroll") return this.intent;
    const latest = String(this.rawGoal || "")
      .split(/\nUser update:\s*/i)
      .at(-1);
    if (!latest || latest === this.rawGoal) return null;
    const intent = parseIntent(latest);
    return intent.kind === "scroll" ? intent : null;
  }
  scrollProbe(step) {
    if (step?.action === "scroll") return step;
    if (
      !["press", "hotkey"].includes(step?.action) ||
      (!this.scrollIntent() &&
        !this.scrollFeedback.misses &&
        !this.scrollFeedback.uncertain &&
        !(
          ["pageup", "pagedown"].includes(step.text) &&
          capabilities(this.app).browser === true
        ))
    )
      return null;
    const dy = { up: -50, down: 50, pageup: -500, pagedown: 500 }[step.text];
    return dy ? { action: "scroll", dy, keyboard: true } : null;
  }
  scrollViolation(step, intent = this.scrollIntent()) {
    step = this.scrollProbe(step);
    if (!step) return null;
    if (
      !this.outputRequired &&
      this.expectations.some(
        (e) => e.kind === "scroll" && e.amount === "one" && e.done,
      )
    )
      return {
        code: "scroll-complete",
        reason:
          "The requested single scroll is already verified on the current page. Finish this operation; another delta requires a new user instruction, not another planner round.",
      };
    const stalled = this.scrollFeedback.violation(step);
    if (stalled) return stalled;
    if (
      intent?.amount !== "all" &&
      Math.max(Math.abs(step.dy || 0), Math.abs(step.dx || 0)) > 650
    )
      return {
        code: "scroll-size",
        reason:
          "That scroll delta jumps almost a whole screen. Unless the user explicitly requests a page/edge, use one moderate reading-order step (about 300-500), inspect the visible result and stop when the target is visible. Never default to the bottom, even inside a multi-step search.",
      };
    if (!intent) return null;
    const dy = Number(step.dy);
    if (
      !Number.isFinite(dy) ||
      dy === 0 ||
      (intent.direction === "down" ? dy < 0 : dy > 0)
    )
      return {
        code: "scroll-direction",
        reason: `The user asked to scroll ${intent.direction}. Scroll direction is signed: negative DY scrolls up and positive DY scrolls down. For vertical scrolling use scroll 300 (down) or scroll -300 (up); scroll 0,300 is horizontal.`,
      };
    if (intent.amount === "one" && Math.abs(dy) > 650)
      return {
        code: "scroll-size",
        reason:
          "That scroll delta jumps almost a whole screen. For a partial reading-order scroll use a moderate value (about 300-500), then inspect what became visible.",
      };
    return null;
  }
  before(steps, { app, nativeApp = app, grounded, platform } = {}) {
    const browser = browserNavigationPrecondition(steps, { app: nativeApp });
    if (browser)
      return this.blocked(browser.code, `${browser.reason} ${browser.hint}`);
    if (this.intent.kind === "media") {
      const inputs = steps.filter(
        (step) => describe(step).input && step.action !== "focus",
      );
      if (this.mediaState === this.intent.state)
        return this.blocked(
          "media-complete",
          "The requested player state is verified. Finish; do not toggle it again.",
          { pause: true },
        );
      const explicit =
        inputs.length === 1 &&
        inputs[0].action ===
          (this.intent.state === "paused" ? "media_pause" : "media_play");
      if (inputs.length && this.mediaState === "uncertain" && !explicit)
        return this.blocked(
          "media-unverified",
          "The player state is unknown. Reveal controls with one hover (move), then inspect; do not click or press a toggle to test its state.",
        );
      if (inputs.length > 1)
        return this.blocked(
          "media-batch",
          "Send only ONE player input, then let the independent eye inspect its state. Do not combine a click and a toggle or repeated keys.",
        );
      if (
        inputs.some(
          (step) =>
            step.action !== "click" &&
            !explicit &&
            !(
              ["press", "hotkey"].includes(step.action) &&
              ["k", "space"].includes(describe(step).chord)
            ),
        )
      )
        return this.blocked(
          "media-route",
          "For this player-state goal use a grounded visible play/pause control or the verified player toggle with safe focus. Do not type, navigate away or change volume instead.",
        );
      if (
        (inputs.length && !explicit && this.mediaAttempts >= 2) ||
        (!inputs.length && this.mediaPreparations >= 2)
      )
        return this.blocked(
          "media-no-progress",
          "The bounded player recovery budget is exhausted. Stop and report that playback could not be verified; do not keep hovering/toggling.",
          { pause: true },
        );
    }
    const navigation = this.keyboardNavigation.before(steps);
    if (navigation) return this.blocked(navigation.code, navigation.reason);
    const page = this.expectations.find((e) => e.kind === "open-url");
    if (
      page?.pendingUrl &&
      steps.some(
        (step) =>
          step.action === "open_url" &&
          pageAddress(step.text) === page.pendingUrl,
      )
    )
      return this.blocked(
        "page-unverified",
        "This address was already dispatched. Read the current browser tab before reporting success; do not open the same URL again.",
        { pause: true },
      );
    const currentApp = app ?? this.app;
    const seen = new Set();
    for (const step of steps) {
      const pre = precondition(step, { app: currentApp, platform });
      if (pre)
        return this.blocked(
          pre.code + ":" + signature(step),
          `${pre.reason} ${pre.hint}`,
        );
      // Only shortcuts and app switches are single-shot inside one batch.
      // Pointer and typing loops are owned by the visual loop guards, which
      // can compare frames and nearby coordinates.
      const kind = repeatKind(step);
      const sem = describe(step);
      if (kind || sem.appSwitch) {
        const sig = signature(step);
        if (seen.has(sig))
          return this.blocked(
            "duplicate:" + sig,
            "The same shortcut or app switch appears twice in one batch. Send one action and inspect its effect before repeating it.",
          );
        seen.add(sig);
      }
    }
    for (const step of steps) {
      const sem = describe(step);
      if (!sem.toggle) continue;
      // For a scoped player goal, current independent state (not moving
      // pixels) owns the retry gate, equally for k, Space and a clicked control.
      if (this.intent.kind === "media") continue;
      const sig = signature(step);
      const prior = this.toggles.get(sig);
      if (!prior) continue;
      if (prior.screenChanged !== false)
        return this.blocked(
          "toggle:" + sig,
          "A play/pause-style toggle already ran and the screen changed. Check whether playback is now in the requested state instead of toggling again.",
        );
      // One focus retry is allowed when the first press had no visible
      // effect; a second unchanged attempt means the key is not reaching the
      // player, so stop instead of toggling blindly.
      if ((prior.count || 0) >= 2)
        return this.blocked(
          "toggle:" + sig,
          "Pressing the same toggle twice did not change the screen. Check focus and the playback control before trying again.",
          { pause: true },
        );
    }
    for (const step of steps) {
      const kind = repeatKind(step);
      if (!kind) continue;
      const prior = this.kinds.get(kind) || 0;
      if (!prior) continue;
      if (["close", "reload", "quit"].includes(kind)) {
        if (this.allowsRepeat(kind, prior)) continue;
        return this.blocked(
          "kind:" + kind,
          kind === "close"
            ? "This tab or window was already closed in this task. Check the screen, finish, or continue only with the next requested step."
            : kind === "reload"
              ? "This page was already refreshed. Refresh it again only if the user asked for another reload."
              : "Quit was already requested. Do not repeat it.",
        );
      }
      const last = this.lastKindAttempt(kind);
      const target = preparedTarget(steps, kind);
      if (
        last &&
        last.screenChanged === false &&
        (!target || target === last.targets?.[kind])
      )
        return this.blocked(
          "kind:" + kind,
          "The same shortcut was repeated with no visible change. Inspect the screen before trying it again.",
        );
    }
    const scrollIntent = this.scrollIntent();
    {
      const scrolls = steps.filter((step) => this.scrollProbe(step));
      if (scrolls.length) {
        for (const step of scrolls) {
          const violation = this.scrollViolation(step, scrollIntent);
          if (violation) return this.blocked(violation.code, violation.reason);
        }
        if (scrollIntent?.amount !== "all" && scrolls.length > 1)
          return this.blocked(
            "scroll-amount",
            "The user asked for one small scroll. Send one scroll step and inspect the screen instead of repeating several scrolls.",
          );
      }
    }
    // After a keyboard batch produced no visible change, a single unverified
    // click is almost always a "click to focus" attempt. On a video page that
    // toggles playback; on a link it navigates. Restore focus explicitly.
    if (
      this.focusHint &&
      this.intent.kind !== "media" &&
      grounded === false &&
      singlePointClick(steps)
    )
      return this.blocked(
        "focus-click",
        "Keyboard input had no visible effect and grounding did not find a control at that point. Do not click the video, link or page center merely to focus. Use focus (or switch NAME) to restore keyboard focus, then act on a specific visible control.",
      );
    return null;
  }
  takeFocusRestore() {
    const value = this.restoreFocus;
    this.restoreFocus = false;
    return !!value;
  }
  markFocusRestored() {
    this.focusRestored = true;
  }
  focusHintText() {
    if (!this.focusHint) return null;
    return this.focusRestored
      ? "Keyboard input had no visible effect. Keyboard focus was restored to the app window without clicking. Continue with a visible control; never click a video, link or the page center merely to focus — use focus (or switch NAME) instead."
      : "Keyboard input had no visible effect. Restore focus with focus (or switch NAME); never click a video, link or the page center merely to focus.";
  }
  keyboardHintText() {
    if (!this.selectionPrepared) return null;
    return "Only selection keys have been dispatched; no edit has followed them. Selection is NOT deletion/replacement. If the goal asks to edit, verify the intended editable field and exact selected characters on this frame, then apply the requested edit (backspace for selected text) and inspect the result. Preserve unrequested text; do not send/submit. If focus/range is unclear, inspect or ask one short question, not done. If the goal only asks to select, selection itself may satisfy it after visual verification.";
  }
  recordSelection(steps) {
    let shift = false;
    for (const step of steps) {
      const sem = describe(step);
      if (step.action === "keydown" && step.text === "shift") shift = true;
      if (step.action === "keyup" && step.text === "shift") shift = false;
      if (
        sem.chord === "meta+a" ||
        sem.chord === "ctrl+a" ||
        /^(?:(?:meta|ctrl|alt)\+)?shift\+(?:left|right|up|down|home|end)$/u.test(
          sem.chord,
        ) ||
        (shift && /^(?:left|right|up|down|home|end)$/u.test(sem.chord))
      )
        this.selectionPrepared = true;
      else if (
        sem.pointer ||
        sem.appSwitch ||
        sem.focus ||
        sem.text ||
        sem.browserNavigation ||
        /^(?:left|right|up|down|home|end|tab|enter|escape|backspace|delete)$/u.test(
          sem.chord,
        )
      )
        this.selectionPrepared = false;
    }
  }
  allowsRepeat(kind, prior) {
    if (this.intent.kind === "close" && kind === "close") {
      const quantity = this.intent.quantity;
      if (quantity.mode === "all") return true;
      if (quantity.mode === "count" && prior < quantity.count) return true;
    }
    return false;
  }
  lastKindAttempt(kind) {
    for (let i = this.ledger.length - 1; i >= 0; i--)
      if (this.ledger[i].kinds.includes(kind)) return this.ledger[i];
    return null;
  }
  after(steps, receipt) {
    if (!receipt || receipt.error || !(receipt.completed > 0)) return null;
    const sent = steps.slice(0, receipt.completed);
    if (this.intent.kind === "media") {
      if (sent.some((step) => describe(step).input && step.action !== "focus"))
        this.mediaAttempts++;
      else this.mediaPreparations++;
      this.mediaState = "uncertain";
      for (const expected of this.expectations) expected.done = false;
    }
    this.keyboardNavigation.sent(sent, receipt);
    this.recordSelection(sent);
    const entry = {
      frame: receipt.frame,
      screenChanged: null,
      keyboardOnly: keyboardBatch(sent),
      kinds: [],
      targets: {},
      toggle: null,
      at: this.clock(),
    };
    this.pending = entry;
    for (const step of sent) {
      const kind = repeatKind(step);
      if (kind) {
        this.kinds.set(kind, (this.kinds.get(kind) || 0) + 1);
        entry.kinds.push(kind);
        const target = preparedTarget(sent, kind);
        if (target) entry.targets[kind] = target;
      }
      const sem = describe(step);
      if (sem.toggle) {
        const sig = signature(step);
        const prior = this.toggles.get(sig) || { count: 0, retries: 0 };
        this.toggles.set(sig, {
          ...prior,
          count: prior.count + 1,
          screenChanged: null,
          at: this.clock(),
        });
        entry.toggle = sig;
      }
    }
    for (const expectation of this.expectations) {
      if (expectation.done) continue;
      if (
        (expectation.kind === "open" || expectation.kind === "open-url") &&
        sent.some((step) => matchesOpen(step, expectation))
      ) {
        expectation.done = false;
        if (expectation.kind === "open-url")
          expectation.pendingUrl = pageAddress(
            sent.find((step) => matchesOpen(step, expectation))?.text,
          );
        if (["open", "open-url"].includes(expectation.kind)) {
          this.openDispatched = true;
          this.openAttempted = true;
          this.achieved = null;
        }
      }
      if (expectation.kind === "close") {
        expectation.progress += sent.filter(
          (step) => repeatKind(step) === "close",
        ).length;
        if (expectation.quantity.mode === "one" && expectation.progress >= 1)
          expectation.done = true;
        if (
          expectation.quantity.mode === "count" &&
          expectation.progress >= expectation.quantity.count
        )
          expectation.done = true;
      }
      if (
        expectation.kind === "reload" &&
        sent.some((step) => repeatKind(step) === "reload")
      )
        expectation.done = true;
      if (
        expectation.kind === "scroll" &&
        expectation.amount === "one" &&
        sent.some((step) => this.scrollProbe(step))
      )
        expectation.done = false; // Dispatch alone does not prove movement.
    }
    if (
      sent.some((step) =>
        ["focus", "switch", "open", "open_url"].includes(step.action),
      )
    ) {
      this.focusHint = false;
      this.focusRestored = false;
      this.restoreFocus = false;
    }
    this.ledger.push(entry);
    if (this.ledger.length > 24) this.ledger.shift();
    return this.completion();
  }
  scrollSent(step, point) {
    const probe = this.scrollProbe(step);
    if (probe) this.scrollFeedback.sent(probe, point);
  }
  needsScrollVerification() {
    return (
      this.scrollFeedback.result &&
      !["moved", "context-changed"].includes(this.scrollFeedback.result)
    );
  }
  verifyMedia(state) {
    if (this.intent.kind !== "media") return;
    this.mediaState = ["paused", "playing"].includes(state)
      ? state
      : "uncertain";
    for (const expected of this.expectations)
      expected.done = this.mediaState === this.intent.state;
  }
  mediaContext() {
    if (this.intent.kind !== "media") return undefined;
    return {
      desired: this.intent.state,
      attempts: this.mediaAttempts,
      preparations: this.mediaPreparations,
      policy:
        "Operate the requested player only. Hover once to reveal hidden controls; never click its center merely to focus. Prefer an advertised explicit media_pause/media_play interface; otherwise the verified app/player shortcut when focus is safe or a freshly grounded visible control. One input per batch, then inspect. Play/Pause buttons name their NEXT action. Moving video pixels are not playback evidence. Independent eyes retire the task when the desired state is visible. Never alternate k/Space/click to evade the retry budget.",
    };
  }
  completion() {
    // Verification can revoke a dispatch-based completion (e.g. wrong app).
    // Never let the cached result survive a failed expectation on the next frame.
    if (
      this.outputRequired ||
      !this.expectations.length ||
      this.repair ||
      !this.expectations.every((expectation) => expectation.done)
    ) {
      this.achieved = null;
      return null;
    }
    if (this.achieved) return { achieved: this.achieved };
    const first = this.expectations[0];
    this.achieved =
      first.kind === "open" || first.kind === "open-url"
        ? { kind: "open", target: first.target }
        : { kind: first.kind };
    return { achieved: this.achieved };
  }
  snapshot() {
    return {
      goal: this.goal,
      intent: this.intent.kind,
      expectations: this.expectations.map((expectation) => ({
        ...expectation,
        quantity: undefined,
      })),
      screenChanged: this.screenChanged,
      ledger: this.ledger.slice(-6),
    };
  }
}

module.exports = {
  TaskState,
  parseIntent,
  sameTarget,
  cleanGoal,
  quantityOf,
  appMatch,
};
