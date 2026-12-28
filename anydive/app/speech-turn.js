const { filler, turnStopCommand } = require("./interaction");
// A VAD onset during playback is only a candidate interruption. Do not
// execute a prefix, pause a pending question or stop TTS on an echo.
const normalized = (text) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const stopCommand =
  /^(?:停|停止|停下|停一下|停止播放|停止朗读|取消|算了|别说了|闭嘴|不对|错了|等一下|等下|stop|wait|pause|cancel)$/u;
// Backchannels keep the current narration; only an exact whole utterance is
// exempt. "继续发送" or "嗯，选第二个" must still interrupt.
function speechFeedback(text) {
  if (typeof text !== "string") return false;
  const feedback = (part) =>
    filler(part) ||
    /^(?:继续(?:说|讲|吧)?|(?:请)?(?:你)?(?:接着|继续)(?:说|讲)(?:吧)?|请继续|你说我听着|别停|不要停|goon|keepgoing|keeptalking|continue(?:speaking)?|carryon|uhhuh|mhm|yeah|yes|right|gotit|sure)$/iu.test(
      normalized(part),
    );
  if (feedback(text)) return true;
  const parts = text.split(/[，,。.!！?？;；]+/u).filter((part) => part.trim());
  return parts.length > 0 && parts.every(feedback);
}
function questionAnswer(text, question) {
  if (!question) return false;
  const value = normalized(text);
  return (
    !!value &&
    (question.options?.some((option) => normalized(option) === value) ||
      /^(?:好|好的|是|是的|对|可以|确认|继续|不|不是|不要|否|yes|no|ok|okay)$/iu.test(
        value,
      ))
  );
}
function echo(text, reply) {
  const value = normalized(text);
  if (!value) return true;
  if (stopCommand.test(value)) return false;
  if (reply.includes(value)) return true;
  // Allow small recognition differences in longer pieces of our own speech.
  if (value.length < 5)
    return /^(?:hi|hithere|host|嗯|啊|好的|好|ok|okay)$/.test(value);
  let matches = 0;
  for (let i = 1; i < value.length; i++)
    if (reply.includes(value.slice(i - 1, i + 1))) matches++;
  return matches >= (value.length - 1) * 0.8;
}
class SpeechTurn {
  constructor(narrator, playback, changed, clock = performance) {
    this.narrator = narrator;
    this.playback = playback;
    this.changed = changed;
    this.clock = clock;
    this.until = 0;
  }
  get speaking() {
    return !!this.current;
  }
  get protected() {
    return this.speaking || this.clock.now() < this.until;
  }
  async say(text, rate, language, voice, engine, onProgress, signal) {
    if (signal?.aborted) return { completed: false };
    this.stop();
    if (!text?.trim() || signal?.aborted) return { completed: false };
    const run = (this.current = {});
    const retire = () => {
      if (this.current === run) this.stop();
    };
    signal?.addEventListener("abort", retire, { once: true });
    this.reply = normalized(text);
    this.changed(true);
    try {
      if (signal?.aborted || this.current !== run) return { completed: false };
      await this.narrator.say(text, rate, {
        language,
        voice,
        engine,
        onProgress,
      });
      return { completed: this.current === run && !signal?.aborted };
    } finally {
      signal?.removeEventListener("abort", retire);
      if (this.current === run) this.end();
    }
  }
  // Streamed replies update the echo reference as text arrives, so the user
  // can still interrupt verbally before the model has finished answering.
  sayStream(rate, language, onProgress) {
    this.stop();
    const run = (this.current = {});
    this.reply = "";
    this.changed(true);
    const stream = this.narrator.sayStream(rate, { language, onProgress });
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (this.current === run) this.end();
    };
    return {
      push: (value) => {
        if (this.current !== run || typeof value !== "string") return;
        this.reply = normalized(value);
        if (this.candidate) this.candidate.reply = this.reply;
        stream.push(value);
      },
      end: (value) => {
        if (this.current !== run) return Promise.resolve();
        if (typeof value === "string") {
          this.reply = normalized(value);
          if (this.candidate) this.candidate.reply = this.reply;
          stream.push(value);
        }
        return Promise.resolve(stream.end()).finally(finish);
      },
      cancel: () => {
        if (this.current !== run) return;
        this.stop();
      },
    };
  }
  end() {
    this.playback.duck?.(false);
    this.current = null;
    this.until = this.clock.now() + 500;
    this.changed(false);
  }
  stop() {
    // Stop the old playback before restoring the volume for the next turn.
    // Reversing these calls sends a full-volume packet to the old generation.
    this.narrator.stop();
    this.playback.stop();
    if (this.current) this.end();
    else this.playback.duck?.(false);
  }
  clear() {
    this.stop();
    this.candidate = null;
    this.reply = "";
    this.until = 0;
  }
  begin() {
    this.candidate = this.protected ? { reply: this.reply } : null;
    return !!this.candidate;
  }
  accepts(text, { question } = {}) {
    const candidate = this.candidate;
    return (
      !candidate ||
      ((question || !speechFeedback(text)) &&
        (questionAnswer(text, question) || !echo(text, candidate.reply)))
    );
  }
  caption(text, { question } = {}) {
    const candidate = this.candidate;
    if (!candidate) return true;
    if (!this.accepts(text, { question })) {
      this.playback.duck?.(false);
      return false;
    }
    // Meaningful owner speech dims the reply while recognition continues.
    // Only an explicit stop cancels on a partial; other requests cancel on final.
    if (turnStopCommand(text)) this.stop();
    else this.playback.duck?.(true);
    return true;
  }
  final(text, { question } = {}) {
    const accepted = this.accepts(text, { question });
    const candidate = this.candidate;
    this.candidate = null;
    if (!accepted) {
      this.playback.duck?.(false);
      return false;
    }
    if (candidate || this.speaking) this.stop();
    return true;
  }
}
module.exports = { SpeechTurn, echo, speechFeedback };
