// Compact, maintainable app handbook for common workflows. Only entries that
// match the request are injected, keeping prompts short while giving the
// planner dependable ways to operate popular apps.
const entries = [
  {
    match: /微信|wechat|weixin|发消息|发给|联系人|聊天记录|朋友圈/iu,
    tips: [
      "WeChat: switch to 微信 first; focus search with primary+f (or the search box), type the exact contact or chat name, wait for results, press enter to open the chat, type the message, then press enter to send.",
      "Speech may write a contact's name with homophone characters: search by pinyin or a partial name, open the best match and confirm the chat title before sending.",
      "Sharing a link: copy it (primary+c), switch to 微信, open the chat, paste (primary+v), verify the chat title matches the recipient, then press enter.",
      "Never guess a contact. If several matches appear, pick the exact match or ask the user.",
    ],
  },
  {
    match: /小红书|xiaohongshu|rednote|xhs/iu,
    tips: [
      "Xiaohongshu: open the note, click 分享/Share, choose 复制链接 (Copy link) or send to a friend; after copying, switch to 微信 and paste the link.",
    ],
  },
  {
    match: /地图|map|高德|百度地图|amap|google maps|导航|路线/iu,
    tips: [
      "Maps: use small scroll steps (scroll 200–300) to zoom or pan instead of pagedown, or click the visible +/- zoom buttons; some web maps also zoom with = / - when focused.",
      "Route planning: type the destination in the search box, wait for suggestions, pick the exact match, then confirm departure.",
    ],
  },
  {
    match: /支付宝|转账|红包|收款|alipay|transfer|payment/iu,
    tips: [
      "Transfers: open the chat or 转账 page, enter the exact amount, and confirm the recipient name and amount on the confirmation screen before confirming.",
      "Never confirm a transfer when the recipient name or amount does not exactly match the user's request.",
    ],
  },
  {
    match: /滚动|往下|往下翻|翻页|scroll|page down/iu,
    tips: [
      "Use scroll with a moderate dy (200–600) for a partial scroll; pagedown jumps a whole page.",
    ],
  },
  {
    match: /音乐|music|网易云|qq音乐|spotify|听歌|播放/iu,
    tips: [
      "Music: press space (or click play/pause) to pause or resume; use volumeup/volumedown/mute for system volume.",
    ],
  },
  {
    match: /浏览器|chrome|safari|网页|网站|browser|website/iu,
    tips: [
      "Browsers: primary+l focuses the address bar, primary+t opens a tab, primary+w closes it, primary+= / primary+- zoom the page, primary+[ / primary+] go back/forward.",
      "If a browser hotkey does nothing, click once inside the browser window to give it keyboard focus, then retry once.",
    ],
  },
  {
    match: /备忘录|notes|文档|document|写下来/iu,
    tips: [
      "Notes: create or open a note, click into the body first, then type; primary+s saves when the app supports it.",
    ],
  },
];
function tipsFor(text, limit = 3) {
  const source = String(text || "");
  const result = [];
  for (const entry of entries) {
    if (!entry.match.test(source)) continue;
    for (const tip of entry.tips) {
      if (!result.includes(tip)) result.push(tip);
      if (result.length >= limit) return result;
    }
  }
  return result;
}
function prompt(text, limit = 3) {
  const tips = tipsFor(text, limit);
  return tips.length
    ? "App handbook (context only; adapt to the visible screen):\n" +
        tips.map((tip) => "- " + tip).join("\n")
    : "";
}
module.exports = { tipsFor, prompt, entries };
