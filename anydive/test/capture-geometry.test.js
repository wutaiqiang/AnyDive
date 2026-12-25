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

test("a pending external-display snapshot cannot be relabelled after a display switch", async () => {
  const displays = [
    { id: 1, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1 },
    {
      id: 2,
      bounds: { x: -1200, y: 0, width: 1200, height: 800 },
      scaleFactor: 2,
    },
  ];
  const wait = Promise.withResolvers(),
    entered = Promise.withResolvers();
  const cap = new Capture({
    api: null,
    screen: {
      getPrimaryDisplay: () => displays[0],
      getAllDisplays: () => displays,
      getCursorScreenPoint: () => ({ x: 10, y: 10 }),
    },
    capturer: {
      getSources: async () => {
        entered.resolve();
        return wait.promise;
      },
    },
  });
  cap.select(2);
  const pending = cap.frame(null, new AbortController().signal);
  await entered.promise;
  cap.select(1);
  wait.resolve([
    {
      display_id: "2",
      thumbnail: { isEmpty: () => false, toJPEG: () => Buffer.from("old") },
    },
  ]);
  await assert.rejects(pending, /Capture display changed/);
  assert.equal(cap.display.id, 1);
});

test("resolution and scale changes invalidate the old coordinate transform even with the same display ID", () => {
  let display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    scaleFactor: 1,
  };
  const cap = new Capture({
    api: null,
    screen: {
      getPrimaryDisplay: () => display,
      getAllDisplays: () => [display],
    },
  });
  cap.select(1);
  const original = cap.display,
    generation = cap.generation;
  display = {
    ...display,
    bounds: { ...display.bounds, width: 1200 },
    scaleFactor: 2,
  };
  cap.select(1);
  assert(cap.generation > generation);
  assert.throws(
    () => cap.checkDisplay(original, generation),
    /display changed/,
  );
  assert.equal(cap.display.bounds.width, 1200);
});
