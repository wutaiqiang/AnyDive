// A second Quit must not bypass the first request while a recording flushes.
class RecordingQuitGate {
  constructor({ active, confirm, stop, quit, report = () => {} }) {
    Object.assign(this, { active, confirm, stop, quit, report });
  }
  handle(event) {
    if (this.approved || (!this.pending && !this.active())) return false;
    event.preventDefault();
    if (this.pending) return true;
    this.pending = true;
    this.report("started");
    this.finished = (async () => {
      let confirmed = false;
      try {
        confirmed = await this.confirm();
        if (!confirmed) {
          this.report("cancelled");
          return;
        }
        await this.stop();
        this.report("completed");
        this.approved = true;
      } catch {
        // Do not exit silently if confirmation or recording finalization
        // failed. The user retains the window to save/retry explicitly.
        this.report("failed");
      } finally {
        this.pending = false;
        if (this.approved) this.quit();
      }
    })();
    return true;
  }
}
module.exports = { RecordingQuitGate };
