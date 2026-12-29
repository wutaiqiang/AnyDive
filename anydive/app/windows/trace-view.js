const traceView = (() => {
  const panel = $("trace"),
    live = $("traceLive"),
    list = $("traceRows"),
    title = $("traceTitle");
  let turns = 0,
    total = 0,
    autoOpened = false;
  const internal = () =>
    document.documentElement.classList.contains("internal");
  const duration = (value) =>
    value >= 1000 ? (value / 1000).toFixed(2) + " s" : value + " ms";
  function clear() {
    panel.hidden = true;
    panel.open = false;
    live.hidden = true;
    live.textContent = "";
    list.replaceChildren();
    $("traceSummary").textContent = "";
    if (title) title.textContent = tr(internal() ? "Model output" : "Trace");
    turns = total = 0;
    autoOpened = false;
  }
  function add(row) {
    const previous = list.lastElementChild;
    const update = previous?.dataset.frame === String(row.frame);
    const completed = Number(row.completed) || 0;
    if (update) total -= Number(previous.dataset.completed) || 0;
    else turns++;
    total += completed;
    const entry = document.createElement("article");
    entry.dataset.frame = row.frame;
    entry.dataset.completed = completed;
    entry.dataset.state = row.state;
    const append = (tag, text) => {
      const el = document.createElement(tag);
      el.textContent = text;
      entry.append(el);
      return el;
    };
    const state = tr(
      {
        answer: "Answer",
        rejected: "Rejected",
        retry: "Rejected · Retrying",
        replan: "Replanning",
        interrupted: "Interrupted",
        failed: "Failed",
        running: "Running",
        executed: "Executed",
        preview: "Preview",
        streaming: "Model output",
      }[row.state],
    );
    const counts = row.requested
      ? " " + row.completed + "/" + row.requested
      : "";
    append(
      "strong",
      [
        "#" + turns,
        (state || "") + counts,
        row.elapsed == null ? "" : duration(row.elapsed),
        row.model || "",
      ]
        .filter(Boolean)
        .join("  ·  "),
    );
    function lines(value, offset = 0, limit = 17) {
      const code = append("pre", "");
      // Even malformed output is untrusted text. Never render it as HTML.
      for (const [index, text] of value.split(/\r?\n/, limit).entries()) {
        const line = document.createElement("span");
        line.dataset.number = offset + index + 1;
        if (offset + index + 1 === row.line) line.classList.add("invalid");
        line.textContent = text || " ";
        code.append(line);
      }
      if (value.split(/\r?\n/, limit + 1).length > limit) append("p", "…");
      return code;
    }
    if (row.output) lines(row.output, 0, 28).classList.add("stream-output");
    if (row.commands) lines(row.commands);
    if (row.discarded) {
      append("p", tr("Skipped after the screen check"));
      lines(row.discarded, row.commands.split("\n").length).classList.add(
        "skipped",
      );
    }
    if (row.answer) append("div", row.answer).dir = "auto";
    if (row.partial)
      append("p", tr("{count} characters typed", { count: row.partial }));
    if (row.detail)
      append(
        "p",
        (row.line ? tr("Line {line}", { line: row.line }) + " · " : "") +
          tr(row.detail) +
          (row.win32Error ? " (Win32 " + row.win32Error + ")" : ""),
      );
    if (row.timing) {
      const parts = [];
      if (row.timing.capture != null)
        parts.push("capture " + duration(row.timing.capture));
      if (row.timing.headers != null)
        parts.push("headers " + duration(row.timing.headers));
      if (row.timing.firstToken != null)
        parts.push("TTFT " + duration(row.timing.firstToken));
      if (row.speculate) parts.push("speculate " + row.speculate);
      if (row.prefill) parts.push("prefill " + row.prefill);
      if (row.timing.cached) parts.push("cache " + row.timing.cached + " tok");
      if (row.timing.grounding != null)
        parts.push("ground " + duration(row.timing.grounding));
      if (row.timing.execution != null)
        parts.push("execute " + duration(row.timing.execution));
      if (row.timing.total != null)
        parts.push("total " + duration(row.timing.total));
      if (row.timing.tokens != null) parts.push(row.timing.tokens + " tok");
      if (parts.length) append("p", parts.join(" · ")).className = "timing";
    }
    if (row.grounding) {
      const g = row.grounding;
      const source = tr(
        {
          consensus: "Consensus",
          single: "Single crop",
          refined: "Refined",
          zoom: "Zoom refine",
          planner: "Planner fallback",
        }[g.source] || "",
      );
      const parts = [tr("Grounding"), source];
      if (g.path) parts.push(g.path);
      if (g.localSource) parts.push(g.localSource);
      if (g.wideningReason) parts.push(g.wideningReason);
      if (g.x != null && g.y != null) parts.push(g.x + "," + g.y);
      if (g.original) parts.push("was " + g.original.x + "," + g.original.y);
      if (g.confidence != null)
        parts.push("conf " + Number(g.confidence).toFixed(2));
      if (g.cropCount != null)
        parts.push(
          (g.answered ?? g.found ?? 0) + "/" + g.cropCount + " answered",
        );
      if (g.found != null) parts.push(g.found + " found");
      if (g.none != null) parts.push(g.none + " none");
      if (g.failed != null) parts.push(g.failed + " failed");
      if (g.grid) parts.push(g.grid[0] + "x" + g.grid[1] + " grid");
      if (g.imageSize) parts.push(g.imageSize[0] + "x" + g.imageSize[1]);
      append("p", parts.filter(Boolean).join(" · ")).className = "timing";
      if (g.crops?.length) {
        const code = append("pre", "");
        code.classList.add("grounding");
        for (const crop of g.crops) {
          const line = document.createElement("span");
          line.dataset.number = crop.crop ?? "";
          const result =
            crop.state === "point"
              ? crop.x +
                "," +
                crop.y +
                (crop.confidence != null
                  ? " (" + Number(crop.confidence).toFixed(2) + ")"
                  : "")
              : crop.state || "error";
          line.textContent = result + (crop.output ? " · " + crop.output : "");
          code.append(line);
        }
      }
    }
    if (update) previous.replaceWith(entry);
    else list.append(entry);
    if (list.childElementCount > 32) list.firstElementChild.remove();
    const summary = [
      tr(turns === 1 ? "1 turn" : "{count} turns", { count: turns }),
      tr(total === 1 ? "1 action" : "{count} actions", { count: total }),
    ].join(" · ");
    $("traceSummary").textContent =
      turns > 32 ? summary + " · " + tr("Last 32 shown") : summary;
    // Keep the activity strip passive. Clicking to expand while running
    // would transfer focus and interrupt the task.
    live.hidden = !["running", "executed", "retry", "replan"].includes(
      row.state,
    );
    if (!live.hidden) {
      live.textContent =
        row.state === "retry" || row.state === "replan"
          ? [summary, state].join(" · ")
          : [
              summary,
              (row.commands || "")
                .split("\n")
                .map((line) => line.trim().split(" ")[0])
                .filter(Boolean)
                .join(" → "),
            ].join(" · ");
    }
    panel.hidden = false;
    if (internal() && title) title.textContent = tr("Model output");
    // Internal test builds show model output immediately. A user can still
    // collapse the panel; later updates in the same turn do not reopen it.
    if (internal() && !autoOpened) {
      panel.open = true;
      autoOpened = true;
    }
  }
  panel.ontoggle = () => {
    if (panel.open) list.scrollTop = list.scrollHeight;
  };
  return { add, clear };
})();
