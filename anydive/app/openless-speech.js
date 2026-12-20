// Independent client of OpenLess 2.0.4's remote-input wire protocol.
// No OpenLess implementation code is linked or included. See docs/openless_zh.md.
const https = require("node:https");
const { X509Certificate, createHash } = require("node:crypto");
const WebSocket = require("ws");
const { openlessAddress, openlessFingerprint } = require("./openless-settings");

async function downloadCertificate(address, signal) {
  // Public certificate only: no pairing code or audio is sent during discovery.
  address = openlessAddress(address);
  const der = await new Promise((resolve, reject) => {
    const request = https.get(
      new URL("/cert.cer", address),
      {
        rejectUnauthorized: false,
        agent: false,
        signal,
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          return reject(Error("OpenLess certificate download failed."));
        }
        const chunks = [];
        let size = 0;
        response.on("data", (chunk) => {
          size += chunk.length;
          if (size > 16384)
            request.destroy(Error("OpenLess certificate is too large."));
          else chunks.push(chunk);
        });
        response.on("end", () => resolve(Buffer.concat(chunks)));
        response.on("error", reject);
      },
    );
    request.on("error", reject);
  });
  const cert = new X509Certificate(der);
  if (
    !cert.ca ||
    Date.now() < Date.parse(cert.validFrom) ||
    Date.now() >= Date.parse(cert.validTo)
  )
    throw Error("OpenLess certificate is invalid or expired.");
  return cert;
}

async function certificate(address, fingerprint, signal) {
  const cert = await downloadCertificate(address, signal);
  if (createHash("sha256").update(cert.raw).digest("hex") !== fingerprint)
    throw Error(
      "OpenLess certificate fingerprint does not match. Check it in OpenLess settings.",
    );
  return cert.toString();
}

async function inspectOpenless(address, signal = AbortSignal.timeout(4000)) {
  const cert = await downloadCertificate(address, signal);
  return {
    address: openlessAddress(address),
    fingerprint: createHash("sha256").update(cert.raw).digest("hex"),
  };
}

function audioFrame(sessionId, sequence, pcm) {
  // AnyDive supplies 20 ms PCM16 mono at 24 kHz; OpenLess expects 16 kHz.
  // Area average groups of three samples into two, as in our local VAD.
  const frame = Buffer.alloc(28 + 640);
  frame.write("OL20", 0, "ascii");
  Buffer.from(sessionId.replaceAll("-", ""), "hex").copy(frame, 4);
  frame.writeBigUInt64BE(sequence, 20);
  for (let i = 0, j = 28; i < 960; i += 6, j += 4) {
    const a = pcm.readInt16LE(i),
      b = pcm.readInt16LE(i + 2),
      c = pcm.readInt16LE(i + 4);
    frame.writeInt16LE(Math.round((2 * a + b) / 3), j);
    frame.writeInt16LE(Math.round((b + 2 * c) / 3), j + 2);
  }
  return frame;
}

