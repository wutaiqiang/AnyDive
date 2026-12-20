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
    "DeepSeek receives typed requests. Vision also sends main display images during tasks, including previews. No audio. Saved keys are encrypted using your system key store.",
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
  saving = false;
const tested = new Set();
const selected = () => $("provider").value;
const modelId = () =>
  $("model").hidden ? $("modelList").value : $("model").value.trim();
const systemSpeech = () =>
  voiceInput($("voiceInput").value, prefs?.platform) !== "provider";
const chatWhisper = () =>
  !systemSpeech() && selected() === "chatgpt" && $("localVoice").checked;
const cloudAvailable = () =>
  !systemSpeech() &&
  selected() === "custom" &&
  !!realtimeCredential(prefs?.platform, customRoot, prefs?.credentials.api);
const realtimeSpeech = () => cloudAvailable() && $("realtimeSpeech").checked;
const usesWhisper = () =>
  !systemSpeech() &&
  (chatWhisper() ||
    (!realtimeSpeech() &&
      ["studio", "ollama", "vercel", "custom"].includes(selected())));
const languageEntry = () =>
  prefs.languages.find(({ id }) => id === $("language").value);
const speechBlocked = () => usesWhisper() && languageEntry()?.whisper === false;
const canSpeak = () =>
  !systemSpeech() &&
  (realtimeSpeech() ||
    (selected() !== "deepseek" &&
      !speechBlocked() &&
      (chatWhisper()
        ? localSpeech && choices.some((m) => m.id === modelId())
        : choices.some((m) => m.id === modelId() && m.audio) ||
          selected() === "api" ||
          (["ollama", "vercel", "custom"].includes(selected()) &&
            localSpeech))));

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
  $("activeModel").title = $("activeModel").textContent =
    (provider === "custom" && prefs.customBaseUrl === openAIBase
      ? "OpenAI"
      : tr(names[provider])) +
    " · " +
    (id || tr("Automatic model"));
}
function buttons() {
  const next = first && page !== "Permissions";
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
    saving ||
    (!choices.length &&
      ["chatgpt", "openrouter", "vercel", "studio", "minicpm"].includes(
        selected(),
      ));
  $("secondary").disabled = checking || saving;
}
function tabs(name) {
  page = name;
  $("guidePage").hidden = name !== "Guide";
  $("settingsTabs").hidden = $("settingsActions").hidden = name === "Guide";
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
  $("settings").scrollTop = 0;
  warning();
  buttons();
  if (page === "Permissions") refreshPermissions();
}
for (const tab of ["Connection", "Permissions", "Options"])
  $("tab" + tab).onclick = () => {
    if (tab === "Permissions" && (first || keyDraftChanged()))
      return save(false, true);
    tabs(tab);
  };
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
function chosenKey() {
  return prefs.credentials[selected()]?.profiles?.find(
    (entry) => entry.id === $("keyProfile").value,
  );
}
function keyDraftChanged() {
  const cred = prefs.credentials[selected()];
  return (
    !!cred &&
    (!!$("key").value.trim() ||
      remove ||
      $("keyProfile").value !== cred.active ||
      $("keyName").value.trim() !== (chosenKey()?.name || ""))
  );
}
function loadKeyProfiles(preferred) {
  const cred = prefs.credentials[selected()];
  const profiles = (cred?.profiles || []).filter(
    (entry) => selected() !== "custom" || entry.baseUrl === customRoot,
  );
  $("keyProfile").replaceChildren(
    ...profiles.map((entry) => new Option(tr(entry.name), entry.id)),
    new Option(tr("Add a new key…"), ""),
  );
  const id = preferred ?? cred?.active;
  $("keyProfile").value = profiles.some((entry) => entry.id === id) ? id : "";
  $("keyName").value = chosenKey()?.name || "";
  refreshKeyFields();
}
function refreshKeyFields() {
  const id = selected(),
    cred = prefs.credentials[id];
  if (!cred) return;
  const fromEnv =
    id === "custom"
      ? customRoot && customRoot === cred.envBaseUrl && "ANYDIVE_CUSTOM_API_KEY"
      : cred.env;
  $("keyProfile").disabled = !!fromEnv;
  $("keyName").disabled = !!fromEnv || remove;
  $("key").disabled = !!fromEnv || remove || (id === "custom" && !customRoot);
  $("key").placeholder = fromEnv
    ? tr("Using {variable}", { variable: fromEnv })
    : remove
      ? tr("Key will be removed on save")
      : chosenKey()
        ? tr("Saved in your key store")
        : id === "custom"
          ? tr("Leave blank if no key is required")
          : tr("Paste an API key");
  $("remove").hidden = !chosenKey() || remove || !!fromEnv;
  $("keyProfileHint").textContent = fromEnv
    ? tr(
        "The environment key is active. Relaunch without that variable to switch saved keys.",
      )
    : tr(
        "Choose a key or add another for this model. Changes apply when saved.",
      );
}
$("keyProfile").onchange = () => {
  remove = false;
  $("key").value = "";
  $("keyName").value = chosenKey()?.name || "";
  refreshKeyFields();
  warning();
};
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
  const rootChanged = customRoot !== root;
  if (rootChanged) {
    $("key").value = "";
    remove = false;
  }
  customRoot = root;
  if (rootChanged) loadKeyProfiles();
  const changed = !!prefs.customBaseUrl && root !== prefs.customBaseUrl;
  if (changed && root)
    hint = tr(
      "Keys stay bound to their saved URL. Choose or add a key for this URL; automatic listening is off.",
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
  refreshKeyFields();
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
$("speechModel").onchange = speechHint;
let voiceShortcutDrafts = {};
let inputMethodReviewDrafts = {};
const voiceShortcutId = () =>
  $("voiceInput").value === "macos"
    ? "macos"
    : inputMethod($("inputMethod").value);
function loadVoiceShortcut() {
  $("voiceShortcut").value = voiceShortcutDrafts[voiceShortcutId()] || "";
  const method = inputMethod($("inputMethod").value);
  $("inputMethodReview").checked = inputMethodReview(
    method,
    inputMethodReviewDrafts,
  );
  $("inputMethodReview").disabled = ["typeless", "openless"].includes(method);
}
$("inputMethodReview").onchange = () => {
  inputMethodReviewDrafts[inputMethod($("inputMethod").value)] =
    $("inputMethodReview").checked;
  refreshVoice();
};
$("voiceShortcut").oninput = () => {
  voiceShortcutDrafts[voiceShortcutId()] = $("voiceShortcut").value.trim();
};
$("voiceInput").onchange = () => {
  loadVoiceShortcut();
  if (systemSpeech()) $("autoListen").checked = false;
  if (selected() === "chatgpt") return checkChatSpeech().finally(buttons);
  refreshVoice();
  buttons();
};
$("inputMethod").onchange = () => {
  loadVoiceShortcut();
  refreshVoice();
};
function refreshVoice() {
  const external = systemSpeech();
  const native = $("voiceInput").value === "macos";
  const openless = $("voiceInput").value === "openless";
  $("voiceShortcutRow").hidden = !external || native || openless;
  $("macSpeechRow").hidden = !native;
  $("openlessRow").hidden = !openless;
  $("inputMethodRow").hidden = $("voiceInput").value !== "input-method";
  $("inputMethodSwitchRow").hidden =
    prefs?.platform !== "darwin" ||
    !["wechat", "sogou", "iflytek", "baidu"].includes($("inputMethod").value);
  $("inputMethodDetail").textContent = tr(
    ["typeless", "openless"].includes($("inputMethod").value)
      ? "Use {method} to insert text into the command field. Pasted results appear in captions for review; press Send to run. For OpenLess streaming captions and continuous listening, choose OpenLess streaming speech above."
      : $("inputMethodReview").checked
        ? "Start {method} voice input in the command field. Captions follow its text; press Send after reviewing. Start voice again for another instruction."
        : "Choose {method} and configure its voice shortcut below. On macOS, automatic switching uses enabled keyboard input sources. Captions follow the input method; committed text sends after a 1.2-second pause. Start voice again for another instruction.",
    { method: tr(inputMethodName($("inputMethod").value)) },
  );
  $("voiceInputDetail").textContent = tr(
    openless
      ? "Live captions and continuous listening through OpenLess on this computer. AnyDive detects sentence endings, submits completed results and keeps listening while tasks run."
      : native
        ? "Live captions, automatic sentence submission and interruption while tasks run. Uses Apple Speech with microphone and speech recognition permissions; no separate voice API key."
        : external
          ? "The mic button pauses the task and listens to input method text. Composing text appears as captions; committed text sends automatically. Editing or changing focus pauses submission. Audio is handled by your input method."
          : "Use the voice service configured for this connection.",
  );
  $("chatVoice").hidden = external || selected() !== "chatgpt";
  if (selected() === "chatgpt") $("localPanel").hidden = !chatWhisper();
  if (selected() === "vercel") $("localPanel").hidden = external;
  $("micRow").hidden = external && !native && !openless;
  $("cloudVoice").hidden = !cloudAvailable();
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
    $("localPanel").hidden = external || realtimeSpeech();
    $("notice").textContent = realtimeSpeech()
      ? uiLanguage.startsWith("zh")
        ? "边说边显示字幕，整句识别后再执行。文字和按需获取的截图发送至 OpenAI。"
        : "Captions are provisional. Only final speech triggers a command. Text and on-demand screenshots go to OpenAI."
      : tr(descriptions.custom);
    if (prefs.platform === "win32")
      $("notice").textContent = tr(
        !official && realtimeSpeech()
          ? "OpenAI transcribes speech. Your gateway receives the transcript and screenshots."
          : "Tasks send screenshots to the selected provider, including previews.",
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
    (selected() === "deepseek" ||
      (selected() === "custom" && customRoot === openAIBase))
      ? tr("Text + optional vision")
      : live
        ? tr("Live audio + video")
        : canSpeak()
          ? tr("Voice + screen")
          : tr("Text + screen");
  if (external) {
    if (["chatgpt", "custom", "vercel"].includes(selected()))
      $("localPanel").hidden = true;
    $("notice").textContent = tr(
      "Dictated text is sent like a typed command. Tasks may send screenshots to the selected provider. System or input method speech may use its own online service.",
    );
    $("capability").textContent = tr(
      native
        ? "Streaming speech + live captions"
        : "Input method + live captions",
    );
  }
  $("voiceOptions").hidden = external || realtimeSpeech() || !canSpeak();
  $("micDetail").textContent =
    canSpeak() || native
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
  menu.hidden = manual;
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
    id === "deepseek" || id === "minicpm" || prefs.hypr;
  if (!refresh)
    $("shareControls").checked = prefs.provider === id && !!prefs.shareControls;
  $("getKey").hidden = !cred || !!cred.env || id === "custom";
  if (!refresh) {
    remove = false;
    $("key").value = "";
    $("autoListen").disabled = false;
    if (id === "custom") {
      $("baseUrl").value = prefs.customBaseUrl || cred.envBaseUrl;
      updateCustomRoot();
    }
    loadKeyProfiles();
  }
  warning();
  $("customBase").hidden = id !== "custom";
  $("api").hidden = !cred;
  $("plan").hidden = id !== "chatgpt";
  $("chatVoice").hidden = id !== "chatgpt";
  $("localPanel").hidden = !localProviders.includes(id) && !usesWhisper();
  localSpeech = false;
  $("notice").textContent = tr(
    id === "deepseek" && prefs.platform === "win32"
      ? "Desktop tasks include screenshots. No audio. Saved keys are encrypted using your system key store."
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
    if (prefs.platform === "win32" && id === "custom" && realtimeSpeech())
      return;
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
  refreshKeyFields();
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
  $("screenDetail").textContent = tr(
    p.screenDetail || "Read your screen to locate controls.",
  );
  for (const name of ["input", "screen", "mic"]) {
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
    if (name === "mic" && prefs.platform === "win32")
      await anydive.invoke("permissions", name);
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
for (const name of ["input", "screen", "mic"])
  $(name + "Perm").onclick = () => checkAccess([name]);
$("desktopPerm").onclick = () => checkAccess(["desktop"]);
$("refreshAccess").onclick = () => checkAccess([]);
$("checkAll").onclick = () =>
  checkAccess(
    systemSpeech() ? ["input", "screen"] : ["input", "screen", "mic"],
  );
window.addEventListener("focus", () => {
  if (page === "Permissions" && !$("settings").hidden && !checking) {
    tested.clear();
    refreshPermissions();
  }
});
function closeSettings() {
  generation++;
  $("settings").hidden = true;
  $("permissionReminder").hidden = true;
  $("command").hidden = false;
  $("identity").hidden = !prefs?.onboarded;
  $("key").value = "";
  resizeBar();
  input.focus();
}
async function desktopPermissions(request = false, saved) {
  if (checking) return;
  if ($("settings").hidden) await openSettings(saved, false, true);
  else if (keyDraftChanged() || (first && modelId())) {
    await save(false, true);
    if (page !== "Permissions" || !$("setupError").hidden) return;
  } else if (page !== "Permissions") tabs("Permissions");
  if (request) await checkAccess(["desktop"]);
}
async function openSettings(saved, reconnect = false, permissionsOnly = false) {
  anydive.send("stop");
  prefs = saved || (await anydive.invoke("settings"));
  tested.clear();
  first = !prefs.onboarded;
  $("connectionSaved").hidden = !(
    first && prefs.credentials[prefs.provider]?.saved
  );
  $("title").textContent = first
    ? tr("Welcome to AnyDive")
    : tr("AnyDive settings");
  $("subtitle").textContent = first
    ? tr("Choose a connection, then check access.")
    : tr("Manage your connection and desktop access.");
  $("command").hidden = $("identity").hidden = true;
  $("settings").hidden = false;
  $("shortcut").textContent = prefs.shortcut;
  showMode(prefs.dryRun);
  $("interfaceLanguage").value = prefs.locale;
  $("pointerMode").value = prefs.pointerMode;
  $("appVersion").textContent = "AnyDive " + prefs.version;
  $("provider").value = prefs.provider;
  $("voiceInput").querySelector('[value="macos"]').hidden =
    prefs.platform !== "darwin";
  $("voiceInput").value = voiceInput(prefs.voiceInput, prefs.platform);
  $("macSpeechOnline").checked = prefs.macSpeechOnline === true;
  $("openlessAddress").value =
    prefs.openlessAddress || "https://127.0.0.1:8443";
  $("openlessFingerprint").value = prefs.openlessFingerprint || "";
  $("openlessPin").value = "";
  $("openlessForget").checked = false;
  $("openlessPairState").textContent = tr(
    prefs.openlessPaired
      ? "Pairing code saved securely. Leave blank to keep it."
      : "Enter the pairing code shown in OpenLess.",
  );
  $("inputMethod").value = inputMethod(prefs.inputMethod);
  $("inputMethod").querySelector('[value="windows"]').hidden =
    prefs.platform !== "win32";
  if (prefs.platform !== "win32" && $("inputMethod").value === "windows")
    $("inputMethod").value = "system";
  $("inputMethodSwitch").checked = prefs.inputMethodSwitch !== false;
  inputMethodReviewDrafts = { ...prefs.inputMethodReviews };
  voiceShortcutDrafts = { ...prefs.voiceShortcuts };
  loadVoiceShortcut();
  $("voiceHotkey").value = prefs.voiceHotkey ?? "ctrl+alt+space";
  $("voiceHotkeyState").textContent = prefs.voiceHotkeyError
    ? tr(prefs.voiceHotkeyError)
    : "";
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
    !["OpenAI", "Custom gateway"].includes(prefs.visionProvider);
  const gateway = prefs.visionProvider === "Custom gateway";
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
      .map(({ key, count, p50, p95, actions, tokens, last: r, lastVoice: v }) =>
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
async function save(listen, permissionsOnly = false) {
  if (
    page === "Guide" ||
    $("settingsActions").hidden ||
    checking ||
    saving ||
    $("save").disabled
  )
    return;
  const id = selected();
  const cred = prefs.credentials[id];
  if (
    id !== "custom" &&
    cred &&
    !cred.env &&
    !chosenKey() &&
    !remove &&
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
  const checkpoint = permissionsOnly || (first && page !== "Permissions");
  const start =
    !checkpoint && listen && canSpeak() && (!remove || !!$("key").value.trim());
  try {
    saving = true;
    $("save").disabled = true;
    const values = {
      provider: id,
      model: modelId(),
      baseUrl: id === "custom" ? customRoot : undefined,
      interfaceLanguage: $("interfaceLanguage").value,
      language: $("language").value,
      speed: $("speed").value,
      localVoice: $("localVoice").checked,
      voiceInput: $("voiceInput").value,
      macSpeechOnline: $("macSpeechOnline").checked,
      openlessAddress: $("openlessAddress").value,
      openlessFingerprint: $("openlessFingerprint").value,
      openlessPin: $("openlessPin").value,
      openlessForget: $("openlessForget").checked,
      inputMethod: $("inputMethod").value,
      inputMethodSwitch: $("inputMethodSwitch").checked,
      inputMethodReviews: inputMethodReviewDrafts,
      voiceShortcuts: voiceShortcutDrafts,
      voiceHotkey: $("voiceHotkey").value.trim(),
      realtimeSpeech: $("realtimeSpeech").checked,
      speechModel: $("speechModel").value,
      speakReplies: $("speakReplies").checked,
      key: cred ? $("key").value.trim() : "",
      keyId: cred ? $("keyProfile").value : undefined,
      keyName: cred ? $("keyName").value : undefined,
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
    };
    // Save the encrypted connection before any OS prompt can require a restart.
    // Keep onboarding incomplete and auto-listening off until permission checks
    // finish; a restart then reopens setup with the connection already saved.
    prefs = await anydive.invoke("save", {
      ...values,
      pendingSetup: checkpoint || start,
    });
    values.key = "";
    $("key").value = "";
    remove = false;
    voiceShortcutDrafts = { ...prefs.voiceShortcuts };
    $("openlessPin").value = "";
    $("openlessForget").checked = false;
    $("openlessPairState").textContent = tr(
      prefs.openlessPaired
        ? "Pairing code saved securely. Leave blank to keep it."
        : "Enter the pairing code shown in OpenLess.",
    );
    loadVoiceShortcut();
    loadKeyProfiles();
    values.keyId = prefs.credentials[id]?.active;
    values.keyName = prefs.credentials[id]?.profiles.find(
      (entry) => entry.id === values.keyId,
    )?.name;
    if (checkpoint) {
      $("connectionSaved").hidden = false;
      tabs("Permissions");
      return;
    }
    if (start) {
      await checkAccess(["input", "screen", "mic"]);
      if ($("settings").hidden || !$("setupError").hidden) return;
      prefs = await anydive.invoke("save", {
        ...values,
        key: "",
        remove: false,
        pendingSetup: false,
      });
    }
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
    saving = false;
    buttons();
  }
}
$("settings").onsubmit = (e) => {
  e.preventDefault();
  save(first);
};
$("secondary").onclick = () =>
  first && page === "Permissions" && canSpeak() ? save(false) : closeSettings();
async function showPermissionReminder() {
  $("permissionReminder").hidden = false;
  resizeBar();
  await anydive.invoke("permissionReminderSeen");
  prefs.permissionReminder = false;
}
$("permissionReminderDismiss").onclick = () => {
  $("permissionReminder").hidden = true;
  resizeBar();
};
$("permissionReminderOpen").onclick = async () => {
  try {
    if (keyDraftChanged()) {
      await save(false, true);
      if (page !== "Permissions" || !$("setupError").hidden) return;
    } else tabs("Permissions");
    $("permissionReminder").hidden = true;
    await checkAccess(["desktop"]);
  } catch (e) {
    warning(message(e));
  }
};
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
    if (!saved.onboarded || saved.permissionReminder) {
      await openSettings(saved);
      if (saved.permissionReminder) await showPermissionReminder();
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
$("interfaceLanguage").onchange = async () => {
  const select = $("interfaceLanguage");
  select.disabled = true;
  try {
    await anydive.invoke("interfaceLanguage", select.value);
    prefs.locale = select.value;
    setUiLanguage(select.value);
    applyLanguage(prefs);
    const commandLanguage = $("language").value;
    loadLanguages();
    $("language").value = commandLanguage;
    refreshVoice();
    buttons();
    if (page === "Permissions") await refreshPermissions();
  } catch (e) {
    select.value = prefs.locale;
    warning(message(e));
  } finally {
    select.disabled = false;
  }
};

function showMode(preview) {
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
