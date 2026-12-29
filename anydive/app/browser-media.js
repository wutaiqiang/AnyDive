// Serialized fixed adapter; arguments are validated data, never source code.
function operateMedia(action, value) {
  const fail = (reason, failureKind = "unavailable") =>
    JSON.stringify({ status: "not-dispatched", reason, failureKind });
  if (!/^https?:$/.test(location.protocol))
    return fail("Unsupported document.");
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (
      r.width <= 0 ||
      r.height <= 0 ||
      r.bottom <= 0 ||
      r.right <= 0 ||
      r.top >= innerHeight ||
      r.left >= innerWidth
    )
      return false;
    for (let p = el, depth = 0; p; p = p.parentElement) {
      if (++depth > 64 || p.hidden || p.getAttribute("aria-hidden") === "true")
        return false;
      const style = getComputedStyle(p);
      if (
        style.display === "none" ||
        style.visibility !== "visible" ||
        Number(style.opacity) === 0
      )
        return false;
    }
    return true;
  };
  const players = [...document.querySelectorAll("video")].filter(visible);
  if (players.length !== 1)
    return fail(
      "Need one unambiguous visible top-level video; use visual targeting.",
      players.length > 1 ? "ambiguous" : "unavailable",
    );
  const video = players[0];
  if (
    !["media_pause", "media_play", "media_seek", "media_volume"].includes(
      action,
    )
  )
    return fail("Unsupported media operation.");
  if (
    action === "media_volume" &&
    !(Number.isFinite(value) && value >= 0 && value <= 1)
  )
    return fail("Invalid volume.");
  if (action === "media_seek") {
    if (!(Number.isFinite(value) && value >= 0 && value <= 2592000))
      return fail("Invalid time.");
    let allowed = false;
    for (let i = 0; i < Math.min(video.seekable.length, 32); i++)
      if (value >= video.seekable.start(i) && value <= video.seekable.end(i))
        allowed = true;
    if (!allowed)
      return fail("Requested time is not seekable; inspect the player.");
  }
  try {
    if (action === "media_pause") video.pause();
    if (action === "media_play") video.play()?.catch(() => {});
    if (action === "media_seek") video.currentTime = value;
    if (action === "media_volume") video.volume = value;
    const verified =
      action === "media_pause"
        ? video.paused === true
        : action === "media_play"
          ? video.paused === false && video.ended === false
          : action === "media_seek"
            ? video.seeking === false &&
              Math.abs(video.currentTime - value) <= 0.25
            : Math.abs(video.volume - value) <= 0.01;
    return JSON.stringify({
      status: verified ? "verified" : "dispatched",
      state: {
        paused: video.paused === true,
        ended: video.ended === true,
        seeking: video.seeking === true,
        currentTime: video.currentTime,
        volume: video.volume,
      },
    });
  } catch {
    return JSON.stringify({
      status: "unknown",
      reason: "Player may have received input; inspect its state.",
    });
  }
}
module.exports = { operateMedia };
