const test = require("node:test");
const assert = require("node:assert/strict");
const { RecordingQuitGate } = require("../app/recording-quit");
const tick = () => new Promise(setImmediate);
test("recording exit needs explicit confirmation and repeated Quit cannot bypass save", async () => {
  let confirm,
    save,
    active = true,
    quits = 0,
    prompts = 0,
    stops = 0;
  const gate = new RecordingQuitGate({
    active: () => active,
    confirm: () => {
      prompts++;
      return new Promise((r) => (confirm = r));
    },
    stop: () => {
      stops++;
      return new Promise((r) => (save = r));
    },
    quit: () => quits++,
  });
  let prevented = 0;
  const event = { preventDefault: () => prevented++ };
  assert.equal(gate.handle(event), true);
  gate.handle(event);
  assert.equal(prompts, 1);
  confirm(true);
  await tick();
  assert.equal(stops, 1);
  active = false;
  gate.handle(event);
  assert.equal(prevented, 3);
  assert.equal(quits, 0);
  save();
  await gate.finished;
  assert.equal(quits, 1);
  assert.equal(gate.handle(event), false);
});
test("cancelled exit leaves recording and later can retry", async () => {
  let stops = 0,
    quits = 0;
  const states = [];
  const gate = new RecordingQuitGate({
    active: () => true,
    confirm: async () => false,
    stop: async () => stops++,
    quit: () => quits++,
    report: (s) => states.push(s),
  });
  gate.handle({ preventDefault() {} });
  await gate.finished;
  assert.deepEqual(states, ["started", "cancelled"]);
  assert.equal(stops, 0);
  assert.equal(quits, 0);
  gate.confirm = async () => true;
  gate.handle({ preventDefault() {} });
  await gate.finished;
  assert.equal(stops, 1);
  assert.equal(quits, 1);
});
test("no recording means no confirmation; failed save does not silently exit", async () => {
  const gate = new RecordingQuitGate({ active: () => false });
  assert.equal(
    gate.handle({
      preventDefault() {
        throw Error("unexpected");
      },
    }),
    false,
  );
  const states = [];
  gate.active = () => true;
  gate.confirm = async () => true;
  gate.stop = async () => {
    throw Error("private failure");
  };
  gate.report = (s) => states.push(s);
  gate.handle({ preventDefault() {} });
  await gate.finished;
  assert.equal(gate.approved, undefined);
  assert.equal(states.at(-1), "failed");
});
