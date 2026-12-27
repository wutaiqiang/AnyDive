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
  const time = (value) => {
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return "未知时间";
    return (
      date.toLocaleString("zh-CN", {
        timeZone: "Asia/Shanghai",
        hour12: false,
      }) +
      "." +
      String(date.getUTCMilliseconds()).padStart(3, "0")
    );
  };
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
    cursor = 0;
  function renderStreams() {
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
        `${r.event} · ${r.audioPhase || ""} · ${r.state || r.operation || r.effectState || "已记录"}`,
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
    const position = streamRows.findIndex(({ record: r }) =>
      ref.recordSequence !== undefined
        ? r.recordSequence === ref.recordSequence
        : r.traceId === ref.traceId &&
          r.event === "model-payload" &&
          r.state === "request",
    );
    if (position >= 0) {
      cursor = position;
      renderStreams();
    }
    if (ref.traceId !== undefined) {
      const next = active.requests.findIndex(
        (p) => p.request.traceId === ref.traceId,
      );
      if (next >= 0) {
        index = next;
        renderRequest();
      }
    }
  }
  function renderRequest() {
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
    const r = pair.request;
    const responses = pair.responses;
    const body = r.requestBody?.body || {};
    $("request-title").textContent =
      `trace ${r.traceId} · ${r.requestProfile || "unknown"} · ${r.modelName || body.model || "unknown"}`;
    $("request-meta").textContent =
      `${time(r.time)} 北京时间 | session ${r.session} | interaction ${r.interactionId ?? "缺失"} | Goal ${r.goalId ?? "缺失"} / rev ${r.goalRevision ?? "缺失"}`;
    $("warnings").textContent = [
      r.requestBody?.truncated
        ? "请求诊断已截断；不能据此断言实际 POST 缺了后半段。"
        : "请求为脱敏诊断副本，非完整网络报文。",
      r.imageCount ? `${r.imageCount} 张请求图片的原始内容已省略。` : "",
      responses.length !== 1
        ? `保留 ${responses.length} 条结束记录；未补造缺失响应。`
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
    if (!responses.length) el("p", "该快照未留存结束记录。", $("output"));
    responses.forEach((response) => {
      const ms = Date.parse(response.time) - Date.parse(r.time);
      el(
        "p",
        `${response.state} · HTTP ${response.httpStatus ?? "未记录"} · ${time(response.time)} · ${ms} ms`,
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
    $("raw").textContent = json(pair);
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
    cursor = Math.max(0, streamRows.length - 1);
    $("event-cursor").max = String(cursor);
    renderStreams();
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
    cursor = Math.max(
      0,
      Math.min(streamRows.length - 1, Number($("event-cursor").value)),
    );
    renderStreams();
  };
  $("event-prev").onclick = () => {
    cursor = Math.max(0, cursor - 1);
    renderStreams();
  };
  $("event-next").onclick = () => {
    cursor = Math.min(streamRows.length - 1, cursor + 1);
    renderStreams();
  };
  $("event-last").onclick = () => {
    cursor = Math.max(0, streamRows.length - 1);
    renderStreams();
  };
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
    })
    .catch((error) => {
      $("status").textContent = `无法加载私有复盘：${error.message}`;
    });
})();
