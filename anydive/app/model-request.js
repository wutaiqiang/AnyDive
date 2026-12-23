// Shared HTTP and OpenAI-compatible chat-completions requests.
//
// Model calls share one request boundary so latency work is not repeated per
// feature: parameters come from named profiles, timeout and cancellation
// handling are consistent, streaming responses use the same decoder, and every
// call reports headers, first-token and total timing.
const reasoning = require("./pilot/reasoning");
const { readMessage } = require("./chat-stream");
const { describeNetworkError } = require("./network");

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
function completionOptions(route, profile = "task") {
  const host = route?.host || "compatible";
  const model = String(route?.model || "");
  const modern = isModernModel(model);
  if (profile === "fast") {
    const rule = reasoning.describe(host, model);
    const effort = reasoning.allowed(rule, "none")
      ? "none"
      : rule.levels.length
        ? rule.levels[0]
        : null;
    return {
      ...(effort ? reasoning.fields({ host, model, effort }) : {}),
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
    ...reasoning.fields({ host, model, effort }),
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

function limitSignal(signal, timeoutMs) {
  if (!timeoutMs) return signal;
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

// POST one JSON request. The caller keeps the response so it can inspect
// protocol-level retries (for example a gateway rejecting tools) or use a
// different response decoder such as the Responses API.
async function startRequest({
  url,
  headers = {},
  body,
  signal,
  timeoutMs = 90000,
  request = fetch,
}) {
  const limit = limitSignal(signal, timeoutMs);
  limit?.throwIfAborted?.();
  const started = performance.now();
  let response;
  try {
    response = await request(url, {
      method: "POST",
      redirect: "error",
      signal: limit,
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  } catch (error) {
    throw describeNetworkError(url, error);
  }
  return {
    response,
    signal: limit,
    started,
    headersMs: performance.now() - started,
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
  label = "the model",
}) {
  let usage;
  let firstTokenMs;
  const mark = () => {
    if (firstTokenMs === undefined) firstTokenMs = performance.now() - started;
  };
  const message = await readMessage(
    response,
    signal,
    onText
      ? (text) => {
          mark();
          onText(text);
        }
      : null,
    label,
    onUsage
      ? (value) => {
          usage = value;
          onUsage(value);
        }
      : undefined,
    onToolDelta
      ? (call) => {
          mark();
          onToolDelta(call);
        }
      : undefined,
  );
  signal?.throwIfAborted?.();
  const total = performance.now() - started;
  const headers = headersMs ?? 0;
  return {
    message,
    usage,
    timing: {
      headersMs: Math.round(headers),
      bodyMs: Math.round(Math.max(0, total - headers)),
      ...(firstTokenMs === undefined
        ? {}
        : { firstTokenMs: Math.round(firstTokenMs) }),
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
    timeoutMs = 90000,
    request = fetch,
    headers,
    stream = route?.host !== "ollama",
    onText,
    onToolDelta,
    onUsage,
    label = "the model",
    errorFor,
    ...extra
  },
) {
  if (!route?.base || !route?.model)
    throw Error("Choose a model for this request.");
  const opened = await startRequest({
    url: chatEndpoint(route),
    headers: chatHeaders(route, headers),
    body: {
      model: route.model,
      stream,
      messages,
      ...completionOptions(route, profile),
      ...extra,
    },
    signal,
    timeoutMs,
    request,
  });
  if (!opened.response.ok)
    throw errorFor
      ? errorFor(opened.response.status, opened.response)
      : Error(
          (label === "the model" ? "The model" : label) +
            " returned " +
            opened.response.status +
            ".",
        );
  return readChat({
    response: opened.response,
    signal: opened.signal,
    started: opened.started,
    headersMs: opened.headersMs,
    onText,
    onToolDelta,
    onUsage,
    label,
  });
}

module.exports = {
  isModernModel,
  completionOptions,
  chatEndpoint,
  chatHeaders,
  startRequest,
  readChat,
  chatCompletions,
};
