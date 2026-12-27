(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OrbVoiceMeter = api;
})(globalThis, () => {
  const count = 32;
  const radius = 28;
  const base = 1.4;
  const travel = 5;

  // Mirrored, logarithmically spaced speech bands. These are measured audio
  // energy, NOT speech recognition confidence, identity or a synthetic pulse.
  function bands(bytes, sampleRate, fftSize) {
    if (!bytes?.length || !Number.isFinite(sampleRate) || sampleRate <= 0)
      return Array(count).fill(0);
    const half = count / 2;
    const energies = Array.from({ length: half }, (_, i) => {
      const low = 120 * (4000 / 120) ** (i / half);
      const high = 120 * (4000 / 120) ** ((i + 1) / half);
      const start = Math.max(1, Math.floor((low * fftSize) / sampleRate));
      const end = Math.min(
        bytes.length,
        Math.max(start + 1, Math.ceil((high * fftSize) / sampleRate)),
      );
      let value = 0;
      for (let j = start; j < end; j++) value = Math.max(value, bytes[j]);
      return Math.max(0, Math.min(1, (value / 255 - 0.16) / 0.84));
    });
    return [...energies, ...energies.toReversed()];
  }

  function create(
    svg,
    {
      raf = requestAnimationFrame,
      cancel = cancelAnimationFrame,
      reduced = matchMedia("(prefers-reduced-motion: reduce)"),
    } = {},
  ) {
    const keys = Array.from({ length: count }, (_, i) => {
      const key = svg.ownerDocument.createElementNS(
        "http://www.w3.org/2000/svg",
        "line",
      );
      key.setAttribute("x1", "38");
      key.setAttribute("x2", "38");
      key.setAttribute("y1", String(38 - radius));
      key.setAttribute("transform", `rotate(${(i * 360) / count} 38 38)`);
      key.setAttribute(
        "stroke",
        `hsl(${190 + (120 * i) / (count - 1)} 88% 65%)`,
      );
      svg.append(key);
      return key;
    });
    let active = false,
      analyzer = null,
      input = null,
      bytes = null,
      frame = null;
    let previous = null;
    const values = Array(count).fill(0);
    function draw() {
      keys.forEach((key, i) =>
        key.setAttribute(
          "y2",
          (38 - radius - base - travel * values[i]).toFixed(3),
        ),
      );
    }
    function stop() {
      if (frame !== null) cancel(frame);
      frame = null;
      previous = null;
      values.fill(0);
      draw();
    }
    function tick(now) {
      frame = null;
      if (!active || !analyzer || reduced.matches) return stop();
      if (previous === null || now - previous >= 1000 / 30) {
        const elapsed =
          previous === null
            ? 1000 / 30
            : Math.min(100, Math.max(0, now - previous));
        previous = now;
        bytes.fill(0);
        if (analyzer.context.state === "running") {
          try {
            analyzer.getByteFrequencyData(bytes);
          } catch {
            /* Only decoration fails. */
          }
        }
        const target = bands(
          bytes,
          analyzer.context.sampleRate,
          analyzer.fftSize,
        );
        for (let i = 0; i < count; i++) {
          const speed = target[i] > values[i] ? 40 : 130;
          values[i] +=
            (target[i] - values[i]) * (1 - Math.exp(-elapsed / speed));
          if (values[i] < 0.001) values[i] = 0;
        }
        draw();
      }
      frame = raf(tick);
    }
    function start() {
      if (active && analyzer && !reduced.matches && frame === null)
        frame = raf(tick);
    }
    function disconnect() {
      stop();
      if (analyzer && input) {
        try {
          input.disconnect(analyzer);
        } catch {}
      }
      analyzer = input = bytes = null;
    }
    function motion() {
      stop();
      start();
    }
    reduced.addEventListener?.("change", motion);
    draw();
    return {
      setActive(value) {
        const next = value === true;
        if (next === active) return;
        active = next;
        if (active) start();
        else stop();
      },
      attach(context, source) {
        disconnect();
        try {
          analyzer = context.createAnalyser();
          analyzer.fftSize = 512;
          analyzer.minDecibels = -65;
          analyzer.maxDecibels = -15;
          analyzer.smoothingTimeConstant = 0;
          bytes = new Uint8Array(analyzer.frequencyBinCount);
          input = source;
          // Tap the existing source; NEVER insert the meter into the PCM/ASR
          // path, connect it to speakers, or request another microphone.
          input.connect(analyzer);
          start();
        } catch {
          disconnect();
        }
      },
      disconnect,
      destroy() {
        active = false;
        disconnect();
        reduced.removeEventListener?.("change", motion);
      },
    };
  }
  return { bands, create };
});
