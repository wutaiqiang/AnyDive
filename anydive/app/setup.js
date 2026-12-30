const names = {
  deepseek: "DeepSeek",
  chatgpt: "ChatGPT",
  api: "OpenAI",
  gemini: "Google Gemini",
  routerlive: "OpenRouter",
  openrouter: "OpenRouter",
  vercel: "Vercel AI Gateway",
  custom: "OpenAI-compatible API",
  ollama: "Ollama",
  studio: "MonstarX Studio",
  minicpm: "Local live",
};
const descriptions = {
  deepseek:
    "DeepSeek receives typed requests. Vision also sends main display images during tasks, including previews. No audio. The API key is encrypted on this computer and sent only to the saved DeepSeek API URL.",
  chatgpt:
    "Uses your Codex sign-in and ChatGPT plan limits. Selected screen images and voice clips go to ChatGPT.",
  api: "OpenAI bills Realtime separately from ChatGPT. While listening, audio streams to OpenAI along with selected screen images.",
  gemini:
    "While listening, Google receives mic audio and your primary screen at up to 1 frame/sec, even during silence. Free-tier data may be used to improve Google products.",
  routerlive:
    "While listening, OpenRouter and Google receive mic audio and your primary screen at up to 1 frame/sec, even during silence. Uses your OpenRouter key and credits. Realtime is in alpha.",
  vercel:
    "Gemini 4 Neon Fast uses Vercel’s higher-priced Fast tier. Vercel and the model provider receive prompts and screenshots on demand. Voice uses local Whisper.",
  custom:
    "Choose a model that accepts images and tool calls. Your server receives prompts and screenshots on demand. Whisper keeps microphone audio on this computer.",
  openrouter:
    "OpenRouter bills your API account. Your prompts, screen images and voice clips may go to third-party model providers.",
  ollama:
    "Choose a local vision model. Turn off Ollama cloud features. Whisper runs on this computer for voice commands.",
  studio:
    "Load a vision model in MonstarX Studio, then refresh. Whisper handles spoken commands locally. No API key needed.",
  minicpm:
    "While listening, MiniCPM receives your mic and a screen image every second, even in silence. It writes temporary files on this computer. Replies are read-only. Type built-in commands to act.",
};
const localProviders = ["studio", "minicpm", "ollama"];
let localSpeech = false;
let prefs,
  page,
  generation = 0,
  choices = [],
  remove = false,
  first = false,
  checking = false,
  permissionsOnlyView = false,
  voiceprintCapture = null,
  voiceprintSaving = false,
  voiceprintSession = null,
  voiceprintOpening = false,
  voiceprintTarget = null,
  voiceprintGeneration = 0,
  speakerProfilesState = { guests: [] },
  voiceprintState = { enrolled: false };
const tested = new Set();
const selected = () => $("provider").value;
const modelId = () =>
  $("model").hidden ? $("modelList").value : $("model").value.trim();
const chatWhisper = () => selected() === "chatgpt" && $("localVoice").checked;
const pilotProfile = () =>
  selected() === "deepseek" && ["win32", "darwin"].includes(prefs?.platform);
const macPilot = () => pilotProfile() && prefs.platform === "darwin";
const cloudAvailable = () =>
  pilotProfile() ||
  (selected() === "custom" &&
    !!realtimeCredential(prefs?.platform, customRoot, prefs?.credentials.api));
const appleSpeech = () => pilotProfile() && $("voiceHost").value === "apple";
const realtimeSpeech = () =>
  pilotProfile()
    ? $("voiceHost").value !== "off"
    : cloudAvailable() && $("realtimeSpeech").checked;
const usesWhisper = () =>
  prefs?.platform !== "win32" &&
  (chatWhisper() ||
    (!realtimeSpeech() &&
      ["studio", "ollama", "vercel", "custom"].includes(selected())));
const languageEntry = () =>
  prefs.languages.find(({ id }) => id === $("language").value);
const speechBlocked = () => usesWhisper() && languageEntry()?.whisper === false;
const canSpeak = () =>
  realtimeSpeech() ||
  (selected() !== "deepseek" &&
    !speechBlocked() &&
    (chatWhisper()
      ? localSpeech && choices.some((m) => m.id === modelId())
      : choices.some((m) => m.id === modelId() && m.audio) ||
        selected() === "api" ||
        (["ollama", "vercel", "custom"].includes(selected()) && localSpeech)));

let languageNames;
function loadLanguages() {
  languageNames = uiLanguage.startsWith("zh-")
    ? new Intl.DisplayNames(uiLanguage, { type: "language", fallback: "none" })
    : null;
  $("language").replaceChildren(
    new Option(tr("Automatic · Match my request"), "auto"),
    ...prefs.languages.map(({ id, label, native }) => {
      const name = languageNames?.of(id) || label;
      const text = !native || name === native ? name : name + " · " + native;
      return new Option(text, id);
    }),
  );
  $("language").value = prefs.language;
}

function updateLanguage() {
  const entry = languageEntry();
  $("languageHint").hidden = !entry && !usesWhisper();
  $("languageHint").textContent =
    selected() === "minicpm"
      ? tr(
          "MiniCPM handles spoken language itself. This setting applies to built-in text commands.",
        )
      : speechBlocked()
        ? tr(
            "Text only. Whisper can’t transcribe {language}. To speak, choose a connection that supports it.",
            { language: languageNames?.of(entry.id) || entry.label },
          )
        : usesWhisper()
          ? tr(
              "Use multilingual Whisper for speech. Older base.en installs only recognize English.",
            )
          : tr(
              "Applies to commands and replies. Voice support depends on the model.",
            );
  const examples = $("languageExamples");
  examples.hidden = !entry?.examples;
  examples.replaceChildren();
  if (entry?.examples) {
    examples.append(tr("Try "));
    for (const text of entry.examples.slice(0, 2)) {
      const example = document.createElement("bdi");
      example.lang = entry.id;
      example.textContent = "“" + text + "”";
      if (examples.childElementCount) examples.append(tr(" or "));
      examples.append(example);
    }
  }
}
const message = (e) =>
  e.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
function warning(text = "") {
  $("setupError").hidden = !text;
  $("setupError").textContent = text;
  if (text) $("setupError").scrollIntoView({ block: "nearest" });
}
function displayModel(provider, id) {
  $("identity").hidden = !$("settings").hidden;
  if (prefs.platform === "win32") return;
  if (
    provider === "deepseek" &&
    prefs.platform === "darwin" &&
    prefs.pilotVision
  ) {
    const r = prefs.pilotVision;
    $("activeModel").textContent = friendlyID(r.model) + " · " + r.name;
    $("activeModel").title = r.model + " · " + r.base;
    return;
  }
  $("activeModel").title = $("activeModel").textContent =
    (provider === "custom" && prefs.customBaseUrl === openAIBase
      ? "OpenAI"
      : tr(names[provider])) +
    " · " +
    (id || tr("Automatic model"));
}
function buttons() {
  const next =
    prefs.platform !== "win32" &&
    first &&
    page !== "Permissions" &&
    selected() !== "deepseek";
  $("save").textContent = next
    ? tr("Continue")
    : first && canSpeak()
      ? tr("Start listening")
      : tr("Save changes");
  $("secondary").textContent = next
    ? tr("Skip for now")
    : first && canSpeak()
      ? tr("Use text only")
      : tr("Cancel");
  $("save").disabled =
    checking ||
    (!choices.length &&
      ["chatgpt", "openrouter", "vercel", "studio", "minicpm"].includes(
        selected(),
      ));
  $("secondary").disabled = checking;
}
function tabs(name) {
  if (name !== "Permissions") stopVoiceprintCapture();
  page = name;
  if (name === "Connection") pilotAccountsUI.localKeys();
  $("historyPage").hidden = name !== "History";
  $("tabHistory").setAttribute("aria-pressed", String(name === "History"));
  if (name === "History") showControlHistory();
  $("guidePage").hidden = name !== "Guide";
  $("settingsTabs").hidden = name === "Guide";
  $("settingsActions").hidden = name === "Guide" || name === "History";
  for (const tab of ["Connection", "Permissions", "Options"]) {
    $(
      tab === "Connection"
        ? "connectionPage"
        : tab === "Permissions"
          ? "permissionPage"
          : "optionsPage",
    ).hidden = name !== tab;
    $("tab" + tab).setAttribute("aria-pressed", String(name === tab));
  }
  panel.scrollTop = 0;
  warning();
  buttons();
  if (page === "Permissions") refreshPermissions();
}
for (const tab of ["Connection", "Permissions", "Options"])
  $("tab" + tab).onclick = () => tabs(tab);
$("tabHistory").onclick = () => tabs("History");
function capabilities() {
  const tiers =
    selected() === "chatgpt" && choices.find((m) => m.id === modelId())?.tiers;
  $("speedOptions").hidden = !tiers?.length;
  $("speed").replaceChildren(
    new Option(tr("Use Codex settings"), ""),
    ...(tiers || []).map((t) => new Option(t.name, t.id)),
  );
  if (tiers && tiers.some((t) => t.id === prefs.speed))
    $("speed").value = prefs.speed;
  refreshVoice();
}
let customRoot = "";
function updateCustomRoot() {
  const cred = prefs.credentials.custom;
  let root = "";
  let hint = tr("Use HTTPS or a local server. AnyDive adds /chat/completions.");
  try {
    root = normalizeBaseUrl($("baseUrl").value);
    if (prefs.platform === "win32")
      hint = realtimeCredential(prefs.platform, root, prefs.credentials.api)
        ? ""
        : tr("For cloud voice, save a key under OpenAI API · Realtime.");
  } catch (error) {
    if ($("baseUrl").value.trim()) hint = tr(error.message);
  }
  if (customRoot !== root) $("key").value = "";
  customRoot = root;
  const changed = !!prefs.customBaseUrl && root !== prefs.customBaseUrl;
  const fromEnv = !!root && root === cred.envBaseUrl;
  const saved = cred.saved && !changed && !remove;
  if (changed && root)
    hint = tr(
      "Saving a new URL clears the previous key and turns off automatic listening.",
    );
  if (root === openAIBase) {
    const protocol =
      prefs.platform === "win32"
        ? "OpenAI Responses API"
        : tr(
            "OpenAI Responses API · Enable Vision in the command bar for desktop actions.",
          );
    hint = changed ? protocol + " " + hint : protocol;
  }
  $("baseHint").textContent = hint;
  $("key").disabled = !root || fromEnv;
  $("key").placeholder = fromEnv
    ? tr("Using {variable}", { variable: "ANYDIVE_CUSTOM_API_KEY" })
    : saved
      ? tr("Saved in your key store")
      : remove
        ? tr("Key will be removed on save")
        : tr("Leave blank if no key is required");
  $("remove").hidden = !saved || fromEnv;
  $("autoListen").disabled = changed;
  if (changed) $("autoListen").checked = false;
}
$("baseUrl").oninput = () => {
  warning();
  updateCustomRoot();
  refreshVoice();
};
$("realtimeSpeech").onchange = () => {
  if (realtimeSpeech()) $("autoListen").checked = false;
  else if (prefs.platform === "win32" && cloudAvailable())
    return loadProvider(false, false, true);
  refreshVoice();
};
const gatewaySelected = () =>
  pilotProfile() && $("voiceHost").value === "gateway";
const useGatewayTask = () =>
  pilotProfile() && $("visionHost").value === "gateway";
const needsGateway = () => useGatewayTask() || gatewaySelected();
const pilotZh = () => uiLanguage.startsWith("zh");
const visionHost = () => $("visionHost").value;
const customSpeech = () =>
  pilotProfile() && $("voiceHost").value === "compatible";
const isOtherVision = () =>
  pilotProfile() &&
  (macPilot() || !useGatewayTask()) &&
  !["direct", "ollama"].includes(visionHost());
const pilotID = () =>
  $("visionChoice").value === "*"
    ? $("visionManual").value.trim()
    : $("visionChoice").value;
const thinkingDrafts = new Map();
function renderModelTimeouts() {
  const zh = pilotZh();
  $("modelTimeoutTitle").textContent = zh ? "请求超时" : "Request timeouts";
  $("modelRequestTimeoutLabel").textContent = zh
    ? "主模型请求 · 秒（5–300）"
    : "Main model request · seconds (5–300)";
  $("modelVisualTimeoutLabel").textContent = zh
    ? "视觉辅助请求 · 秒（0 自动；1–60）"
    : "Visual request · seconds (0 = Auto; 1–60)";
  $("resetModelTimeouts").textContent = zh ? "恢复默认" : "Restore defaults";
  $("modelTimeoutHint").textContent = zh
    ? "单次请求的等待上限，不是任务总时限；保存后新请求生效，提前返回不会额外等待。主请求默认 90 秒；视觉默认自动按用途分配（含 4.5 秒常驻观测），自定义值同步用于画面观测、定位和复核。调大会增加最坏等待时间，不会让模型变快；过时画面、用户打断和服务端限制仍可能提前结束请求。"
    : "Per-request ceilings, not a task time limit. Applies to new requests after saving; fast replies never wait out the timer. Default: main 90 s; visual Auto uses role-specific budgets (including 4.5 s observation). A custom visual value also updates observation, grounding and review deadlines. Larger values allow longer waits, not faster models. Stale scenes, user interruption and server limits may still end requests earlier.";
  $("modelRequestSeconds").value = String(
    prefs.modelTimeouts?.requestSeconds ?? 90,
  );
  $("modelVisualSeconds").value = String(
    prefs.modelTimeouts?.visualSeconds ?? 0,
  );
}
function selectedModelTimeouts() {
  const requestSeconds = Number($("modelRequestSeconds").value);
  const visualSeconds = Number($("modelVisualSeconds").value);
  if (
    !String($("modelRequestSeconds").value).trim() ||
    !String($("modelVisualSeconds").value).trim() ||
    !Number.isFinite(requestSeconds) ||
    requestSeconds < 5 ||
    requestSeconds > 300 ||
    !Number.isFinite(visualSeconds) ||
    (visualSeconds !== 0 && (visualSeconds < 1 || visualSeconds > 60))
  )
    throw Error(
      tr(
        "Use 5–300 seconds for model requests and 0 (Auto) or 1–60 seconds for visual requests.",
      ),
    );
  return { requestSeconds, visualSeconds };
}
$("resetModelTimeouts").onclick = () => {
  $("modelRequestSeconds").value = "90";
  $("modelVisualSeconds").value = "0";
};
const effortLabels = {
  minimal: ["最少", "Minimal"],
  low: ["低", "Low"],
  medium: ["中", "Medium"],
  high: ["高", "High"],
  xhigh: ["超高", "Extra high"],
  max: ["最高", "Max"],
  on: ["开启", "On"],
};
const thinkingKey = () =>
  JSON.stringify([
    visionHost(),
    pilotID(),
    ["compatible", "direct", "qwen", "inkling"].includes(visionHost())
      ? $("visionBase").value.trim()
      : "",
  ]);
