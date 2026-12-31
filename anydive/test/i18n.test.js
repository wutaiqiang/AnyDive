const test = require("node:test");
const assert = require("node:assert/strict");
const { language, translate, translateDocument } = require("../app/i18n");

test("bounded task recovery explains retained progress without internal loop jargon", () => {
  const key =
    "Paused · Local recovery could not establish a safe next step. Progress is preserved.";
  assert.equal(
    translate("zh-Hans", key),
    "暂时无法确认下一步，已保留完成的进度。",
  );
  assert.equal(
    translate("zh-Hant", key),
    "暫時無法確認下一步，已保留完成的進度。",
  );
});

test("voice environment guidance translates and distinguishes input from output changes", () => {
  const html = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../app/bar.html"),
    "utf8",
  );
  const hint = /<p id="voiceEnvironmentHint"[^>]*>([\s\S]*?)<\/p>/u
    .exec(html)[1]
    .replace(/\s+/gu, " ")
    .trim();
  const chinese = translate("zh-Hans", hint);
  assert.match(chinese, /外放视频.*环境嘈杂.*耳机/u);
  assert.match(chinese, /耳机麦克风.*识别变差.*重新录入/u);
  assert.match(chinese, /只换输出设备不要求重录/u);
  assert.match(chinese, /不保证声音完全分离/u);
});

test("orb labels explain voice state and retain a discoverable panel expansion action", () => {
  assert.equal(
    translate("zh-Hans", "Live voice is on · Click to turn off"),
    "实时语音已开 · 单击关闭",
  );
  assert.equal(
    translate("zh-Hans", "Live voice is off · Click to turn on"),
    "实时语音已关 · 单击开启",
  );
  assert.match(
    translate("zh-Hans", "Double-click or Shift+Enter to expand"),
    /双击.*展开/u,
  );
});

test("air control labels distinguish local tracking, opt-in VLM and explicit enabling", () => {
  assert.equal(translate("zh-Hans", "Air control"), "隔空控制");
  assert.match(
    translate(
      "zh-Hans",
      "Allow camera frames to my configured VLM for gesture recognition",
    ),
    /允许.*相机帧.*VLM/,
  );
  assert.match(translate("zh-Hans", "Enable this mapping"), /确认启用/);
  assert.match(
    translate("zh-Hans", "Preview only · No mouse or keyboard input."),
    /不产生鼠标或键盘输入/,
  );
});

test("Korean regional variants select Korean and unsupported UI locales fall back to English", () => {
  for (const locale of ["ko", "ko-KR", "ko_KR", "KO-kp"])
    assert.equal(language(locale), "ko");
  for (const locale of ["en", "ja-JP", "kok", undefined])
    assert.equal(language(locale), "en");
  assert.equal(translate("en", "Start listening"), "Start listening");
  assert.equal(translate("ko", "Start listening"), "듣기 시작");
  assert.equal(translate("ko", "External diagnostic"), "External diagnostic");
});

test("Chinese UI honors the script before the region and survives a second lookup", () => {
  for (const locale of [
    "zh",
    "zh-CN",
    "zh_SG",
    "zh-MY",
    "ZH-hans-TW",
    "zh-Hans-HK",
  ])
    assert.equal(language(locale), "zh-Hans");
  for (const locale of ["zh-TW", "zh_hk", "ZH-MO", "zh_Hant_CN", "zh-Hant-TW"])
    assert.equal(language(locale), "zh-Hant");
  for (const locale of ["zh-Hans", "zh-Hant"])
    assert.equal(language(language(locale)), locale);
  for (const locale of ["zhx", "en-ZH", "en-HK", "ja-TW", null])
    assert.equal(language(locale), "en");
});

test("Chinese privacy and review prompts preserve recipients, consent and diagnostics", () => {
  const notice =
    "Opening AnyDive will stream your mic and primary screen to {provider} until you stop. API charges may apply.";
  for (const [locale, privacy, allow] of [
    [
      "zh-Hans",
      /麦克风音频和主屏幕画面.*OpenRouter 和 Google.*直到你停止监听.*API 费用/,
      "仅允许一次",
    ],
    [
      "zh-Hant",
      /麥克風音訊和主螢幕畫面.*OpenRouter 和 Google.*直到你停止聆聽.*API 費用/,
      "僅允許一次",
    ],
  ]) {
    const provider = translate(locale, "OpenRouter and Google");
    assert.match(translate(locale, notice, { provider }), privacy);
    assert.equal(translate(locale, "Allow once"), allow);
    assert.match(
      translate(locale, "{permission} access failed. {error}", {
        permission: translate(locale, "Screen"),
        error: "NotAllowedError {provider}",
      }),
      /NotAllowedError \{provider\}$/,
    );
    assert.equal(
      translate(locale, "External diagnostic"),
      "External diagnostic",
    );
  }
});

test("provider notices preserve dynamic values and privacy details", () => {
  const notice =
    "Opening AnyDive will stream your mic and primary screen to {provider} until you stop. API charges may apply.";
  assert.equal(
    translate("en", notice, { provider: "Google" }),
    "Opening AnyDive will stream your mic and primary screen to Google until you stop. API charges may apply.",
  );
  const ko = translate("ko", notice, { provider: "OpenRouter와 Google" });
  assert.match(ko, /중지할 때까지 마이크 음성과 주 화면/);
  assert.match(ko, /OpenRouter와 Google/);
  assert.match(ko, /API 요금/);
});

