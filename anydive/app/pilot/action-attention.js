// Attention is a read-only hint for ONE dispatched step, never a click target
// or a success certificate. Full AFTER remains attached to every review.
class ActionAttention {
  constructor({ clock = () => performance.now(), report = () => {} } = {}) {
    this.clock = clock;
    this.report = report;
  }
  arm({ stepId, target, frame, displayRevision, page }) {
    this.clear("next-step");
    const box = target?.box;
    if (
      !Number.isSafeInteger(stepId) ||
      !Number.isSafeInteger(frame?.frame) ||
      target?.role !== "action" ||
      !require("./grounding").verifiedPoint(target) ||
      !Array.isArray(box) ||
      box.length !== 4 ||
      !box.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000) ||
      box[2] <= box[0] ||
      box[3] <= box[1] ||
      target.x < box[0] ||
      target.x > box[2] ||
      target.y < box[1] ||
      target.y > box[3] ||
      box[2] - box[0] > 550 ||
      box[3] - box[1] > 550
    )
      return false;
    // Include nearby labels/field context, not just the button/icon pixels.
    const width = Math.ceil(
      Math.min(750, Math.max(320, (box[2] - box[0]) * 2.5)),
    );
    const height = Math.ceil(
      Math.min(650, Math.max(240, (box[3] - box[1]) * 2.5)),
    );
    const region = {
      x: Math.round(
        Math.max(0, Math.min(1000 - width, (box[0] + box[2] - width) / 2)),
      ),
      y: Math.round(
        Math.max(0, Math.min(1000 - height, (box[1] + box[3] - height) / 2)),
      ),
      w: width,
      h: height,
    };
    this.focus = {
      stepId,
      region,
      displayRevision,
      displayId: frame.displayId,
      app: frame.app,
      lane: frame.lane,
      frame: frame.frame,
      page,
      until: this.clock() + 10000,
    };
    this.report("detail", "verified-target", frame.frame);
    return true;
  }
  forStep(ticket, frame, displayRevision, page) {
    const f = this.focus;
    if (!f) return null;
    let reason;
    if (this.clock() > f.until) reason = "expired";
    else if (
      f.displayRevision !== displayRevision ||
      f.displayId !== frame.displayId ||
      f.app !== frame.app ||
      f.lane !== frame.lane ||
      f.page !== page
    )
      reason = "surface-changed";
    else if (
      !ticket?.fresh ||
      ticket.pending?.row?.id !== f.stepId ||
      !Number.isSafeInteger(frame.frame) ||
      frame.frame <= f.frame
    )
      reason = "stale-evidence";
    if (reason) {
      this.clear(reason, frame.frame);
      return null;
    }
    return {
      stepId: f.stepId,
      frame: frame.frame,
      region: { ...f.region },
      surface: {
        displayRevision,
        displayId: frame.displayId,
        app: frame.app,
        lane: frame.lane,
        page,
      },
      coordinate_system: "normalized_1000",
      policy:
        "Attention window from a prior grounded target, NOT proof the target stayed there. Inspect full AFTER first for page/dialog/recipient changes. Detail only helps read the SAME fresh frame; it cannot certify off-crop effects or authorize input.",
    };
  }
  clear(reason = "settled", frame) {
    if (this.focus) this.report("overview", reason, frame);
    this.focus = null;
  }
}
// Reuse the scope, never the old pixels/coordinates. The caller passes its
// current AFTER frame; navigation, another display or a new target outside
// the window immediately zooms out to ordinary target-centered grounding.
function groundingAttentionRegion(
  window,
  frame,
  displayRevision,
  page,
  target,
) {
  const surface = window?.surface,
    region = window?.region;
  if (
    !surface ||
    !Number.isSafeInteger(frame?.frame) ||
    window.frame !== frame.frame ||
    surface.displayRevision !== displayRevision ||
    surface.displayId !== frame.displayId ||
    surface.app !== frame.app ||
    surface.lane !== frame.lane ||
    surface.page !== page ||
    !region ||
    ![region.x, region.y, region.w, region.h].every(Number.isFinite) ||
    region.x < 0 ||
    region.y < 0 ||
    region.w <= 0 ||
    region.h <= 0 ||
    region.x + region.w > 1000 ||
    region.y + region.h > 1000 ||
    !Number.isFinite(target?.x) ||
    !Number.isFinite(target?.y) ||
    target.x < region.x ||
    target.x > region.x + region.w ||
    target.y < region.y ||
    target.y > region.y + region.h
  )
    return undefined;
  return { ...region };
}
function detailImage(image, region, nativeImage) {
  try {
    if (
      !region ||
      ![region.x, region.y, region.w, region.h].every(Number.isFinite) ||
      region.x < 0 ||
      region.y < 0 ||
      region.w <= 0 ||
      region.h <= 0 ||
      region.x + region.w > 1000 ||
      region.y + region.h > 1000
    )
      return null;
    const source = nativeImage.createFromDataURL(image);
    if (source.isEmpty()) return null;
    // Decode/crop this exact AFTER, never acquire another asynchronous frame.
    const size = source.getSize();
    if (![size.width, size.height].every((n) => Number.isFinite(n) && n > 0))
      return null;
    const x = Math.floor((region.x * size.width) / 1000),
      y = Math.floor((region.y * size.height) / 1000);
    const width = Math.min(
        size.width - x,
        Math.ceil((region.w * size.width) / 1000),
      ),
      height = Math.min(
        size.height - y,
        Math.ceil((region.h * size.height) / 1000),
      );
    if (width < 16 || height < 16) return null;
    let crop = source.crop({ x, y, width, height });
    // This is a reading aid, not a new grounding canvas: do not upscale or
    // add a second high-resolution capture/POST. Bound extra image cost.
    if (Math.max(width, height) > 640)
      crop = crop.resize(width >= height ? { width: 640 } : { height: 640 });
    return {
      image: "data:image/jpeg;base64," + crop.toJPEG(85).toString("base64"),
      viewport: [0, 0, 1000, 1000],
    };
  } catch {
    return null;
  } // A missing optional crop cannot block the full review.
}
module.exports = { ActionAttention, detailImage, groundingAttentionRegion };
