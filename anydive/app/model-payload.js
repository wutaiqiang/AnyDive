// Diagnostic copies only, never bodies that are sent to a provider. Text can
// still contain private conversation/screen context; this is NOT anonymization.
// Internal builds opt in separately from the metadata-only request trace.
const { redact } = require("./freefall/redact");
const MAX_BYTES = 24 * 1024;
const TEXT_BYTES = 8 * 1024;
const secretField =
  /^(?:headers?|authorization|proxy-authorization|cookies?|set-cookie|password|passwd|pwd|secret|client_secret|token|key|access[_-]?token|refresh[_-]?token|api[_-]?key|x-api-key|x-goog-api-key|credentials?|credential|private[_-]?key|embedding|embeddings|voiceprint)$/i;
const topFields = {
  request: new Set([
    "model",
    "messages",
    "input",
    "instructions",
    "tools",
    "tool_choice",
    "parallel_tool_calls",
    "stream",
    "stream_options",
    "response_format",
    "max_tokens",
    "max_completion_tokens",
    "max_output_tokens",
    "temperature",
    "top_p",
    "seed",
    "stop",
    "enable_thinking",
    "thinking",
    "reasoning_effort",
    "reasoning",
    "text",
    "store",
    "service_tier",
    "previous_response_id",
  ]),
  response: new Set([
    "id",
    "role",
    "content",
    "tool_calls",
    "function_call",
    "output",
    "status",
    "choices",
    "usage",
    "error",
    "code",
    "message",
    "type",
    "request_id",
    "requestId",
    "incomplete_details",
    "partial",
    "refusal",
  ]),
};
const mediaTypes = new Set([
  "image_url",
  "input_image",
  "image",
  "input_audio",
  "audio",
  "video_url",
  "video",
]);

