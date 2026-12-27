// Explicit, settings-only installation. Never invoked by speech startup.
// Everything lives in a private app directory; no shell, sudo, Homebrew,
// global Python, shell-profile changes, API keys or microphone access.
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { StringDecoder } = require("node:string_decoder");
const PROGRESS_PREFIX = "ANYDIVE_INSTALL_PROGRESS ";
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
  qwen: {
    url: "https://files.pythonhosted.org/packages/52/34/739a65c4ce4c5de51e53a943fe75d8702a6259286cedef8f8eb7356e42d4/mlx_qwen3_asr-0.4.4-py3-none-any.whl",
    sha256: "37e7db641c93e7eff9880af856d7492800e5559006671b5fa837184166d35630",
  },
  cosy: {
    url: "https://codeload.github.com/FunAudioLLM/CosyVoice/legacy.tar.gz/06becc8476ae40d1cb9afe8143e7311e650a301c",
    fallback:
      "https://api.github.com/repos/FunAudioLLM/CosyVoice/tarball/06becc8476ae40d1cb9afe8143e7311e650a301c",
    sha256: "502a44a2ce0bbd931d5d3867d15f76c14ce3c49046e1d1b3f807b275450f13cc",
  },
  matcha: {
    url: "https://codeload.github.com/shivammehta25/Matcha-TTS/legacy.tar.gz/dd9105b34bf2be2230f4aa1e4769fb586a3c824e",
    fallback:
      "https://api.github.com/repos/shivammehta25/Matcha-TTS/tarball/dd9105b34bf2be2230f4aa1e4769fb586a3c824e",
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
      "files.pythonhosted.org",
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
  {
    signal,
    fetch = globalThis.fetch,
    progress = () => {},
    onStatus = () => {},
  } = {},
) {
  signal.throwIfAborted();
  try {
    if ((await digest(file)) === source.sha256) {
      const { size } = await fs.stat(file);
      signal.throwIfAborted();
      progress(size, size);
      return;
    }
  } catch {}
  const errors = [];
  for (const url of [source.url, source.fallback].filter(Boolean)) {
    signal.throwIfAborted();
    const attempt = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
    const host = new URL(url).hostname;
    onStatus(
      `${errors.length ? errors.at(-1) + "；改用备用官方来源 " : "连接官方来源 "}${host}…`,
    );
    progress(0, 0);
    try {
      return await transfer({ ...source, url }, file, {
        signal: attempt,
        fetch,
        progress,
      });
    } catch (error) {
      signal.throwIfAborted();
      if (!error.retryable && !attempt.aborted) throw error;
      errors.push(
        attempt.aborted ? `${host} 下载超时（90 秒）` : error.message,
      );
    }
  }
  throw Error(
    errors.join("；") + "。可重试或检查网络能否访问上述 GitHub 官方域名。",
  );
}
function retryable(message) {
  return Object.assign(Error(message), { retryable: true });
}
function networkDetail(error) {
  const code = error?.cause?.code || error?.code || "";
  return /^[A-Z0-9_]{2,60}$/.test(code) ? `（${code}）` : "";
}
async function transfer(source, file, { signal, fetch, progress }) {
  let url = source.url,
    response;
  for (let n = 0; n < 6; n++) {
    if (!allowedURL(url)) throw Error("下载地址未通过官方来源检查。");
    try {
      response = await fetch(url, {
        signal,
        redirect: "manual",
        credentials: "omit",
        headers: {
          "User-Agent": "AnyDive-speech-installer",
          Accept: "application/octet-stream",
        },
      });
    } catch (error) {
      signal.throwIfAborted();
      throw retryable(
        `${new URL(url).hostname} 连接失败${networkDetail(error)}`,
      );
    }
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const next = response.headers.get("location");
    await response.body?.cancel();
    if (!next) throw Error("官方下载跳转无效。");
    url = new URL(next, url).href;
  }
  if (!response?.ok || !response.body) {
    const status = response?.status;
    const limited =
      status === 429 ||
      (status === 403 && response.headers.get("x-ratelimit-remaining") === "0");
    const after = response?.headers.get("retry-after");
    await response?.body?.cancel();
    throw retryable(
      `${new URL(url).hostname} 返回 HTTP ${status || "未知"}${limited ? "（请求限流）" : ""}${/^\d{1,6}$/.test(after || "") ? `，请在 ${after} 秒后重试` : ""}`,
    );
  }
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
    progress(count, total);
  } catch (error) {
    if (
      error.name === "TypeError" ||
      /^(ECONN|UND_ERR|ETIMEDOUT)/.test(error.code || error.cause?.code || "")
    )
      throw retryable(
        `${new URL(url).hostname} 下载中断${networkDetail(error)}`,
      );
    throw error;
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
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ")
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
    onOutput = () => {},
    onProgress = () => {},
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
    // Keep stdout/stderr and split UTF-8 chunks separate. Only the helper's
    // allowlisted protocol updates byte progress; log text cannot set state.
    const line = (text, protocol) => {
      if (protocol && text.startsWith(PROGRESS_PREFIX)) {
        try {
          const value = JSON.parse(text.slice(PROGRESS_PREFIX.length));
          if (value && typeof value === "object") {
            const progress = {};
            for (const key of ["bytes", "total", "filesDone", "activeFiles"])
              if (Number.isSafeInteger(value[key]) && value[key] >= 0)
                progress[key] = value[key];
            if (typeof value.file === "string")
              progress.file = safeDetail(path.basename(value.file)).slice(
                0,
                140,
              );
            onProgress(progress);
          }
        } catch {}
        return;
      }
      tail = (tail + text + "\n").slice(-4096);
      const detail = safeDetail(text);
      if (detail) onOutput(detail);
    };
    const readers = [child.stdout, child.stderr].map((stream, index) => {
      const decoder = new StringDecoder("utf8");
      let pending = "";
      const collect = (text) => {
        pending += text;
        const lines = pending.split(/[\r\n]/);
        pending = lines.pop().slice(-8192);
        for (const value of lines) line(value.slice(-8192), index === 0);
      };
      stream.on("data", (data) => collect(decoder.write(data)));
      return () => {
        collect(decoder.end());
        if (pending) line(pending, index === 0);
        pending = "";
      };
    });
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
      for (const flush of readers) flush();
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
    this.release = options.release || require("node:os").release();
    this.run = options.run || command;
    this.download = options.download || download;
    this.space = options.space || fs.statfs;
    this.onState = options.onState || (() => {});
    this.now = options.now || Date.now;
    this.revision = 0;
    this.state = { state: "idle", revision: 0 };
  }
  publish(values) {
    this.state = {
      ...this.state,
      ...values,
      updatedAt: this.now(),
      revision: ++this.revision,
    };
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
    if (!["asr", "qwen3-asr", "tts"].includes(mode))
      throw Error("无效的语音安装类型。");
    if (this.platform !== "darwin" || !UV[this.arch])
      throw Error("一键安装目前只支持 macOS。");
    if (["tts", "qwen3-asr"].includes(mode) && this.arch !== "arm64")
      throw Error(
        "Qwen3-ASR / CosyVoice 一键安装目前仅支持 Apple 芯片；Intel Mac 请保留系统语音。",
      );
    if (mode === "qwen3-asr" && Number.parseInt(this.release, 10) < 23)
      throw Error("Qwen3-ASR 的 MLX 运行时需要 macOS 14 或更新版本。");
    const controller = (this.controller = new AbortController());
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(45 * 60000),
    ]);
    this.state = { state: "running", mode, startedAt: this.now() };
    const phases = Object.keys(labels).filter(
      (phase) => mode === "tts" || phase !== "source",
    );
    const emptyTransfer = {
      bytes: 0,
      total: 0,
      file: "",
      filesDone: 0,
      activeFiles: 0,
    };
    const step = (phase) => {
      signal.throwIfAborted();
      this.publish({
        phase,
        phaseIndex: phases.indexOf(phase) + 1,
        phaseCount: phases.length,
        message: labels[phase],
        detail: "",
        ...emptyTransfer,
      });
    };
    const owned = path.join(this.root, `${mode}-${VERSION}-${this.arch}`);
    const model = path.join(owned, "model"),
      repo = path.join(owned, "CosyVoice");
    const python = path.join(owned, "env", "bin", "python");
    const settings =
      mode !== "tts"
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
              mode === "asr"
                ? "configuration.json"
                : mode === "qwen3-asr"
                  ? "config.json"
                  : "cosyvoice3.yaml",
            ),
          );
          if (mode === "tts") await fs.access(path.join(repo, "cosyvoice"));
          if (mode === "qwen3-asr") {
            for (const name of [
              "model.safetensors",
              "vocab.json",
              "merges.txt",
              "tokenizer_config.json",
            ])
              await fs.access(path.join(model, name));
          }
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
      const reserve = (mode === "tts" ? 16 : 8) * 1024 ** 3;
      const available = Number(disk.bavail) * Number(disk.bsize);
      if (!Number.isFinite(available) || available < 0)
        throw Error(
          "无法确认安装磁盘的可用空间，请稍后重试；未开始下载，原语音设置不变。",
        );
      if (available < reserve)
        throw Error(
          `安装磁盘当前可用 ${(available / 1024 ** 3).toFixed(1)} GiB；本安装器预留 ${reserve / 1024 ** 3} GiB，至少还需腾出 ${(Math.ceil(((reserve - available) / 1024 ** 3) * 10) / 10).toFixed(1)} GiB。这是模型、依赖和临时缓存的磁盘预算，不是内存要求，也不是模型本身的大小。未开始下载；可以继续使用系统朗读。`,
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
      // Limit renderer traffic even when pip or concurrent model files are
      // noisy. Flush the last receipt and fence callbacks to this operation.
      const track = async (operation, initial) => {
        this.publish({ ...emptyTransfer, detail: "", ...initial });
        let active = true,
          pending,
          timer,
          last = 0;
        const flush = () => {
          clearTimeout(timer);
          timer = null;
          if (
            active &&
            !signal.aborted &&
            this.controller === controller &&
            pending
          ) {
            this.publish(pending);
            pending = null;
            last = this.now();
          }
        };
        const report = (value) => {
          if (!active || signal.aborted || this.controller !== controller)
            return;
          pending = { ...pending, ...value };
          if (this.now() - last >= 300) flush();
          else timer ||= setTimeout(flush, 300);
        };
        try {
          return await operation(report);
        } finally {
          flush();
          active = false;
          clearTimeout(timer);
        }
      };
      const run = (exe, args) =>
        track((report) =>
          this.run(exe, args, {
            cwd: owned,
            env,
            signal,
            onOutput: (detail) => report({ detail: safeDetail(detail) }),
            onProgress: (value) => report(value),
          }),
        );
      const get = (source, file) =>
        track(
          (report) =>
            this.download(source, file, {
              signal,
              progress: (bytes, total) => report({ bytes, total }),
              onStatus: (detail) => report({ detail }),
            }),
          { file: path.basename(file) },
        );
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
      if (mode === "qwen3-asr") {
        const wheel = path.join(cache, "mlx_qwen3_asr-0.4.4-py3-none-any.whl");
        await get(SOURCES.qwen, wheel);
        await run(uv, [
          ...pip,
          wheel,
          "mlx==0.30.6",
          "numpy==1.26.4",
          "scipy==1.14.1",
          "modelscope==1.40.3",
          "huggingface-hub==0.36.0",
          "regex==2024.11.6",
        ]);
      } else if (mode === "asr") {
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
          .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, " ")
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
            : mode === "qwen3-asr"
              ? "Qwen3-ASR 0.6B 已安装并通过离线加载 / 增量接口检查。保存设置后可试用；真机速度和准确率需对照测试。"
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
