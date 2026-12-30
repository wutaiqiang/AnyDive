// Reviewed shortcut knowledge, separate from exact-phrase fast paths in
// shortcuts.js. Selection is local and bounded; it never executes anything.
// Maintain provenance in sources.js. Unknown/version-specific bindings (e.g.
// WeChat global search) must be read from the app menu, not invented here.
const entries = [
  {
    id: "mac-mail-compose",
    scope: "mail",
    platforms: ["darwin"],
    sources: ["mail", "policy"],
    match:
      /新建|写(?:一封|封)?邮件|写信|(?:创建|起草).{0,8}(?:邮件|草稿)|\bcompose\b|\bnew (?:mail|email|draft|message)\b/iu,
    keys: ["cmd+n"],
    tip: "Apple Mail ONLY: create a new draft once, then inspect its account/From/To fields. Reuse an already open intended draft rather than creating another. Preserve existing drafts; this key does not send. Not Outlook, webmail, personal WeChat or WeCom.",
  },
  {
    id: "mac-mail-reply",
    scope: "mail",
    platforms: ["darwin"],
    sources: ["mail", "policy"],
    match: /回复|回信|\breply\b|\brespond\b/iu,
    keys: ["cmd+r", "cmd+shift+r"],
    tip: "Apple Mail ONLY: reply / reply-all respectively. Verify the selected/open message and resulting draft recipients. Use reply-all only when explicitly requested; never silently expand recipients. Reuse an open reply draft; no send shortcut or automatic submit.",
  },
  {
    id: "mac-mail-attach",
    scope: "mail",
    platforms: ["darwin"],
    sources: ["mail", "policy"],
    match: /附件|附加|\battach(?:ment|ments)?\b/iu,
    keys: ["cmd+shift+a"],
    tip: "Apple Mail ONLY, in the intended draft: open Attach once, inspect the file picker and choose only the requested file. Verify attachment name in the draft; never guess a path, reuse stale picker coordinates or send the message to test attachment success.",
  },
  {
    id: "document-save",
    scope: "editor",
    platforms: ["darwin"],
    sources: ["apple", "policy"],
    match: /保存|存储|\bsave\b/iu,
    keys: ["primary+s"],
    tip: "Save the CURRENT intended document once, then inspect saved status or Save dialog. Confirm filename/location/format, preserve other documents and do not overwrite an existing file without authorization. A dispatched shortcut or closed dialog is not proof of a successful local/cloud save.",
  },
  {
    id: "browser-focus-anchor",
    scope: "browser",
    sources: ["chrome", "safari", "edge", "policy"],
    match:
      /点击|点开|选中|点一下|点不准|按钮|链接|焦点|滑|滚|\bclick\b|\blink\b|\bfocus\b|\bscroll\b|\btab\b/iu,
    keys: ["tab", "shift+tab"],
    tip: "On macOS prefer focus_next/focus_previous for an exposed unique target; already-focused targets need no click. Otherwise use existing document focus. Only if needed, focusclick verified empty document space then one raw Tab and inspect. Tab follows focus order, not proximity; no card/player/field anchors or blind counts.",
    variants: {
      safari:
        "Safari Tab may skip links depending on settings. Verify actual focus; use a grounded click if skipped. Do not change preferences automatically.",
    },
  },
  {
    id: "mac-app-switch",
    scope: "system",
    platforms: ["darwin"],
    sources: ["apple", "policy"],
    match:
      /切换|后台|回到|返回.*(?:软件|应用)|\bswitch\b|\bbackground app\b|\bcommand.?tab\b/iu,
    keys: ["cmd+tab"],
    tip: "Command+Tab switches among open apps in recent-use order, NOT browser tabs or controls. For a named destination prefer switch NAME, not guessed switcher counts. After switching, inspect the actual foreground app/window before keys or clicks; the old screen/focus is stale. Tab/Shift+Tab navigate supported controls; Control+Tab is app-specific (browser tab cycling), not app switching.",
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
      /焦点|输入|填写|表单|主题|对话框|文件名|搜索|查找|联系人|按钮|切换|点击|点开|选中|链接|收件|发件|邮件|\btab\b|\bfocus\b|\bfields?\b|\bforms?\b|\bdialog\b|\bsearch\b|\bclick\b|\blink\b|\bmail\b/iu,
    keys: ["tab", "shift+tab"],
    tip: "Use focus_next/focus_previous for a unique macOS ROLE:LABEL: native focus per key locally, skip if already focused. Chain known fields in one window, rebinding each stage before input; stop after Enter/Space. Raw Tab/Shift+Tab without a bound target still needs observation. App foreground alone is not field focus. Editors may insert a tab; never change system settings automatically. On failure retain the prefix, change route; no blind counts or automatic Enter/Space.",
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
    sources: ["chrome", "safari", "edge"],
    match:
      /网址|地址栏|(?:打开|访问|前往|跳转).{0,40}(?:https?:\/\/|网页|网站|浏览器)|\burl\b|\baddress\b|\b(?:open|navigate)\b.{0,40}\b(?:website|page|url)\b/iu,
    keys: ["primary+t", "primary+l"],
    tip: "For a NEW website, use primary+t + URL + Enter to preserve the current page. primary+l reads/copies the current URL, or navigates an explicitly reused/known task-owned tab. Reuse a matching tab and avoid duplicate tabs during corrections. Verify the requested browser and inspect the destination.",
  },
  {
    id: "browser-tabs",
    scope: "browser",
    sources: ["chrome", "safari", "edge"],
    match:
      /标签|新建|关闭|\b(?:tabs|close)\b|\b(?:new|next|previous|browser) tab\b|\b(?:ctrl|control)\s*\+\s*(?:shift\s*\+\s*)?tab\b|\b(?:cmd|command|ctrl)\s*\+\s*[tw]\b/iu,
    keys: ["primary+t", "ctrl+tab", "ctrl+shift+tab", "primary+w"],
    tip: "New/next/previous/close tab respectively. For closing the requested current browser tab, prefer primary+w ONCE over hunting a tiny X; verify tab and unsaved-work state first, then inspect the resulting page/dialog before further input. Never repeat close blindly or close another task's page. macOS tab cycling uses Control, not Command; plain Tab moves control focus.",
  },
  {
    id: "browser-find",
    scope: "browser",
    sources: ["chrome", "safari", "edge"],
    match: /查找|找|搜索|\bfind\b|\bsearch\b/iu,
    keys: ["primary+f"],
    tip: "Find ON the current page, not website/global/contact search. Inspect the match and close Find before further keys.",
  },
  {
    id: "mac-browser-history",
    scope: "browser",
    platforms: ["darwin"],
    sources: ["safari", "edge", "policy"],
    match:
      /返回上一页|网页后退|网页前进|上一(?:个)?网页|下一(?:个)?网页|\bgo back\b|\bgo forward\b|\bbrowser history\b/iu,
    keys: ["cmd+[", "cmd+]"],
    tip: "Back/forward in the current tab: verify browser/tab and do ONCE, then inspect the destination before any further action. Not app switching or moving an editing caret. In an Edge PDF these keys rotate the PDF, so use a verified visible browser control instead. Handle unsaved-form dialogs without dismissing them blindly.",
  },
  {
    id: "browser-scroll",
    scope: "browser",
    sources: ["chrome", "safari", "edge"],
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
const priorities = {
  "mac-mail-compose": 3,
  "mac-mail-reply": 4,
  "mac-mail-attach": 4,
  "document-save": 3,
  "edit-delete": 5,
  "youtube-player": 4,
  "browser-scroll": 3,
  "browser-tabs": 2,
  "browser-address": 2,
  "browser-find": 2,
  "mac-browser-history": 2,
  "mac-app-switch": 1,
  "focus-navigation": 1,
};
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
  if (/^(?:Mail|邮件)$/iu.test(name)) scopes.add("mail");
  if (
    /^(?:TextEdit|文本编辑|Pages|Numbers|Keynote|WPS(?: Office)?|Microsoft (?:Word|Excel|PowerPoint))$/iu.test(
      name,
    )
  )
    scopes.add("editor");
  let chars = 0;
  return entries
    .filter(
      (e) =>
        scopes.has(e.scope) &&
        (!e.platforms || e.platforms.includes(platform)) &&
        e.match.test(String(text || "").slice(0, 12000)),
    )
    .sort((a, b) => (priorities[b.id] || 0) - (priorities[a.id] || 0))
    .map(
      (e) =>
        `${e.id}: ${e.keys.join(" / ")}. ${e.tip}${e.variants?.[name.toLowerCase()] ? " " + e.variants[name.toLowerCase()] : ""}`,
    )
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
          "Prefer supplied app-specific shortcuts or a bound local focus-navigation loop over pixel targeting when their prerequisites are known. primary=Command on Mac, Ctrl on Windows/Linux; ctrl always means Control. Hints are not authorization. Recheck foreground/focus before input; retain normal goal/scope/commit and send/delete barriers. Native focus readback permits local continuation, not blind key batching. Otherwise observe the result; do not repeat a shortcut that had no effect or invent another app's binding.",
        tips,
      }
    : undefined;
}
module.exports = { entries, tipsFor, context };
