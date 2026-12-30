// Shared HTTP and OpenAI-compatible chat-completions requests.
//
// Model calls share one request boundary so latency work is not repeated per
// feature: parameters come from named profiles, timeout and cancellation
// handling are consistent, streaming responses use the same decoder, and every
// call reports headers, first-token and total timing.
const reasoning = require("./pilot/reasoning");
const { readMessage } = require("./chat-stream");
const { describeNetworkError } = require("./network");
const observation = require("./runtime-diagnostics");
const { responseErrorFields, safeRequestId } = require("./model-error");
const { modelScheduler, modelPriority } = require("./harness/scheduler");
const { abortable } = require("./visual-lanes");
const { usageMetrics } = require("./model-usage");
const requests = new WeakMap();
const leases = new WeakMap();
const failures = new WeakMap();
let requestSequence = 0;
const requestState = (error, signal) =>
  error?.name === "TimeoutError" || signal?.reason?.name === "TimeoutError"
    ? "failed"
    : error?.name === "AbortError" || signal?.aborted
      ? "cancelled"
      : "failed";
function finishRequest(response, error, value) {
  requests
    .get(response)
    ?.payload(
      error ? requestState(error) : "completed",
      error ? { error: error.diagnosticDetail } : value,
    );
  requests
    .get(response)
    ?.report(
      error ? requestState(error) : "completed",
      error ? require("./diagnostics").errorFields(error) : {},
    );
  requests.delete(response);
  releaseRequest(response);
}
function releaseRequest(response) {
  leases.get(response)?.release();
  leases.delete(response);
}
function requestSummary(url, body, profile) {
  let endpointFamily = "other";
  let apiPath = "other";
  try {
    const endpoint = new URL(url);
    const host = endpoint.hostname;
    apiPath = endpoint.pathname.endsWith("/chat/completions")
      ? "chat-completions"
      : endpoint.pathname.endsWith("/responses")
        ? "responses"
        : "other";
    if (host === "dashscope.aliyuncs.com") endpointFamily = "qwen-beijing";
    else if (
      [
        "dashscope-intl.aliyuncs.com",
        "dashscope-us.aliyuncs.com",
        "maas.qwencloudapi.com",
      ].includes(host)
    )
      endpointFamily = "qwen-overseas";
    else if (host === "api.deepseek.com") endpointFamily = "deepseek";
    else if (host === "api.openai.com") endpointFamily = "openai";
    else if (host === "inference-jdaip-inner-cn-north-1.jdcloud.com")
      endpointFamily = "jdcloud-internal";
    else if (host === "inference-jdaip-cn-north-1.jdcloud.com")
      endpointFamily = "jdcloud-public";
  } catch {}
  let imageCount = 0;
  const messages = body?.messages ?? body?.input;
  for (const message of Array.isArray(messages) ? messages : []) {
    if (!Array.isArray(message?.content)) continue;
    imageCount += message.content.filter(
      (p) => p?.type === "image_url" || p?.type === "input_image",
    ).length;
  }
  return {
    endpointFamily,
    httpMethod: "POST",
    apiPath,
    modelName: body?.model,
    requestProfile: profile,
    streamed: body?.stream === true,
    messageCount: Array.isArray(messages) ? messages.length : undefined,
    imageCount,
    toolCount: body?.tools?.length || 0,
    maxTokens:
      body?.max_tokens ??
      body?.max_completion_tokens ??
      body?.max_output_tokens,
    thinking:
      body?.chat_template_kwargs?.enable_thinking ??
      body?.enable_thinking ??
      (body?.thinking?.type ? body.thinking.type === "enabled" : undefined),
    reasoningMode:
      body?.chat_template_kwargs?.reasoning_effort ?? body?.reasoning_effort,
    responseFormat: body?.response_format?.type,
    includeUsage: body?.stream_options?.include_usage === true,
  };
}
function beginRequest(url, body, profile, started, headers, timeoutMs) {
  if (!observation.enabled()) return null;
  const base = {
    ...require("./interaction-trace").current(),
    traceId: ++requestSequence,
    stage: "model",
    ...requestSummary(url, body, profile),
    requestStage: "queue",
    ...(timeoutMs > 0 && { timeoutMs }),
  };
  let finished = false;
  const details = observation.detailsEnabled();
  const secrets = details
    ? require("./model-payload").headerSecrets(headers)
    : [];
  const payload = (state, value, kind = "response") => {
    if (finished || !details || !observation.detailsEnabled()) return;
    try {
      const snapshot = require("./model-payload").sanitizePayload(
        value,
        kind,
        secrets,
      );
      if (snapshot)
        observation.record("model-payload", {
          ...base,
          state,
          [kind === "request" ? "requestBody" : "responseBody"]: snapshot,
        });
    } catch {} // Diagnostics can never fail or delay a request with a retry.
  };
  const report = (state, values = {}) => {
    if (finished) return;
    if (["completed", "failed", "cancelled"].includes(state)) finished = true;
    observation.record("model-request", {
      ...base,
      state,
      durationMs: Math.round(performance.now() - started),
      ...values,
    });
  };
  report("started");
  return { report, base, payload, details };
}

