const { test } = require("node:test");
const assert = require("node:assert/strict");
const { runQuorum } = require("../app/harness/quorum");

test("quorum stops early and cancels slower routes", async () => {
  let cancelled = false;
  const { results, aborted } = await runQuorum({
    tasks: [
      async () => ({ state: "point", x: 10, y: 20 }),
      async () => ({ state: "point", x: 12, y: 22 }),
      async () => ({ state: "none" }),
      async (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled = true;
              reject(Error("aborted"));
            },
            { once: true },
          );
        }),
    ],
    quorum: 0.75,
    hasWinner: (list) => list.some((item) => item?.state === "point"),
  });
  assert.equal(cancelled, true);
  assert.equal(aborted, true);
  assert.equal(results.filter(Boolean).length, 3);
});

test("all-none waits for grace then cancels stragglers", async () => {
  let cancelled = false;
  const started = performance.now();
  const { results } = await runQuorum({
    tasks: [
      async () => ({ state: "none" }),
      async () => ({ state: "none" }),
      async () => ({ state: "none" }),
      async (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener(
            "abort",
            () => {
              cancelled = true;
              reject(Error("aborted"));
            },
            { once: true },
          );
        }),
    ],
    quorum: 0.75,
    graceMs: 25,
    hasWinner: (list) => list.some((item) => item?.state === "point"),
  });
  assert.equal(cancelled, true);
  assert(performance.now() - started < 500);
  assert.equal(results.filter(Boolean).length, 3);
});

test("deadline bounds stalled routes and records cancelled entries", async () => {
  const { results } = await runQuorum({
    tasks: [
      async () => ({ state: "point", x: 1, y: 1 }),
      async (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(Error("aborted")), {
            once: true,
          });
        }),
    ],
    quorum: 1,
    deadlineMs: 20,
    hasWinner: (list) => list.some((item) => item?.state === "point"),
  });
  assert.equal(results[0].state, "point");
  assert.equal(results[1].state, "cancelled");
});
