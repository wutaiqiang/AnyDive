const test = require("node:test");
const assert = require("node:assert/strict");
const { frameMeta, receiptView } = require("../app/pilot/model-coordinates");

test("model frames retain normalized cursor/crops and clocks, not native display units", () => {
  const meta = {
    frame: 40,
    displayId: 1,
    frameTime: 1234.567,
    coordinate_system: "normalized_1000",
    displayBounds: { x: 0, y: 0, width: 1512, height: 982 },
    scaleFactor: 2,
    cursor: [660, 788],
    crop: [500, 600, 300, 200],
  };
  const result = frameMeta(meta);
  assert.equal(result.displayBounds, undefined);
  assert.equal(result.scaleFactor, undefined);
  assert.deepEqual(result.cursor, meta.cursor);
  assert.deepEqual(result.crop, meta.crop);
  assert.equal(result.frameTime, meta.frameTime);
  assert.equal(meta.displayBounds.width, 1512, "native source is not mutated");
});

test("model history uses the receipt's own display bounds and preserves outcome uncertainty", () => {
  const receipt = {
    completed: 1,
    effect: "unknown",
    clickPoint: [660, 788],
    pointer: {
      state: "uncertain",
      normalized: [660, 788],
      bounds: { x: -1512, y: 100, width: 1512, height: 982 },
      target: [-514, 874],
      cursorBefore: [-756, 591],
      cursorAfter: [500, 774],
      foregroundPid: 1245,
    },
  };
  const before = structuredClone(receipt);
  const result = receiptView(receipt);
  assert.deepEqual(result.pointer.cursorBefore, [500, 500]);
  assert.equal(
    result.pointer.cursorAfter,
    null,
    "outside display is not clamped",
  );
  assert.equal(result.pointer.target, undefined);
  assert.equal(result.pointer.bounds, undefined);
  assert.deepEqual(result.pointer.normalized, [660, 788]);
  assert.equal(result.pointer.coordinate_system, "normalized_1000");
  assert.equal(result.pointer.state, "uncertain");
  assert.equal(result.effect, "unknown");
  assert.deepEqual(
    receipt,
    before,
    "audit/native replay keeps the original receipt",
  );
  assert.deepEqual(
    receiptView(result),
    result,
    "projection must not scale twice",
  );
});

test("missing native bounds does not masquerade as a normalized measured cursor", () => {
  const result = receiptView({
    completed: 0,
    pointer: { state: "rejected", cursorAfter: [1245, 912] },
  });
  assert.equal(result.pointer.cursorAfter, null);
  assert.equal(result.completed, 0);
});
