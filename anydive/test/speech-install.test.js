const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const {
  SpeechInstaller,
  download,
  command,
  allowedURL,
  safeDetail,
  VERSION,
} = require("../app/speech-install");
async function directory(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "speech install "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
async function fixture(t, options = {}) {
  const root = await directory(t),
    calls = [],
    states = [],
    downloads = [];
  const installer = new SpeechInstaller(root, {
    platform: "darwin",
    arch: "arm64",
    release: "23.0.0",
    space: async () => ({ bavail: 20 * 1024 ** 3, bsize: 1 }),
    onState: (s) => states.push({ ...s }),
    download: async (...args) => {
      downloads.push(args);
      await fs.writeFile(args[1], "fixture");
    },
    run: async (exe, args, settings) => {
      settings.signal.throwIfAborted();
      calls.push({ exe, args, settings });
      if (exe === "/usr/bin/tar") {
        const target = args.at(-1);
        if (target.includes("uv-arm64"))
          await fs.writeFile(path.join(target, "uv"), "fixture");
        if (target.endsWith("CosyVoice")) {
          await fs.mkdir(path.join(target, "cosyvoice"), { recursive: true });
          await fs.writeFile(
            path.join(target, "requirements.txt"),
            "--extra-index-url https://unsafe-index.example/\nnumpy==1.26.4\n",
          );
        }
      } else if (args[0] === "venv") {
        await fs.mkdir(path.join(args.at(-1), "bin"), { recursive: true });
        await fs.writeFile(path.join(args.at(-1), "bin", "python"), "fixture");
      } else if (args[1] === "download") {
        await fs.mkdir(path.join(settings.cwd, "model"), { recursive: true });
        await fs.writeFile(
          path.join(
            settings.cwd,
            "model",
            args[2] === "asr"
              ? "configuration.json"
              : args[2] === "qwen3-asr"
                ? "config.json"
                : "cosyvoice3.yaml",
          ),
          "fixture",
        );
      }
      if (args[1] === "download" && args[2] === "qwen3-asr")
        for (const name of [
          "model.safetensors",
          "vocab.json",
          "merges.txt",
          "tokenizer_config.json",
        ])
          await fs.writeFile(path.join(settings.cwd, "model", name), "fixture");
      if (options.afterRun) await options.afterRun(exe, args, settings);
    },
    ...options.overrides,
  });
  return { root, installer, calls, states, downloads };
}
test("explicit ASR installation owns its runtime and paths, verifies before ready, and reuses a completed install", async (t) => {
  const f = await fixture(t);
  assert.equal(f.calls.length, 0, "constructing/status does not install");
  const settings = await f.installer.start("asr");
  assert(settings.asrPython.startsWith(f.root));
  assert(settings.asrModel.startsWith(f.root));
  assert.equal(
    settings.asr,
    undefined,
    "installer does not change runtime config",
  );
  assert.equal(f.installer.state.state, "ready");
  assert.equal(f.calls.at(-1).args[1], "verify");
  assert(f.calls.some((c) => c.args.includes("--managed-python")));
  assert(
    f.calls.every((c) =>
      c.settings.env.UV_PYTHON_INSTALL_DIR.startsWith(f.root),
    ),
  );
  assert(
    f.calls.every((c) => c.settings.env.UV_PYTHON_BIN_DIR.startsWith(f.root)),
  );
  const oldCalls = f.calls.length,
    oldDownloads = f.downloads.length;
  assert.deepEqual(await f.installer.start("asr"), settings);
  assert.equal(f.calls.length, oldCalls);
  assert.equal(f.downloads.length, oldDownloads);
});
test("CosyVoice uses pinned sources and CPU requirements without CUDA indexes or automatic voice consent", async (t) => {
  const f = await fixture(t);
  const result = await f.installer.start("tts");
  assert.equal(f.downloads.length, 3);
  for (const [source] of f.downloads)
    assert.match(source.sha256, /^[a-f0-9]{64}$/);
  assert.equal(result.tts, undefined);
  assert.equal(result.voiceConsent, undefined);
  assert.equal(result.promptWav, undefined);
  const install = f.calls.find((c) => c.args[0] === "pip");
  const requirements = await fs.readFile(install.args.at(-1), "utf8");
  assert.doesNotMatch(requirements, /extra-index|unsafe-index/);
  assert.match(requirements, /numpy==1.26.4/);
  assert(install.args.includes("https://pypi.org/simple"));
});
test("failure cannot bless an incomplete environment; retry keeps partial files without deleting user data", async (t) => {
  let fail = true;
  const f = await fixture(t, {
    afterRun: async (_, args) => {
      if (args[1] === "verify" && fail) throw Error("load failed");
    },
  });
  await fs.writeFile(path.join(f.root, "user-owned-note"), "keep");
  await assert.rejects(f.installer.start("asr"), /load failed/);
  const receipt = path.join(f.root, `asr-${VERSION}-arm64`, "ready.json");
  await assert.rejects(fs.access(receipt));
  assert.equal(f.installer.state.state, "failed");
  fail = false;
  await f.installer.start("asr");
  await fs.access(receipt);
  assert.equal(
    await fs.readFile(path.join(f.root, "user-owned-note"), "utf8"),
    "keep",
  );
});
test("insufficient disk and unsupported platforms fail before downloads", async (t) => {
  for (const overrides of [
    { space: async () => ({ bavail: 1, bsize: 1 }) },
    { platform: "linux" },
  ]) {
    const f = await fixture(t, { overrides });
    await assert.rejects(f.installer.start("asr"));
    assert.equal(f.downloads.length, 0);
  }
  const f = await fixture(t, { overrides: { arch: "x64" } });
  await assert.rejects(f.installer.start("tts"), /Apple 芯片/);
  assert.equal(f.downloads.length, 0);
  await assert.rejects(f.installer.start("../../oops"));
});

test("CosyVoice disk refusal reports measured free space and shortage, not a RAM/model-size requirement", async (t) => {
  const f = await fixture(t, {
    overrides: { space: async () => ({ bavail: 10.25 * 1024 ** 3, bsize: 1 }) },
  });
  await assert.rejects(f.installer.start("tts"), (error) => {
    assert.match(error.message, /当前可用 10.3 GiB/);
    assert.match(error.message, /本安装器预留 16 GiB/);
    assert.match(error.message, /还需腾出 5.8 GiB/);
    assert.match(error.message, /不是内存要求/);
    return true;
  });
  assert.equal(f.downloads.length, 0);
  assert.equal(f.calls.length, 0);
  assert.equal(f.installer.state.settings, undefined);
  f.installer.space = async () => ({ bavail: NaN, bsize: 1 });
  await assert.rejects(f.installer.start("tts"), /无法确认/);
  assert.equal(f.downloads.length, 0);
});
test("one in-flight install and cancellation are fenced; a late successful verifier cannot write ready", async (t) => {
  const f = await fixture(t);
  const original = f.installer.download;
  let entered;
  const started = new Promise((r) => (entered = r));
  f.installer.download = async (_, __, { signal }) => {
    entered();
    await new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(signal.reason), {
        once: true,
      }),
    );
  };
  const pending = f.installer.start("asr");
  await started;
  await assert.rejects(f.installer.start("tts"), /已有/);
  f.installer.cancel();
  assert.equal(await pending, null);
  assert.equal(f.installer.state.state, "cancelled");
  f.installer.download = original;
  const run = f.installer.run;
  f.installer.run = async (...args) => {
    await run(...args);
    if (args[1][1] === "verify") f.installer.cancel();
  };
  assert.equal(await f.installer.start("asr"), null);
  await assert.rejects(
    fs.access(path.join(f.root, `asr-${VERSION}-arm64`, "ready.json")),
  );
});
test("downloads check fixed SHA256, enforce HTTPS destinations, cache only complete archives, and delete partial failures", async (t) => {
  const root = await directory(t),
    file = path.join(root, "archive");
  const contents = Buffer.from("official fixture");
  const source = {
    url: "https://github.com/a/b/archive.tar.gz",
    sha256: crypto.createHash("sha256").update(contents).digest("hex"),
  };
  let count = 0;
  const options = {
    signal: new AbortController().signal,
    fetch: async () => {
      count++;
      return new Response(contents);
    },
  };
  await download(source, file, options);
  assert.deepEqual(await fs.readFile(file), contents);
  await download(source, file, options);
  assert.equal(count, 1);
  await assert.rejects(
    download({ ...source, sha256: "0".repeat(64) }, file, options),
    /校验/,
  );
  await assert.rejects(fs.access(file + ".part"));
  assert.equal(allowedURL("http://github.com/x"), false);
  assert.equal(allowedURL("https://github.com.evil.test/x"), false);
  assert.equal(allowedURL("https://user:pass@github.com/x"), false);
  await fs.rm(file);
  await assert.rejects(
    download(source, file, {
      ...options,
      fetch: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://unknown.example/payload" },
        }),
    }),
    /来源检查/,
  );
});
test("installer process has no shell and cancellation terminates its process group", async () => {
  const child = new EventEmitter(),
    launches = [],
    signals = [];
  child.pid = 4321;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const c = new AbortController();
  const pending = command("/local path/uv", ["venv", "/local path/env"], {
    signal: c.signal,
    spawn: (...args) => {
      launches.push(args);
      return child;
    },
    kill: (pid, signal) => {
      signals.push([pid, signal]);
      queueMicrotask(() => child.emit("close", null));
    },
  });
  c.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(launches[0][2].shell, false);
  assert.equal(launches[0][2].detached, true);
  assert.deepEqual(signals[0], [4321, "SIGTERM"]);
});
test("installer status omits credential URLs and private filesystem paths", () => {
  const value = safeDetail(
    "password=secret\nhttps://someone:secret@host/\n/Users/private/Library/Application Support/model",
  );
  assert.doesNotMatch(value, /secret|someone|\/Users\/private/);
});

