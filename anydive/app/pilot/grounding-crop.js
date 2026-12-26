// Canonical 1000 × 1000 grounding canvas. Models sometimes return crop pixels
// despite normalized_1000 instructions; here both units are identical. Keep
// aspect ratio with padding, and remove that padding before desktop mapping.
function squareCrop(image, region, nativeImage) {
  const { width, height } = image.getSize();
  const x = Math.max(
    0,
    Math.min(width - 1, Math.round((region.x * width) / 1000)),
  );
  const y = Math.max(
    0,
    Math.min(height - 1, Math.round((region.y * height) / 1000)),
  );
  const w = Math.max(
    1,
    Math.min(width - x, Math.round((region.w * width) / 1000)),
  );
  const h = Math.max(
    1,
    Math.min(height - y, Math.round((region.h * height) / 1000)),
  );
  if (w < 32 || h < 32) return null;
  const factor = 1000 / Math.max(w, h);
  const rw = Math.round(w * factor),
    rh = Math.round(h * factor);
  const left = Math.floor((1000 - rw) / 2),
    top = Math.floor((1000 - rh) / 2);
  const resized = image
    .crop({ x, y, width: w, height: h })
    .resize({ width: rw, height: rh, quality: "best" });
  const pixels = resized.toBitmap();
  if (pixels.length !== rw * rh * 4)
    throw Error("Invalid grounding crop size.");
  const canvas = Buffer.alloc(1000 * 1000 * 4, 255);
  for (let row = 0; row < rh; row++)
    pixels.copy(
      canvas,
      ((top + row) * 1000 + left) * 4,
      row * rw * 4,
      (row + 1) * rw * 4,
    );
  return {
    image:
      "data:image/jpeg;base64," +
      nativeImage
        .createFromBitmap(canvas, { width: 1000, height: 1000 })
        .toJPEG(88)
        .toString("base64"),
    viewport: [left, top, rw, rh],
  };
}
function cropPoint(point, viewport) {
  if (!point?.found || !viewport) return point;
  const [x, y, w, h] = viewport;
  if (![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  const within = (px, py) => px >= x && px <= x + w && py >= y && py <= y + h;
  if (
    !within(point.x, point.y) ||
    (point.box &&
      (!within(point.box[0], point.box[1]) ||
        !within(point.box[2], point.box[3])))
  )
    return null;
  const convert = (px, py) => [(1000 * (px - x)) / w, (1000 * (py - y)) / h];
  const [px, py] = convert(point.x, point.y);
  return {
    ...point,
    x: px,
    y: py,
    ...(point.box && {
      box: [
        ...convert(point.box[0], point.box[1]),
        ...convert(point.box[2], point.box[3]),
      ],
    }),
  };
}
module.exports = { squareCrop, cropPoint };
