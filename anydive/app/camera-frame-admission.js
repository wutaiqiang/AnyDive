// Bind incoming pixels to their capture time and call lifetime. Arrival time
// is NOT capture time: a delayed renderer/IPC must not rejuvenate an old pose.
class CameraFrameAdmission {
  constructor({
    clock = () => performance.timeOrigin + performance.now(),
    maxAgeMs = 1500,
  } = {}) {
    this.clock = clock;
    this.maxAgeMs = maxAgeMs;
    this.epoch = null;
    this.sequence = 0;
  }
  accept(value, epoch, capture) {
    const ageMs = this.clock() - value?.capturedAt;
    if (
      value?.epoch !== epoch ||
      !Number.isSafeInteger(value?.sequence) ||
      value.sequence < 1 ||
      !Number.isFinite(value?.capturedAt) ||
      !Number.isFinite(ageMs) ||
      ageMs < 0 ||
      ageMs > this.maxAgeMs ||
      (this.epoch === epoch && value.sequence <= this.sequence)
    )
      return false;
    if (!capture.push(value.image, { ageMs })) return false;
    this.epoch = epoch;
    this.sequence = value.sequence;
    return true;
  }
}
module.exports = { CameraFrameAdmission };
