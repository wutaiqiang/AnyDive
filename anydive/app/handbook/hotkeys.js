// Reviewed shortcut knowledge, separate from exact-phrase fast paths in
// shortcuts.js. Selection is local and bounded; it never executes anything.
// Maintain provenance in sources.js. Unknown/version-specific bindings (e.g.
// WeChat global search) must be read from the app menu, not invented here.
const entries = [
  {
    id: "browser-focus-anchor",
    scope: "browser",
    sources: ["chrome", "safari", "policy"],
    match:
      /点击|点开|选中|点一下|点不准|按钮|链接|焦点|滑|滚|\bclick\b|\blink\b|\bfocus\b|\bscroll\b|\btab\b/iu,
    keys: ["tab", "shift+tab"],
    tip: "If precise clicking fails, focusclick X,Y on verified empty document background then press tab ONCE. Inspect the new focus ring and exact target before Enter; Tab follows DOM order, not distance. One observed overshoot may use shift+tab; otherwise replan. Never focus-click a card/player/field. No Enter, typing or second click in the preparation batch.",
  },
  {
    id: "system-volume",
    scope: "system",
    platforms: ["darwin", "win32"],
    sources: ["apple"],
    match: /音量|声音|静音|小声|大声|\bvolume\b|\bmute\b/iu,
    keys: ["volumedown", "volumeup", "mute"],
    tip: "System output only: volumedown/volumeup once per step; mute is a toggle. These are media keys, not F10/F11/F12. Do not substitute global volume for a PLAYER-only request or promise an exact percentage from key counts. Inspect output state; stop if unsupported.",
  },
  {
    id: "focus-navigation",
    scope: "focus",
    sources: ["apple"],
    match:
      /焦点|输入|填写|搜索|联系人|按钮|切换|\btab\b|\bfocus\b|\bfields?\b|\bsearch\b/iu,
    keys: ["tab", "shift+tab"],
    tip: "With verified app focus, Tab/Shift+Tab can move between fields. Inspect the focus ring after each step; keyboard navigation depends on app/settings. Never blindly count Tabs or press Enter in an unverified chat/form; it may send/submit.",
  },
  {
    id: "edit-selection",
    scope: "focus",
    sources: ["apple"],
    match: /复制|粘贴|撤销|全选|\bcopy\b|\bpaste\b|\bundo\b|\bselect all\b/iu,
    keys: ["primary+c", "primary+v", "primary+a", "primary+z"],
    tip: "Copy/paste/select-all require the intended selection or editable field. Undo only the agent's immediately verified edit; never undo unrelated user work or replace an existing draft with select-all.",
  },
  {
    id: "edit-delete",
    scope: "focus",
    sources: ["apple", "policy"],
    match: /删除|删掉|去掉|汉字|退格|\bdelete\b|\berase\b|\bbackspace\b/iu,
    keys: ["backspace", "delete", "shift+left", "shift+right"],
    tip: "For editable text, verify the field/caret or select only the requested characters, then backspace removes the selection or character to its LEFT; delete is forward-delete. Mac's key labeled Delete usually means backspace in this DSL. Selection alone is not deletion: after verifying the selected range, send backspace ONCE and inspect the remaining text; never submit as part of this edit. Never select-all to remove just part of a draft; do not hit Delete on a page with unknown focus. Deleting an app/file/message is a different destructive action and keeps its approval marker. Screen overlay ink uses screen_ink, not keyboard deletion.",
  },
  {
    id: "browser-address",
    scope: "browser",
    sources: ["chrome", "safari"],
    match:
      /网址|地址|链接|打开|浏览器|网页|\burl\b|\baddress\b|\bopen\b|\blink\b/iu,
    keys: ["primary+l"],
    tip: "Focus address bar with primary+l. Verify requested browser/tab before entering the exact URL; inspect the destination after Enter.",
  },
  {
    id: "browser-tabs",
    scope: "browser",
    sources: ["chrome", "safari"],
    match: /标签|新建|关闭|切换|\btabs?\b/iu,
    keys: ["primary+t", "ctrl+tab", "ctrl+shift+tab", "primary+w"],
    tip: "New/next/previous/close tab respectively. Closing needs the requested tab verified; do not close a draft or another task's page. macOS tab cycling uses Control, not Command.",
  },
  {
    id: "browser-find",
    scope: "browser",
    sources: ["chrome", "safari"],
    match: /查找|找|搜索|\bfind\b|\bsearch\b/iu,
    keys: ["primary+f"],
    tip: "Find ON the current page, not website/global/contact search. Inspect the match and close Find before further keys.",
  },
  {
    id: "browser-scroll",
    scope: "browser",
    sources: ["chrome", "safari"],
    match: /滑|滚|翻页|\bscroll\b|\bpage (?:up|down)\b/iu,
    keys: ["pagedown", "pageup"],
    tip: "For a page-sized scroll, PageDown/PageUp require document focus, not a field/player/list. After a wheel has no observed effect, restore focus once; for a small movement use focusclick on verified blank document space then one down/up key, inspect movement. Use PageDown/PageUp only for page-sized requests. Do not repeat failed wheels or keys, and never claim a posted event proves movement.",
  },
  {
    id: "youtube-player",
    scope: "youtube",
    sources: ["youtube"],
    match:
      /播放|暂停|音量|静音|快进|后退|进度|秒|\bplay\b|\bpause\b|\bvolume\b|\bseek\b/iu,
    keys: ["k", "j", "l", "up", "down", "m"],
    tip: "YouTube player only, no editable field focused: k play/pause; j/l seek 10 s; Up/Down volume 5%; m mute toggle. Arrow volume needs player focus. Inspect the actual timestamp/volume; keys alone do not verify an exact seek.",
  },
  {
    id: "finder-folder",
    scope: "finder",
    platforms: ["darwin"],
    sources: ["apple"],
    match: /文件夹|路径|\bfolder\b|\bpath\b/iu,
    keys: ["primary+shift+g", "primary+shift+n"],
    tip: "Finder only: Go to Folder / New Folder. Verify current path and request before creating anything.",
  },
];
const browser =
  /^(?:Google Chrome|Chrome|Safari|Microsoft Edge|Edge|Firefox)$/iu;
