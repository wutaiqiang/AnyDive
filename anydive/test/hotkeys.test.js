const test = require("node:test");
const assert = require("node:assert/strict");
const { entries, tipsFor, context } = require("../app/handbook/hotkeys");
const { sources } = require("../app/handbook/sources");
const { parse } = require("../app/pilot/dsl");
const { systemMedia } = require("../app/shortcuts");
test("task-specific navigation outranks generic focus without expanding the hint budget", () => {
  const tips = tipsFor("在浏览器打开网址，再切换到微信搜索联系人", {
    app: "Safari",
    platform: "darwin",
  });
  assert.match(tips[0], /^browser-address:/);
  assert(tips.join("").length <= 1100 && tips.length <= 3);
  const find = tipsFor("在网页查找这个标题", {
    app: "Safari",
    platform: "darwin",
  });
  assert.match(find[0], /^browser-find:/);
  assert(
    !find.some((t) => t.startsWith("browser-address:")),
    "page lookup should not imply typing an address",
  );
});
test("Apple Mail draft/reply/attach recipes are local, scoped and do not authorize sending", () => {
  for (const [text, id, key] of [
    ["新建邮件草稿", "mac-mail-compose", "cmd+n"],
    ["回复这封邮件", "mac-mail-reply", "cmd+r"],
    ["给草稿添加附件", "mac-mail-attach", "cmd+shift+a"],
  ]) {
    const tips = tipsFor(text, { app: "Mail", platform: "darwin" });
    assert(tips[0].startsWith(id + ":"), `${text}: ${tips[0]}`);
    assert(tips[0].includes(key));
    for (const app of ["Outlook", "Safari", "微信", "企业微信", "Mail fake"])
      assert(
        !tipsFor(text, { app, platform: "darwin" }).some((t) =>
          t.startsWith(id + ":"),
        ),
      );
    assert(
      !tipsFor(text, { app: "Mail", platform: "win32" }).some((t) =>
        t.startsWith(id + ":"),
      ),
    );
    assert(tips.join("").length <= 1100);
  }
  assert(
    !tipsFor("搜索邮件，不发送", { app: "Mail", platform: "darwin" }).some(
      (t) => t.startsWith("mac-mail-compose:"),
    ),
  );
  for (const text of ["给草稿添加附件", "修改现有草稿", "回复草稿"])
    assert(
      !tipsFor(text, { app: "Mail", platform: "darwin" }).some((t) =>
        t.startsWith("mac-mail-compose:"),
      ),
      `An existing draft is not authority to create another: ${text}`,
    );
  assert.match(
    tipsFor("给新建邮件草稿添加附件", { app: "Mail", platform: "darwin" })[0],
    /^mac-mail-attach:/,
  );
});
test("document save is not a browser Save As or chat send shortcut", () => {
  for (const app of ["WPS Office", "Microsoft Word", "TextEdit"])
    assert.match(
      tipsFor("保存当前文档", { app, platform: "darwin" })[0],
      /^document-save: primary\+s/,
    );
  for (const app of ["Safari", "QQ", "Mail", "企业微信"])
    assert(
      !tipsFor("保存", { app, platform: "darwin" }).some((t) =>
        t.startsWith("document-save:"),
      ),
    );
});

test("hotkey knowledge has provenance, uses executable chords and stays bounded", () => {
  assert.equal(new Set(entries.map((e) => e.id)).size, entries.length);
  for (const e of entries) {
    for (const source of e.sources) assert(sources[source], e.id);
    for (const key of e.keys) assert.doesNotThrow(() => parse(`press ${key}`));
  }
  const value = context("复制 输入 搜索 链接 打开标签 滚动 音量", {
    app: "Google Chrome",
    platform: "darwin",
  });
  assert(value.tips.length <= 3);
  assert(value.tips.join("").length <= 1100);
  assert.match(value.policy, /Command on Mac/);
  assert.match(value.policy, /goal\/scope\/commit/);
  assert.equal(context("讲个笑话", { app: "微信" }), undefined);
});
test("hotkeys follow the actual app/domain, not the destination named in the goal", () => {
  const wechat = tipsFor("在微信搜索联系人，然后去浏览器打开网页", {
    app: "微信",
    platform: "darwin",
  });
  assert(wechat.some((s) => s.startsWith("focus-navigation")));
  assert(!wechat.some((s) => s.startsWith("browser")));
  assert(!wechat.join("").includes("primary+f"));
  const options = {
    app: "Safari",
    platform: "darwin",
    webPage: { url: "https://www.youtube.com/watch?v=example" },
  };
  assert.match(
    tipsFor("把这个视频的音量调低一点", options)[0],
    /youtube-player/,
  );
  assert.match(tipsFor("把这个视频的音量调低一点", options)[0], /player focus/);
  for (const app of ["微信", "YouTube fake", ""]) {
    assert(
      !tipsFor("音量", { ...options, app }).some((s) =>
        /youtube-player/.test(s),
      ),
    );
  }
  for (const url of [
    "https://youtube.com.evil.invalid",
    "file:///youtube.com",
  ]) {
    assert(
      !tipsFor("音量", { ...options, webPage: { url, title: "YouTube" } }).some(
        (s) => /youtube-player/.test(s),
      ),
    );
  }
});
test("player-only requests cannot fast-path to global output volume", () => {
  for (const text of [
    "把这个视频的音量调低一点",
    "降低播放器的声音",
    "turn down YouTube volume",
  ]) {
    assert.equal(systemMedia(text, "darwin"), null, text);
  }
  assert.deepEqual(systemMedia("把系统音量调低一点", "darwin"), {
    action: "press",
    text: "volumedown",
  });
});

