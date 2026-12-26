const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

function fixture(platform = "darwin", zh = true, onboarded = false) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, { value: "", dataset: {}, options: [], focus() {} });
    return elements.get(id);
  };
  $("visionHost").value = "qwen";
  $("visionBase").value = "https://unit.invalid/v1";
  $("voiceHost").value = "official";
  const prefs = {
    platform,
    onboarded,
    pilotAccounts: [],
    pilotVision: { host: "qwen", base: $("visionBase").value },
    credentials: { deepseek: {} },
  };
  const ctx = {
    $,
    prefs,
    pilotZh: () => zh,
    visionHost: () => $("visionHost").value,
    customSpeech: () => false,
    gatewaySelected: () => false,
    normalizeQwenBase: (s) => s,
    normalizeBaseUrl: (s) => s,
    openAIBase: "https://speech.invalid/v1",
    resizeBar() {},
    anydive: {
      invoke: () =>
        assert.fail("Reading disclosure must not access credentials"),
    },
  };
  vm.runInNewContext(
    fs.readFileSync(require.resolve("../app/pilot/account-ui"), "utf8") +
      "\nglobalThis.ui = pilotAccountsUI;",
    ctx,
  );
  return { $, prefs, ui: ctx.ui };
}

for (const zh of [true, false]) {
  test(`Mac first-setup and saved-key disclosure (${zh ? "Chinese" : "English"}) does not read secrets`, () => {
    const { $, prefs, ui } = fixture("darwin", zh);
    ui.localKeys();
    assert.equal($("keychainIntro").hidden, false);
    assert.match($("keychainIntro").textContent, /AnyDive Local Storage/);
    assert.match(
      $("keychainIntro").textContent,
      zh ? /不会因此删除/ : /does not delete/,
    );
    assert.match(
      $("keychainPurpose").textContent,
      zh ? /加密密钥/ : /encryption key/,
    );
    assert.match(
      $("keychainPurpose").textContent,
      zh ? /不是授权读取所有文件/ : /not access to all files/,
    );
    assert.match(
      $("keychainDenied").textContent,
      zh ? /不确定就取消/ : /cancel if unsure/,
    );
    assert.match($("keychainMigration").textContent, /AnyDive Safe Storage/);
    assert.match(
      $("keychainMigration").textContent,
      zh ? /签名变化/ : /signing identity/,
    );
    for (const role of ["vision", "voice"]) {
      ui.render(role);
      assert.equal($(role + "Notice").hidden, false);
      assert.match($(role + "Notice").textContent, /AnyDive Local Storage/);
    }
    prefs.onboarded = true;
    ui.localKeys();
    assert.equal($("keychainIntro").hidden, true);
    assert.equal($("localKeys").hidden, false);
    prefs.localKeysUnavailable = true;
    ui.localKeys();
    assert.match(
      $("localKeysNote").textContent,
      zh ? /原密文已保留/ : /Encrypted data has been retained/,
    );
    $("forgetAllKeys").onclick();
    assert.match(
      $("localKeysNote").textContent,
      zh ? /无法撤销/ : /cannot be undone/,
    );
    assert.match(
      $("keychainDenied").textContent,
      zh ? /原密文保留/ : /ciphertext is retained/,
    );
    $("keepKeys").onclick();
    assert.match(
      $("localKeysNote").textContent,
      zh ? /原密文已保留/ : /Encrypted data has been retained/,
    );
  });
}

for (const platform of ["win32", "linux"]) {
  test(`${platform} does not show Mac-specific Keychain disclosure`, () => {
    const { $, ui } = fixture(platform);
    ui.localKeys();
    assert.equal($("keychainIntro").hidden, true);
    assert.equal($("keychainIntro").textContent, "");
    assert.equal($("localKeys").hidden, true);
    ui.render("vision");
    assert.equal($("visionNotice").hidden, true);
  });
}

test("session-only and saved-key removal warnings are not replaced with permission copy", () => {
  const { $, prefs, ui } = fixture();
  ui.render("vision");
  $("visionRemember").checked = false;
  ui.render("vision");
  assert.equal($("visionNotice").textContent, "仅本次使用，退出后清除。");
  prefs.pilotAccounts = [
    { role: "vision", host: "qwen", base: $("visionBase").value, saved: true },
  ];
  ui.render("vision");
  assert.match($("visionNotice").textContent, /保存后删除此接口的已存密钥/);
  for (const host of ["apple", "local", "off", "ollama"]) {
    $("visionHost").value = host;
    ui.render("vision");
    assert.equal($("visionNotice").hidden, true);
  }
});

test("DMG staging includes the bilingual permission note beside the app, before image creation", (t) => {
  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "anydive-install-note-"),
  );
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.mkdirSync(path.join(directory, "dist/live"), { recursive: true });
  // Run the production packer in an isolated directory. Native commands and
  // app building are mocked; real file copy, symlink and cleanup are exercised.
  const script = `
    const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), assert = require('node:assert/strict');
    const file = ${JSON.stringify(require.resolve("../scripts/pack-mac"))};
    let inspected = false, staging;
    const commands = {
      execFileSync(name, args) {
        if (name === '/usr/bin/security') return '';
        if (name === 'hdiutil' && args[0] === 'create') {
          staging = args[args.indexOf('-srcfolder') + 1];
          assert.equal(fs.readlinkSync(path.join(staging, 'Applications')), '/Applications');
          const text = fs.readFileSync(path.join(staging, '安装与钥匙串说明 - Installation.txt'), 'utf8');
          assert.match(text, /本机加密密钥/);
          assert.match(text, /Verify that the requesting app/);
          assert.match(text, /not deleted/);
          assert.match(text, /AnyDive Safe Storage/);
          inspected = true;
        }
        return '';
      },
      spawnSync() { return {stderr: 'Signature=adhoc'}; }
    };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
      __dirname: path.dirname(file), console: {warn() {}},
      process: {platform:'darwin', arch:'arm64', env:{}, argv:['node','pack-mac.js','--dmg']},
      require(name) {
        if (name === 'node:child_process') return commands;
        if (name === '../app/compatibility') return {signingIdentity: () => null};
        if (name === './stage-mac') return () => {};
        if (name === './build-info') return {buildInfo: () => ({upload:false})};
        return require(name);
      }
    });
    assert.equal(inspected, true);
    assert.equal(fs.existsSync(staging), false);
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    cwd: directory,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
});
