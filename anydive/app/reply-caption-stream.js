const { ReplyStreamGate } = require("./reply-stream-gate");

// One reply owns two independently switchable sinks. Model completion is NOT
// playback completion: retain the display lease while queued speech drains.
class ReplyCaptionStream {
  constructor({ show, clear, interval = 50 }) {
    Object.assign(this, { show, clear, interval });
    this.gate = new ReplyStreamGate();
    this.sequence = 0;
  }
  push(text, token) {
    if (typeof text !== "string" || !text.trim() || !this.gate.admit(token))
      return false;
    if (this.token !== token) {
      this.detach?.();
      clearTimeout(this.timer);
      this.timer = null;
      this.token = token;
      this.id = ++this.sequence;
      this.mode = "text";
      this.progressEnd = 0;
      this.progressStart = 0;
      this.complete = false;
      const abort = () => this.cancel(token);
      token.signal?.addEventListener("abort", abort, { once: true });
      this.detach = () => token.signal?.removeEventListener("abort", abort);
    }
    this.text = text;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.token === token && !token.signal?.aborted) this.publish();
      }, this.interval);
      this.timer.unref?.();
    }
    return true;
  }
  publish() {
    if (!this.text) return;
    this.show(this.text, {
      id: this.id,
      mode: this.mode,
      progressEnd: this.progressEnd,
      progressStart: this.progressStart,
      complete: this.complete,
    });
  }
  expectSpeech(token) {
    if (token !== this.token || token.signal?.aborted) return false;
    this.mode = "speech";
    return true;
  }
  progress(end, token) {
    if (token !== this.token || token.signal?.aborted || this.mode !== "speech")
      return false;
    if (!Number.isSafeInteger(end) || end <= this.progressEnd) return false;
    this.progressStart = this.progressEnd;
    this.progressEnd = end;
    this.publish();
    return true;
  }
  speechEnded(token) {
    if (token !== this.token || token.signal?.aborted) return;
    // Failed/muted narration leaves a readable text channel, never a stuck
    // subtitle waiting forever on audio that will not arrive.
    this.mode = "text";
    this.publish();
  }
  finish(text, token) {
    if (token !== this.token || token.signal?.aborted)
      return this.cancel(token);
    clearTimeout(this.timer);
    this.timer = null;
    this.gate.revoke(token); // no late model deltas after finish
    this.text = typeof text === "string" ? text : "";
    this.complete = true;
    this.publish();
  }
  ownsText(text) {
    return !!this.token && text === this.text;
  }
  cancel(token = this.token) {
    if (!token) return;
    this.gate.revoke(token);
    if (token !== this.token) return;
    this.detach?.();
    this.detach = null;
    clearTimeout(this.timer);
    this.timer = null;
    this.token = null;
    this.text = "";
    this.clear();
  }
}
module.exports = { ReplyCaptionStream };