test("partial text deletion is a bounded edit recipe, not app deletion or screen ink", () => {
  const tips = tipsFor("输入框里把汉字删掉，保留数字", {
    app: "Safari",
    platform: "darwin",
  });
  assert.match(tips[0], /^edit-delete:/);
  assert.match(tips[0], /Selection alone is not deletion/);
  assert.match(tips[0], /backspace ONCE/);
  assert.match(tips[0], /never submit/);
  assert.match(tips[0], /Never select-all/);
  assert.match(tips[0], /approval marker/);
  assert.match(tips[0], /screen_ink/);
  assert(tips.join("").length <= 1100);
});

test("browser wheel fallback keeps small navigation and verification in the bounded context", () => {
  const tips = tipsFor("网页往下滑一点", { app: "Safari", platform: "darwin" });
  assert.match(tips[0], /^browser-scroll:/);
  assert.match(tips[0], /one down\/up key/);
  assert.match(tips[0], /never claim a posted event proves movement/);
  assert(
    !tipsFor("网页往下滑一点", { app: "微信" }).some((s) =>
      /focusclick/.test(s),
    ),
  );
});
test("explicit Command+W and close requests select a bounded tab-close recipe, not a generic click", () => {
  for (const text of [
    "关闭当前标签页",
    "close this page",
    "command+w",
    "cmd+w",
  ]) {
    const tips = tipsFor(text, { app: "Safari", platform: "darwin" });
    const tip = tips.find((s) => s.startsWith("browser-tabs:"));
    assert.match(tip, /primary\+w ONCE/);
    assert.match(tip, /inspect the resulting page\/dialog/);
    assert.match(tip, /plain Tab moves control focus/);
    assert(tips.join("").length <= 1100);
  }
  assert(
    !tipsFor("command+w", { app: "微信", platform: "darwin" }).some((s) =>
      s.startsWith("browser-tabs:"),
    ),
  );
});

test("control navigation is available across apps without pretending every surface supports Tab", () => {
  for (const app of [
    "微信",
    "WeChat",
    "Mail",
    "Outlook",
    "Safari",
    "TextEdit",
  ]) {
    const tips = tipsFor("点击链接并填写输入框", { app, platform: "darwin" });
    const focus = tips.find((tip) => tip.startsWith("focus-navigation:"));
    assert.match(focus, /focus_next\/focus_previous/);
    assert.match(focus, /native focus per key locally/);
    assert.match(
      focus,
      /Raw Tab\/Shift\+Tab without a bound target still needs observation/,
    );
    assert.match(focus, /foreground alone is not field focus/);
    assert.match(focus, /Editors may insert a tab/);
    assert.match(focus, /never change system settings automatically/);
    assert.match(focus, /Enter\/Space/);
    assert.match(focus, /Chain known fields in one window/);
    assert(tips.join("").length <= 1100);
  }
  assert.equal(
    context("点击输入框", { app: "", platform: "darwin" }),
    undefined,
  );
});

test("form and dialog workflows retrieve focus composition, not just search instructions", () => {
  for (const app of ["Mail", "TextEdit", "系统设置", "Custom App"])
    for (const request of ["填写表单主题", "对话框文件名", "fill form fields"])
      assert(
        tipsFor(request, { app, platform: "darwin" }).some(
          (tip) =>
            tip.startsWith("focus-navigation:") &&
            tip.includes("rebinding each stage"),
        ),
        `${app}: ${request}`,
      );
});

test("Mac app switching and browser tabs are distinct, scoped knowledge", () => {
  const options = { app: "微信", platform: "darwin" };
  const tips = tipsFor("切换到后台邮件", options);
  assert.match(tips.join("\n"), /mac-app-switch: cmd\+tab/);
  assert.match(tips.join("\n"), /prefer switch NAME/);
  assert.match(tips.join("\n"), /NOT browser tabs or controls/);
  assert(tips.some((tip) => tip.startsWith("focus-navigation:")));
  assert(!tips.some((tip) => tip.startsWith("browser-tabs:")));
  for (const platform of ["linux", "win32"])
    assert(
      !tipsFor("切换到后台邮件", { ...options, platform }).some((tip) =>
        tip.startsWith("mac-app-switch:"),
      ),
    );
  const browser = tipsFor("切换浏览器标签", {
    app: "Safari",
    platform: "darwin",
  });
  assert(browser.some((tip) => tip.startsWith("browser-tabs:")));
});

test("official Mac browser knowledge preserves app-specific caveats without flooding the prompt", () => {
  assert.equal(sources.edge.checked, "2026-12-26");
  for (const app of ["Safari", "Microsoft Edge"]) {
    const options = { app, platform: "darwin" };
    assert.match(
      tipsFor("网页后退", options).join("\n"),
      /mac-browser-history: cmd\+\[ \/ cmd\+\]/,
    );
    assert.match(tipsFor("网页后退", options).join("\n"), /Edge PDF/);
    assert(tipsFor("网页后退", options).join("").length <= 1100);
    const tip = tipsFor("按tab选中链接", options).find((s) =>
      s.startsWith("browser-focus-anchor:"),
    );
    assert(tip);
    assert(
      !tipsFor("按tab选中链接", options).some((s) =>
        s.startsWith("browser-tabs:"),
      ),
    );
    assert.equal(/Safari Tab may skip links/.test(tip), app === "Safari");
    assert.match(
      tipsFor("command+tab 切换应用", options).join("\n"),
      /NOT browser tabs/,
    );
  }
  for (const app of ["微信", "Mail"])
    assert(
      !tipsFor("网页后退", { app, platform: "darwin" }).some((s) =>
        s.startsWith("mac-browser-history:"),
      ),
    );
  assert(
    !tipsFor("网页后退", { app: "Microsoft Edge", platform: "win32" }).some(
      (s) => s.startsWith("mac-browser-history:"),
    ),
  );
});
