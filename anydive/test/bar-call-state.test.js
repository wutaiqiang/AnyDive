const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../app/bar"), "utf8");
const start = source.indexOf("async function applyCall(state) {");
const end = source.indexOf("let callCloseTimer", start);
assert(start >= 0 && end > start);

for (const voice of [true, false]) {
  test(`call visual lifetime changes preserve the existing voice=${voice} channel`, async () => {
    const mic = {},
      sampler = [];
    const ctx = {
      voice,
      stream: mic,
      cameraStream: null,
      cameraOpening: null,
      callGestureTimer: 0,
      cameraSampler: { start: (epoch) => sampler.push(epoch) },
      clearTimeout() {},
      setCallGestureState() {},
      setCallArt() {},
      animateCallPanel() {},
      showCall() {},
      refresh() {},
      resizeBar() {},
      $: () => ({}),
      startCameraStream: async () => {
        ctx.cameraStream = {};
      },
      stopCameraStream: () => {
        ctx.cameraStream = null;
      },
    };
    vm.runInNewContext(source.slice(start, end), ctx);
    await ctx.applyCall({ active: true, camera: true, visualEpoch: 7 });
    assert.equal(ctx.voice, voice);
    assert.equal(ctx.stream, mic);
    assert.deepEqual(sampler, [7]);
    // Assist/source revision rebinds perception, not the microphone or TTS.
    await ctx.applyCall({
      active: true,
      camera: true,
      assist: true,
      visualEpoch: 8,
    });
    assert.equal(ctx.voice, voice);
    assert.equal(ctx.stream, mic);
    assert.deepEqual(sampler, [7, 8]);
    await ctx.applyCall({ active: false, visualEpoch: 9 });
    assert.equal(ctx.voice, voice);
    assert.equal(ctx.stream, mic);
    assert.equal(ctx.cameraStream, null);
  });
}
