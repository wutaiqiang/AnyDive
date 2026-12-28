const $ = (id) => document.getElementById(id);
const input = $("prompt");
const defaultPrompt = input.placeholder;
let commandDone;
function applyLanguage(settings) {
  $("windowHandle").title = tr("Drag to move AnyDive");
  $("windowHandle").setAttribute("aria-label", $("windowHandle").title);
  document.documentElement.classList.toggle(
    "mac",
    settings.platform === "darwin",
  );
  if (settings.platform === "darwin") CommandToolbar.mount($("command"), tr);
  $("panelCollapse").title = tr(
    "Minimize to AnyDive orb · Click to toggle voice, double-click to expand",
  );
  $("panelCollapse").querySelector("span").textContent = tr("Collapse");
  $("panelCollapse").setAttribute("aria-label", $("panelCollapse").title);
  document.documentElement.classList.toggle(
    "internal",
    settings.modelDebug === true || settings.build?.channel === "internal",
  );
  $("caseRecordingPanel").hidden = !(
    settings.platform === "darwin" &&
    settings.build?.channel === "internal" &&
    settings.build?.caseRecording === true
  );
  if (!$("caseRecordingPanel").hidden) void discoverRecordings();
  showMode(settings.dryRun);
  if (settings.platform === "win32") {
    windowsBar.init();
    $("pilotInputNotice").textContent = tr(
      "Screen capture runs during tasks. Keyboard and mouse actions run automatically. Sending and deleting can happen without a confirmation prompt. Press Esc to pause or open the command bar to add instructions.",
    );
  }
  const entry = settings.languages.find((l) => l.id === settings.language);
  commandDone = entry?.status?.done;
  input.lang = $("orbPrompt").lang = $("answer").lang = entry?.id || "";
  $("orbPrompt").placeholder = tr(defaultPrompt);
  input.placeholder =
    entry?.examples && entry.id !== "en"
      ? "“" + entry.examples[0] + "”"
      : tr(defaultPrompt);
  barWidth = Number(settings.barWidth) || 0;
  refresh();
  if (settings.call?.active) void applyCall(settings.call);
  resizeBar();
}
// Independent of voice/display capture: resetting ASR or switching calls must
// not stop the evidence recording halfway through a case.
let caseRecorder, caseRecordTimer;
let recoveryVersion = 0;
async function discoverRecordings() {
  const version = ++recoveryVersion;
  try {
    const entries = await anydive.invoke("caseRecording", {
      action: "discover",
    });
    if (version !== recoveryVersion) return;
    $("caseRecoveryList").replaceChildren();
    $("caseRecovery").hidden = !entries.length;
    for (const entry of entries) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = `${entry.name} · ${(entry.bytes / 1024 / 1024).toFixed(1)} MB · 恢复`;
      button.title = "保留原始 partial 文件；不会上传或删除";
      button.onclick = async () => {
        button.disabled = true;
        $("caseRecoveryState").textContent = "正在恢复数据…";
        try {
          const result = await anydive.invoke("caseRecording", {
            action: "recover",
            id: entry.id,
          });
          $("caseRecoveryState").textContent = result.warning;
          $("caseRecoveryReveal").hidden = false;
        } catch (error) {
          $("caseRecoveryState").textContent = error.message;
          button.disabled = false;
        }
        resizeBar();
      };
      $("caseRecoveryList").append(button);
    }
    resizeBar();
  } catch (error) {
    $("caseRecoveryState").textContent = error.message;
  }
}
$("caseRecoveryReveal").onclick = () =>
  void anydive
    .invoke("caseRecording", { action: "revealRecovered" })
    .catch(fail);
function caseRecordingState(value) {
  $("caseRecordProfile").disabled = !["idle", "saved", "failed"].includes(
    value.phase,
  );
  const active = ["preparing", "recording", "stopping", "saving"].includes(
    value.phase,
  );
  $("caseRecord").setAttribute("aria-pressed", String(active));
  $("caseRecord").textContent = active ? "■ 停止录制" : "● 录制 case";
  $("caseRecord").disabled = ["stopping", "saving"].includes(value.phase);
  clearInterval(caseRecordTimer);
  const warning =
    value.systemAudioState === "waiting"
      ? " · 系统声等待信号"
      : value.systemAudio === false
        ? " · 未捕获系统声，请检查系统音频权限或原生组件"
        : "";
  const quality =
    value.width && value.height ? ` · ${value.width}×${value.height}` : "";
  const assistant = value.assistantAudio === true ? " · Andy 音轨已接入" : "";
  const microphone = value.microphone === false ? " · 未捕获麦克风" : "";
  const render = () => {
    const seconds = Math.max(
      0,
      Math.floor((Date.now() - (value.startedAt || Date.now())) / 1000),
    );
    $("caseRecordState").textContent =
      value.phase === "recording"
        ? `录制中 ${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}${quality}${assistant}${warning}${microphone}`
        : value.phase === "saved"
          ? `已保存 ${value.mime?.includes("mp4") ? "MP4" : "WebM"} · ${value.file}${quality}${assistant}${warning}${microphone}`
          : value.error ||
            {
              preparing: "准备屏幕与音频权限…",
              stopping: "取消准备…",
              saving: "正在保存视频…",
            }[value.phase] ||
            "仅本机 · 最长 15 分钟";
  };
  render();
  if (value.phase === "recording") caseRecordTimer = setInterval(render, 1000);
  $("caseRecordReveal").hidden = value.phase !== "saved";
  if (value.phase === "failed") void discoverRecordings();
  resizeBar();
}
function demoRecorder() {
  return (caseRecorder ??= new AnyDiveCaseRecorder.Recorder({
    invoke: (name, args) => anydive.invoke(name, args),
    mediaDevices: navigator.mediaDevices,
    MediaRecorder,
    AudioContext,
    MediaStream,
    state: caseRecordingState,
    subscribeAssistant: (listener) => voicePlayback.subscribeOutput(listener),
  }));
}
$("caseRecord").onclick = () => {
  if ($("caseRecordingPanel").hidden) return;
  const recording = demoRecorder();
  if (["preparing", "recording"].includes(recording.phase))
    void recording.stop();
  else void recording.start({ profile: $("caseRecordProfile").value });
};
$("caseRecordReveal").onclick = () =>
  void anydive.invoke("caseRecording", { action: "reveal" }).catch(fail);
let voice = false,
  busy = false,
  stream,
  context,
  recorder,
  display,
  opening,
  callOn = false,
  cameraOn = false,
  callOthers = false,
  callAssist = false,
  callGesture = false,
  callGestureState = null,
  callGestureTimer = 0,
  callPeople = [],
  callActiveSpeaker = "",
  callRenameId = "",
  callPeopleKey = "",
  callArt = null,
  callArtKey = "",
  callArtFadeTimer = 0,
  cameraStream = null,
  cameraOpening = null,
  cameraTimer = 0,
  cameraVersion = 0,
  callWidth = 478,
  immersive = false,
  panelPinned = false,
  version = 0;
const video = document.createElement("video");
video.muted = true;
const cameraCanvas = document.createElement("canvas");
const pipCanvas = document.createElement("canvas");
let cameraMirrored = false;
let cameraPip = { open: false, epoch: 0 },
  pipSequence = 0,
  cameraEpoch = 0;