function selectedEffort() {
  if ($("thinkingControls").hidden) return "auto";
  return $("thinkMode").value === "think"
    ? $("thinkLevel").value
    : $("thinkMode").value;
}
function syncThinkLevel() {
  const level = $("thinkLevel"),
    active = $("thinkMode").value === "think";
  const toggleOnly =
    level.options.length === 1 && level.options[0].value === "on";
  level.disabled = !active;
  $("thinkLevelTitle").hidden = level.hidden = toggleOnly || !active;
}
function renderThinking() {
  const zh = pilotZh(),
    host = visionHost(),
    id = pilotID(),
    old = prefs.pilotVision;
  const local = $("visionChoice").selectedOptions[0]?.localThinking ?? false;
  const rule = pilotReasoning.describe(host, id, local);
  const inkling = rule.format === "inkling";
  const mode = $("thinkMode"),
    level = $("thinkLevel");
  $("thinkingControls").hidden = !rule.levels.length;
  $("thinkNote").hidden = true;
  renderReasoningProbe();
  if (!rule.levels.length) return;
  const saved =
    old.host === host &&
    old.model === id &&
    (!["compatible", "direct", "qwen", "inkling"].includes(host) ||
      $("visionBase").value.trim() ===
        (old.base || prefs.credentials.deepseek.baseUrl))
      ? old.effort
      : undefined;
  const profile = macPilot() && pilotAccountsUI.current("vision");
  const value =
    thinkingDrafts.get(thinkingKey()) ??
    saved ??
    (profile?.model === id ? profile.effort : undefined) ??
    rule.initial;
  const current = pilotReasoning.allowed(rule, value) ? value : rule.initial;
  $("thinkTitle").textContent = zh ? "思考模式" : "Thinking";
  $("thinkLevelTitle").textContent = zh ? "强度" : "Level";
  mode.replaceChildren(
    new Option(
      zh ? "自动（检测后优先低延迟）" : "Auto (prefer low latency)",
      "auto",
    ),
    ...(rule.off
      ? [
          new Option(
            inkling
              ? zh
                ? "最低档 (None)"
                : "None"
              : zh
                ? "关闭思考"
                : "Non-think",
            "none",
          ),
        ]
      : []),
    new Option(zh ? "开启思考" : "Think", "think"),
  );
  level.replaceChildren(
    ...rule.levels.map(
      (k) =>
        new Option(
          inkling && k === "minimal" && zh
            ? "极低 (Minimal)"
            : effortLabels[k][zh ? 0 : 1],
          k,
        ),
    ),
  );
  mode.value = rule.levels.includes(current) ? "think" : current;
  if (mode.value === "think") level.value = current;
  syncThinkLevel();
  if (inkling) {
    $("thinkNote").textContent = zh
      ? "AnyDive 默认使用 Minimal。选择 None 也可能产生推理 token。"
      : "AnyDive defaults to Minimal. None may still use reasoning tokens.";
    $("thinkNote").hidden = false;
  } else if (rule.format === "compatible") {
    $("thinkNote").textContent = zh
      ? "自定义强度需要接口支持 reasoning_effort。"
      : "Custom levels require reasoning_effort support.";
    $("thinkNote").hidden = false;
  }
}
$("thinkMode").onchange = $("thinkLevel").onchange = () => {
  syncThinkLevel();
  thinkingDrafts.set(thinkingKey(), selectedEffort());
};
$("visionManual").oninput = renderThinking;
const visionSelection = () => ({
  effort: selectedEffort(),
  host: visionHost(),
  model: pilotID(),
  base:
    visionHost() === "direct"
      ? normalizeBaseUrl($("visionBase").value)
      : visionHost() === "inkling"
        ? normalizeSelfHostedBase($("visionBase").value)
        : $("visionBase").value.trim(),
  line: $("gatewayLine").value,
});
let reasoningProbeVersion = 0;
let reasoningProbePending = null;
function reasoningProbeDetails() {
  return {
    ...visionSelection(),
    key: $(
      isOtherVision()
        ? "pilotKey"
        : useGatewayTask()
          ? "gatewaySpeechKey"
          : "key",
    ).value.trim(),
  };
}
function reasoningProbeText(result) {
  const zh = pilotZh();
  if (result?.status === "verified")
    return zh
      ? `已验证思考开关 · ${result.protocol} · ${result.durationMs} ms。自动模式优先关闭思考；手动选择不变。`
      : `Thinking toggle verified · ${result.protocol} · ${result.durationMs} ms. Auto prefers non-thinking; manual choices are preserved.`;
  if (result?.reason === "not-probed")
    return zh
      ? "此模型使用现有能力配置，不自动探测。"
      : "Using this model’s existing capabilities; not probed.";
  return zh
    ? "未确认思考开关，保留现有配置；可重新检测。"
    : "Thinking toggle unconfirmed; existing settings retained. You can recheck.";
}
function renderReasoningProbe() {
  const zh = pilotZh();
  $("probeReasoning").textContent = zh
    ? "重新检测思考模式"
    : "Recheck thinking modes";
  $("reasoningProbeHint").textContent = zh
    ? "新增模型保存时自动检测。仅发送合成文字和色块，不发送屏幕、对话或录音；最多 20 秒 / 8 次小请求，可能产生少量 API 费用。未确认不影响保存。"
    : "New models are checked on save using synthetic text and a color swatch, never your screen, conversation or audio. Up to 20 seconds / 8 small requests; a small API charge may apply. Inconclusive checks do not block saving.";
  const old = prefs.pilotVision;
  const record = prefs.pilotReasoningCapability;
  if (
    !reasoningProbePending &&
    record &&
    old.host === visionHost() &&
    old.model === pilotID() &&
    (!["compatible", "direct", "qwen", "inkling"].includes(visionHost()) ||
      $("visionBase").value.trim() === old.base) &&
    $("gatewayLine").value === prefs.gatewayLine &&
    !reasoningProbeDetails().key
  )
    $("reasoningProbeResult").textContent = reasoningProbeText(record);
}
function clearReasoningProbe() {
  reasoningProbeVersion++;
  if (reasoningProbePending)
    void anydive
      .invoke("pilotReasoningProbe", { cancel: true })
      .catch(() => {});
  reasoningProbePending = null;
  $("probeReasoning").disabled = false;
  $("reasoningProbeResult").textContent = "";
}
async function probeThinking(force = false) {
  const details = reasoningProbeDetails();
  const stamp = JSON.stringify(details);
  if (reasoningProbePending?.stamp === stamp && !force)
    return reasoningProbePending.promise;
  const version = ++reasoningProbeVersion;
  $("probeReasoning").disabled = true;
  $("reasoningProbeResult").textContent = pilotZh()
    ? "检测思考开关中（不采集画面）…"
    : "Checking thinking modes (no capture)…";
  const pending = { stamp };
  reasoningProbePending = pending;
  pending.promise = (async () => {
    let result;
    try {
      result = await anydive.invoke("pilotReasoningProbe", {
        ...details,
        force,
      });
    } catch {
      result = { status: "unknown" };
    }
    if (
      version !== reasoningProbeVersion ||
      $("settings").hidden ||
      stamp !== JSON.stringify(reasoningProbeDetails())
    )
      return false;
    $("reasoningProbeResult").textContent = reasoningProbeText(result);
    return true;
  })().finally(() => {
    if (reasoningProbePending === pending) {
      reasoningProbePending = null;
      $("probeReasoning").disabled = false;
    }
  });
  return pending.promise;
}
$("probeReasoning").onclick = () =>
  probeThinking(true).catch(() => {
    $("reasoningProbeResult").textContent = pilotZh()
      ? "请先填写有效的接口和模型。"
      : "Enter a valid endpoint and model first.";
  });
const customSpeechSelection = () => ({
  base: $("voiceBase").value.trim(),
  model: $("voiceManual").value.trim(),
});
function friendlyID(id) {
  if (id === prefs.terraModel) return "GPT 6.1 Terra";
  if ([prefs.gatewayModel, prefs.defaults.deepseek].includes(id))
    return "DeepSeek V4.1 Flash";
  return id
    .replace(/^openai\/gpt-realtime/, "GPT Realtime")
    .replace(
      /^GPT Realtime-(.*)/,
      (_, part) => "GPT Realtime " + part.replace("-mini", " Mini"),
    );
}
let catalogVersion = 0,
  voiceVersion = 0;
