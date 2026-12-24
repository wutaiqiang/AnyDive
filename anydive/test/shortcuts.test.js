require("./fixtures/catalog.cjs");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { local, LocalCommands, validate } = require("../app/commands");
const { chord } = require("../app/linux");
const LocalVision = require("../app/local-vision");
const { Vercel } = require("../app/vercel");
const { endpoint } = require("../app/local-services");

test("allow only named folders and apps, including polite spoken requests", () => {
  for (const [input, name] of [
    ["Hey AnyDive, can you open Chrome?", "chrome"],
    ["Hey, Any Dive, can you open Chrome?", "chrome"],
    ["AnyDive, please open my Downloads folder.", "downloads"],
    ["Open the desktop", "desktop"],
    ["Open my documents", "documents"],
    ["Could you open pictures, please?", "pictures"],
    ["open videos", "videos"],
  ]) {
    const step = local(input);
    assert.deepEqual(step, { action: "open", text: name });
    validate([step]);
  }
  for (const input of [
    "Hey, Other App, open Chrome",
    "open ../Documents",
    "open the chrome folder",
    "open https://example.com",
    "don't open Chrome",
    "open constructor",
    "click and scroll down",
    "press enter then click",
    "scroll more",
    "scroll up if needed",
    "open downloads and erase them",
    "double click the second one",
    "open my work folder",
    "Hey, Any Dive, don't open Chrome",
    "scroll down, then go back up",
    "go to the next tab and close it",
    "switch to the previous tab if it is open",
  ])
    assert.equal(local(input), undefined, input);
  assert.throws(
    () => validate([{ action: "open", text: "/tmp" }]),
    /Unsupported app/,
  );
});

test("model shortcuts are checked before any step in the batch runs", () => {
  for (const text of [
    "f13",
    "shift",
    "alt+",
    "a+b",
    "ctrl+--help",
    "__proto__",
  ])
    assert.throws(
      () =>
        validate([
          { action: "click", x: 10, y: 10 },
          { action: "type", text: "hello" },
          { action: "press", text },
        ]),
      /Unsupported shortcut/,
      text,
    );
  for (const text of ["primary+[", "Ctrl + Shift + T", "meta+]", "escape"]) {
    validate([{ action: "press", text }]);
    chord(text);
  }
});
test("navigation, selection and formatting send chords supported by each platform", () => {
  for (const [input, other, mac = other] of [
    ["open a new tab", "primary+t"],
    ["switch to tab 3", "primary+3"],
    ["next tab", "ctrl+tab"],
    ["go to the next tab", "ctrl+tab"],
    ["switch to the previous tab", "ctrl+shift+tab"],
    ["go to last tab", "primary+9"],
    ["previous tab", "ctrl+shift+tab"],
    ["reopen closed tab", "primary+shift+t"],
    ["select the address bar", "primary+l"],
    ["find on page", "primary+f"],
    ["go back", "alt+left", "primary+["],
    ["go forward", "alt+right", "primary+]"],
    ["switch apps", "alt+tab", "meta+space"],
    ["switch programs", "alt+tab", "meta+space"],
    ["zoom in", "primary+="],
    ["zoom out", "primary+-"],
    ["reset zoom", "primary+0"],
    ["page down", "pagedown"],
    ["scroll to the top", "ctrl+home", "primary+up"],
    ["select previous word", "ctrl+shift+left", "alt+shift+left"],
    ["select to the end of the line", "shift+end", "primary+shift+right"],
    ["underline the selection", "primary+u"],
    ["bold selected text", "primary+b"],
    ["press the right arrow key", "right"],
    ["press primary+.", "primary+."],
  ]) {
    for (const platform of ["linux", "win32", "darwin"]) {
      const step = local(input, "en", platform);
      assert.deepEqual(
        step,
        { action: "press", text: platform === "darwin" ? mac : other },
        input,
      );
      chord(step.text);
      validate([step]);
    }
  }
  assert.equal(local("tab 10"), undefined);
});
test("pointer actions use the current location and literals preserve punctuation", () => {
  assert.deepEqual(local("Double click."), { action: "double_click" });
  assert.deepEqual(local("Right-click"), { action: "right_click" });
  assert.deepEqual(local("Take a screenshot."), {
    action: "copy_region",
    x: 0,
    y: 0,
    w: 1000,
    h: 1000,
  });
  assert.equal(local("type Hello,   please?").text, "Hello,   please?");
  assert.equal(local("label Already\nDone!").text, "Already\nDone!");
  assert.throws(() => validate([local("scroll down 3001")]), /Invalid scroll/);
});
test("exact shortcuts accept whitespace after sentence-final punctuation", () => {
  const commands = new LocalCommands();
  for (const [input, language, expected] of [
    [" 向下滚动。   ", "zh-Hans", { action: "scroll", dy: 600 }],
    ["向下捲動。\u3000", "zh-Hant", { action: "scroll", dy: 600 }],
    ["Desplázate hacia abajo.\t", "es", { action: "scroll", dy: 600 }],
    ["Open calculator.   ", "en", { action: "open", text: "calculator" }],
  ])
    assert.deepEqual(commands.match(input, language), expected, language);
  for (const [input, language] of [
    ["不要向下滚动。   ", "zh-Hans"],
    ["向下捲動。接著停住。\u3000", "zh-Hant"],
    ["No te desplaces; desplázate hacia abajo. ", "es"],
    ["Desplázate hacia abajo. ", "zh-Hans"],
    ["Don't open calculator. ", "en"],
  ])
    assert.equal(commands.match(input, language), undefined, input);
});
test("a little more follows only a recent, completed local scroll", () => {
  let now = 10;
  const commands = new LocalCommands(() => now);
  const down = commands.match("Scroll down a bit.");
  assert.deepEqual(down, { action: "scroll", dy: 200 });
  assert.deepEqual(local("scroll down a little bit more"), down);
  assert.equal(commands.match("A little more."), undefined);
  commands.completed(down);
  now += 14999;
  assert.deepEqual(commands.match("A little more."), down);
  assert.equal(commands.match("A little more."), undefined);
  const up = commands.match("scroll up 400");
  commands.completed(up);
  assert.deepEqual(commands.match("Scroll a little more."), {
    action: "scroll",
    dy: -200,
  });
  for (const interrupt of [
    () => {
      now += 15000;
    },
    () => commands.match("which page is this?"),
    () => commands.match("click"),
    () => commands.reset(),
  ]) {
    commands.completed(up);
    interrupt();
    assert.equal(commands.match("A bit more."), undefined);
  }
});

