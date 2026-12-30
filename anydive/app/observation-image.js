// Only the resident, read-only eye receives these thumbnails. Never mutate
// the shared capture: grounding, crops, OCR, preview and recording retain it.
const RESOLUTIONS = Object.freeze(["auto", 640, 960, 1440]);
function resolution(value) {
  return RESOLUTIONS.includes(value) ? value : "auto";
}

function prepare(nativeImage, frame, maxEdge = "auto") {
  maxEdge = resolution(maxEdge);
  const source = nativeImage.createFromDataURL(frame.url);
  if (!source || source.isEmpty()) throw Error("Empty observation image.");
  const size = source.getSize();
  if (
    !Number.isSafeInteger(size.width) ||
    !Number.isSafeInteger(size.height) ||
    size.width < 1 ||
    size.height < 1 ||
    size.width > 32768 ||
    size.height > 32768
  )
    throw Error("Invalid observation image dimensions.");
  const longest = Math.max(size.width, size.height);
  const bounds = frame.meta?.displayBounds;
  const logicalEdge =
    bounds &&
    [bounds.width, bounds.height].every(
      (n) => Number.isFinite(n) && n > 0 && n <= 32768,
    )
      ? Math.max(bounds.width, bounds.height)
      : longest;
  // Desktop logical bounds already account for Retina scaling. Do not apply
  // the display scaleFactor a second time to an already resized capture.
  // Cameras have no logical desktop size and use 75% of their source edge.
  // A wide external display cannot make background requests arbitrarily big.
  const limit =
    maxEdge === "auto"
      ? Math.min(1280, Math.max(640, logicalEdge * 0.75))
      : maxEdge;
  const scale = Math.min(
    1,
    limit / longest,
    maxEdge === "auto" ? Math.sqrt(921600 / (size.width * size.height)) : 1,
  );
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  let url = frame.url;
  if (scale < 1) {
    const resized = source.resize({ width, height, quality: "good" });
    const jpeg = resized.toJPEG(76);
    if (!jpeg.length) throw Error("Could not encode observation image.");
    url = "data:image/jpeg;base64," + jpeg.toString("base64");
  }
  return {
    ...frame,
    url,
    meta: {
      ...frame.meta,
      observationImage: {
        width,
        height,
        sourceWidth: size.width,
        sourceHeight: size.height,
        maxEdge,
        // Geometry still refers to the complete, uncropped source. Neither
        // display bounds nor normalized cursor/target coordinates change.
        fullFrame: true,
      },
    },
  };
}

// Context around the attention point, not just a button-sized crop. The full
// overview remains attached so an image inside a webpage is not mistaken for
// the actual application chrome. Never upscale a thumbnail to invent detail.
function attentionCrop(nativeImage, frame, interaction) {
  if (
    !interaction ||
    !Array.isArray(interaction.point) ||
    interaction.point.length !== 2 ||
    !interaction.point.every(
      (n) => Number.isFinite(n) && n >= 0 && n <= 1000,
    ) ||
    frame.at < interaction.at + 300
  )
    return null;
  const image = nativeImage.createFromDataURL(frame.url);
  if (!image || image.isEmpty()) return null;
  const { width, height } = image.getSize();
  const bounds = frame.meta?.displayBounds;
  if (!(width > 0 && height > 0 && bounds?.width > 0 && bounds?.height > 0))
    return null;
  const w = Math.min(
    width,
    Math.max(64, Math.round((620 * width) / bounds.width)),
  );
  const h = Math.min(
    height,
    Math.max(64, Math.round((460 * height) / bounds.height)),
  );
  const x = Math.max(
    0,
    Math.min(
      width - w,
      Math.round((interaction.point[0] * width) / 1000 - w / 2),
    ),
  );
  const y = Math.max(
    0,
    Math.min(
      height - h,
      Math.round((interaction.point[1] * height) / 1000 - h / 2),
    ),
  );
  let crop = image.crop({ x, y, width: w, height: h });
  const scale = Math.min(1, 768 / Math.max(w, h));
  const size = { width: Math.round(w * scale), height: Math.round(h * scale) };
  if (scale < 1) crop = crop.resize({ ...size, quality: "best" });
  return {
    url: "data:image/jpeg;base64," + crop.toJPEG(88).toString("base64"),
    region: [
      (1000 * x) / width,
      (1000 * y) / height,
      (1000 * w) / width,
      (1000 * h) / height,
    ],
    ...size,
    frame: frame.sequence,
    capturedAt: frame.at,
  };
}
function detector({
  nativeImage,
  maxEdge,
  observe,
  reference,
  controls,
  report = () => {},
}) {
  return (route, frame, context, signal) => {
    signal?.throwIfAborted();
    // Called only AFTER lane admission and duplicate suppression, not on
    // every arriving camera frame. At most one encode per admitted request.
    const input = prepare(nativeImage, frame, maxEdge());
    if (context.source === "screen" && context.interaction) {
      const found = controls?.(frame);
      if (found?.length) input.meta.controls = found;
      const detail = attentionCrop(nativeImage, frame, context.interaction);
      if (detail) input.detail = detail;
      const before = reference?.(context.interaction.id);
      if (
        before &&
        before.at <= context.interaction.at &&
        context.interaction.at - before.at < 1800
      )
        input.before = prepare(nativeImage, before, 640);
    }
    signal?.throwIfAborted();
    try {
      report({
        laneSource: context.source,
        frame: frame.sequence,
        imageWidth: input.meta.observationImage.width,
        imageHeight: input.meta.observationImage.height,
        detailWidth: input.detail?.width,
        detailHeight: input.detail?.height,
      });
    } catch {}
    return observe(route, input, context, signal);
  };
}

module.exports = { RESOLUTIONS, resolution, prepare, detector, attentionCrop };
