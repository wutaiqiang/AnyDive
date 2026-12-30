const { randomUUID } = require("node:crypto");
const { retryAfter } = require("./recovery");
const WebSocket = require("ws");
const questions = require("../questions");
const {
  tool,
  desktopFunction,
  legacyDesktopFunction,
  assistantFunction,
} = require("./dsl");
const { openAIBase } = require("../gateway-url");
const { startRequest, finishRequest } = require("../model-request");
const { abortable } = require("../visual-lanes");
const url = openAIBase + "/responses";
const auth = (key) => ({ Authorization: "Bearer " + key });
const err = (code) =>
  new Error(
    {
      401: "Check your OpenAI API key.",
      429: "OpenAI rate limit reached. Try again shortly.",
    }[code] || "OpenAI request failed (" + code + ").",
  );
function rejected(code, param) {
  return Object.assign(err(code), { code, param: String(param || "") });
}
class Transport {
  constructor(key, { Socket = WebSocket, request = fetch } = {}) {
    if (typeof key !== "string" || !key.trim())
      throw Error("No OpenAI API key loaded. Connection not started.");
    this.key = key;
    this.cacheKey = randomUUID();
    this.Socket = Socket;
    this.request = request;
    this.grammar = process.env.ANYDIVE_DSL_GRAMMAR === "lark";
    this.wrapped = false;
  }
  close() {
    const ws = this.ws;
    this.ws = null;
    this.opening = null;
    this.previous = null;
    this.chain = null;
    if (ws && ws.readyState < 2) ws.terminate();
  }
  async summarize(model, instructions, input, signal) {
    // An independent one-shot request cannot advance the interactive chain.
    const r = await this.post(
      {
        model,
        instructions,
        input,
        store: false,
        max_output_tokens: 1600,
      },
      signal,
      {},
      "summary",
    );
    signal.throwIfAborted();
    if (r.status !== "completed" || r.error) throw Error("Incomplete summary");
    const output = r.output.filter((o) => o.type !== "reasoning");
    if (output.length !== 1 || output[0].type !== "message")
      throw Error("Unexpected memory output");
    return require("./memory-reply").memoryReply(output[0], r.usage);
  }
  async post(body, signal, times, profile = "task") {
    const started = performance.now();
    const opened = await startRequest({
      url,
      headers: auth(this.key),
      body,
      signal,
      request: this.request,
      diagnosticProfile: profile,
    });
    times.headers = performance.now() - started;
    times.received?.();
    const response = opened.response;
    try {
      if (response.status === 429 || response.status >= 500)
        throw Object.assign(rejected(response.status), {
          status: response.status,
          retryMs: retryAfter(response.headers?.get?.("retry-after")),
        });
      const json = await abortable(response.json(), opened.signal);
      opened.signal?.throwIfAborted();
      if (!response.ok) throw rejected(response.status, json?.error?.param);
      finishRequest(response, null, json);
      return json;
    } catch (error) {
      finishRequest(response, error);
      throw error;
    }
  }
  warm() {
    if (this.http || this.opening || this.ws?.readyState === 1) return;
    void this.connect(AbortSignal.timeout(5500)).catch(() => {});
  }
  async connect(signal) {
    signal.throwIfAborted();
    if (
      this.ws?.readyState === 1 &&
      (this.authKey !== this.key ||
        performance.now() - this.openedAt >= 55 * 60000)
    )
      this.close();
    if (this.ws?.readyState === 1) return;
    if (this.opening) return this.opening;
    this.close();
    const opening = (this.opening = this.open(signal));
    try {
      await opening;
    } finally {
      if (this.opening === opening) this.opening = null;
    }
  }
  async open(signal) {
    this.openedAt = performance.now();
    this.authKey = this.key;
    const ws = (this.ws = new this.Socket(url.replace("https:", "wss:"), {
      headers: auth(this.key),
      handshakeTimeout: 5000,
      perMessageDeflate: false,
      followRedirects: false,
      maxPayload: 8 * 1024 * 1024,
    }));
    ws.on("error", () => {});
    await new Promise((resolve, reject) => {
      const failed = () => finish(false),
        opened = () => finish(true);
      function finish(ok) {
        signal.removeEventListener("abort", failed);
        ws.off("open", opened);
        ws.off("error", failed);
        ws.off("close", failed);
        ok ? resolve() : reject(Error("OpenAI socket unavailable"));
      }
      ws.once("open", opened);
      ws.once("error", failed);
      ws.once("close", failed);
      signal.addEventListener("abort", failed, { once: true });
    });
  }
  exchange(body, signal, times, status, stream, hooks) {
    const ws = this.ws;
    return new Promise((resolve, reject) => {
      const start = performance.now();
      const end = (error, result) => {
        ws.off("message", message);
        ws.off("error", lost);
        ws.off("close", lost);
        signal.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve(result);
      };
      const lost = () => end(Error("OpenAI connection interrupted"));
      const cancel = () => end(signal.reason);
      let id,
        item,
        first = false,
        partial = "",
        text = "",
        args = "";
      function message(data) {
        times.received?.();
        let e;
        try {
          e = JSON.parse(data.toString());
        } catch {
          return lost();
        }
        if (e.type === "response.created") id = e.response?.id;
        if (e.type === "error" || e.type === "response.failed") {
          const reason = e.error || e.response?.error || e;
          return end(rejected(reason.code || "response_failed", reason.param));
        }
        if (e.type === "response.incomplete") {
          const failure = rejected(
            "incomplete",
            e.response?.incomplete_details?.reason,
          );
          failure.response = e.response;
          return end(failure);
        }
        if (e.type === "response.cancelled") return end(rejected("cancelled"));
        if (e.type?.endsWith(".delta") && !first) {
          times.first = performance.now() - start;
          first = true;
        }
        if (
          e.type === "response.output_text.delta" &&
          typeof e.delta === "string"
        ) {
          text += e.delta;
          hooks?.stream?.({
            kind: "text",
            text,
            elapsed: performance.now() - start,
          });
        }
        if (
          e.type === "response.output_item.added" &&
          e.item?.type === "custom_tool_call" &&
          e.item.name === "desktop"
        ) {
          if (item) return lost();
          item = e.item;
        }
        if (e.type === "response.custom_tool_call_input.delta") {
          if (typeof e.delta !== "string" || (item && item.id !== e.item_id))
            return lost();
          partial += e.delta;
          if (partial.length > 16000) return end(err("tool size"));
          hooks?.stream?.({
            kind: "tool",
            name: "desktop",
            text: partial,
            elapsed: performance.now() - start,
          });
          const lines = partial.split("\n").length;
          if (lines > 1 && e.delta.includes("\n"))
            status?.("Generating actions · {count}", { count: lines - 1 });
          if (id && item?.id && item.call_id && e.delta.includes("\n")) {
            try {
              stream?.feed(item.call_id, partial);
              if (stream?.started)
                times.firstAction ??= performance.now() - start;
            } catch (error) {
              return end(error);
            }
          }
        }
        if (
          e.type === "response.function_call_arguments.delta" &&
          typeof e.delta === "string"
        ) {
          args += e.delta;
          hooks?.stream?.({
            kind: "tool",
            name: "desktop",
            text: args,
            elapsed: performance.now() - start,
          });
        }
        if (
          e.type === "response.custom_tool_call_input.done" ||
          e.type === "response.function_call_arguments.done"
        )
          times.actionReady = performance.now() - start;
        if (e.type === "response.completed") {
          if (!id || id !== e.response?.id) return lost();
          end(null, e.response);
        }
      }
      signal.addEventListener("abort", cancel, { once: true });
      ws.on("message", message);
      ws.on("error", lost);
      ws.on("close", lost);
      try {
        const payload = JSON.stringify({ type: "response.create", ...body });
        times.bytes = Buffer.byteLength(payload);
        ws.send(payload, (error) => {
          times.write = performance.now() - start;
          if (error) lost();
        });
      } catch {
        lost();
      }
    });
  }
  requestOptions(base, times = {}) {
    const typed = require("./desktop-actions").enabled(base);
    times.desktopProtocol = !this.wrapped ? "raw" : typed ? "typed" : "legacy";
    const options = {
      ...base,
      ...(this.wrapped &&
        typed &&
        !base.inkOnly &&
        !base.localOnly &&
        base.tool_choice !== "none" && {
          instructions:
            (base.instructions || "") +
            "\n" +
            require("./desktop-actions").instructions,
        }),
      ...((times.taskId || times.cache) && {
        prompt_cache_key: this.cacheKey,
      }),
      tools: [
        ...(base.allowReadPassage
          ? [{ type: "function", ...require("../read-passage-tool").tool }]
          : []),
        ...(!base.inkOnly && !base.localOnly
          ? [
              this.wrapped
                ? {
                    type: "function",
                    ...(typed
                      ? require("./desktop-actions").tool
                      : legacyDesktopFunction),
                  }
                : this.grammar
                  ? tool
                  : { ...tool, format: { type: "text" } },
            ]
          : []),
        ...(base.allowMedia
          ? [{ type: "function", ...require("../media-context-tool").tool }]
          : []),
        ...(base.allowObservation
          ? [{ type: "function", ...require("../scene-watch-tool").tool }]
          : []),
        ...(base.allowLocate
          ? [{ type: "function", ...require("../visual-hint-tool").tool }]
          : []),
        ...(base.allowInk
          ? [{ type: "function", ...require("../screen-ink-tool").tool }]
          : []),
        ...(base.allowQuestions &&
        (!base.inkOnly || base.allowLocate || base.allowObservation) &&
        !base.localOnly
          ? [{ type: "function", ...questions.tool, strict: true }]
          : []),
        ...(base.allowAssistant && !base.inkOnly
          ? [{ type: "function", ...assistantFunction }]
          : []),
        ...(base.allowTaskMaterials || base.allowTaskTools
          ? [
              "task-material-tool",
              ...(base.allowTaskTools
                ? [
                    "await-user-action-tool",
                    "task-data-tool",
                    "task-files-tool",
                  ]
                : []),
            ].map((name) => ({
              type: "function",
              ...require("../" + name).tool,
            }))
          : []),
      ],
    };
    delete options.allowQuestions;
    delete options.allowAssistant;
    delete options.allowReadPassage;
    delete options.allowTaskTools;
    delete options.allowTaskMaterials;
    delete options.allowLocate;
    delete options.allowObservation;
    delete options.allowMedia;
    delete options.allowInk;
    delete options.inkOnly;
    delete options.localOnly;
    delete options.desktopProtocol;
    if (base.tool_choice === "none") {
      delete options.tools;
      delete options.parallel_tool_calls;
    }
    return options;
  }
  // Warm the Responses prompt cache with the exact instructions, tools and
  // checkpoint preface the next task will send, capped to a single output
  // token. It never advances the interactive response chain.
  async prefill(base, checkpoint, signal, times = {}) {
    const start = performance.now();
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(require("../model-timeouts").requestMs()),
    ]);
    const options = this.requestOptions(base, { cache: true });
    const body = {
      ...options,
      input: checkpoint(),
      max_output_tokens: 16,
    };
    if (!this.http) {
      try {
        await this.connect(timeout);
        timeout.throwIfAborted();
        times.connect = performance.now() - start;
        times.transport = "WS";
        const result = await this.exchange(body, timeout, times, () => {});
        times.network = times.response = performance.now() - start;
        return { status: result?.status, usage: result?.usage };
      } catch (error) {
        if (error?.code === "incomplete") {
          times.network = times.response = performance.now() - start;
          return {
            status: "incomplete",
            usage: error.response?.usage,
          };
        }
        signal.throwIfAborted();
      }
    }
    times.transport = "HTTPS";
    const payload = JSON.stringify({ ...body, stream: false });
    times.bytes = Buffer.byteLength(payload);
    const json = await this.post(
      { ...body, stream: false },
      timeout,
      times,
      "prefill",
    );
    times.network = times.response = performance.now() - start;
    return { status: json?.status, usage: json?.usage };
  }
  async send(base, input, checkpoint, signal, times, status, stream, hooks) {
    const start = performance.now();
    const timeout = AbortSignal.any([
      signal,
      AbortSignal.timeout(require("../model-timeouts").requestMs()),
    ]);
    for (let i = 0; i < 4; i++) {
      timeout.throwIfAborted();
      times.attempts = (times.attempts || 0) + 1;
      const options = this.requestOptions(base, times);
      try {
        let result;
        if (!this.http) {
          await this.connect(timeout);
          timeout.throwIfAborted();
          times.connect = performance.now() - start;
          times.transport = "WS";
          // Only a matching next tool result on the same task/configuration
          // can extend this response. Old screenshots are never saved for comparison.
          const signature = JSON.stringify([
            options,
            times.taskId,
            times.revision,
            times.displayRevision,
            times.screen,
          ]);
          const valid =
            this.previous &&
            this.chain?.signature === signature &&
            input.length &&
            (!times.taskId ||
              (this.chain.call && this.chain.call === input[0]?.call_id));
          times.chain = valid
            ? "delta"
            : this.previous
              ? "changed"
              : (times.chain ?? "checkpoint");
          const batch = valid
            ? { previous_response_id: this.previous, input }
            : { input: checkpoint() };
          result = await this.exchange(
            { ...options, ...batch },
            timeout,
            times,
            status,
            stream,
            hooks,
          );
          timeout.throwIfAborted();
          this.previous = result.id;
          this.chain = {
            signature,
            call: result.output?.find((o) => o.call_id)?.call_id,
          };
        } else {
          times.transport = "HTTPS";
          times.chain = "http";
          const body = { ...options, input: checkpoint() };
          times.bytes = Buffer.byteLength(JSON.stringify(body));
          const json = await this.post(body, timeout, times);
          result = json;
          this.http = false;
        }
        if (result?.status === "incomplete")
          throw rejected("incomplete", result.incomplete_details?.reason);
        times.response = performance.now() - start;
        return result;
      } catch (e) {
        signal.throwIfAborted();
        this.close();
        if (stream?.started) throw e;
        timeout.throwIfAborted();
        if (
          !this.wrapped &&
          (e.code === "incomplete" || /tools.*type/.test(e.param)) &&
          e.param !== "content_filter"
        ) {
          this.wrapped = true;
          this.grammar = false;
          continue;
        }
        if (
          this.grammar &&
          (/tools.*format|grammar/.test(e.param) ||
            e.code === "invalid_grammar")
        ) {
          this.grammar = false;
          continue;
        }
        if (
          e.code === "previous_response_not_found" ||
          e.param === "previous_response_id"
        ) {
          times.chain = "expired";
          continue;
        }
        if (
          this.http ||
          (e.code &&
            !["ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "ECONNREFUSED"].includes(
              e.code,
            ))
        )
          throw e;
        // A fallback should not inherit a stale response or websocket.
        this.http = true;
      }
    }
    throw Error("OpenAI connection unavailable.");
  }
}
module.exports = { Transport };