test("installation IPC requires the trusted settings frame and native consent; status/decline never construct an installer", async () => {
  const vm = require("node:vm");
  const source = await fs.readFile(require.resolve("../app/main"), "utf8");
  const handlers = {},
    starts = [],
    prompts = [],
    created = [];
  let response = 0;
  const ctx = {
    mac: true,
    busy: false,
    callMode: false,
    voice: false,
    narrator: { speaking: false },
    experimentalProbe: null,
    bar: {},
    path,
    process: { arch: "arm64" },
    app: { getPath: () => "/private-app" },
    ui: () => {},
    checkBarSender: (event) => {
      if (!event.trusted) throw Error("Untrusted");
    },
    ipcMain: { handle: (name, fn) => (handlers[name] = fn) },
    dialog: {
      showMessageBox: async (_, prompt) => {
        prompts.push(prompt);
        return { response };
      },
    },
    require: () => ({
      SpeechInstaller: class {
        constructor(...args) {
          created.push(args);
          this.state = { state: "idle" };
        }
        start(mode) {
          starts.push(mode);
          return { asrModel: "/managed/model" };
        }
        cancel() {}
      },
    }),
  };
  vm.createContext(ctx);
  vm.runInContext(
    source.slice(
      source.indexOf("let speechInstaller ="),
      source.indexOf("let experimentalProbe ="),
    ),
    ctx,
  );
  const handler = handlers.experimentalSpeechInstall;
  assert.equal(
    (await handler({ trusted: true }, { action: "status" })).state,
    "idle",
  );
  assert.equal(created.length, 0);
  await assert.rejects(
    handler({}, { action: "install", mode: "asr" }),
    /Untrusted/,
  );
  assert.equal(prompts.length, 0);
  assert.equal(
    await handler({ trusted: true }, { action: "install", mode: "asr" }),
    null,
  );
  assert.equal(created.length, 0);
  response = 1;
  await handler({ trusted: true }, { action: "install", mode: "asr" });
  assert.deepEqual(starts, ["asr"]);
  assert.equal(prompts[0].defaultId, 0);
  assert.match(prompts[0].detail, /GitHub、PyPI、ModelScope/);
  response = 0;
  await handler({ trusted: true }, { action: "install", mode: "qwen3-asr" });
  assert.deepEqual(
    starts,
    ["asr"],
    "declining Qwen cannot download or change settings",
  );
  assert.match(prompts.at(-1).detail, /社区 mlx-qwen3-asr.*macOS 14/);
  assert.match(prompts.at(-1).detail, /8 GiB/);
  response = 1;
  await handler({ trusted: true }, { action: "install", mode: "qwen3-asr" });
  assert.deepEqual(starts, ["asr", "qwen3-asr"]);
  ctx.process.arch = "x64";
  await assert.rejects(
    handler({ trusted: true }, { action: "install", mode: "qwen3-asr" }),
    /Apple 芯片/,
  );
  ctx.process.arch = "arm64";
  ctx.callMode = true;
  await assert.rejects(
    handler({ trusted: true }, { action: "install", mode: "tts" }),
    /先停止/,
  );
  assert.deepEqual(starts, ["asr", "qwen3-asr"]);
});