function clearPilotCheck() {
  clearReasoningProbe();
  catalogVersion++;
  voiceVersion++;
  $("catalogResult").textContent = $("voiceResult").textContent = "";
  $("getPilotModels").disabled = $("checkPilotVoice").disabled = false;
}
function populatePilotCatalog(models, selected) {
  const menu = $("visionChoice"),
    local = visionHost() === "ollama",
    zh = pilotZh();
  const options = models.map(({ id, vision, thinking }) => {
    const option = new Option(
      friendlyID(id) +
        (vision === false ? (zh ? " · 仅文字" : " · Text only") : ""),
      id,
    );
    option.title = id;
    option.localThinking = thinking;
    if (vision === false) option.dataset.textOnly = "true";
    return option;
  });
  if (!local)
    options.push(new Option(zh ? "手动输入模型 ID…" : "Enter model ID…", "*"));
  if (!options.length)
    options.push(new Option(zh ? "没有可选模型" : "No models", ""));
  menu.replaceChildren(...options);
  if (selected && options.some((o) => o.value === selected))
    menu.value = selected;
}
function fillVision(preferred) {
  clearPilotCheck();
  const host = visionHost(),
    old = prefs.pilotVision,
    ids = [...prefs.pilotPresets[host].models];
  $("visionManual").value = "";
  const selected =
    preferred ??
    (host === old.host &&
    (!["compatible", "qwen", "inkling"].includes(host) ||
      $("visionBase").value.trim() === old.base)
      ? old.model
      : "");
  if (selected && !ids.includes(selected) && host !== "ollama")
    ids.push(selected);
  populatePilotCatalog(
    ids.map((id) => ({ id })),
    selected,
  );
  if (host === "ollama") void loadPilotCatalog(selected);
}
async function loadPilotCatalog(selected) {
  const version = ++catalogVersion,
    zh = pilotZh(),
    local = visionHost() === "ollama";
  const target = $("catalogResult");
  target.textContent = zh ? "读取模型列表…" : "Loading models…";
  target.dataset.error = "";
  $("getPilotModels").disabled = true;
  try {
    const details = visionSelection();
    const key = local
      ? ""
      : $(
          isOtherVision()
            ? "pilotKey"
            : useGatewayTask()
              ? "gatewaySpeechKey"
              : "key",
        ).value.trim();
    const list = await anydive.invoke("pilotCatalog", { ...details, key });
    if (version !== catalogVersion || !pilotProfile()) return;
    populatePilotCatalog(list, selected);
    renderPilotModels();
    target.textContent =
      local && list.every((m) => !m.vision)
        ? zh
          ? "本地模型仅支持文字任务，使用时请关闭看屏。"
          : "Text tasks only. Leave Vision off for these local models."
        : zh
          ? "已读取 " +
            list.length +
            " 个模型。" +
            (local ? "" : "看屏需支持图片和工具调用。")
          : list.length +
            " models loaded." +
            (local ? "" : " Vision requires images and tool calls.");
  } catch (e) {
    if (version === catalogVersion) {
      target.dataset.error = "true";
      target.textContent = message(e);
    }
  } finally {
    if (version === catalogVersion) $("getPilotModels").disabled = false;
  }
}
$("getPilotModels").onclick = () => loadPilotCatalog(pilotID());
$("checkPilotVoice").onclick = async () => {
  const version = ++voiceVersion,
    el = $("voiceResult"),
    zh = pilotZh();
  el.textContent = zh ? "测试中，不录音…" : "Testing without audio…";
  el.dataset.error = "";
  $("checkPilotVoice").disabled = true;
  try {
    const host = await anydive.invoke("checkPilotVoice", {
      host: $("voiceHost").value,
      line: $("gatewayLine").value,
      model: $("voiceChoice").value,
      online: appleSpeech() && $("appleOnline").checked,
      ...(customSpeech() ? customSpeechSelection() : {}),
      key: appleSpeech()
        ? ""
        : $(
            customSpeech()
              ? "customPilotKey"
              : gatewaySelected()
                ? "gatewaySpeechKey"
                : "deepseekSpeechKey",
          ).value.trim(),
    });
    if (version === voiceVersion)
      el.textContent =
        (appleSpeech()
          ? tr(
              $("appleOnline").checked
                ? "Online fallback available"
                : "Available locally",
            ) + " · "
          : zh
            ? "已连接 · "
            : "Connected · ") + host;
  } catch (e) {
    if (version === voiceVersion) {
      el.dataset.error = "true";
      el.textContent = tr(message(e));
    }
  } finally {
    if (version === voiceVersion) $("checkPilotVoice").disabled = false;
  }
};
function fillVoice() {
  const menu = $("voiceChoice");
  menu.disabled = !realtimeSpeech() || customSpeech();
  if (appleSpeech()) {
    const zh = pilotZh();
    menu.replaceChildren(
      ...[
        ["auto", zh ? "跟随 Mac" : "Mac language"],
        ["zh-CN", zh ? "普通话" : "Mandarin"],
        ["en-US", zh ? "美式英语" : "English (US)"],
        ["zh-TW", zh ? "台湾普通话" : "Mandarin (Taiwan)"],
        ["zh-HK", zh ? "粤语" : "Cantonese"],
      ].map(([id, label]) => new Option(label, id)),
    );
    menu.value = prefs.appleLocale || "auto";
    return;
  }
  if (menu.disabled)
    menu.replaceChildren(
      new Option(
        customSpeech() ? "Realtime API" : pilotZh() ? "仅打字" : "Typing only",
        "",
      ),
    );
  else if (gatewaySelected()) {
    menu.replaceChildren(
      ...prefs.gatewayVoices.map((id) => new Option(friendlyID(id), id)),
    );
    if (prefs.gatewayVoices.includes(prefs.deepseekSpeechModel))
      menu.value = prefs.deepseekSpeechModel;
  } else {
    menu.replaceChildren(
      ...Array.from($("speechModel").children, (group) =>
        group.cloneNode(true),
      ),
    );
    menu.value = prefs.gatewayVoices.includes(prefs.deepseekSpeechModel)
      ? prefs.officialSpeechModel
      : prefs.deepseekSpeechModel;
  }
}
function initPilotModels() {
  renderModelTimeouts();
  thinkingDrafts.clear();
  if (macPilot()) pilotAccountsUI.reset();
  else $("gatewayVoiceField").append($("gatewayVoiceKeyRow"));
  const zh = uiLanguage.startsWith("zh");
  $("visionTitle").textContent = zh ? "视觉与操作" : "Vision & actions";
  $("visionInfo").textContent = zh
    ? "接收指令和看屏截图"
    : "Task text & screenshots";
  $("voiceTitle").textContent = zh ? "语音输入" : "Voice input";
  for (const label of document.querySelectorAll(".hostLabel"))
    label.textContent = zh ? "供应商" : "Provider";
  for (const label of document.querySelectorAll(".choiceLabel"))
    label.textContent = zh ? "模型" : "Model";
  $("visionHost").options[0].textContent = zh ? "DeepSeek 官方" : "DeepSeek";
  for (const option of $("voiceHost").options)
    option.hidden = macPilot()
      ? !["off", "apple"].includes(option.value)
      : option.value === "apple";
  $("voiceHost").options[0].textContent = zh ? "关闭" : "Off";
  $("voiceHost").options[1].textContent = zh ? "OpenAI 官方" : "OpenAI";
  $("visionHost").querySelector('[value="qwen"]').textContent = zh
    ? "Qwen 官方 · 百炼"
    : "Qwen official";
  $("visionHost").querySelector('[value="inkling"]').textContent = zh
    ? "自部署接口 · OpenAI 兼容"
    : "Self-hosted · OpenAI-compatible";
  for (const id of ["visionHost", "voiceHost"])
    $(id).querySelector('[value="compatible"]').textContent = zh
      ? "自定义 URL"
      : "Custom URL";
  $("voiceHost").querySelector('[value="gateway"]').textContent = "OhMyGPT";
  $("getPilotModels").textContent = zh ? "获取模型" : "Load models";
  $("checkPilotVoice").textContent = zh ? "测试语音" : "Test voice";
  $("gatewayInfo").textContent = zh ? "OhMyGPT 线路" : "OhMyGPT route";
  $("gatewayLine").options[0].textContent =
    (zh ? "直连" : "Direct") + " · api.ohmygpt.com";
  $("gatewayLine").value = prefs.gatewayLine;
  $("visionHost").value = prefs.pilotVision.host;
  restoreVisionBase();
  $("voiceBase").value = prefs.customPilotVoice?.base || "";
  $("voiceManual").value = prefs.customPilotVoice?.model || "";
  $("voiceHost").querySelector('[value="apple"]').textContent = zh
    ? "Apple 语音"
    : "Apple Speech";
  $("appleOnline").checked = prefs.appleOnline === true;
  $("speechRate").value = String(prefs.speechRate || 1);
  $("rateLabel").textContent = zh ? "朗读速度" : "Reading speed";
  fillExperimentalSpeech();
  void loadSystemVoices();
  $("voiceHost").value = !prefs.deepseekRealtime
    ? "off"
    : macPilot() || prefs.appleSpeech
      ? "apple"
      : prefs.customPilotVoice
        ? "compatible"
        : prefs.gatewayVoices.includes(prefs.deepseekSpeechModel)
          ? "gateway"
          : "official";
  $("pilotExtras").open = false;
  $("pilotSpeak").checked = prefs.speakReplies === true;
  fillVision();
  fillVoice();
}
function restoreVisionBase() {
  const host = visionHost();
  $("visionBase").value =
    host === "direct"
      ? prefs.credentials.deepseek.baseUrl
      : host === "qwen"
        ? (prefs.pilotVision.host === host && prefs.pilotVision.base) ||
          prefs.pilotAccounts?.find(
            (r) => r.role === "vision" && r.host === host,
          )?.base ||
          prefs.pilotPresets.qwen.base
        : ["compatible", "inkling"].includes(host) &&
            prefs.pilotVision.host === host
          ? prefs.pilotVision.base || ""
          : "";
}

let systemVoicesGeneration = 0;
function experimentalSettings() {
  return { asr: "apple", tts: "system" };
}
function fillExperimentalSpeech() {
  $("experimentalSpeechFields").hidden = prefs.platform !== "darwin";
}
function renderSpeechInstall() {} // ignore receipts from a retired installation UI
$("experimentalSpeechUninstall").onclick = async () => {
  const button = $("experimentalSpeechUninstall"),
    result = $("experimentalCleanupResult");
  button.disabled = true;
  result.textContent = "等待确认；确认后开始清理…";
  try {
    const value = await anydive.invoke("experimentalSpeechInstall", {
      action: "uninstall",
    });
    result.textContent = value
      ? `已清理 ${value.removed} 项实验语音目录。系统语音不受影响。${value.remaining ? " 未识别的目录已保留。" : ""} 自行安装的目录未删除。`
      : "已取消，未删除文件。";
  } catch (error) {
    result.textContent = message(error);
  } finally {
    button.disabled = false;
  }
};
async function loadSystemVoices(refresh = false) {
  const token = ++systemVoicesGeneration;
  $("systemVoiceRow").hidden = prefs.platform !== "darwin";
  if (prefs.platform !== "darwin") return;
  const zh = uiLanguage.startsWith("zh");
  const select = $("speechVoice");
  const preferred = select.dataset.loaded
    ? select.value
    : prefs.speechVoice || "";
  $("systemVoiceLabel").textContent = zh ? "系统朗读音色" : "System voice";
  $("previewSystemVoice").textContent = zh ? "试听" : "Preview";
  $("stopSystemVoice").textContent = zh ? "停止试听" : "Stop preview";
  $("refreshSystemVoices").textContent = zh ? "刷新音色" : "Refresh voices";
  $("systemVoiceHint").textContent = zh
    ? "列出本机向应用开放的系统音色，可试听并保存。macOS“朗读”中的 Siri 音色不一定向应用开放；没有列出或试听失败的音色暂不能使用。可下载音色后刷新；不同语言自动匹配。"
    : "Preview and save installed voices exposed to apps. Siri voices in macOS Spoken Content may not be exposed to apps; unlisted voices or failed previews cannot be used. Refresh after downloading voices; other languages match automatically.";
  try {
    const voices = await anydive.invoke("systemVoices", { refresh });
    if (token !== systemVoicesGeneration) return;
    select.replaceChildren(
      new Option(zh ? "自动（按回复语言）" : "Automatic (reply language)", ""),
    );
    for (const voice of voices) {
      const duplicate =
        voices.filter((v) => v.name === voice.name && v.locale === voice.locale)
          .length > 1;
      select.add(
        new Option(
          voice.name +
            " · " +
            voice.locale +
            (duplicate && voice.identifier ? " · " + voice.identifier : ""),
          voice.identifier || voice.name,
        ),
      );
    }
    const selected =
      voices.find((v) => (v.identifier || v.name) === preferred) ||
      voices.find((v) => v.name === preferred || v.cliName === preferred);
    // Preserve a preference if its voice was removed; runtime falls back.
    if (preferred && !selected)
      select.add(
        new Option(
          preferred +
            (zh ? "（未安装，自动回退）" : " (missing; automatic fallback)"),
          preferred,
        ),
      );
    select.value = selected ? selected.identifier || selected.name : preferred;
    select.dataset.loaded = "true";
  } catch (error) {
    if (token === systemVoicesGeneration)
      $("systemVoiceHint").textContent = String(error.message || error);
  }
}
$("previewSystemVoice").onclick = async () => {
  const button = $("previewSystemVoice");
  button.disabled = true;
  try {
    await anydive.invoke("previewVoice", {
      voice: $("speechVoice").value,
      rate: Number($("speechRate").value),
    });
  } catch (error) {
    $("systemVoiceHint").textContent = String(error.message || error);
  } finally {
    button.disabled = false;
  }
};
$("stopSystemVoice").onclick = () =>
  void anydive.invoke("previewVoice", { stop: true }).catch(() => {});
