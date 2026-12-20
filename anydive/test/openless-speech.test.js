const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const {
  OpenlessSpeech,
  audioFrame,
  certificate,
  inspectOpenless,
} = require("../app/openless-speech");
const {
  openlessAddress,
  openlessCredentials,
  openlessSettings,
  saveOpenless,
} = require("../app/openless-settings");
const { NativeDictation } = require("../app/native-dictation");

const options = {
  address: "https://127.0.0.1:8443",
  fingerprint: "ab".repeat(32),
  pin: "123456",
};
const session = "00112233-4455-6677-8899-aabbccddeeff";
const tick = () => new Promise(setImmediate);

async function fixture(t) {
  const sockets = [],
    events = [];
  class Socket extends EventEmitter {
    constructor(url, settings) {
      super();
      Object.assign(this, {
        url,
        settings,
        readyState: 0,
        bufferedAmount: 0,
        sent: [],
      });
      sockets.push(this);
    }
    send(value) {
      this.sent.push(Buffer.isBuffer(value) ? value : JSON.parse(value));
    }
    close() {
      this.readyState = 3;
      this.emit("close");
    }
    terminate() {
      this.close();
    }
    open() {
      this.readyState = 1;
      this.emit("open");
    }
    message(value) {
      this.emit("message", Buffer.from(JSON.stringify(value)), false);
    }
  }
  const speech = new OpenlessSpeech(options, undefined, {
    WebSocket: Socket,
    certificate: async () => "verified CA",
  });
  speech.onEvent = (event) => events.push(event);
  t.after(() => speech.close());
  await tick();
  const connect = async () => {
    const socket = sockets.at(-1);
    socket.open();
    socket.message({ type: "auth", ok: true });
    await tick();
    return socket;
  };
  const socket = await connect();
  await speech.ready;
  return { speech, sockets, socket, events, connect };
}

test("OpenLess authenticates verified TLS and disables desktop insertion before recording", async (t) => {
  const f = await fixture(t);
  assert.equal(String(f.socket.url), "wss://127.0.0.1:8443/ws");
  assert.equal(f.socket.settings.rejectUnauthorized, true);
  assert.equal(f.socket.settings.followRedirects, false);
  assert.equal(f.socket.settings.ca, "verified CA");
  assert.deepEqual(f.socket.sent, [
    { type: "hello", pin: options.pin, partials: true },
    { type: "set_insert", value: false },
  ]);
  f.speech.begin(1);
  assert.equal(f.speech.audio(1, Buffer.alloc(960)), false);
  let writable = 0;
  f.speech.onWritable = () => writable++;
  f.socket.message({ type: "started", sessionId: session });
  assert.equal(writable, 1);
  assert.equal(f.speech.audio(1, Buffer.alloc(960)), true);
  f.speech.end(1);
  f.speech.end(1);
  assert.deepEqual(
    f.socket.sent.filter((m) => m.type === "stop"),
    [{ type: "stop" }],
  );
  assert.equal(f.speech.audio(1, Buffer.alloc(960)), false);
});

test("OpenLess captions revise Unicode scalar offsets; ASR-final is still not an executable command", async (t) => {
  const f = await fixture(t);
  f.speech.begin(1);
  f.socket.message({ type: "started", sessionId: session });
  f.socket.message({
    type: "partial",
    text: "😀打开白",
    offset: 0,
    final: false,
  });
  f.socket.message({ type: "partial", text: "百度", offset: 3, final: true });
  assert.deepEqual(
    f.events.map((e) => [e.type, e.text]),
    [
      ["partial", "😀打开白"],
      ["partial", "😀打开百度"],
    ],
  );
  f.speech.end(1);
  f.socket.message({ type: "status", kind: "done" });
  assert.equal(f.events.length, 2);
  f.socket.message({ type: "result", text: "打开百度" });
  f.socket.message({ type: "result", text: "重复" });
  assert.deepEqual(f.events.at(-1), { type: "final", id: 1, text: "打开百度" });
  assert.equal(f.events.length, 3);
});

test("cancelled sockets cannot deliver stale results into a later round", async (t) => {
  const f = await fixture(t);
  f.speech.begin(1);
  f.socket.message({ type: "started", sessionId: session });
  f.speech.cancel();
  assert.deepEqual(f.socket.sent.at(-1), { type: "cancel" });
  f.speech.begin(2);
  const next = await f.connect();
  next.message({ type: "started", sessionId: session });
  f.socket.message({ type: "partial", text: "旧字幕", offset: 0 });
  f.socket.message({ type: "result", text: "旧指令" });
  f.speech.end(2);
  next.message({ type: "result", text: "新指令" });
  assert.deepEqual(f.events, [{ type: "final", id: 2, text: "新指令" }]);
});

