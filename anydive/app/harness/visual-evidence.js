const { hash } = require("./perception-context");
const sources = ["screen", "camera"];
const frameHash = (url, meta = {}) =>
  hash(
    url +
      JSON.stringify(meta.cursor || null) +
      (meta.cameraOrientation ? JSON.stringify(meta.cameraOrientation) : ""),
  );

// Bind background understanding to the images ACTUALLY attached to this
// checkpoint. This is deterministic selection, not semantic retrieval. Skip
// speech-onset images: they are historical reference, not the current view.
function attachedFrames(message) {
  const parts = Array.isArray(message?.content) ? message.content : [];
  const attached = new Map();
  for (let i = 0; i < parts.length; i++) {
    if (parts[i]?.type !== "input_text") continue;
    let meta;
    try {
      meta = JSON.parse(parts[i].text);
    } catch {
      continue;
    }
    if (!meta || meta.referenceOnly) continue;
    const primary = sources.includes(meta.lane)
      ? meta.lane
      : meta.source === "camera" || (meta.camera && !meta.callAssist)
        ? "camera"
        : "screen";
    for (let j = i + 1; parts[j]?.type === "input_image"; j++) {
      const index = j - i - 1;
      // Mixed views need explicit source indices. Never guess an image's
      // source from the prose in imageOrder, nor treat a crop as a new lane.
      const source =
        meta.imageSources?.[index] ??
        (meta.sources?.length > 1 ? null : primary);
      const url = parts[j].image_url;
      if (
        !sources.includes(source) ||
        attached.has(source) ||
        typeof url !== "string" ||
        !url
      )
        continue;
      const laneMeta = source === primary ? meta : meta.lanes?.[source] || {};
      const at = laneMeta.capturedAt ?? laneMeta.frameTime;
      attached.set(source, {
        source,
        ...(source === "camera" &&
          laneMeta.cameraOrientation && {
            cameraOrientation: laneMeta.cameraOrientation,
          }),
        imageIndex: index,
        frameHash: frameHash(url, laneMeta),
        ...(Number.isFinite(at) && at >= 0 && { capturedAt: at }),
        ...(Number.isSafeInteger(laneMeta.captureSequence) && {
          captureSequence: laneMeta.captureSequence,
        }),
      });
    }
  }
  return attached;
}

function bindObservations(message, selected, observations = []) {
  const attached = attachedFrames(message);
  const rows = Array.isArray(observations) ? observations : [];
  const bound = [];
  const visualEvidence = [];
  for (const source of new Set([...selected, ...attached.keys()])) {
    if (!sources.includes(source)) continue;
    const image = attached.get(source);
    const row = rows.find((value) => value?.source === source);
    // Identical pixels may be reused within the observer's original TTL, but
    // a result from AFTER the attached capture must not describe its past.
    const imageMatched = !!(
      image &&
      row &&
      row.frameHash === image.frameHash &&
      Number.isFinite(row.capturedAt) &&
      Number.isFinite(image.capturedAt) &&
      row.capturedAt <= image.capturedAt
    );
    const contextMatched = row?.contextMatched === true;
    const orientationMatched =
      source !== "camera" ||
      JSON.stringify(image?.cameraOrientation || null) ===
        JSON.stringify(row?.cameraOrientation || null);
    if (image && row)
      bound.push({
        ...row,
        imageMatched,
        referenceOnly: true,
        ...(!contextMatched && { facts: [] }),
        ...(!imageMatched && {
          facts: [],
          uncertainty:
            "This observation is not bound to the attached image. Only its earlier scene description is retained; inspect the attached image for the current request.",
        }),
        ...(!orientationMatched && {
          summary: "",
          sceneFacts: [],
          facts: [],
          uncertainty:
            "Camera viewpoint changed or is unknown. Re-read the attached frame with its current cameraOrientation; earlier directional descriptions are withheld.",
        }),
      });
    visualEvidence.push({
      source,
      attached: !!image,
      ...(image || {}),
      background: !image
        ? "no-image"
        : !row
          ? "unavailable"
          : !imageMatched
            ? "reference"
            : contextMatched
              ? "matched"
              : "scene-only",
      ...(row && {
        observationFrame: row.frame,
        observationCapturedAt: row.capturedAt,
        imageMatched,
        contextMatched,
      }),
    });
  }
  return { observations: bound, visualEvidence };
}

module.exports = { frameHash, attachedFrames, bindObservations };
