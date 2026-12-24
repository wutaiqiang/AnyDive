const { quickCommand } = require("./languages");
const { shortcut } = require("./shortcuts");
const folders = ["desktop", "downloads", "documents", "pictures", "videos"];
const { installed, normalize, website, known } = require("./applications");
const chordPattern =
  "(?:(?:primary|ctrl|alt|shift|meta)\\s*\\+\\s*){0,4}(?:[a-z0-9,./=;'\\\\`\\[\\]-]|space|enter|tab|escape|backspace|delete|home|end|left|right|up|down|pageup|pagedown|f1[0-2]|f[1-9]|volumeup|volumedown|mute|brightnessup|brightnessdown)";
const chordOnly = new RegExp("^" + chordPattern + "$", "i");

const keyAliases = new Map([
  ["cmd", "meta"],
  ["command", "meta"],
  ["control", "ctrl"],
  ["option", "alt"],
  ["opt", "alt"],
  ["return", "enter"],
  ["esc", "escape"],
  ["spacebar", "space"],
  ["volume up", "volumeup"],
  ["vol up", "volumeup"],
  ["volume down", "volumedown"],
  ["vol down", "volumedown"],
  ["volume mute", "mute"],
  ["brightness up", "brightnessup"],
  ["brightness down", "brightnessdown"],
  ["bracketleft", "["],
  ["bracket left", "["],
  ["leftbracket", "["],
  ["bracketright", "]"],
  ["bracket right", "]"],
  ["rightbracket", "]"],
  ["minus", "-"],
  ["equal", "="],
  ["comma", ","],
  ["period", "."],
  ["dot", "."],
  ["slash", "/"],
  ["semicolon", ";"],
  ["quote", "'"],
  ["apostrophe", "'"],
  ["backquote", "`"],
  ["grave", "`"],
  ["backslash", "\\"],
  ["↵", "enter"],
  ["⌘", "meta"],
  ["⇧", "shift"],
  ["⌥", "alt"],
  ["⌃", "ctrl"],
  ["↑", "up"],
  ["↓", "down"],
  ["←", "left"],
  ["→", "right"],
]);
function normalizeChord(value) {
  if (typeof value !== "string") return;
  if (/[\p{Cc}\p{Cf}]/u.test(value)) return;
  const chord = value
    .trim()
    .replace(/^"(.*)"$/u, "$1")
    .toLowerCase()
    .replace(/([⌘⇧⌥⌃])(?=[^+\s])/gu, "$1+")
    .split("+")
    .map((part) => {
      const key = part
        .trim()
        .replace(/^arrow ?(up|down|left|right)$/, "$1")
        .replace(/^(up|down|left|right) arrow$/, "$1")
        .replace(/^page (up|down)$/, "page$1");
      return keyAliases.get(key) ?? key;
    })
    .join("+");
  if (chordOnly.test(chord)) return chord;
}

function spoken(input) {
  return input
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/^(?:hey,? )?any ?dive,? /, "")
    .replace(/^(?:can you |could you )/, "")
    .replace(/^please,? /, "")
    .replace(/,? please$/, "");
}
// Spoken Chinese scroll requests ("往下滑一点", "在这个论文里往上移动一点")
// rarely match the exact phrase table. Keep short, single-clause scroll
// instructions local so a small page nudge never becomes a full plan.
const zhScrollVerb = /(?:滑|划|滾|滚|捲|卷|挪|移)(?:动|動)?/u;
const zhScrollNegated =
  /(?:不要|不用|停止|取消|别(?!滑多|划多|滚多|滾多|挪多|移多))/u;
const zhScrollOther =
  /(?:打开|点击|点选|选择|搜索|查找|输入|发送|关闭|切换|播放|暂停|复制|粘贴|删除|刷新|返回|点赞|关注|分享|下载|购买|下单|支付|转账|看|读|买|卖|然后|接着|并且|以及|\b(?:click|open|type|press|scroll|switch|close|search|play|pause|send|save|delete|and|then)\b)/iu;