test("Chinese scroll follow-ups need a recent local direction and an exact phrase", () => {
  let now = 0;
  const commands = new LocalCommands(() => now);
  for (const language of ["auto", "zh", "zh-Hans", "zh-Hant"]) {
    for (const text of ["再滚动一点。", "再滾動一點", "再捲動一點！ "]) {
      const step = commands.match("向上滚动", language);
      assert.equal(commands.match(text, language), undefined);
      commands.completed(step);
      assert.deepEqual(commands.match(text, language), {
        action: "scroll",
        dy: -200,
      });
      assert.equal(commands.match(text, language), undefined);
    }
  }
  const down = local("向下滚动");
  commands.completed(down);
  now += 14999;
  assert.deepEqual(commands.match("再滚动一点"), { action: "scroll", dy: 200 });
  commands.completed(down);
  commands.reset();
  assert.equal(commands.match("再捲動一點"), undefined);
  commands.completed(down);
  commands.match("click");
  assert.equal(commands.match("再滚动一点"), undefined);
  for (const [text, language] of [
    ["再滚动一点", "ja"],
    ["再捲動一點", "yue"],
    ["不要再滚动一点", "zh"],
    ["再滚动一点然后点击", "zh-Hans"],
    ["再一點", "zh-Hant"],
  ]) {
    commands.completed(down);
    assert.equal(commands.match(text, language), undefined);
    assert.equal(commands.match("再滚动一点"), undefined);
  }
  commands.completed(down);
  now += 15000;
  assert.equal(commands.match("再滾動一點"), undefined);
});

for (const Client of [LocalVision, Vercel])
  test(
    Client.name +
      " routes Whisper shortcuts without requesting a screen or a model",
    async () => {
      const lines = [
        "Scroll down.",
        "A little more.",
        "Next tab.",
        "向下捲動。",
        "再滚动一点。",
      ];
      const steps = [];
      const client = new Client(
        null,
        {
          arm() {},
          status() {},
          done() {},
          cancel() {},
          error: assert.fail,
          frame: assert.fail,
          act: async ([step], localOnly) => {
            assert.equal(localOnly, true);
            steps.push(step);
          },
        },
        async (url) => {
          assert.equal(url, endpoint("whisper") + "/inference");
          return Response.json({ text: lines.shift() });
        },
      );
      const turns = lines.length;
      for (let turn = 0; turn < turns; turn++)
        await client.ask(null, "data:audio/wav;base64,YXVkaW8=");
      assert.deepEqual(steps, [
        { action: "scroll", dy: 600 },
        { action: "scroll", dy: 200 },
        { action: "press", text: "ctrl+tab" },
        { action: "scroll", dy: 600 },
        { action: "scroll", dy: 200 },
      ]);
    },
  );

