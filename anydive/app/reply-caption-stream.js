const { ReplyStreamGate } = require("./reply-stream-gate");

// Text output has independent ownership from narration. Muting ASR/TTS cannot
// freeze a live caption; tools, source cancellation and a new turn revoke it.
class ReplyCaptionStream {
  constructor({ show, clear, interval = 50 }) {
    Object.assign(this, { show, clear, interval });
    this.gate = new ReplyStreamGate();
  }
  push(text, token) {
    if (typeof text !== "string" || !text.trim() || !this.gate.admit(token))
      return false;
    if (this.token !== token) {
      this.detach?.();
      clearTimeout(this.timer);
      this.timer = null;
      this.token = token;
      const abort = () => this.cancel(token);
      token.signal?.addEventListener("abort", abort, { once: true });
      this.detach = () => token.signal?.removeEventListener("abort", abort);
    }
    this.text = text;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        if (this.token === token && this.gate.admit(token))
          this.show(this.text, { tail: true });
      }, this.interval);
      this.timer.unref?.();
    }
    return true;
  }
  finish(text, token) {
    if (token !== this.token || token.signal?.aborted)
      return this.cancel(token);
    this.retire(token);
    this.show(text);
  }
  retire(token) {
    this.gate.revoke(token);
    this.detach?.();
    this.detach = null;
    clearTimeout(this.timer);
    this.timer = null;
    this.token = null;
    this.text = "";
  }
  cancel(token = this.token) {
    if (!token) return;
    this.gate.revoke(token);
    if (token !== this.token) return;
    this.retire(token);
    this.clear();
  }
}
module.exports = { ReplyCaptionStream };
