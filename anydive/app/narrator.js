class Narrator {
  constructor(
    spawn = require("node:child_process").spawn,
    platform = "darwin",
    playback,
  ) {
    this.windows = platform === "win32";
    this.spawn = spawn;
    this.playback = playback;
  }
  get speaking() {
    return !!this.child || !!this.local?.speaking;
  }
  stop() {
    this.local?.stop();
    const old = this.child;
    this.child = null;
    if (old && old.exitCode === null) old.kill();
    this.complete?.();
  }
  say(text) {
    this.stop();
    if (typeof text !== "string" || !text.trim()) return;
    if (this.engine === "sherpa" && !this.windows) {
      this.local ??= new (require("./local-narrator").LocalNarrator)(
        this.spawn,
        undefined,
        this.playback,
      );
      return this.local.say(text);
    }
    const executable = this.windows
      ? require("node:path").win32.join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        )
      : "/usr/bin/say";
    const args = this.windows
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "[Console]::InputEncoding = [Text.Encoding]::UTF8; Add-Type -AssemblyName System.Speech; $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer; try { $voice.Speak([Console]::In.ReadToEnd()) } finally { $voice.Dispose() }",
        ]
      : [];
    const child = (this.child = this.spawn(executable, args, {
      windowsHide: true,
      stdio: ["pipe", "ignore", "ignore"],
    }));
    let complete, fail;
    const finished = new Promise((resolve, reject) => {
      complete = resolve;
      fail = reject;
    });
    this.complete = complete;
    const clear = () => {
      if (this.child === child) this.child = null;
    };
    child.once("error", () => {
      clear();
      fail(Error("Speech playback failed."));
    });
    child.once("exit", (code) => {
      clear();
      if (code && !child.killed) fail(Error("Speech playback failed."));
      else complete();
    });
    child.stdin.on("error", () => {});
    child.stdin.end(text.slice(0, 3000).replace(/[\[\]]/g, " "));
    return finished;
  }
}
module.exports = { Narrator };