test("open preserves exact installed application identities", () => {
  for (const [text, name] of [
    ["Chrome", "chrome"],
    [" Google Chrome.app ", "google chrome"],
    ["Safari", "safari"],
    ["Web Browser", "web browser"],
    ["Finder", "finder"],
    ["System Settings", "system settings"],
    ["Downloads", "downloads"],
  ]) {
    const [step] = validate([{ action: "open", text }]);
    assert.equal(step.text, name, text);
  }
});

test("open still rejects web addresses and anything unlisted", () => {
  for (const text of [
    "YouTube",
    "youtube.com",
    "https://www.youtube.com/",
    "chrome.exe",
    "/tmp",
    "__proto__",
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ms-settings:",
    "Constructor",
  ])
    assert.throws(
      () => validate([{ action: "open", text }]),
      /Unsupported app/,
      text,
    );
});

test("normalize common keyboard names without permitting compound commands", () => {
  for (const [input, expected] of [
    ["Cmd + Space", "meta+space"],
    ["⌘⇧P", "meta+shift+p"],
    ["command+option+ArrowLeft", "meta+alt+left"],
    ["Control+Return", "ctrl+enter"],
    ["Esc", "escape"],
    ["Page Down", "pagedown"],
    ["⌘+Spacebar", "meta+space"],
    ["cmd+bracketleft", "meta+["],
    ["Cmd+BracketRight", "meta+]"],
    ["cmd+minus", "meta+-"],
    ["cmd+semicolon", "meta+;"],
  ]) {
    const [step] = validate([{ action: "press", text: input }]);
    assert.equal(step.text, expected);
    chord(step.text);
  }
  for (const input of [
    "cmd++space",
    "cmd+space then enter",
    "cmd+\nspace",
    "⌘",
    "cmd+__proto__",
  ]) {
    assert.throws(
      () => validate([{ action: "press", text: input }]),
      /Unsupported shortcut/,
    );
  }
});

test("volume commands use native media keys", () => {
  for (const [input, key] of [
    ["volume up", "volumeup"],
    ["turn the volume up", "volumeup"],
    ["louder", "volumeup"],
    ["Volume up!", "volumeup"],
    ["音量调大", "volumeup"],
    ["把音量调大一点", "volumeup"],
    ["调大声音", "volumeup"],
    ["volume down", "volumedown"],
    ["quieter", "volumedown"],
    ["把音量调小", "volumedown"],
    ["调小声音", "volumedown"],
    ["mute", "mute"],
    ["mute volume", "mute"],
    ["静音", "mute"],
    ["关闭声音", "mute"],
  ])
    assert.deepEqual(
      local(input, "en", "darwin"),
      { action: "press", text: key },
      input,
    );
  assert.deepEqual(validate([{ action: "press", text: "Cmd + Volume Up" }]), [
    { action: "press", text: "meta+volumeup" },
  ]);
  for (const text of ["volumeup", "volumedown", "mute", "meta+mute"])
    assert.doesNotThrow(() => validate([{ action: "press", text }]), text);
});

test("spoken volume requests map to media keys inside longer sentences", () => {
  const { systemMedia } = require("../app/shortcuts");
  for (const [input, key] of [
    ["把这个视频的外放声音调大现在是静音", "volumeup"],
    ["把声音调小一点", "volumedown"],
    ["取消静音", "mute"],
    ["把声音关掉", "mute"],
    ["大声一点", "volumeup"],
  ])
    assert.deepEqual(
      systemMedia(input, "darwin"),
      { action: "press", text: key },
      input,
    );
  assert.equal(systemMedia("打开设置", "darwin"), null);
  assert.equal(systemMedia("调大音量", "linux"), null);
});