test("static localization updates text and ARIA, but not option values or scripts", () => {
  const label = { parentElement: { closest: () => null } };
  const script = { data: "Stop", parentElement: { closest: () => true } };
  const attrs = new Map([["value", "Settings"]]);
  const element = {
    hasAttribute: (name) => attrs.has(name),
    setAttribute: (name, value) => attrs.set(name, value),
    getAttribute: (name) => attrs.get(name),
  };
  const doc = {
    documentElement: {},
    body: {},
    createTreeWalker: () => {
      const nodes = [label, script];
      return { nextNode: () => nodes.shift() };
    },
    querySelectorAll: () => [element],
  };
  for (const [locale, settings, voice] of [
    ["ko", "설정", "음성 시작"],
    ["zh-Hans", "设置", "启动语音"],
    ["zh-Hant", "設定", "啟動語音"],
  ]) {
    label.data = "  Settings\n";
    attrs.set("aria-label", "Start voice");
    attrs.set("title", "Settings");
    attrs.set("placeholder", "Settings");
    translateDocument(doc, locale);
    assert.equal(doc.documentElement.lang, locale);
    assert.equal(label.data, settings);
    assert.equal(script.data, "Stop");
    assert.equal(attrs.get("aria-label"), voice);
    assert.equal(attrs.get("title"), settings);
    assert.equal(attrs.get("placeholder"), settings);
    assert.equal(attrs.get("value"), "Settings");
  }
});

test("localization picks up text rendered after the first pass and stays reversible", () => {
  const label = { data: "", parentElement: { closest: () => null } };
  const doc = {
    documentElement: {},
    body: {},
    createTreeWalker: () => {
      let done = false;
      return { nextNode: () => (done ? null : ((done = true), label)) };
    },
    querySelectorAll: () => [],
  };
  translateDocument(doc, "en");
  label.data = "Settings";
  translateDocument(doc, "zh-Hans");
  assert.equal(label.data, "设置");
  translateDocument(doc, "zh-Hans");
  assert.equal(label.data, "设置");
  translateDocument(doc, "en");
  assert.equal(label.data, "Settings");
  label.data = "Start voice";
  translateDocument(doc, "zh-Hans");
  assert.equal(label.data, "启动语音");
});

test("default interface is English and independent of command language", () => {
  const { saveConfig } = require("../app/providers");
  const form = {
    provider: "custom",
    baseUrl: "https://api.openai.com/v1",
    model: "gpt-6.1-sol",
    language: "zh",
    preferences: "",
  };
  const a = saveConfig({}, form, {}, {});
  assert.equal(a.interfaceLanguage, "en");
  const b = saveConfig(a, { ...form, interfaceLanguage: "zh-Hans" }, {}, {});
  assert.equal(b.interfaceLanguage, "zh-Hans");
  assert.equal(b.language, a.language);
  assert.equal(saveConfig(b, form, {}, {}).interfaceLanguage, "zh-Hans");
  assert.equal(
    saveConfig(b, { ...form, interfaceLanguage: "bad" }, {}, {})
      .interfaceLanguage,
    "en",
  );
  assert.equal(translate("zh-Hans", "Task cancelled"), "任务已取消");
});

test("call gesture privacy is visible before opt-in and localized, including implicit choices", () => {
  const html = require("node:fs").readFileSync(
    require("node:path").join(__dirname, "../app/bar.html"),
    "utf8",
  );
  const element = html.match(/<p id="callGesturePrivacy">([\s\S]*?)<\/p>/);
  assert(element, "notice is not hidden behind a hover tooltip");
  const notice = element[1].trim().replace(/\s+/g, " ");
  assert.doesNotMatch(html, /id="callGestureToggle"|id="callArtToggle"/);
  assert.match(notice, /configured vision model.*remote/);
  assert.match(notice, /gesture choices during calls/);
  assert.match(
    translate("zh-Hans", notice),
    /远程服务.*手势选项答题.*关闭摄像头/,
  );
  assert.match(
    translate("zh-Hant", notice),
    /遠端服務.*手勢選項答題.*關閉攝影機/,
  );
});

test("recovery exit notices explain deadline, retained progress and the next user action", () => {
  for (const locale of ["zh-Hans", "zh-Hant"]) {
    const waiting = translate(
      locale,
      "No usable next step yet. Waiting up to {seconds} seconds for new evidence, then I will pause and preserve progress.",
      { seconds: 15 },
    );
    assert.match(waiting, /15/);
    assert.match(waiting, /暂停|暫停/);
    const reason = translate(
      locale,
      "I could not generate a valid next action.",
    );
    const paused = translate(
      locale,
      "Paused · {reason} Progress is saved; the task is unfinished. Give an answer or a new instruction, or say continue to request one new decision.",
      { reason },
    );
    assert.match(paused, /有效/);
    assert.match(paused, /尚未完成/);
    assert.match(paused, /继续|繼續/);
    assert.match(
      translate(
        locale,
        "Paused · The capture context kept changing. No further input was sent. Keep the target app stable, then say continue.",
      ),
      /保持稳定|保持穩定/,
    );
  }
});
