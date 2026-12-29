// Renderer has public connection metadata only. Secrets stay in the main process.
const pilotAccountsUI = (() => {
  const word = (cn, en) => (pilotZh() ? cn : en);
  const storageNotice = () =>
    word(
      "macOS 可能请求访问「AnyDive Local Storage」，用于读取或保存本机加密数据。请确认请求程序是你安装的 AnyDive；取消后相关已存数据可能暂时无法读取，不会因此删除。",
      "macOS may request access to “AnyDive Local Storage” to read or save encrypted local data. Verify that the requesting app is the AnyDive you installed. Denying access may make saved data temporarily unreadable; it does not delete it.",
    );
  const saved = () => prefs.pilotAccounts || [];
  const host = (role) => $(role + "Host").value;
  const id = (role, h, root) => JSON.stringify([role, h, root]);
  const keyField = (role) =>
    role === "vision"
      ? visionHost() === "direct"
        ? "key"
        : "pilotKey"
      : customSpeech()
        ? "customPilotKey"
        : gatewaySelected()
          ? "gatewaySpeechKey"
          : "deepseekSpeechKey";
  function base(role) {
    const h = host(role);
    if (h === "gateway") return prefs.pilotLines[$("gatewayLine").value];
    if (!["compatible", "direct", "qwen", "inkling"].includes(h))
      return role === "vision"
        ? prefs.pilotPresets[h]?.base
        : h === "official"
          ? openAIBase
          : "";
    let value = $(role + "Base").value.trim();
    try {
      if (role === "vision" && h === "qwen") return normalizeQwenBase(value);
      if (role === "vision" && h === "inkling")
        return normalizeSelfHostedBase(value);
      if (role === "voice")
        return normalizeBaseUrl(
          value.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:"),
        ).replace(/\/realtime$/, "");
      return normalizeBaseUrl(value);
    } catch {
      return "";
    }
  }
  function current(role) {
    const scope = id(role, host(role), base(role));
    return saved().find((r) => id(r.role, r.host, r.base) === scope);
  }
  function directEnv() {
    return (
      prefs.credentials.deepseek.officialEnv &&
      base("vision") === prefs.pilotPresets.direct.base
    );
  }
  function has(role) {
    if (current(role)?.saved) return true;
    if (role === "vision") {
      if (host(role) === "direct")
        return (
          directEnv() ||
          (directKeyMatchesBase() && prefs.credentials.deepseek.available)
        );
      return (
        prefs.pilotKeyReady &&
        host(role) === prefs.pilotVision.host &&
        base(role) === prefs.pilotVision.base
      );
    }
    if (customSpeech())
      return (
        prefs.customVoiceReady && base(role) === prefs.customPilotVoice?.base
      );
    if (gatewaySelected())
      return (
        prefs.gatewayVoiceReady && $("gatewayLine").value === prefs.gatewayLine
      );
    return prefs.deepseekVoiceReady;
  }
  function reset() {
    for (const role of ["vision", "voice"]) {
      const select = $(role + "Saved"),
        label = word("已存接口", "Saved endpoints");
      select.setAttribute("aria-label", label);
      const options = saved()
        .filter(
          (r) => r.role === role && ["compatible", "inkling"].includes(r.host),
        )
        .map((r) => {
          const option = new Option(
            r.model +
              " · " +
              new URL(r.base).host +
              " · " +
              r.base.split("/").slice(-2).join("/"),
            r.base,
          );
          option.title = r.base;
          option.dataset.host = r.host;
          return option;
        });
      select.replaceChildren(new Option(label + "…", ""), ...options);
      select.onchange = () => {
        if (!select.value) return;
        const target = select.value;
        select.value = "";
        if (
          !saved().some(
            (r) =>
              r.role === role && r.host === host(role) && r.base === target,
          )
        )
          return;
        $(role + "Base").value = target;
        changed(role);
        restore(role);
        renderPilotModels();
      };
      $(role + "Remember").dataset.scope = "";
      $(role + "Remember").onchange = () => render(role);
      $(role + "Forget").onclick = () => forget(role);
    }
  }
  function restore(role) {
    const h = host(role);
    if (
      ["compatible", "inkling"].includes(h) &&
      !$(role + "Base").value.trim()
    ) {
      const first = saved().find((r) => r.host === h && r.role === role);
      if (first) $(role + "Base").value = first.base;
    }
    const r = current(role);
    if (role === "vision") fillVision(r?.model);
    else {
      fillVoice();
      if (customSpeech()) $("voiceManual").value = r?.model || "";
      else if (
        r?.model &&
        Array.from($("voiceChoice").options).some((o) => o.value === r.model)
      )
        $("voiceChoice").value = r.model;
    }
  }
  function render(role) {
    const h = host(role),
      field = $(keyField(role)),
      remember = $(role + "Remember"),
      del = $(role + "Forget"),
      notice = $(role + "Notice");
    if (h === "direct") {
      field.disabled = !!directEnv();
      if (field.disabled)
        field.placeholder = tr("Using {variable}", {
          variable: "DEEPSEEK_API_KEY",
        });
    }
    if (["compatible", "direct", "qwen", "inkling"].includes(h))
      $(role + "Base").dataset.endpoint = base(role);
    const active =
      !["apple", "local", "off", "ollama"].includes(h) &&
      !(role === "vision" && h === "direct" && directEnv());
    for (const option of $(role + "Saved").options)
      option.hidden = !!option.dataset.host && option.dataset.host !== h;
    $(role + "Saved").hidden =
      !["compatible", "inkling"].includes(h) ||
      !saved().some((r) => r.role === role && r.host === h);
    $(role + "KeyOptions").hidden = !active;
    notice.hidden = true;
    if (!active) return;
    const scope = id(role, h, base(role)),
      row = current(role);
    if (remember.dataset.scope !== scope) {
      remember.dataset.scope = scope;
      remember.checked = row?.remember !== false;
      delete del.dataset.confirm;
    }
    $(role + "RememberText").textContent = word(
      "本机加密保存",
      "Save on this Mac",
    );
    del.hidden = !row?.saved;
    del.textContent =
      del.dataset.confirm === scope
        ? word("确认删除", "Confirm removal")
        : word("删除已存密钥", "Remove saved key");
    const text = row?.saved
      ? word("已加密保存，留空沿用", "Saved · leave blank to reuse")
      : has(role)
        ? word("已配置，留空沿用", "Configured · leave blank to reuse")
        : word("输入密钥", "Enter API key");
    if (field.placeholder !== text) field.placeholder = text;
    if (!remember.checked) {
      notice.hidden = false;
      notice.textContent = row?.saved
        ? word(
            "保存后删除此接口的已存密钥，仅本次使用。",
            "Saving removes this stored key and keeps it for this session only.",
          )
        : word("仅本次使用，退出后清除。", "For this session only.");
    } else if (prefs.platform === "darwin") {
      notice.hidden = false;
      notice.textContent = storageNotice();
    }
  }
  function changed(role) {
    const field = $(role + "Base"),
      next = base(role);
    if (field.dataset.endpoint === next) return;
    $(keyField(role)).value = "";
    field.dataset.endpoint = next;
    if (host(role) === "direct") $("remove").hidden = true;
    render(role);
  }
  async function forget(role) {
    const row = current(role);
    if (!row?.saved) return;
    const button = $(role + "Forget"),
      scope = id(role, row.host, row.base);
    if (button.dataset.confirm !== scope) {
      button.dataset.confirm = scope;
      render(role);
      return;
    }
    button.disabled = true;
    try {
      prefs = await anydive.invoke("forgetPilotKey", scope);
      if ($(role + "Remember").dataset.scope === scope) {
        $(keyField(role)).value = "";
        $(role + "Remember").dataset.scope = "";
      }
      render(role);
      refresh();
    } catch (e) {
      warning(message(e));
    } finally {
      button.disabled = false;
    }
  }
  function localKeys() {
    const el = $("localKeys");
    el.hidden = prefs.platform !== "darwin";
    const intro = $("keychainIntro");
    intro.hidden = el.hidden || prefs.onboarded === true;
    intro.textContent = el.hidden ? "" : storageNotice();
    if (el.hidden) return;
    const button = $("forgetAllKeys"),
      confirm = $("removeAllKeys"),
      cancel = $("keepKeys");
    const note = $("localKeysNote");
    $("localKeysTitle").textContent = word("本机密钥", "Keys on this Mac");
    button.textContent = word("清空所有密钥", "Clear all keys");
    confirm.textContent = word("确认清空", "Clear all keys");
    cancel.textContent = word("取消", "Cancel");
    $("keychainWhy").textContent = word(
      "为什么需要钥匙串权限？",
      "Why is Keychain access needed?",
    );
    $("keychainPurpose").textContent = word(
      "「AnyDive Local Storage」保存的是本机安装的加密密钥，不是直接存放在该条目里的 Qwen / DeepSeek API Key。它用于保护已保存的 API Key、控制记录、会话和声纹等本机加密数据。这项请求针对该钥匙串条目，不是授权读取所有文件或所有钥匙串项目。",
      "“AnyDive Local Storage” holds this installation’s encryption key, not the Qwen / DeepSeek API keys themselves. It protects saved API keys, control history, conversations and voiceprints stored locally. This request is for that Keychain item, not access to all files or every Keychain item.",
    );
    $("keychainDenied").textContent = word(
      "请核对弹窗中的程序和条目；不确定就取消。取消后相关已存数据可能暂时无法解密，原密文保留；解锁登录钥匙串后重新打开 AnyDive。取消「本机加密保存」可让新填写的 API Key 仅本次使用，但保存会移除此接口原来保存的密钥。不要删除钥匙串条目来消除提示。",
      "Check the app and item named in the prompt; cancel if unsure. Denial may prevent decryption of saved data; the ciphertext is retained. Unlock your login keychain and reopen AnyDive. Uncheck “Save on this Mac” to use a newly entered API key for this session only; saving also removes that endpoint’s previously saved key. Do not delete the Keychain item to suppress prompts.",
    );
    $("keychainMigration").textContent = word(
      "从旧版迁移时还可能访问「AnyDive Safe Storage」或旧应用名对应的 Safe Storage 项目。仅允许一次、钥匙串锁定、安装签名变化，都可能再次询问。仅确认来源后再选择系统的允许选项，不要允许所有应用访问。",
      "Migration from an older build may also access “AnyDive Safe Storage” or the previous app name’s Safe Storage item. Allowing once, a locked keychain or a changed signing identity can cause another prompt. Choose a system allow option only after verifying the source; do not allow access for all applications.",
    );
    $("keychainDetails").ontoggle = () => resizeBar();
    function renderChoice(ask = false) {
      button.hidden = ask;
      $("confirmKeyRemoval").hidden = !ask;
      note.textContent = ask
        ? word(
            "将移除所有已保存和本次使用的 API 密钥，清除当前会话记忆，关闭自动监听。保留接口设置和控制记录。此操作无法撤销。",
            "Remove saved and session API keys, clear current conversation memory and turn off auto-listening? Endpoints and control history are kept. This cannot be undone.",
          )
        : prefs.localKeysUnavailable
          ? word(
              "部分本机密钥暂时无法读取。原密文已保留。请在钥匙串解锁后重新打开 AnyDive。",
              "Some keys are unavailable. Encrypted data has been retained. Reopen AnyDive after unlocking the login keychain.",
            )
          : word(
              "默认在本机加密保存，可能请求访问「AnyDive Local Storage」。请先核对请求程序。清空密钥不影响环境变量和订阅登录。",
              "Local encrypted storage may request access to “AnyDive Local Storage”. Verify the requesting app first. Clearing keys leaves environment variables and subscription sign-ins alone.",
            );
    }
    button.onclick = () => {
      renderChoice(true);
      resizeBar();
      cancel.focus();
    };
    cancel.onclick = () => {
      renderChoice();
      resizeBar();
      button.focus();
    };
    confirm.onclick = async () => {
      confirm.disabled = cancel.disabled = true;
      let cleared = false;
      try {
        prefs = await anydive.invoke("forgetAllKeys");
        cleared = true;
        for (const id of [
          "key",
          "pilotKey",
          "deepseekSpeechKey",
          "gatewaySpeechKey",
          "customPilotKey",
        ])
          $(id).value = "";
        $("autoListen").checked = false;
        remove = false;
        clearPilotCheck();
        if (macPilot()) {
          reset();
          renderPilotModels();
        } else await loadProvider(false, false, true);
        refresh();
      } catch (e) {
        warning(message(e));
      } finally {
        confirm.disabled = cancel.disabled = false;
        renderChoice();
        if (cleared)
          note.textContent = word(
            "本机 API 密钥已清空。",
            "Local API keys cleared.",
          );
        resizeBar();
      }
    };
    renderChoice();
  }
  return { reset, restore, current, render, has, changed, localKeys };
})();