test("system, window and editing shortcuts work in English and Chinese", () => {
  for (const [input, platform, expected] of [
    ["copy", "darwin", "primary+c"],
    ["复制", "darwin", "primary+c"],
    ["粘贴", "darwin", "primary+v"],
    ["保存", "darwin", "primary+s"],
    ["撤销", "darwin", "primary+z"],
    ["重做", "darwin", "primary+shift+z"],
    ["全选", "darwin", "primary+a"],
    ["锁屏", "darwin", "ctrl+meta+q"],
    ["锁屏", "win32", "meta+l"],
    ["切换程序", "darwin", "meta+space"],
    ["切换程序", "win32", "alt+tab"],
    ["切换应用", "darwin", "meta+space"],
    ["切换软件", "darwin", "meta+space"],
    ["调度中心", "darwin", "ctrl+up"],
    ["三指上滑", "darwin", "ctrl+up"],
    ["三指往上滑", "darwin", "ctrl+up"],
    ["帮我三指上滑一下", "darwin", "ctrl+up"],
    ["three finger swipe up", "darwin", "ctrl+up"],
    ["显示所有窗口", "darwin", "ctrl+up"],
    ["表情符号", "darwin", "ctrl+meta+space"],
    ["聚焦搜索", "darwin", "meta+space"],
    ["系统截图", "darwin", "meta+shift+3"],
    ["区域截图", "darwin", "meta+shift+4"],
    ["关闭窗口", "darwin", "primary+w"],
    ["关闭窗口", "win32", "alt+f4"],
    ["全屏", "darwin", "ctrl+meta+f"],
    ["地图放大", "darwin", "="],
    ["地图缩小", "darwin", "-"],
    ["play/pause", "darwin", "space"],
  ]) {
    assert.deepEqual(
      local(input, "en", platform),
      { action: "press", text: expected },
      input,
    );
    assert.doesNotThrow(
      () => validate([{ action: "press", text: expected }]),
      input,
    );
  }
});

test("Mission Control questions do not execute the gesture", () => {
  assert.equal(local("调度中心怎么用", "zh", "darwin"), undefined);
  assert.equal(local("三指上滑是什么", "zh", "darwin"), undefined);
});

test("screen brightness commands map to system brightness keys", () => {
  const { systemMedia } = require("../app/shortcuts");
  for (const [input, key] of [
    ["调亮屏幕的亮度", "brightnessup"],
    ["调高屏幕亮度", "brightnessup"],
    ["屏幕太暗了", "brightnessup"],
    ["降低屏幕的亮度", "brightnessdown"],
    ["把屏幕调暗一点", "brightnessdown"],
    ["屏幕太亮", "brightnessdown"],
    ["brightness up", "brightnessup"],
    ["turn the brightness down", "brightnessdown"],
  ])
    assert.deepEqual(
      systemMedia(input, "darwin"),
      { action: "press", text: key },
      input,
    );
  assert.deepEqual(local("调亮屏幕的亮度", "zh-Hans", "darwin"), {
    action: "press",
    text: "brightnessup",
  });
  assert.deepEqual(validate([{ action: "press", text: "Cmd + Brightness Up" }]), [
    { action: "press", text: "meta+brightnessup" },
  ]);
  for (const text of ["brightnessup", "brightnessdown", "meta+brightnessup"])
    assert.doesNotThrow(() => validate([{ action: "press", text }]), text);
  assert.equal(systemMedia("调亮屏幕的亮度", "win32"), null);
  assert.equal(systemMedia("打开亮度设置", "darwin"), null);
});

test("spoken Chinese scroll phrasing stays local with a bounded step", () => {
  for (const [input, dy] of [
    ["网页往下滑一点", 200],
    ["往下滑一点点别滑多了", 200],
    ["往下滑动一点点", 200],
    ["把这个页面往下挪一点", 200],
    ["向下滑动网页", 600],
    ["往上滑", -600],
    ["往上滑页面往上滑", -600],
    ["在这个论文里往上移动一点吧", -200],
  ])
    assert.deepEqual(
      local(input, "zh-Hans", "darwin"),
      { action: "scroll", dy },
      input,
    );
  for (const input of [
    "不要往下滑",
    "往下滑吗？",
    "往下滑然后点击",
    "往下滑 and click",
    "往下滑以后打开设置",
  ])
    assert.equal(local(input, "zh-Hans", "darwin"), undefined, input);
  assert.equal(local("往下滑一点", "ja", "darwin"), undefined);
  // Three-finger swipe up stays Mission Control, not a page scroll.
  assert.deepEqual(local("三指往上滑", "zh-Hans", "darwin"), {
    action: "press",
    text: "ctrl+up",
  });
});

test("a tab or section name is not mistaken for an app switch", () => {
  assert.equal(local("切到财经新闻", "zh-Hans", "darwin"), undefined);
  assert.equal(local("切换到娱乐新闻", "zh-Hans", "darwin"), undefined);
  assert.deepEqual(local("切换到微信", "zh-Hans", "darwin"), {
    action: "switch",
    text: "微信",
  });
});
