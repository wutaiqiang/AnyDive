// A startup observation, not a live clock. Never use wall time for input leases.
let snapshot;
function readSystemTime(
  date = new Date(),
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const pad = (n, width = 2) => String(n).padStart(width, "0");
  const offset = -date.getTimezoneOffset();
  const sign = offset < 0 ? "-" : "+";
  const abs = Math.abs(offset);
  return Object.freeze({
    observed:
      "application-startup-only; not the current time of later requests",
    utc: date.toISOString(),
    local: `${pad(date.getFullYear(), 4)}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`,
    timeZone: zone || null,
    utcOffsetMinutes: offset === 0 ? 0 : offset,
  });
}
function initializeSystemTime(read = readSystemTime) {
  return (snapshot ??= Object.freeze(read()));
}
function startupSystemTime() {
  return snapshot;
}
module.exports = { readSystemTime, initializeSystemTime, startupSystemTime };