test("progress has honest step counts, live dependency output, model bytes, and ignores late callbacks", async (t) => {
  const late = [];
  const f = await fixture(t, {
    afterRun: async (_, args, options) => {
      late.push(options);
      if (args[0] === "pip")
        options.onOutput("Installing torch\npassword=private");
      if (args[1] === "download") {
        options.onProgress({
          bytes: 50,
          total: 100,
          file: "model.pt",
          filesDone: 2,
          activeFiles: 1,
        });
        options.onProgress({
          bytes: 100,
          total: 100,
          file: "model.pt",
          filesDone: 3,
          activeFiles: 0,
        });
      }
    },
  });
  await f.installer.start("asr");
  assert(
    f.states.every(
      (row) => row.startedAt > 0 && row.updatedAt >= row.startedAt,
    ),
  );
  assert(
    f.states.some(
      (row) =>
        row.phase === "model" && row.phaseIndex === 5 && row.phaseCount === 6,
    ),
  );
  assert(
    f.states.some(
      (row) =>
        row.phase === "dependencies" && /Installing torch/.test(row.detail),
    ),
  );
  assert(!f.states.some((row) => /private/.test(row.detail)));
  assert(
    f.states.some(
      (row) =>
        row.phase === "model" && row.bytes === 100 && row.filesDone === 3,
    ),
  );
  assert(
    f.states.some(
      (row) => row.phase === "verify" && row.bytes === 0 && row.file === "",
    ),
  );
  const revision = f.installer.state.revision;
  for (const options of late) {
    options.onOutput("late stale output");
    options.onProgress({ bytes: 999, total: 999 });
  }
  assert.equal(f.installer.state.revision, revision);
  await f.installer.start("tts");
  assert(
    f.states.some(
      (row) =>
        row.mode === "tts" &&
        row.phase === "verify" &&
        row.phaseIndex === 7 &&
        row.phaseCount === 7,
    ),
  );
});