function chineseScroll(text, language) {
  if (
    language !== undefined &&
    !["auto", "zh", "zh-Hans", "zh-Hant"].includes(language)
  )
    return;
  const value = String(text || "")
    .trim()
    .replace(/[。.!！?？]+$/u, "");
  if (!value || value.length > 32) return;
  if (/[。.;；,，!！?？]/u.test(value)) return;
  if (/(?:吗|呢|怎么|为什么|为啥|如何|什么|能不能|可不可以)/u.test(value))
    return;
  if (zhScrollNegated.test(value)) return;
  const down = /(?:往下|向下)/u.test(value);
  const up = /(?:往上|向上)/u.test(value);
  if (down === up || !zhScrollVerb.test(value)) return;
  if (zhScrollOther.test(value)) return;
  const small =
    /(?:一点|一點|一些|稍微|小幅|别滑多|别划多|别滚多|别挪多)/u.test(value);
  return { action: "scroll", dy: (down ? 1 : -1) * (small ? 200 : 600) };
}
function local(input, language, platform = process.platform) {
  const literal = /^(type|label) ([\s\S]+)$/i.exec(input.trim());
  if (literal)
    return {
      action: literal[1].toLowerCase(),
      text: literal[2],
      ...(/^label$/i.test(literal[1]) ? { x: 500, y: 400 } : {}),
    };
  const text = spoken(input);
  const open = /^open (?:(?:my|the) )?(.+)$/.exec(text);
  const zh =
    ["auto", "zh", "zh-Hans", "zh-Hant", undefined].includes(language) &&
    /^(?:请|請)?(?:打开|打開|启动|啟動)\s*(.+?)。?$/.exec(text);
  if (open || zh) {
    const raw = (open || zh)[1].trim();
    const webOnly =
      /(?:网页版|网页端|网页|网站版|网站|web(?:site)?)\s*$/iu.test(raw);
    const name = normalize(
      raw.replace(/(?:网页版|网页端|网页|网站版|网站|web(?:site)?)\s*$/iu, ""),
    );
    const folder = name.replace(/ folder$/, "");
    if (webOnly) {
      const url = website(name);
      if (url) return { action: "open_url", text: url };
      return;
    }
    if (folders.includes(folder)) return { action: "open", text: folder };
    if (installed.find(name)) return { action: "open", text: name };
    const url = website(name);
    if (url) return { action: "open_url", text: url };
  }
  const notches =
    /^scroll (up|down) (?:by )?([1-9]\d?) (?:notches|steps|times)$/.exec(text);
  if (notches && Number(notches[2]) <= 25)
    return {
      action: "scroll",
      dy: (notches[1] === "up" ? -120 : 120) * Number(notches[2]),
    };
  // Three-finger swipe up is macOS Mission Control. Use its system keyboard
  // equivalent so the same overview appears and can be clicked like a person.
  const mission =
    /^(?:请|請|麻烦|麻煩|帮我|幫我)?\s*(?:打开|打開|开启|開啟|进入|進入|显示|顯示|用)?\s*(?:三指(?:往上|向上|上)?(?:滑|划|劃)|调度中心(?:界面)?|調度中心(?:介面)?|(?:所有)?窗口(?:概览|概覽)?|任务控制|任務控制|mission\s*control)\s*(?:一下|吧|切换程序|切換程式|切换窗口|切換視窗|切换应用|切換應用)?$/iu;
  if (mission.test(text))
    return {
      action: "press",
      text: platform === "win32" ? "meta+tab" : "ctrl+up",
    };
  const step = shortcut(text, platform);
  if (step) return step;
  const localized = quickCommand(input, language);
  if (localized) return localized;
  const scroll = chineseScroll(text, language);
  if (scroll) return scroll;
  const sw =
    /^(?:(?:switch|go|jump|take me|bring me)(?: back)? to|back to) (?:the )?(.+?)(?: app)?$/.exec(
      text,
    );
  const zhSw =
    /^(?:请|請)?(?:切换|切換|切回|回到|转到|轉到|换到|換到|切到|跳到)(?:到|至)?\s*(.+?)(?:应用|應用|app)?[。.!！?？]?$/i.exec(
      text,
    );
  if (sw || zhSw) {
    const name = normalize((sw || zhSw)[1]);
    if (name) {
      // On macOS explicit "switch" wording goes through the app switcher,
      // which uses Command+Space Spotlight so localized/alias names resolve
      // the way a person would resolve them. Plain "open" still launches
      // directly through LaunchServices.
      if (platform === "darwin") {
        // Only fast-path real apps (installed or well-known). "切到财经新闻"
        // is a tab on the page, not an application switch.
        if (installed.find(name) || known(name))
          return { action: "switch", text: name };
        return;
      }
      if (installed.find(name)) return { action: "open", text: name };
    }
  }
  for (const phrase of [input.trim(), text]) {
    const key = /^press (.+)$/i.exec(phrase);
    const chord = key && normalizeChord(key[1]);
    if (chord) return { action: "press", text: chord };
  }
  if (text === "click") return { action: "click" };
  const record = /^record (\d+)(?: seconds?)?$/.exec(text);
  if (record) return { action: "record", seconds: +record[1] };
  return quickCommand(input, language);
}

