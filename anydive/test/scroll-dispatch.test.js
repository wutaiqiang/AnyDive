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

test("native packet validation is rejected before posting, not dispatched or automatically retried", async () => {
  let calls = 0;
  const native = {
    builder: "quartz-fixed",
    units: "pixel",
    wheelCount: 1,
    eventType: 22,
    pointDelta: [0, 0],
    location: [20, 30],
    flags: 0,
    tap: 1,
    secret: "PRIVATE",
  };
  const receipt = {};
  await assert.rejects(
    dispatchScroll(
      {
        scroll() {
          calls++;
          throw Object.assign(Error("Bad packet"), {
            code: "scroll-native-invalid",
            scrollNative: native,
          });
        },
      },
      { dy: 300 },
      { x: 20, y: 30 },
      { x: 0, y: 0, width: 1000, height: 1000 },
      receipt,
    ),
    /Bad packet/,
  );
  assert.equal(calls, 1);
  assert.equal(receipt.scroll.state, "rejected");
  assert.deepEqual(receipt.scroll.native.pointDelta, [0, 0]);
  assert(!JSON.stringify(receipt).includes("PRIVATE"));
});

test("new HID and historical session receipts retain the actual tap without certifying movement", async () => {
  const { scrollNative } = require("../app/pilot/pointer-receipt");
  const native = {
    builder: "quartz-fixed",
    units: "pixel",
    wheelCount: 1,
    eventType: 22,
    pointDelta: [-300, 0],
    location: [20, 30],
    flags: 0,
  };
  for (const tap of [0, 1]) {
    const receipt = {};
    let posted = 0;
    await dispatchScroll(
      {
        scroll() {
          posted++;
          return { ...native, tap };
        },
      },
      { dy: 300 },
      { x: 20, y: 30 },
      { x: 0, y: 0, width: 1000, height: 1000 },
      receipt,
    );
    assert.equal(posted, 1);
    assert.equal(receipt.scroll.native.tap, tap);
    assert.equal(receipt.scroll.state, "dispatched");
    assert.equal(receipt.verified, undefined);
  }
  for (const tap of [2, -1, "0", null])
    assert.equal(scrollNative({ ...native, tap }), undefined);
});
