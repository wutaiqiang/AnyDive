(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveReviewStreams = api;
})(globalThis, () => {
  const lanes = [
    ["ear", "耳 · 麦克风 / 声纹"],
    ["system", "耳 · 系统声音"],
    ["screen", "眼 · 桌面常驻观测"],
    ["camera", "眼 · 摄像头观测"],
    ["verify", "眼 · 定位 / 动作复核"],
    ["brain", "脑 · 前台规划"],
    ["hand", "手 · 动作 / 效果回执"],
    ["mouth", "嘴 · 合成 / 播放"],
    ["bus", "总线 · Goal / 准入 / 调度"],
    ["unknown", "其他 · 未分类辅路"],
  ];
  function lane(record, request = record) {
    const e = record.event || "";
    if (e === "local-speech")
      return record.localSpeechMode === "tts"
        ? "mouth"
        : record.localSpeechMode === "asr"
          ? "ear"
          : "unknown";
    if (["narration", "voice-playback"].includes(e)) return "mouth";
    if (e === "system-audio") return "system";
    if (e === "duck") return "bus";
    if (e.startsWith("voice-")) return "ear";
    if (e === "sensor-input")
      return record.channel === "system" ? "system" : "ear";
    if (["viewport-feedback", "navigation-feedback"].includes(e))
      return "verify";
    if (["action", "effect"].includes(e)) return "hand";
    if (e === "planner")
      return ["running", "executed"].includes(record.state) ? "hand" : "brain";
    if (e === "perception")
      return record.source === "camera" ||
        record.laneSource === "camera" ||
        record.interactionSource === "camera"
        ? "camera"
        : "screen";
    if (["model-payload", "model-request"].includes(e)) {
      const source = request.interactionSource;
      if (source === "screen") return "screen";
      if (source === "camera") return "camera";
      if (request.requestProfile === "task") return "brain";
      const prompt = JSON.stringify(
        request.requestBody?.body?.messages?.[0]?.content || "",
      );
      if (
        /arrival check|dispatched navigation|locate one click target|scroll|grounding/iu.test(
          prompt,
        )
      )
        return "verify";
      return "unknown";
    }
    if (
      [
        "work",
        "goal",
        "task",
        "task-route",
        "question",
        "input-lease",
        "interaction",
        "ui",
      ].includes(e)
    )
      return "bus";
    return "unknown";
  }
  function rows(caseData) {
    const items = [],
      seen = new Set();
    const requests = new Map(
      (caseData.requests || []).map((p) => [
        `${p.request.session}:${p.request.traceId}`,
        p.request,
      ]),
    );
    function add(record) {
      const key = JSON.stringify(record);
      if (seen.has(key) || !Number.isFinite(Date.parse(record.time))) return;
      seen.add(key);
      const request =
        requests.get(`${record.session}:${record.traceId}`) || record;
      items.push({
        record,
        lane: lane(record, request),
        at: Date.parse(record.time),
      });
    }
    for (const item of caseData.events || []) add(item.record);
    for (const pair of caseData.requests || []) {
      add(pair.request);
      for (const response of pair.responses) add(response);
    }
    return items.sort(
      (a, b) =>
        a.at - b.at ||
        (a.record.recordSequence || 0) - (b.record.recordSequence || 0),
    );
  }
  const terminal = new Set(["completed", "failed", "cancelled"]);
  function requestKey(record) {
    return record.session != null && record.traceId != null
      ? JSON.stringify([record.session, record.traceId])
      : null;
  }
  // Match exact identities, not neighbouring timestamps. Missing/ambiguous
  // endings remain unknown; they must not manufacture a concurrency peak.
  function requestIntervals(items) {
    const intervals = new Map();
    items.forEach((item, position) => {
      const r = item.record;
      const key = requestKey(r);
      if (r.event !== "model-payload" || key === null) return;
      if (r.state === "request") {
        if (intervals.has(key)) intervals.get(key).ambiguous = true;
        else
          intervals.set(key, {
            key,
            item,
            start: item.at,
            position,
            end: null,
            endPosition: null,
            ambiguous: false,
          });
      } else if (terminal.has(r.state)) {
        const interval = intervals.get(key);
        if (interval && interval.end === null && item.at >= interval.start) {
          interval.end = item.at;
          interval.endPosition = position;
        }
      }
    });
    return [...intervals.values()];
  }
  function concurrencyPeak(items) {
    const intervals = requestIntervals(items).filter(
      (r) => !r.ambiguous && r.end !== null && r.end > r.start,
    );
    let peak = null;
    for (const start of intervals) {
      const requests = intervals.filter(
        (r) =>
          r.item.record.session === start.item.record.session &&
          r.start <= start.start &&
          r.end > start.start,
      );
      const lanes = [...new Set(requests.map((r) => r.item.lane))].filter(
        (id) => id !== "unknown",
      );
      if (
        !peak ||
        lanes.length > peak.lanes.length ||
        (lanes.length === peak.lanes.length &&
          requests.length > peak.requests.length)
      )
        peak = {
          at: start.start,
          // Include all requests stamped at this instant, without stepping
          // into any future response body.
          position: Math.max(...requests.map((r) => r.position)),
          until: Math.min(...requests.map((r) => r.end)),
          session: start.item.record.session,
          requests,
          lanes,
        };
    }
    return peak;
  }
  function snapshot(items, position) {
    const latest = new Map(),
      pending = new Map();
    const intervals = new Map(requestIntervals(items).map((r) => [r.key, r]));
    for (const item of items.slice(0, position + 1)) {
      latest.set(item.lane, item);
      const r = item.record;
      if (r.event !== "model-payload") continue;
      const key = requestKey(r);
      if (key === null) continue;
      if (r.state === "request") pending.set(key, item);
      else if (terminal.has(r.state)) pending.delete(key);
    }
    return lanes.map(([id, title]) => {
      const jobs = [...pending.values()].filter((item) => item.lane === id);
      const running = jobs.filter((item) => {
        const interval = intervals.get(requestKey(item.record));
        return (
          interval &&
          !interval.ambiguous &&
          interval.end !== null &&
          interval.end > interval.start &&
          interval.endPosition > position
        );
      });
      return {
        id,
        title,
        latest: latest.get(id),
        pending: jobs,
        running,
        unpaired: jobs.filter((item) => !running.includes(item)),
      };
    });
  }
  function replayDelay(items, position, speed = 4) {
    const current = items[position],
      next = items[position + 1];
    if (!current || !next) return null;
    const rate = [1, 4, 8].includes(speed) ? speed : 4;
    return Math.max(80, Math.min(2000, (next.at - current.at) / rate));
  }
  function visibleResponses(pair, items, position) {
    const at = items[position]?.at;
    if (!Number.isFinite(at)) return [];
    const sequence = items[position].record.recordSequence;
    return pair.responses.filter((r) => {
      const time = Date.parse(r.time);
      return (
        time < at ||
        (time === at &&
          (!Number.isFinite(sequence) ||
            !Number.isFinite(r.recordSequence) ||
            r.recordSequence <= sequence))
      );
    });
  }
  function motion(item) {
    const r = item?.record || {};
    if (r.event === "model-payload")
      return r.state === "request"
        ? { phase: "request", label: `独立 POST #${r.traceId}` }
        : {
            phase: "receipt",
            label: `POST #${r.traceId} · ${r.state || "回执"}`,
          };
    return {
      phase: "receipt",
      label: `${r.event || "未知"} · ${r.state || r.effectState || r.operation || "已记录"}`,
    };
  }
  return {
    lanes,
    lane,
    rows,
    snapshot,
    requestIntervals,
    concurrencyPeak,
    replayDelay,
    visibleResponses,
    motion,
  };
});
