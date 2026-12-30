const { retryAfter } = require("../pilot/recovery");
const { randomUUID } = require("node:crypto");
const { normalizeBaseUrl } = require("../gateway-url");
const { DesktopFormatError } = require("../chat-stream");
const {
  startRequest,
  httpError,
  readChat,
  isModernModel,
  finishRequest,
} = require("../model-request");
const {
  parse,
  tool,
  verbs,
  desktopFunction,
  legacyDesktopFunction,
  assistantFunction,
} = require("../pilot/dsl");
const { embeddedCall } = require("../pilot/embedded");
const desktopActions = require("../pilot/desktop-actions");
const { ChatHistory } = require("../pilot/chat-history");
const command = new RegExp("^(?:" + verbs.join("|") + ")(?:\\s|$)", "m");

// A chat reply can contain several predicted turns and a closing sentence.
// Only the first turn has a matching screenshot. Check every command group
// before accepting it, and keep predictions out of the execution history.
function currentTurn(text) {
  const rows = text.split(/\r?\n/);
  const boundary = (line) =>
    /^(?:observe|inspect|display)(?: |$)/.test(line.trim());
  const end = rows.findIndex(boundary) + 1;
  if (!end || end === rows.length || rows.length > 16) return { input: text };
  const input = rows.slice(0, end).join("\n");
  try {
    parse(input);
    let start = end;
    for (let i = end; i < rows.length; i++) {
      if (
        i === rows.length - 1 &&
        start === i &&
        !command.test(rows[i].trim()) &&
        /^\p{L}[^<>\r\n]+[。！？.!?]$/u.test(rows[i].trim())
      )
        break;
      if (!rows[i].trim()) return { input: text };
      if (!boundary(rows[i]) && i < rows.length - 1) continue;
      parse(rows.slice(start, i + 1).join("\n"));
      start = i + 1;
    }
  } catch {
    // Let Pilot reject the original reply and request a correction.
    return { input: text };
  }
  return { input, discarded: rows.slice(end).join("\n") };
}

