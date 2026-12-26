const test = require("node:test");
const assert = require("node:assert/strict");
const { SpeakerGate } = require("../app/speaker-gate");
const { NativeDictation } = require("../app/native-dictation");
const { Dictation } = require("../app/dictation");
const { EventEmitter } = require("node:events");

function gate() {
  return new SpeakerGate({
    template: [1, 0],
    profiles: [{ id: "guest", embedding: [0, 1] }],
    model: { embedWindowed: async (pcm) => (pcm[0] > 0 ? [1, 0] : [0, 1]) },
  });
}
const pcm = (seconds, value = 0.1) =>
  new Float32Array(Math.round(seconds * 24000)).fill(value);
const chunk = (value) => Buffer.from(new Int16Array(480).fill(value).buffer);

function callbacks(g, finals) {
  return {
    pcm(bytes, eligible) {
      if (eligible) g.push(bytes);
      else g.discardLiveAudio();
    },
    begin({ first, preRollMs }) {
      if (first) g.beginUtterance(preRollMs);
      else g.resumeUtterance();
    },
    endpoint() {
      g.endUtterance();
    },
    caption() {},
    error(message) {
      assert.fail(message);
    },
    final(text) {
      finals.push(g.verdict().then((identity) => ({ text, identity })));
    },
    mergeMs: 0,
  };
}

test("late ASR final uses endpoint speech, not three seconds of silence or the next speaker", async () => {
  const g = gate();
  g.beginUtterance(0);
  g.push(pcm(1.2));
  g.endUtterance();
  g.push(pcm(3, 0));
  const v = await g.verdict();
  assert.equal(v.owner, true);
  assert.equal(v.evidenceSource, "endpoint");
  g.push(pcm(3, -0.1));
  assert.equal(
    (await g.verdict()).owner,
    true,
    "later PCM cannot relabel old words",
  );
  g.discardLiveAudio();
  assert.equal(
    (await g.verdict()).owner,
    true,
    "later bleed cannot erase the sealed evidence",
  );
  g.beginUtterance(0);
  g.push(pcm(1.2, -0.1));
  g.endUtterance();
  const guest = await g.verdict();
  assert.equal(guest.owner, false);
  assert.equal(guest.speakerId, "guest");
});

test("resumed group invalidates endpoint identity; final short/quiet audio remains UNKNOWN", async () => {
  const g = gate();
  g.push(pcm(1.2));
  g.endUtterance();
  assert.equal((await g.verdict()).owner, true);
  g.resumeUtterance();
  assert.equal(g.sync().known, false);
  g.push(pcm(3, -0.1));
  g.endUtterance();
  assert.equal((await g.verdict()).owner, false);
  g.beginUtterance(0);
  g.push(pcm(0.2));
  g.endUtterance();
  g.push(pcm(3));
  assert.equal(
    (await g.verdict()).reason,
    "short",
    "cannot borrow following owner speech",
  );
});

test("in-flight partial embedding cannot overwrite endpoint; new utterance/settings fence late identity", async () => {
  const started = Promise.withResolvers(),
    release = Promise.withResolvers();
  const g = gate();
  let calls = 0;
  g.model.embedWindowed = async (audio) => {
    if (++calls === 1) {
      started.resolve();
      await release.promise;
    }
    return audio[0] > 0 ? [1, 0] : [0, 1];
  };
  g.push(pcm(1));
  g.start();
  await started.promise;
  g.push(pcm(3, -0.1));
  g.endUtterance();
  const final = g.verdict();
  release.resolve();
  assert.equal((await final).owner, false);
  assert.equal(calls, 2, "one endpoint embedding, not one per final waiter");
  g.setAdmission("relaxed");
  assert.equal(g.endpoint, null);
  assert.equal(g.sync().known, false);
});

test("native VAD and identity consume identical ordered PCM despite capture/recognizer lag", async (t) => {
  const g = gate(),
    finals = [];
  const speech = { begin() {}, audio() {}, end() {}, cancel() {}, close() {} };
  const adapter = new NativeDictation(
    speech,
    { score: async (b) => (b.readInt16LE() ? 0.9 : 0), close() {} },
    callbacks(g, finals),
  );
  t.after(() => adapter.close());
  for (let n = 0; n < 60; n++) {
    adapter.audio(chunk(4000));
    await adapter.serial;
  }
  for (let n = 0; n < 160; n++) {
    adapter.audio(chunk(0));
    await adapter.serial;
  }
  assert.equal(adapter.snapshot().speechPhase, "awaiting-final");
  speech.onEvent({
    type: "final",
    id: adapter.parts[0].id,
    text: "把品牌的logo圈出来",
  });
  assert.equal(finals.length, 1);
  assert.equal((await finals[0]).identity.owner, true);
  assert.equal((await finals[0]).identity.evidenceSource, "endpoint");
});

test("native early final seals PCM and capture backlog does not put future silence into an earlier endpoint", async (t) => {
  const g = gate(),
    finals = [];
  const speech = { begin() {}, audio() {}, end() {}, cancel() {}, close() {} };
  const adapter = new NativeDictation(
    speech,
    { score: async (b) => (b.readInt16LE() ? 0.9 : 0), close() {} },
    callbacks(g, finals),
  );
  t.after(() => adapter.close());
  for (let n = 0; n < 60; n++) {
    adapter.audio(chunk(4000));
    await adapter.serial;
  }
  speech.onEvent({
    type: "final",
    id: adapter.parts[0].id,
    text: "今天什么日子",
  });
  assert(g.endpoint);
  for (let n = 0; n < 150; n++) {
    adapter.audio(chunk(0));
    await adapter.serial;
  }
  await new Promise((r) => setTimeout(r, 40));
  assert.equal((await finals[0]).identity.owner, true);
  adapter.invalidate();
  // The next begin is a new group, never the last endpoint owner.
  g.beginUtterance(0);
  assert.equal(g.endpoint, null);
});

test("cloud transcription adapter seals endpoint independently of a delayed websocket result", async (t) => {
  class Socket extends EventEmitter {
    constructor() {
      super();
      this.readyState = 0;
    }
    terminate() {
      this.readyState = 3;
    }
    send() {}
  }
  const g = gate(),
    finals = [];
  const d = new Dictation(
    "test",
    { close() {} },
    { ...callbacks(g, finals), model: "gpt-live-transcribe" },
    Socket,
  );
  t.after(() => d.close());
  for (let n = 0; n < 60; n++) d.process(chunk(4000), 0.9);
  for (let n = 0; n < 160; n++) d.process(chunk(0), 0);
  assert(g.endpoint);
  assert.equal((await g.verdict()).owner, true);
  d.cb.final("我的小拇指在哪里");
  assert.equal((await finals[0]).identity.evidenceSource, "endpoint");
});
