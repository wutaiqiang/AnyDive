const test = require("node:test");
const assert = require("node:assert/strict");
const { LatestRun } = require("../app/latest-run");

const tick = () => new Promise(setImmediate);

test("a newer submission cancels the old job and drops its late callbacks", async () => {
  const partials = [];
  const results = [];
  const errors = [];
  let first;
  const jobs = new LatestRun({
    run(input, { signal, partial }) {
      if (input === "old") {
        first = { signal, partial };
        return new Promise((resolve, reject) => {
          first.resolve = resolve;
          first.reject = reject;
        });
      }
      return Promise.resolve("done:" + input);
    },
    onPartial: (input, value) => partials.push([input, value]),
    onResult: (input, value) => results.push([input, value]),
    onError: (error) => errors.push(error),
  });
  jobs.submit("old");
  await tick();
  assert.equal(jobs.running, true);
  assert.equal(jobs.input, "old");
  jobs.submit("new");
  assert.equal(first.signal.aborted, true);
  first.partial("stale partial");
  first.resolve("stale result");
  await tick();
  assert.deepEqual(partials, []);
  assert.deepEqual(results, [["new", "done:new"]]);
  assert.deepEqual(errors, []);
  assert.equal(jobs.running, false);
  assert.equal(jobs.input, null);
});

test("abort before the scheduled job starts never invokes the runner", async () => {
  let calls = 0;
  const jobs = new LatestRun({
    run() {
      calls++;
    },
  });
  jobs.submit("value");
  assert.equal(jobs.abort(), true);
  assert.equal(jobs.abort(), false);
  await tick();
  assert.equal(calls, 0);
});

test("only the current job can report failure", async () => {
  const errors = [];
  let rejectFirst;
  const jobs = new LatestRun({
    run(input) {
      if (input === "first")
        return new Promise((_, reject) => (rejectFirst = reject));
      if (input === "broken") return Promise.reject(Error("active failure"));
      return Promise.resolve("ok");
    },
    onError: (error) => errors.push(error.message),
  });
  jobs.submit("first");
  await tick();
  jobs.submit("second");
  rejectFirst(Error("stale failure"));
  await tick();
  assert.deepEqual(errors, []);
  jobs.submit("broken");
  await tick();
  assert.deepEqual(errors, ["active failure"]);
});
