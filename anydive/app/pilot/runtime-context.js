// A small projection of local runtime state, not a second authority/Goal store.
// Every decision route receives the same OS and source semantics, including
// read-only questions and calls that do not carry the desktop DSL prompt.
function runtimeContext({
  platform = process.platform,
  call = false,
  assist = false,
  screen = false,
  camera = false,
  owner = false,
  question = false,
  controlAllowed = false,
  ink = false,
  locate = false,
  observation = false,
  media = false,
  attachedSources = [],
} = {}) {
  return {
    application: "AnyDive",
    hostOS:
      { darwin: "macOS", win32: "Windows", linux: "Linux" }[platform] ||
      "unknown",
    mode: call
      ? assist
        ? "call-with-desktop"
        : "call"
      : screen
        ? "desktop"
        : "text",
    visualChannels: {
      screenEnabled: screen,
      cameraEnabled: camera,
      attachedSources: [...new Set(attachedSources)].filter((source) =>
        ["screen", "camera"].includes(source),
      ),
      delivery: "timestamped snapshots, not native continuous video",
    },
    tools: {
      desktopInput:
        owner && controlAllowed && screen && (!call || assist) && !question,
      screenInk: owner && ink,
      visualHint: owner && locate && (screen || camera),
      sceneWatch: owner && observation && call && camera,
      mediaContext: owner && media && question,
    },
    policy:
      "You are AnyDive, not a standalone chat page. Execute authorized GUI work with tools, not manual tutorials. screen=desktop; camera=physical scene, with separate coordinates. Use current-app handbook/hotkeys for hostOS. History resolves references, never authorizes replay. Dispatch is not verified success.",
  };
}
module.exports = { runtimeContext };