class OpenlessSpeech {
  constructor(options, translate = (s) => s, dependencies = {}) {
    this.options = {
      ...options,
      address: openlessAddress(options.address),
      fingerprint: openlessFingerprint(options.fingerprint),
    };
    if (!this.options.fingerprint || !/^\d{6}$/.test(options.pin))
      throw Error(
        "Configure the OpenLess address, certificate fingerprint and pairing code in Settings first.",
      );
    this.tr = translate;
    this.Socket = dependencies.WebSocket || WebSocket;
    this.source = "openless";
    this.finalTimeout = 30000;
    this.timeoutMessage =
      "OpenLess recognition timed out. Check its speech engine and restart voice input.";
    this.abort = new AbortController();
    this.ready = new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    this.initialTimer = setTimeout(
      () =>
        this.fail(
          "OpenLess connection timed out. Enable Remote Input in OpenLess.",
        ),
      10000,
    );
    Promise.resolve()
      .then(() =>
        (dependencies.certificate || certificate)(
          this.options.address,
          this.options.fingerprint,
          this.abort.signal,
        ),
      )
      .then((ca) => {
        if (this.closed) return;
        this.ca = ca;
        this.connect();
      })
      .catch((error) =>
        this.fail(
          error.message?.startsWith("OpenLess certificate")
            ? error.message
            : "Could not connect to OpenLess. Enable Remote Input on this computer.",
        ),
      );
  }
  connect(id) {
    const url = new URL("/ws", this.options.address);
    url.protocol = "wss:";
    const socket = new this.Socket(url, {
      ca: this.ca,
      rejectUnauthorized: true,
      followRedirects: false,
      handshakeTimeout: 5000,
      maxPayload: 65536,
      perMessageDeflate: false,
    });
    const state = (this.state = { socket, id, text: "", sequence: 0n });
    state.timer = setTimeout(
      () =>
        this.fail(
          "OpenLess connection timed out. Enable Remote Input in OpenLess.",
        ),
      10000,
    );
    const current = () => !this.closed && this.state === state;
    socket.on("open", () => {
      if (current())
        this.send({ type: "hello", pin: this.options.pin, partials: true });
    });
    socket.on("message", (data, binary) => {
      if (!current()) return;
      try {
        if (binary) throw Error();
        this.receive(JSON.parse(data.toString()), state);
      } catch {
        this.fail("OpenLess returned an invalid speech response.");
      }
    });
    socket.on("error", () => {
      if (current())
        this.fail(
          "Could not connect to OpenLess. Enable Remote Input on this computer.",
        );
    });
    socket.on("close", () => {
      if (current())
        this.fail(
          "OpenLess disconnected. Speech stopped; start voice input again.",
        );
    });
  }
  send(message) {
    this.state.socket.send(JSON.stringify(message));
  }
  receive(message, state) {
    if (message.type === "auth" && !state.authed) {
      if (message.ok !== true)
        return this.fail(
          "OpenLess pairing failed. Check or regenerate its pairing code.",
        );
      clearTimeout(state.timer);
      state.authed = true;
      // Disable OpenLess desktop insertion BEFORE starting: its results belong
      // to AnyDive even while the user's foreground window changes.
      this.send({ type: "set_insert", value: false });
      if (!this.resolved) {
        this.resolved = true;
        clearTimeout(this.initialTimer);
        this.resolve({ source: "openless" });
      }
      if (state.id !== undefined) this.start(state);
      return;
    }
    if (!state.authed) throw Error();
    if (
      message.type === "busy" ||
      (message.type === "status" && message.kind === "error")
    )
      return this.fail(
        "OpenLess could not recognize speech. Check its engine and whether another recording is active.",
      );
    if (message.type === "started") {
      if (
        !state.requested ||
        state.sessionId ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(message.sessionId)
      )
        throw Error();
      state.sessionId = message.sessionId;
      clearTimeout(state.timer);
      this.onWritable?.();
    } else if (message.type === "partial" && state.sessionId) {
      const previous = Array.from(state.text);
      if (
        typeof message.text !== "string" ||
        !Number.isSafeInteger(message.offset) ||
        message.offset < 0 ||
        message.offset > previous.length
      )
        throw Error();
      state.text = previous.slice(0, message.offset).join("") + message.text;
      if (state.text.length > 8000) throw Error();
      // 'final' here means final ASR text, not the post-processed command.
      this.onEvent?.({ type: "partial", id: state.id, text: state.text });
    } else if (message.type === "result" && state.sessionId) {
      if (
        !state.ended ||
        typeof message.text !== "string" ||
        message.text.length > 8000
      )
        throw Error();
      const id = state.id;
      this.detach(false);
      this.onEvent?.({ type: "final", id, text: message.text });
    }
  }
  start(state) {
    state.requested = true;
    this.send({ type: "start" });
    state.timer = setTimeout(() => this.fail(this.timeoutMessage), 10000);
  }
  begin(id) {
    if (this.closed || !this.resolved || this.state?.id !== undefined)
      throw Error(this.tr(this.timeoutMessage));
    if (!this.state) this.connect(id);
    else {
      this.state.id = id;
      this.start(this.state);
    }
  }
  audio(id, data) {
    if (this.closed) return false;
    const state = this.state;
    if (!state || state.id !== id || !state.sessionId || state.ended)
      return false;
    if (data.length !== 960 || state.socket.bufferedAmount > 256000)
      throw Error(this.tr("Audio processing fell behind. Microphone stopped."));
    state.socket.send(audioFrame(state.sessionId, state.sequence++, data));
    return true;
  }
  end(id) {
    const state = this.state;
    if (!state || state.id !== id || !state.sessionId || state.ended) return;
    state.ended = true;
    this.send({ type: "stop" });
  }
  detach(cancel) {
    const state = this.state;
    this.state = null;
    if (!state) return;
    clearTimeout(state.timer);
    if (state.socket.readyState === WebSocket.OPEN) {
      if (cancel && state.requested)
        state.socket.send(JSON.stringify({ type: "cancel" }));
      state.socket.close();
      const timer = setTimeout(() => state.socket.terminate(), 1000);
      timer.unref?.();
      state.socket.once("close", () => clearTimeout(timer));
    } else state.socket.terminate();
  }
  cancel() {
    if (!this.resolved) this.close();
    else this.detach(true);
  }
  fail(message) {
    if (this.closed) return;
    const error = Error(this.tr(message));
    if (!this.resolved) this.reject(error);
    else this.onEvent?.({ type: "error", message: error.message });
    this.close();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.abort.abort();
    clearTimeout(this.initialTimer);
    this.detach(true);
    this.options.pin = "";
    if (!this.resolved) this.reject(Error("Cancelled"));
  }
}

module.exports = { OpenlessSpeech, audioFrame, certificate, inspectOpenless };