const panel = document.querySelector("main");
const MIN_INPUT_WIDTH = 120;
let barWidth = 0,
  barHeight = 0,
  callHeight = 0,
  settingsWidth = 0,
  settingsHeight = 0;
// The command row can never shrink below its visible controls plus a usable
// text field. Measure the rendered controls instead of a fixed window width;
// macOS adds toolbar buttons over time and a constant silently ate the input.
function minimumWidth() {
  // macOS has a scrollable toolbar: its natural width is NOT a window minimum.
  if ($("commandTools")?.id === "commandTools") return 360;
  const command = $("command");
  if (!command || typeof command.getBoundingClientRect !== "function") return 0;
  const style = getComputedStyle(panel);
  const box =
    (parseFloat(style.borderLeftWidth) || 0) +
    (parseFloat(style.borderRightWidth) || 0) +
    (parseFloat(style.marginLeft) || 0) +
    (parseFloat(style.marginRight) || 0);
  const rowStyle = getComputedStyle(command);
  let row =
    (parseFloat(rowStyle.paddingLeft) || 0) +
    (parseFloat(rowStyle.paddingRight) || 0);
  const visible = [...command.children].filter(
    (child) =>
      !child.hidden &&
      (child.id === "entry" ||
        (child.getBoundingClientRect?.().width || 0) > 0),
  );
  const gap = parseFloat(rowStyle.columnGap) || 0;
  if (visible.length > 1) row += gap * (visible.length - 1);
  for (const child of visible) {
    const childStyle = getComputedStyle(child);
    row +=
      (child.id === "entry"
        ? MIN_INPUT_WIDTH
        : child.getBoundingClientRect().width || 0) +
      (parseFloat(childStyle.marginLeft) || 0) +
      (parseFloat(childStyle.marginRight) || 0);
  }
  // scrollWidth is at least the current viewport width, not an intrinsic
  // minimum. Using it here ratchets the native minimum upwards after every
  // expansion and makes both the bar and the video impossible to shrink.
  const gutter = Math.max(
    0,
    (panel.offsetWidth || 0) -
      (panel.clientWidth || 0) -
      (parseFloat(style.borderLeftWidth) || 0) -
      (parseFloat(style.borderRightWidth) || 0),
  );
  return Math.ceil(row + box + gutter);
}
let lastResizeRequest = "";
function resizeBar() {
  const style = getComputedStyle(panel);
  const settings = !$("settings").hidden;
  const preferredHeight = settings
    ? settingsHeight
    : panel.dataset.callWidth
      ? callHeight || ($("callStage").hidden ? 320 : 560)
      : barHeight;
  panel.dataset.userHeight = !immersive && preferredHeight ? "true" : "";
  // Measure the wanted content height, not the viewport-clamped scrollport.
  // Otherwise opening settings from a compact bar can never grow the window.
  const contentHeight =
    settings || panel.dataset.callWidth
      ? panel.scrollHeight +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.borderBottomWidth)
      : panel.offsetHeight;
  const height =
    preferredHeight ||
    contentHeight +
      parseFloat(style.marginTop) +
      parseFloat(style.marginBottom);
  const request = [
    immersive ? OrbComposer.geometry.height : height,
    settings,
    immersive ? "orb" : panel.dataset.mode,
    panel.dataset.callWidth ? Number(panel.dataset.callWidth) : undefined,
    {
      min: settings ? 420 : minimumWidth(),
      preferred: settings ? settingsWidth : barWidth,
      ...(!immersive && preferredHeight > 0 && { manualHeight: true }),
    },
  ];
  const key = JSON.stringify(request);
  if (key === lastResizeRequest) return;
  lastResizeRequest = key;
  anydive.send("resize", ...request);
}
let barResizeFrame = 0;
const barResizeObserver = new ResizeObserver(() => {
  // Changing the sizing dataset inside ResizeObserver can itself resize the
  // children being observed. Coalesce into the next render frame instead of
  // producing an observer loop for every partial transcript.
  if (barResizeFrame) return;
  barResizeFrame = requestAnimationFrame(() => {
    barResizeFrame = 0;
    resizeBar();
  });
});
barResizeObserver.observe(panel);
// Content can change while the outer scrollport stays at its maximum size.
for (const child of panel.children) barResizeObserver.observe(child);

const voicePlayback = new VoicePlayback(
  (value) => anydive.send("narrationState", value),
  () => stream?.getAudioTracks()[0],
);
let narrating = false,
  waiting = false,
  activeQuestion;
