// Native events retain their measured position/time; a later cursor sample
// must never masquerade as the location of an earlier click.
function bridge() {
  if (process.platform !== "darwin") return null;
  try {
    const lib = require("koffi").load(
      require("node:path").join(process.resourcesPath, "DesktopInput.dylib"),
    );
    return {
      start: lib.func("int32_t anydive_pointer_start(void)"),
      stop: lib.func("void anydive_pointer_stop(void)"),
      read: lib.func("int32_t anydive_pointer_read(_Out_ double *, int32_t)"),
      time: lib.func("double anydive_pointer_time(void)"),
    };
  } catch {
    return null;
  }
}
class DesktopPointer {
  constructor({
    api,
    enabled,
    accept,
    check = () => {},
    report = () => {},
    clock = () => performance.now(),
  }) {
    Object.assign(this, { api, enabled, accept, check, report, clock });
  }
  emit(state) {
    try {
      this.report(state);
    } catch {}
  }
  start() {
    if (this.timer) return;
    this.api ??= bridge();
    this.tick();
    this.timer = setInterval(() => this.tick(), 60);
    this.timer.unref?.();
  }
  tick() {
    try {
      this.check();
      if (!this.api || !this.enabled()) {
        if (this.running) this.api.stop();
        this.running = false;
        this.failed = false;
        return;
      }
      if (!this.running) {
        if (this.failed) return;
        this.running = this.api.start() === 1;
        if (!this.running) {
          this.failed = true;
          this.emit("unavailable");
          return;
        }
      }
      const row = new Float64Array(6);
      if (this.api.read(row, row.length) !== 1) return;
      const [sequence, nativeAt, x, y, pid, count] = row;
      const age = this.api.time() - nativeAt;
      if (
        !Number.isSafeInteger(sequence) ||
        sequence <= (this.sequence || 0) ||
        ![x, y, age].every(Number.isFinite) ||
        age < 0 ||
        age > 1000 ||
        !Number.isSafeInteger(pid) ||
        pid <= 0 ||
        !Number.isSafeInteger(count) ||
        count < 1
      )
        return;
      this.sequence = sequence;
      this.accept({ sequence, at: this.clock() - age, x, y, pid, count });
    } catch {
      this.stop();
      this.emit("unavailable");
    }
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    try {
      if (this.running) this.api?.stop();
    } catch {}
    this.running = false;
  }
}
module.exports = { DesktopPointer };
