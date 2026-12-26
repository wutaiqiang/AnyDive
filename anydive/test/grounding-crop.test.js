const test = require("node:test"),
  assert = require("node:assert/strict");
const { squareCrop, cropPoint } = require("../app/pilot/grounding-crop");
test("landscape and portrait crops keep aspect, pixel/normalized equivalence, and reject padded targets", () => {
  for (const [width, height, expected] of [
    [1600, 800, [0, 250, 1000, 500]],
    [800, 1600, [250, 0, 500, 1000]],
  ]) {
    let bitmap, bounds;
    const image = {
      getSize: () => ({ width, height }),
      crop(value) {
        bounds = value;
        return this;
      },
      resize({ width: w, height: h }) {
        return { toBitmap: () => Buffer.alloc(w * h * 4, 32) };
      },
    };
    const native = {
      createFromBitmap(value, size) {
        bitmap = value;
        assert.deepEqual(size, { width: 1000, height: 1000 });
        return { toJPEG: () => Buffer.from("jpg") };
      },
    };
    const out = squareCrop(image, { x: 0, y: 0, w: 1000, h: 1000 }, native);
    assert.deepEqual(bounds, { x: 0, y: 0, width, height });
    assert.deepEqual(out.viewport, expected);
    assert.equal(bitmap[0], 255);
    assert.equal(bitmap[(500 * 1000 + 500) * 4], 32);
    assert.equal(cropPoint({ found: true, x: 0, y: 0 }, out.viewport), null);
    const center = cropPoint(
      { found: true, x: 500, y: 500, box: [400, 400, 600, 600] },
      out.viewport,
    );
    assert.equal(center.x, 500);
    assert.equal(center.y, 500);
  }
});