$("refreshSystemVoices").onclick = () => void loadSystemVoices(true);
function directKeyMatchesBase() {
  try {
    return (
      normalizeBaseUrl($("visionBase").value) ===
      prefs.credentials.deepseek.baseUrl
    );
  } catch {
    return false;
  }
}
function renderPilotModels() {
  renderThinking();
  const zh = uiLanguage.startsWith("zh");
  const host = visionHost(),
    local = host === "ollama",
    preset = prefs.pilotPresets[host];
  $("api").hidden = host !== "direct";
  $("pilotKeyRow").hidden = !isOtherVision();
  $("visionBaseRow").hidden = ![
    "compatible",
    "direct",
    "qwen",
    "inkling",
  ].includes(host);
  $("visionBaseLabel").textContent =
    host === "direct"
      ? zh
        ? "DeepSeek API 地址"
        : "DeepSeek API URL"
      : host === "qwen"
        ? zh
          ? "Qwen 官方 API 地址"
          : "Official Qwen API URL"
        : zh
          ? "接口地址 · Chat Completions"
          : "Base URL · Chat Completions";
  $("qwenRouteHint").hidden = host !== "qwen";
  $("qwenRouteHint").textContent = zh
    ? "默认北京。地址须与 Key 的地域/工作空间一致；不自动换区。Qwen3.8-Flash-Next 的官方托管模型 ID 为 qwen3.8-flash，不是开源仓库名。"
    : "Beijing by default. Match the URL to your key's region/workspace; regions never switch automatically. The hosted API model ID is qwen3.8-flash, not the Qwen3.8-Flash-Next repository name.";
  $("inklingRouteHint").hidden = host !== "inkling";
  $("inklingRouteHint").textContent = zh
    ? "填写兼容 Chat Completions 的接口地址和 Token，再点“获取模型”；接口不提供列表时可手填模型 ID，不限 Inkling。可填 API Base URL 或完整 /chat/completions 地址；京东云部署按原规则补 /v1，其他接口保留你填写的路径。远程用 HTTPS，本机可用 HTTP；原京东云内网 HTTP 仍仅限可信公司网络。旧配置和已存 Token 保留；切地址不会携带另一地址的 Token。看屏与动作还需模型支持图片输入和工具调用。"
    : "Enter a Chat Completions URL and token, then Load models (or enter a model ID if listing is unavailable). Not limited to Inkling. Accepts an API base or full /chat/completions URL; JD deployments retain their /v1 rule, other paths remain exact. Remote HTTPS or local HTTP; legacy JD internal HTTP is only for trusted networks. Existing settings and saved tokens remain; tokens never follow an endpoint change. Desktop tasks also require images and tool calls.";
  $("visionManualRow").hidden = $("visionChoice").value !== "*";
  $("customVoiceFields").hidden = !customSpeech();
  $("voiceCheckRow").hidden = !realtimeSpeech();
  $("appleSpeechFields").hidden = !appleSpeech();
  const appleOnline = appleSpeech() && $("appleOnline").checked;
  if (appleSpeech()) {
    $("appleSpeechHint").textContent = tr(
      "On-device recognition needs Dictation and the matching language pack in System Settings → Keyboard.",
    );
    $("openDictationSettings").textContent = tr("Open Dictation Settings…");
    $("appleOnlineLabel").textContent = tr(
      "Allow Apple online recognition when on-device speech is unavailable",
    );
    $("appleOnlineDetail").textContent = tr(
      "Online recognition sends audio to Apple. Turn this off to recognize only on this Mac.",
    );
  }
  const line =
    $("gatewayLine").value === "direct"
      ? "api.ohmygpt.com"
      : "apic1.ohmycdn.com";
  $("visionURL").textContent = local
    ? zh
      ? "本机 · 不下载模型"
      : "Local · Installed only"
    : useGatewayTask()
      ? line
      : host === "direct" || host === "qwen"
        ? $("visionBase").value.trim() ||
          (host === "direct" ? prefs.credentials.deepseek.baseUrl : preset.base)
        : ["compatible", "inkling"].includes(host)
          ? "Chat Completions"
          : preset.base;
  $("visionURL").title = $("visionURL").textContent;
  $("voiceModelLabel").textContent = appleSpeech()
    ? zh
      ? "识别语言"
      : "Language"
    : zh
      ? "模型"
      : "Model";
  $("checkPilotVoice").textContent = appleSpeech()
    ? zh
      ? "检查可用性"
      : "Check support"
    : zh
      ? "测试语音"
      : "Test voice";
  $("voiceURL").textContent = appleSpeech()
    ? tr(
        appleOnline
          ? "Apple speech · online allowed · No speech key"
          : "Apple speech · on device · No speech key",
      )
    : gatewaySelected()
      ? line
      : customSpeech()
        ? "WebSocket · Realtime"
        : "api.openai.com";
  $("visionInfo").textContent = local
    ? zh
      ? "本机 Ollama"
      : "Local Ollama"
    : zh
      ? "接收指令和看屏截图"
      : "Task text & screenshots";
  const readyText = zh ? "已配置，可留空" : "Already configured",
    optionalText = zh ? "可选，仅本次有效" : "Optional for this session";
  const same =
    prefs.pilotVision.host === host &&
    (!["compatible", "direct", "qwen", "inkling"].includes(host) ||
      $("visionBase").value.trim() ===
        (prefs.pilotVision.base || prefs.credentials.deepseek.baseUrl));
  const deepseekCredential = prefs.credentials.deepseek;
  const directMatch = host === "direct" && directKeyMatchesBase();
  const directReady = directMatch && deepseekCredential.available && !remove;
  if (host === "direct") {
    const fromEnv = directMatch && !!deepseekCredential.env;
    $("key").disabled = fromEnv;
    $("key").placeholder = fromEnv
      ? tr("Using {variable}", { variable: deepseekCredential.env })
      : directReady
        ? tr("Saved in your key store")
        : remove
          ? tr("Key will be removed on save")
          : "sk-…";
    $("remove").hidden =
      !directMatch || !deepseekCredential.saved || fromEnv || remove;
  }
  $("pilotKey").placeholder = directReady
    ? deepseekCredential.env
      ? `${deepseekCredential.env} is active`
      : readyText
    : same && host !== "direct" && prefs.pilotKeyReady
      ? readyText
      : host === "compatible"
        ? optionalText
        : host === "direct"
          ? zh
            ? "输入与此 API 地址对应的密钥，保存后将在本机加密保存"
            : "Enter the key for this API URL. It will be encrypted on this computer."
          : zh
            ? "仅本次会话有效"
            : "For this session";
  $("pilotKeyRow").firstElementChild.textContent =
    preset.name + (zh ? " 视觉密钥" : " vision API key");
  if (!macPilot())
    $("customPilotKey").placeholder =
      prefs.customVoiceReady &&
      prefs.customPilotVoice?.base === $("voiceBase").value.trim()
        ? readyText
        : optionalText;
  $("voiceInfo").textContent = appleSpeech()
    ? tr(appleOnline ? "Live captions · online allowed" : "Local live captions")
    : !realtimeSpeech()
      ? zh
        ? "仅打字"
        : "Typing only"
      : zh
        ? "分段转写 · 实时字幕"
        : "Live captions in segments";
  $("voiceChoice").title = $("voiceChoice").value;
  $("visionChoice").title = pilotID();
  $("officialVoiceField").hidden = $("voiceHost").value !== "official";
  $("gatewayVoiceField").hidden = !needsGateway();
  $("gatewayVoiceKeyRow").hidden = macPilot()
    ? !gatewaySelected()
    : !needsGateway();
  $("rateRow").hidden = $("pilotRead").hidden =
    !macPilot() && !realtimeSpeech();
  $("earlyRow").hidden = true; // Pilot never launches an app via a native shortcut.
  $("earlyLabel").textContent = zh
    ? "控制模式下，听清首句就打开浏览器、日历、备忘录或计算器"
    : "Open a browser, Calendar, Notes or Calculator on a clear first clause in Control mode";
  $("pilotExtrasLabel").textContent = realtimeSpeech()
    ? zh
      ? "语音与朗读"
      : "Voice & playback"
    : tr("Command language");
  if (prefs.platform === "win32" && realtimeSpeech())
    $("pilotExtrasLabel").textContent = zh ? "语音与朗读" : "Voice & playback";
  if (!macPilot()) {
    const shared = useGatewayTask() && gatewaySelected();
    $("gatewayKeyLabel").textContent = zh
      ? "OhMyGPT 密钥" + (shared ? " · 语音与视觉共用" : "")
      : "OhMyGPT key" + (shared ? " · Shared by voice and vision" : "");
    $("officialVoiceField").firstElementChild.textContent = zh
      ? "OpenAI 密钥"
      : "OpenAI API key";
    $("gatewaySpeechKey").placeholder = prefs.gatewayVoiceReady
      ? zh
        ? "本次会话已配置"
        : "Ready for this session"
      : zh
        ? "粘贴网关密钥，仅本次有效"
        : "Paste key for this session";
    $("deepseekSpeechKey").placeholder = prefs.deepseekVoiceReady
      ? zh
        ? "已配置，可留空"
        : "Already configured"
      : zh
        ? "粘贴官方密钥，仅本次有效"
        : "Paste key for this session";
    return;
  }
  $("gatewayKeyLabel").textContent = zh
    ? "OhMyGPT 语音密钥"
    : "OhMyGPT voice API key";
  $("officialVoiceField").firstElementChild.textContent = zh
    ? "OpenAI 语音密钥"
    : "OpenAI voice API key";
  if (
    !directMatch ||
    !deepseekCredential.saved ||
    pilotAccountsUI.current("vision")
  )
    $("remove").hidden = true;
  pilotAccountsUI.render("vision");
  pilotAccountsUI.render("voice");
}
$("visionHost").onchange = () => {
  restoreVisionBase();
  $("pilotKey").value = "";
  $("key").value = "";
  remove = false;
  if (macPilot()) pilotAccountsUI.restore("vision");
  else {
    if (!needsGateway()) $("gatewaySpeechKey").value = "";
    fillVision();
  }
  refreshVoice();
};
$("voiceHost").onchange = () => {
  clearPilotCheck();
  $("customPilotKey").value = $("deepseekSpeechKey").value = "";
  if (macPilot() || !needsGateway()) $("gatewaySpeechKey").value = "";
  $("autoListen").checked = false;
  if (macPilot()) pilotAccountsUI.restore("voice");
  else fillVoice();
  refreshVoice();
};
$("appleOnline").onchange = () => {
  voiceVersion++;
  $("voiceResult").textContent = "";
  $("voiceResult").dataset.error = "";
  $("checkPilotVoice").disabled = false;
  renderPilotModels();
};
$("openDictationSettings").onclick = async () => {
  const button = $("openDictationSettings");
  button.disabled = true;
  try {
    if (!(await anydive.invoke("openDictationSettings")))
      throw Error("Could not open System Settings.");
  } catch (e) {
    $("voiceResult").dataset.error = "true";
    $("voiceResult").textContent = tr(message(e));
  } finally {
    button.disabled = false;
  }
};
$("visionChoice").onchange = () => {
  clearReasoningProbe();
  renderPilotModels();
};
$("gatewayLine").onchange = () => {
  if (macPilot() && useGatewayTask()) {
    $("pilotKey").value = "";
    pilotAccountsUI.restore("vision");
  }
  if (macPilot() && gatewaySelected()) {
    $("gatewaySpeechKey").value = "";
    pilotAccountsUI.restore("voice");
  }
  clearPilotCheck();
  renderPilotModels();
};
$("voiceChoice").onchange = () => {
  clearPilotCheck();
  renderPilotModels();
};
for (const role of ["vision", "voice"]) {
  const field = $(role + "Base");
  field.oninput = () => {
    if (!pilotProfile()) return;
    clearPilotCheck();
    if (role === "vision") remove = false;
    if (macPilot()) {
      pilotAccountsUI.changed(role);
      return;
    }
    if (role === "vision") {
      if (visionHost() === "direct") $("key").value = "";
      $("pilotKey").value = "";
      fillVision();
      populatePilotCatalog([]);
    } else $("customPilotKey").value = "";
    renderPilotModels();
  };
}
// Only invalidate old test results. Never replace other form fields on key input.
for (const id of [
  "voiceManual",
  "visionManual",
  "pilotKey",
  "customPilotKey",
  "gatewaySpeechKey",
  "deepseekSpeechKey",
  "key",
])
  $(id).addEventListener("input", () => {
    if (!pilotProfile()) return;
    clearPilotCheck();
    if (!macPilot()) renderPilotModels();
  });
