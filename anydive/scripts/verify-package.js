const { existsSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
module.exports = async ({
  appOutDir,
  electronPlatformName,
  arch,
  packager,
}) => {
  const cpu = require("builder-util").Arch[arch];
  const root =
    electronPlatformName === "darwin"
      ? join(
          appOutDir,
          packager.appInfo.productFilename + ".app",
          "Contents",
          "Resources",
        )
      : join(appOutDir, "resources");
  if (electronPlatformName === "darwin") {
    for (const name of [
      "Screen",
      "Speech",
      "Vault",
      "Gesture",
      "DesktopInput",
    ]) {
      require("node:child_process").execFileSync(
        "xcrun",
        [
          "swiftc",
          "-O",
          "-target",
          (cpu === "x64" ? "x86_64" : cpu) + "-apple-macosx13.0",
          "-emit-library",
          "-module-name",
          "AnyDive" + name,
          "-Xlinker",
          "-install_name",
          "-Xlinker",
          "@rpath/" + name + ".dylib",
          "packaging/native/" + name + ".swift",
          ...(name === "Speech" ? ["packaging/native/Narration.swift"] : []),
          "-o",
          join(root, name + ".dylib"),
        ],
        { stdio: "inherit" },
      );
    }
    require("node:child_process").execFileSync(
      process.execPath,
      ["scripts/verify-speech.js", join(root, "Speech.dylib")],
      { stdio: "inherit" },
    );
    require("node:child_process").execFileSync(
      process.execPath,
      ["scripts/verify-gesture.js", join(root, "Gesture.dylib")],
      { stdio: "inherit" },
    );
    require("node:child_process").execFileSync(
      process.execPath,
      ["scripts/verify-desktop-pointer.js", join(root, "DesktopInput.dylib")],
      { stdio: "inherit" },
    );
  }
  const entries = require("@electron/asar")
    .listPackage(join(root, "app.asar"))
    .map((s) => s.replaceAll("\\", "/"));
  const actualBuild = JSON.parse(
    require("@electron/asar")
      .extractFile(join(root, "app.asar"), "app/build-info.json")
      .toString(),
  );
  require("node:assert/strict").deepEqual(
    actualBuild,
    require("./build-info").buildInfo(),
  );
  console.log("Verified packaged build:", JSON.stringify(actualBuild));
  if (
    actualBuild.caseRecording &&
    (actualBuild.channel !== "internal" || electronPlatformName !== "darwin")
  )
    throw Error("Case recording is only available in internal macOS builds.");
  if (actualBuild.upload) {
    if (actualBuild.channel !== "internal" || electronPlatformName !== "darwin")
      throw Error(
        "Diagnostic upload is only available in internal macOS builds.",
      );
    await require("./diagnostics-helper").installHelper(root, cpu);
  } else if (existsSync(join(root, "gh"))) {
    throw Error("Unexpected diagnostic helper in a build without uploads.");
  }
  const extra = entries.find(
    (s) => !/^\/(app|assets|node_modules|package\.json)(\/|$)/.test(s),
  );
  if (extra || !entries.includes("/app/main.js"))
    throw Error(
      "Unexpected package contents: " + (extra || "missing app/main.js"),
    );
  const buildTool = entries.find((s) =>
    /\/node_modules\/(?:@electron\/asar|electron-builder|electron-winstaller|glob)\/package\.json$/.test(
      s,
    ),
  );
  if (buildTool)
    throw Error("Unexpected build dependency in app: " + buildTool);
  for (const file of [
    "/app/app-presence.js",
    "/app/mac-signing.js",
    "/assets/icon.png",
    "/assets/tray.png",
    "/assets/trayTemplate.png",
    "/assets/trayTemplate@2x.png",
    "/app/compatibility.js",
    "/app/system-clock.js",
    "/app/game-command.js",
    "/app/game-dialogue.js",
    "/app/dictation.js",
    "/app/native-dictation.js",
    "/app/mac-speech.js",
    "/app/mac-gesture.js",
    "/app/game-mode.js",
    "/app/game-motion.js",
    "/app/game-tracking-worker.js",
    "/app/game-ui.js",
    "/app/game-overlay-window.js",
    "/app/game-overlay.html",
    "/app/game-overlay.css",
    "/app/game-overlay.js",
    "/app/gesture.js",
    "/app/name-art.js",
    "/app/festive-art.js",
    "/app/ink-art.js",
    "/app/screen-ink.js",
    "/app/screen-ink-window.js",
    "/app/ink.html",
    "/app/ink.js",
    "/app/browser-reference.js",
    "/app/browser-dom.js",
    "/app/visual-lanes.js",
    "/app/network.js",
    "/app/narrator.js",
    "/app/pilot/memory.js",
    "/app/pilot/task-memory.js",
    "/app/speech-models.js",
    "/app/silero.js",
    "/app/voiceprint.js",
    "/app/pilot/stream.js",
    "/assets/silero_vad.onnx",
    "/assets/silero-license.txt",
    "/assets/campplus_zh_en_fp16.onnx",
    "/assets/campplus-license.txt",
    "/node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
    "/app/deepseek.js",
    "/app/voice-playback.js",
    "/app/responses.js",
    "/app/applications.js",
    "/app/documents.js",
    "/app/freefall/plan.js",
    "/app/freefall/change.js",
    "/app/freefall/safety.js",
    "/app/freefall/redact.js",
    "/app/bar-bounds.js",
    "/app/gateway-url.js",
    "/app/chat-stream.js",
    "/app/controls/helper.js",
    "/app/controls/mac-process.js",
    "/app/controls/review-preload.js",
    "/app/controls/review.html",
    "/app/controls/review.css",
    "/app/controls/mac.js",
    "/app/controls/linux.js",
    "/app/label-worker.js",
    "/node_modules/tesseract-wasm/dist/tesseract-core.wasm",
    "/node_modules/tesseract-wasm/dist/tesseract-core-fallback.wasm",
    "/node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    "/node_modules/undici/package.json",
  ]) {
    if (!entries.includes(file))
      throw Error("Missing application file: " + file);
  }
  if (electronPlatformName === "linux") return;
  if (electronPlatformName === "win32") {
    if (readdirSync(root).some((file) => /\.exe$/i.test(file)))
      throw Error("Unexpected executable in Windows resources.");
    if (
      entries.some((s) =>
        /\/(?:preferences\.json|model-profile\.bin|\.env(?:\..*)?|[^/]+\.(?:key|pem|pfx|p12|log))$/i.test(
          s,
        ),
      )
    )
      throw Error("Local settings or credentials found in Windows package.");
    if (
      entries.some(
        (file) =>
          /^\/app\/windows\/.*-trace\.js$/i.test(file) ||
          [
            "/app/controls/windows.js",
            "/app/windows/launch.js",
            "/app/windows/trace-store.js",
            "/app/voice-prefix.js",
          ].includes(file),
      )
    )
      throw Error("Unexpected development or nonvisual Windows component.");
    for (const name of [
      "chat.js",
      "click-loop.js",
      "grounding.js",
      "visual.js",
      "visual-centers.js",
      "narration.js",
      "scope.js",
      "trace.js",
      "trace-view.js",
      "bar.css",
      "bar.js",
      "pointer.css",
      "pointer.js",
    ]) {
      if (!entries.includes("/app/windows/" + name))
        throw Error("Missing Windows component: " + name);
    }
  }
  const name = "koffi-" + electronPlatformName + "-" + cpu;
  if (
    !existsSync(
      join(
        root,
        "app.asar.unpacked",
        "node_modules",
        "@koromix",
        name,
        electronPlatformName + "_" + cpu,
        "koffi.node",
      ),
    )
  )
    throw Error(
      "Missing " +
        name +
        ". Install dependencies on the target platform before packaging.",
    );
};
