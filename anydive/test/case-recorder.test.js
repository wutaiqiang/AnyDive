const test = require("node:test");
const assert = require("node:assert/strict");
const { Recorder, mimeType } = require("../app/case-recorder");
function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}
function fixture(options = {}) {
  const calls = [],
    states = [],
    tracks = [];
  const track = (kind, readyState = "live") => {
    const t = {
      kind,
      readyState,
      stop() {
        this.stopped = true;
        this.readyState = "ended";
      },
    };
    tracks.push(t);
    return t;
  };
  class Stream {
    constructor(list) {
      this.list = list;
    }
    getTracks() {
      return this.list;
    }
    getAudioTracks() {
      return this.list.filter((t) => t.kind === "audio");
    }
    getVideoTracks() {
      return this.list.filter((t) => t.kind === "video");
    }
  }
  class Encoder {
    static isTypeSupported(type) {
      return type.includes("webm");
    }
    constructor(stream, options) {
      this.stream = stream;
      this.mimeType = options.mimeType;
      this.state = "inactive";
    }
    start() {
      this.state = "recording";
    }
    stop() {
      this.state = "inactive";
      this.ondataavailable({ data: new Blob([Uint8Array.of(1, 2, 3)]) });
      this.onstop();
    }
  }
  class Context {
    createMediaStreamDestination() {
      return { stream: new Stream([track("audio")]) };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    async resume() {}
    async close() {
      this.closed = true;
    }
  }
  const recorder = new Recorder({
    invoke: async (name, data) => {
      calls.push([name, data]);
      if (data.action === "start")
        return { id: "session", maxDurationMs: 900000 };
      if (data.action === "finish")
        return { file: "/local/demo.webm", mime: "video/webm" };
      return {};
    },
    mediaDevices: {
      getDisplayMedia: async () =>
        new Stream([
          track("video"),
          track("audio", options.systemEnded ? "ended" : "live"),
        ]),
      getUserMedia: async () => new Stream([track("audio")]),
    },
    MediaRecorder: Encoder,
    MediaStream: Stream,
    AudioContext: Context,
    state: (value) => states.push(value),
    ...options.override,
  });
  return { recorder, calls, states, tracks, Stream, track, Encoder };
}
test("stop flushes the encoder footer then waits for every chunk before publishing the file", async () => {
  const f = fixture();
  await f.recorder.start();
  assert.equal(f.recorder.phase, "recording");
  await Promise.all([f.recorder.stop(), f.recorder.stop()]);
  assert.equal(f.recorder.phase, "saved");
  assert.deepEqual(
    f.calls.map(([name, value]) => value.action || name),
    ["start", "caseRecordingChunk", "finish"],
  );
  assert.equal(f.calls.at(-1)[1].sequence, 1);
  assert.equal(f.states.at(-1).microphone, true);
  assert.equal(f.tracks.filter((t) => !t.stopped).length, 1); // mix destination owned by closed context
});
test("ended system loopback is reported missing, not advertised as recorded audio", async () => {
  const f = fixture({ systemEnded: true });
  await f.recorder.start();
  assert.equal(f.states.at(-1).systemAudio, false);
  assert.equal(f.states.at(-1).microphone, true);
  await f.recorder.stop();
});
test("stop while permissions are pending cannot start a late recorder", async () => {
  const wait = deferred();
  const f = fixture();
  f.recorder.mediaDevices.getDisplayMedia = () => wait.promise;
  const opening = f.recorder.start();
  await new Promise((r) => setImmediate(r));
  await f.recorder.stop();
  wait.resolve(new f.Stream([f.track("video")]));
  await opening;
  assert.equal(f.recorder.phase, "failed");
  assert.equal(f.calls.at(-1)[1].action, "abort");
  assert.ok(f.tracks.every((t) => t.stopped));
});
test("a disk failure preserves an incomplete recording and never shows saved", async () => {
  const f = fixture();
  const invoke = f.recorder.invoke;
  f.recorder.invoke = (name, args) =>
    name === "caseRecordingChunk"
      ? Promise.reject(Error("disk full"))
      : invoke(name, args);
  await f.recorder.start();
  await f.recorder.stop();
  assert.equal(f.recorder.phase, "failed");
  assert.equal(f.calls.at(-1)[1].action, "abort");
  assert.equal(
    f.states.some((s) => s.phase === "saved"),
    false,
  );
});
test("unsupported encoders fail before media permission requests or file creation", async () => {
  assert.throws(() => mimeType({ isTypeSupported: () => false }), /encoder/);
});
test("an ended screen finalizes recording, while missing microphone is reported explicitly", async () => {
  const f = fixture();
  f.recorder.mediaDevices.getUserMedia = async () => {
    throw Error("permission denied");
  };
  await f.recorder.start();
  assert.equal(f.states.at(-1).microphone, false);
  const video = f.tracks.find((t) => t.kind === "video");
  video.onended();
  await f.recorder.stop();
  assert.equal(f.recorder.phase, "saved");
  assert.ok(Number.isSafeInteger(f.calls.at(-1)[1].durationMs));
});
test("a second run does not reuse tracks or write chunks into the old session", async () => {
  const f = fixture();
  await f.recorder.start();
  const first = f.recorder.run;
  await f.recorder.stop();
  await f.recorder.start();
  assert.notEqual(first, f.recorder.run);
  assert.equal(f.recorder.run.sequence, 0);
  await f.recorder.stop();
  assert.equal(f.calls.filter(([, d]) => d.action === "finish").length, 2);
});
test("screen ending during a microphone prompt cannot export an audio-only success", async () => {
  const f = fixture();
  const waiting = deferred();
  f.recorder.mediaDevices.getUserMedia = () => waiting.promise;
  const starting = f.recorder.start();
  await new Promise((r) => setImmediate(r));
  f.tracks.find((t) => t.kind === "video").readyState = "ended";
  waiting.resolve(new f.Stream([f.track("audio")]));
  await starting;
  assert.equal(f.recorder.phase, "failed");
  assert.match(f.states.at(-1).error, /sharing ended/);
  assert.equal(f.calls.at(-1)[1].action, "abort");
});
test("late encoder errors from a completed run cannot stop the next recording", async () => {
  const f = fixture();
  await f.recorder.start();
  const lateError = f.recorder.run.recorder.onerror;
  await f.recorder.stop();
  await f.recorder.start();
  lateError();
  assert.equal(f.recorder.phase, "recording");
  await f.recorder.stop();
});

test("Retina capture is not clamped to 1080p and portrait displays keep aspect ratio", () => {
  const { captureSize, videoBitrate } = require("../app/case-recorder");
  assert.deepEqual(captureSize(3024, 1964), { width: 3024, height: 1964 });
  assert.deepEqual(captureSize(5120, 2880), { width: 3840, height: 2160 });
  assert.deepEqual(captureSize(2880, 5120), { width: 2160, height: 3840 });
  assert.equal(videoBitrate(1920, 1080), 12_000_000);
  assert(videoBitrate(3840, 2160) > 29_000_000);
});
test("assistant tap joins and leaves the recording without stopping playback tracks", async () => {
  let listener,
    removed = 0;
  const f = fixture({
    override: {
      subscribeAssistant(fn) {
        listener = fn;
        fn(null);
        return () => removed++;
      },
    },
  });
  await f.recorder.start();
  const borrowed = f.track("audio");
  listener(new f.Stream([borrowed]));
  assert(f.recorder.run.assistantSource);
  assert.equal(f.states.at(-1).assistantAudio, true);
  listener(null);
  assert.equal(f.recorder.run.assistantSource, null);
  await f.recorder.stop();
  assert.equal(removed, 1);
  assert.equal(borrowed.readyState, "live");
  assert.equal(f.calls.at(-1)[1].assistantAudio, true);
});
test("native system audio failure does not discard Andy or microphone and polls are generation fenced", async () => {
  const f = fixture({
    override: {
      subscribeAssistant(fn) {
        fn(null);
        return () => {};
      },
    },
  });
  const invoke = f.recorder.invoke;
  f.recorder.invoke = async (name, args) => {
    if (args.action === "start")
      return {
        ...(await invoke(name, args)),
        nativeAudio: true,
        captureWidth: 3024,
        captureHeight: 1964,
      };
    if (args.action === "audioStart") return { state: "missing" };
    if (args.action === "audioRead") return { state: "missing", packets: [] };
    return invoke(name, args);
  };
  let constraints;
  const display = f.recorder.mediaDevices.getDisplayMedia;
  f.recorder.mediaDevices.getDisplayMedia = async (value) => {
    constraints = value;
    return display();
  };
  await f.recorder.start();
  assert.equal(constraints.audio, false);
  assert.equal(constraints.video.width.max, 3024);
  assert.equal(f.recorder.run.audio.systemAudio, false);
  assert.equal(f.recorder.run.audio.assistantAudio, true);
  await f.recorder.stop();
  assert.equal(f.calls.at(-1)[1].systemAudioState, "missing");
});
