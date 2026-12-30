class DesktopFormatError extends Error {}
// All malformed tool envelopes use the same bounded Pilot repair path, not
// only desktop argument JSON. Keep diagnostics structural; no payload text.
function toolFormat(reason, call, finishReason) {
  const error = new DesktopFormatError("Unsupported tool request.");
  error.code = "tool-protocol";
  error.protocolReason = reason;
  error.hint =
    "Return exactly ONE available function tool per response, at index 0, with one stable id/name and one complete JSON object for its arguments. Never combine tools or continue a rejected envelope.";
  const name = call?.function?.name;
  if (
    [
      "desktop",
      "task_material",
      "read_passage",
      "ask_user",
      "visual_hint",
      "screen_ink",
    ].includes(name)
  )
    error.toolName = name;
  if (["stop", "length", "tool_calls", "content_filter"].includes(finishReason))
    error.finishReason = finishReason;
  return error;
}
const maxBytes = 1024 * 1024;

function invalid(finishReason) {
  const error = Error("The model sent an invalid response.");
  // Preserve protocol facts, never arbitrary provider text. A truncated
  // auxiliary JSON response is different from an HTTP or schema failure.
  if (
    [
      "stop",
      "length",
      "tool_calls",
      "function_call",
      "content_filter",
    ].includes(finishReason)
  )
    error.finishReason = finishReason;
  throw error;
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    invalid();
  }
}

const object = (value) =>
  !!value && typeof value === "object" && !Array.isArray(value);

const { streamFailure } = require("./model-error");