function unknownProfile(profile) {
  throw Error("Unknown model request profile: " + String(profile || ""));
}

function isModernModel(id) {
  return /^(openai\/)?(gpt-[56]|o[134])/.test(String(id || ""));
}

// Request-body fields for one completion.
//   "task" — the configured task model with its reasoning level and budget.
//   "fast" — latency first: thinking off where supported, deterministic and
//            capped output for short auxiliary calls (captions, classification,
//            quick spoken answers).
//   "prefill" — same prompt prefix as a task request, capped to one output
//               token so an idle screen can warm provider-side prefix caching.
//   "deliberate" — bounded background reasoning, leaving task settings intact.
function completionOptions(route, profile = "task") {
  const host = route?.host || "compatible";
  const model = String(route?.model || "");
  const modern = isModernModel(model);
  if (profile === "deliberate") {
    const rule = reasoning.describe(host, model);
    // Use the adapter's supported levels, not a new provider-specific body.
    // Unknown models get structured analysis without invented thinking flags.
    const known =
      reasoning.hasProbe(route) ||
      ["direct", "qwen"].includes(host) ||
      modern ||
      ["deepseek", "qwen", "qwen38", "inkling"].includes(rule.format);
    const effort = known
      ? rule.levels.includes("low")
        ? "low"
        : rule.levels[0]
      : null;
    return {
      ...(effort ? reasoning.fields({ ...route, host, model, effort }) : {}),
      [modern ? "max_completion_tokens" : "max_tokens"]: 4096,
    };
  }
  if (profile === "fast") {
    const rule = reasoning.describe(host, model);
    const effort = reasoning.allowed(rule, "none")
      ? "none"
      : rule.levels.length
        ? rule.levels[0]
        : null;
    return {
      ...(effort ? reasoning.fields({ ...route, host, model, effort }) : {}),
      temperature: 0,
      [modern ? "max_completion_tokens" : "max_tokens"]: 512,
    };
  }
  if (!["task", "prefill"].includes(profile)) unknownProfile(profile);
  const effort = reasoning.choice(host, model, route?.effort);
  const limit = ["max", "xhigh", "high"].includes(effort)
    ? 16384
    : effort === "medium"
      ? 8192
      : modern || !["none", "auto"].includes(effort)
        ? 4096
        : 2048;
  return {
    ...reasoning.fields({ ...route, host, model, effort }),
    [modern ? "max_completion_tokens" : "max_tokens"]:
      profile === "prefill" ? 1 : limit,
  };
}

function chatEndpoint(route) {
  return String(route.base || "").replace(/\/+$/, "") + "/chat/completions";
}

function chatHeaders(route, extra = {}) {
  return {
    ...(route?.key && route?.host !== "ollama"
      ? { Authorization: "Bearer " + route.key }
      : {}),
    ...extra,
  };
}

