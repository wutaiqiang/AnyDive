const test = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const {
  initializeSystemTime,
  startupSystemTime,
} = require("../app/system-clock");
test("startup time is observed once, immutable and explicitly not a live clock", () => {
  let reads = 0;
  const a = initializeSystemTime(() => {
    reads++;
    return {
      observed: "startup",
      utc: "2026-12-25T00:00:00.000Z",
      timeZone: "UTC",
      utcOffsetMinutes: 0,
    };
  });
  assert.equal(
    initializeSystemTime(() => {
      throw Error("must not reread");
    }),
    a,
  );
  assert.equal(startupSystemTime(), a);
  assert.equal(reads, 1);
  assert(Object.isFrozen(a));
});
test("local date, IANA zone and offset follow the runtime OS, including DST and fractional offsets", () => {
  const file = require.resolve("../app/system-clock");
  for (const [TZ, utc, local, offset] of [
    ["Asia/Shanghai", "2026-12-24T18:04:05Z", "2026-12-25T02:04:05+08:00", 480],
    [
      "America/New_York",
      "2026-07-01T02:04:05Z",
      "2026-06-30T22:04:05-04:00",
      -240,
    ],
    [
      "America/New_York",
      "2026-12-25T02:04:05Z",
      "2026-12-24T21:04:05-05:00",
      -300,
    ],
    ["Asia/Kolkata", "2026-12-25T02:04:05Z", "2026-12-25T07:34:05+05:30", 330],
    ["UTC", "2026-12-25T02:04:05Z", "2026-12-25T02:04:05+00:00", 0],
  ]) {
    const result = JSON.parse(
      execFileSync(
        process.execPath,
        [
          "-e",
          `console.log(JSON.stringify(require(${JSON.stringify(file)}).readSystemTime(new Date(${JSON.stringify(utc)}))))`,
        ],
        { env: { ...process.env, TZ } },
      ),
    );
    assert.equal(result.local, local);
    assert.equal(result.utcOffsetMinutes, offset);
    assert.equal(result.utc, new Date(utc).toISOString());
    assert.match(result.observed, /not the current time/);
    assert.equal(typeof result.timeZone, "string");
  }
});

test("live decision time separates wall clock from process clock across wall-clock corrections", (t) => {
  const { decisionTime, clockSession } = require("../app/system-clock");
  const before = startupSystemTime();
  t.mock.method(Date, "now", () => 1700000000500);
  const a = decisionTime();
  t.mock.method(Date, "now", () => 1700000000000);
  const b = decisionTime();
  assert.equal(a.wallTimeMs - b.wallTimeMs, 500);
  assert(b.monotonicMs >= a.monotonicMs);
  assert.equal(a.clockSession, clockSession);
  assert.equal(a.clockSession, b.clockSession);
  assert.match(a.policy, /never subtract/);
  assert.equal(startupSystemTime(), before);
  const other = execFileSync(process.execPath, [
    "-e",
    `process.stdout.write(require(${JSON.stringify(require.resolve("../app/system-clock"))}).clockSession)`,
  ]).toString();
  assert.notEqual(other, clockSession);
});

test("ASR timing includes only measured event boundaries, including zero, and never inferred end/final", () => {
  const { inputTiming, clockSession } = require("../app/system-clock");
  assert.equal(inputTiming(), undefined);
  assert.equal(inputTiming({ finalMs: 0, end: 100 }), undefined);
  const timing = inputTiming({
    start: 0,
    speechEndAt: 40,
    firstCaptionAt: 20,
    finalAt: 60,
    reportedAt: 80,
    clockSession,
    partial: true,
    privateAudio: "secret",
  });
  assert.deepEqual(timing, {
    clock: "process-monotonic-ms",
    clockSession,
    speechStartAt: 0,
    speechEndAt: 40,
    firstCaptionAt: 20,
    recognitionFinalAt: 60,
    reportedAt: 80,
    tentative: true,
  });
  assert.equal(
    inputTiming({ start: NaN, finalAt: Infinity, reportedAt: -1 }),
    undefined,
  );
});
