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

function detector({ nativeImage, maxEdge, observe, report = () => {} }) {
  return (route, frame, context, signal) => {
    signal?.throwIfAborted();
    // Called only AFTER lane admission and duplicate suppression, not on
    // every arriving camera frame. At most one encode per admitted request.
    const input = prepare(nativeImage, frame, maxEdge());
    signal?.throwIfAborted();
    try {
      report({
        laneSource: context.source,
        frame: frame.sequence,
        imageWidth: input.meta.observationImage.width,
        imageHeight: input.meta.observationImage.height,
      });
    } catch {}
    return observe(route, input, context, signal);
  };
}

module.exports = { RESOLUTIONS, resolution, prepare, detector };