test("noisy dependency output is coalesced, flushed, and stops at cancellation", async (t) => {
  let late;
  const f = await fixture(t, {
    afterRun: async (_, args, options) => {
      if (args[0] !== "pip") return;
      late = options.onOutput;
      for (let i = 0; i < 2000; i++) options.onOutput(`dependency ${i}`);
      f.installer.cancel();
      options.onOutput("cancelled-output");
    },
  });
  assert.equal(await f.installer.start("asr"), null);
  const revision = f.installer.state.revision;
  late("too late");
  assert.equal(f.installer.state.revision, revision);
  assert.equal(f.installer.state.state, "cancelled");
  assert(f.states.filter((row) => /dependency/.test(row.detail)).length < 5);
  assert(!f.states.some((row) => row.detail === "cancelled-output"));
});

test("command progress handles UTF-8 chunk boundaries, concurrent stderr, allowlists and final unterminated lines", async () => {
  const child = new EventEmitter(),
    progress = [],
    output = [];
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const pending = command("fixture", [], {
    signal: new AbortController().signal,
    spawn: () => child,
    onProgress: (value) => progress.push(value),
    onOutput: (value) => output.push(value),
  });
  const packet = Buffer.from(
    'ANYDIVE_INSTALL_PROGRESS {"file":"/Users/private/模型.pt","bytes":50,"total":100,"state":"ready","settings":{"evil":true}}\n',
  );
  const split = packet.indexOf(Buffer.from("模型")) + 1;
  child.stdout.write(packet.subarray(0, split));
  child.stderr.write(
    "installing dep password=private https://user:pass@host/path\r",
  );
  child.stdout.write(packet.subarray(split));
  child.stdout.write(
    'ANYDIVE_INSTALL_PROGRESS {"bytes":-1,"total":"999","activeFiles":1}\n',
  );
  child.stdout.write("ANYDIVE_INSTALL_PROGRESS broken-json\n");
  child.stdout.write("load finished");
  child.emit("close", 0);
  await pending;
  assert.deepEqual(progress, [
    { file: "模型.pt", bytes: 50, total: 100 },
    { activeFiles: 1 },
  ]);
  assert.equal(output.at(-1), "load finished");
  assert.doesNotMatch(output.join("\n"), /private|user:pass|ANYDIVE/);
});