function speechHint() {
  $("speechModelDetail").textContent = prefs.speechModels.realtime.includes(
    $("speechModel").value,
  )
    ? tr(
        "GPT Realtime sends captions in segments. Only the completed transcript controls your task.",
      )
    : tr(
        "Speech is transcribed separately from desktop control. Live captions depend on the selected model.",
      );
}
$("speechModel").onchange = refreshVoice;
function refreshVoice() {
  $("cloudVoice").hidden = pilotProfile() || !cloudAvailable();
  if (pilotProfile()) renderPilotModels();
  $("speechModelRow").hidden = !realtimeSpeech();
  if (realtimeSpeech()) speechHint();
  if (cloudAvailable()) {
    const zh = uiLanguage.startsWith("zh");
    $("cloudLabel").textContent = zh
      ? "OpenAI 实时语音"
      : "OpenAI realtime voice";
    $("cloudDetail").textContent = zh
      ? "点麦克风后，开口即可暂停动作。语音片段发送至 OpenAI 转写，单独计费。"
      : "Start with the mic. Speaking pauses actions. Speech goes to OpenAI for separately billed transcription.";
  }
  updateLanguage();
  if (selected() === "custom") {
    const official = customRoot === openAIBase;
    $("localPanel").hidden = prefs.platform === "win32" || realtimeSpeech();
    $("notice").textContent = realtimeSpeech()
      ? uiLanguage.startsWith("zh")
        ? "边说边显示字幕，整句识别后再执行。文字和按需获取的截图发送至 OpenAI。"
        : "Captions are provisional. Only final speech triggers a command. Text and on-demand screenshots go to OpenAI."
      : tr(descriptions.custom);
    if (prefs.platform === "win32")
      $("notice").textContent = tr(
        !official && realtimeSpeech()
          ? "OpenAI transcribes speech. Your gateway receives the transcript and screenshots."
          : "Tasks send screenshots to the selected provider and can immediately operate your desktop.",
      );
    $("model").placeholder = official ? "gpt-6.1-sol" : "";
    $("keyLabel").textContent = official
      ? tr("{provider} API key", { provider: "OpenAI" })
      : tr("API key (optional)");
    $("controlOptions").hidden =
      official || prefs.hypr || prefs.platform === "win32";
    if (!localSpeech)
      $("localState").textContent = tr(
        official
          ? "Voice optional · Type without Whisper"
          : "Text only · Start Whisper to use voice",
      );
  }
  const live = prefs.liveModels[selected()] || selected() === "minicpm";
  $("capability").textContent =
    prefs.platform !== "win32" &&
    ((selected() === "deepseek" && !realtimeSpeech()) ||
      (selected() === "custom" && customRoot === openAIBase))
      ? tr("Text + optional vision")
      : live
        ? tr("Live audio + video")
        : canSpeak()
          ? tr("Voice + screen")
          : tr("Text + screen");
  $("voiceOptions").hidden = realtimeSpeech() || !canSpeak();
  $("micDetail").textContent = canSpeak()
    ? tr("Allow voice commands. Optional for typing.")
    : tr(
        "You can check access now. Choose a voice model or enable local speech to listen.",
      );
  $("voiceNote").textContent = $("autoListen").disabled
    ? tr(
        "Save the new API URL first. You can then turn on automatic listening here.",
      )
    : selected() === "minicpm"
      ? tr(
          "Starts streaming mic audio and screen images to the local MiniCPM server when AnyDive opens.",
        )
      : usesWhisper()
        ? tr(
            "Starts the microphone on launch. Whisper transcribes speech locally. Your selected vision model gets text and screen images as needed.",
          )
        : live
          ? tr(
              "Opening AnyDive will stream your mic and primary screen to {provider} until you stop. API charges may apply.",
              {
                provider:
                  selected() === "gemini"
                    ? "Google"
                    : tr("OpenRouter and Google"),
              },
            )
          : selected() === "api"
            ? tr(
                "Starts streaming microphone audio to OpenAI when AnyDive opens.",
              )
            : tr(
                "Starts the microphone when AnyDive opens. Spoken commands and screen images go to {provider}.",
                { provider: names[selected()] },
              );
  buttons();
}
function populate(list, custom = false, saved = prefs.models[selected()]) {
  choices = list;
  const menu = $("modelList");
  const manual = selected() === "custom";
  $("modelLabel").htmlFor = manual ? "model" : "modelList";
  if (prefs.platform === "win32") {
    $("modelLabel").textContent = tr(manual ? "Vision model" : "Model");
    if (manual) $("model").setAttribute("aria-labelledby", "modelLabel");
    else $("model").removeAttribute("aria-labelledby");
  }
  menu.replaceChildren(
    ...list.map(
      (m) =>
        new Option(
          m.id +
            (m.audio && (!usesWhisper() || chatWhisper())
              ? tr(" · Voice")
              : ""),
          m.id,
        ),
    ),
  );
  if (custom) menu.add(new Option(tr("Custom model…"), "custom"));
  menu.hidden = manual || pilotProfile();
  if (list.some((m) => m.id === saved)) menu.value = saved;
  else if (
    custom &&
    saved &&
    (selected() !== "ollama" || !list.length || saved !== prefs.models.ollama)
  )
    menu.value = "custom";
  $("model").value = saved || "";
  $("model").hidden = !manual && menu.value !== "custom";
  capabilities();
}
$("modelList").onchange = () => {
  $("model").hidden = $("modelList").value !== "custom";
  if (!$("model").hidden) $("model").focus();
  capabilities();
};
$("model").oninput = capabilities;
$("language").onchange = refreshVoice;
let speechCheck = 0;
async function checkChatSpeech() {
  const ticket = ++speechCheck;
  const providerTicket = generation;
  localSpeech = false;
  $("localPanel").hidden = !chatWhisper();
  $("notice").textContent = chatWhisper()
    ? tr(
        "Audio stays on this computer. If Whisper stops, you can still type. ChatGPT plan limits apply to model requests.",
      )
    : tr(descriptions.chatgpt);
  refreshVoice();
  if (!chatWhisper()) return;
  $("localState").textContent = tr("Checking local Whisper…");
  const result = await anydive
    .invoke("gatewayModels", "chatgpt")
    .catch(() => ({ speech: false }));
  if (ticket !== speechCheck || providerTicket !== generation) return;
  localSpeech = result.speech;
  $("localState").textContent = localSpeech
    ? tr("Whisper ready")
    : tr("Text only · Start Whisper to use voice");
  refreshVoice();
}
$("localVoice").onchange = () => {
  $("autoListen").checked = false;
  return checkChatSpeech();
};
async function loadProvider(login = false, detect = false, refresh = false) {
  const ticket = ++generation;
  $("chooseSetup").disabled = login;
  const id = selected();
  const cred = prefs.credentials[id];
  if (!refresh)
    $("autoListen").checked =
      prefs.provider === id &&
      prefs.autoListen &&
      (id !== "chatgpt" || chatWhisper() === !!prefs.localVoice);
  $("controlOptions").hidden =
    prefs.platform === "win32" ||
    id === "deepseek" ||
    id === "minicpm" ||
    prefs.hypr;
  if (!refresh)
    $("shareControls").checked = prefs.provider === id && !!prefs.shareControls;
  $("getKey").hidden = !cred || !!cred.env || id === "custom";
  if (!refresh) {
    remove = false;
    $("key").value = "";
    clearPilotCheck();
    $("pilotKey").value =
      $("customPilotKey").value =
      $("deepseekSpeechKey").value =
        "";
    $("gatewaySpeechKey").value = "";
    if (pilotProfile()) initPilotModels();
    else $("speechModel").value = prefs.officialSpeechModel;
    if (id === "custom" && prefs.provider === "deepseek")
      $("realtimeSpeech").checked = false;
    $("autoListen").disabled = false;
    if (id === "custom") {
      $("baseUrl").value = prefs.customBaseUrl || cred.envBaseUrl;
      updateCustomRoot();
    }
  }
  warning();
  $("customBase").hidden = id !== "custom";
  $("pilotModels").hidden = !pilotProfile();
  $("modelLabel").parentElement.hidden = $("notice").hidden = pilotProfile();
  $(pilotProfile() ? "pilotExtras" : "languageHome").append(
    $("commandLanguage"),
  );
  $(pilotProfile() ? "visionCredential" : "defaultCredential").append($("api"));
  $("api").hidden = !cred;
  $("plan").hidden = id !== "chatgpt";
  $("chatVoice").hidden = id !== "chatgpt";
  $("localPanel").hidden = !localProviders.includes(id) && !usesWhisper();
  localSpeech = false;
  $("notice").textContent = tr(
    ["vercel", "deepseek"].includes(id) && prefs.platform === "win32"
      ? "Tasks send screenshots to the selected provider and can immediately operate your desktop."
      : descriptions[id],
  );
  $("fallback").hidden = true;
  $("login").hidden = true;
  $("account").textContent = login
    ? tr("Finish signing in in your browser…")
    : tr("Checking ChatGPT…");
  if (cred)
    $("keyLabel").textContent =
      id === "custom"
        ? tr("API key (optional)")
        : tr("{provider} API key", { provider: names[id] });
  if (cred && id !== "custom" && !refresh) {
    $("key").disabled = !!cred.env;
    $("key").placeholder = cred.env
      ? tr("Using {variable}", { variable: cred.env })
      : cred.saved
        ? tr("Saved in your key store")
        : id === "vercel"
          ? tr("Paste your AI Gateway key")
          : id === "gemini"
            ? tr("Paste your Google AI Studio key")
            : id === "openrouter" || id === "routerlive"
              ? "sk-or-…"
              : "sk-…";
    $("remove").hidden = !cred.saved || !!cred.env;
  }
  if (id === "deepseek") {
    populate([{ id: prefs.defaults.deepseek }]);
    return;
  }
  if (prefs.liveModels[id]) {
    populate(prefs.liveModels[id].map((id) => ({ id, audio: true })));
    return;
  }
  if (id === "api") {
    populate(
      [
        { id: "gpt-realtime-2.1", audio: true },
        { id: "gpt-realtime-2.1-mini", audio: true },
        { id: "gpt-realtime", audio: true },
      ],
      true,
    );
    return;
  }
  if (id === "vercel" || id === "custom") {
    $("localState").textContent = tr("Checking local Whisper…");
    if (id === "vercel" || !refresh) populate([]);
    else refreshVoice();
    if (id === "vercel")
      $("modelList").replaceChildren(
        new Option(tr("Loading vision models…"), ""),
      );
    if (prefs.platform === "win32" && id === "custom") return;
    const result = await anydive.invoke("gatewayModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    $("localState").textContent = localSpeech
      ? tr("Whisper ready")
      : tr("Text only · Start Whisper to use voice");
    if (id === "custom") {
      refreshVoice();
      return;
    }
    if (!result.models.length) {
      warning(
        tr("Couldn’t load the gateway catalog. Check the model ID or refresh."),
      );
    }
    populate(
      result.models.length ? result.models : [{ id: prefs.models.vercel }],
      true,
    );
    return;
  }
  if (localProviders.includes(id)) {
    $("localState").textContent = tr("Checking local services…");
    const keepModel = refresh && id === "ollama";
    if (!keepModel) {
      populate([]);
      $("modelList").replaceChildren(new Option(tr("Looking for models…"), ""));
    }
    const result = await anydive.invoke("localModels", id);
    if (ticket !== generation) return;
    localSpeech = result.speech;
    const mini = id === "minicpm";
    const models =
      mini && !result.error ? [prefs.models.minicpm] : result.models;
    $("localState").textContent =
      tr(result.error) ||
      (mini
        ? tr("Live server ready · On this computer")
        : result.speech
          ? tr("Whisper ready")
          : tr("Text only · Start Whisper to use voice"));
    const picked = keepModel && modelId();
    populate(
      models.map((id) => ({ id, audio: mini || localSpeech })),
      id === "ollama",
      picked || undefined,
    );
    if (!models.length && id !== "ollama")
      $("modelList").replaceChildren(new Option(tr("No model connected"), ""));
    return;
  }
  populate([]);
  $("modelList").add(new Option(tr("Checking available models…"), ""));
  if (id === "chatgpt") checkChatSpeech();
  let list = [],
    reason = "";
  try {
    list =
      id === "chatgpt"
        ? await anydive.invoke("account", login)
        : await anydive.invoke("routerModels");
  } catch (e) {
    reason = tr(message(e));
  }
  if (ticket !== generation) return;
  if (id === "chatgpt") {
    $("chooseSetup").disabled = false;
    if (!list.length && detect) {
      $("provider").value = prefs.fallbackProvider;
      const loading = loadProvider();
      $("fallback").hidden = false;
      $("fallback").textContent = tr(
        "No usable ChatGPT session detected. Enter a key above or select ChatGPT to sign in.",
      );
      await loading;
      return;
    }
    $("account").textContent = list.length
      ? tr("Connected to ChatGPT")
      : reason || tr("Sign in to load your models.");
    $("login").hidden = !!list.length;
    if (!list.length) {
      $("modelList").replaceChildren(new Option(tr("No available models"), ""));
      return;
    }
  }
  if (id === "openrouter" && !list.length) {
    list = [{ id: prefs.defaults.openrouter, audio: true }];
    warning(
      tr("Could not load the OpenRouter catalog. Showing the default model."),
    );
  }
  populate(list);
}
$("rescan").onclick = () =>
  chatWhisper() ? checkChatSpeech() : loadProvider(false, false, true);
$("localGuide").onclick = () =>
  anydive.invoke("localGuide").catch((e) => warning(message(e)));
$("login").onclick = () => loadProvider(true);
$("getKey").onclick = () =>
  anydive.invoke("getKey", selected()).catch((e) => warning(message(e)));
$("provider").onchange = () => loadProvider();
$("remove").onclick = () => {
  remove = true;
  $("key").value = "";
  $("key").placeholder = tr("Key will be removed on save");
  $("remove").hidden = true;
};
function isReady(name, state) {
  return state === "ready" || (state === "test" && tested.has(name));
}
async function refreshPermissions() {
  const p = await anydive.invoke("permissions");
  prefs.permissions = p;
  const mac = prefs.platform === "darwin";
  $("macAccess").hidden = !mac;
  $("checkAll").hidden = mac;
  $("cameraRow").hidden = !mac || permissionsOnlyView;
  if (prefs.platform === "win32") {
    const zh = uiLanguage.startsWith("zh");
    $("intro").textContent = zh
      ? "在已解锁的普通桌面上使用。截图测试仅在本机进行，语音和麦克风可选。"
      : "Use an unlocked desktop and standard apps. Screen tests stay on this device. Voice and microphone access are optional.";
    $("checkAll").textContent = zh ? "重新检查桌面" : "Recheck desktop";
  }
  if (mac) {
    $("intro").textContent = tr(
      "Enable AnyDive in System Settings → Privacy & Security. Desktop permissions do not request microphone access. Reopen AnyDive if macOS asks.",
    );
    $("desktopPerm").disabled =
      checking ||
      (p.input === "ready" && ["ready", "restricted"].includes(p.screen));
    $("refreshAccess").disabled = checking;
  }
  $("inputName").textContent =
    prefs.platform === "darwin" ? tr("Accessibility") : tr("Desktop control");
  $("inputDetail").textContent = tr(p.detail);
  $("screenDetail").textContent =
    prefs.platform === "win32"
      ? uiLanguage.startsWith("zh")
        ? "提交任务时会向视觉模型发送截图，并可立即操作桌面。"
        : "Tasks send screenshots to the vision model and can immediately operate your desktop."
      : tr(p.screenDetail || "Read your screen to locate controls.");
  for (const name of mac
    ? ["input", "screen", "mic", "camera"]
    : ["input", "screen", "mic"]) {
    const ready = isReady(name, p[name]);
    const button = $(name + "Perm");
    button.disabled = ready || checking || p[name] === "restricted";
    button.textContent = ready
      ? tr("✓ Ready")
      : p[name] === "settings"
        ? tr("Settings ↗")
        : p[name] === "restricted"
          ? tr("Restricted")
          : p[name] === "help"
            ? tr("Setup ↗")
            : p[name] === "allow"
              ? tr("Allow ↗")
              : tr("Test");
  }
  refreshVoiceprint();
}
function voiceprintPlan(language) {
  const mixed = !["zh", "en"].includes(language);
  return {
    duration: mixed ? 12000 : 8000,
    steps: [
      ...(mixed || language === "zh"
        ? [
            {
              id: "voiceprintReadZh",
              text: "你好，我正在录入自己的声音。请帮我打开网页，读一下这条新闻。",
            },
          ]
        : []),
      ...(mixed || language === "en"
        ? [
            {
              id: "voiceprintReadEn",
              text: "Hello, this is my voice. Please open the page and read the news.",
            },
          ]
        : []),
    ],
  };
}
function renderVoiceprint() {
  const recording = voiceprintCapture;
  const busy = checking || !!recording || voiceprintSaving || voiceprintOpening;
  const status = recording
    ? tr("Recording voiceprint… {seconds}s", {
        seconds: Math.max(0, Math.ceil(recording.remaining / 1000)),
      })
    : voiceprintSaving
      ? tr("Saving voiceprint…")
      : voiceprintOpening
        ? tr("Recording…")
        : "";
  const guest = voiceprintTarget?.role === "guest";
  const plan = recording?.plan || voiceprintPlan($("voiceprintLanguage").value);
  const step = recording
    ? Math.min(
        plan.steps.length - 1,
        Math.floor(
          (plan.duration - recording.remaining) /
            (plan.duration / plan.steps.length),
        ),
      )
    : -1;
  for (const id of ["voiceprintReadZh", "voiceprintReadEn"]) {
    const index = plan.steps.findIndex((row) => row.id === id);
    $(id).hidden = index < 0;
    $(id).textContent = index < 0 ? "" : plan.steps[index].text;
    $(id).classList.toggle("reading", step === index && index >= 0);
  }
  $("voiceprintLanguage").disabled = busy;
  $("voiceprintCancel").hidden = !(recording || voiceprintOpening);
  $("guestEnroll").disabled = busy;
  $("guestVoiceprintStatus").textContent =
    guest && !voiceprintTarget.id ? status : "";
  for (const row of $("guestProfiles").children) {
    row.querySelector("[data-guest-record]").disabled = busy;
    row.querySelector("[data-guest-status]").textContent =
      guest && row.dataset.profileId === voiceprintTarget.id && status
        ? status
        : tr("Voiceprint enrolled");
  }
  const enrolled = !!voiceprintState.enrolled;
  $("voiceprintEnroll").textContent =
    !guest && status
      ? tr("Recording…")
      : tr(enrolled ? "Re-record voiceprint" : "Record voiceprint");
  $("voiceprintEnroll").disabled = busy;
  $("voiceAdmission").disabled = busy;
  $("voiceprintReset").hidden = !enrolled || !!recording;
  $("voiceprintReset").disabled = busy;
  $("voiceprintStatus").textContent =
    !guest && status
      ? status
      : enrolled
        ? tr("Voiceprint enrolled")
        : tr("Voiceprint not enrolled");
}
function showSpeakerProfiles(state) {
  speakerProfilesState = state;
  $("allowGuestChat").checked = state.allowGuests === true;
  $("voiceAdmission").value =
    state.voiceAdmission === "relaxed" ? "relaxed" : "standard";
  if (document.activeElement !== $("ownerNickname"))
    $("ownerNickname").value = state.ownerName || "";
  const expanded = new Set(
    [...$("guestProfiles").children]
      .filter((row) => row.open)
      .map((row) => row.dataset.profileId),
  );
  $("guestProfiles").replaceChildren(
    ...(state.guests || []).map((profile) => {
      const row = document.createElement("details");
      row.className = "guestProfile";
      row.dataset.profileId = profile.id;
      row.open = expanded.has(profile.id);
      const summary = document.createElement("summary");
      const nickname = document.createElement("span");
      nickname.textContent = profile.name;
      const status = document.createElement("small");
      status.dataset.guestStatus = "";
      status.setAttribute("role", "status");
      status.textContent = tr("Voiceprint enrolled");
      summary.append(nickname, status);
      const label = document.createElement("label");
      label.htmlFor = "guestName-" + profile.id;
      label.textContent = tr("Guest nickname");
      const edit = document.createElement("div");
      edit.className = "profileEdit";
      const name = document.createElement("input");
      name.id = label.htmlFor;
      name.maxLength = 40;
      name.value = profile.name;
      name.autocomplete = "off";
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = tr("Save nickname");
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = tr("Remove");
      const record = document.createElement("button");
      record.type = "button";
      record.textContent = tr("Re-record voiceprint");
      record.dataset.guestRecord = "";
      const consentLabel = document.createElement("label");
      consentLabel.className = "row profileConsent";
      consentLabel.append(
        tr("The guest agrees to save their voiceprint on this Mac"),
      );
      const consent = document.createElement("input");
      consent.type = "checkbox";
      consentLabel.append(consent);
      const actions = document.createElement("div");
      actions.className = "permissionActions";
      const update = async (action) => {
        try {
          save.disabled = remove.disabled = record.disabled = true;
          showSpeakerProfiles(
            await anydive.invoke("speakerProfiles", {
              action,
              id: profile.id,
              name: name.value,
            }),
          );
          $("speakerProfileStatus").textContent = tr("Saved");
        } catch (e) {
          warning(message(e));
        } finally {
          save.disabled = remove.disabled = record.disabled = false;
        }
      };
      save.onclick = () => update("rename");
      remove.onclick = () => update("remove");
      record.onclick = () =>
        enrollVoiceprint({
          role: "guest",
          id: profile.id,
          name: name.value.trim(),
          consent: consent.checked,
        });
      edit.append(name, save);
      actions.append(record, remove);
      row.append(summary, label, edit, consentLabel, actions);
      return row;
    }),
  );
  renderVoiceprint();
}
$("ownerNicknameSave").onclick = async () => {
  const button = $("ownerNicknameSave");
  button.disabled = true;
  try {
    showSpeakerProfiles(
      await anydive.invoke("speakerProfiles", {
        action: "owner",
        name: $("ownerNickname").value,
      }),
    );
    $("speakerProfileStatus").textContent = tr("Saved");
  } catch (e) {
    warning(message(e));
  } finally {
    button.disabled = false;
  }
};
$("allowGuestChat").onchange = async () => {
  const input = $("allowGuestChat");
  input.disabled = true;
  try {
    showSpeakerProfiles(
      await anydive.invoke("speakerProfiles", {
        action: "guests",
        enabled: input.checked,
      }),
    );
  } catch (e) {
    input.checked = speakerProfilesState.allowGuests === true;
    warning(message(e));
  } finally {
    input.disabled = false;
  }
};
$("voiceAdmission").onchange = async () => {
  const input = $("voiceAdmission");
  input.disabled = true;
  try {
    showSpeakerProfiles(
      await anydive.invoke("speakerProfiles", {
        action: "admission",
        mode: input.value,
      }),
    );
    $("speakerProfileStatus").textContent = tr("Saved");
  } catch (e) {
    input.value =
      speakerProfilesState.voiceAdmission === "relaxed"
        ? "relaxed"
        : "standard";
    warning(message(e));
  } finally {
    input.disabled = false;
  }
};
$("guestEnroll").onclick = () =>
  enrollVoiceprint({
    role: "guest",
    name: $("guestNickname").value.trim(),
    consent: $("guestConsent").checked,
  });
async function refreshVoiceprint() {
  if (prefs?.platform !== "darwin" || permissionsOnlyView) {
    $("voiceprintRow").hidden = true;
    $("speakerProfiles").hidden = true;
    return;
  }
  $("voiceprintRow").hidden = false;
  $("speakerProfiles").hidden = false;
  if (voiceprintCapture || voiceprintSaving || voiceprintOpening)
    return renderVoiceprint();
  try {
    voiceprintState = await anydive.invoke("speakerProfiles");
    showSpeakerProfiles(voiceprintState);
  } catch {
    voiceprintState = { enrolled: false };
  }
  if (!voiceprintCapture) renderVoiceprint();
}
function stopVoiceprintCapture() {
  voiceprintGeneration++;
  voiceprintOpening = false;
  voiceprintTarget = null;
  const token = voiceprintSession;
  voiceprintSession = null;
  if (token)
    void anydive
      .invoke("voiceprintRecording", { stop: true, token })
      .catch(() => {});
  const capture = voiceprintCapture;
  if (!capture) return;
  voiceprintCapture = null;
  capture.stop();
}
async function enrollVoiceprint(profile = {}) {
  if (
    voiceprintCapture ||
    voiceprintSaving ||
    voiceprintOpening ||
    voiceprintSession ||
    checking ||
    prefs?.platform !== "darwin"
  )
    return;
  warning();
  let mic, context, processor;
  const opening = generation,
    recordingGeneration = ++voiceprintGeneration;
  voiceprintOpening = true;
  voiceprintTarget = profile;
  const plan = voiceprintPlan($("voiceprintLanguage").value);
  $("voiceprintGuide").open = true;
  $("voiceprintGuide").scrollIntoView({ block: "nearest" });
  renderVoiceprint();
  let token;
  try {
    if (profile.role === "guest" && profile.consent !== true)
      throw Error(tr("Guest consent is required."));
    token = await anydive.invoke("voiceprintRecording");
    if (
      recordingGeneration !== voiceprintGeneration ||
      opening !== generation ||
      $("settings").hidden
    ) {
      await anydive.invoke("voiceprintRecording", { stop: true, token });
      return;
    }
    voiceprintSession = token;
    mic = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
      },
    });
    if (
      voiceprintSession !== token ||
      opening !== generation ||
      $("settings").hidden
    )
      throw Error("Recording cancelled.");
    context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule("audio.js");
    if (
      voiceprintSession !== token ||
      recordingGeneration !== voiceprintGeneration ||
      $("settings").hidden
    )
      throw Error("Recording cancelled.");
    processor = new AudioWorkletNode(context, "pcm");
  } catch (e) {
    mic?.getTracks().forEach((t) => t.stop());
    context?.close().catch(() => {});
    if (recordingGeneration === voiceprintGeneration) {
      stopVoiceprintCapture();
      renderVoiceprint();
      warning(tr("Could not start voiceprint recording.") + " " + message(e));
    }
    return;
  }
  voiceprintOpening = false;
  const rate = context.sampleRate;
  const chunks = [];
  const duration = plan.duration;
  let timer = null,
    countdown = null,
    resolve = null,
    cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearTimeout(timer);
    clearInterval(countdown);
    processor.port.onmessage = null;
    try {
      processor.disconnect();
    } catch {}
    mic.getTracks().forEach((t) => t.stop());
    context.close().catch(() => {});
  };
  const capture = {
    plan,
    remaining: duration,
    stop() {
      cleanup();
      resolve?.(false);
    },
  };
  voiceprintCapture = capture;
  processor.port.onmessage = (event) => chunks.push(new Int16Array(event.data));
  context
    .createMediaStreamSource(mic)
    .connect(processor)
    .connect(context.destination);
  try {
    await context.resume();
  } catch (e) {
    voiceprintCapture = null;
    cleanup();
    stopVoiceprintCapture();
    warning(tr("Could not start voiceprint recording.") + " " + message(e));
    return;
  }
  if (voiceprintCapture !== capture) {
    cleanup();
    return;
  }
  renderVoiceprint();
  const done = new Promise((ok) => (resolve = ok));
  const started = performance.now();
  countdown = setInterval(() => {
    capture.remaining = Math.max(0, duration - (performance.now() - started));
    renderVoiceprint();
  }, 200);
  timer = setTimeout(() => resolve(true), duration);
  const keep = await done;
  cleanup();
  if (voiceprintCapture === capture) voiceprintCapture = null;
  renderVoiceprint();
  if (!keep || $("settings").hidden || voiceprintSession !== token) {
    stopVoiceprintCapture();
    return;
  }
  const total = chunks.reduce((n, chunk) => n + chunk.length, 0);
  if (total < rate * 1.5) {
    stopVoiceprintCapture();
    warning(tr("Recording was too short. Try again."));
    return;
  }
  const pcm = new Int16Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    pcm.set(chunk, offset);
    offset += chunk.length;
  }
  voiceprintSaving = true;
  renderVoiceprint();
  $("voiceprintEnroll").disabled = $("voiceprintReset").disabled = true;
  try {
    voiceprintState = await anydive.invoke("voiceprintEnroll", {
      samples: pcm,
      sampleRate: rate,
      token,
      ...profile,
    });
    if (recordingGeneration === voiceprintGeneration && !$("settings").hidden)
      showSpeakerProfiles(voiceprintState);
  } catch (e) {
    if (recordingGeneration === voiceprintGeneration)
      warning(tr("Could not save the voiceprint.") + " " + message(e));
  }
  voiceprintSaving = false;
  stopVoiceprintCapture();
  renderVoiceprint();
}
async function resetVoiceprint() {
  if (checking || voiceprintCapture) return;
  warning();
  $("voiceprintEnroll").disabled = $("voiceprintReset").disabled = true;
  try {
    voiceprintState = await anydive.invoke("voiceprintReset");
  } catch (e) {
    warning(tr("Could not delete the voiceprint.") + " " + message(e));
  }
  renderVoiceprint();
}
async function checkPermission(name) {
  if (prefs.permissions[name] === "help") {
    await anydive.invoke("permissions", "help");
    return;
  }
  if (prefs.platform === "darwin") {
    await anydive.invoke("permissions", name);
    return;
  }
  if (name === "input") {
    await anydive.invoke("permissions", "input");
    return;
  }
  try {
    if (name === "screen" && (await anydive.invoke("testScreen"))) {
      tested.add(name);
      return;
    }
    const sample =
      name === "mic"
        ? await navigator.mediaDevices.getUserMedia({ audio: true })
        : await navigator.mediaDevices.getDisplayMedia({
            video: true,
            audio: false,
          });
    sample.getTracks().forEach((t) => t.stop());
    tested.add(name);
  } catch (e) {
    throw Error(
      tr("{permission} access failed. {error}", {
        permission: tr(name === "mic" ? "Microphone" : "Screen"),
        error: message(e),
      }),
    );
  }
}
async function checkAccess(names) {
  if (checking) return;
  stopVoiceprintCapture();
  checking = true;
  buttons();
  warning();
  $("checkAll").disabled = true;
  for (const tab of ["Connection", "Permissions", "Options"])
    $("tab" + tab).disabled = true;
  const errors = [];
  try {
    await refreshPermissions();
    for (const name of names) {
      if ($("settings").hidden) break;
      if (
        name !== "desktop" &&
        (isReady(name, prefs.permissions[name]) ||
          prefs.permissions[name] === "restricted")
      )
        continue;
      if (prefs.permissions[name] === "help" && names.length > 1) {
        errors.push(
          tr(
            name === "input"
              ? prefs.permissions.detail
              : prefs.permissions.screenDetail,
          ),
        );
        continue;
      }
      try {
        await checkPermission(name);
      } catch (e) {
        errors.push(tr(message(e)));
      }
    }
  } finally {
    checking = false;
    $("checkAll").disabled = false;
    for (const tab of ["Connection", "Permissions", "Options"])
      $("tab" + tab).disabled = false;
    buttons();
    await refreshPermissions();
    if (errors.length) warning(errors.join(" "));
  }
}
for (const name of ["input", "screen", "mic", "camera"])
  $(name + "Perm").onclick = () => checkAccess([name]);
