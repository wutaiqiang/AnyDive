// Local completion and repetition checks for short, unambiguous tasks. They
// stop the planner after a visible goal has been reached instead of spending
// another model round on extra clicks; complex multi-step goals are left to
// the planner and the general action budgets.
const actionVerbs =
  /(?:打开|開啟|开启|启动|啟動|关闭|關閉|点击|點擊|点开|點開|搜索|查找|输入|輸入|发送|發送|发给|複製|复制|切换|切換|选择|選擇|播放|暂停|暫停|刷新|滚动|滾動|open|launch|click|close|search|type|send|copy|switch|play|pause|refresh|reload|scroll)/iu;
const compound =
  /[，,;；]|然后|然後|随后|隨後|并且|並且|而且|接着|接著|之后|之後|\bthen\b|\band\b|\bafter\b|\bfollowed by\b/iu;
const multi =
  /全部|所有|整个|整個|多个|多個|几个|幾個|两次|兩次|三次|多次|反复|反覆|\d+\s*(?:次|个|個)|all\s+(?:tabs?|windows?|pages?)|multiple|several/iu;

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
    .replace(/[\s"'“”‘’]+/g, "");
}
function sameTarget(a, b) {
  const rawA = String(a || "").trim();
  const rawB = String(b || "").trim();
  if (/^https?:\/\//i.test(rawA) || /^https?:\/\//i.test(rawB)) {
    try {
      const ux = new URL(rawA);
      const uy = new URL(rawB);
      return (
        ux.host === uy.host &&
        ux.pathname.replace(/\/+$/, "") === uy.pathname.replace(/\/+$/, "")
      );
    } catch {
      return false;
    }
  }
  const x = cleanTarget(rawA);
  const y = cleanTarget(rawB);
  return !!x && x === y;
}
function simpleGoal(goal) {
  const raw = cleanGoal(goal);
  if (!raw || compound.test(raw)) return null;
  let match =
    /^(?:请|請)?(?:打开|開啟|开启|启动|啟動|切换到|切換到|切到|切换|切換|去|进入|進入|open|launch|switch to|switch|go to)\s*(?:一下)?\s*(.+)$/iu.exec(
      raw,
    );
  if (match) {
    const target = match[1].trim();
    if (!target || target.length > 120 || actionVerbs.test(target)) return null;
    return { kind: "open", target };
  }
  if (
    /^(?:请|請)?(?:关闭|關閉|关掉|關掉|close)\s*(?:这个|這個|当前|當前|the|this)?\s*(?:网页|網頁|页面|頁面|标签页|標籤頁|标签|標籤|窗口|tab|window|page|webpage)$/iu.test(
      raw,
    )
  )
    return { kind: "close" };
  if (
    /^(?:请|請)?(?:刷新|重新加载|重新載入|refresh|reload)(?:一下|这个页面|這個頁面|网页|網頁|页面|頁面|page)?$/iu.test(
      raw,
    )
  )
    return { kind: "reload" };
  return null;
}
function isMulti(goal) {
  return multi.test(String(goal || ""));
}
function chordOf(step) {
  if (!step || !["hotkey", "press"].includes(step.action)) return "";
  return `${step.action}:${String(step.text || "").toLowerCase()}`;
}
function chordKind(step) {
  const chord = String(step?.text || "").toLowerCase();
  if (step?.action === "hotkey") {
    if (/^(?:meta|ctrl)\+w$/.test(chord)) return "close";
    if (/^(?:meta|ctrl)\+t$/.test(chord)) return "newTab";
    if (/^(?:meta|ctrl)\+r$/.test(chord)) return "reload";
    if (/^(?:meta|ctrl)\+f$/.test(chord)) return "find";
    if (/^(?:meta|ctrl)\+l$/.test(chord)) return "address";
    if (/^(?:meta|ctrl)\+q$/.test(chord)) return "quit";
  }
  if (step?.action === "press" && chord === "f5") return "reload";
  return "";
}
function normalizeApp(step) {
  if (!step || !["open", "switch", "open_url"].includes(step.action)) return "";
  if (step.action === "open_url")
    return "url:" + String(step.text || "").trim();
  return "app:" + cleanTarget(step.text);
}
function createLedger() {
  return {
    chords: new Map(),
    apps: new Map(),
    blocked: new Map(),
    closed: 0,
    reloaded: 0,
  };
}
function trackBlocked(ledger, steps) {
  const key = (steps || [])
    .map((step) =>
      step.action === "scroll"
        ? `scroll:${step.dy}:${step.dx}`
        : `${step.action}:${step.text ?? ""}`,
    )
    .join("|");
  const seen = ledger.blocked.get(key) || 0;
  ledger.blocked.set(key, seen + 1);
  return { replan: seen === 0, pause: seen >= 1 };
}
function plannedRepeat(steps, ledger, goal) {
  const allowMany = isMulti(goal);
  const chords = new Set();
  const apps = new Set();
  for (const step of steps || []) {
    const chord = chordOf(step);
    const kind = chordKind(step);
    if (
      chord &&
      chords.has(chord) &&
      !(allowMany && ["close", "newTab"].includes(kind))
    ) {
      const blocked = trackBlocked(ledger, steps);
      return {
        replan: blocked.replan,
        pause: blocked.pause,
        kind: kind || "shortcut",
        reason: "duplicate",
      };
    }
    if (chord) chords.add(chord);
    const app = normalizeApp(step);
    if (step.action === "open" && app && apps.has(app) && !allowMany) {
      const blocked = trackBlocked(ledger, steps);
      return {
        replan: blocked.replan,
        pause: blocked.pause,
        kind: "open",
        reason: "duplicate",
      };
    }
    if (app) apps.add(app);
  }
  for (const step of steps || []) {
    const chord = chordOf(step);
    const kind = chordKind(step);
    if (chord && kind) {
      const prior = ledger.chords.get(chord) || 0;
      if (prior) {
        const optional = allowMany && ["close", "newTab"].includes(kind);
        if (!optional) {
          const blocked = trackBlocked(ledger, steps);
          return {
            replan: prior < 2 && blocked.replan,
            pause: prior >= 2 || blocked.pause,
            kind,
            chord,
            reason: "repeated",
          };
        }
      }
    }
    if (step.action === "open" && !allowMany) {
      const app = normalizeApp(step);
      const prior = ledger.apps.get(app) || 0;
      if (
        prior &&
        !compound.test(String(goal || "")) &&
        !/再|again|重新/iu.test(goal || "")
      ) {
        const blocked = trackBlocked(ledger, steps);
        return {
          replan: prior < 2 && blocked.replan,
          pause: prior >= 2 || blocked.pause,
          kind: "open",
          target: step.text,
          reason: "repeated",
        };
      }
    }
  }
  return null;
}
function recordCompleted(steps, receipt, ledger) {
  if (!receipt || receipt.error) return;
  ledger.blocked.clear();
  for (const step of (steps || []).slice(0, receipt.completed)) {
    const chord = chordOf(step);
    if (chord) ledger.chords.set(chord, (ledger.chords.get(chord) || 0) + 1);
    const app = normalizeApp(step);
    if (app) ledger.apps.set(app, (ledger.apps.get(app) || 0) + 1);
  }
}
function goalAchieved(goal, steps, receipt) {
  if (!receipt || receipt.error || !(receipt.completed > 0)) return null;
  const intent = simpleGoal(goal);
  if (!intent) return null;
  const sent = (steps || []).slice(0, receipt.completed);
  if (intent.kind === "open") {
    const hit = sent.find(
      (step) =>
        ["open", "switch", "open_url"].includes(step.action) &&
        sameTarget(step.text, intent.target),
    );
    return hit ? { kind: "open", target: hit.text } : null;
  }
  if (intent.kind === "close") {
    const hit = sent.find((step) => chordKind(step) === "close");
    return hit ? { kind: "close" } : null;
  }
  if (intent.kind === "reload") {
    const hit = sent.find((step) => chordKind(step) === "reload");
    return hit ? { kind: "reload" } : null;
  }
  return null;
}

module.exports = {
  cleanGoal,
  simpleGoal,
  isMulti,
  chordKind,
  createLedger,
  plannedRepeat,
  recordCompleted,
  goalAchieved,
};
