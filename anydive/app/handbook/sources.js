// Research provenance, never injected wholesale into the runtime prompt.
// Reachable home/help pages are NOT evidence for undocumented UI shortcuts.
const checked = "2026-12-24";
const sources = {
  "china-mac-chart": {
    title:
      "China Mac App Store free chart (selection snapshot, not total downloads)",
    url: "https://apps.apple.com/cn/mac/charts/36?chart=top-free",
    status: "verified",
    checked: "2026-12-28",
    note: "Read the official chart to prioritize WeChat, QQ, WeCom, WPS, meetings, storage and music. Rankings are volatile; chart presence proves neither automation capability nor keyboard bindings.",
  },
  wecom: {
    title: "WeCom help",
    url: "https://work.weixin.qq.com/help",
    status: "blocked-403",
    checked: "2026-12-28",
    note: "No undocumented shortcut imported; inspect current app menus.",
  },
  qq: {
    title: "QQ for Mac",
    url: "https://im.qq.com/macqq/",
    status: "blocked-403",
    checked: "2026-12-28",
  },
  policy: {
    title: "AnyDive local execution/recovery policy",
    status: "local-policy",
    checked,
  },
  apple: {
    title: "Mac keyboard shortcuts",
    url: "https://support.apple.com/zh-cn/102650",
    status: "verified",
    checked: "2026-12-26",
  },
  safari: {
    title: "Safari keyboard shortcuts",
    url: "https://support.apple.com/zh-cn/guide/safari/cpsh003/mac",
    status: "verified",
    checked: "2026-12-26",
  },
  edge: {
    title: "Microsoft Edge keyboard shortcuts (Mac)",
    url: "https://support.microsoft.com/en-us/edge/keyboard-shortcuts-in-microsoft-edge#tabpanel_1_mac",
    status: "verified",
    checked: "2026-12-26",
    note: "The Mac table also labels Command+Tab as tab cycling; do not import that conflicting row. macOS owns Command+Tab as app switching. PDF bracket shortcuts differ from webpage history.",
  },
  notes: {
    title: "Notes keyboard shortcuts",
    url: "https://support.apple.com/zh-cn/guide/notes/apd46c25187e/mac",
    status: "verified",
    checked,
  },
  chrome: {
    title: "Chrome keyboard shortcuts (Mac section)",
    url: "https://support.google.com/chrome/answer/157179?hl=zh-Hans",
    status: "verified",
    checked,
  },
  youtube: {
    title: "YouTube keyboard shortcuts",
    url: "https://support.google.com/youtube/answer/7631406?hl=zh-Hans",
    status: "verified",
    checked,
  },
  mail: {
    title: "Mail keyboard shortcuts",
    url: "https://support.apple.com/zh-cn/guide/mail/mlhlb94f262b/mac",
    status: "verified",
    checked: "2026-12-28",
    note: "Command-N draft, Command-R reply, Shift-Command-A attach. Layout/language can change bindings; verify the current menu. No send/archive/delete shortcut added.",
  },
  "mail-search": {
    title: "Search for emails in Mail on Mac",
    url: "https://support.apple.com/guide/mail/search-for-emails-mlhlp1003/mac",
    status: "verified",
    checked: "2026-12-26",
  },
  gmail: {
    title: "Gmail keyboard shortcuts",
    url: "https://support.google.com/mail/answer/6594?hl=zh-Hans",
    status: "verified",
    checked,
  },
  bilibili: {
    title: "Bilibili help center",
    url: "https://www.bilibili.com/blackboard/help.html",
    status: "reachable-index-only",
    checked,
  },
  wechat: {
    title: "WeChat for Mac",
    url: "https://mac.weixin.qq.com/",
    status: "blocked-403",
    checked,
  },
  xhs: {
    title: "Xiaohongshu",
    url: "https://www.xiaohongshu.com/explore",
    status: "blocked-403",
    checked,
  },
  zhihu: {
    title: "Zhihu",
    url: "https://www.zhihu.com/",
    status: "blocked-403",
    checked,
  },
  feishu: {
    title: "Feishu help center",
    url: "https://www.feishu.cn/hc/zh-CN",
    status: "blocked-403",
    checked,
  },
  dingtalk: {
    title: "DingTalk",
    url: "https://www.dingtalk.com/",
    status: "blocked-403",
    checked,
  },
  meeting: {
    title: "Tencent Meeting support",
    url: "https://meeting.tencent.com/support.html",
    status: "blocked-403",
    checked,
  },
  wps: {
    title: "WPS learning",
    url: "https://www.wps.cn/learning",
    status: "blocked-403",
    checked,
  },
  amap: {
    title: "Amap",
    url: "https://ditu.amap.com/",
    status: "blocked-403",
    checked,
  },
  league: {
    title: "League of Legends system requirements",
    url: "https://support-leagueoflegends.riotgames.com/hc/en-us/articles/201752684-Minimum-and-Recommended-System-Requirements",
    status: "blocked-403",
    checked,
  },
  "league-cn": {
    title: "英雄联盟官方网站",
    url: "https://lol.qq.com/",
    status: "blocked-403",
    checked,
  },
  honor: {
    title: "王者荣耀官方网站",
    url: "https://pvp.qq.com/",
    status: "blocked-403",
    checked,
  },
  wegame: {
    title: "WeGame 官方网站",
    url: "https://www.wegame.com.cn/",
    status: "blocked-403",
    checked,
  },
  steam: {
    title: "Steam platform overview",
    url: "https://store.steampowered.com/about/",
    status: "reachable-index-only",
    checked,
  },
  minecraft: {
    title: "Minecraft controls",
    url: "https://www.minecraft.net/en-us/article/minecraft-controls",
    status: "blocked-403",
    checked,
  },
  dota: {
    title: "Dota 2 official Steam store page",
    url: "https://store.steampowered.com/app/570/Dota_2/",
    status: "reachable-index-only",
    checked,
  },
};
module.exports = { sources };
