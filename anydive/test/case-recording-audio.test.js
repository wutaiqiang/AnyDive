const test = require("node:test");
const assert = require("node:assert/strict");
const { CaseRecordingAudio } = require("../app/case-recording-audio");
function fixture() {
  const instances = [];
  const lane = new CaseRecordingAudio({
    create: (callbacks) => {
      const instance = {
        ...callbacks,
        start(id) {
          this.display = id;
          return true;
        },
        stop() {
          this.stopped = true;
        },
        nativeInfo() {
          return this.native || {};
        },
      };
      instances.push(instance);
      return instance;
    },
  });
  return { lane, instances };
}
test("recording PCM queue is bounded and stale generations never cross recording sessions", () => {
  const { lane, instances } = fixture();
  lane.start("one", 7);
  for (let i = 0; i < 30; i++)
    instances[0].onAudio({
      start: i * 200,
      pcm: new Int16Array(4800).fill(90),
    });
  assert(lane.samples <= 24000);
  const read = lane.read("one");
  assert.equal(read.dropped, 25);
  assert(read.signal);
  assert.equal(read.packets.length, 5);
  assert.equal(lane.read("one").packets.length, 0);
  lane.start("two", 8);
  assert(instances[0].stopped);
  instances[0].onAudio({ start: 7000, pcm: new Int16Array(4800) });
  assert.equal(lane.read("two").frames, 0);
  assert.throws(() => lane.read("one"), /Stale/);
  lane.stop();
  assert(instances[1].stopped);
});
test("missing bridge and native capture failures remain visible, not claimed as system audio", () => {
  const lane = new CaseRecordingAudio({
    create: () => ({ start: () => false, stop() {} }),
  });
  assert.equal(lane.start("one", 1).state, "missing");
  lane.stop();
  const { lane: other, instances } = fixture();
  other.start("two", 1);
  instances[0].native = { failed: 1, stage: 3, code: -3801 };
  assert.equal(other.read("two").state, "missing");
  other.stop();
});