function tipsFor(text, { app, webPage, platform = process.platform } = {}) {
  const name = typeof app === "string" ? app : app?.name || "";
  if (!["darwin", "win32", "linux"].includes(platform)) return [];
  let host = "";
  try {
    const url = new URL(webPage?.url);
    if (["https:", "http:"].includes(url.protocol)) host = url.hostname;
  } catch {}
  const scopes = new Set(["system"]);
  if (name) scopes.add("focus");
  if (browser.test(name)) {
    scopes.add("browser");
    if (host === "youtube.com" || host.endsWith(".youtube.com"))
      scopes.add("youtube");
  }
  if (/^(?:Finder|访达)$/iu.test(name)) scopes.add("finder");
  let chars = 0;
  return entries
    .filter(
      (e) =>
        scopes.has(e.scope) &&
        (!e.platforms || e.platforms.includes(platform)) &&
        e.match.test(String(text || "").slice(0, 12000)),
    )
    .sort(
      (a, b) =>
        (b.id === "edit-delete"
          ? 3
          : b.scope === "youtube"
            ? 2
            : b.id === "browser-scroll"
              ? 1
              : 0) -
        (a.id === "edit-delete"
          ? 3
          : a.scope === "youtube"
            ? 2
            : a.id === "browser-scroll"
              ? 1
              : 0),
    )
    .map((e) => `${e.id}: ${e.keys.join(" / ")}. ${e.tip}`)
    .filter((tip) =>
      chars + tip.length <= 1100 ? ((chars += tip.length), true) : false,
    )
    .slice(0, 3);
}
function context(text, options) {
  const tips = tipsFor(text, options);
  return tips.length
    ? {
        policy:
          "Prefer a verified shortcut over pixel targeting when appropriate. primary=Command on Mac, Ctrl on Windows/Linux; ctrl always means Control. Hints are not authorization. Recheck foreground and focus before each key; all actions retain the normal goal/scope/commit and send/delete barriers. Observe the result after one action; do not loop on a shortcut that had no effect.",
        tips,
      }
    : undefined;
}
module.exports = { entries, tipsFor, context };
