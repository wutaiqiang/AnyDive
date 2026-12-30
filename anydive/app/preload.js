const { contextBridge, ipcRenderer: ipc } = require("electron");
if (process.platform === "darwin") {
  window.addEventListener(
    "pointerdown",
    (e) => {
      if (
        e.isTrusted &&
        e.button === 0 &&
        e.target?.closest?.("#orbPrompt:not(:disabled)")
      )
        ipc.send("orb-edit-focus");
      if (
        e.isTrusted &&
        e.button === 0 &&
        e.target?.closest?.(
          "#settings input:not(:disabled), #settings textarea:not(:disabled)",
        )
      )
        ipc.send("settings-edit-focus");
    },
    true,
  );
}
contextBridge.exposeInMainWorld("anydive", {
  on: (name, fn) => {
    if (
      [
        "ui",
        "mark",
        "clear",
        "subtitle",
        "replyCaption",
        "desktopQuestion",
        "art",
        "ink",
        "inkPlay",
        "inkFade",
        "gameScene",
        "cameraPipFrame",
        "cameraPipHint",
      ].includes(name)
    )
      ipc.on(name, (_, ...args) => fn(...args));
  },
  send: (name, ...args) => {
    if (
      [
        "narrationState",
        "resize",
        "immersive",
        "barDrag",
        "barWidth",
        "orbHitTest",
        "stop",
        "quit",
        "hide",
        "result",
        "audio",
        "microphoneRoute",
        "command",
        "warm",
        "cameraPipFrame",
        "cameraPipAck",
        "locationHintReceipt",
        "inkRendered",
        "inkFinished",
        "gameFrame",
        "gameRegion",
      ].includes(name)
    )
      ipc.send(name, ...args);
  },
  invoke: (name, ...args) => {
    if (
      [
        "cameraFrame",
        "windows:list",
        "windows:select",
        "voice",
        "voiceStop",
        "save",
        "settings",
        "history",
        "taskStatus",
        "replyAudio",
        "art",
        ...(process.platform === "win32"
          ? []
          : [
              "dryRun",
              "vision",
              "account",
              "localModels",
              "localSetup",
              "localGuide",
            ]),
        ...(process.platform === "darwin"
          ? [
              "captionTranslate",
              "call",
              "cameraPip",
              "effectRecovery",
              "pinPanel",
              "gameMode",
              "voiceprintStatus",
              "speakerProfiles",
              "voiceprintRecording",
              "voiceprintEnroll",
              "voiceprintReset",
              "systemVoices",
              "experimentalSpeechProbe",
              "experimentalSpeechGuide",
              "experimentalSpeechInstall",
              "experimentalSpeechReference",
              "previewVoice",
            ]
          : []),
        "pointerMode",
        "groundRoutes",
        "voicePlanMode",
        "browserDom",
        "observationResolution",
        "interfaceLanguage",
        "routerModels",
        "gatewayModels",
        "pilotCatalog",
        "pilotReasoningProbe",
        "forgetPilotKey",
        "forgetAllKeys",
        "checkPilotVoice",
        "permissions",
        "openDictationSettings",
        "testScreen",
        "getKey",
        "caseRecording",
        "caseRecordingChunk",
        "diagnostics",
        "diagnosticEvent",
      ].includes(name)
    )
      return ipc.invoke(name, ...args);
  },
});