test("official source fallback is bounded and preserves checksum and real file progress", async (t) => {
  const root = await directory(t),
    file = path.join(root, "archive");
  const contents = Buffer.from("official payload");
  const source = {
    url: "https://codeload.github.com/official/repo/legacy.tar.gz/commit",
    fallback: "https://api.github.com/repos/official/repo/tarball/commit",
    sha256: crypto.createHash("sha256").update(contents).digest("hex"),
  };
  const calls = [],
    states = [];
  const options = {
    signal: new AbortController().signal,
    fetch: async (url) => {
      calls.push(url);
      return calls.length === 1
        ? new Response(null, { status: 502 })
        : new Response(contents, {
            headers: { "content-length": String(contents.length) },
          });
    },
    progress: (...args) => states.push(args),
  };
  await download(source, file, options);
  assert.deepEqual(calls, [source.url, source.fallback]);
  assert.deepEqual(states.at(-1), [contents.length, contents.length]);
  assert.deepEqual(await fs.readFile(file), contents);
  await download(source, file, options);
  assert.equal(calls.length, 2, "verified cache needs no download");
  await fs.rm(file);
  calls.length = 0;
  await assert.rejects(
    download(source, file, {
      ...options,
      fetch: async (url) => {
        calls.push(url);
        return new Response("corrupt archive");
      },
    }),
    /校验/,
  );
  assert.equal(
    calls.length,
    1,
    "checksum failure must not silently try other sources",
  );
});

test("HTTP/rate-limit/network failures identify the host without exposing response bodies or credentials", async (t) => {
  const root = await directory(t);
  const source = {
    url: "https://api.github.com/archive",
    sha256: "0".repeat(64),
  };
  await assert.rejects(
    download(source, path.join(root, "file"), {
      signal: new AbortController().signal,
      fetch: async () =>
        new Response("sensitive body", {
          status: 403,
          headers: { "x-ratelimit-remaining": "0", "retry-after": "60" },
        }),
    }),
    (error) => {
      assert.match(error.message, /api.github.com.*HTTP 403.*限流.*60 秒/);
      assert.doesNotMatch(error.message, /sensitive body/);
      return true;
    },
  );
  await assert.rejects(
    download(source, path.join(root, "file"), {
      signal: new AbortController().signal,
      fetch: async () => {
        throw new TypeError("https://user:secret@host", {
          cause: { code: "ECONNRESET" },
        });
      },
    }),
    (error) => {
      assert.match(error.message, /api.github.com.*ECONNRESET/);
      assert.doesNotMatch(error.message, /secret/);
      return true;
    },
  );
});

