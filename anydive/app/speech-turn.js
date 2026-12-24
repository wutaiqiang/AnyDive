const { filler } = require("./interaction");
// A VAD onset during playback is only a candidate interruption. Do not
// execute a prefix, pause a pending question or stop TTS on an echo.
const normalized = (text) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const stopCommand =
  /^(?:停|停止|停下|停一下|停止播放|停止朗读|取消|算了|别说了|闭嘴|stop|wait|pause|cancel)$/u;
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
  async say(text, rate, language) {
    this.stop();
    if (!text?.trim()) return;
    const run = (this.current = {});
    this.reply = normalized(text);
    this.changed(true);
    try {
      await this.narrator.say(text, rate, { language });
    } finally {
      if (this.current === run) this.end();
    }
  }
  // Streamed replies update the echo reference as text arrives, so the user
  // can still interrupt verbally before the model has finished answering.
  sayStream(rate, language) {
    this.stop();
    const run = (this.current = {});
    this.reply = "";
    this.changed(true);
    const stream = this.narrator.sayStream(rate, { language });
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
    this.current = null;
    this.until = this.clock.now() + 500;
    this.changed(false);
  }
  stop() {
    this.narrator.stop();
    this.playback.stop();
    if (this.current) this.end();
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
  caption(text) {
    const candidate = this.candidate;
    if (!candidate) return true;
    if (echo(text, candidate.reply)) return false;
    // A filler word is not an interruption of the spoken reply.
    if (filler(text)) return false;
    // Ignore an unstable first syllable. A final answer can still be one word.
    if (normalized(text).length >= 2 || stopCommand.test(normalized(text)))
      this.stop();
    return true;
  }
  final(text) {
    const candidate = this.candidate;
    this.candidate = null;
    if (!candidate) return true;
    if (echo(text, candidate.reply)) return false;
    this.stop();
    return true;
  }
}
module.exports = { SpeechTurn, echo };