// POST one JSON request. The caller keeps the response so it can inspect
// protocol-level retries (for example a gateway rejecting tools) or use a
// different response decoder such as the Responses API.
async function startRequest({
  url,
  headers = {},
  body,
  signal,
  timeoutMs = require("./model-timeouts").requestMs(),
  request = fetch,
  diagnosticBody = body,
  diagnosticProfile = "task",
  scheduling = {},
  scheduler = modelScheduler,
}) {
  const deadline = timeoutMs ? AbortSignal.timeout(timeoutMs) : null;
  let limit =
    deadline && signal
      ? AbortSignal.any([signal, deadline])
      : deadline || signal;
  limit?.throwIfAborted?.();
  const started = performance.now();
  const trace = beginRequest(
    url,
    diagnosticBody,
    diagnosticProfile,
    started,
    headers,
    timeoutMs,
  );
  if (trace)
    trace.abortSource = () =>
      limit?.aborted
        ? deadline?.aborted && limit.reason === deadline.reason
          ? "request-deadline"
          : signal?.aborted && limit.reason === signal.reason
            ? "caller"
            : "scheduler"
        : undefined;
  let response;
  let lease;
  try {
    lease = await scheduler.acquire({
      ...scheduling,
      priority: scheduling.priority ?? modelPriority(diagnosticProfile),
      resource: new URL(url).origin,
      signal: limit,
    });
    limit = lease.signal;
    limit.throwIfAborted();
    if (trace) {
      trace.base.requestStage = "headers";
      trace.timing = { queue: Math.round(lease.queueMs) };
    }
    // A noncooperative adapter must not hold the caller or publish its late
    // response after cancellation. Native fetch also receives the same signal.
    response = await abortable(
      Promise.resolve()
        .then(() => {
          limit.throwIfAborted();
          trace?.payload("request", diagnosticBody, "request");
          return request(url, {
            method: "POST",
            redirect: "error",
            signal: limit,
            headers: { "Content-Type": "application/json", ...headers },
            body: typeof body === "string" ? body : JSON.stringify(body),
          });
        })
        .then((value) => {
          if (limit.aborted) {
            void value?.body?.cancel?.().catch?.(() => {});
            limit.throwIfAborted();
          }
          return value;
        }),
      limit,
    );
  } catch (error) {
    lease?.release();
    trace?.payload(requestState(error, limit), {
      error: require("./diagnostics").errorFields(error),
    });
    trace?.report(requestState(error, limit), {
      ...require("./diagnostics").errorFields(error),
      abortSource: trace?.abortSource(),
      timing: {
        ...trace?.timing,
        ...(!lease && { queue: Math.round(performance.now() - started) }),
        total: Math.round(performance.now() - started),
      },
    });
    throw describeNetworkError(url, error);
  }
  leases.set(response, lease);

  const headersMs = performance.now() - started;
  if (trace) {
    trace.timing = {
      headers: Math.round(headersMs),
      queue: Math.round(lease.queueMs),
    };
    trace.base.httpStatus = response.status;
    const id = safeRequestId(
      response.headers?.get?.("x-request-id") ||
        response.headers?.get?.("x-dashscope-request-id"),
    );
    if (id) trace.base.requestId = id;
    trace.report("headers", {
      timing: {
        headers: Math.round(headersMs),
        queue: Math.round(lease.queueMs),
      },
    });
    trace.base.requestStage = "body";
    if (response.ok) requests.set(response, trace);
  }
  if (!response.ok) {
    try {
      const detail = await responseErrorFields(
        response,
        limit,
        trace?.details ? (value) => trace.payload("failed", value) : undefined,
      );
      failures.set(response, detail);
      trace?.report("failed", { reason: "http", ...detail });
    } finally {
      releaseRequest(response);
    }
  }
  return {
    response,
    signal: limit,
    started,
    headersMs,
    queueMs: lease.queueMs,
  };
}

// Read a chat response (SSE or JSON) through the shared stream parser and
// record when the first streamed token arrived.
async function readChat({
  response,
  signal,
  started,
  headersMs,
  onText,
  onToolDelta,
  onUsage,
  onBytes,
  reader = readMessage,
  label = "the model",
}) {
  let usage;
  let firstTokenMs;
  let firstByteMs;
  let partialText, partialTool;
  const detailed = requests.get(response)?.details === true;
  const mark = (modelStreamPhase) => {
    if (firstTokenMs !== undefined) return;
    firstTokenMs = performance.now() - started;
    requests.get(response)?.report("streaming", {
      modelStreamPhase,
      timing: { firstToken: Math.round(firstTokenMs) },
    });
  };
  const message = await abortable(
    reader(
      response,
      signal,
      (text) => {
        signal?.throwIfAborted();
        if (text?.trim()) mark("text");
        if (detailed) partialText = text;
        onText?.(text);
      },
      label,
      onUsage
        ? (value) => {
            signal?.throwIfAborted();
            usage = value;
            onUsage(value);
          }
        : undefined,
      (call) => {
        signal?.throwIfAborted();
        // A tool header/ID is not an action. Measure the first substantive
        // arguments even with diagnostics and user callbacks disabled.
        if (call.function?.arguments?.trim()) mark("tool");
        if (detailed) partialTool = call;
        onToolDelta?.(call);
      },
      undefined,
      () => {
        onBytes?.();
        if (firstByteMs !== undefined) return;
        firstByteMs = performance.now() - started;
        requests.get(response)?.report("streaming", {
          modelStreamPhase: "bytes",
          timing: { firstByte: Math.round(firstByteMs) },
        });
      },
      // Passive accounting never waits for an optional usage-only SSE tail.
      // Callers that reserve tokens can still explicitly opt into onUsage.
      (value) => {
        if (value) usage = value;
      },
    ),
    signal,
  )
    .then((value) => {
      signal?.throwIfAborted?.();
      return value;
    })
    .catch((error) => {
      requests.get(response)?.payload(requestState(error, signal), {
        partial: true,
        ...(partialText && { content: partialText }),
        ...(partialTool && { tool_calls: [partialTool] }),
        error:
          error.diagnosticDetail || require("./diagnostics").errorFields(error),
      });
      requests.get(response)?.report(requestState(error, signal), {
        ...require("./diagnostics").errorFields(error),
        abortSource: requests.get(response)?.abortSource?.(),
        usage: usageMetrics(usage),
        ...(firstTokenMs !== undefined && {
          firstTokenMs: Math.round(firstTokenMs),
        }),
        timing: {
          ...requests.get(response)?.timing,
          total: Math.round(performance.now() - started),
          ...(firstTokenMs !== undefined && {
            firstToken: Math.round(firstTokenMs),
          }),
          ...(firstByteMs !== undefined && {
            firstByte: Math.round(firstByteMs),
          }),
        },
      });
      requests.delete(response);
      releaseRequest(response);
      throw error;
    });
  const total = performance.now() - started;
  requests.get(response)?.payload("completed", message);
  requests.get(response)?.report("completed", {
    usage: usageMetrics(usage),
    timing: {
      ...requests.get(response)?.timing,
      total: Math.round(total),
      ...(firstTokenMs !== undefined && {
        firstToken: Math.round(firstTokenMs),
      }),
      ...(firstByteMs !== undefined && {
        firstByte: Math.round(firstByteMs),
      }),
    },
  });
  requests.delete(response);
  releaseRequest(response);
  const headers = headersMs ?? 0;
  return {
    message,
    usage,
    usageMetrics: usageMetrics(usage),
    timing: {
      headersMs: Math.round(headers),
      bodyMs: Math.round(Math.max(0, total - headers)),
      ...(firstTokenMs === undefined
        ? {}
        : { firstTokenMs: Math.round(firstTokenMs) }),
      ...(firstByteMs === undefined
        ? {}
        : { firstByteMs: Math.round(firstByteMs) }),
      totalMs: Math.round(total),
    },
  };
}