test("cancellation during source download neither falls back nor retains partial archives", async (t) => {
  const root = await directory(t),
    controller = new AbortController();
  let calls = 0;
  await assert.rejects(
    download(
      {
        url: "https://codeload.github.com/archive",
        fallback: "https://api.github.com/archive",
        sha256: "0".repeat(64),
      },
      path.join(root, "archive"),
      {
        signal: controller.signal,
        fetch: async () => {
          calls++;
          controller.abort();
          throw controller.signal.reason;
        },
      },
    ),
    { name: "AbortError" },
  );
  assert.equal(calls, 1);
  assert.deepEqual(await fs.readdir(root), []);
});

test("Qwen installs independently with a pinned community runtime, no Torch and an offline streaming verifier", async (t) => {
  const f = await fixture(t);
  const funasr = await f.installer.start("asr");
  const qwen = await f.installer.start("qwen3-asr");
  assert.notEqual(funasr.asrModel, qwen.asrModel);
  assert.equal(qwen.asr, undefined, "installation does not commit preferences");
  assert(qwen.asrPython.includes("qwen3-asr-"));
  const pip = f.calls.find((c) => c.args.includes("mlx==0.30.6"));
  assert(pip);
  assert(
    pip.args.some((a) => a.endsWith("mlx_qwen3_asr-0.4.4-py3-none-any.whl")),
  );
  assert(!pip.args.some((a) => /torch|vllm|pyannote/.test(a)));
  const wheel = f.downloads.find(([source]) =>
    source.url.includes("pythonhosted.org"),
  );
  assert.equal(
    wheel[0].sha256,
    "37e7db641c93e7eff9880af856d7492800e5559006671b5fa837184166d35630",
  );
  assert.deepEqual(f.calls.at(-1).args.slice(1, 3), ["verify", "qwen3-asr"]);
  assert.equal(f.installer.state.mode, "qwen3-asr");
  const calls = f.calls.length;
  assert.deepEqual(await f.installer.start("qwen3-asr"), qwen);
  assert.equal(f.calls.length, calls);
  assert.deepEqual(await f.installer.start("asr"), funasr);
  await fs.unlink(path.join(qwen.asrModel, "model.safetensors"));
  await f.installer.start("qwen3-asr");
  assert(
    f.calls.length > calls,
    "missing weights cannot reuse a ready receipt",
  );
});

test("Qwen refuses Intel/Rosetta, old macOS and non-Mac before installing anything", async (t) => {
  for (const overrides of [
    { arch: "x64" },
    { release: "22.6.0" },
    { platform: "linux" },
  ]) {
    const f = await fixture(t, { overrides });
    await assert.rejects(f.installer.start("qwen3-asr"), /Apple|macOS/);
    assert.equal(f.downloads.length, 0);
    assert.equal(f.calls.length, 0);
  }
});

test("failed Qwen verification preserves the working FunASR installation and cancellation never writes ready", async (t) => {
  let fail = false;
  const f = await fixture(t, {
    afterRun: async (_, args) => {
      if (fail && args[1] === "verify" && args[2] === "qwen3-asr")
        throw Error("Metal streaming load failed");
    },
  });
  const old = await f.installer.start("asr");
  fail = true;
  await assert.rejects(f.installer.start("qwen3-asr"), /Metal streaming/);
  await assert.rejects(
    fs.access(path.join(f.root, `qwen3-asr-${VERSION}-arm64`, "ready.json")),
  );
  assert.deepEqual(await f.installer.start("asr"), old);
  fail = false;
  const run = f.installer.run;
  f.installer.run = async (...args) => {
    await run(...args);
    if (args[1][1] === "verify" && args[1][2] === "qwen3-asr")
      f.installer.cancel();
  };
  assert.equal(await f.installer.start("qwen3-asr"), null);
  await assert.rejects(
    fs.access(path.join(f.root, `qwen3-asr-${VERSION}-arm64`, "ready.json")),
  );
  assert.deepEqual(await f.installer.start("asr"), old);
});
