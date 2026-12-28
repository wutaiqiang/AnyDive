(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MicRoute = api;
})(globalThis, function () {
  // Observe actual microphone/default-device transitions, not just the voice
  // toggle. Device labels/IDs stay local; do not claim Bluetooth profile or
  // physical speaker routing from browser metadata. This observer never
  // restarts ASR, changes the system output, or relaxes owner admission.
  function watch({ devices, track, context, report }) {
    let closed = false,
      sequence = 0,
      defaults;
    const emit = (audioRouteEvent, extra = {}) => {
      if (closed) return;
      const settings = track?.getSettings?.() || {};
      report({
        audioRouteEvent,
        inputReadyState: track?.readyState,
        audioContextState: context?.state,
        trackMuted: track?.muted,
        trackEnabled: track?.enabled,
        sampleRate: settings.sampleRate,
        channelCount: settings.channelCount,
        echoControlled: settings.echoCancellation,
        noiseSuppressed: settings.noiseSuppression,
        ...extra,
      });
    };
    const read = async (event) => {
      const token = ++sequence;
      try {
        const rows = await devices.enumerateDevices();
        if (closed || token !== sequence) return;
        const current = {
          input: rows.find(
            (d) => d.kind === "audioinput" && d.deviceId === "default",
          )?.groupId,
          output: rows.find(
            (d) => d.kind === "audiooutput" && d.deviceId === "default",
          )?.groupId,
        };
        const group = track?.getSettings?.().groupId;
        emit(event, {
          ...(defaults?.input && current.input
            ? { inputChanged: defaults.input !== current.input }
            : {}),
          ...(defaults?.output && current.output
            ? { outputChanged: defaults.output !== current.output }
            : {}),
          ...(group && current.input
            ? { inputMatchesDefault: group === current.input }
            : {}),
        });
        defaults = current;
      } catch {
        if (!closed && token === sequence) emit("devices-unavailable");
      }
    };
    const onDevices = () => void read("devices-changed");
    const muted = () => emit("track-muted");
    const unmuted = () => emit("track-unmuted");
    const ended = () => emit("track-ended");
    const state = () => emit("context-state");
    devices.addEventListener("devicechange", onDevices);
    track?.addEventListener("mute", muted);
    track?.addEventListener("unmute", unmuted);
    track?.addEventListener("ended", ended);
    context?.addEventListener("statechange", state);
    emit("started");
    void read("devices-changed");
    return () => {
      closed = true;
      sequence++;
      devices.removeEventListener("devicechange", onDevices);
      track?.removeEventListener("mute", muted);
      track?.removeEventListener("unmute", unmuted);
      track?.removeEventListener("ended", ended);
      context?.removeEventListener("statechange", state);
    };
  }
  return { watch };
});