$("desktopPerm").onclick = () => checkAccess(["desktop"]);
$("refreshAccess").onclick = () => checkAccess([]);
$("voiceprintEnroll").onclick = () => enrollVoiceprint();
$("voiceprintReset").onclick = () => resetVoiceprint();
$("voiceprintLanguage").onchange = renderVoiceprint;
$("voiceprintCancel").onclick = () => {
  stopVoiceprintCapture();
  renderVoiceprint();
};
$("checkAll").onclick = () =>
  checkAccess(
    prefs.platform === "win32"
      ? ["input", "screen"]
      : ["input", "screen", "mic"],
  );
window.addEventListener("focus", () => {
  if (page === "Permissions" && !$("settings").hidden && !checking) {
    tested.clear();
    refreshPermissions();
  }
});
function closeSettings() {
  systemVoicesGeneration++;
  if (prefs.platform === "darwin")
    void anydive.invoke("previewVoice", { stop: true }).catch(() => {});
  stopVoiceprintCapture();
  generation++;
  panel.scrollTop = 0;
  $("settings").hidden = true;
  $("command").hidden = false;
  $("identity").hidden = !prefs?.onboarded;
  $("key").value = "";
  clearPilotCheck();
  $("pilotKey").value =
    $("customPilotKey").value =
    $("deepseekSpeechKey").value =
      "";
  $("gatewaySpeechKey").value = "";
  refresh();
  resizeBar();
  input.focus();
}
async function desktopPermissions(request = false, saved) {
  if (checking) return;
  if ($("settings").hidden) await openSettings(saved, false, true);
  else if (page !== "Permissions") tabs("Permissions");
  if (request) await checkAccess(["desktop"]);
}
async function openSettings(
  saved,
  reconnect = false,
  permissionsOnly = false,
  preferredProvider = "",
) {
  setImmersive(false);
  anydive.send("stop", "settings");
  prefs = saved || (await anydive.invoke("settings"));
  delete $("speechVoice").dataset.loaded;
  tested.clear();
  first = !prefs.onboarded;
  $("tabHistory").hidden = !["darwin", "win32"].includes(prefs.platform);
  $("tabHistory").textContent = tr("History");
  $("earlyVoice").checked = prefs.earlyVoice !== false;
  $("title").textContent = first
    ? tr("Welcome to AnyDive")
    : tr("AnyDive settings");
  $("subtitle").textContent =
    prefs.platform === "win32"
      ? uiLanguage.startsWith("zh")
        ? "仅使用截图与键鼠。语音可选，无需管理员权限。"
        : "Screenshots and pointer or keyboard input. Voice is optional. No administrator access needed."
      : first
        ? tr("Choose a connection, then check access.")
        : tr("Manage your connection and desktop access.");
  $("command").hidden = $("identity").hidden = true;
  $("settings").hidden = false;
  $("shortcut").textContent = prefs.shortcut;
  showMode(prefs.dryRun);
  $("interfaceLanguage").value = prefs.locale;
  $("pointerMode").value = prefs.pointerMode;
  $("groundRoutesRow").hidden = prefs.platform !== "darwin";
  $("groundRoutes").value = prefs.groundRoutes || "refine";
  $("observationResolutionRow").hidden = prefs.platform !== "darwin";
  $("observationResolution").value = String(
    prefs.observationResolution || "auto",
  );
  $("voicePlanRow").hidden = prefs.platform !== "darwin";
  $("voicePlanMode").value = prefs.voicePlanMode || "both";
  $("browserDomRow").hidden = prefs.platform !== "darwin";
  $("browserDom").checked = prefs.browserDom === true;
  $("inkDuration").value = String(
    [0, 10, 30].includes(prefs.inkDuration) ? prefs.inkDuration : 30,
  );
  permissionsOnlyView = permissionsOnly;
  $("voiceprintRow").hidden = prefs.platform !== "darwin" || permissionsOnly;
  $("appVersion").textContent =
    "AnyDive " +
    prefs.version +
    (prefs.platform === "darwin" ? " · Pilot + OhMyGPT" : "");
  $("diagnosticsPanel").hidden = !prefs.diagnostics?.enabled;
  if (prefs.diagnostics?.enabled) {
    $("diagnosticsPanel").open = true;
    $("diagnosticsInfo").textContent =
      (prefs.diagnostics.build?.tag || prefs.build?.tag || "internal") +
      " · " +
      tr(
        "Keeps up to 3 local log files (768 KB total), including previous launches.",
      ) +
      (prefs.diagnostics.available
        ? ""
        : " " + tr("Local diagnostics are unavailable."));
    renderDiagnosticUpload(prefs.diagnostics.upload || { enabled: false });
  }
  if (prefs.platform === "win32") {
    $("chooseSetup").hidden = true;
    $("localShortcuts").hidden = true;
    for (const option of $("provider").options)
      option.hidden = !prefs.windowsProviders.includes(option.value);
    $("provider").querySelector("optgroup").hidden = true;
    $("voiceHost").querySelector('[value="apple"]').hidden = true;
    $("visionHost").querySelector('[value="ollama"]').hidden = true;
  }
  if (["darwin", "win32"].includes(prefs.platform)) {
    const zh = uiLanguage.startsWith("zh");
    $("provider").querySelector('[value="deepseek"]').textContent = zh
      ? "Pilot · 自选视觉与语音"
      : "Pilot · Vision & voice";
    document.querySelector('label[for="provider"]').textContent = zh
      ? "连接方式"
      : "Connection";
  }
  $("provider").value =
    preferredProvider && prefs.windowsProviders?.includes(preferredProvider)
      ? preferredProvider
      : prefs.provider;
  $("localVoice").checked = !!prefs.localVoice;
  $("realtimeSpeech").checked = !!prefs.realtimeSpeech;
  $("speechModel").replaceChildren();
  for (const [group, label] of [
    ["transcription", "Transcription"],
    ["realtime", "GPT Realtime"],
  ]) {
    const section = document.createElement("optgroup");
    section.label = tr(label);
    for (const name of prefs.speechModels[group])
      section.append(new Option(name, name));
    $("speechModel").append(section);
  }
  $("speechModel").value = prefs.speechModel;
  $("speakReplies").checked = prefs.speakReplies === true;
  loadLanguages();
  $("preferences").value = prefs.preferences;
  $("slow").checked = prefs.slow;
  $("pilotPanel").hidden =
    !["darwin", "win32"].includes(prefs.platform) ||
    !(
      ["OpenAI", "Custom gateway"].includes(prefs.visionProvider) ||
      prefs.provider === "deepseek"
    );
  const gateway = prefs.visionProvider !== "OpenAI";
  const [officialTitle, gatewayTitle] =
    $("pilotPanel").querySelectorAll("summary span");
  officialTitle.hidden = gateway;
  gatewayTitle.hidden = !gateway;
  for (const key of ["Effort", "Tier"])
    $("pilot" + key).closest("label").hidden = gateway;
  for (const key of ["Effort", "Tier", "Speed", "Minutes", "Tokens"]) {
    $("pilot" + key).value = prefs.pilot[key.toLowerCase()];
  }
  const ms = (n) => (n === undefined ? "—" : Math.round(n) + " ms");
  $("pilotStats").textContent =
    prefs.performance
      .map(
        ({
          key,
          count,
          p50,
          p95,
          actions,
          tokens,
          partial,
          warm,
          voice,
          last: r,
          lastVoice: v,
        }) =>
          [
            key + " · " + count + tr(" turns"),
            "P50 " + ms(p50) + " · P95 " + ms(p95),
            tr("Actions per turn ") +
              (actions / count).toFixed(1) +
              tr(" · Total ") +
              tokens +
              " tokens",
            tr("Last turn ") +
              r.transport +
              " · " +
              r.source +
              " · " +
              Math.round(r.bytes / 1024) +
              " KB",
            tr("Startup ") +
              ms(r.startup) +
              tr(" · Client wait ") +
              ms(r.clientWait),
            tr("Capture ") +
              ms(r.capture) +
              tr(" · Frame age ") +
              ms(r.age) +
              tr(" · Encode ") +
              ms(r.encode),
            tr("Connect ") +
              ms(r.connect) +
              tr(" · Write ") +
              ms(r.write) +
              tr(" · First output ") +
              ms(r.first),
            ...(v
              ? [
                  tr("Speech ") +
                    ms(v.speechMs) +
                    tr(" · Final transcript ") +
                    ms(v.finalMs),
                  tr("Onset ") +
                    ms(v.onsetMs) +
                    tr(" · First caption ") +
                    ms(v.firstCaptionMs),
                  tr("Endpoint ") +
                    ms(v.endpointMs) +
                    tr(" · Merge ") +
                    ms(v.mergeMs),
                  tr("Segments ") +
                    v.segments +
                    tr(" · Reconnects ") +
                    v.reconnects,
                  tr("Speech to submit ") +
                    ms(v.totalMs) +
                    tr(" · Frame offset ") +
                    ms(v.onsetFrameMs),
                  tr("Last word to result ") + ms(v.afterSpeechMs),
                ]
              : []),
            ...(r.streamed
              ? [
                  tr("First action ") +
                    ms(r.firstAction) +
                    tr(" · Streamed ") +
                    r.streamed,
                ]
              : []),
            tr("Action ready ") +
              ms(r.actionReady) +
              tr(" · Request ") +
              ms(r.response),
            tr("Execution ") +
              ms(r.execution) +
              tr(" · Turn ") +
              ms(r.total) +
              tr(" · Elapsed ") +
              ms(r.task),
            tr("Input ") +
              r.input +
              tr(" · Cached ") +
              r.cached +
              tr(" · Output ") +
              r.output,
            ...(voice
              ? [
                  tr(
                    "Partial speculate {partial}/{voice} · Prefill warm {warm}/{voice}",
                    { partial, voice, warm },
                  ),
                ]
              : []),
            ...(r.cost === undefined
              ? []
              : [
                  tr("Estimated standard cost $") +
                    r.cost.toFixed(5) +
                    tr(" (excludes cache write surcharges)"),
                ]),
          ].join("\n"),
      )
      .join("\n\n") || tr("Complete a vision task to see statistics.");
  $("autoListen").checked = prefs.autoListen;
  $("micRow").hidden = permissionsOnly;
  tabs(permissionsOnly ? "Permissions" : "Connection");
  resizeBar();
  if (permissionsOnly) {
    $("title").textContent = tr("Desktop permissions");
    $("subtitle").textContent = "AnyDive";
    $("settingsTabs").hidden =
      $("settingsActions").hidden =
      $("voiceOptions").hidden =
        true;
    return;
  }
  await loadProvider(false, first || reconnect);
}
$("back").onclick = closeSettings;
$("gear").onclick = () => openSettings();
async function save(listen) {
  if (
    page === "Guide" ||
    $("settingsActions").hidden ||
    checking ||
    $("save").disabled
  )
    return;
  const id = selected();
  const cred = prefs.credentials[id];
  const directKeyMatches =
    !pilotProfile() || visionHost() !== "direct" || directKeyMatchesBase();
  if (pilotProfile() && visionHost() === "direct") {
    try {
      normalizeBaseUrl($("visionBase").value);
    } catch (error) {
      tabs("Connection");
      warning(tr(error.message));
      $("visionBase").focus();
      return;
    }
  }
  if (
    id !== "custom" &&
    !remove &&
    (!pilotProfile() || visionHost() === "direct") &&
    cred &&
    !(cred.env && directKeyMatches) &&
    (!(id === "deepseek" ? cred.available : cred.saved) || !directKeyMatches) &&
    !(macPilot() && pilotAccountsUI.has("vision")) &&
    !$("key").value.trim()
  ) {
    tabs("Connection");
    warning(
      tr("Enter your {provider} API key or choose another connection.", {
        provider: names[id],
      }),
    );
    $("key").focus();
    return;
  }
  if (id === "custom") {
    updateCustomRoot();
    if (!customRoot) {
      tabs("Connection");
      $("baseUrl").focus();
      warning(
        $("baseUrl").value.trim()
          ? $("baseHint").textContent
          : tr("Enter the API base URL."),
      );
      return;
    }
  }
  if (!modelId()) {
    tabs("Connection");
    warning(tr("Choose a model first."));
    return;
  }
  if (
    prefs.platform !== "win32" &&
    first &&
    page !== "Permissions" &&
    id !== "deepseek"
  ) {
    tabs("Permissions");
    return;
  }
  if (pilotProfile() && !remove) {
    const needKey =
      (macPilot()
        ? gatewaySelected() && !pilotAccountsUI.has("voice")
        : needsGateway() && !prefs.gatewayVoiceReady) &&
      !$("gatewaySpeechKey").value.trim();
    const needOfficial =
      !appleSpeech() &&
      !customSpeech() &&
      realtimeSpeech() &&
      !gatewaySelected() &&
      !pilotAccountsUI.has("voice") &&
      !$("deepseekSpeechKey").value.trim();
    if (needKey || needOfficial) {
      tabs("Connection");
      warning(
        needKey
          ? uiLanguage.startsWith("zh")
            ? "请输入 OhMyGPT 网关密钥。"
            : "Enter your OhMyGPT API key."
          : tr("Add an OpenAI API key in Settings first."),
      );
      $(needKey ? "gatewaySpeechKey" : "deepseekSpeechKey").focus();
      return;
    }
  }
  const start = listen && canSpeak() && (!remove || !!$("key").value.trim());
  if (start) {
    await checkAccess(["input", "screen", "mic"]);
    if ($("settings").hidden || !$("setupError").hidden) return;
  }
  try {
    $("save").disabled = true;
    if (pilotProfile() && !remove && !(await probeThinking())) return;
    prefs = await anydive.invoke("save", {
      provider: id,
      model: modelId(),
      baseUrl:
        id === "custom"
          ? customRoot
          : pilotProfile() && visionHost() === "direct"
            ? $("visionBase").value.trim()
            : undefined,
      requireKey: !pilotProfile() || visionHost() === "direct",
      interfaceLanguage: $("interfaceLanguage").value,
      language: $("language").value,
      speed: $("speed").value,
      localVoice: chatWhisper(),
      realtimeSpeech: realtimeSpeech(),
      ...(pilotProfile() && {
        modelTimeouts: selectedModelTimeouts(),
        pilotVision: visionSelection(),
        rememberVision: $("visionRemember").checked,
        rememberVoice: $("voiceRemember").checked,
        gatewayLine: $("gatewayLine").value,
        earlyVoice: $("earlyVoice").checked,
        appleSpeech: appleSpeech(),
        appleOnline: $("appleOnline").checked,
        appleLocale: appleSpeech() ? $("voiceChoice").value : prefs.appleLocale,
        speechRate: Number($("speechRate").value),
        speechVoice: $("speechVoice").value,
        experimentalSpeech: experimentalSettings(),
        pilotKey: isOtherVision() ? $("pilotKey").value.trim() : "",
        customPilotVoice: customSpeech() ? customSpeechSelection() : null,
        customPilotKey: customSpeech() ? $("customPilotKey").value.trim() : "",
      }),
      deepseekGateway: useGatewayTask(),
      gatewayTaskModel: useGatewayTask() ? $("visionChoice").value : undefined,
      gatewaySpeechKey: (macPilot() ? gatewaySelected() : needsGateway())
        ? $("gatewaySpeechKey").value.trim()
        : "",
      deepseekSpeechKey:
        pilotProfile() &&
        realtimeSpeech() &&
        !gatewaySelected() &&
        !customSpeech() &&
        !appleSpeech()
          ? $("deepseekSpeechKey").value.trim()
          : "",
      speechModel: pilotProfile()
        ? appleSpeech()
          ? prefs.deepseekSpeechModel
          : $("voiceChoice").value || prefs.deepseekSpeechModel
        : $("speechModel").value,
      speakReplies: $(pilotProfile() ? "pilotSpeak" : "speakReplies").checked,
      inkDuration: Number($("inkDuration").value),
      key:
        cred && (!pilotProfile() || visionHost() === "direct")
          ? $("key").value.trim()
          : "",
      remove,
      preferences: $("preferences").value,
      pilot: {
        effort: $("pilotEffort").value,
        tier: $("pilotTier").value,
        speed: $("pilotSpeed").value,
        minutes: Number($("pilotMinutes").value),
        tokens: Number($("pilotTokens").value),
      },
      slow: $("slow").checked,
      shareControls: !$("controlOptions").hidden && $("shareControls").checked,
      autoListen: canSpeak() && $("autoListen").checked && (!first || start),
    });
    if (uiLanguage !== prefs.locale) setUiLanguage(prefs.locale);
    applyLanguage(prefs);
    closeSettings();
    displayModel(id, prefs.models[id]);
    if (start) await beginVoice();
    else if (id === "chatgpt") anydive.send("warm");
  } catch (e) {
    tabs("Connection");
    warning(tr(message(e)));
  } finally {
    buttons();
  }
}
$("settings").onsubmit = (e) => {
  e.preventDefault();
  save(first);
};
$("secondary").onclick = () =>
  first &&
  (page === "Permissions" || prefs.platform === "win32" || pilotProfile()) &&
  canSpeak()
    ? save(false)
    : closeSettings();