class LocalCommands {
  constructor(now = () => performance.now()) {
    this.now = now;
  }
  reset() {
    this.previous = null;
  }
  match(input, language = "auto") {
    const previous = this.previous;
    this.reset();
    if (previous && this.now() - previous.at < 15000) {
      const text = spoken(input);
      const chinese = ["auto", "zh", "zh-Hans", "zh-Hant"].includes(language);
      const phrase = input.trim().replace(/[。！？.!?]$/, "");
      if (
        /^(?:again|once more|one more time|keep scrolling|scroll more)$/.test(
          text,
        ) ||
        (chinese && /^(?:再滚一次|再滾一次|再捲動一次)$/.test(phrase))
      )
        return { action: "scroll", dy: previous.dy };
      if (
        /^(?:a little more|a bit more|scroll a little more)$/.test(text) ||
        (chinese && /^(?:再滚动一点|再滾動一點|再捲動一點)$/.test(phrase))
      )
        return { action: "scroll", dy: Math.sign(previous.dy) * 200 };
    }
    return local(input, language);
  }
  completed(step) {
    if (step.action === "scroll" && step.dy)
      this.previous = { at: this.now(), dy: step.dy };
  }
}
const actions = [
  "open",
  "open_url",
  "switch",
  "create_text",
  "move",
  "click",
  "double_click",
  "right_click",
  "scroll",
  "press",
  "type",
  "label",
  "box",
  "line",
  "copy_region",
  "record",
  "wait",
];
const number = { type: "number", minimum: 0, maximum: 1000 };
const maxSteps = 8;
const tool = {
  type: "function",
  name: "desktop",
  description: `Perform 1–${maxSteps} ordered actions per call, including waits. All positions and dimensions use 0 to 1000 on each axis. Inspect the new screen before the next batch.`,
  parameters: {
    type: "object",
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: maxSteps,
        items: {
          type: "object",
          required: ["action"],
          properties: {
            action: { type: "string", enum: actions },
            x: number,
            y: number,
            w: number,
            h: number,
            text: {
              type: "string",
              description:
                "Literal text, shortcut, application name, or an http(s) URL for open_url. open accepts installed apps; open_url opens a website in the default browser; switch activates or opens an app and can use Spotlight on macOS. create_text saves a new private plain text file. No filesystem paths.",
            },
            document: {
              type: "boolean",
              description:
                "On open only: open the most recent file created earlier in this batch with the named application.",
            },
            dy: {
              type: "integer",
              description: "Scroll amount. Positive down.",
            },
            seconds: {
              type: "number",
              description: "Recording length, 1–15 seconds",
            },
          },
        },
      },
    },
  },
};
function validate(steps) {
  if (!Array.isArray(steps) || !steps.length || steps.length > maxSteps)
    throw Error(`Expected 1–${maxSteps} actions`);
  let created = false;
  for (const s of steps) {
    if (!s || !actions.includes(s.action)) throw Error("Unsupported action");
    const { action: a, x, y, w, h } = s;
    if (
      [
        "open",
        "open_url",
        "switch",
        "create_text",
        "type",
        "press",
        "label",
      ].includes(a) &&
      (typeof s.text !== "string" || !s.text || s.text.length > 5000)
    )
      throw Error("Invalid text");
    if (
      s.document !== undefined &&
      (typeof s.document !== "boolean" || a !== "open")
    )
      throw Error("Invalid document reference.");
    if (a === "create_text") {
      if (s.text.includes("\0")) throw Error("Expected plain text.");
      created = true;
    }
    if (a === "open") {
      const name = normalize(s.text);
      if (
        s.document &&
        (!created || folders.includes(name) || process.platform === "win32")
      )
        throw Error("Invalid document reference.");
      if (!folders.includes(name)) installed.require(name);
      s.text = name;
    }
    if (a === "switch") {
      const name = normalize(s.text);
      if (!name) throw Error("Unsupported app");
      s.text = name;
    }
    if (a === "open_url") {
      const url = String(s.text || "").trim();
      if (!/^https?:\/\/[^\s]+$/iu.test(url) || url.length > 2048)
        throw Error("Invalid URL");
      s.text = url;
    }
    if (a === "press") {
      const chord = normalizeChord(s.text);
      if (!chord) throw Error("Unsupported shortcut");
      s.text = chord;
    }
    if (a === "scroll" && (!Number.isInteger(s.dy) || Math.abs(s.dy) > 3000))
      throw Error("Invalid scroll amount");
    if (
      a === "record" &&
      (!Number.isInteger(s.seconds) || s.seconds < 1 || s.seconds > 15)
    )
      throw Error("Record 1–15 seconds");
    if (
      ["move", "label", "line", "box", "copy_region"].includes(a) ||
      x != null ||
      y != null
    ) {
      if (![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1000))
        throw Error("Invalid position");
    }
    if (
      ["box", "line", "copy_region"].includes(a) &&
      (![w, h].every((n) => Number.isFinite(n) && n > 0) ||
        x + w > 1000 ||
        y + h > 1000)
    )
      throw Error("Invalid region");
  }
  return steps;
}
module.exports = {
  normalizeChord,
  local,
  LocalCommands,
  folders,
  validate,
  tool,
  maxSteps,
};