test("malformed deltas, early results and recognition errors stop instead of executing provisional text", async (t) => {
  for (const message of [
    { type: "partial", offset: 7, text: "不存在的前缀" },
    { type: "partial", offset: -1, text: "坏数据" },
    { type: "result", text: "过早结果" },
    { type: "busy", reason: "sensitive upstream error" },
    { type: "status", kind: "error", message: "sensitive upstream error" },
  ]) {
    const f = await fixture(t);
    f.speech.begin(1);
    f.socket.message({ type: "started", sessionId: session });
    f.socket.message(message);
    assert.equal(f.speech.closed, true);
    assert.equal(f.events.length, 1);
    assert.equal(f.events[0].type, "error");
    assert.doesNotMatch(f.events[0].message, /sensitive/);
  }
});

test("network loss and output backpressure never produce a final transcript", async (t) => {
  const f = await fixture(t);
  f.speech.begin(1);
  f.socket.message({ type: "started", sessionId: session });
  f.socket.bufferedAmount = 256001;
  assert.throws(() => f.speech.audio(1, Buffer.alloc(960)), /fell behind/);
  f.socket.close();
  assert.equal(f.events.at(-1).type, "error");
  assert.equal(f.speech.closed, true);
});

test("cancel during certificate lookup opens no socket and rejects pending readiness", async () => {
  let finish;
  const speech = new OpenlessSpeech(options, undefined, {
    certificate: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    WebSocket: class {
      constructor() {
        assert.fail("cancelled connection opened");
      }
    },
  });
  const rejected = assert.rejects(speech.ready, /Cancelled/);
  await tick();
  speech.close();
  finish("CA");
  await rejected;
  await tick();
});

test("wire audio has the exact session, sequence, 16 kHz length and signed sample conversion", () => {
  const pcm = Buffer.alloc(960);
  for (let i = 0; i < 960; i += 6) {
    pcm.writeInt16LE(-30000, i);
    pcm.writeInt16LE(0, i + 2);
    pcm.writeInt16LE(30000, i + 4);
  }
  const frame = audioFrame(session, 123n, pcm);
  assert.equal(frame.length, 668);
  assert.equal(frame.toString("ascii", 0, 4), "OL20");
  assert.equal(
    frame.subarray(4, 20).toString("hex"),
    session.replaceAll("-", ""),
  );
  assert.equal(frame.readBigUInt64BE(20), 123n);
  for (let i = 28; i < frame.length; i += 4) {
    assert.equal(frame.readInt16LE(i), -20000);
    assert.equal(frame.readInt16LE(i + 2), 20000);
  }
});

test("native lifecycle drains buffered PCM after OpenLess start acknowledgement and continues with a new round", async (t) => {
  const f = await fixture(t),
    captions = [],
    finals = [];
  const adapter = new NativeDictation(
    f.speech,
    { close() {} },
    {
      begin() {},
      caption: (text) => captions.push(text),
      final: (text, metrics) => finals.push([text, metrics.source]),
      error: assert.fail,
      mergeMs: 0,
    },
  );
  t.after(() => adapter.close());
  const pcm = Buffer.alloc(960);
  adapter.process(pcm, 0.9);
  adapter.process(pcm, 0.9);
  for (let i = 0; i < 18; i++) adapter.process(pcm, 0);
  assert.equal(f.socket.sent.filter(Buffer.isBuffer).length, 0);
  f.socket.message({ type: "started", sessionId: session });
  assert.equal(f.socket.sent.filter(Buffer.isBuffer).length, 20);
  assert.deepEqual(f.socket.sent.at(-1), { type: "stop" });
  f.socket.message({ type: "partial", text: "打开日历", offset: 0 });
  f.socket.message({ type: "result", text: "打开日历" });
  assert.deepEqual(finals, [["打开日历", "openless"]]);
  assert.ok(captions.includes("打开日历"));
  adapter.process(pcm, 0.9);
  adapter.process(pcm, 0.9);
  const next = await f.connect();
  next.message({ type: "started", sessionId: session });
  for (let i = 0; i < 18; i++) adapter.process(pcm, 0);
  next.message({ type: "result", text: "切换月份" });
  assert.deepEqual(finals, [
    ["打开日历", "openless"],
    ["切换月份", "openless"],
  ]);
});