async function* events(body, signal, onBytes) {
  if (!body?.getReader) invalid();
  const reader = body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0,
    partial = "",
    data = "",
    lastCR = false,
    errorEvent = false;
  try {
    while (true) {
      signal?.throwIfAborted();
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (value.byteLength) onBytes?.();
      size += value.byteLength;
      if (size > maxBytes) throw Error("The model response was too large.");
      let text = decoder.decode(value, { stream: true });
      if (!text) continue;
      if (lastCR && text[0] === "\n") text = text.slice(1);
      lastCR = text.endsWith("\r");
      let start = 0;
      for (const sep of text.matchAll(/\r\n?|\n/g)) {
        const line = partial + text.slice(start, sep.index);
        partial = "";
        start = sep.index + sep[0].length;
        if (line.startsWith("data:") || line === "data") {
          data += "\n" + line.slice(line[5] === " " ? 6 : 5);
        } else if (/^event:\s*error\s*$/i.test(line)) {
          errorEvent = true;
        } else if (!line && data) {
          signal?.throwIfAborted();
          if (errorEvent) {
            let detail;
            try {
              detail = JSON.parse(data);
            } catch {}
            throw streamFailure(detail);
          }
          if (data.trim() === "[DONE]") return;
          yield parse(data);
          data = "";
        }
      }
      partial += text.slice(start);
    }
    if (errorEvent) {
      // A provider may close after its final data line without the trailing
      // blank delimiter. Preserve a complete error object, never release an
      // unfinished answer or tool just because the transport ended.
      let detail;
      if (partial.startsWith("data:"))
        data += "\n" + partial.slice(5).trimStart();
      try {
        detail = JSON.parse(data);
      } catch {}
      throw streamFailure(detail);
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

function appendTool(call, part) {
  if (!object(part)) throw toolFormat("tool-shape", call);
  if (part.index !== undefined && part.index !== 0)
    throw toolFormat("tool-index", call);
  if (part.type != null && part.type !== "function")
    throw toolFormat("tool-type", call);
  if (part.id != null) {
    if (typeof part.id !== "string" || (call.id && call.id !== part.id))
      throw toolFormat("tool-identity", call);
    call.id = part.id;
  }
  const fn = part.function ?? {};
  if (!object(fn)) throw toolFormat("tool-function", call);
  for (const key of ["name", "arguments"]) {
    if (fn[key] == null) continue;
    if (typeof fn[key] !== "string") throw toolFormat("tool-field", call);
    call.function[key] += fn[key];
  }
  if (part.extra_content != null) call.extra_content = part.extra_content;
}

async function readMessage(
  response,
  signal,
  onText,
  label = "the model",
  onUsage,
  onToolDelta,
  normalizeChunk,
  onBytes,
  observeUsage,
) {
  const type = response.headers?.get?.("content-type") ?? "";
  if (!/^\s*text\/event-stream\s*(?:;|$)/i.test(type)) {
    signal?.throwIfAborted();
    let result;
    try {
      result = await response.json();
    } catch {
      signal?.throwIfAborted();
      throw Error("Invalid response from " + label + ".");
    }
    signal?.throwIfAborted();
    const choice = result?.choices?.[0];
    const message = choice?.message;
    if (!message) return message;
    observeUsage?.(result.usage);
    onUsage?.(result.usage);
    const expected = message.tool_calls?.length ? "tool_calls" : "stop";
    if (
      !Array.isArray(result.choices) ||
      result.choices.length !== 1 ||
      result.error != null ||
      result.type === "error" ||
      choice.error != null ||
      (choice.index !== undefined && choice.index !== 0) ||
      (choice.finish_reason !== undefined &&
        choice.finish_reason !== expected) ||
      message.error != null ||
      message.refusal ||
      (message.role != null && message.role !== "assistant") ||
      message.function_call != null ||
      (message.tool_calls != null && !Array.isArray(message.tool_calls))
    )
      invalid(choice.finish_reason);
    return message;
  }

  const message = { role: "assistant", content: null };
  let call,
    generation,
    finished = false;
  for await (const raw of events(response.body, signal, onBytes)) {
    signal?.throwIfAborted();
    const chunk = normalizeChunk ? normalizeChunk(raw) : raw;
    if (chunk?.error != null || chunk?.type === "error")
      throw streamFailure(chunk);
    if (!Array.isArray(chunk?.choices)) invalid();
    if (chunk.id != null) {
      generation ??= chunk.id;
      if (typeof chunk.id !== "string" || generation !== chunk.id) invalid();
    }
    if (chunk.usage) {
      observeUsage?.(chunk.usage);
      onUsage?.(chunk.usage);
    }
    if (!chunk.choices.length) continue;

    const [choice] = chunk.choices;
    if (
      chunk.choices.length !== 1 ||
      !object(choice) ||
      choice.error != null ||
      (choice.index !== undefined && choice.index !== 0)
    )
      invalid();
    const delta = choice.delta ?? {};
    if (
      !object(delta) ||
      choice.message != null ||
      delta.error != null ||
      delta.function_call != null ||
      delta.refusal ||
      (delta.role != null && delta.role !== "assistant")
    )
      invalid();

    // OhMyGPT can repeat an empty stop event before sending usage.
    // No content or new actions may follow the first finish.
    if (finished) {
      if (
        !call &&
        choice.finish_reason === "stop" &&
        Object.keys(delta).length === 0
      )
        continue;
      invalid();
    }
    for (const key of ["content", "reasoning", "reasoning_content"]) {
      if (delta[key] == null) continue;
      if (typeof delta[key] !== "string") invalid();
      message[key] = (message[key] ?? "") + delta[key];
    }
    if (delta.reasoning_details != null) {
      if (!Array.isArray(delta.reasoning_details)) invalid();
      message.reasoning_details ??= [];
      for (const detail of delta.reasoning_details)
        message.reasoning_details.push(detail);
    }
    if (delta.tool_calls != null) {
      if (!Array.isArray(delta.tool_calls) || delta.tool_calls.length > 1)
        throw toolFormat("tool-count", call);
      if (delta.tool_calls.length) {
        call ??= {
          id: "",
          type: "function",
          function: { name: "", arguments: "" },
        };
        appendTool(call, delta.tool_calls[0]);
        onToolDelta?.(call);
      }
    }
    if (delta.content) onText?.(message.content);
    signal?.throwIfAborted();

    if (choice.finish_reason == null) continue;
    if (call) {
      // A refusal/filter finish is not a malformed tool to solicit again.
      if (choice.finish_reason === "content_filter")
        invalid(choice.finish_reason);
      if (
        choice.finish_reason !== "tool_calls" ||
        !call.id.trim() ||
        !call.function.name.trim()
      )
        throw toolFormat("tool-finish", call, choice.finish_reason);
      try {
        if (!object(JSON.parse(call.function.arguments)))
          throw toolFormat("tool-arguments", call);
      } catch {
        throw toolFormat("tool-arguments", call);
      }
      message.tool_calls = [call];
    } else if (choice.finish_reason !== "stop") invalid(choice.finish_reason);
    // Some gateways send usage in a final event with an empty choices array.
    if (!onUsage) return message;
    finished = true;
  }
  if (finished) return message;
  if (call) throw toolFormat("tool-incomplete", call);
  throw Error("The model response ended early.");
}

module.exports = { readMessage, DesktopFormatError, toolFormat };