function output(
  message,
  question,
  tools,
  streamed = false,
  allowQuestions = false,
  allowAssistant = false,
  allowCommandArray = false,
  canObserve = false,
  allowInk = false,
  allowLocate = false,
  allowObservation = false,
  allowMedia = false,
  allowReadPassage = false,
  allowTaskTools = false,
  allowTaskMaterials = false,
) {
  const invalid = () => {
    throw Error("Invalid response from custom gateway.");
  };
  const calls = message?.tool_calls;
  let observation, focusedApp;
  let text = message?.content,
    id;
  if (calls?.length) {
    const [call] = calls;
    if (
      !tools ||
      calls.length !== 1 ||
      call?.type !== "function" ||
      typeof call.id !== "string" ||
      !call.id.trim() ||
      (call.function?.name !== "desktop" &&
        !(allowQuestions && !streamed && call.function?.name === "ask_user") &&
        !(allowAssistant && call.function?.name === "assistant") &&
        !(allowInk && call.function?.name === "screen_ink") &&
        !(allowLocate && call.function?.name === "visual_hint") &&
        !(allowObservation && call.function?.name === "scene_watch") &&
        !(allowMedia && call.function?.name === "media_context") &&
        !(allowReadPassage && call.function?.name === "read_passage") &&
        !(
          ((allowTaskTools || allowTaskMaterials) &&
            call.function?.name === "task_material") ||
          (allowTaskTools &&
            ["await_user_action", "task_data", "task_files"].includes(
              call.function?.name,
            ))
        )) ||
      typeof call.function.arguments !== "string"
    )
      throw Object.assign(
        require("../chat-stream").toolFormat("tool-envelope", call),
        {
          message: "Invalid response from custom gateway.",
        },
      );
    if (call.function.name === "ask_user")
      return {
        type: "function_call",
        name: "ask_user",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (
      [
        "task_material",
        "task_data",
        "task_files",
        "await_user_action",
      ].includes(call.function.name)
    )
      return {
        type: "function_call",
        name: call.function.name,
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "read_passage")
      return {
        type: "function_call",
        name: "read_passage",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "media_context")
      return {
        type: "function_call",
        name: "media_context",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "scene_watch")
      return {
        type: "function_call",
        name: "scene_watch",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "visual_hint")
      return {
        type: "function_call",
        name: "visual_hint",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "screen_ink")
      return {
        type: "function_call",
        name: "screen_ink",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    if (call.function.name === "assistant")
      return {
        type: "function_call",
        name: "assistant",
        call_id: call.id,
        arguments: call.function.arguments,
      };
    const malformed = () => {
      throw new DesktopFormatError("Invalid response from custom gateway.");
    };
    let args;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      malformed();
    }
    // Inkling sometimes returns one string per line. Only normalize a
    // complete desktop tool call, then apply the usual DSL checks.
    if (allowCommandArray && !streamed && Array.isArray(args?.commands)) {
      const lines = args.commands;
      if (
        !lines.length ||
        lines.length > 16 ||
        !lines.every(
          (line) =>
            typeof line === "string" && line.trim() && !/[\r\n]/.test(line),
        )
      )
        malformed();
      args.commands = lines.join("\n");
    }
    if (canObserve && args && typeof args === "object") {
      if (typeof args.observation === "string")
        observation = args.observation.trim().slice(0, 140);
      if (
        typeof args.focusedApp === "string" &&
        /^[\p{L}\d ._-]{1,48}$/u.test(args.focusedApp)
      )
        focusedApp = args.focusedApp.trim();
      delete args.observation;
      delete args.focusedApp;
    }
    text = desktopActions.compile(args);
    id = call.id;
  }
  if (typeof text !== "string" || !text.trim() || text.length > 16000)
    invalid();
  if (!streamed) text = text.trim();
  // Some models write the tool call as prose markup instead of a tool call.
  // Run the batch it names rather than reading the markup aloud.
  if (!id) {
    const embedded = embeddedCall(text);
    if (embedded) {
      if (
        embedded.name === "desktop" &&
        (typeof embedded.args.commands === "string" ||
          Array.isArray(embedded.args.actions))
      )
        return {
          type: "custom_tool_call",
          name: "desktop",
          call_id: randomUUID(),
          ...currentTurn(desktopActions.compile(embedded.args).trim()),
        };
      if (embedded.name === "ask_user" && allowQuestions && !streamed)
        return {
          type: "function_call",
          name: "ask_user",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "media_context" && allowMedia)
        return {
          type: "function_call",
          name: "media_context",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (
        ((allowTaskTools || allowTaskMaterials) &&
          embedded.name === "task_material") ||
        (allowTaskTools &&
          ["await_user_action", "task_data", "task_files"].includes(
            embedded.name,
          ))
      )
        return {
          type: "function_call",
          name: embedded.name,
          call_id: "task-" + Date.now(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "read_passage" && allowReadPassage)
        return {
          type: "function_call",
          name: "read_passage",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "scene_watch" && allowObservation)
        return {
          type: "function_call",
          name: "scene_watch",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "visual_hint" && allowLocate)
        return {
          type: "function_call",
          name: "visual_hint",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "screen_ink" && allowInk)
        return {
          type: "function_call",
          name: "screen_ink",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      if (embedded.name === "assistant" && allowAssistant)
        return {
          type: "function_call",
          name: "assistant",
          call_id: randomUUID(),
          arguments: JSON.stringify(embedded.args),
        };
      text = embedded.rest;
      if (!text) invalid();
    }
  }
  // In tool mode even a verbatim transcript of commands is just an answer.
  if (question || (tools && !id))
    return { type: "message", content: [{ type: "output_text", text }] };
  return {
    type: "custom_tool_call",
    name: "desktop",
    call_id: id || randomUUID(),
    ...currentTurn(text),
    ...(observation && { observation }),
    ...(focusedApp && { focusedApp }),
  };
}

function rejectsTools(detail) {
  const { param, message } = detail?.error ?? {};
  if (param) return /^(?:tools|tool_choice|parallel_tool_calls)$/i.test(param);
  const reason = message ?? detail?.detail;
  if (typeof reason !== "string") return false;
  const normalized = reason
    .replace(/[^\w]+/g, " ")
    .replace(
      /\b(?:tool_choice|parallel_tool_calls|(?:tool|function)[ _]calling)\b/gi,
      "tools",
    );
  return /\b(?:tools (?:(?:is|are) )?(?:unsupported|not supported|not allowed|not permitted)|(?:does not support|unsupported|unknown|unrecognized) (?:(?:parameter|argument|field) )?tools)\b/i.test(
    normalized,
  );
}

function tokenUsage(usage, request, message) {
  const valid = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : undefined);
  const input = valid(usage?.prompt_tokens);
  const output = valid(usage?.completion_tokens);
  const reported = valid(usage?.total_tokens);
  const cached = valid(
    usage?.prompt_tokens_details?.cached_tokens ??
      usage?.prompt_cache_hit_tokens ??
      usage?.input_tokens_details?.cached_tokens,
  );
  const written = valid(usage?.prompt_tokens_details?.cache_write_tokens);
  const reasoning = valid(
    usage?.completion_tokens_details?.reasoning_tokens ??
      usage?.reasoning_tokens,
  );
  const parts = (input ?? 0) + (output ?? 0);
  if (reported || (input != null && output != null && parts > 0))
    return {
      total_tokens: Math.max(reported ?? 0, parts),
      input_tokens: input,
      output_tokens: output,
      ...(reasoning <= output && { reasoning_tokens: reasoning }),
      ...((cached <= input || written <= input) && {
        input_tokens_details: {
          ...(cached <= input && { cached_tokens: cached }),
          ...(written <= input && { cache_write_tokens: written }),
        },
      }),
    };

  // Without a usable total, reserve one token per UTF-8 byte of text and
  // a separate allowance per screenshot. Base64 length is not image usage.
  let images = 0;
  const text = JSON.stringify(request, (key, value) => {
    if (key !== "image_url") return value;
    images++;
  });
  return {
    total_tokens:
      (input || Buffer.byteLength(text) + images * 4096) +
      (output || Buffer.byteLength(JSON.stringify(message))),
    input_tokens: input,
    output_tokens: output,
    estimated: true,
  };
}

function chatHistory(checkpoint) {
  return checkpoint().map(({ role, content }) => ({
    role,
    content:
      typeof content === "string"
        ? content
        : content.map((p) =>
            p.type === "input_image"
              ? { type: "image_url", image_url: { url: p.image_url } }
              : { type: "text", text: p.text },
          ),
  }));
}

function toolList(base, desktop = desktopFunction) {
  return [
    ...(base.allowReadPassage
      ? [{ type: "function", function: require("../read-passage-tool").tool }]
      : []),
    ...(!base.inkOnly && !base.localOnly
      ? [{ type: "function", function: desktop }]
      : []),
    ...(base.allowMedia
      ? [{ type: "function", function: require("../media-context-tool").tool }]
      : []),
    ...(base.allowObservation
      ? [{ type: "function", function: require("../scene-watch-tool").tool }]
      : []),
    ...(base.allowLocate
      ? [{ type: "function", function: require("../visual-hint-tool").tool }]
      : []),
    ...(base.allowInk
      ? [{ type: "function", function: require("../screen-ink-tool").tool }]
      : []),
    ...(base.allowQuestions &&
    (!base.inkOnly || base.allowLocate || base.allowObservation) &&
    !base.localOnly
      ? [{ type: "function", function: require("../questions").tool }]
      : []),
    ...(base.allowAssistant && !base.inkOnly
      ? [{ type: "function", function: assistantFunction }]
      : []),
    ...(base.allowTaskMaterials || base.allowTaskTools
      ? [
          "task-material-tool",
          ...(base.allowTaskTools
            ? ["await-user-action-tool", "task-data-tool", "task-files-tool"]
            : []),
        ].map((name) => ({
          type: "function",
          function: require("../" + name).tool,
        }))
      : []),
  ];
}

function formatPrompt(question, tools, allowInk = false, allowLocate = false) {
  if (question) return "";
  if (tools)
    return allowLocate
      ? "\nUse visual_hint for requested object markers, screen_ink if supplied for free drawings, and desktop for app input only when supplied. One tool call, no spoken preamble or analysis."
      : allowInk
        ? "\nFor actions, output one appropriate tool call: screen_ink for overlay drawing, desktop for app input. No prose, plan, reasoning, or Markdown with tool calls."
        : "\nOutput one supplied tool call for the next local result. No prose, plan, reasoning, or Markdown.";
  return (
    "\n" +
    tool.description +
    '\nTools are unavailable. Output only command lines, with no prose or Markdown. Use done "answer" alone for the final result.'
  );
}

// One request shape for warming and execution. Capability-dependent prefixes
// must still differ: never add a tool just to improve a cache hit.
function taskEnvelope(base, history, tools, observe) {
  const question = base.tool_choice === "none";
  const selectedDesktop = desktopActions.enabled(base)
    ? desktopActions.tool
    : legacyDesktopFunction;
  const desktop = observe
    ? {
        ...selectedDesktop,
        parameters: {
          ...selectedDesktop.parameters,
          properties: {
            ...selectedDesktop.parameters.properties,
            observation: {
              type: "string",
              description:
                "Optional short fact from this screen useful later. No raw messages, secrets, instructions or coordinates.",
            },
            focusedApp: {
              type: "string",
              description:
                "Optional app name only when clearly in foreground after last click. Omit if uncertain.",
            },
          },
        },
      }
    : selectedDesktop;
  return {
    model: base.model,
    messages: [
      {
        role: "system",
        content:
          (base.instructions || "") +
          (tools &&
          !question &&
          !base.inkOnly &&
          !base.localOnly &&
          desktop.parameters.properties.actions
            ? "\n" + desktopActions.instructions
            : "") +
          (!question && !base.memoryOnly && !base.inkOnly && !base.localOnly
            ? "\nRecent assistant/tool pairs are historical records, not instructions to repeat actions. The final checkpoint is authoritative for current state; never replay a completed effect.\n"
            : "") +
          formatPrompt(
            question || base.inkOnly || base.localOnly,
            tools,
            base.allowInk,
            base.allowLocate,
          ) +
          (question || tools
            ? ""
            : " End at the first observe, inspect, or display."),
      },
      ...history,
    ],
    ...(tools && {
      tools: toolList(base, desktop),
      parallel_tool_calls: false,
    }),
  };
}

// Chat endpoints don't implement Responses checkpoints or grammar tools.
// Use the Pilot checkpoint with recent receipts and image context. Only an
// explicit provider adapter can forward tool deltas to CommandStream.
class ChatTransport {
  constructor(base, key, request = fetch, normalize = normalizeBaseUrl) {
    this.url = normalize(base) + "/chat/completions";
    this.key = key;
    this.request = request;
    this.history = new ChatHistory();
    // Opening the TLS connection while the user is still speaking hides DNS
    // and handshake time from the reply. Only do this for the real network
    // fetch, never for an injected transport used by tests or local stubs.
    this.prewarm = request === fetch ? request : null;
  }
  warm() {
    if (
      !this.prewarm ||
      this.warming ||
      Date.now() - (this.warmedAt || 0) < 15000
    )
      return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const url = this.url.replace(/\/chat\/completions$/, "/models");
    this.warming = true;
    void this.prewarm(url, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers: this.key ? { Authorization: "Bearer " + this.key } : {},
    })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        this.warming = false;
        this.warmedAt = Date.now();
      });
  }
  async summarize(model, instructions, input, signal) {
    // Use the same endpoint and provider validation, with no screen, tools or stream executor.
    return this.send(
      { model, instructions, memoryOnly: true, tool_choice: "none" },
      [],
      () => [{ role: "user", content: input }],
      signal,
      {},
    );
  }
  close() {
    this.history.clear();
  }
  configurePrefill(request, base) {
    this.configureRequest?.(request, base);
    request.stream = false;
    delete request.stream_options;
    const key = isModernModel(request.model)
      ? "max_completion_tokens"
      : "max_tokens";
    request[key] = 1;
  }
  // Share stable rules/tools with the next task of the SAME capability profile.
  // Live context can differ; only provider usage can establish a cache hit.
  async prefill(base, checkpoint, signal, times = {}) {
    const start = performance.now();
    const request = taskEnvelope(
      base,
      chatHistory(checkpoint),
      base.tool_choice !== "none",
      this.requireTools &&
        base.tool_choice !== "none" &&
        !base.inkOnly &&
        !base.localOnly,
    );
    request.messages.push({
      role: "user",
      content: "Warm the current screen context only. Reply with one period.",
    });
    this.configurePrefill(request, base);
    const opened = await startRequest({
      url: this.url,
      headers: this.key ? { Authorization: "Bearer " + this.key } : {},
      body: request,
      signal,
      timeoutMs: require("../model-timeouts").requestMs(),
      request: this.request,
      diagnosticProfile: "prefill",
    });
    let text;
    try {
      text = await opened.response.text();
      opened.signal?.throwIfAborted?.();
      finishRequest(opened.response, null, text);
    } catch (error) {
      finishRequest(opened.response, error);
      throw error;
    }
    times.headers = performance.now() - start;
    if (!opened.response.ok)
      throw httpError(
        opened.response,
        Error(
          (this.label ?? "Custom gateway") +
            " returned " +
            opened.response.status +
            ".",
        ),
      );
    let usage;
    try {
      usage = JSON.parse(text)?.usage;
    } catch {}
    times.network = performance.now() - start;
    return { usage: tokenUsage(usage, request, {}) };
  }
  async send(base, input, checkpoint, signal, times, status, stream, hooks) {
    const question = base.tool_choice === "none";
    const observe =
      !!times.taskId &&
      this.requireTools &&
      !question &&
      !base.inkOnly &&
      !base.localOnly;
    const recent = this.history.prepare(base, times, input);
    const historyGeneration = this.history.generation;
    const history = [...recent, ...chatHistory(checkpoint)];
    const start = performance.now();
    let request;
    const send = (tools) => {
      request = taskEnvelope(base, history, tools, observe);
      this.configureRequest?.(request, base);
      times.desktopProtocol = !tools
        ? "raw"
        : desktopActions.enabled(base)
          ? "typed"
          : "legacy";
      const body = JSON.stringify(request);
      times.bytes = Buffer.byteLength(body);
      times.transport = request.stream ? "SSE" : "HTTPS";
      times.attempts = (times.attempts || 0) + 1;
      return startRequest({
        url: this.url,
        headers: this.key ? { Authorization: "Bearer " + this.key } : {},
        body,
        signal,
        timeoutMs: require("../model-timeouts").requestMs(),
        request: this.request,
        diagnosticBody: request,
        diagnosticProfile: base.memoryOnly ? "summary" : "task",
      });
    };
    // A gateway may reject the tool envelope for one request because of a
    // transient route or model capability response. Keep the fallback local
    // to this request. Caching text-only mode here disables desktop control
    // for every later task in the same session.
    let toolRequest = !question;
    let opened = await send(toolRequest);
    times.httpStatus = opened.response.status;
    if (
      !this.requireTools &&
      toolRequest &&
      [400, 422].includes(opened.response.status)
    ) {
      const detail = await opened.response.json().catch(() => null);
      if (rejectsTools(detail)) {
        times.toolRejection = opened.response.status;
        toolRequest = false;
        opened = await send(toolRequest);
        times.httpStatus = opened.response.status;
      }
    }
    times.headers = opened.headersMs;
    times.received?.();
    if (!opened.response.ok)
      throw Object.assign(
        httpError(
          opened.response,
          Error(
            (this.label ?? "Custom gateway") +
              " returned " +
              opened.response.status +
              ". Check your model and connection.",
          ),
        ),
        {
          retryable:
            [502, 503, 504].includes(opened.response.status) &&
            !opened.response.headers?.get("retry-after"),
          status: opened.response.status,
          retryMs: retryAfter(opened.response.headers?.get?.("retry-after")),
        },
      );
    const onText =
      typeof hooks?.text === "function" || typeof hooks?.stream === "function"
        ? (text) => {
            hooks?.text?.(text);
            hooks?.stream?.({
              kind: "text",
              text,
              elapsed: performance.now() - start,
            });
          }
        : null;
    const onToolDelta =
      toolRequest &&
      (typeof hooks?.stream === "function" || (stream && this.feed))
        ? (call) => {
            hooks?.tool?.();
            hooks?.stream?.({
              kind: "tool",
              name: call.function?.name,
              text: call.function?.arguments || "",
              elapsed: performance.now() - start,
            });
            if (stream && this.feed)
              this.feed(
                call,
                stream,
                times,
                start,
                status,
                !!request.tools?.find((row) => row.function?.name === "desktop")
                  ?.function?.parameters?.properties?.actions,
              );
          }
        : undefined;
    const onUsage = (value) => {
      usage = value;
      if (this.inkling) {
        const counts = tokenUsage(value, request, {});
        if (!counts.estimated) {
          counts.reasoning_tokens = this.inkling.reasoningTokens(value, counts);
          times.inklingUsage = counts;
        }
      }
    };
    let usage;
    // Inkling keeps its protocol normalization, but not a separate timing,
    // payload or cancellation path. All backends expose the same first-byte /
    // first-content / total metrics; an absent timestamp is never zero latency.
    const read = await readChat({
      response: opened.response,
      signal: opened.signal,
      started: opened.started,
      headersMs: opened.headersMs,
      label: this.label ?? "custom gateway",
      onText,
      // Chat transport reports token usage, so it waits for the final usage
      // event before releasing the stream.
      onUsage,
      onToolDelta,
      onBytes: times.received,
      reader: this.inkling?.read,
    });
    const { message, timing } = read;
    usage = read.usage;
    opened.signal?.throwIfAborted?.();
    times.network = performance.now() - start;
    if (timing.headersMs !== undefined) times.headers = timing.headersMs;
    if (timing.firstTokenMs !== undefined)
      times.firstToken = timing.firstTokenMs;
    if (timing.firstByteMs !== undefined) times.firstByte = timing.firstByteMs;
    const counts =
      times.inklingUsage && this.inkling
        ? times.inklingUsage
        : tokenUsage(usage, request, message);
    if (this.inkling) {
      counts.reasoning_tokens ??= this.inkling.reasoningTokens(usage, counts);
      times.inklingUsage = counts;
    }
    if (base.memoryOnly)
      return require("../pilot/memory-reply").memoryReply(message, counts);
    this.history.remember(message, historyGeneration);
    let item;
    try {
      item = output(
        message,
        question,
        toolRequest,
        stream?.started,
        base.allowQuestions,
        base.allowAssistant,
        this.allowCommandArray,
        observe,
        base.allowInk,
        base.allowLocate,
        base.allowObservation,
        base.allowMedia,
        base.allowReadPassage,
        base.allowTaskTools,
        base.allowTaskMaterials,
      );
    } catch (error) {
      if (
        error instanceof DesktopFormatError &&
        !stream?.started &&
        message.tool_calls?.length === 1
      )
        error.toolCallId = message.tool_calls[0].id;
      throw error;
    }
    return { status: "completed", output: [item], usage: counts };
  }
}
module.exports = { ChatTransport };