// Complete one OpenAI-compatible chat call for a route.
async function chatCompletions(
  route,
  {
    messages,
    profile = "task",
    signal,
    timeoutMs = require("./model-timeouts").requestMs(),
    request = fetch,
    headers,
    stream = route?.host !== "ollama",
    onText,
    onToolDelta,
    onUsage,
    label = "the model",
    errorFor,
    scheduling,
    scheduler,
    ...extra
  },
) {
  if (!route?.base || !route?.model)
    throw Error("Choose a model for this request.");
  const body = {
    model: route.model,
    stream,
    messages,
    ...completionOptions(route, profile),
    ...extra,
  };
  const inkling = require("./inkling");
  const inklingAuxiliary =
    inkling.matches(route) && inkling.configureAuxiliary(body, profile);
  const opened = await startRequest({
    url: chatEndpoint(route),
    headers: chatHeaders(route, headers),
    body,
    signal,
    timeoutMs,
    request,
    diagnosticProfile: profile,
    scheduling,
    scheduler,
  });
  if (!opened.response.ok)
    throw httpError(
      opened.response,
      errorFor
        ? errorFor(opened.response.status, opened.response)
        : Error(
            (label === "the model" ? "The model" : label) +
              " returned " +
              opened.response.status +
              ".",
          ),
    );
  return readChat({
    response: opened.response,
    // Eye/review/grounding requests must use the same provider stream contract
    // as the foreground planner. This adapter only normalizes known empty
    // tail markers; truncated or malformed content remains an error.
    ...(require("./inkling").matches(route) && {
      reader: require("./inkling").read,
    }),
    signal: opened.signal,
    started: opened.started,
    headersMs: opened.headersMs,
    onText,
    onToolDelta,
    // This gateway supplies reasoning usage in its final SSE event. Use the
    // same bounded tail accounting as its planner; never add another request
    // or accept a partial JSON answer to recover from an output limit.
    onUsage: onUsage || (inklingAuxiliary ? () => {} : undefined),
    label,
  });
}

function httpError(response, error) {
  const { providerCode, requestId } = failures.get(response) || {};
  error.status = response.status;
  if (providerCode) {
    error.code = providerCode;
    error.message += " Code: " + providerCode + ".";
    if (["Arrearage", "insufficient_quota"].includes(providerCode))
      error.message += " Check billing/quota in the provider console.";
  }
  if (requestId) {
    error.requestId = requestId;
    error.message += " Request: " + requestId + ".";
  }
  return error;
}

module.exports = {
  httpError,
  isModernModel,
  completionOptions,
  chatEndpoint,
  chatHeaders,
  startRequest,
  readChat,
  chatCompletions,
  finishRequest,
};
