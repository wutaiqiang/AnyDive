const { Reobserve } = require("../input-guard");
const { normalizeUrl } = require("../browser-tabs");

// Local pre-commit fence, not another LLM. Tiny hover/cursor/video regions do
// not imply navigation; a widespread change means the plan needs fresh eyes.
function changedView(before, after) {
  if (before?.length !== 5760 || after?.length !== 5760) return null;
  let changed = 0;
  for (let by = 0; by < 4; by++) {
    for (let bx = 0; bx < 6; bx++) {
      let delta = 0;
      for (let y = 8 + by * 11; y < 19 + by * 11; y++)
        for (let x = bx * 16; x < (bx + 1) * 16; x++)
          delta += Math.abs(before[y * 96 + x] - after[y * 96 + x]);
      if (delta / 176 > 14) changed++;
    }
  }
  return changed >= 15;
}
const address = (page) => normalizeUrl(page?.url, { preserveFragment: true });
const sameForeground = (a, b) =>
  !a || (!!b && a.pid === b.pid && a.bundle === b.bundle);

async function checkScrollContext(
  baseline,
  { signal, foreground, page, sample } = {},
) {
  const reject = (contextChange) => {
    throw Object.assign(
      new Reobserve(
        "The page or foreground changed since this scroll was planned. No scroll was sent. Discard the old step, inspect the CURRENT page and remaining goal; never replay this delta on the new page.",
      ),
      { code: "scroll-context-changed", contextChange },
    );
  };
  signal.throwIfAborted();
  if (!baseline) return;
  if (!sameForeground(baseline.foreground, foreground?.()))
    reject("foreground");
  // Page and pixels are independent evidence gathered concurrently. A known
  // URL disappearing is not permission to silently downgrade the fence.
  const [currentPage, currentSample] = await Promise.all([
    address(baseline.page) ? page?.() : null,
    baseline.sample && sample ? sample() : null,
  ]);
  signal.throwIfAborted();
  if (!sameForeground(baseline.foreground, foreground?.()))
    reject("foreground");
  if (currentPage && !sameForeground(baseline.page, currentPage))
    reject("foreground");
  if (
    address(baseline.page) &&
    (address(baseline.page) !== address(currentPage) ||
      !sameForeground(baseline.page, currentPage))
  )
    reject("page");
  if (
    baseline.sample &&
    sample &&
    changedView(baseline.sample, currentSample) !== false
  )
    reject("pixels");
}
module.exports = { changedView, checkScrollContext };
