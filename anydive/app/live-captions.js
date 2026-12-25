const { ScreenWatch } = require("./screen-watch");

// Live subtitle translation is a ScreenWatch task: every sample asks the
// vision model to read and translate the subtitle, and only changed lines are
// shown and spoken.
class LiveCaptions {
  constructor({
    grab,
    read,
    voice,
    target = "Simplified Chinese",
    onCaption,
    onError,
    interval = 350,
    retry = 1200,
    onsetDelay = 60,
    freshMin = 100,
    freshMax = 260,
    freshFactor = 0.35,
    idleMax = 600,
    same = 0.86,
    contextSize = 3,
  }) {
    this.target = target;
    this.read = read;
    this.watch = new ScreenWatch({
      grab: async (signal) => {
        const image = await grab(signal);
        return typeof image === "string" ? image : image?.url || null;
      },
      gate: voice,
      interval,
      retry,
      onsetDelay,
      freshMin,
      freshMax,
      freshFactor,
      idleMax,
      same,
      historySize: contextSize,
      analyze: (image, options) => this.analyze(image, options),
      onPartial: (value) => onCaption?.({ ...value, partial: true }),
      onResult: (value) => onCaption?.(value),
      onError,
    });
  }
  get active() {
    return this.watch.active;
  }
  get paused() {
    return this.watch.paused;
  }
  start() {
    this.watch.start();
  }
  async stop() {
    await this.watch.stop();
  }
  pause() {
    this.watch.pause();
  }
  resume() {
    this.watch.resume();
  }
  async analyze(image, { signal, onPartial, previous, history }) {
    const outcome = await this.read(image, {
      signal,
      target: this.target,
      previousSource: previous?.value?.source || "",
      previousTranslation: previous?.value?.translation || "",
      context: (history || [])
        .map((item) => ({
          source: item.value?.source || "",
          translation: item.value?.translation || item.key || "",
        }))
        .filter((item) => item.translation),
      onPartial: (partial) => {
        if (!partial?.translation) return;
        const source = partial.source || "";
        onPartial({
          key: source || partial.translation,
          value: { source, translation: partial.translation },
        });
      },
    });
    if (outcome?.same) return { unchanged: true };
    if (!outcome?.translation) return { empty: true };
    const source = outcome.source || "";
    return {
      key: source || outcome.translation,
      value: { source, translation: outcome.translation },
    };
  }
  // Metrics keep the caption diagnostic field names; the counts come from the
  // shared ScreenWatch scheduler.
  snapshot() {
    const s = this.watch.snapshot();
    return {
      translateMs: s.latencyMs,
      firstTokenMs: s.firstTokenMs,
      scanCount: s.scanCount,
      sameCount: s.unchangedCount,
      noneCount: s.emptyCount,
      captionCount: s.resultCount,
      partialCount: s.partialCount,
      gatedSkips: s.gatedSkips,
      translateFailed: s.failedCount,
      schedulerYields: s.yieldedCount,
      captionChars: s.resultChars,
    };
  }
}

module.exports = { LiveCaptions };