test("OpenLess credentials stay encrypted, are destination-bound and can be removed", () => {
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from(s).reverse(),
    decryptString: (s) => Buffer.from(s).reverse().toString(),
  };
  const config = saveOpenless(
    {},
    {
      openlessAddress: options.address,
      openlessFingerprint: options.fingerprint,
      openlessPin: options.pin,
    },
    storage,
  );
  assert.deepEqual(openlessCredentials(config, storage), options);
  assert.equal(openlessSettings(config).openlessPaired, true);
  assert.equal(
    JSON.stringify(openlessSettings(config)).includes(options.pin),
    false,
  );
  assert.equal(
    saveOpenless(config, { openlessPin: "" }, storage).openlessSecret,
    config.openlessSecret,
  );
  assert.equal(
    saveOpenless(config, { openlessAddress: "https://localhost:9443" }, storage)
      .openlessSecret,
    "",
  );
  assert.equal(
    saveOpenless(config, { openlessFingerprint: "cd".repeat(32) }, storage)
      .openlessSecret,
    "",
  );
  assert.equal(
    saveOpenless(config, { openlessForget: true }, storage).openlessSecret,
    "",
  );
  assert.throws(
    () =>
      openlessCredentials(
        { ...config, openlessAddress: "https://localhost:9443" },
        storage,
      ),
    /Configure/,
  );
  assert.throws(
    () =>
      saveOpenless(
        {},
        { openlessPin: options.pin, openlessFingerprint: options.fingerprint },
        { ...storage, getSelectedStorageBackend: () => "basic_text" },
      ),
    /key store/,
  );
  for (const address of [
    "http://127.0.0.1:8443",
    "https://example.com",
    "https://user:pw@localhost",
    "https://localhost/path",
    "https://localhost/?token=foo",
  ])
    assert.throws(() => openlessAddress(address), /this computer/);
});

test("real TLS certificate pinning rejects mismatches before pairing and accepts only the verified CA", async (t) => {
  const { execFileSync } = require("node:child_process");
  const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
  const { createHash } = require("node:crypto");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "anydive-openless-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const configFile = path.join(dir, "openssl.cnf");
  fs.writeFileSync(
    configFile,
    "[req]\ndistinguished_name=dn\nx509_extensions=extensions\nprompt=no\n[dn]\nCN=localhost\n[extensions]\nsubjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=critical,CA:TRUE\n",
  );
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        path.join(dir, "test.key"),
        "-out",
        path.join(dir, "test.pem"),
        "-days",
        "1",
        "-config",
        configFile,
      ],
      { stdio: "ignore" },
    );
  } catch (error) {
    if (error.code === "ENOENT")
      return t.skip("openssl unavailable for local TLS test");
    throw error;
  }
  const pem = fs.readFileSync(path.join(dir, "test.pem"));
  const cert = new (require("node:crypto").X509Certificate)(pem);
  assert.equal(cert.ca, true, "TLS test fixture must be a CA on this platform");
  assert.ok(
    Date.now() >= Date.parse(cert.validFrom) &&
      Date.now() < Date.parse(cert.validTo),
    `TLS test fixture validity: ${cert.validFrom} to ${cert.validTo}; now ${new Date().toISOString()}`,
  );
  const der = cert.raw;
  const requests = [];
  const server = require("node:https").createServer(
    { cert: pem, key: fs.readFileSync(path.join(dir, "test.key")) },
    (req, res) => {
      requests.push({ url: req.url, authorization: req.headers.authorization });
      res.end(der);
    },
  );
  const sockets = [];
  const wss = new (require("ws").WebSocketServer)({ server });
  wss.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.type === "hello") {
        assert.equal(msg.pin, options.pin);
        socket.send(JSON.stringify({ type: "auth", ok: true }));
      }
    });
  });
  t.after(() => {
    for (const socket of sockets) socket.terminate();
    wss.close();
    server.close();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = `https://127.0.0.1:${server.address().port}`;
  const found = await inspectOpenless(address);
  assert.deepEqual(found, {
    address,
    fingerprint: createHash("sha256").update(der).digest("hex"),
  });
  assert.deepEqual(requests, [{ url: "/cert.cer", authorization: undefined }]);
  assert.equal(sockets.length, 0, "discovery sends no PIN or audio");
  await assert.rejects(
    certificate(address, options.fingerprint),
    /fingerprint does not match/,
  );
  assert.equal(sockets.length, 0);
  const speech = new OpenlessSpeech({
    ...options,
    address,
    fingerprint: createHash("sha256").update(der).digest("hex"),
  });
  t.after(() => speech.close());
  await speech.ready;
  assert.equal(sockets.length, 1);
  speech.close();
});
