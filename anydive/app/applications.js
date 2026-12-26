const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { promisify } = require("node:util");
const run = promisify(require("node:child_process").execFile);

function normalize(name) {
  if (
    typeof name !== "string" ||
    name.length > 160 ||
    /[\\/:\p{Cc}\p{Cf}]/u.test(name)
  )
    return "";
  return name
    .normalize("NFKC")
    .trim()
    .replace(/\.app$/i, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}
// Spoken and written aliases for common apps. The first entry is also the
// preferred Spotlight query. Keep each group to a single application.
const aliasGroups = [
  ["微信", "wechat", "weixin"],
  ["企业微信", "wecom", "qiye weixin"],
  ["小红书", "xiaohongshu", "xhs", "rednote"],
  ["知乎", "zhihu"],
  ["微博", "weibo"],
  ["百度", "baidu"],
  ["京东", "jd", "jingdong"],
  ["youtube", "油管"],
  ["github"],
  ["抖音", "douyin"],
  ["qq", "腾讯qq"],
  ["钉钉", "dingtalk", "dingding"],
  ["飞书", "feishu", "lark"],
  ["支付宝", "alipay"],
  ["淘宝", "taobao"],
  ["哔哩哔哩", "bilibili", "b站", "b zhan"],
  ["网易云音乐", "netease cloud music", "neteasemusic", "cloudmusic"],
  ["高德地图", "amap", "gaode", "gaode maps"],
  ["百度地图", "baidu maps", "baidumap"],
  ["备忘录", "notes"],
  ["提醒事项", "reminders"],
  ["日历", "calendar"],
  ["音乐", "music"],
  ["终端", "terminal"],
  ["访达", "finder"],
  ["系统设置", "system settings", "system preferences"],
  ["信息", "messages", "imessage"],
  ["邮件", "mail"],
  ["照片", "photos"],
  ["计算器", "calculator"],
  ["微信读书", "weread", "wechat read"],
  ["腾讯会议", "tencent meeting"],
  ["腾讯视频", "tencent video"],
  ["爱奇艺", "iqiyi"],
  ["优酷", "youku"],
  ["百度网盘", "baidu netdisk"],
  ["safari", "safari浏览器"],
  ["chrome", "google chrome", "谷歌浏览器", "chrome浏览器"],
  ["vscode", "visual studio code", "vs code"],
];
// Only well-known first-party sites are opened automatically. A local app
// still wins for a plain "打开 X"; the website is used for an explicit
// "网页版/网站/web" request or when the app is not installed.
const websiteGroups = [
  ["小红书", "xiaohongshu", "xhs", "rednote", "https://www.xiaohongshu.com"],
  ["知乎", "zhihu", "https://www.zhihu.com"],
  ["微博", "weibo", "https://weibo.com"],
  ["百度", "baidu", "https://www.baidu.com"],
  ["京东", "jd", "jingdong", "https://www.jd.com"],
  ["youtube", "油管", "https://www.youtube.com"],
  ["github", "https://github.com"],
  ["微信", "wechat", "weixin", "https://wx.qq.com"],
  ["抖音", "douyin", "https://www.douyin.com"],
  ["哔哩哔哩", "bilibili", "b站", "b zhan", "https://www.bilibili.com"],
  [
    "网易云音乐",
    "netease cloud music",
    "neteasemusic",
    "https://music.163.com",
  ],
  ["高德地图", "amap", "gaode", "https://www.amap.com"],
  ["百度地图", "baidu maps", "baidumap", "https://map.baidu.com"],
  ["支付宝", "alipay", "https://www.alipay.com"],
  ["淘宝", "taobao", "https://www.taobao.com"],
  ["腾讯视频", "tencent video", "https://v.qq.com"],
  ["爱奇艺", "iqiyi", "https://www.iqiyi.com"],
  ["优酷", "youku", "https://www.youku.com"],
  ["百度网盘", "baidu netdisk", "https://pan.baidu.com"],
  ["飞书", "feishu", "lark", "https://www.feishu.cn"],
  ["钉钉", "dingtalk", "dingding", "https://www.dingtalk.com"],
  ["腾讯会议", "tencent meeting", "https://meeting.tencent.com"],
  ["微信读书", "weread", "https://weread.qq.com"],
];
const aliases = new Map();
const preferred = new Map();
const websites = new Map();
for (const group of aliasGroups) {
  const names = group.map(normalize).filter(Boolean);
  if (!names.length) continue;
  for (const name of names) {
    aliases.set(
      name,
      names.filter((other) => other !== name),
    );
    if (!preferred.has(name)) preferred.set(name, names[0]);
  }
}
for (const group of websiteGroups) {
  const url = group.at(-1);
  for (const name of group.slice(0, -1)) {
    const key = normalize(name);
    if (key) websites.set(key, url);
  }
}
function aliasesOf(name) {
  const key = normalize(name);
  return key ? aliases.get(key) || [] : [];
}
// True for app names people commonly ask for (localized or alias), even when
// the app is not installed on this machine. Used to keep "switch to X" from
// hijacking unrelated page/UI targets such as a news tab called "财经新闻".
function known(name) {
  const key = normalize(name);
  return !!key && aliases.has(key);
}
function preferredQuery(name) {
  const key = normalize(name);
  return key ? preferred.get(key) || key : "";
}
function website(name) {
  const key = normalize(name);
  if (!key) return "";
  if (websites.has(key)) return websites.get(key);
  for (const alias of aliases.get(key) || [])
    if (websites.has(alias)) return websites.get(alias);
  return "";
}
class Catalog {
  constructor(entries = []) {
    this.names = new Map();
    for (const entry of entries) {
      for (const name of entry.names) {
        const key = normalize(name);
        if (!key || key.startsWith("-")) continue;
        if (!this.names.has(key)) this.names.set(key, entry);
        else if (this.names.get(key)?.path !== entry.path)
          this.names.set(key, null);
      }
    }
  }
  find(name) {
    const key = normalize(name);
    if (!key) return undefined;
    if (this.names.has(key)) return this.names.get(key);
    for (const alias of aliases.get(key) || [])
      if (this.names.has(alias)) return this.names.get(alias);
    return undefined;
  }
  require(name) {
    const match = this.find(name);
    if (match === null) throw Error("Ambiguous application: " + name);
    if (!match) throw Error("Unsupported app");
    return match;
  }
}
const installed = new Catalog();

async function files(dir, extension, depth) {
  const list = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const result = [];
  for (const e of list) {
    if (e.name.startsWith(".") || e.isSymbolicLink()) continue;
    const file = path.join(dir, e.name);
    if (e.name.toLowerCase().endsWith(extension)) {
      if (extension === ".app" ? e.isDirectory() : e.isFile())
        result.push(file);
    } else if (depth && e.isDirectory() && !e.name.includes("."))
      result.push(...(await files(file, extension, depth - 1)));
  }
  return result;
}
function macReader() {
  const lib = require("koffi").load(
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
  );
  const bind = (s) => lib.func(s);
  const makeData = bind("void *CFDataCreate(void *,const void *,long)");
  const parse = bind(
    "void *CFPropertyListCreateWithData(void *,void *,long,void *,void *)",
  );
  const get = bind("void *CFDictionaryGetValue(void *, void *)");
  const str = bind(
    "void *CFStringCreateWithCString(void *, const char *, uint32_t)",
  );
  const copy = bind("bool CFStringGetCString(void *,void *,long,uint32_t)");
  const type = bind("unsigned long CFGetTypeID(void *)");
  const stringType = bind("unsigned long CFStringGetTypeID(void)")();
  const dictType = bind("unsigned long CFDictionaryGetTypeID(void)")();
  const release = bind("void CFRelease(void *)");
  const utf8 = 0x08000100;
  const lookup = (dict, key) => {
    if (!dict || type(dict) !== dictType) return null;
    const k = str(null, key, utf8);
    const value = get(dict, k);
    release(k);
    return value;
  };
  const languages = new Set(["en", "zh-Hans", "zh_CN", "zh-Hant", "zh_TW"]);
  const locale = new Intl.Locale(
    Intl.DateTimeFormat().resolvedOptions().locale,
  );
  for (const id of [
    locale.language,
    locale.baseName,
    locale.baseName.replaceAll("-", "_"),
  ])
    languages.add(id);
  async function read(file, table = false) {
    const raw = await fs.readFile(file).catch(() => null);
    if (!raw?.length || raw.length > 4 * 1024 * 1024) return [];
    const data = makeData(null, raw, raw.length);
    const plist = parse(null, data, 0, null, null);
    release(data);
    if (!plist) return [];
    const names = [];
    try {
      for (const dict of table
        ? [...languages].map((lang) => lookup(plist, lang))
        : [plist]) {
        for (const key of ["CFBundleDisplayName", "CFBundleName"]) {
          const value = lookup(dict, key);
          if (!value || type(value) !== stringType) continue;
          const buf = Buffer.alloc(1024);
          if (copy(value, buf, buf.length, utf8))
            names.push(buf.toString("utf8", 0, buf.indexOf(0)));
        }
      }
    } finally {
      release(plist);
    }
    return names;
  }
  return async (file) => {
    const dir = path.join(file, "Contents", "Resources");
    const resources = await fs.readdir(dir).catch(() => []);
    const sources = [read(path.join(file, "Contents", "Info.plist"))];
    if (resources.includes("InfoPlist.loctable"))
      sources.push(read(path.join(dir, "InfoPlist.loctable"), true));
    for (const lang of languages)
      if (resources.includes(lang + ".lproj"))
        sources.push(
          read(path.join(dir, lang + ".lproj", "InfoPlist.strings")),
        );
    return [...new Set((await Promise.all(sources)).flat())];
  };
}
async function discover(
  platform = process.platform,
  env = process.env,
  home = os.homedir(),
) {
  if (platform === "win32") return new Catalog([]);
  const mac = platform === "darwin";
  const extension = mac ? ".app" : ".desktop";
  const roots = mac
    ? ["/Applications", "/System/Applications", path.join(home, "Applications")]
    : [
        env.XDG_DATA_HOME || path.join(home, ".local/share"),
        ...(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":"),
      ]
        .filter((p) => path.isAbsolute(p))
        .map((root) => path.join(root, "applications"));
  const read = mac ? macReader() : null;
  const entries = [];
  for (const root of roots) {
    for (const file of await files(root, extension, mac ? 1 : 4)) {
      const names = [path.basename(file).slice(0, -extension.length)];
      if (mac) names.push(...(await read(file)));
      if (!mac) {
        const source = await fs.readFile(file, "utf8").catch(() => "");
        const section =
          source.split(/^\[Desktop Entry\]\s*$/m)[1]?.split(/^\[/m)[0] || "";
        if (
          !/^Type=Application\s*$/m.test(section) ||
          /^(?:Hidden|NoDisplay)=true\s*$/m.test(section)
        )
          continue;
        for (const m of section.matchAll(/^Name(?:\[[^\]]+\])?=(.+)$/gm))
          names.push(m[1]);
      }
      entries.push({ path: file, names });
    }
  }
  return new Catalog(entries);
}
async function refresh() {
  const catalog = await discover();
  installed.names = catalog.names;
}
async function launch(entry, document, signal) {
  signal?.throwIfAborted();
  if (process.platform === "win32")
    throw Error("Windows requires visual input.");
  const stat = await fs.lstat(entry.path);
  signal?.throwIfAborted();
  if (stat.isSymbolicLink()) throw Error("Application changed. Try again.");
  if (process.platform === "darwin") {
    await run(
      "/usr/bin/open",
      ["-a", entry.path, ...(document ? [document] : [])],
      { timeout: 10000, signal },
    );
  } else if (process.platform === "linux") {
    await run("gio", ["launch", entry.path, ...(document ? [document] : [])], {
      timeout: 10000,
      signal,
    });
  }
}
// macOS activation for an already running app. `open -a` hands focus to the
// app the way the Dock would, which still works when NSRunningApplication's
// activate returns before the window server processes the switch.
async function activatePath(appPath, signal) {
  signal?.throwIfAborted();
  if (process.platform !== "darwin" || !appPath) return false;
  await run("/usr/bin/open", ["-a", appPath], { timeout: 5000, signal });
  return true;
}
// LaunchServices resolves an app name (including localized display names)
// without showing the Spotlight user interface. Try the spoken name first,
// then its known aliases so "微信" can still land on an app bundle named
// "WeChat". Returns the candidate that opened, or "" when none matched.
async function launchByName(name, signal) {
  signal?.throwIfAborted();
  if (process.platform !== "darwin") return "";
  const raw = String(name || "").trim();
  if (!raw) return "";
  const seen = new Set();
  const candidates = [];
  for (const candidate of [raw, preferredQuery(raw), ...aliasesOf(raw)]) {
    const value = String(candidate || "").trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    candidates.push(value);
  }
  for (const candidate of candidates) {
    signal?.throwIfAborted();
    try {
      await run("/usr/bin/open", ["-a", candidate], { timeout: 8000, signal });
      signal?.throwIfAborted();
      return candidate;
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  return "";
}
// Opens system search (Cmd+Space on macOS), types the app name and confirms
// the top result. frontmost() reports the frontmost application id so we can
// avoid typing into the previous app if search did not open. Spotlight is a
// panel and does not always become NSWorkspace.frontmostApplication, so
// callers can also pass probe() to check the focused AX application.
async function spotlight(
  query,
  {
    driver,
    frontmost,
    probe,
    signal,
    check = () => {},
    delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  } = {},
) {
  const current = () => {
    signal?.throwIfAborted();
    check();
  };
  const wait = async (ms) => {
    // Race injected delays too: a late/uncooperative adapter must not type.
    if (signal) await require("./visual-lanes").abortable(delay(ms), signal);
    else await delay(ms);
    current();
  };
  current();
  const name = preferredQuery(query);
  if (!name) throw Error("Unsupported app");
  if (!driver) throw Error("Application switching unavailable.");
  const before = frontmost ? frontmost() : 0;
  await driver.press("meta+space");
  if (frontmost || probe) {
    let focused = false;
    for (let attempt = 0; attempt < 12 && !focused; attempt++) {
      await wait(60);
      focused = !!(probe?.() || (frontmost && frontmost() !== before));
    }
    if (!focused) {
      const error = Error("Could not open Spotlight.");
      error.code = "SPOTLIGHT_UNAVAILABLE";
      throw error;
    }
    await wait(120);
  } else await wait(380);
  // Spotlight can retain the previous query. Select it first so the new
  // spoken/localized name replaces the old one instead of appending to it.
  current();
  await driver.press("meta+a");
  current();
  await driver.type(name);
  await wait(260);
  current();
  await driver.press("enter");
  current();
}
module.exports = {
  Catalog,
  installed,
  normalize,
  aliasesOf,
  known,
  preferredQuery,
  website,
  refresh,
  launch,
  activatePath,
  launchByName,
  discover,
  spotlight,
};