anydive
  .invoke("settings")
  .then(async (saved) => {
    prefs = saved;
    setUiLanguage(saved.locale);
    applyLanguage(saved);
    if (saved.startupAccess) {
      displayModel(saved.provider, saved.models[saved.provider]);
      await desktopPermissions(true, saved);
      return;
    }
    if (!saved.onboarded) {
      await openSettings(saved);
      return;
    }
    displayModel(saved.provider, saved.models[saved.provider]);
    if (saved.autoListen) await beginVoice(true);
    else if (saved.provider === "chatgpt") anydive.send("warm");
  })
  .catch(fail);

$("pointerMode").onchange = async () => {
  const select = $("pointerMode");
  select.disabled = true;
  try {
    await anydive.invoke("pointerMode", select.value);
    prefs.pointerMode = select.value;
  } catch (e) {
    select.value = prefs.pointerMode;
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};
$("groundRoutes").onchange = async () => {
  const select = $("groundRoutes");
  select.disabled = true;
  try {
    await anydive.invoke("groundRoutes", select.value);
    prefs.groundRoutes = select.value;
  } catch (e) {
    select.value = prefs.groundRoutes || "refine";
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};
$("observationResolution").onchange = async () => {
  const select = $("observationResolution");
  select.disabled = true;
  try {
    prefs.observationResolution = await anydive.invoke(
      "observationResolution",
      select.value === "auto" ? "auto" : Number(select.value),
    );
  } catch (error) {
    select.value = String(prefs.observationResolution || "auto");
    warning(message(error));
  } finally {
    select.disabled = false;
  }
};
$("voicePlanMode").onchange = async () => {
  const select = $("voicePlanMode");
  select.disabled = true;
  try {
    prefs.voicePlanMode = await anydive.invoke("voicePlanMode", select.value);
  } catch (e) {
    select.value = prefs.voicePlanMode || "both";
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};
$("browserDom").onchange = async () => {
  const checkbox = $("browserDom");
  checkbox.disabled = true;
  try {
    prefs.browserDom = await anydive.invoke("browserDom", checkbox.checked);
  } catch (error) {
    checkbox.checked = prefs.browserDom === true;
    warning(message(error));
  } finally {
    checkbox.disabled = false;
  }
};
$("interfaceLanguage").onchange = async () => {
  const select = $("interfaceLanguage");
  select.disabled = true;
  try {
    await anydive.invoke("interfaceLanguage", select.value);
    prefs.locale = select.value;
    setUiLanguage(select.value);
    applyLanguage(prefs);
  } catch (e) {
    select.value = prefs.locale;
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};

async function diagnosticAction(action) {
  $("exportDiagnostics").disabled = $("openDiagnostics").disabled = true;
  try {
    const result = await anydive.invoke("diagnostics", action);
    $("diagnosticsStatus").textContent = result.cancelled
      ? ""
      : tr(
          action === "export"
            ? "Diagnostic log exported. You can send this file for debugging."
            : "Log folder opened.",
        );
  } catch {
    $("diagnosticsStatus").textContent = tr(
      "Could not access diagnostic logs. Check the folder permissions and try again.",
    );
  } finally {
    $("exportDiagnostics").disabled = $("openDiagnostics").disabled = false;
  }
}
$("exportDiagnostics").onclick = () => diagnosticAction("export");
$("openDiagnostics").onclick = () => diagnosticAction("open");

let diagnosticUploadState = { enabled: false };
function renderDiagnosticUpload(state) {
  // IPC replies and pushed events can arrive out of order, especially while
  // macOS is opening the browser. An older snapshot must not erase the code.
  if (
    Number.isSafeInteger(state.revision) &&
    state.revision < (diagnosticUploadState.revision || 0)
  )
    return;
  const previousCode = diagnosticUploadState.code;
  diagnosticUploadState = state;
  if (prefs?.diagnostics) prefs.diagnostics.upload = state;
  $("diagnosticsUploadPanel").hidden = !state.enabled;
  if (!state.enabled) return;
  $("diagnosticsRepository").textContent = state.repository;
  const phases = {
    disconnected: "Automatic upload is off. Connect GitHub to enable it.",
    authorizing:
      "Enter the one-time code below on GitHub to complete authorization.",
    checking: "Checking access to the private log repository…",
    ready: "Automatic upload is on. New logs sync in the background.",
    uploading: "Uploading sanitized logs…",
    paused: "Uploads paused. Local logs are still recorded.",
    retry: "Logs are queued. Automatic upload will retry.",
    "storage-error":
      "Could not prepare or save the diagnostic upload. Export the diagnostic log for inspection.",
  };
  const problems = {
    "private-required":
      "Upload stopped: the destination is not the expected private repository.",
    "access-denied":
      "This GitHub account cannot write to the private log repository. Ask the repository owner for access.",
    "auth-required":
      "GitHub authorization is missing or expired. Connect again.",
    "auth-start":
      "GitHub sign-in could not start. No authorization was completed. Try connecting again.",
    "auth-code-timeout":
      "GitHub did not issue a one-time code within 45 seconds. Check the network or system proxy, then try connecting again.",
    "auth-incomplete":
      "GitHub sign-in ended before completion. Connect again and finish authorization in the browser.",
    "auth-expired":
      "The GitHub one-time code expired. Connect again to get a new code.",
    "auth-denied":
      "GitHub authorization was declined. Connect again when you want to enable uploads.",
    "helper-start":
      "macOS could not start the GitHub authorization helper. Reinstall the internal test build in Applications.",
    "proxy-unsupported":
      "The system proxy could not be used for GitHub sign-in. Use an HTTP, HTTPS or SOCKS5 proxy and try again.",
    "secure-storage":
      "GitHub could not store authorization in Keychain. Plaintext credentials were removed; connect again after unlocking Keychain.",
    "helper-missing":
      "The GitHub authorization helper is missing. Reinstall the internal test build.",
    "storage-permission":
      "The log folder is not writable. Check this app's folder permissions before retrying.",
    "storage-full":
      "Not enough disk space to prepare the upload. Free some space and retry; existing local logs are kept.",
    "report-too-large":
      "The diagnostic snapshot exceeds the upload size limit. This is not a folder-permission error. Export the diagnostic log for inspection.",
    "invalid-report":
      "The diagnostic snapshot could not be validated. Nothing was uploaded. Export the diagnostic log for inspection.",
    "storage-error":
      "Could not prepare or save the diagnostic upload. Export the diagnostic log for inspection.",
    network:
      "Could not reach GitHub. Check the network or system proxy, then connect again. Already connected uploads retry automatically.",
    timeout: "GitHub did not respond in time. Try connecting again.",
    response: "GitHub returned an unexpected response. Try connecting again.",
  };
  $("diagnosticsUploadStatus").textContent = tr(
    problems[state.problem] ||
      (state.phase === "authorizing" && !state.code
        ? "Getting a one-time code. Your browser will open when it is ready…"
        : phases[state.phase]) ||
      phases.disconnected,
  );
  $("diagnosticsUploadDetail").textContent =
    tr("Pending reports") +
    ": " +
    (state.pending || 0) +
    " · " +
    tr("Last upload") +
    ": " +
    (state.lastUpload
      ? new Date(state.lastUpload).toLocaleString()
      : tr("Not yet uploaded")) +
    " · " +
    tr("Latest uploaded log time") +
    ": " +
    (state.lastReportTime
      ? new Date(state.lastReportTime).toLocaleString()
      : tr("Not yet uploaded"));
  const manualMessages = {
    uploading: "Uploading latest logs; waiting for any active upload…",
    succeeded: "Latest logs uploaded. Automatic upload settings are unchanged.",
    failed: "Latest-log upload failed. Logs are kept locally; try again.",
  };
  $("diagnosticsManualStatus").textContent = state.manualState
    ? tr(manualMessages[state.manualState] || "") +
      (state.manualState === "failed" && problems[state.problem]
        ? " " + tr(problems[state.problem])
        : "")
    : "";
  $("uploadDiagnosticsNow").hidden = !state.connected;
  $("uploadDiagnosticsNow").disabled = state.manualState === "uploading";
  const authorizing = ["authorizing", "checking"].includes(state.phase);
  const needsAuthorization = state.phase === "authorizing" && !!state.code;
  $("diagnosticsAuthLink").hidden = !needsAuthorization;
  $("diagnosticsBrowserStatus").textContent =
    state.browser === "failed" && needsAuthorization
      ? tr(
          "The browser could not be opened. Copy the address below into your browser and enter the one-time code above.",
        )
      : "";
  $("diagnosticsAuthCodePanel").hidden = state.phase !== "authorizing";
  $("diagnosticsAuthCode").value = state.code || "";
  $("diagnosticsAuthCode").placeholder = tr("Getting code…");
  $("connectDiagnostics").hidden =
    authorizing ||
    (state.connected === true &&
      !["auth-required", "secure-storage"].includes(state.problem));
  $("browserDiagnostics").hidden = !needsAuthorization;
  $("browserDiagnostics").textContent = tr("Copy code and open GitHub");
  $("pauseDiagnostics").hidden = !state.connected;
  $("pauseDiagnostics").textContent = tr(
    state.paused ? "Resume uploads" : "Pause uploads",
  );
  $("disconnectDiagnostics").hidden =
    !state.connected && !authorizing && !state.problem;
  $("disconnectDiagnostics").textContent = tr(
    authorizing ? "Cancel" : "Disconnect",
  );
  if (!$("settings").hidden) resizeBar();
  if (
    state.code &&
    state.code !== previousCode &&
    page === "Options" &&
    !$("settings").hidden
  )
    $("diagnosticsAuthCodePanel").scrollIntoView({ block: "nearest" });
}
async function refreshDiagnosticUpload() {
  if (!diagnosticUploadState.enabled) return;
  try {
    renderDiagnosticUpload(
      await anydive.invoke("diagnostics", "upload-status"),
    );
  } catch {}
}
async function uploadDiagnosticAction(action) {
  const buttons =
    action === "now"
      ? ["uploadDiagnosticsNow"]
      : [
          "connectDiagnostics",
          "browserDiagnostics",
          "pauseDiagnostics",
          "uploadDiagnosticsNow",
          "disconnectDiagnostics",
        ];
  for (const id of buttons) $(id).disabled = true;
  try {
    renderDiagnosticUpload(
      await anydive.invoke("diagnostics", "upload-" + action),
    );
  } catch {
    $("diagnosticsUploadStatus").textContent = tr(
      "Could not change diagnostic upload settings. Try again.",
    );
  } finally {
    for (const id of buttons) $(id).disabled = false;
  }
}
$("connectDiagnostics").onclick = () => uploadDiagnosticAction("connect");
$("uploadDiagnosticsNow").onclick = () => uploadDiagnosticAction("now");
$("diagnosticsAuthCode").onclick = () => $("diagnosticsAuthCode").select();
$("browserDiagnostics").onclick = () => uploadDiagnosticAction("browser");
$("pauseDiagnostics").onclick = () =>
  uploadDiagnosticAction(diagnosticUploadState.paused ? "resume" : "pause");
$("disconnectDiagnostics").onclick = () => uploadDiagnosticAction("disconnect");

function showMode(preview) {
  if (prefs?.platform === "win32") return;
  $("dryRun").checked = preview;
  $("modeBadge").textContent = tr(preview ? "Preview" : "Control");
  $("modeBadge").classList.toggle("control", !preview);
}
$("modeBadge").onclick = async () => {
  await openSettings();
  tabs("Options");
  $("dryRun").focus();
};
$("dryRun").onchange = async () => {
  const toggle = $("dryRun");
  toggle.disabled = true;
  try {
    await anydive.invoke("dryRun", toggle.checked);
    prefs.dryRun = toggle.checked;
  } catch (e) {
    warning(message(e));
  } finally {
    showMode(prefs.dryRun);
    toggle.disabled = false;
  }
};