function clip(text, bytes) {
  const encoded = Buffer.from(text);
  return encoded.length <= bytes
    ? text
    : encoded
        .subarray(0, Math.max(0, bytes))
        .toString("utf8")
        .replace(/\uFFFD+$/u, "");
}
function safeText(value, secrets) {
  // Replace known credentials before truncation (including one crossing the
  // inspection boundary). Never keep headers or scan an entire base64 frame.
  let text = value.slice(0, 65536 + 4096);
  for (const secret of secrets)
    if (secret) text = text.replaceAll(secret, "[redacted]");
  return redact(text)
    .replace(
      /((?:cookie|set-cookie)["'\\]*\s*[:=]\s*["'\\]*)[^\r\n"']+/gi,
      "$1[redacted]",
    )
    .replace(
      /((?:authorization|proxy-authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|pwd|client[_-]?secret|secret|token)["'\\]*\s*[:=]\s*["'\\]*)[^\r\n"'\\,;&}]+/gi,
      "$1[redacted]",
    )
    .replace(
      /((?:cookie|set-cookie|password|passwd|pwd|client[_-]?secret|secret|token)["']?\s*[:=]\s*["']?)[^\r\n"',;&}]+/gi,
      "$1[redacted]",
    )
    .replace(/(?:data:(?:image|audio|video)\/[^\s"'<>]+)/gi, "[media omitted]")
    .replace(/\b(?:https?|wss?|file):(?:\\?\/){2}[^\s"'<>]+/gi, "[url omitted]")
    .replace(
      /(?:\/(?:Users|home|root)\/|[a-z]:\\)[^\s"'<>]+/gi,
      "[path omitted]",
    )
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/gu, " ");
}

function sanitizePayload(value, kind, secrets = []) {
  if (!topFields[kind]) return undefined;
  if (typeof value === "string") {
    // Large serialized multimodal bodies must supply their existing object
    // via diagnosticBody rather than parsing megabytes again for logging.
    if (value.length > 128 * 1024)
      return { omitted: "serialized-body-too-large" };
    try {
      value = JSON.parse(value);
    } catch {
      return { omitted: "invalid-json" };
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  let remaining = MAX_BYTES - 2048,
    nodes = 0,
    truncated = false;
  const seen = new WeakSet();
  const visit = (item, depth = 0) => {
    if (++nodes > 512 || depth > 14 || remaining < 64) {
      truncated = true;
      return "[truncated]";
    }
    if (item === null || typeof item === "boolean") return item;
    if (typeof item === "number")
      return Number.isFinite(item) ? item : undefined;
    if (typeof item === "string") {
      const safe = safeText(item, secrets);
      let result = clip(safe, Math.min(TEXT_BYTES, Math.floor(remaining / 2)));
      if (result.length < safe.length || item.length > 65536) truncated = true;
      let bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes > remaining) {
        result = clip(result, Math.floor(remaining / 6));
        bytes = Buffer.byteLength(JSON.stringify(result));
        truncated = true;
      }
      remaining -= bytes;
      return result;
    }
    if (typeof item !== "object") return undefined;
    if (seen.has(item)) {
      truncated = true;
      return "[circular]";
    }
    seen.add(item);
    try {
      if (Array.isArray(item)) {
        const indices =
          item.length <= 24
            ? item.map((_, i) => i)
            : [
                0,
                ...Array.from({ length: 23 }, (_, i) => item.length - 23 + i),
              ];
        if (indices.length !== item.length) truncated = true;
        remaining -= indices.length * 2 + 2;
        const selected = new Map();
        // Prefer the current turn, then the system prefix, while preserving
        // the original order in the diagnostic JSON array.
        for (const i of new Set([
          indices.at(-1),
          indices[0],
          ...indices.toReversed(),
        ]))
          if (i !== undefined) selected.set(i, visit(item[i], depth + 1));
        return indices.map((i) => selected.get(i));
      }
      if (mediaTypes.has(item.type)) {
        const source =
          item.image_url?.url ??
          item.image_url ??
          item.input_audio?.data ??
          item.data ??
          item.url;
        return {
          type: item.type,
          omitted: true,
          ...(Number.isSafeInteger(item.encodedChars)
            ? { encodedChars: item.encodedChars }
            : typeof source === "string"
              ? { encodedChars: Math.min(1e9, source.length) }
              : {}),
        };
      }
      const out = {};
      const entries = Object.entries(item);
      if (entries.length > 64) truncated = true;
      for (const [key, part] of entries.slice(0, 64)) {
        if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(key) || secretField.test(key))
          continue;
        if (
          [
            "__proto__",
            "prototype",
            "constructor",
            "reasoning_content",
            "reasoning_details",
          ].includes(key)
        )
          continue;
        if (
          [
            "image_url",
            "input_audio",
            "audio",
            "video",
            "data",
            "url",
          ].includes(key)
        ) {
          out[key] = "[media or url omitted]";
          continue;
        }
        remaining -= key.length + 4;
        const result = visit(part, depth + 1);
        if (result !== undefined) out[key] = result;
        if (remaining < 64 || nodes >= 512) {
          truncated = true;
          break;
        }
      }
      return out;
    } finally {
      seen.delete(item);
    }
  };
  // Put current user input before long system/tool definitions in the budget.
  // JSON key order is not provider semantics; arrays retain their original order.
  const order =
    kind === "request"
      ? ["model", "stream", "messages", "input", ...topFields.request]
      : [...topFields.response];
  const body = {};
  for (const key of new Set(order))
    if (Object.hasOwn(value, key)) body[key] = visit(value[key]);
  const contextSummary =
    kind === "request"
      ? require("./model-context-summary").requestSummaries(value)
      : [];
  const result = {
    body,
    ...(contextSummary.length && { contextSummary }),
    ...(truncated && { truncated: true }),
  };
  // Optional metadata must never evict the request/response snapshot itself.
  while (
    contextSummary.length &&
    Buffer.byteLength(JSON.stringify(result)) > MAX_BYTES
  ) {
    contextSummary.pop();
    result.truncated = true;
  }
  if (!contextSummary.length) delete result.contextSummary;
  return Buffer.byteLength(JSON.stringify(result)) <= MAX_BYTES
    ? result
    : { omitted: "payload-limit", truncated: true };
}

// Reconstruct an untrusted persisted snapshot with the same sanitizer. No raw
// body/headers are accepted by the uploader, even from a modified outbox file.
function cleanPayload(value, kind) {
  if (!value || typeof value !== "object") return undefined;
  if (value.body && typeof value.body === "object") {
    const clean = sanitizePayload(value.body, kind);
    if (clean && kind === "request") {
      const contextSummary = require("./model-context-summary").cleanSummaries(
        value.contextSummary,
      );
      if (contextSummary.length) clean.contextSummary = contextSummary;
      if (Buffer.byteLength(JSON.stringify(clean)) > MAX_BYTES)
        delete clean.contextSummary;
    }
    if (value.truncated === true && clean) clean.truncated = true;
    return clean;
  }
  return [
    "serialized-body-too-large",
    "invalid-json",
    "payload-limit",
  ].includes(value.omitted)
    ? { omitted: value.omitted, truncated: true }
    : undefined;
}
function headerSecrets(headers) {
  const secrets = [];
  try {
    for (const [name, value] of new Headers(headers))
      if (
        secretField.test(name) ||
        /auth|token|secret|cookie|api[-_]?key/i.test(name)
      ) {
        secrets.push(value);
        const token = value.replace(/^(?:Bearer|Basic)\s+/i, "");
        if (token !== value) secrets.push(token);
        if (/cookie/i.test(name))
          for (const part of value.split(";")) {
            const at = part.indexOf("=");
            if (at >= 0) secrets.push(part.slice(at + 1).trim());
          }
      }
  } catch {}
  return secrets.filter(Boolean);
}
module.exports = { sanitizePayload, cleanPayload, headerSecrets, MAX_BYTES };
