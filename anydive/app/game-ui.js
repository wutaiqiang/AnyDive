(() => {
  let state = { phase: "off" },
    stream,
    opening,
    generation = 0,
    dirty = true;
  const video = $("gameVideo"),
    canvas = document.createElement("canvas");
  const reasons = {
    "game-over": "这局结束了，已停手。要再玩一局吗？",
    "rules-locked": "Rules locked · No automatic questions during play.",
    "edit-rules": "Input paused · Edit rules before resuming play.",
    "consent-revoked": "Camera-frame consent withdrawn · Input paused.",
    "rules-saved":
      "Rules saved together · No input executed. Preview before enabling gestures.",
    "command-complete":
      "Game command completed · Preview again to resume gestures.",
    "new-command": "Input paused · Preview again before resuming.",
    "input-cancelled": "Input paused · Preview again before resuming.",
    "release-failed":
      "Could not confirm released keys/buttons. Release them manually and restart AnyDive before continuing.",
    "controller-overlap":
      "Move the AnyDive panel away from the selected area, then preview again.",
    "lost-hand": "Hand lost · Input released. Preview again to resume.",
    "multiple-hands": "Multiple hands · Input released. Show one hand only.",
    "hand-jump": "Hand position jumped · Preview again.",
    "stale-frame": "Tracking is too slow · Input released.",
    "target-changed":
      "Target changed · Input released. Select the area again if it moved.",
    "physical-input": "Physical input detected · Air control paused.",
    "gesture-stale": "VLM gesture expired · Input released.",
    "gesture-failed": "VLM gesture failed · Check the vision route.",
    "tracking-unavailable":
      "Local motion tracker unavailable. Build the updated macOS app.",
    "tracking-timeout": "Local motion tracker timed out.",
    "calibration-small":
      "Move farther left, right, up and down, then recalibrate.",
    calibrated: "Range calibrated · Preview before enabling.",
    "target-missing":
      "No target window found. Select again and click the target window.",
    "camera-ended": "Camera stopped · Input released.",
  };
  const phrases = {
    planning: "Understanding the instruction · Input paused.",
    commanding: "Executing one game command · Hand control paused.",
    loading: "Starting local motion tracker…",
    setup: "Choose an area and mapping first.",
    selecting:
      "Click the target window now. Then drag around its content area.",
    preview: "Preview only · No mouse or keyboard input.",
    calibrating: "Move across your comfortable range for 2.5 seconds.",
    arming: "Focusing target · Waiting for a fresh hand position…",
    active: "Input enabled · Esc pauses. Losing the hand releases input.",
    paused: "Input paused · Preview again before resuming.",
  };
  function refresh() {
    const enabled =
      typeof prefs !== "undefined" && prefs?.platform === "darwin";
    $("gameButton").hidden = !enabled;
    $("gameButton").setAttribute("aria-pressed", String(state.phase !== "off"));
  }
  function renderForm() {
    const key = ["key", "hold"].includes($("gameAction").value);
    const edge = key || $("gameAction").value === "click";
    $("gameTrigger").options[0].disabled = edge;
    if (edge && $("gameTrigger").value === "continuous")
      $("gameTrigger").value = "ok";
    video.style.transform = $("gameMirror").checked ? "scaleX(-1)" : "none";
    $("gameConsentRow").hidden = false;
    $("gameHint").textContent = tr(
      $("gameTrigger").value === "continuous" &&
        !(state.rule?.extras?.length && !dirty)
        ? "Local position tracking; no camera frames sent to a model. In drag mode, enabling holds the left button while your hand moves."
        : "位置本地跟踪；离散手势通过 VLM，可能较慢。按住键最长 500 ms，松手、失焦或跟踪过期立即释放。",
    );
  }
  function formChanged() {
    if (state.playing) return;
    dirty = true;
    renderForm();
    if (
      [
        "preview",
        "active",
        "arming",
        "commanding",
        "calibrating",
        "planning",
      ].includes(state.phase)
    )
      void invoke("pause");
    controls();
  }
  function controls() {
    const locked = state.playing === true;
    for (const id of ["gameSelect", "gameAction", "gameTrigger", "gameMirror"])
      $(id).disabled = locked;
    $("gameKey").disabled =
      locked || !["key", "hold"].includes($("gameAction").value);
    $("gameHoldMs").disabled = locked || $("gameAction").value !== "hold";
    for (const id of [
      "gameProfileLoad",
      "gameProfileSave",
      "gameProfileDelete",
      "gameMappingReview",
      "gameProfileName",
      "gameMappingSet",
    ])
      $(id).disabled = locked;
    // Locking rules must never lock the owner into sharing camera frames.
    $("gameConsent").disabled = locked && !$("gameConsent").checked;
    $("gameEndConsent").disabled = locked && !$("gameEndConsent").checked;
    $("gameStart").hidden = locked;
    $("gameStart").disabled =
      !state.selected ||
      !!state.proposal ||
      !!state.conversation ||
      ["loading", "selecting", "planning", "calibrating"].includes(
        state.phase,
      ) ||
      (dirty && !!state.rule);
    $("gameEdit").hidden = !locked;
    $("gameStage").textContent = tr(
      locked
        ? "Playing · Rules locked. Unknown commands do not start a conversation."
        : "Before play · Confirm rules together, preview, then start.",
    );
    $("gameBegin").disabled =
      dirty || state.phase !== "preview" || state.canActivate !== true;
    $("gameCalibrate").disabled =
      locked || dirty || !["preview", "paused"].includes(state.phase);
    $("gamePreview").disabled =
      !state.selected ||
      state.phase === "loading" ||
      (locked &&
        (!state.rule ||
          ((state.rule.trigger !== "continuous" || state.rule.extras?.length) &&
            !state.consent)));
    $("gamePause").disabled = ![
      "active",
      "arming",
      "calibrating",
      "commanding",
    ].includes(state.phase);
  }
  function stopCamera() {
    generation++;
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }
  async function camera() {
    if (stream) return;
    if (opening) return opening;
    const v = generation;
    opening = (async () => {
      const media = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 30, max: 30 },
        },
        audio: false,
      });
      if (v !== generation || state.phase === "off") {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = media;
      video.srcObject = media;
      await video.play();
      if (v !== generation) {
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      media.getVideoTracks()[0].onended = () => {
        if (stream === media) {
          stopCamera();
          void invoke("pause", { reason: "camera-ended" });
        }
      };
    })().finally(() => {
      opening = null;
    });
    return opening;
  }
  async function invoke(action, extra = {}) {
    try {
      const value = await anydive.invoke("gameMode", { action, ...extra });
      if (value && apply(value) === false) return null;
      return value;
    } catch (error) {
      fail(error);
      return null;
    }
  }
  function apply(value) {
    if (
      value?.sessionId < state.sessionId ||
      (value?.sessionId === state.sessionId && value?.epoch < state.epoch)
    )
      return false;
    const wasActive = state.phase === "active";
    const resetTarget =
      value?.sessionId !== state.sessionId ||
      (state.selected && !value?.selected);
    state = value || { phase: "off" };
    if (value?.profiles) {
      const selected = $("gameProfile").value;
      $("gameProfile").replaceChildren();
      for (const p of value.profiles) {
        const option = document.createElement("option");
        option.value = p.id;
        option.textContent = p.name;
        $("gameProfile").append(option);
      }
      if (value.profiles.some((p) => p.id === selected))
        $("gameProfile").value = selected;
    }
    if (resetTarget) {
      dirty = true;
      $("gameConsent").checked = false;
    }
    $("gameEndConsent").checked = state.endConsent === true;
    $("gameEndStatus").textContent =
      state.endNotice === "budget"
        ? "结束检测预算已用完；已停止上传，需手动重新开启。"
        : state.endNotice === "failed"
          ? "结束检测不可用；已停止上传，Esc 可手动停手。"
          : state.endConsent
            ? "结束检测已授权 · 仅启用输入时检查所选区域"
            : "";
    $("gameDiscussion").hidden =
      !state.conversation && !state.proposal && state.phase !== "planning";
    $("gameDiscussionText").textContent =
      state.conversation || tr("Understanding the instruction · Input paused.");
    $("gameProposedOperation").textContent = state.proposal?.operation || "";
    $("gameConfirm").hidden = !state.proposal;
    $("gameBindings").textContent = (state.bindings || []).join(" · ");
    if (value?.mappingChanged && value.rule) {
      $("gameAction").value = value.rule.action;
      $("gameTrigger").value = value.rule.trigger;
      if (value.rule.key) $("gameKey").value = value.rule.key;
      if (value.rule.durationMs) $("gameHoldMs").value = value.rule.durationMs;
      $("gameMirror").checked = value.rule.mirror;
      $("gameConsent").checked = value.consent === true;
      renderForm();
      dirty = false;
    }
    $("gamePanel").hidden = state.phase === "off";
    document.documentElement.classList.toggle("inGame", state.phase !== "off");
    document.documentElement.classList.toggle(
      "gamePlaying",
      state.playing === true,
    );
    if (state.phase === "off") {
      stopCamera();
      dirty = true;
      $("gameConsent").checked = false;
    }
    const message =
      reasons[state.reason] || phrases[state.phase] || state.reason || "";
    $("gameStatus").textContent =
      tr(message) +
      (Number.isFinite(state.latencyMs)
        ? " · " + tr("Local processing: {ms} ms", { ms: state.latencyMs })
        : "");
    if (state.phase === "active" && !wasActive && !immersive && !panelPinned)
      setImmersive(true);
    if (state.phase === "off" && reasons[state.reason])
      fail(Error(tr(reasons[state.reason])));
    controls();
    refresh();
    resizeBar();
    if (resetTarget && state.phase !== "off" && !value?.profiles)
      void invoke("profiles");
    return true;
  }
  function sample(ticket) {
    if (
      !stream ||
      state.phase === "off" ||
      ticket?.epoch !== state.epoch ||
      ticket.sessionId !== state.sessionId ||
      video.readyState < 2
    )
      return;
    const scale = Math.min(
      1,
      640 / Math.max(video.videoWidth, video.videoHeight),
    );
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    anydive.send("gameFrame", {
      id: ticket.id,
      epoch: ticket.epoch,
      sessionId: ticket.sessionId,
      image: canvas.toDataURL("image/jpeg", 0.7),
    });
  }
  $("gameButton").onclick = () =>
    invoke(state.phase === "off" ? "open" : "close", {
      endCall: typeof callOn !== "undefined" && callOn === true,
    });
  $("gameSelect").onclick = () => invoke("select");
  $("gamePreview").onclick = async () => {
    try {
      await camera();
      if (!stream || state.phase === "off") return;
      const value =
        state.playing || (!dirty && state.rule)
          ? await invoke("preview")
          : await invoke("configure", {
              mapping: {
                action: $("gameAction").value,
                trigger: $("gameTrigger").value,
                key: $("gameKey").value,
                mirror: $("gameMirror").checked,
                consent: $("gameConsent").checked,
                ...($("gameAction").value === "hold"
                  ? { durationMs: Number($("gameHoldMs").value) }
                  : {}),
              },
            });
      if (value) {
        dirty = false;
        controls();
      }
    } catch (error) {
      fail(error);
    }
  };
  $("gameCalibrate").onclick = () => invoke("calibrate");
  $("gameStart").onclick = () => invoke("start");
  $("gameEdit").onclick = () => invoke("edit");
  $("gameBegin").onclick = () => invoke("activate");
  $("gamePause").onclick = () => invoke("pause");
  $("gameClose").onclick = () => invoke("close");
  $("gameConfirm").onclick = () =>
    invoke("confirm", { id: state.proposal?.id });
  $("gameReject").onclick = () => invoke("pause");
  for (const id of [
    "gameAction",
    "gameTrigger",
    "gameKey",
    "gameMirror",
    "gameHoldMs",
  ])
    $(id).onchange = formChanged;
  $("gameConsent").onchange = () => {
    if (!$("gameConsent").checked) {
      void invoke("revokeConsent");
      controls();
    } else {
      void invoke("allowConsent");
      controls();
    }
  };
  $("gameEndConsent").onchange = () =>
    void invoke(
      $("gameEndConsent").checked ? "allowEndWatch" : "revokeEndWatch",
    );
  $("gameProfileLoad").onclick = () =>
    invoke("loadProfile", { id: $("gameProfile").value });
  $("gameProfileDelete").onclick = () =>
    invoke("deleteProfile", { id: $("gameProfile").value });
  $("gameProfileSave").onclick = () =>
    invoke("saveProfile", { name: $("gameProfileName").value });
  $("gameMappingReview").onclick = () => {
    try {
      const text = $("gameMappingSet").value;
      if (text.length > 12000) throw Error("Mapping is too large.");
      void invoke("proposeProfile", {
        profile: { bindings: [], mapping: JSON.parse(text) },
      });
    } catch (error) {
      fail(error);
    }
  };
  window.addEventListener("beforeunload", stopCamera);
  globalThis.GameUI = { apply, sample, refresh };
  formChanged();
})();
