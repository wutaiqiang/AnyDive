"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  const json = (value) => JSON.stringify(value, null, 2);
  // Logs and analyst annotations are untrusted text, never HTML or Markdown.
  const el = (tag, text, parent) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = String(text);
    if (parent) parent.append(node);
    return node;
  };
  const time = AnyDiveReviewStreams.formatTime;
  function detail(parent, title, value, open = false) {
    const d = el("details", undefined, parent);
    d.open = open;
    el("summary", title, d);
    el("pre", typeof value === "string" ? value : json(value), d);
    return d;
  }
  let data,
    active,
    index = 0,
    streamRows = [],
    peak = null,
    cursor = 0,
    playing = false,
    replayTimer = null;
  let exporting = null,
    exportUrl = null;
  function exportControls(locked) {
    document
      .querySelectorAll(
        "#cases button, #bottlenecks button, #stream-effects button, #case .toolbar button, #case .toolbar input, #case .toolbar select",
      )
      .forEach((node) => {
        if (node.id === "export-cancel") return;
        if (locked) {
          node.dataset.exportDisabled = String(node.disabled);
          node.disabled = true;
        } else {
          node.disabled = node.dataset.exportDisabled === "true";
          delete node.dataset.exportDisabled;
        }
      });
    $("export-cancel").hidden = !locked;
    $("export-progress").hidden = !locked;
  }
  function stopReplay() {
    playing = false;
    clearTimeout(replayTimer);
    replayTimer = null;
    $("event-play").textContent = "播放真实信息流";
    $("event-play").setAttribute("aria-pressed", "false");
    $("replay-board").dataset.playing = "false";
  }
  function followCursor() {
    const r = streamRows[cursor]?.record;
    const next = active.requests.findIndex(
      (p) =>
        p.request.session === r?.session && p.request.traceId === r?.traceId,
    );
    if (next >= 0) index = next;
    renderStreams();
    renderRequest();
  }
  function scheduleReplay() {
    const delay = AnyDiveReviewStreams.replayDelay(
      streamRows,
      cursor,
      Number($("event-speed").value),
    );
    if (!playing || delay === null) return stopReplay();
    replayTimer = setTimeout(() => {
      if (!playing) return;
      cursor++;
      followCursor();
      scheduleReplay();
    }, delay);
  }
  function renderMotion() {
    const board = $("replay-board");
    board.dataset.playing = String(playing);
    const current = streamRows[cursor];
    const motion = AnyDiveReviewStreams.motion(current);
    for (const state of AnyDiveReviewStreams.snapshot(streamRows, cursor)) {
      let row = board.querySelector(`[data-lane="${state.id}"]`);
      if (!row) {
        row = el("section", undefined, board);
        row.className = "replay-lane";
        row.dataset.lane = state.id;
        el("span", state.title, row);
        const rail = el("div", undefined, row);
        rail.className = "replay-rail";
        el("span", "输入 / 请求", rail);
        el("span", "独立处理", rail);
        el("span", "留存回执", rail);
        el("small", undefined, row);
        const jobs = el("div", undefined, row);
        jobs.className = "replay-jobs";
      }
      row.dataset.active = String(state.id === current?.lane);
      row.dataset.running = String(state.running.length > 0);
      const rail = row.querySelector(".replay-rail");
      rail.querySelector(".replay-packet")?.remove();
      if (state.id === current?.lane) {
        const packet = el("span", "●", rail);
        packet.className = "replay-packet " + motion.phase;
        packet.setAttribute("aria-hidden", "true");
      }
      row.querySelector("small").textContent = state.pending.length
        ? [
            state.running.length
              ? `${state.running.length} 个请求在途 · 有结束配对`
              : "",
            state.unpaired.length ? `${state.unpaired.length} 个未配对` : "",
          ]
            .filter(Boolean)
            .join("；")
        : state.latest
          ? "有历史记录 · 当前无在途 POST"
          : "无留存证据";
      // Keep each request node alive until its own terminal event. Advancing
      // another lane must not erase/restart all in-flight indicators.
      const jobs = row.querySelector(".replay-jobs");
      const existing = new Map(
        [...jobs.children].map((node) => [node.dataset.key, node]),
      );
      for (const item of state.pending) {
        const r = item.record;
        const key = JSON.stringify([r.session, r.traceId]);
        let job = existing.get(key);
        existing.delete(key);
        if (!job) {
          job = el("button", undefined, jobs);
          job.type = "button";
          job.dataset.key = key;
          job.dataset.trace = String(r.traceId);
          job.onclick = () => {
            index = active.requests.findIndex(
              (p) =>
                p.request.session === r.session &&
                p.request.traceId === r.traceId,
            );
            renderRequest();
          };
        }
        const matched = state.running.includes(item);
        job.className = `replay-job ${matched ? "running" : "unpaired"}`;
        job.textContent = `#${r.traceId} · ${matched ? "在途" : "结束未知"} · ${Math.max(0, current.at - item.at)} ms`;
        job.title = matched
          ? "起止记录已配对；截至游标尚未收到结束回执。不代表供应商内部计算并行度。"
          : "没有可靠的结束配对，不计入已证实的重叠区间。";
      }
      for (const node of existing.values()) node.remove();
    }
    $("replay-current").textContent = current
      ? `${time(current.record.time)} · ${motion.label} · 仅说明该路事件；是否被下一路采用，请看下方证据注解。`
      : "没有可回放的事件。";
  }
  function renderStreams() {
    renderMotion();
    for (const [i, note] of AnyDiveReviewStreams.bottlenecks(
      active,
      streamRows,
      cursor,
    ).entries()) {
      const card = $("bottlenecks").children[i];
      if (!card) continue;
      card.dataset.state = note.state;
      card.querySelector(".bottleneck-position").textContent = {
        future: "游标尚未到此",
        active: "游标位于此区间",
        past: "游标已到此之后 · 不代表问题已解决",
        unknown: "证据锚点不足 · 不推测区间",
      }[note.state];
    }
    const item = streamRows[cursor];
    $("event-cursor").value = String(cursor);
    $("event-prev").disabled = cursor <= 0;
    $("event-next").disabled = cursor >= streamRows.length - 1;
    $("event-position").textContent = item
      ? `${cursor + 1}/${streamRows.length} · ${time(item.record.time)} · #${item.record.recordSequence ?? "?"} · ${item.record.event}`
      : "该片段没有留存事件。";
    $("stream-states").replaceChildren();
    for (const state of AnyDiveReviewStreams.snapshot(streamRows, cursor)) {
      const card = el("section", undefined, $("stream-states"));
      card.dataset.lane = state.id;
      el("h4", state.title, card);
      const r = state.latest?.record;
      if (!r) {
        el("p", "截至游标无留存回执", card);
        continue;
      }
      el(
        "p",
        `${r.event} · ${r.localSpeechEngine || r.audioPhase || ""} · ${r.state || r.operation || r.effectState || "已记录"}`,
        card,
      );
      el("small", `${time(r.time)} · #${r.recordSequence ?? "?"}`, card);
      if (r.reason) el("p", `原因：${r.reason}`, card);
      if (r.text || r.commands)
        el("p", (r.text || r.commands).slice(0, 180), card);
      if (r.score !== undefined)
        el(
          "p",
          `声纹 ${r.score} / 门槛 ${r.admissionThreshold ?? "未记录"}`,
          card,
        );
      if (state.pending.length)
        el(
          "p",
          `截至游标 ${state.pending.length} 个 POST 未见结束（可能缺回执）`,
          card,
        );
      const pairIndex = active.requests.findIndex(
        (p) =>
          p.request.traceId === r.traceId && p.request.session === r.session,
      );
      if (pairIndex >= 0) {
        const b = el("button", `查看请求 #${r.traceId}`, card);
        b.onclick = () => {
          index = pairIndex;
          renderRequest();
        };
      }
      detail(card, "这条状态的原始证据", r);
    }
  }
  function jumpEvidence(ref) {
    stopReplay();
    const position = ref.session
      ? AnyDiveReviewStreams.evidencePosition(streamRows, ref)
      : streamRows.findIndex(({ record: r }) =>
          ref.recordSequence !== undefined
            ? r.recordSequence === ref.recordSequence
            : r.traceId === ref.traceId &&
              r.event === "model-payload" &&
              r.state === "request",
        );
    if (position >= 0) {
      cursor = position;
      followCursor();
    }
    if (ref.traceId !== undefined) {
      const next = active.requests.findIndex(
        (p) =>
          p.request.traceId === ref.traceId &&
          (!ref.session || p.request.session === ref.session),
      );
      if (next >= 0) {
        index = next;
        renderRequest();
      }
    }
  }
  function renderBottlenecks() {
    $("bottlenecks").replaceChildren();
    const notes = AnyDiveReviewStreams.bottlenecks(active, streamRows, cursor);
    $("bottleneck-guide").hidden = !notes.length;
    notes.forEach((note, i) => {
      const card = el("article", undefined, $("bottlenecks"));
      card.className = "bottleneck";
      el("h4", `${i + 1}. ${note.title}`, card);
      el("small", undefined, card).className = "bottleneck-position";
      el(
        "p",
        note.duration.ms === null
          ? `区间未知：${note.duration.basis}`
          : `${note.duration.ms.toLocaleString("en-US")} ms · ${note.duration.basis} · ${time(streamRows[note.start].record.time)} → ${time(streamRows[note.end].record.time)}`,
        card,
      );
      for (const [field, title] of [
        ["finding", "日志事实"],
        ["mechanism", "机制分析（结合代码）"],
        ["change", "代码修正 / 尚待实测"],
      ])
        if (note[field]) el("p", `${title}：${note[field]}`, card);
      const controls = el("div", undefined, card);
      controls.className = "bottleneck-controls";
      const refs = [
        { ...active.bottlenecks[i].start, label: "跳到起点" },
        { ...active.bottlenecks[i].end, label: "跳到终点" },
        ...(note.evidence || []),
      ];
      for (const ref of refs) {
        const button = el("button", ref.label || "查看证据", controls);
        button.type = "button";
        button.disabled =
          AnyDiveReviewStreams.evidencePosition(streamRows, ref) < 0;
        button.onclick = () => {
          jumpEvidence(ref);
          $("event-position").scrollIntoView({ block: "start" });
        };
      }
    });
  }
  function renderRequest() {
    $("request-explainer").replaceChildren();
    const pair = active.requests[index];
    if (!pair) {
      $("request-title").textContent = "没有留存该话语触发的模型请求";
      $("request-meta").textContent =
        "此例查看下方准入 / ASR 回执；不补造模型输入输出。";
      $("warnings").textContent = "已有后台观测不能冒充这句话到达了大脑。";
      $("input").replaceChildren();
      $("output").replaceChildren();
      $("raw").textContent = "";
      $("prev").disabled = $("next").disabled = $("requests").disabled = true;
      return;
    }
    $("requests").disabled = false;
    $("requests").value = String(index);
    $("prev").disabled = index === 0;
    $("next").disabled = index === active.requests.length - 1;
    const r = pair.request;
    const responses = AnyDiveReviewStreams.visibleResponses(
      pair,
      streamRows,
      cursor,
    );
    const body = r.requestBody?.body || {};
    const future = Date.parse(r.time) > (streamRows[cursor]?.at ?? Infinity);
    if (future) {
      $("request-title").textContent = `trace ${r.traceId} · 在当前游标之后`;
      $("request-meta").textContent = "尚未到达该请求，不提前展示未来内容。";
      $("input").replaceChildren();
      $("output").replaceChildren();
      $("raw").textContent = "";
      $("warnings").textContent = "向后推进时间轴可查看。";
      return;
    }
    if (
      /Observe the single labeled visual source/.test(
        JSON.stringify(body.messages?.[0]?.content || ""),
      )
    ) {
      const note = $("request-explainer");
      el("h3", "这是后台眼的观察请求，不是执行指令", note);
      el(
        "p",
        `输出上限 ${body.max_tokens ?? body.max_completion_tokens ?? "未留存"} token，限制返回 JSON，不限制这段输入。summary / sceneFacts 是当前画面事实；facts 是结合问题的观察；uncertainty 是看不清的部分。`,
        note,
      );
      for (const part of Array.isArray(body.messages?.[1]?.content)
        ? body.messages[1].content
        : []) {
        if (part.type !== "text") continue;
        let context;
        try {
          context = JSON.parse(part.text);
        } catch {
          continue;
        }
        el(
          "p",
          `来源：${context.source || "未知"}；frame ${context.frame?.sequence ?? "未知"}；${context.goals?.length || 0} 个附带 Goal（不代表从未有过任务）。`,
          note,
        );
        for (const input of context.inputs || [])
          el(
            "p",
            `${input.phase === "partial" ? "暂定 partial，不授权执行" : "已准入输入"} · ${input.channel || "未知通道"} · ${input.text || ""}`,
            note,
          );
        el(
          "p",
          "history 只用于理解指代；里面的旧回答不证明当前动作成功。图片、历史及系统声音不是新的用户授权。",
          note,
        );
      }
    }
    $("request-title").textContent =
      `trace ${r.traceId} · ${r.requestProfile || "unknown"} · ${r.modelName || body.model || "unknown"}`;
    $("request-meta").textContent =
      `${time(r.time)} 北京时间 | #${r.recordSequence ?? "?"} · 单调时钟 ${r.monotonicMs ?? "未知"} ms | session ${r.session} | interaction ${r.interactionId ?? "缺失"} | Goal ${r.goalId ?? "缺失"} / rev ${r.goalRevision ?? "缺失"}`;
    $("warnings").textContent = [
      r.requestBody?.truncated
        ? "请求诊断已截断；不能据此断言实际 POST 缺了后半段。"
        : "请求为脱敏诊断副本，非完整网络报文。",
      r.imageCount ? `${r.imageCount} 张请求图片的原始内容已省略。` : "",
      responses.length !== 1
        ? `截至游标保留 ${responses.length} 条结束记录；未补造缺失响应。`
        : "",
      "耗时是 request → 结束记录的间隔，不是首字延迟。",
    ]
      .filter(Boolean)
      .join(" ");
    $("input").replaceChildren();
    const params = Object.fromEntries(
      Object.entries(body).filter(
        ([key]) => !["messages", "input", "tools"].includes(key),
      ),
    );
    detail($("input"), "路由与参数", params);
    if (r.requestBody?.contextSummary)
      detail(
        $("input"),
        "Harness 上下文摘要 / 观测来源（诊断旁证，不是补造的消息）",
        r.requestBody.contextSummary,
        true,
      );
    const messages = body.messages || body.input || [];
    if (Array.isArray(messages))
      messages.forEach((message, i) => {
        const d = el("details", undefined, $("input"));
        d.open = message.role === "user";
        el("summary", `message ${i} · ${message.role || "unknown"}`, d);
        const content = message.content;
        if (Array.isArray(content))
          content.forEach((part) =>
            el("pre", part.type === "text" ? part.text : json(part), d),
          );
        else
          el("pre", typeof content === "string" ? content : json(content), d);
        if (message.tool_calls) el("pre", json(message.tool_calls), d);
      });
    else detail($("input"), "input", messages, true);
    detail(
      $("input"),
      `工具定义 (${body.tools?.length || 0})`,
      body.tools || [],
    );
    $("output").replaceChildren();
    if (!responses.length) el("p", "截至当前游标未见结束记录。", $("output"));
    responses.forEach((response) => {
      const duration = AnyDiveReviewStreams.elapsed(r, response);
      el(
        "p",
        `${response.state} · HTTP ${response.httpStatus ?? "未记录"} · ${time(response.time)} · ${duration.ms ?? "未知"} ms · ${duration.basis}`,
        $("output"),
      );
      detail(
        $("output"),
        "responseBody（原样保留）",
        response.responseBody,
        true,
      );
      for (const tool of response.responseBody?.body?.tool_calls || []) {
        let args = tool.function?.arguments;
        try {
          args = JSON.parse(args);
        } catch {
          /* Preserve incomplete args. */
        }
        detail(
          $("output"),
          `工具参数展开 · ${tool.function?.name || "unknown"}`,
          args,
          true,
        );
      }
    });
    $("raw").textContent = json({ request: r, responses });
    $("requests").value = String(index);
    $("prev").disabled = index === 0;
    $("next").disabled = index === active.requests.length - 1;
    document
      .querySelectorAll(".bar")
      .forEach((node, i) =>
        node.setAttribute("aria-pressed", String(i === index)),
      );
  }
  function renderEvents() {
    const filter = $("event-filter").value.trim().toLowerCase();
    $("events").replaceChildren();
    for (const item of active.events) {
      const r = item.record;
      if (filter && !json(r).toLowerCase().includes(filter)) continue;
      const summary = `${time(r.time)} · #${r.recordSequence ?? "?"} · ${r.event} · ${r.state || r.operation || r.effectState || ""}`;
      detail($("events"), summary, item);
    }
    if (!$("events").children.length)
      el("p", "未留存 / 无匹配记录。", $("events"));
  }
  function renderCase(n) {
    stopReplay();
    active = data.cases[n];
    index = Math.max(
      0,
      active.requests.findIndex((p) => p.request.traceId === active.focusTrace),
    );
    document
      .querySelectorAll("#cases button")
      .forEach((b, i) => b.setAttribute("aria-current", String(i === n)));
    $("case-title").textContent = active.title;
    $("case-summary").textContent = active.summary;
    streamRows = AnyDiveReviewStreams.rows(active);
    peak = AnyDiveReviewStreams.concurrencyPeak(streamRows);
    $("replay-board").replaceChildren();
    $("event-concurrent").disabled = !peak || peak.requests.length < 2;
    $("concurrency-summary").textContent =
      peak && peak.requests.length > 1
        ? `已配对区间的跨路峰值：${peak.lanes.length} 条已分类模型通路、${peak.requests.length} 个请求重叠；${time(peak.at)} 起，至少重叠 ${peak.until - peak.at} ms。点击“跳到并发片段”查看。这里只证明请求在途重叠，不证明结果被采用或供应商内部同时推理。`
        : "本片段没有可配对的请求重叠证据；不将缺回执、耳/嘴的单次事件或未留存的相机流补成持续并发。";
    cursor = Math.max(0, streamRows.length - 1);
    $("event-cursor").max = String(cursor);
    renderBottlenecks();
    renderStreams();
    $("lane-notes").replaceChildren();
    for (const note of AnyDiveReviewStreams.evidenceNotes(active)) {
      const card = el("section", undefined, $("lane-notes"));
      el("h4", note.title, card);
      el("p", note.text, card);
    }
    $("stream-effects").replaceChildren();
    for (const note of active.streams || []) {
      const card = el("section", undefined, $("stream-effects"));
      el("h4", note.title, card);
      el("p", note.conclusion, card);
      for (const ref of note.evidence || []) {
        const b = el(
          "button",
          ref.label || `#${ref.recordSequence ?? ref.traceId}`,
          card,
        );
        b.onclick = () => jumpEvidence(ref);
      }
    }
    if (!active.streams?.length)
      el(
        "p",
        "本案例尚无逐路采用关系注解；上方仅显示真实事件状态。",
        $("stream-effects"),
      );
    $("findings").replaceChildren();
    for (const [key, title] of [
      ["facts", "已证实"],
      ["hypotheses", "分析 / 待验证"],
      ["gaps", "不能下结论的部分"],
    ]) {
      const section = el("section", undefined, $("findings"));
      el("h3", title, section);
      const list = el("ul", undefined, section);
      (active[key] || []).forEach((line) => el("li", line, list));
    }
    $("requests").replaceChildren();
    $("tracks").replaceChildren();
    const starts = active.requests.map((p) => Date.parse(p.request.time));
    const ends = active.requests.flatMap((p) => [
      Date.parse(p.request.time),
      ...p.responses.map((r) => Date.parse(r.time)),
    ]);
    const start = Math.min(...starts),
      span = Math.max(1, Math.max(...ends) - start);
    active.requests.forEach((pair, i) => {
      const r = pair.request;
      const option = el(
        "option",
        `${r.traceId} · ${r.requestProfile} · ${pair.responses[0]?.state || "无结束记录"}`,
        $("requests"),
      );
      option.value = String(i);
      const row = el("div", undefined, $("tracks"));
      row.className = "track";
      el("span", `${r.traceId} · ${r.requestProfile}`, row);
      const rail = el("div", undefined, row);
      rail.className = "rail";
      const bar = el("button", `#${r.traceId}`, rail);
      bar.type = "button";
      bar.className = `bar ${pair.responses[0]?.state || "missing"}`;
      const offset = ((Date.parse(r.time) - start) / span) * 100;
      const duration = Math.max(
        0,
        ...pair.responses.map((x) => Date.parse(x.time) - Date.parse(r.time)),
      );
      bar.style.left = `${Math.min(offset, 99)}%`;
      bar.style.width = `${Math.max(0.5, Math.min(100 - offset, (duration / span) * 100))}%`;
      bar.title = `${time(r.time)} → ${duration} ms；点击查看请求`;
      bar.setAttribute("aria-label", `查看 trace ${r.traceId}`);
      bar.onclick = () => {
        index = i;
        renderRequest();
      };
    });
    $("event-filter").value = "";
    renderEvents();
    $("frames").replaceChildren();
    for (const item of active.frames || []) {
      const f = item.frame;
      if (!/^[A-Za-z0-9+/=]+$/.test(f.image || "")) continue;
      const figure = el("figure", undefined, $("frames"));
      const img = el("img", undefined, figure);
      img.alt = `独立缩略图 frame ${f.frame}`;
      img.loading = "lazy";
      img.src = `data:image/jpeg;base64,${f.image}`;
      el(
        "figcaption",
        `${time(f.time)} · frame ${f.frame} · 来源 ${item.sources.join(", ")}（不等于请求原图）`,
        figure,
      );
    }
    if (!$("frames").children.length)
      el(
        "p",
        "所选快照未保留本案例的独立缩略图；没有用模拟图补齐。",
        $("frames"),
      );
    renderRequest();
  }
  $("prev").onclick = () => {
    if (index > 0) {
      index--;
      renderRequest();
    }
  };
  $("next").onclick = () => {
    if (index < active.requests.length - 1) {
      index++;
      renderRequest();
    }
  };
  $("requests").onchange = () => {
    index = Number($("requests").value);
    renderRequest();
  };
  $("event-filter").oninput = renderEvents;
  $("event-cursor").oninput = () => {
    stopReplay();
    cursor = Math.max(
      0,
      Math.min(streamRows.length - 1, Number($("event-cursor").value)),
    );
    followCursor();
  };
  $("event-prev").onclick = () => {
    stopReplay();
    cursor = Math.max(0, cursor - 1);
    followCursor();
  };
  $("event-next").onclick = () => {
    stopReplay();
    cursor = Math.min(streamRows.length - 1, cursor + 1);
    followCursor();
  };
  $("event-last").onclick = () => {
    stopReplay();
    cursor = Math.max(0, streamRows.length - 1);
    followCursor();
  };
  $("event-concurrent").onclick = () => {
    if (!peak || peak.requests.length < 2) return;
    stopReplay();
    cursor = peak.position;
    followCursor();
  };
  $("event-export").onclick = async () => {
    if (exporting || !active) return;
    stopReplay();
    exporting = new AbortController();
    exportControls(true);
    if (exportUrl) URL.revokeObjectURL(exportUrl);
    exportUrl = null;
    $("export-save").hidden = true;
    $("export-save").removeAttribute("href");
    $("export-progress").value = 0;
    $("export-preview").replaceChildren();
    $("export-preview").hidden = false;
    const canvas = el("canvas", undefined, $("export-preview"));
    canvas.setAttribute("aria-label", "正在导出的视频画面");
    $("export-status").textContent = "正在本地生成视频，请保持此页前台…";
    try {
      const result = await AnyDiveReviewVideo.record(active, {
        canvas,
        speed: Number($("event-speed").value),
        signal: exporting.signal,
        onProgress: ({ elapsed, duration }) => {
          $("export-progress").value = elapsed / duration;
          $("export-status").textContent =
            `正在导出 ${Math.floor((100 * elapsed) / duration)}% · 约 ${Math.ceil((duration - elapsed) / 1000)} 秒剩余，请保持此页前台。`;
        },
      });
      exportUrl = URL.createObjectURL(result.blob);
      const save = $("export-save");
      save.href = exportUrl;
      save.download = result.filename;
      save.hidden = false;
      save.click();
      $("export-status").textContent =
        `已生成 ${result.extension.toUpperCase()} · ${(result.duration / 1000).toFixed(1)} 秒 · ${(result.blob.size / 1024 / 1024).toFixed(1)} MB。已发起下载；若未弹出，请点“保存刚生成的视频”。`;
    } catch (error) {
      $("export-status").textContent = error?.message || "视频导出失败。";
      $("export-preview").replaceChildren();
      $("export-preview").hidden = true;
    } finally {
      exporting = null;
      exportControls(false);
    }
  };
  $("export-cancel").onclick = () =>
    exporting?.abort(
      new DOMException("已取消视频导出，未生成文件。", "AbortError"),
    );
  window.addEventListener("pagehide", () => {
    exporting?.abort(new DOMException("页面已关闭。", "AbortError"));
    if (exportUrl) URL.revokeObjectURL(exportUrl);
  });
  $("event-play").onclick = () => {
    if (playing) return stopReplay();
    if (!streamRows.length) return;
    if (cursor >= streamRows.length - 1) cursor = 0;
    playing = true;
    $("event-play").textContent = "暂停回放";
    $("event-play").setAttribute("aria-pressed", "true");
    followCursor();
    scheduleReplay();
  };
  $("event-speed").onchange = () => {
    clearTimeout(replayTimer);
    if (playing) scheduleReplay();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopReplay();
  });
  document.addEventListener("review-case-open", ({ detail }) => {
    if (exporting || !data) return;
    const n = data.cases.findIndex((item) => item.id === detail?.id);
    if (n < 0) return;
    renderCase(n);
    $("case").scrollIntoView({ block: "start" });
  });
  fetch("./data.json", {
    cache: "no-store",
    credentials: "omit",
    referrerPolicy: "no-referrer",
  })
    .then((r) => {
      if (!r.ok) throw Error(`HTTP ${r.status}`);
      return r.json();
    })
    .then((bundle) => {
      data = bundle;
      $("status").textContent =
        `${data.cases.length} 个真实复盘案例 · 时间均为北京时间 · ${data.description}`;
      detail(
        $("sources"),
        "报告来源（私有仓库路径 / commit / blob / 构建）",
        data.reports,
        true,
      );
      el("p", data.boundary, $("sources"));
      data.cases.forEach((c, i) => {
        const b = el("button", c.title, $("cases"));
        b.type = "button";
        b.onclick = () => renderCase(i);
      });
      renderCase(0);
      document.documentElement.dataset.reviewReady = "true";
      document.dispatchEvent(
        new CustomEvent("review-ready", {
          detail: { caseIds: data.cases.map((item) => item.id) },
        }),
      );
    })
    .catch((error) => {
      $("status").textContent = `无法加载私有复盘：${error.message}`;
      document.dispatchEvent(new Event("review-failed"));
    });
})();
