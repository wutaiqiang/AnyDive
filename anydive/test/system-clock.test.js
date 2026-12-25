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
