// Runs only on a disposable GitHub-hosted desktop runner with a fresh account.
// Uses the unmodified official OpenLess app and a loopback ASR fixture. This
// checks the application integration, not speech recognition accuracy or TCC.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { WebSocketServer, WebSocket } = require("ws");
const { OpenlessSpeech, audioFrame } = require("../app/openless-speech");
const { NativeDictation } = require("../app/native-dictation");

async function main() {
  assert.ok(["darwin", "win32"].includes(process.platform));
  const mac = process.platform === "darwin";
  assert.equal(process.env.GITHUB_ACTIONS, "true");
  assert.equal(process.env.RUNNER_ENVIRONMENT, "github-hosted");
  const bundle = process.env.OPENLESS_TEST_APP;
  assert.ok(
    bundle?.toLowerCase().endsWith(mac ? ".app" : ".exe"),
    "OPENLESS_TEST_APP must name the test application",
  );
  const support = mac
    ? path.join(os.homedir(), "Library", "Application Support")
    : process.env.APPDATA;
  const data = path.join(support, "OpenLess");
  const config = path.join(support, "com.openless.app");
  const legacy = mac ? path.join(os.homedir(), ".openless") : data;
  for (const dir of new Set([data, config, legacy])) {
    assert.equal(
      fs.existsSync(dir),
      false,
      `Refusing existing OpenLess data: ${dir}`,
    );
  }

  let failure, app, adapter, speech;
  const allSpeech = [];
  const rounds = [];
  const captions = [];
  const finals = [];
  const cases = [
    { interim: "😀打开白", revision: "😀打开百度", text: "打开百度" },
    { interim: "再打开", revision: "再打开日历", text: "再打开日历" },
    {
      interim: "这句会取消",
      revision: "这句会取消",
      text: "不能执行的旧指令",
      hold: true,
    },
    { interim: "取消后重来", revision: "取消后重来", text: "取消后重来" },
    {
      interim: "服务中断",
      revision: "服务中断",
      text: "不能执行的半句",
      hold: true,
    },
  ];
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const fail = (error) => {
    failure ??= error instanceof Error ? error : Error(String(error));
  };
  const until = async (check, label, timeout = 15000) => {
    const deadline = Date.now() + timeout;
    while (!check()) {
      if (failure) throw failure;
      if (Date.now() >= deadline) throw Error(`Timed out: ${label}`);
      await delay(25);
    }
    if (failure) throw failure;
  };
  wss.on("error", fail);
  wss.on("connection", (socket, request) => {
    const sample = cases[rounds.length];
    if (!sample) {
      fail("Unexpected ASR connection");
      return socket.close();
    }
    const round = { ...sample, socket, audio: [], finished: false };
    rounds.push(round);
    const send = (value) => {
      if (socket.readyState === WebSocket.OPEN)
        socket.send(JSON.stringify(value));
    };
    round.reply = () => {
      send({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "fixture",
        transcript: round.text,
      });
      send({ type: "session.finished" });
    };
    socket.on("error", fail);
    socket.on("message", (bytes) => {
      try {
        assert.equal(
          request.headers.authorization,
          "Bearer anydive-local-fixture",
        );
        const message = JSON.parse(bytes.toString());
        if (message.type === "session.update") {
          assert.equal(message.session.input_audio_format, "pcm");
          send({ type: "session.updated" });
        } else if (message.type === "input_audio_buffer.append") {
          round.audio.push(Buffer.from(message.audio, "base64"));
          send({
            type: "conversation.item.input_audio_transcription.text",
            item_id: "fixture",
            text: round.audio.length === 1 ? round.interim : round.revision,
          });
        } else if (message.type === "session.finish") {
          round.finished = true;
          if (!round.hold) round.reply();
        }
      } catch (error) {
        fail(error);
      }
    });
  });

  try {
    await until(() => wss.address(), "ASR fixture listening");
    for (const dir of [data, legacy]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(data, "preferences.json"),
      JSON.stringify({
        remoteInputEnabled: true,
        remoteInputPort: 18443,
        activeAsrProvider: "bailian-qwen3-realtime",
        defaultMode: "raw",
        activeStylePackId: "builtin.raw",
        launchAtLogin: false,
        showCapsule: false,
        audioCueOnRecord: false,
        useSystemProxy: false,
        saveAudioHistory: false,
      }),
    );
    fs.writeFileSync(
      path.join(data, "desktop-onboarding.json"),
      JSON.stringify({
        finished: true,
        autostartInitialized: true,
      }),
    );
    // OpenLess's documented legacy import seeds only a dummy key pointing to
    // this process. No real user's keychain or application data is read.
    fs.writeFileSync(
      path.join(legacy, "credentials.json"),
      JSON.stringify({
        version: 1,
        active: { asr: "bailian-qwen3-realtime", llm: "ark" },
        providers: {
          asr: {
            "bailian-qwen3-realtime": {
              apiKey: "anydive-local-fixture",
              baseURL: `ws://127.0.0.1:${wss.address().port}/realtime`,
              model: "qwen3-asr-flash-realtime",
            },
          },
          llm: {},
        },
      }),
      { mode: 0o600 },
    );
    const executable = mac
      ? execFileSync(
          "/usr/libexec/PlistBuddy",
          [
            "-c",
            "Print :CFBundleExecutable",
            path.join(bundle, "Contents", "Info.plist"),
          ],
          { encoding: "utf8" },
        ).trim()
      : bundle;
    const log = fs.openSync(
      path.join(process.env.RUNNER_TEMP, "openless-app.log"),
      "w",
    );
    app = spawn(
      mac ? path.join(bundle, "Contents", "MacOS", executable) : executable,
      [],
      {
        stdio: ["ignore", log, log],
      },
    );
    fs.closeSync(log);
    app.on("error", fail);
    app.on("exit", (code, signal) => {
      if (!app.stopping) fail(`OpenLess exited (${code}, ${signal})`);
    });
    const identityPath = path.join(config, "remote-tls-identity-v1.json");
    const pinPath = path.join(config, "remote-input-pin.txt");
    await until(
      () => fs.existsSync(identityPath) && fs.existsSync(pinPath),
      "OpenLess remote server startup",
      60000,
    );
    const der = Buffer.from(JSON.parse(fs.readFileSync(identityPath)).ca_cert);
    const options = {
      address: "https://127.0.0.1:18443",
      fingerprint: createHash("sha256").update(der).digest("hex"),
      pin: fs.readFileSync(pinPath, "utf8").trim(),
    };
    const connect = async () => {
      const client = new OpenlessSpeech(options);
      allSpeech.push(client);
      await client.ready;
      return client;
    };
    // Detect insertion-side clipboard mutations while set_insert is disabled.
    const clipboard = "AnyDive OpenLess integration clipboard sentinel";
    if (mac) execFileSync("pbcopy", [], { input: clipboard });
    else
      execFileSync("powershell.exe", [
        "-NoProfile",
        "-Command",
        "Set-Clipboard -Value 'AnyDive OpenLess integration clipboard sentinel'",
      ]);
    speech = await connect();
    adapter = new NativeDictation(
      speech,
      { close() {} },
      {
        begin() {},
        clear() {},
        mergeMs: 0,
        caption: (text) => captions.push(text),
        final: (text) => finals.push(text),
        error: fail,
      },
    );
    const pcm = Buffer.alloc(960);
    for (let i = 0; i < 480; i++)
      pcm.writeInt16LE(
        Math.round(8000 * Math.sin((2 * Math.PI * i) / 60)),
        i * 2,
      );
    const silence = Buffer.alloc(960);
    const speak = async (index) => {
      // Deterministic VAD decisions; all PCM and text traverse the real app.
      for (let i = 0; i < 30; i++) {
        adapter.process(pcm, 0.9);
        await delay(20);
      }
      await until(
        () => captions.includes(cases[index].revision),
        "live revised caption",
      );
      assert.equal(
        finals.length,
        index < 2 ? index : 2,
        "provisional caption executed",
      );
      if (index === 0) {
        const rivalEvents = [];
        const rival = await connect();
        rival.onEvent = (event) => rivalEvents.push(event);
        rival.begin(500);
        await until(
          () => rivalEvents.some((event) => event.type === "error"),
          "competing recording refused",
        );
        assert.equal(
          rivalEvents.some((event) => event.type === "final"),
          false,
        );
        assert.equal(
          rounds.length,
          1,
          "competing client replaced the current ASR session",
        );
      }
      for (let i = 0; i < 18; i++) {
        adapter.process(silence, 0);
        await delay(20);
      }
      await until(() => rounds[index]?.finished, "ASR received stop");
    };
    for (let index = 0; index < 2; index++) {
      await speak(index);
      await until(() => finals.length === index + 1, "final transcript");
      assert.equal(finals[index], cases[index].text);
      const wire = Buffer.concat(rounds[index].audio);
      assert.equal(
        wire.length,
        48 * 640,
        "audio was lost or duplicated inside OpenLess",
      );
      const first = audioFrame(
        "00112233-4455-6677-8899-aabbccddeeff",
        0n,
        pcm,
      ).subarray(28);
      assert.deepEqual(
        wire.subarray(0, 640),
        first,
        "OpenLess ASR received different PCM",
      );
    }
    console.log(
      "PASS: pairing, revised captions, exact PCM, busy isolation, two consecutive final commands",
    );

    // Cancellation while the ASR result is pending must discard that result,
    // and another utterance must work on the same AnyDive listening session.
    await speak(2);
    adapter.invalidate();
    rounds[2].reply();
    await speak(3);
    await until(() => finals.length === 3, "recognition after cancellation");
    assert.deepEqual(finals, [cases[0].text, cases[1].text, cases[3].text]);
    const copied = mac
      ? execFileSync("pbpaste", { encoding: "utf8" })
      : execFileSync(
          "powershell.exe",
          ["-NoProfile", "-Command", "Get-Clipboard -Raw"],
          { encoding: "utf8" },
        ).trimEnd();
    assert.equal(copied, clipboard);
    console.log(
      "PASS: cancel during finalization, stale result discarded, next round succeeds, clipboard untouched",
    );
    await adapter.close();

    // Server shutdown must fail without finalizing provisional text.
    const disconnected = [];
    const last = await connect();
    last.onEvent = (event) => disconnected.push(event);
    last.begin(100);
    await until(() => last.audio(100, pcm), "last recording start");
    for (let i = 0; i < 20; i++) last.audio(100, pcm);
    await until(
      () => disconnected.some((event) => event.type === "partial"),
      "caption before disconnect",
    );
    app.stopping = true;
    app.kill("SIGTERM");
    await until(
      () => disconnected.some((event) => event.type === "error"),
      "server shutdown detected",
    );
    assert.equal(
      disconnected.some((event) => event.type === "final"),
      false,
    );
    console.log(
      "PASS: actual application shutdown stops listening without executing draft",
    );
    console.log(
      "Recognition engine is a loopback fixture. Recognition quality and microphone permissions are not measured.",
    );
  } finally {
    await adapter?.close();
    for (const client of allSpeech) client.close();
    if (app) {
      app.stopping = true;
      app.kill("SIGTERM");
    }
    for (const client of wss.clients) client.terminate();
    wss.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
