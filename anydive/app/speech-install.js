// Explicit, settings-only installation. Never invoked by speech startup.
// Everything lives in a private app directory; no shell, sudo, Homebrew,
// global Python, shell-profile changes, API keys or microphone access.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const VERSION = "2026-12-27-v1";
const PYTHON = "3.11.18";
const UV = {
  arm64: [
    "aarch64",
    "9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1",
  ],
  x64: [
    "x86_64",
    "07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45",
  ],
};
const SOURCES = {
  cosy: {
    url: "https://api.github.com/repos/FunAudioLLM/CosyVoice/tarball/06becc8476ae40d1cb9afe8143e7311e650a301c",
    sha256: "502a44a2ce0bbd931d5d3867d15f76c14ce3c49046e1d1b3f807b275450f13cc",
  },
  matcha: {
    url: "https://api.github.com/repos/shivammehta25/Matcha-TTS/tarball/dd9105b34bf2be2230f4aa1e4769fb586a3c824e",
    sha256: "46a6060479587a6060a292bf8d28406a02154fafdaf654ff27c92f6104f7245d",
  },
};
const labels = {
  prepare: "检查独立安装目录与磁盘空间",
  runtime: "下载并校验安装工具",
  python: "准备独立 Python（不改系统 Python）",
  source: "下载并校验 CosyVoice 源码",
  dependencies: "安装引擎依赖，首次可能较慢",
  model: "从 ModelScope 下载模型，首次可能较慢",
  verify: "本地加载检查（不录音、不上传音频）",
};
function allowedURL(value) {
  const u = new URL(value);
  return (
    u.protocol === "https:" &&
    !u.username &&
    !u.password &&
    [
      "github.com",
      "api.github.com",
      "codeload.github.com",
      "release-assets.githubusercontent.com",
      "objects.githubusercontent.com",
    ].includes(u.hostname)
  );
}
async function digest(file) {
  const hash = crypto.createHash("sha256");
  const handle = await fs.open(file, "r");
  try {
    for await (const part of handle.createReadStream()) hash.update(part);
    return hash.digest("hex");
  } finally {
    await handle.close();
  }
}
async function download(
  source,
  file,
  { signal, fetch = globalThis.fetch, progress = () => {} } = {},
) {
  signal.throwIfAborted();
  try {
    if ((await digest(file)) === source.sha256) return;
  } catch {}
  let url = source.url,
    response;
  for (let n = 0; n < 6; n++) {
    if (!allowedURL(url)) throw Error("下载地址未通过官方来源检查。");
    response = await fetch(url, {
      signal,
      redirect: "manual",
      credentials: "omit",
      headers: {
        "User-Agent": "AnyDive-speech-installer",
        Accept: "application/octet-stream",
      },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = response.headers.get("location");
    await response.body?.cancel();
    if (!next) throw Error("官方下载跳转无效。");
    url = new URL(next, url).href;
  }
  if (!response?.ok || !response.body)
    throw Error("官方下载失败，请检查网络后重试。");
  const limit = 256 * 1024 * 1024;
  const total = Number(response.headers.get("content-length")) || 0;
  if (total > limit) {
    await response.body.cancel();
    throw Error("下载文件超出大小限制。");
  }
  const temp = file + ".part";
  const handle = await fs.open(temp, "w", 0o600);
  let count = 0,
    reportAt = 0;
  const hash = crypto.createHash("sha256");
  try {
    for await (const part of response.body) {
      signal.throwIfAborted();
      count += part.byteLength;
      if (count > limit) throw Error("下载文件超出大小限制。");
      hash.update(part);
      await handle.writeFile(part);
      if (Date.now() - reportAt > 300) {
        progress(count, total);
        reportAt = Date.now();
      }
    }
    signal.throwIfAborted();
    if (hash.digest("hex") !== source.sha256)
      throw Error("下载校验失败，未运行下载的程序；请重试。");
    await handle.close();
    await fs.rename(temp, file);
  } finally {
    await handle.close();
    await fs.rm(temp, { force: true });
  }
}
function safeDetail(text) {
  return String(text)
    .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
    .replace(/https?:\/\/[^\s]+/g, "[下载地址]")
    .replace(/(?:\/Users\/|\/home\/|\/private\/|\/tmp\/)[^\s]+/g, "[本地路径]")
    .replace(
      /(token|password|authorization|api[_-]?key)\s*[:=]\s*\S+/gi,
      "$1=[已隐藏]",
    )
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-4)
    .join("\n")
    .slice(-700);
}
function command(
  executable,
  args,
  {
    cwd,
    env,
    signal,
    spawn: launch = spawn,
    kill = (pid, sig) => process.kill(-pid, sig),
    timeoutMs = 20 * 60000,
  } = {},
) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = launch(executable, args, {
      cwd,
      env,
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let tail = "",
      finished = false,
      killer,
      timedOut = false;
    const collect = (data) => {
      tail = (tail + data.toString()).slice(-4096);
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    const stop = () => {
      const hard = signal.reason?.hard === true;
      try {
        if (child.pid) kill(child.pid, hard ? "SIGKILL" : "SIGTERM");
      } catch {}
      if (hard) return;
      killer ??= setTimeout(() => {
        try {
          if (child.pid) kill(child.pid, "SIGKILL");
        } catch {}
      }, 1500);
      killer.unref?.();
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const finish = (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // Keep escalation armed after cancellation: descendants can survive
      // even if their original parent has already exited.
      if (!signal.aborted && !timedOut) clearTimeout(killer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) reject(signal.reason);
      else if (timedOut)
        reject(Error("此步骤超时，已停止安装进程；可以重试。"));
      else if (error) reject(error);
      else resolve();
    };
    child.once("error", () =>
      finish(Error("无法启动安装程序，请检查目录权限或系统兼容性。")),
    );
    child.once("close", (code) =>
      finish(
        code ? Error(`安装程序退出（${code}）。\n${safeDetail(tail)}`) : null,
      ),
    );
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
  });
}
class SpeechInstaller {
  constructor(root, options = {}) {
    this.root = root;
    this.platform = options.platform || process.platform;
    this.arch = options.arch || process.arch;
    this.run = options.run || command;
    this.download = options.download || download;
    this.space = options.space || fs.statfs;
    this.onState = options.onState || (() => {});
    this.revision = 0;
    this.state = { state: "idle", revision: 0 };
  }
  publish(values) {
    this.state = { ...this.state, ...values, revision: ++this.revision };
    try {
      this.onState(this.state);
    } catch {}
  }
  cancel(hard = false) {
    const reason = new DOMException(
      "Speech installation cancelled",
      "AbortError",
    );
    reason.hard = hard;
    this.controller?.abort(reason);
  }
  async start(mode) {
    if (this.controller) throw Error("已有语音安装任务，请等待或取消。");
    if (!["asr", "tts"].includes(mode)) throw Error("无效的语音安装类型。");
    if (this.platform !== "darwin" || !UV[this.arch])
      throw Error("一键安装目前只支持 macOS。");
    if (mode === "tts" && this.arch !== "arm64")
      throw Error(
        "CosyVoice 一键安装目前仅支持 Apple 芯片；Intel Mac 请保留系统朗读。",
      );
    const controller = (this.controller = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(45 * 60000),
    ]);
    this.state = { state: "running", mode };
    const step = (phase) => {
      signal.throwIfAborted();
      this.publish({ phase, message: labels[phase], bytes: 0, total: 0 });
    };
    const owned = path.join(this.root, `${mode}-${VERSION}-${this.arch}`);
    const model = path.join(owned, "model"),
      repo = path.join(owned, "CosyVoice");
    const python = path.join(owned, "env", "bin", "python");
    const settings =
      mode === "asr"
        ? { asrPython: python, asrModel: model }
        : { ttsPython: python, ttsModel: model, cosyRepo: repo };
    const ready = path.join(owned, "ready.json");
    try {
      step("prepare");
      await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
      await fs.mkdir(owned, { recursive: true, mode: 0o700 });
      try {
        const receipt = JSON.parse(await fs.readFile(ready, "utf8"));
        if (
          receipt.version === VERSION &&
          receipt.arch === this.arch &&
          receipt.mode === mode
        ) {
          await fs.access(python);
          await fs.access(
            path.join(
              model,
              mode === "asr" ? "configuration.json" : "cosyvoice3.yaml",
            ),
          );
          if (mode === "tts") await fs.access(path.join(repo, "cosyvoice"));
          signal.throwIfAborted();
          this.publish({
            state: "ready",
            message: "已经安装，已填入本地路径。",
            settings,
          });
          return settings;
        }
      } catch (error) {
        signal.throwIfAborted();
      }
      await fs.rm(ready, { force: true });
      const disk = await this.space(this.root);
      const reserve = (mode === "asr" ? 8 : 16) * 1024 ** 3;
      if (Number(disk.bavail) * Number(disk.bsize) < reserve)
        throw Error(
          `安装前请至少留出 ${mode === "asr" ? 8 : 16} GiB 可用空间（包含下载缓存）。`,
        );
      const cache = path.join(this.root, "downloads"),
        runtime = path.join(this.root, "runtime");
      await fs.mkdir(cache, { recursive: true, mode: 0o700 });
      await fs.mkdir(runtime, { recursive: true, mode: 0o700 });
      const env = { ...process.env };
      for (const key of Object.keys(env))
        if (
          /^(?:UV_|PIP_|PYTHON|HF_|HUGGING_FACE_|MODELSCOPE_)/.test(key) ||
          ["VIRTUAL_ENV", "CONDA_PREFIX"].includes(key)
        )
          delete env[key];
      delete env.TRANSFORMERS_OFFLINE;
      const home = path.join(runtime, "home");
      await fs.mkdir(home, { recursive: true, mode: 0o700 });
      Object.assign(env, {
        HOME: home,
        UV_NO_CONFIG: "1",
        UV_NO_PROGRESS: "1",
        UV_PYTHON_INSTALL_DIR: path.join(runtime, "python"),
        UV_CACHE_DIR: path.join(runtime, "cache"),
        UV_PYTHON_BIN_DIR: path.join(runtime, "bin"),
        UV_LINK_MODE: "copy",
        PIP_CONFIG_FILE: "/dev/null",
        PYTHONUNBUFFERED: "1",
        CUDA_VISIBLE_DEVICES: "",
        OMP_NUM_THREADS: "2",
        MODELSCOPE_CACHE: path.join(runtime, "modelscope-cache"),
        HF_HOME: path.join(runtime, "huggingface-cache"),
      });
      const run = (exe, args) =>
        this.run(exe, args, { cwd: owned, env, signal });
      const get = (source, file) =>
        this.download(source, file, {
          signal,
          progress: (bytes, total) => this.publish({ bytes, total }),
        });
      step("runtime");
      const [triple, sha256] = UV[this.arch],
        archive = path.join(cache, `uv-${this.arch}.tar.gz`);
      await get(
        {
          url: `https://github.com/astral-sh/uv/releases/download/0.14.0/uv-${triple}-apple-darwin.tar.gz`,
          sha256,
        },
        archive,
      );
      const bin = path.join(runtime, `uv-${this.arch}`);
      await fs.mkdir(bin, { recursive: true, mode: 0o700 });
      await run("/usr/bin/tar", [
        "-xzf",
        archive,
        "--strip-components=1",
        "-C",
        bin,
      ]);
      const uv = path.join(bin, "uv");
      await fs.chmod(uv, 0o700);
      step("python");
      await run(uv, [
        "venv",
        "--allow-existing",
        "--managed-python",
        "--python",
        PYTHON,
        path.join(owned, "env"),
      ]);
      if (mode === "tts") {
        step("source");
        for (const [key, target] of [
          ["cosy", repo],
          ["matcha", path.join(repo, "third_party", "Matcha-TTS")],
        ]) {
          const file = path.join(cache, `${key}-${VERSION}.tar.gz`);
          await get(SOURCES[key], file);
          await fs.mkdir(target, { recursive: true, mode: 0o700 });
          await run("/usr/bin/tar", [
            "-xzf",
            file,
            "--strip-components=1",
            "-C",
            target,
          ]);
        }
      }
      step("dependencies");
      const pip = [
        "pip",
        "install",
        "--python",
        python,
        "--index-url",
        "https://pypi.org/simple",
      ];
      if (mode === "asr") {
        const torch = this.arch === "arm64" ? "2.3.1" : "2.2.2";
        await run(uv, [
          ...pip,
          "funasr==1.4.30",
          `torch==${torch}`,
          `torchaudio==${torch}`,
          "numpy==1.26.4",
          "scipy==1.14.1",
          "modelscope==1.40.3",
        ]);
      } else {
        // Use upstream pinned requirements, but not its Linux CUDA indexes.
        const requirements = (
          await fs.readFile(path.join(repo, "requirements.txt"), "utf8")
        )
          .split(/\r?\n/)
          .filter((line) => !line.trim().startsWith("--"))
          .join("\n");
        const file = path.join(owned, "requirements.txt");
        await fs.writeFile(file, requirements, { mode: 0o600 });
        await run(uv, [...pip, "-r", file]);
      }
      const helper = path
        .join(__dirname, "speech-install.py")
        .replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);
      step("model");
      await run(python, [helper, "download", mode, owned]);
      step("verify");
      await run(python, [helper, "verify", mode, owned]);
      signal.throwIfAborted();
      await fs.writeFile(
        ready + ".tmp",
        JSON.stringify({ version: VERSION, arch: this.arch, mode }),
        { mode: 0o600 },
      );
      signal.throwIfAborted();
      await fs.rename(ready + ".tmp", ready);
      if (signal.aborted) {
        await fs.rm(ready, { force: true });
        signal.throwIfAborted();
      }
      this.publish({
        state: "ready",
        message:
          mode === "asr"
            ? "FunASR 已安装并完成加载检查。保存设置后可试用。"
            : "CosyVoice 已安装并完成加载检查。请选择参考音色后试听；不会自动切换朗读。",
        settings,
      });
      return settings;
    } catch (error) {
      const cancelled = controller.signal.aborted;
      this.publish({
        state: cancelled ? "cancelled" : "failed",
        message: cancelled
          ? "已取消；原来的语音设置未改变。可重新点击继续安装。"
          : `${labels[this.state.phase] || "安装"}失败：${safeDetail(error.message)}\n可重试；原来的语音设置未改变。`,
      });
      if (!cancelled) throw Error(this.state.message);
      return null;
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
module.exports = {
  SpeechInstaller,
  download,
  command,
  allowedURL,
  safeDetail,
  VERSION,
};
