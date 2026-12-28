const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

function workerFixture() {
  const workers = [];
  class Worker extends EventEmitter {
    constructor() {
      super();
      workers.push(this);
      this.messages = [];
    }
    postMessage(message) {
      this.messages.push(message);
    }
    async terminate() {
      this.terminated = true;
    }
  }
  const c = vm.createContext({
    require: () => ({ isMainThread: true, Worker }),
    module: {},
    __filename: require.resolve("../app/voiceprint-worker"),
    Float32Array,
    Int16Array,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(
    fs.readFileSync(require.resolve("../app/voiceprint-worker"), "utf8"),
    c,
  );
  return { model: new c.module.exports.VoiceprintWorker(), workers };
}

test("worker normalizes PCM16 enrollment, copies samples and distinguishes invalid/full/closed queues", async (t) => {
  const { model, workers } = workerFixture();
  t.after(() => model.close());
  const pcm = Int16Array.from([-32768, 0, 16384]);
  const pending = model.embedWindowed(pcm, 16000);
  assert.deepEqual(Array.from(workers[0].messages[0].samples), [-1, 0, 0.5]);
  assert.deepEqual(Array.from(pcm), [-32768, 0, 16384]);
  const embedding = new Float32Array(192).fill(0.1);
  workers[0].emit("message", { id: 1, embedding });
  assert.equal(await pending, embedding);
  await assert.rejects(
    model.embedWindowed(new Uint8Array(8)),
    /Invalid identity audio/,
  );
  await assert.rejects(model.embedWindowed(Float32Array.of(NaN)), /samples/);
  await assert.rejects(model.embedWindowed(pcm, 0), /format/);
  const tasks = Array.from({ length: 3 }, () =>
    model.embedWindowed(pcm, 16000),
  );
  const settled = Promise.allSettled(tasks);
  await assert.rejects(model.embedWindowed(pcm, 16000), /busy/);
  await model.close();
  assert((await settled).every((r) => r.status === "rejected"));
  await assert.rejects(model.embedWindowed(pcm, 16000), /closed/);
});

test("identity response must be a finite full embedding before it can reach storage", async (t) => {
  const { model, workers } = workerFixture();
  t.after(() => model.close());
  const pending = model.embedWindowed(Float32Array.of(0.5));
  workers[0].emit("message", { id: 1, embedding: Float32Array.of(1) });
  await assert.rejects(pending, /inference failed/);
});

function enrollmentFixture(embed) {
  const code = fs.readFileSync(require.resolve("../app/main"), "utf8");
  const handlers = {},
    saved = [],
    workers = [],
    logs = [];
  class EnrollmentWorker {
    constructor() {
      workers.push(this);
    }
    embedWindowed(samples, rate) {
      return embed(samples, rate);
    }
    async close() {
      this.closed = true;
    }
  }
  const c = vm.createContext({
    ipcMain: {
      handle: (event, callback) => {
        handlers[event] = callback;
      },
    },
    checkBarSender() {},
    mac: true,
    voiceprintBusy: false,
    voiceprintRecording: 7,
    voiceprintSamples: (samples) => samples,
    voiceprintLevel: () => 0.1,
    tr: (s) => s,
    performance,
    voiceprintModel: { closed: true },
    ownerGateInstance: { reset() {} },
    voiceprints: () => assert.fail("Enrollment must not use live worker"),
    require: () => ({ VoiceprintWorker: EnrollmentWorker }),
    voiceprintStore: () => ({ save: (...args) => saved.push(args) }),
    profileView: () => ({ enrolled: true }),
    endVoiceprintRecording: () => {
      c.voiceprintRecording = null;
    },
    diagnose: (event, data) => logs.push({ event, ...data }),
    diagnosticError: (event, _error, data) => logs.push({ event, ...data }),
  });
  const start = code.indexOf('ipcMain.handle("voiceprintEnroll",');
  const end = code.indexOf('ipcMain.handle("voiceprintReset",', start);
  vm.runInContext(code.slice(start, end), c);
  return {
    c,
    saved,
    workers,
    logs,
    enroll: (extra = {}) =>
      handlers.voiceprintEnroll(
        {},
        {
          token: 7,
          sampleRate: 16000,
          samples: new Int16Array(48000).fill(1000),
          ...extra,
        },
      ),
  };
}

test("actual enrollment IPC owns a separate worker, saves only complete authorized results and releases on error", async () => {
  const vector = new Float32Array(192).fill(0.1);
  const f = enrollmentFixture(async (samples, rate) => {
    assert(samples instanceof Int16Array);
    assert.equal(rate, 16000);
    return vector;
  });
  assert.equal((await f.enroll()).enrolled, true);
  assert.equal(f.saved[0][0], vector);
  assert.equal(f.workers[0].closed, true);
  assert.equal(f.c.voiceprintBusy, false);
  assert.equal(
    f.c.voiceprintModel,
    null,
    "explicit enrollment retires failed live worker",
  );
  assert(f.logs.some((r) => r.state === "saved"));
  const failed = enrollmentFixture(async () => {
    throw Error("model failed");
  });
  await assert.rejects(failed.enroll(), /model failed/);
  assert.equal(failed.saved.length, 0);
  assert.equal(failed.workers[0].closed, true);
  assert.equal(failed.c.voiceprintBusy, false);
  assert(failed.logs.some((r) => r.state === "failed"));
});

test("expired recording and absent guest consent cannot write a profile or leave the worker busy", async () => {
  const late = Promise.withResolvers();
  const f = enrollmentFixture(() => late.promise);
  const pending = f.enroll();
  f.c.voiceprintRecording = null;
  late.resolve(new Float32Array(192));
  await assert.rejects(pending, /expired/);
  assert.equal(f.saved.length, 0);
  assert.equal(f.workers[0].closed, true);
  assert.equal(f.c.voiceprintBusy, false);
  const noConsent = enrollmentFixture(() => assert.fail());
  await assert.rejects(
    noConsent.enroll({ role: "guest", consent: false }),
    /consent/,
  );
  assert.equal(noConsent.workers.length, 0);
});
