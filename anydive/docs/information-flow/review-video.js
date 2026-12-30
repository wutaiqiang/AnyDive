(function (root, factory) {
  if (typeof module === "object" && module.exports)
    module.exports = factory(require("./review-streams"));
  else root.AnyDiveReviewVideo = factory(root.AnyDiveReviewStreams);
})(globalThis, (streams) => {
  const WIDTH = 1920,
    HEIGHT = 1080,
    MAX_DURATION = 180000,
    MAX_BYTES = 128 * 1024 * 1024;
  const formats = [
    ["video/mp4;codecs=avc1.42E01E", "mp4"],
    ["video/mp4", "mp4"],
    ["video/webm;codecs=vp9", "webm"],
    ["video/webm;codecs=vp8", "webm"],
    ["video/webm", "webm"],
  ];
  function format(Recorder = globalThis.MediaRecorder) {
    if (!Recorder?.isTypeSupported) return null;
    const found = formats.find(([mime]) => Recorder.isTypeSupported(mime));
    return found ? { mime: found[0], extension: found[1] } : null;
  }
  function plan(items, speed = 4) {
    if (!items.length) throw Error("这个案例没有可导出的事件。");
    const rate = [1, 4, 8].includes(speed) ? speed : 4;
    // Keep an opening and a final hold; every recorded event gets at least
    // the same 80 ms interval as interactive playback.
    const offsets = [1000];
    for (let i = 0; i < items.length - 1; i++)
      offsets.push(offsets.at(-1) + streams.replayDelay(items, i, rate));
    const duration = offsets.at(-1) + 1500;
    if (duration > MAX_DURATION)
      throw Error("这个片段超过 3 分钟，请提高播放倍速或选择更短案例。");
    return { offsets, duration, speed: rate };
  }
  function positionAt(schedule, elapsed) {
    let low = 0,
      high = schedule.offsets.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (schedule.offsets[mid] <= elapsed) low = mid;
      else high = mid;
    }
    return low;
  }
  const bounded = (value, limit = 1000) =>
    (typeof value === "string" ? value : JSON.stringify(value ?? ""))
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
      .slice(0, limit);
  function inputSummary(content) {
    const text = Array.isArray(content)
      ? content
          .filter((part) => part.type === "text")
          .map((part) => part.text)
          .join("\n")
      : bounded(content);
    try {
      const value = JSON.parse(text);
      if (Array.isArray(value?.inputs))
        return bounded(
          value.inputs
            .map((input) => `${input.phase || "input"}: ${input.text || ""}`)
            .join("\n") || "此观察没有附带准入话语。",
        );
      return bounded(value?.instruction || value?.query || value?.text || text);
    } catch {
      return bounded(text);
    }
  }
  function preview(caseData, items, position) {
    const current = items[position]?.record || {};
    const started = new Set(
      items
        .slice(0, position + 1)
        .filter(
          ({ record: r }) =>
            r.event === "model-payload" && r.state === "request",
        )
        .map(({ record: r }) => JSON.stringify([r.session, r.traceId])),
    );
    let pair;
    for (let i = position; i >= 0 && !pair; i--) {
      const r = items[i].record;
      if (
        r.event !== "model-payload" ||
        r.traceId == null ||
        r.session == null ||
        !started.has(JSON.stringify([r.session, r.traceId]))
      )
        continue;
      pair = caseData.requests.find(
        (p) =>
          p.request.session === r.session && p.request.traceId === r.traceId,
      );
    }
    const event = bounded(
      [
        current.event,
        current.state || current.operation || current.effectState,
        current.text || current.commands || current.reason,
      ]
        .filter(Boolean)
        .map((v) => bounded(v))
        .join(" · "),
    );
    if (!pair)
      return {
        event,
        trace: "本段尚无模型请求",
        input: "只有留存事件；不补造模型输入。",
        output: "没有留存响应。",
      };
    const messages = pair.request.requestBody?.body?.messages || [];
    const user = [...messages].reverse().find((m) => m.role === "user");
    const replies = streams.visibleResponses(pair, items, position);
    const reply = replies.at(-1);
    const body = reply?.responseBody?.body;
    return {
      event,
      trace: `POST #${pair.request.traceId} · ${pair.request.requestProfile || "未知通路"}`,
      input: inputSummary(user?.content ?? "未留存输入正文。"),
      output: reply
        ? bounded({
            state: reply.state,
            content: body?.content ?? body?.tool_calls ?? body ?? "未留存正文",
          })
        : "截至游标尚无结束回执，不提前展示响应。",
    };
  }
  function filename(id, extension, date = new Date()) {
    const safe = String(id || "case")
      .replace(/[^a-zA-Z0-9_-]/g, "-")
      .slice(0, 64);
    return `anydive-flow-${date.toISOString().slice(0, 10)}-${safe}.${extension === "mp4" ? "mp4" : "webm"}`;
  }
  function lines(
    ctx,
    value,
    x,
    y,
    width,
    maxLines,
    size = 22,
    color = "#c7d6e9",
  ) {
    ctx.fillStyle = color;
    ctx.font = `${size}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    let line = "",
      count = 0;
    for (const char of Array.from(bounded(value, 2000))) {
      if (char === "\n" || ctx.measureText(line + char).width > width) {
        if (count + 1 >= maxLines) {
          ctx.fillText(line + "…", x, y + count * (size + 10));
          return;
        }
        ctx.fillText(line, x, y + count * (size + 10));
        count++;
        line = char === "\n" ? "" : char;
      } else line += char;
    }
    ctx.fillText(line, x, y + count * (size + 10));
  }
  function draw(
    ctx,
    caseData,
    items,
    position,
    elapsed,
    schedule,
    state,
    detail,
  ) {
    ctx.fillStyle = "#091321";
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    lines(ctx, "AnyDive · 多路信息流", 40, 48, 1840, 1, 32, "#f2f7ff");
    lines(ctx, caseData.title, 40, 90, 1800, 1, 26);
    const date = new Date(items[position].record.time);
    const at = date.toLocaleString("zh-CN", {
      timeZone: "Asia/Shanghai",
      hour12: false,
    });
    lines(
      ctx,
      `${at}.${String(date.getUTCMilliseconds()).padStart(3, "0")} 北京时间  ·  事件 ${position + 1}/${items.length}  ·  ${schedule.speed}× / 空档最多 2 秒`,
      40,
      127,
      1840,
      1,
      20,
    );
    const laneHeight = Math.min(76, Math.floor(760 / state.length));
    state.forEach((lane, i) => {
      const y = 150 + i * laneHeight;
      ctx.fillStyle = lane.running.length ? "#163a4e" : "#111f31";
      ctx.fillRect(40, y, 1140, laneHeight - 10);
      if (items[position].lane === lane.id) {
        ctx.fillStyle = "#e5ba62";
        ctx.fillRect(40, y, 4, laneHeight - 10);
      }
      lines(ctx, lane.title, 56, y + 27, 280, 1, 20);
      ctx.fillStyle = "#3d5771";
      ctx.fillRect(360, y + 22, 650, 2);
      for (const [j] of lane.running.entries()) {
        const phase =
          (elapsed / 1200 + j / Math.max(1, lane.running.length)) % 1;
        ctx.beginPath();
        ctx.arc(365 + phase * 635, y + 23, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#65dfef";
        ctx.fill();
      }
      lines(
        ctx,
        lane.running.length ? `${lane.running.length} 在途` : "",
        1030,
        y + 30,
        130,
        1,
        20,
        "#65dfef",
      );
      lines(
        ctx,
        lane.pending.length
          ? lane.pending
              .map(
                (r) =>
                  `#${r.record.traceId}${lane.running.includes(r) ? "" : "（结束未知）"}`,
              )
              .join("  ")
          : lane.latest
            ? "有历史记录，当前没有在途 POST"
            : "无留存证据",
        360,
        y + 52,
        790,
        1,
        18,
      );
    });
    ctx.fillStyle = "#111f31";
    ctx.fillRect(1200, 150, 680, 750);
    lines(ctx, "当前事件", 1220, 184, 640, 1, 22, "#65dfef");
    lines(ctx, detail.event, 1220, 220, 635, 3, 20);
    lines(ctx, detail.trace, 1220, 329, 630, 1, 22, "#f2f7ff");
    lines(ctx, "输入摘要（节选）", 1220, 371, 630, 1, 20, "#65dfef");
    lines(ctx, detail.input, 1220, 406, 625, 7, 20);
    lines(ctx, "输出摘要（截至游标）", 1220, 650, 630, 1, 20, "#65dfef");
    lines(ctx, detail.output, 1220, 685, 625, 6, 20);
    lines(ctx, "完整 POST / 回执请在复盘网页查看。", 1220, 881, 630, 1, 18);
    lines(
      ctx,
      "历史日志动画 · 移动点仅示意请求在途，不是推理进度；重叠不等于结果被采用。",
      40,
      947,
      1830,
      1,
      22,
    );
    lines(
      ctx,
      "静音导出 · 不含原始摄像头 / 桌面录像 · 含私有日志摘要，请勿公开转发。",
      40,
      986,
      1830,
      1,
      20,
    );
    ctx.fillStyle = "#243b54";
    ctx.fillRect(40, 1015, 1840, 10);
    ctx.fillStyle = "#65dfef";
    ctx.fillRect(40, 1015, (1840 * elapsed) / schedule.duration, 10);
  }
  async function record(
    caseData,
    { canvas, speed = 4, signal, onProgress = () => {} } = {},
  ) {
    const selected = format();
    if (!selected || !canvas?.captureStream)
      throw Error("当前浏览器不支持本地视频导出，请用 Chrome 或 Edge 打开。");
    signal?.throwIfAborted();
    if (document.hidden) throw Error("请保持此页面在前台再开始导出。");
    const items = streams.rows(caseData);
    const schedule = plan(items, speed);
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw Error("无法创建视频画布。");
    const cache = new Map();
    const paint = (elapsed) => {
      const position = positionAt(schedule, elapsed);
      if (!cache.has(position))
        cache.set(position, {
          state: streams.snapshot(items, position),
          detail: preview(caseData, items, position),
        });
      const { state, detail } = cache.get(position);
      draw(ctx, caseData, items, position, elapsed, schedule, state, detail);
    };
    paint(0);
    const stream = canvas.captureStream(30);
    let recorder;
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: selected.mime,
        videoBitsPerSecond: 4_000_000,
      });
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      throw error;
    }
    return await new Promise((resolve, reject) => {
      let raf,
        watchdog,
        settled = false,
        failure = null,
        bytes = 0,
        lastDraw = -Infinity,
        lastProgress = -Infinity;
      const chunks = [];
      function finish() {
        if (settled) return;
        settled = true;
        cancelAnimationFrame(raf);
        clearTimeout(watchdog);
        stream.getTracks().forEach((track) => track.stop());
        signal?.removeEventListener("abort", aborted);
        document.removeEventListener("visibilitychange", visibility);
        if (failure) return reject(failure);
        if (!bytes)
          return reject(
            Error("浏览器没有生成视频数据，请换用 Chrome 或 Edge。"),
          );
        resolve({
          blob: new Blob(chunks, { type: recorder.mimeType || selected.mime }),
          filename: filename(caseData.id, selected.extension),
          duration: schedule.duration,
          extension: selected.extension,
        });
      }
      function fail(error) {
        if (settled || failure) return;
        failure = error;
        cancelAnimationFrame(raf);
        if (recorder.state === "inactive") finish();
        else recorder.stop();
      }
      const aborted = () => fail(signal.reason);
      const visibility = () => {
        if (document.hidden)
          fail(
            Error("导出已取消：页面切到后台会影响录制帧率，请保持此页前台。"),
          );
      };
      recorder.ondataavailable = ({ data }) => {
        if (settled || failure || !data?.size) return;
        bytes += data.size;
        if (bytes > MAX_BYTES)
          return fail(Error("视频超过 128 MB，请提高倍速或选更短案例。"));
        chunks.push(data);
      };
      recorder.onerror = (event) =>
        fail(event.error || Error("视频编码失败。"));
      recorder.onstop = finish;
      signal?.addEventListener("abort", aborted, { once: true });
      document.addEventListener("visibilitychange", visibility);
      // A stuck encoder must not keep capture tracks alive indefinitely.
      watchdog = setTimeout(() => {
        fail(Error("视频导出超时，请重新尝试。"));
        finish();
      }, schedule.duration + 15000);
      try {
        signal?.throwIfAborted();
        recorder.start(250);
        const start = performance.now();
        const step = (now) => {
          if (settled || failure) return;
          const elapsed = Math.min(schedule.duration, Math.max(0, now - start));
          try {
            if (
              elapsed - lastDraw >= 1000 / 30 ||
              elapsed === schedule.duration
            ) {
              paint(elapsed);
              lastDraw = elapsed;
            }
            if (
              elapsed - lastProgress >= 250 ||
              elapsed === schedule.duration
            ) {
              onProgress({ elapsed, duration: schedule.duration });
              lastProgress = elapsed;
            }
          } catch (error) {
            return fail(error);
          }
          if (elapsed >= schedule.duration) recorder.stop();
          else raf = requestAnimationFrame(step);
        };
        raf = requestAnimationFrame(step);
      } catch (error) {
        fail(error);
      }
    });
  }
  return { WIDTH, HEIGHT, format, plan, positionAt, preview, filename, record };
});
