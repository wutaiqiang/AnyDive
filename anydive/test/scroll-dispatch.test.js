const test = require("node:test"),
  assert = require("node:assert/strict");
const { dispatchScroll } = require("../app/scroll-dispatch");
test("every scroll path supplies explicit DIP location and distinguishes dispatch from movement", async () => {
  const calls = [],
    receipt = {};
  await dispatchScroll(
    { scroll: (...a) => calls.push(a) },
    { dy: 200 },
    { x: -850, y: 420 },
    { x: -1000, y: 20, width: 1000, height: 800 },
    receipt,
  );
  assert.deepEqual(calls, [[200, 0, { x: -850, y: 420 }]]);
  assert.equal(receipt.scroll.state, "dispatched");
  assert.deepEqual(receipt.scroll.normalized, [150, 500]);
  assert.deepEqual(receipt.scroll.delta, [200, 0]);
  assert(!receipt.verified);
});
test("invalid geometry never posts and native failure remains uncertain without automatic replay", async () => {
  let calls = 0;
  const driver = {
      scroll() {
        calls++;
        throw Error("Native error");
      },
    },
    receipt = {};
  const bounds = { x: 0, y: 0, width: 1000, height: 1000 };
  await assert.rejects(
    dispatchScroll(driver, { dy: 200 }, { x: -10, y: 0 }, bounds, receipt),
    /Invalid scroll/,
  );
  assert.equal(calls, 0);
  await assert.rejects(
    dispatchScroll(driver, { dy: 200 }, { x: 20, y: 0 }, bounds, receipt),
    /Native error/,
  );
  assert.equal(calls, 1);
  assert.equal(receipt.scroll.state, "uncertain");
});
