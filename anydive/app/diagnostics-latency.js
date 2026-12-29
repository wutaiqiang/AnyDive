// Offline PROGRAM-stage timing only. No wall-clock subtraction, renderer clock
// mixing, transcription, URLs, request bodies, screenshots or invented samples.
const SOURCES = new Set(["voice", "text", "screen", "camera", "system"]);
const SESSION = /^[a-f0-9-]{36}$/;
const validId = (v) => Number.isSafeInteger(v) && v > 0 && v <= 1e9;
const validTime = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 1e12;
const stages = [
  ["submitToModelToken", "submitted", "modelToken"],
  ["submitToPlaybackAck", "submitted", "playback"],
  ["asrFinalToPlaybackAck", "asrFinal", "playback"],
  ["submitToDispatch", "submitted", "dispatch"],
  ["submitToVerifiedEffect", "submitted", "verified"],
  ["narrationToPlaybackAck", "narration", "playback"],
];
function quantile(values, q) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)];
}
function summarize(records) {
  if (!Array.isArray(records) || records.length > 50000)
    throw Error("Expected at most 50000 diagnostic records.");
  const groups = new Map(),
    inputs = new Map(),
    segments = new Map(),
    seen = new Set();
  let unattributed = 0,
    missingClockRecords = 0,
    duplicateRecords = 0;
  // Use the local sequence when available. Wall time is NEVER a timing source.
  const rows = records
    .filter((r) => r && SESSION.test(r.session))
    .slice()
    .sort(
      (a, b) =>
        a.session.localeCompare(b.session) ||
        (a.recordSequence || 0) - (b.recordSequence || 0),
    );
  for (const r of rows) {
    if (validId(r.recordSequence)) {
      const key = r.session + ":" + r.recordSequence;
      if (seen.has(key)) {
        duplicateRecords++;
        continue;
      }
      seen.add(key);
    }
    if (["settings", "call", "voice-start"].includes(r.event))
      segments.set(r.session, (segments.get(r.session) || 0) + 1);
    if (!validId(r.interactionId) || !SOURCES.has(r.interactionSource)) {
      unattributed++;
      continue;
    }
    const key = r.session + ":" + r.interactionId;
    let input = inputs.get(key);
    if (!input) {
      const segment = segments.get(r.session) || 0;
      const groupKey = [r.session, segment, r.interactionSource].join(":");
      if (!groups.has(groupKey))
        groups.set(groupKey, {
          session: r.session,
          configurationSegment: segment,
          source: r.interactionSource,
          inputs: [],
          requests: new Map(),
          rejectedInputs: new Set(),
          mergedPlaybackAcks: 0,
        });
      const group = groups.get(groupKey);
      input = { group, times: {}, id: r.interactionId };
      inputs.set(key, input);
      group.inputs.push(input);
    }
    const group = input.group;
    if (r.event === "model-request" && validId(r.traceId)) {
      const request = group.requests.get(r.traceId) || new Set();
      if (["failed", "cancelled", "completed"].includes(r.state))
        request.add(r.state);
      group.requests.set(r.traceId, request);
    }
    if (r.event === "voice-admission" && r.state === "rejected")
      group.rejectedInputs.add(input.id);
    if (!validTime(r.monotonicMs)) {
      missingClockRecords++;
      continue;
    }
    const put = (name) => {
      input.times[name] = Math.min(
        input.times[name] ?? Infinity,
        r.monotonicMs,
      );
    };
    if (r.event === "interaction" && r.state === "started") put("submitted");
    if (r.event === "voice-final" && r.state === "completed") put("asrFinal");
    // Old streaming events measured first byte (possibly SSE heartbeat or
    // reasoning), not content. Never silently label those as first answer.
    if (
      r.event === "model-request" &&
      r.state === "streaming" &&
      ["text", "tool"].includes(r.modelStreamPhase)
    )
      put("modelToken");
    if (
      r.event === "narration" &&
      r.audioPhase === "narration" &&
      r.state === "started"
    )
      put("narration");
    if (r.event === "voice-playback" && r.state === "playing") {
      put("playback");
      // Later joined captions do not receive a fabricated "first sound" time:
      // the first audio sample of a combined utterance belongs to its primary.
      if (
        Array.isArray(r.relatedInteractionIds) &&
        r.relatedInteractionIds.length
      )
        group.mergedPlaybackAcks++;
    }
    if (r.event === "effect" && r.effectState === "dispatched") put("dispatch");
    if (r.event === "effect" && r.effectState === "verified") put("verified");
  }
  return {
    scope:
      "Program timestamps only. Playback ACK is not acoustic first sound; dispatch is not a successful GUI effect. Mac acceptance is not evaluated.",
    unattributed,
    missingClockRecords,
    duplicateRecords,
    groups: [...groups.values()].map((group) => {
      const metrics = {};
      for (const [name, start, finish] of stages) {
        const values = [];
        let attempts = 0,
          missing = 0,
          beforeStart = 0;
        for (const input of group.inputs) {
          if (input.times[start] === undefined) continue;
          attempts++;
          if (input.times[finish] === undefined) missing++;
          else if (input.times[finish] < input.times[start]) beforeStart++;
          else values.push(input.times[finish] - input.times[start]);
        }
        metrics[name] = {
          attempts,
          observed: values.length,
          missing,
          beforeStart,
          p50Ms: quantile(values, 0.5),
          p95Ms: quantile(values, 0.95),
        };
      }
      const requests = [...group.requests.values()];
      return {
        session: group.session,
        configurationSegment: group.configurationSegment,
        source: group.source,
        interactions: group.inputs.length,
        requests: requests.length,
        failedRequests: requests.filter((s) => s.has("failed")).length,
        cancelledRequests: requests.filter((s) => s.has("cancelled")).length,
        completedRequests: requests.filter((s) => s.has("completed")).length,
        unfinishedRequests: requests.filter((s) => !s.size).length,
        rejectedInputs: group.rejectedInputs.size,
        mergedPlaybackAcks: group.mergedPlaybackAcks,
        metrics,
      };
    }),
  };
}
module.exports = { summarize };
