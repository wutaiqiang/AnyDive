// One contract for camera capture, background eyes, decision and localization.
// This describes presentation; it NEVER transforms image bytes or tool boxes.
function cameraOrientation(previewMirrored) {
  return {
    pixels: "camera_raw",
    coordinates: "raw_frame_normalized_1000",
    previewMirrored:
      typeof previewMirrored === "boolean" ? previewMirrored : null,
    userDirections: "preview",
    bodyDirections: "person_anatomical",
  };
}
const instructions =
  "Camera orientation: AnyDive sends raw camera pixels, not its mirrored preview. " +
  "Camera tool coordinates always refer to the attached raw frame; never mirror a returned box. " +
  "Interpret and describe ordinary camera left/right from the user's preview viewpoint: " +
  "cameraOrientation.previewMirrored=true reverses horizontal image sides for conversation only; false does not. " +
  "'My left/right hand' means the person's anatomical side, not image-left/right; do not infer it from image position alone. " +
  "Up/down do not change. When the relevant viewpoint or pose is unclear, ask briefly rather than guess. " +
  "The renderer mirrors video and boxes together exactly once. Desktop images, coordinates and directions are unchanged.";
module.exports = { cameraOrientation, instructions };