function questionCard(data) {
  activeQuestion = data?.id;
  waiting = !!data;
  $("clarify").hidden = !waiting;
  $("clarifyOptions").replaceChildren();
  $("clarifyText").textContent = data?.question || "";
  if (data) {
    $("clarifyTitle").textContent = tr("Waiting for reply");
    $("clarifyHint").textContent = tr(
      voice ? "Reply by voice or type above" : "Type your reply above",
    );
    for (const option of data.options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = option;
      btn.onclick = () => {
        if (!waiting || activeQuestion !== data.id) return;
        for (const button of $("clarifyOptions").children)
          button.disabled = true;
        anydive.send("command", option, data.id);
      };
      $("clarifyOptions").append(btn);
    }
  }
  refresh();
}
let listeningMessage = false;
let voiceStartupLabel = "";
function syncResponse() {
  $("response").hidden =
    !$("answer").textContent ||
    (listeningMessage && voice && !$("identity").hidden);
}
let captionTranslateOn = false;
function showCaptionTranslate() {
  const button = $("captionTranslate");
  if (!button) return;
  button.hidden = prefs?.platform !== "darwin";
  if (button.hidden) return;
  button.setAttribute("aria-pressed", String(captionTranslateOn));
  button.setAttribute(
    "aria-label",
    tr(
      captionTranslateOn
        ? "Stop live caption translation"
        : "Start live caption translation",
    ),
  );
  button.title = tr(
    captionTranslateOn
      ? "Live caption translation on · Click to stop"
      : "Live caption translation",
  );
}
function showTranslation(data) {
  const panel = $("translation");
  if (!data) {
    panel.hidden = true;
    $("translationText").textContent = "";
    $("translationSource").textContent = "";
    return;
  }
  $("translationText").textContent = data.translation || "";
  $("translationSource").textContent = data.source || "";
  panel.hidden = !data.translation && !data.source;
  panel.scrollTop = panel.scrollHeight;
}
$("captionTranslate").onclick = async () => {
  const button = $("captionTranslate");
  button.disabled = true;
  try {
    captionTranslateOn = await anydive.invoke(
      "captionTranslate",
      !captionTranslateOn,
    );
    if (!captionTranslateOn) showTranslation(null);
    showCaptionTranslate();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
    input.focus();
  }
};
function showReplyMode() {
  const button = $("replyAudio");
  button.hidden = !prefs?.replyControl;
  if (button.hidden) return;
  const on = prefs.speakReplies === true;
  button.setAttribute("aria-pressed", String(on));
  button.setAttribute("aria-label", tr("Spoken replies"));
  button.title = tr(
    on
      ? "Spoken replies on · Click to mute"
      : "Spoken replies off · Click to unmute",
  );
}
$("replyAudio").onclick = async () => {
  const button = $("replyAudio");
  button.disabled = true;
  try {
    const on = await anydive.invoke("replyAudio", !prefs.speakReplies);
    prefs.speakReplies = on;
    $("pilotSpeak").checked = $("speakReplies").checked = on;
    showReplyMode();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
function showTaskStatus() {
  const button = $("taskStatus");
  button.hidden = prefs?.platform !== "darwin";
  if (button.hidden) return;
  const on = prefs.showTaskStatus !== false;
  button.setAttribute("aria-pressed", String(on));
  button.setAttribute("aria-label", tr("Show task status in menu bar"));
  button.title = tr(
    on ? "Hide task status in menu bar" : "Show task status in menu bar",
  );
}
$("taskStatus").onclick = async () => {
  const button = $("taskStatus");
  button.disabled = true;
  try {
    prefs.showTaskStatus = await anydive.invoke(
      "taskStatus",
      !prefs.showTaskStatus,
    );
    showTaskStatus();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
function showCall() {
  const button = $("callButton");
  if (!button) return;
  button.hidden = prefs?.platform !== "darwin";
  if (button.hidden) return;
  button.setAttribute("aria-pressed", String(callOn));
  button.title = tr(callOn ? "End call" : "Call");
  button.setAttribute("aria-label", button.title);
  document.documentElement.classList.toggle("inCall", callOn);
  panel.dataset.callWidth = callOn ? String(callWidth) : "";
  $("gearLabel").hidden = !callOn;
  $("gearLabel").textContent = tr("Settings");
  $("callCollapse").querySelector("span").textContent = tr("Collapse");
  $("callCollapse").title = tr("Collapse to orb · Call and camera stay on");
  $("callCollapse").setAttribute("aria-label", $("callCollapse").title);
  // Move, do not duplicate: one preference and handler for each control.
  for (const id of [
    "replyAudio",
    "modeBadge",
    "gear",
    "pinPanel",
    "gameButton",
    "quit",
  ]) {
    const button = $(id),
      container = callOn
        ? $("callControls")
        : $("commandToolsScroll") || $("command");
    if (button.parentElement !== container)
      container.insertBefore(
        button,
        callOn
          ? $("callCollapse")
          : container === $("command")
            ? $("go")
            : null,
      );
  }
  showPanelPin();
  $("gameButtonLabel").hidden = !callOn;
  $("gameButtonLabel").textContent = tr("Switch to air control");
  $("gameButton").title = tr(
    callOn
      ? "End call and open air control setup · No input until enabled"
      : "Air control · Agree on a mapping first",
  );
  $("gameButton").setAttribute("aria-label", $("gameButton").title);
  const callPanel = $("callPanel");
  if (callOn) {
    callPanel.hidden = false;
    callPanel.classList.remove("closing");
  } else if (!callPanel.classList.contains("closing")) {
    callPanel.hidden = true;
  }
  const badge = $("callBadgeText");
  if (badge)
    badge.textContent =
      "Andy · " +
      (voiceStartupLabel ||
        tr(
          callAssist
            ? callOthers
              ? "Group assist"
              : "Call assist"
            : callOthers
              ? "Group call"
              : "Conversation",
        ));
  $("callStage").classList.toggle("mirrored", cameraMirrored);
  $("callMirror").setAttribute("aria-pressed", String(cameraMirrored));
  $("callMirror").title = tr(
    cameraMirrored
      ? "Mirror preview on · Click for camera orientation"
      : "Camera orientation · Click for mirrored preview",
  );
  $("callStage").classList.toggle("live", callOn && cameraOn && !!cameraStream);
  $("callStage").classList.toggle("voice", callOn && voice);
  $("callStage").classList.toggle("hasArt", callOn && !!callArt);
  $("callStage").classList.toggle("assist", callOn && callAssist);
  $("callStage").hidden = callOn && cameraPip.open;
  $("callPip").disabled = !callOn || !cameraOn;
  $("callPip").textContent = tr(
    cameraPip.open ? "Return camera to panel" : "Floating camera",
  );
  $("callPip").title = $("callPip").textContent;
  $("callPip").setAttribute("aria-pressed", String(cameraPip.open));
  $("callPipThrough").hidden = !cameraPip.open;
  $("callPipThrough").textContent = tr(
    cameraPip.passThrough ? "Move camera window" : "Camera click-through",
  );
  $("callPipThrough").setAttribute(
    "aria-pressed",
    String(!!cameraPip.passThrough),
  );
  if (!callOn || !cameraOn) showLocationHint(null);
  updateCallArtButton();
  renderCallGesture();
  renderCallParticipants();
  if (!callOn) return;
  const camera = $("callCamera");
  camera.setAttribute("aria-pressed", String(cameraOn));
  camera.title = tr(cameraOn ? "Turn camera off" : "Turn camera on");
  camera.setAttribute("aria-label", camera.title);
  const voiceButton = $("callVoice");
  voiceButton.querySelector("span").textContent = tr("Voice input");
  voiceButton.setAttribute("aria-pressed", String(voice));
  voiceButton.title =
    voiceStartupLabel || tr(voice ? "Turn voice off" : "Turn voice on");
  voiceButton.setAttribute("aria-busy", String(!!voiceStartupLabel));
  voiceButton.setAttribute("aria-label", voiceButton.title);
  const othersButton = $("callOthers");
  othersButton.setAttribute("aria-pressed", String(callOthers));
  othersButton.title = tr(
    callOthers
      ? "Group chat on · Only the owner can control the computer"
      : "Owner-only chat · Click to allow guests to chat",
  );
  othersButton.setAttribute("aria-label", othersButton.title);
  const assistButton = $("callAssist");
  const assistLabel = assistButton.querySelector("span");
  assistLabel.replaceChildren(document.createTextNode(tr("Live screen")));
  const assistState = document.createElement("small");
  assistState.textContent = tr(callAssist ? "Enabled" : "Disabled");
  assistLabel.append(assistState);
  assistButton.setAttribute("aria-pressed", String(callAssist));
  assistButton.title = tr(
    callAssist
      ? "Live screen is on · Click to turn off"
      : "Live screen is off · Click to turn on",
  );
  assistButton.setAttribute("aria-label", assistButton.title);
  const statusText = $("callStatusText");
  if (statusText) {
    statusText.textContent = narrating
      ? tr("Speaking")
      : voice
        ? tr("Listening")
        : tr("Voice off");
    $("callStatus").classList.toggle("muted", !voice);
  }
  if (!voice) $("callWave").style.setProperty("--level", "0");
}
const gestureMarks = {
  one: "1",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  ok: "OK",
  thumbUp: "👍",
  thumbDown: "👎",
  pointLeft: "←",
  pointRight: "→",
  fist: "✊",
};
function renderCallGesture() {
  const box = $("callGestureState");
  if (!box) return;
  const state = callGestureState;
  const visible =
    callOn &&
    (callGesture || state?.armed || !!state?.gesture || !!state?.answered);
  box.hidden = !visible;
  if (!visible) {
    box.classList.remove("armed");
    return;
  }
  box.classList.toggle("armed", !!state?.armed);
  let text = "";
  if (state?.answered) {
    text = tr("Gesture answer: {answer}", { answer: state.answered });
  } else if (state?.gesture && gestureMarks[state.gesture]) {
    text = tr("Gesture") + " · " + gestureMarks[state.gesture];
  } else if (state?.armed) {
    text = tr("Show 1–3 fingers");
  } else {
    text = tr("Gesture ready");
  }
  $("callGestureText").textContent = text;
}
function setCallGestureState(data) {
  callGestureState = data || null;
  renderCallGesture();
  if (data?.answered) {
    clearTimeout(callGestureTimer);
    callGestureTimer = setTimeout(() => {
      if (callGestureState?.answered === data.answered) {
        callGestureState = { ...callGestureState, answered: "" };
        renderCallGesture();
      }
    }, 1800);
  }
}
function updateCallArtButton() {
  const button = $("callArtToggle");
  if (!button) return;
  const current = callArt?.shape || null;
  const next =
    current === "tree" ? "heart" : current === "heart" ? null : "tree";
  const label = button.querySelector("span");
  const title = tr(
    next === "tree"
      ? "Draw Christmas tree"
      : next === "heart"
        ? "Draw heart"
        : "Clear drawing",
  );
  button.title = title;
  button.setAttribute("aria-label", title);
  button.setAttribute("aria-pressed", String(!!callArt));
  if (label)
    label.textContent = tr(
      current === "tree"
        ? "Tree"
        : current === "heart"
          ? "Heart"
          : current === "text"
            ? "Name"
            : "Art",
    );
}
function setCallArt(value, { immediate = false } = {}) {
  const source =
    typeof value === "string"
      ? { shape: value }
      : value && typeof value === "object"
        ? value
        : null;
  const next =
    source &&
    ["tree", "heart", "text"].includes(source.shape) &&
    (source.shape !== "text" || source.text)
      ? {
          shape: source.shape,
          ...(source.text && { text: String(source.text) }),
        }
      : null;
  const key = next ? next.shape + "\0" + (next.text || "") : "";
  const layer = $("callArt");
  const current = layer?.querySelector(".festiveArt") || null;
  if (key === callArtKey && (!current || next)) {
    if (layer && next) layer.hidden = false;
    updateCallArtButton();
    return;
  }
  clearTimeout(callArtFadeTimer);
  callArtFadeTimer = 0;
  callArt = next;
  callArtKey = key;
  if (layer) {
    if (!next) {
      if (current && !immediate) {
        current.classList.add("leaving");
        callArtFadeTimer = setTimeout(() => {
          if (!callArt) {
            layer.replaceChildren();
            layer.hidden = true;
          }
        }, 460);
      } else {
        layer.replaceChildren();
        layer.hidden = true;
      }
    } else {
      layer.replaceChildren();
      layer.hidden = false;
      const node = window.AnyDiveFestiveArt?.createElement(next.shape, {
        compact: true,
        text: next.text,
      });
      if (node) layer.append(node);
    }
  }
  $("callStage")?.classList.toggle("hasArt", !!next);
  updateCallArtButton();
}
function renderCallParticipants(force = false) {
  const panel = $("callParticipants");
  if (!panel) return;
  const key = callOn
    ? callActiveSpeaker + "|" + JSON.stringify(callPeople)
    : "off";
  if (!force && key === callPeopleKey) return;
  callPeopleKey = key;
  panel.hidden = !callOn || !callPeople.length;
  if (panel.hidden) {
    panel.replaceChildren();
    return;
  }
  panel.replaceChildren(
    ...callPeople.map((person) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className =
        "callPerson" + (person.id === callActiveSpeaker ? " active" : "");
      chip.dataset.id = person.id || "";
      chip.textContent =
        person.name || (person.role === "owner" ? tr("Owner") : tr("Guest"));
      chip.title = tr("Rename {name}", { name: chip.textContent });
      chip.onclick = () => openCallRename(person);
      return chip;
    }),
  );
}
function openCallRename(person) {
  if (!person) return;
  callRenameId = person.id || "";
  $("callRenameInput").value =
    person.name || (person.role === "owner" ? tr("Owner") : tr("Guest"));
  $("callRename").hidden = false;
  $("callRenameInput").focus();
  $("callRenameInput").select();
}
$("callRename").onsubmit = async (event) => {
  event.preventDefault();
  const input = $("callRenameInput");
  const name = input.value.trim();
  if (!name || !callRenameId) return;
  const id = callRenameId;
  try {
    await anydive.invoke("call", { speaker: id, name });
    $("callRename").hidden = true;
    callRenameId = "";
    input.value = "";
  } catch (error) {
    fail(error);
  }
};
$("callRenameCancel").onclick = () => {
  callRenameId = "";
  $("callRename").hidden = true;
};
const cameraSampler = new CameraSampler.Sampler({
  encode: () => {
    const video = $("cameraVideo");
    if (!cameraOn || !video || video.readyState < 2) return null;
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, 1280 / Math.max(w, h));
    const width = Math.max(1, Math.round(w * scale));
    const height = Math.max(1, Math.round(h * scale));
    if (cameraCanvas.width !== width) cameraCanvas.width = width;
    if (cameraCanvas.height !== height) cameraCanvas.height = height;
    const context = cameraCanvas.getContext("2d");
    if (!context) return null;
    context.drawImage(video, 0, 0, width, height);
    return CameraSampler.jpeg(cameraCanvas);
  },
  // Acknowledged by capture admission, NOT by a model reply. ASR, TTS and the
  // desktop lane never wait for this transport slot or own its cancellation.
  send: (frame) => anydive.invoke("cameraFrame", frame),
});
function startCameraFrames() {
  cameraSampler.start(cameraEpoch);
  clearInterval(cameraTimer);
  cameraTimer = 0;
  if (!cameraPip.open) return;
  // PiP presentation stays independently paced; it never drives VLM sampling.
  const send = () => {
    const video = $("cameraVideo");
    if (!cameraOn || !video || video.readyState < 2) return;
    const w = video.videoWidth,
      h = video.videoHeight;
    if (!w || !h) return;
    try {
      const ratio = Math.min(1, 640 / Math.max(w, h));
      const width = Math.max(1, Math.round(w * ratio));
      const height = Math.max(1, Math.round(h * ratio));
      if (pipCanvas.width !== width) pipCanvas.width = width;
      if (pipCanvas.height !== height) pipCanvas.height = height;
      const context = pipCanvas.getContext("2d");
      if (context) {
        context.drawImage(video, 0, 0, width, height);
        anydive.send("cameraPipFrame", {
          epoch: cameraPip.epoch,
          sequence: ++pipSequence,
          image: pipCanvas.toDataURL("image/jpeg", 0.72),
        });
      }
    } catch {}
  };
  send();
  cameraTimer = setInterval(send, 80);
}
$("callPip").onclick = async () => {
  try {
    await anydive.invoke("cameraPip", {
      action: cameraPip.open ? "close" : "open",
    });
  } catch (error) {
    fail(error);
  }
};
$("callPipThrough").onclick = async () => {
  try {
    await anydive.invoke("cameraPip", {
      action: "through",
      on: !cameraPip.passThrough,
    });
  } catch (error) {
    fail(error);
  }
};
function stopCameraStream() {
  liveLocationHint?.clear();
  cameraVersion++;
  cameraSampler.stop();
  clearInterval(cameraTimer);
  cameraTimer = 0;
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
  const video = $("cameraVideo");
  if (video) {
    try {
      video.pause();
    } catch {}
    video.srcObject = null;
  }
  cameraOn = false;
  showCall();
  refresh();
}
async function startCameraStream() {
  if (cameraStream || cameraOpening) return cameraOpening;
  cameraOn = true;
  showCall();
  refresh();
  const v = cameraVersion;
  cameraOpening = (async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      });
      if (v !== cameraVersion || !callOn) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      cameraStream = stream;
      const video = $("cameraVideo");
      video.srcObject = stream;
      await video.play().catch(() => {});
      if (v !== cameraVersion || !callOn) {
        stopCameraStream();
        return;
      }
      stream.getVideoTracks()[0].onended = () => {
        if (cameraStream === stream && callOn)
          void anydive.invoke("call", { camera: false }).catch(() => {});
      };
      startCameraFrames();
      showCall();
    } catch (error) {
      cameraStream = null;
      cameraOn = false;
      showCall();
      refresh();
      if (callOn)
        await anydive.invoke("call", { camera: false }).catch(() => {});
      fail(error);
    } finally {
      cameraOpening = null;
    }
  })();
  return cameraOpening;
}
async function applyCall(state) {
  cameraMirrored = state?.mirror === true;
  const active = state?.active === true;
  const camera = active && state?.camera === true;
  callOn = active;
  cameraEpoch = Number.isSafeInteger(state?.visualEpoch)
    ? state.visualEpoch
    : 0;
  callOthers = active && state?.others === true;
  callAssist = active && state?.assist === true;
  callGesture = active && state?.gesture === true;
  clearTimeout(callGestureTimer);
  callGestureTimer = 0;
  setCallGestureState(active ? state?.gestureState || null : null);
  if (!active) {
    setCallArt(null, { immediate: true });
    callPeople = [];
    callActiveSpeaker = "";
    callRenameId = "";
    callPeopleKey = "";
    callAssist = false;
    callGesture = false;
    $("callRename").hidden = true;
    // A resized video call must not leave the compact bar at video width.
    callWidth = 478;
    callHeight = 0;
    animateCallPanel(false);
    stopCameraStream();
    resizeBar();
    return;
  }
  setCallArt(active ? state?.art || null : null);
  animateCallPanel(true);
  showCall();
  refresh();
  if (camera && !cameraStream && !cameraOpening) await startCameraStream();
  else if (!camera && (cameraStream || cameraOpening)) stopCameraStream();
  if (cameraStream) cameraSampler.start(cameraEpoch);
  showCall();
  refresh();
  resizeBar();
}
let callCloseTimer = 0;
function animateCallPanel(open) {
  const panel = $("callPanel");
  if (!panel) return;
  clearTimeout(callCloseTimer);
  if (open) {
    panel.classList.remove("closing");
    panel.hidden = false;
    return;
  }
  if (panel.hidden) return;
  panel.classList.add("closing");
  callCloseTimer = setTimeout(() => {
    panel.classList.remove("closing");
    panel.hidden = true;
  }, 170);
}
$("callButton").onclick = async () => {
  const button = $("callButton");
  button.disabled = true;
  try {
    if (callOn) {
      animateCallPanel(false);
      await anydive.invoke("call", { active: false });
    } else {
      await anydive.invoke("call", { active: true, camera: true });
    }
  } catch (error) {
    if (callOn) $("callPanel").classList.remove("closing");
    fail(error);
  } finally {
    button.disabled = false;
    input.focus();
  }
};
$("callCamera").onclick = async () => {
  const button = $("callCamera");
  button.disabled = true;
  try {
    await anydive.invoke("call", { camera: !cameraOn });
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
$("callOthers").onclick = async () => {
  const button = $("callOthers");
  button.disabled = true;
  try {
    await anydive.invoke("call", { others: !callOthers });
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
    showCall();
    refresh();
  }
};
$("callAssist").onclick = async () => {
  const button = $("callAssist");
  button.disabled = true;
  try {
    await anydive.invoke("call", { assist: !callAssist });
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
    showCall();
    refresh();
  }
};
$("callMirror").onclick = async () => {
  const button = $("callMirror");
  button.disabled = true;
  try {
    await applyCall(await anydive.invoke("call", { mirror: !cameraMirrored }));
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
$("callVoice").onclick = async () => {
  const button = $("callVoice");
  button.disabled = true;
  try {
    if (voice) {
      stopVoiceCapture();
      await anydive.invoke("voiceStop");
    } else {
      try {
        await startVoice();
      } catch (error) {
        fail(error);
      }
    }
  } finally {
    button.disabled = false;
    showCall();
    refresh();
  }
};
function resizeCall(width) {
  callWidth = Math.max(398, Math.min(32768, Math.round(width)));
  panel.dataset.callWidth = callOn ? String(callWidth) : "";
  resizeBar();
}
$("callSmaller").onclick = () => resizeCall(callWidth - 100);
$("callLarger").onclick = () => resizeCall(callWidth + 100);
// Width/height preferences are isolated per mode. Settings must not leave a
// compact bar at settings height, nor may a video resize change the text bar.
function panelResizeMode() {
  return !$("settings").hidden ? "settings" : callOn ? "call" : "bar";
}
function setPanelSize({ mode, width, height }) {
  if (immersive || mode !== panelResizeMode()) return;
  if (Number.isFinite(width)) {
    const value = Math.max(
      mode === "settings" ? 420 : mode === "call" ? 398 : 360,
      Math.min(32768, Math.round(width)),
    );
    if (mode === "settings") settingsWidth = value;
    else if (mode === "call") {
      callWidth = value;
      panel.dataset.callWidth = String(value);
    } else barWidth = value;
  }
  if (Number.isFinite(height)) {
    const value = Math.max(
      mode === "settings" ? 240 : mode === "call" ? 220 : 62,
      Math.min(32768, Math.round(height)),
    );
    if (mode === "settings") settingsHeight = value;
    else if (mode === "call") callHeight = value;
    else barHeight = value;
  }
  resizeBar();
}
function persistPanelSize({ mode }) {
  if (mode === "bar" && panelResizeMode() === mode && barWidth)
    anydive.send("barWidth", barWidth);
}
function resetPanelSize() {
  const mode = panelResizeMode();
  if (mode === "settings") settingsWidth = settingsHeight = 0;
  else if (mode === "call") {
    callHeight = 0;
    callWidth = 478;
    panel.dataset.callWidth = String(callWidth);
  } else {
    barWidth = barHeight = 0;
    anydive.send("barWidth", 0);
  }
  resizeBar();
}
for (const [id, axes] of [
  ["barResize", "xy"],
  ["barResizeWidth", "x"],
  ["barResizeHeight", "y"],
  ["callResize", "xy"],
])
  WindowResize.bind($(id), {
    axes,
    size: () => ({
      mode: panelResizeMode(),
      width: window.innerWidth,
      height: window.innerHeight,
    }),
    resize: setPanelSize,
    end: persistPanelSize,
    reset: resetPanelSize,
  });
let orbVoicePending = false,
  orbActivation;
const orbVoiceMeter = OrbVoiceMeter.create($("orbVoiceMeter"));
document.addEventListener("visibilitychange", () =>
  orbVoiceMeter.setActive(immersive && voice && !document.hidden),
);
window.addEventListener("pagehide", () => orbVoiceMeter.disconnect());
function setImmersive(value, notify = true) {
  immersive = value === true && $("settings").hidden;
  if (!immersive) orbActivation?.cancel();
  if (notify) anydive.send("immersive", immersive);
  document.documentElement.classList.toggle("immersive", immersive);
  $("immersiveOrb").hidden = !immersive;
  $("orbPrompt").value = input.value;
  showOrbActivity();
  resizeBar();
}
function showOrbActivity() {
  // Project the existing task lifecycle, never microphone activity, camera
  // sampling or a timer. A question is waiting on the user, not model work.
  const orb = $("immersiveOrb");
  const working = busy === true && !waiting;
  orb.dataset.working = String(working);
  orb.dataset.voice = String(voice === true);
  orb.dataset.voicePending = String(orbVoicePending);
  orbVoiceMeter.setActive(immersive && voice === true && !document.hidden);
  orb.setAttribute("aria-busy", String(working));
  orb.setAttribute("aria-pressed", String(voice === true));
  orb.setAttribute("aria-disabled", String(orbVoicePending));
  const fieldHidden = !immersive || voice === true;
  if ($("orbCommand").hidden !== fieldHidden) {
    $("orbCommand").hidden = fieldHidden;
    // Hiding a focused composer must not leave a transparent native click
    // target. Keep its draft; never focus it automatically when voice stops.
    if (fieldHidden && document.activeElement === $("orbPrompt"))
      $("orbPrompt").blur();
    if (immersive) anydive.send("orbHitTest");
  }
  const state = waiting
    ? tr("Waiting for reply")
    : working
      ? tr("Working")
      : narrating
        ? tr("Speaking")
        : voice
          ? tr("Listening")
          : "";
  const action = tr(
    orbVoicePending
      ? "Switching voice input…"
      : voice
        ? "Live voice is on · Click to turn off"
        : "Live voice is off · Click to turn on",
  );
  orb.title = [state, action, tr("Double-click or Shift+Enter to expand")]
    .filter(Boolean)
    .join(" · ");
  orb.setAttribute("aria-label", orb.title);
}
function showPanelPin() {
  const button = $("pinPanel");
  button.hidden = prefs?.platform !== "darwin";
  button.setAttribute("aria-pressed", String(panelPinned));
  button.querySelector("span").textContent = tr(panelPinned ? "Pinned" : "Pin");
  button.title = tr(
    panelPinned
      ? "Pinned · Returns after actions without taking focus. Click to unpin"
      : "Pin input panel · Hides temporarily while operating",
  );
  button.setAttribute("aria-label", button.title);
}
$("pinPanel").onclick = async () => {
  const button = $("pinPanel");
  button.disabled = true;
  try {
    panelPinned = await anydive.invoke("pinPanel", !panelPinned);
    showPanelPin();
    resizeBar();
  } catch (error) {
    fail(error);
  } finally {
    button.disabled = false;
  }
};
let liveLocationHint;
function showLocationHint(value) {
  if (value && (!callOn || !cameraOn)) return;
  liveLocationHint ??= new AnyDiveLiveCameraHint.Overlay({
    document,
    svg: $("callLocationImage"),
    label: $("callLocationLabel"),
    source: () => $("cameraVideo"),
    marker: window.AnyDiveVisualHint,
    report: (value) => anydive.send("locationHintReceipt", value),
    visible: () => $("callLocation").getBoundingClientRect?.().width !== 0,
  });
  $("callLocation").hidden = false;
  $("callLocationLabel").textContent = tr(
    "Live marker · clears if tracking is lost",
  );
  liveLocationHint.show(value);
}
async function toggleOrbVoice() {
  if (!immersive || orbVoicePending) return;
  orbVoicePending = true;
  refresh();
  try {
    if (voice) {
      stopVoiceCapture();
      await anydive.invoke("voiceStop");
    } else await beginVoice();
  } catch (error) {
    fail(error);
  } finally {
    orbVoicePending = false;
    refresh();
  }
}
function expandOrb() {
  orbActivation?.cancel();
  setImmersive(false);
  input.focus();
}
orbActivation = OrbComposer.activation({
  single: toggleOrbVoice,
  double: expandOrb,
  interval: () => prefs?.doubleClickMs ?? 500,
  revision: () => `${version}:${voiceCaptureGeneration}:${voice}:${immersive}`,
});
WindowDrag.bind(
  $("immersiveOrb"),
  (phase) => {
    if (phase === "start") orbActivation.cancel();
    anydive.send("barDrag", phase);
  },
  (event) => orbActivation.click(event),
);
$("immersiveOrb").ondblclick = (event) => {
  event.preventDefault();
  orbActivation.double();
};
$("immersiveOrb").oncontextmenu = (event) => {
  event.preventDefault();
  expandOrb();
};
$("immersiveOrb").onkeydown = (event) => {
  if (event.key === "Enter" && event.shiftKey) {
    event.preventDefault();
    expandOrb();
  }
};
// A visible action button, not a logo whose click also starts a window drag.
// Keep it outside the scrolling toolbar so narrow/voice layouts cannot hide it.
$("panelCollapse").onclick = () => setImmersive(true);
WindowDrag.bind($("windowHandle"), (phase) => anydive.send("barDrag", phase));
// Frameless macOS panels do not get reliable native drag regions, so the
// command row and the video stage drive the native move themselves. Real
// controls keep their own pointer events.
const dragIgnore =
  "button, input, textarea, select, a, summary, label, [contenteditable], #commandTools";
for (const id of ["command", "callStage"])
  WindowDrag.bind($(id), (phase) => anydive.send("barDrag", phase), undefined, {
    ignore: dragIgnore,
  });
window.addEventListener("mousemove", () => {
  if (immersive) anydive.send("orbHitTest");
});
window.addEventListener("mouseleave", () => {
  if (immersive) anydive.send("orbHitTest");
});
$("callCollapse").onclick = () => setImmersive(true);
$("callEnd").onclick = async () => {
  try {
    animateCallPanel(false);
    await anydive.invoke("call", { active: false });
  } catch (error) {
    $("callPanel").classList.remove("closing");
    fail(error);
  }
};
function refresh() {
  showOrbActivity();
  globalThis.GameUI?.refresh();
  showCall();
  showTaskStatus();
  showReplyMode();
  showCaptionTranslate();
  const text = !!input.value.trim();
  const textOnly =
    (prefs?.provider === "deepseek" && !prefs.deepseekRealtime) ||
    (prefs?.platform === "win32" &&
      (prefs.provider === "vercel" ||
        (prefs.provider === "custom" && !prefs.replyControl)));
  const vision = $("vision");
  if (vision) {
    vision.hidden = callOn || !prefs?.visionProvider;
    vision.disabled = busy;
    vision.setAttribute("aria-pressed", String(!!prefs?.visionEnabled));
    vision.textContent = tr(
      prefs?.visionEnabled ? "Live screen · On" : "Live screen · Off",
    );
    vision.title = tr(
      prefs?.visionEnabled
        ? "Live screen is on · Click to turn off"
        : "Live screen is off · Click to turn on",
      { provider: prefs?.visionProvider },
    );
    vision.setAttribute("aria-label", vision.title);
  }
  $("go").disabled = (textOnly || callOn) && !text;
  $("go").classList.toggle("text", text || textOnly || callOn);
  $("go").classList.toggle("voice", voice);
  $("go").title =
    text || textOnly || callOn
      ? tr("Run command")
      : voice
        ? tr("End voice")
        : tr("Start voice");
  $("go").setAttribute("aria-label", $("go").title);
  $("stop").hidden = !busy && !voice;
  $("state").textContent = narrating
    ? tr("Speaking")
    : waiting
      ? tr("Waiting for reply")
      : voice
        ? prefs?.liveModels?.[prefs.provider] || prefs?.provider === "minicpm"
          ? tr("Sharing mic + screen")
          : tr("Listening")
        : busy
          ? tr("Working")
          : "";
  $("identity").classList.toggle("listening", voice);
  if (prefs?.platform === "win32") windowsBar.update();
  syncResponse();
}
function status(text) {
  listeningMessage = text === "Listening…" || text === tr("Listening…");
  $("answer").textContent =
    text === "Done"
      ? commandDone || tr(text)
      : text === "Listening…"
        ? tr(text)
        : text;
  syncResponse();
  if (prefs?.platform === "win32") windowsBar.status(text);
  $("answer").scrollTop = $("answer").scrollHeight;
}
function fail(e) {
  void anydive
    .invoke("diagnosticEvent", { errorKind: e?.name })
    .catch(() => {});
  status(
    tr(e.message.replace(/^Error invoking remote method '[^']+': Error: /, "")),
  );
}
window.addEventListener("error", (event) => {
  void anydive
    .invoke("diagnosticEvent", {
      errorKind: event.error?.name,
      file: event.filename?.split(/[\\/]/).pop(),
      line: event.lineno,
      column: event.colno,
    })
    .catch(() => {});
});
window.addEventListener("unhandledrejection", (event) => {
  void anydive
    .invoke("diagnosticEvent", { errorKind: event.reason?.name })
    .catch(() => {});
});
input.oninput = (event) => {
  refresh();
  if (
    $("settings").hidden &&
    input.value &&
    (input.value.length === 1 || input.value === event?.data)
  )
    anydive.send("warm");
};
$("dismiss").onclick = () => {
  status("");
  if (
    prefs?.platform === "win32" ||
    document.documentElement.classList.contains("internal")
  )
    traceView.clear();
};
function release() {
  version++;
  if (recorder?.state === "recording") recorder.stop();
  display?.getTracks().forEach((t) => t.stop());
  display = null;
  video.srcObject = null;
  frameCanvas.width = 0;
  opening = null;
}
function caption(data) {
  const history = $("spoken"),
    draft = $("draft"),
    panel = $("captions");
  if (!data) history.textContent = draft.textContent = "";
  else if (data.final) {
    history.textContent = (history.textContent + data.text + "\n").slice(-4000);
    draft.textContent = "";
  } else draft.textContent = data.text;
  panel.hidden = !history.textContent.trim() && !draft.textContent.trim();
  panel.scrollTop = panel.scrollHeight;
}
function reset() {
  stopMicRouteWatch?.();
  stopMicRouteWatch = null;
  orbVoiceMeter.disconnect();
  voicePlayback.close();
  narrating = false;
  $("speechError").hidden = true;
  questionCard(null);
  caption(null);
  showTranslation(null);
  captionTranslateOn = false;
  showCaptionTranslate();
  release();
  context?.close();
  context = null;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  voice = busy = false;
  refresh();
}
let voiceCaptureGeneration = 0;
let stopMicRouteWatch = null;
function stopVoiceCapture() {
  stopMicRouteWatch?.();
  stopMicRouteWatch = null;
  orbVoiceMeter.disconnect();
  voiceCaptureGeneration++;
  const microphone = stream;
  stream = null;
  voice = false;
  const audio = context;
  context = null;
  void audio?.close().catch(() => {});
  microphone?.getTracks().forEach((track) => track.stop());
  caption(null);
  showCall();
  refresh();
}
let voiceStartPending = null;
function startVoice(automatic) {
  if (
    voiceStartPending?.version === version &&
    voiceStartPending.generation === voiceCaptureGeneration
  )
    return voiceStartPending.promise;
  if (voice && stream) return Promise.resolve();
  const entry = { version, generation: voiceCaptureGeneration };
  voiceStartPending = entry;
  entry.promise = captureVoice(automatic)
    .catch(async (error) => {
      if (
        entry.version !== version ||
        entry.generation !== voiceCaptureGeneration
      )
        return;
      stopVoiceCapture();
      await anydive.invoke("voiceStop");
      throw error;
    })
    .finally(() => {
      if (voiceStartPending === entry) voiceStartPending = null;
    });
  entry.generation = voiceCaptureGeneration;
  return entry.promise;
}
async function captureVoice(automatic) {
  const v = version;
  const generation = ++voiceCaptureGeneration;
  const current = () => v === version && generation === voiceCaptureGeneration;
  const session = await anydive.invoke("voice", automatic);
  if (!current() || !session) return;
  voice = true;
  refresh();
  const mic = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
  });
  if (!current()) {
    mic.getTracks().forEach((t) => t.stop());
    return;
  }
  stream = mic;
  stream.getAudioTracks()[0].onended = () => {
    if (stream === mic) {
      anydive.send("microphoneRoute", {
        audioRouteEvent: "track-ended",
        inputReadyState: "ended",
        audioContextState: context?.state,
      });
      stopVoiceCapture();
      void anydive.invoke("voiceStop").catch(fail);
    }
  };
  context = new AudioContext({ sampleRate: session.rate || 24000 });
  await context.audioWorklet.addModule("audio.js");
  if (!current()) return;
  const processor = new AudioWorkletNode(context, "pcm");
  processor.port.onmessage = (e) => {
    if (voice && current()) anydive.send("audio", e.data);
  };
  const source = context.createMediaStreamSource(stream);
  source.connect(processor).connect(context.destination);
  orbVoiceMeter.attach(context, source);
  await context.resume();
  if (current()) {
    stopMicRouteWatch?.();
    stopMicRouteWatch = MicRoute.watch({
      devices: navigator.mediaDevices,
      track: mic.getAudioTracks()[0],
      context,
      report: (details) => {
        if (current()) anydive.send("microphoneRoute", details);
      },
    });
  }
  if (current() && session.capture) await capture();
}
function submitText(value) {
  if (!$("settings").hidden || !value.trim()) return false;
  anydive.send("command", value, activeQuestion);
  input.value = "";
  $("orbPrompt").value = "";
  refresh();
  return true;
}
OrbComposer.bind({
  form: $("orbCommand"),
  field: $("orbPrompt"),
  expanded: input,
  submit: submitText,
  refresh,
});
for (const [key, value] of Object.entries(OrbComposer.geometry))
  document.documentElement.style.setProperty(`--orb-${key}`, `${value}px`);
$("command").onsubmit = async (e) => {
  e.preventDefault();
  if (!$("settings").hidden) return;
  if (submitText(input.value)) return;
  else if (callOn) return;
  else if (voice) {
    stopVoiceCapture();
    await anydive.invoke("voiceStop");
  } else if (!$("go").disabled) await beginVoice();
};
async function beginVoice(automatic = false) {
  const requested = version;
  try {
    if (!prefs?.onboarded) {
      await openSettings();
      return;
    }
    await startVoice(automatic);
  } catch (e) {
    if (requested !== version) return;
    setTimeout(() => fail(e), 60);
  }
}
$("vision").onclick = async () => {
  const button = $("vision");
  button.disabled = true;
  try {
    Object.assign(prefs, await anydive.invoke("vision", !prefs.visionEnabled));
  } catch (e) {
    fail(e);
  } finally {
    refresh();
    input.focus();
  }
};
$("stop").onclick = () => anydive.send("stop");
$("quit").onclick = () => anydive.send("quit");
document.onkeydown = (e) => {
  if (e.isComposing) return;
  if (e.key === "Escape") {
    if (!$("settings").hidden) $("back").click();
    else anydive.send("hide");
  }
};
function capture() {
  if (opening) return opening;
  const v = version;
  opening = (async () => {
    const s = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 24 },
      audio: false,
    });
    if (v !== version) {
      s.getTracks().forEach((t) => t.stop());
      throw Error("Cancelled");
    }
    display = s;
    s.getVideoTracks()[0].onended = () => {
      if (s === display) anydive.send("stop");
    };
    video.srcObject = s;
    await video.play();
  })();
  return opening;
}
const frameCanvas = document.createElement("canvas");
async function media(kind, arg) {
  await capture();
  if (kind === "record") {
    const parts = [];
    const blob = await new Promise((resolve, reject) => {
      recorder = new MediaRecorder(display, { mimeType: "video/webm" });
      const current = recorder;
      current.ondataavailable = (e) => parts.push(e.data);
      current.onerror = () => reject(Error("Recording failed"));
      current.onstop = () => resolve(new Blob(parts));
      current.start();
      setTimeout(() => {
        if (current.state === "recording") current.stop();
      }, arg * 1000);
    });
    return blob.arrayBuffer();
  }
  const { videoWidth: w, videoHeight: h } = video;
  const c = kind === "crop" ? document.createElement("canvas") : frameCanvas;
  const r = kind === "crop" ? arg : { x: 0, y: 0, w: 1000, h: 1000 };
  const scale = kind === "crop" ? 1 : Math.min(1, 1440 / Math.max(w, h));
  const width = Math.max(1, Math.round(((w * r.w) / 1000) * scale));
  const height = Math.max(1, Math.round(((h * r.h) / 1000) * scale));
  if (c.width !== width) c.width = width;
  if (c.height !== height) c.height = height;
  c.getContext("2d").drawImage(
    video,
    (w * r.x) / 1000,
    (h * r.y) / 1000,
    (w * r.w) / 1000,
    (h * r.h) / 1000,
    0,
    0,
    c.width,
    c.height,
  );
  return kind === "crop" ? c.toDataURL() : c.toDataURL("image/jpeg", 0.78);
}
anydive.on("ui", async (name, data) => {
  if (name === "speechInstallProgress") {
    renderSpeechInstall(data);
    return;
  }
  switch (name) {
    case "effectRecovery":
      $("effectRecoveryList").replaceChildren();
      $("effectRecoveryPanel").hidden = !data?.length;
      for (const row of data || []) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = `${row.to} → ${row.from}${row.state === "unknown" ? " · 结果待核对，不能重试" : " · 恢复焦点"}`;
        button.disabled = !["available", "failed"].includes(row.state);
        button.onclick = async () => {
          button.disabled = true;
          try {
            await anydive.invoke("effectRecovery", {
              action: "recover",
              id: row.id,
            });
            $("effectRecoveryStatus").textContent = "已恢复并核验窗口焦点。";
          } catch (error) {
            $("effectRecoveryStatus").textContent = error.message;
          }
          resizeBar();
        };
        $("effectRecoveryList").append(button);
      }
      resizeBar();
      return;
    case "cameraPip":
      cameraPip = data || { open: false, epoch: 0 };
      if (cameraStream) startCameraFrames();
      showCall();
      refresh();
      return;
    case "caseRecordingStop":
      await caseRecorder?.stop();
      return;
    case "locationHint":
      showLocationHint(data);
      return;
    case "call":
      await applyCall(data);
      break;
    case "game":
      globalThis.GameUI?.apply(data);
      break;
    case "game-sample":
      globalThis.GameUI?.sample(data);
      break;
    case "callSpeakers": {
      const list = Array.isArray(data?.list) ? data.list : [];
      callPeople = list;
      if (data?.active) callActiveSpeaker = data.active;
      renderCallParticipants();
      break;
    }
    case "festive":
      setCallArt(data || null);
      break;
    case "gesture":
      setCallGestureState(data);
      break;
    case "callVoice":
      if (data && !voice) {
        try {
          await startVoice();
        } catch (error) {
          fail(error);
        }
        showCall();
        refresh();
      }
      break;
    case "taskStatus":
      if (prefs) {
        prefs.showTaskStatus = data;
        showTaskStatus();
      }
      break;
    case "desktopPermissions":
      await desktopPermissions(data === true);
      break;
    case "setup":
      input.value = data;
      refresh();
      if ($("settings").hidden) $("gear").click();
      break;
    case "reconnect":
      if ($("settings").hidden) openSettings(null, true);
      break;
    case "model":
      displayModel(prefs.provider, data);
      break;
    case "autoImmerse":
      if (
        !callOn &&
        !panelPinned &&
        !input.value.trim() &&
        $("settings").hidden
      )
        setImmersive(true);
      break;
    case "immersive":
      setImmersive(data, false);
      break;
    case "focus":
      setImmersive(false);
      if (data && !matchMedia("(prefers-reduced-motion: reduce)").matches)
        panel.animate(
          [
            { opacity: 0.4, translate: "0 -5px" },
            { opacity: 1, translate: "0 0" },
          ],
          { duration: 260, easing: "ease-out" },
        );
      if ($("settings").hidden) input.focus();
      break;
    case "question":
      questionCard(data);
      break;
    case "playback":
      void voicePlayback.receive(data);
      break;
    case "narrating":
      narrating = data;
      if (data) $("speechError").hidden = true;
      refresh();
      break;
    case "voiceInput":
      if (data === false) stopVoiceCapture();
      break;
    case "speakReplies":
      if (prefs) {
        prefs.speakReplies = !!data;
        $("pilotSpeak").checked = $("speakReplies").checked = !!data;
        showReplyMode();
      }
      break;
    case "speechError":
      $("speechError").textContent = data;
      $("speechError").hidden = false;
      break;
    case "level":
      if (callOn && $("callWave"))
        $("callWave").style.setProperty(
          "--level",
          String(Math.max(0, Math.min(1, Number(data) || 0))),
        );
      if (voice && !narrating && !waiting)
        $("state").textContent =
          tr("Listening") +
          " " +
          "▮".repeat(Math.min(5, Math.max(1, Math.round(data * 5))));
      break;
    case "caption":
      caption(data);
      break;
    case "captionTranslate":
      captionTranslateOn = !!data;
      if (!captionTranslateOn) showTranslation(null);
      showCaptionTranslate();
      break;
    case "translation":
      showTranslation(data);
      break;
    case "status":
      status(data);
      break;
    case "voiceStartup":
      voiceStartupLabel = typeof data === "string" ? data : "";
      showCall();
      break;
    case "resumable":
      windowsBar.setResumable(data);
      break;
    case "trace":
      if (data) traceView.add(data);
      else traceView.clear();
      break;
    case "action":
      windowsBar.action(data);
      break;
    case "diagnosticUpload":
      if (typeof renderDiagnosticUpload === "function")
        renderDiagnosticUpload(data);
      break;
    case "busy":
      busy = data;
      refresh();
      break;
    case "reset":
      reset();
      break;
    case "release":
      release();
      break;
    case "cancel":
      if (recorder?.state === "recording") recorder.stop();
      break;
    case "media":
      try {
        anydive.send("result", data.id, await media(data.kind, data.arg));
      } catch (e) {
        anydive.send("result", data.id, null, e.message);
      }
  }
});
window.addEventListener("beforeunload", () => {
  orbVoiceMeter.destroy();
  clearInterval(cameraTimer);
  cameraStream?.getTracks().forEach((track) => track.stop());
});
input.focus();
