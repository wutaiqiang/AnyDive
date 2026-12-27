const test = require("node:test");
const assert = require("node:assert/strict");
const { Capture } = require("../app/pilot/capture");
function fixture(native = true) {
  const calls = [];
  const display = {
    id: 1,
    bounds: { x: 0, y: 0, width: 800, height: 600 },
    scaleFactor: 1,
  };
  const screen = {
    getPrimaryDisplay: () => display,
    getAllDisplays: () => [display],
  };
  const thumbnail = {
    isEmpty: () => false,
    getSize: () => ({ width: 800, height: 600 }),
    toJPEG: () => Buffer.from("jpg"),
  };
  const read = {
    async(_id, _f, _x, _y, _w, _h, buf, _n, done) {
      buf.writeDoubleLE(1, 0);
      buf.writeDoubleLE(0, 8);
      buf.write("jpg", 16);
      done(null, 3);
    },
  };
  const capture = new Capture({
    screen,
    api: native ? { start() {}, stop() {}, time: () => 1, read } : null,
    capturer: {
      async getSources() {
        calls.push("snapshot");
        return [{ display_id: "1", thumbnail }];
      },
    },
    beforeSnapshot: async () => calls.push("park"),
  });
  capture.select();
  return { capture, calls };
}
test("self-excluding native frames never hide or restore the pinned panel", async () => {
  const f = fixture();
  const image = await f.capture.image(null, new AbortController().signal);
  assert.equal(image.source, "stream");
  assert.deepEqual(f.calls, []);
});
test("fallback parks before snapshot and cancellation prevents late capture", async () => {
  const f = fixture();
  f.capture.api.read.async = (...args) => args.at(-1)(null, -1);
  const image = await f.capture.image(null, new AbortController().signal);
  assert.equal(image.source, "snapshot");
  assert.deepEqual(f.calls, ["park", "snapshot"]);
  const g = fixture(false),
    controller = new AbortController();
  g.capture.beforeSnapshot = async () => controller.abort();
  await assert.rejects(g.capture.image(null, controller.signal), {
    name: "AbortError",
  });
  assert.deepEqual(g.calls, []);
});

test("snapshot visibility lease ends before model work on success, failure, abort and display change", async () => {
  for (const outcome of ["success", "failure", "abort", "display"]) {
    const f = fixture(false),
      controller = new AbortController();
    f.capture.beforeSnapshot = async () => {
      f.calls.push("park");
      if (outcome === "abort") controller.abort();
      if (outcome === "display") f.capture.stop();
      return () => f.calls.push("restore");
    };
    if (outcome === "failure")
      f.capture.capturer.getSources = async () => {
        f.calls.push("snapshot");
        throw Error("capture unavailable");
      };
    const task = f.capture.image(null, controller.signal);
    if (outcome === "success") await task;
    else await assert.rejects(task);
    assert.equal(f.calls.at(-1), "restore");
    assert.equal(f.calls.filter((v) => v === "restore").length, 1);
    if (["abort", "display"].includes(outcome))
      assert.deepEqual(f.calls, ["park", "restore"]);
  }
});
