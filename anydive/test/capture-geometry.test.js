const test = require("node:test");
const assert = require("node:assert/strict");
const { Capture } = require("../app/pilot/capture");
const { location } = require("../app/pilot/execute");

test("1x/2x captures on a negative-origin external screen map to the same desktop point", async () => {
  const bounds = { x: -1440, y: -120, width: 1440, height: 900 };
  const pointer = { x: bounds.x + 360, y: bounds.y + 675 };
  for (const scaleFactor of [1, 2]) {
    const requests = [];
    const display = { id: 2, bounds, scaleFactor };
    const primary = {
      id: 1,
      bounds: { x: 0, y: 0, width: 800, height: 600 },
      scaleFactor: 1,
    };
    const cap = new Capture({
      api: null,
      screen: {
        getPrimaryDisplay: () => primary,
        getAllDisplays: () => [primary, display],
        getCursorScreenPoint: () => pointer,
      },
      capturer: {
        async getSources({ thumbnailSize }) {
          requests.push(thumbnailSize);
          return [
            {
              display_id: "2",
              thumbnail: {
                isEmpty: () => false,
                getSize: () => thumbnailSize,
                toJPEG: () => Buffer.from("jpg"),
              },
            },
          ];
        },
      },
    });
    cap.select(2);
    const frame = await cap.frame(null, new AbortController().signal);
    assert.equal(frame.meta.display, 2);
    assert.deepEqual(frame.meta.cursor, [250, 750]);
    assert.deepEqual(
      location({ x: 250, y: 750 }, pointer, cap.display.bounds),
      pointer,
    );
    await cap.snapshot(true, new AbortController().signal);
    assert.deepEqual(requests, [
      { width: 1440, height: 900 },
      { width: 1440 * scaleFactor, height: 900 * scaleFactor },
    ]);
    assert.deepEqual(
      cap.display.bounds,
      bounds,
      "capture resizing never mutates desktop bounds",
    );
  }
});
