// Provider-controlled messages can contain prompts, images or credentials.
// Share one allowlist between the parser and the upload sanitizer.
const codes =
  /^(?:InvalidParameter(?:\.(?:Unsupported|Required|DataInspection))?|InvalidApiKey|InvalidApiKeyOrToken|Throttling(?:\.(?:RateQuota|AllocationQuota))?|AllocationQuota\.FreeTierOnly|Arrearage|AccessDenied(?:\.Unpurchased)?|ModelNotFound|UnsupportedOperation|InternalError|InternalServerError|ServiceUnavailable|ServiceUnavailableError|RequestTimeOut|RequestTimeout|DataInspectionFailed|BadRequest|invalid_request_error|insufficient_quota|rate_limit_exceeded|invalid_api_key|context_length_exceeded|model_stream_error)$/;
const safeCode = (value) =>
  typeof value === "string" && codes.test(value) ? value : "";
const safeRequestId = (value) =>
  typeof value === "string" && /^[a-f\d-]{32,64}$/i.test(value) ? value : "";
function providerFields(value) {
  const error = value?.error || value || {};
  const code = safeCode(error.code) || safeCode(error.type);
  const requestId = safeRequestId(
    value?.request_id || error.request_id || value?.requestId,
  );
  return {
    ...(code && { providerCode: code }),
    ...(requestId && { requestId }),
  };
}
function streamFailure(value) {
  const { providerCode, requestId } = providerFields(value);
  return Object.assign(
    Error(
      "The model stream failed." +
        (providerCode ? " Code: " + providerCode + "." : "") +
        (requestId ? " Request: " + requestId + "." : ""),
    ),
    {
      code: providerCode || "model_stream_error",
      requestId,
      ...(require("./runtime-diagnostics").detailsEnabled() && {
        diagnosticDetail: require("./model-payload").sanitizePayload(
          value,
          "response",
        )?.body,
      }),
    },
  );
}
// Read only a bounded clone on HTTP failures. Never consume the caller's body,
// log free text, or wait forever for an error body that the server never ends.
async function responseErrorFields(response, signal, onDetail) {
  const headerId = safeRequestId(
    response.headers?.get?.("x-request-id") ||
      response.headers?.get?.("x-dashscope-request-id"),
  );
  const headers = headerId ? { requestId: headerId } : {};
  let settled = false;
  const detail = (value) => {
    if (settled) return;
    settled = true;
    try {
      onDetail?.(value);
    } catch {}
  };
  const reportRead = (state, extra = {}) =>
    detail({ errorBodyState: state, ...extra });
  if (signal?.aborted || typeof response.clone !== "function") {
    reportRead(signal?.aborted ? "aborted" : "unavailable");
    return headers;
  }
  let reader, timer, resolveAbort;
  const cancel = () => {
    try {
      void Promise.resolve(reader?.cancel()).catch(() => {});
    } catch {}
  };
  const aborted = () => {
    reportRead("aborted");
    cancel();
    resolveAbort?.(headers);
  };
  try {
    reader = response.clone().body?.getReader();
    if (!reader) {
      reportRead("empty");
      return headers;
    }
    const interrupted = new Promise((resolve) => {
      resolveAbort = resolve;
    });
    signal?.addEventListener("abort", aborted, { once: true });
    if (signal?.aborted) aborted();
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => {
        reportRead("timeout");
        cancel();
        resolve(headers);
      }, 1200);
    });
    const read = async () => {
      const chunks = [];
      let length = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (settled) return headers;
        if (done) break;
        length += value.byteLength;
        if (length > 16384) {
          reportRead("oversized");
          return headers;
        }
        chunks.push(Buffer.from(value));
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        reportRead("empty");
        return headers;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        // Private diagnostics sanitizes this bounded provider payload. UI
        // sees only allowlisted code/request ID, never arbitrary vendor prose.
        reportRead("non-json", { bodyPreview: raw.slice(0, 2048) });
        return headers;
      }
      detail(data);
      return { ...headers, ...providerFields(data) };
    };
    return await Promise.race([
      read().catch(() => {
        reportRead("unreadable");
        return headers;
      }),
      timeout,
      interrupted,
    ]);
  } catch {
    reportRead("unavailable");
    return headers;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", aborted);
    settled = true;
    cancel();
  }
}
module.exports = {
  safeCode,
  safeRequestId,
  providerFields,
  streamFailure,
  responseErrorFields,
};
