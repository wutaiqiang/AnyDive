(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveReviewStreams = api;
})(globalThis, () => {
  function formatTime(value) {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "未知时间";
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Shanghai",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
        hourCycle: "h23",
      })
        .formatToParts(date)
        .map((p) => [p.type, p.value]),
    );
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}`;
  }
  function elapsed(start, end) {
    const sharedClock =
      start.session &&
      start.session === end.session &&
      ((start.clockSession && start.clockSession === end.clockSession) ||
        (!start.clockSession && !end.clockSession));
    if (
      sharedClock &&
      Number.isFinite(start.monotonicMs) &&
      Number.isFinite(end.monotonicMs)
    ) {
      const ms = end.monotonicMs - start.monotonicMs;
      return ms >= 0
        ? { ms, basis: "单调时钟" }
        : { ms: null, basis: "时钟不一致" };
    }
    const ms = Date.parse(end.time) - Date.parse(start.time);
    return Number.isFinite(ms) && ms >= 0
      ? { ms, basis: "墙钟差值（无同进程计时）" }
      : { ms: null, basis: "时间证据不足" };
  }
  // Analyst anchors must identify an exact retained event. Never attach an
  // annotation to the nearest timestamp or reuse a sequence from another run.
  function evidencePosition(items, ref) {
    if (!ref || typeof ref.session !== "string") return -1;
    const matches = items.flatMap(({ record: r }, i) => {
      if (r.session !== ref.session) return [];
      if (ref.recordSequence !== undefined)
        return r.recordSequence === ref.recordSequence ? [i] : [];
      return ref.traceId !== undefined &&
        r.traceId === ref.traceId &&
        r.event === "model-payload" &&
        r.state === "request"
        ? [i]
        : [];
    });
    return matches.length === 1 ? matches[0] : -1;
  }
  function bottlenecks(caseData, items, position) {
    return (caseData.bottlenecks || []).map((note) => {
      const start = evidencePosition(items, note.start);
      const end = evidencePosition(items, note.end);
      const paired =
        start >= 0 &&
        end >= start &&
        items[start].record.session === items[end].record.session;
      const duration = paired
        ? elapsed(items[start].record, items[end].record)
        : { ms: null, basis: "锚点缺失或顺序不一致" };
      return {
        ...note,
        start,
        end,
        duration,
        state: !paired
          ? "unknown"
          : position < start
            ? "future"
            : position < end
              ? "active"
              : "past",
      };
    });
  }
  const lanes = [
    ["ear", "耳 · 麦克风 / 声纹"],
    ["system", "耳 · 系统声音"],
    ["screen", "眼 · 桌面观测 / 网页预读"],
    ["camera", "眼 · 摄像头观测"],
    ["verify", "眼 · 定位 / 动作复核"],
    ["brain", "脑 · 当前决策 / 记忆整理"],
    ["slow", "脑 · 后台慢推理 / 监督"],
    ["hand", "手 · 动作 / 效果回执"],
    ["mouth", "嘴 · 合成 / 播放"],
    ["bus", "总线 · Goal / 准入 / 调度"],
    ["unknown", "未归类记录 · 证据不足"],
  ];
  function lane(record, request = record) {
    const e = record.event || "";
    const system =
      record.channel === "system" ||
      [record.interactionSource, record.source].some((source) =>
        ["system", "system-audio"].includes(source),
      );
    if (e === "local-speech")
      return record.localSpeechMode === "tts"
        ? "mouth"
        : record.localSpeechMode === "asr"
          ? system
            ? "system"
            : "ear"
          : "unknown";
    if (["narration", "voice-playback"].includes(e)) return "mouth";
    if (e === "system-audio") return "system";
    if (e === "caption" && system) return "system";
    if (e === "duck") return "bus";
    if (e === "voiceprint") return "ear";
    if (e.startsWith("voice-")) return system ? "system" : "ear";
    if (e === "web") return "screen";
    if (e === "task-feedback") {
      if (record.loopLane === "supervision") return "slow";
      return record.taskPhase === "evidence" || record.attentionMode
        ? "verify"
        : "bus";
    }
    if (e === "step-feedback") return "verify";
    if (e === "sensor-input")
      return record.channel === "system" ? "system" : "ear";
    if (["viewport-feedback", "navigation-feedback"].includes(e))
      return "verify";
    if (["action", "effect"].includes(e)) return "hand";
    if (e === "location-hint") return "hand";
    if (e === "ink") return record.stage === "intent" ? "bus" : "hand";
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
      if (["system", "system-audio"].includes(source)) return "system";
      if (request.requestProfile === "deliberate") return "slow";
      if (["task", "summary"].includes(request.requestProfile)) return "brain";
      const prompt = JSON.stringify(
        request.requestBody?.body?.messages?.[0]?.content || "",
      );
      if (
        /Classify the FULL latest turn|Independently interpret the FULL latest owner request|Decide whether the latest owner message actually requests/u.test(
          prompt,
        )
      )
        return "bus";
      if (/You are in the screen drawing skill/u.test(prompt)) return "brain";
      if (
        /arrival check|dispatched navigation|Independently verify ONE dispatched desktop step|Independently review the WHOLE admitted task|locate one click target|Locate exactly one requested visible object|scroll|grounding/iu.test(
          prompt,
        )
      )
        return "verify";
      if (source === "screen") return "screen";
      if (source === "camera") return "camera";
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
  function evidenceNotes(caseData) {
    const items = rows(caseData);
    const audio = items.filter((item) => item.record.event === "system-audio");
    const started = audio.filter(
      ({ record: r }) => r.stage === "recognizer" && r.state === "started",
    ).length;
    const empty = audio.filter(
      ({ record: r }) => r.state === "skipped" && r.reason === "no-transcript",
    );
    const completed = audio.filter(
      ({ record: r }) =>
        r.stage === "recognizer" &&
        r.state === "completed" &&
        r.captionChars > 0,
    ).length;
    const reads = audio.filter(
      ({ record: r }) =>
        r.reason === "media-context-read" && r.state === "completed",
    ).length;
    const durations = empty
      .map(({ record: r }) => r.durationMs)
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const notes = [
      {
        title: "系统声音不是第二个主人麦克风",
        text: audio.length
          ? `本案例留存 ${started} 次系统音分段开始、${empty.length} 个空段、${completed} 个非空识别完成回执${durations.length ? `；空段耗时中位数 ${durations[Math.floor(durations.length / 2)]} ms` : ""}；另有 ${reads} 次显式媒体上下文读取。分段开始不等于引擎重启，非空结果不等于识别准确，读取也不是又识别了一段。系统声音用于媒体回声比对、显式字幕翻译，以及主人提问后的只读短期上下文；不授权电脑操作。`
          : "本片段没有留存 system-audio 事件，不能据此判断系统音通路已关闭。被动系统音识别不一定产生模型 POST，也不会因此获得主人指令权限。",
      },
    ];
    const observers = (caseData.requests || []).filter(
      (pair) =>
        /Observe the single labeled visual source/.test(
          JSON.stringify(
            pair.request.requestBody?.body?.messages?.[0]?.content || "",
          ),
        ) && pair.request.interactionSource === "screen",
    );
    const groups = new Map();
    for (const { request } of observers) {
      const content = request.requestBody?.body?.messages?.[1]?.content;
      for (const part of Array.isArray(content) ? content : []) {
        if (part.type !== "text") continue;
        try {
          const context = JSON.parse(part.text);
          if (typeof context.key !== "string") continue;
          const key = JSON.stringify([request.session, context.key]);
          groups.set(key, (groups.get(key) || 0) + 1);
        } catch {}
      }
    }
    notes.push({
      title: "桌面眼：哪些才算重复",
      text: observers.length
        ? `本案例收录 ${observers.length} 次桌面后台观察 POST；同一上下文最多出现 ${Math.max(0, ...groups.values())} 次。相同上下文可能对应不同画面，不能直接算成重复请求。应分别检查图像变化、Goal / 指令变化、证据过期与前台是否采用；网页预读与后台 VLM 观察也不是同一个任务。`
        : "本片段没有收录可确认的桌面后台观察 POST；仅有采样/工作事件不等于发生了模型请求。",
    });
    const unknown = [
      ...new Set(
        items
          .filter((item) => item.lane === "unknown")
          .map((item) => item.record.event),
      ),
    ];
    notes.push({
      title: "未归类记录不是一条实际执行管线",
      text:
        "声纹归入麦克风，网页预读归入桌面眼，summary 请求归入记忆整理，deliberate 请求归入后台推理。" +
        (unknown.length
          ? `本案例仍未归类的事件：${unknown.join("、")}。保留未知，不猜测其职责。`
          : "本案例没有剩余未归类事件。"),
    });
    const completedRequests = items
      .map((item) => item.record)
      .filter((r) => r.event === "model-request" && r.state === "completed");
    const cache = completedRequests.filter(
      (r) => r.usage?.cacheReported === true,
    );
    notes.push({
      title: "缓存与延迟：未知不等于零命中",
      text: `本片段 ${completedRequests.length} 条请求完成元数据，其中 ${cache.length} 条带供应商缓存计数。${cache.length ? `已报告命中 ${cache.reduce((n, r) => n + (r.usage.cached || 0), 0)} tokens。` : "旧日志未留缓存计数，无法据此比较 Qwen / DeepSeek 的缓存收益。"} 查看单条 model-request 的 queue / headers / firstToken / total；并行请求的耗时不可相加当作端到端延迟。预热完成、相同 prompt 或本地观测复用都不等于供应商 KV 命中。`,
    });
    return notes;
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
    formatTime,
    elapsed,
    evidencePosition,
    bottlenecks,
    lanes,
    lane,
    rows,
    snapshot,
    evidenceNotes,
    requestIntervals,
    concurrencyPeak,
    replayDelay,
    visibleResponses,
    motion,
  };
});
