// Only synthetic inputs. Capability results are evidence, not an HTTP ping:
// an ignored flag, absent usage or truncated reply can never select a dialect.
const { createHash } = require("node:crypto");
const reasoning = require("./reasoning");
const protocols = ["deepseek", "template", "enable", "effort"];
const scope = (r) => JSON.stringify([r?.host, r?.base, r?.model]);
const records = (config) =>
  Array.isArray(config?.modelReasoningCapabilities)
    ? config.modelReasoningCapabilities
    : [];
// Generated 32x32 red PNG; never a screenshot, microphone or conversation.
const redImage =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKElEQVR4nO3NsQ0AAAzCMP5/un0CNkuZ41wybXsHAAAAAAAAAAAAxR4yw/wuPL6QkAAAAABJRU5ErkJggg==";
function verified(record) {
  return (
    record?.status === "verified" &&
    protocols.includes(record.protocol) &&
    record.evidence?.textReasoning === 0 &&
    record.evidence?.imageReasoning === 0 &&
    Number.isSafeInteger(record.evidence?.thinkingReasoning) &&
    record.evidence.thinkingReasoning > 0
  );
}
function fresh(record, route, now = Date.now()) {
  const ttl = verified(record) ? 24 * 60 * 60 * 1000 : 60 * 1000;
  return (
    !!record &&
    scope(record) === scope(route) &&
    Number.isFinite(record.checkedAt) &&
    record.checkedAt <= now + 60000 &&
    now - record.checkedAt < ttl
  );
}
function stored(config, route, now) {
  return records(config).find((r) => fresh(r, route, now));
}
function apply(route, config) {
  const record = stored(config, route);
  // Keep the user's auto/none/high preference intact. Only the request builder
  // turns verified auto into non-thinking; deliberate work can still think.
  return verified(record)
    ? {
        ...route,
        reasoningProtocol: record.protocol,
        reasoningExpiresAt: record.checkedAt + 24 * 60 * 60 * 1000,
      }
    : route;
}
function fields(protocol, enabled, level = "low") {
  return reasoning.protocolFields(protocol, enabled ? level : "none");
}
async function readProbe(response, ...args) {
  const data = await response.json();
  if (data?.choices?.[0]?.finish_reason !== "stop")
    throw Object.assign(Error("Incomplete capability response"), {
      finishReason: data?.choices?.[0]?.finish_reason || "missing",
    });
  return require("../chat-stream").readMessage(
    {
      headers: new Headers({ "content-type": "application/json" }),
      json: async () => data,
    },
    ...args,
  );
}

class ReasoningProbe {
  constructor({
    request = fetch,
    now = Date.now,
    timeoutMs = 20000,
    requestTimeoutMs = 6000,
    scheduler,
  } = {}) {
    Object.assign(this, {
      request,
      now,
      timeoutMs,
      requestTimeoutMs,
      scheduler,
    });
    this.cache = new Map();
  }
  identity(route, key) {
    // Credential fingerprints are process-local only, never persisted/logged.
    return (
      scope(route) +
      createHash("sha256")
        .update(key || "")
        .digest("hex")
    );
  }
  cached(route, key) {
    const record = this.cache.get(this.identity(route, key));
    return fresh(record, route, this.now())
      ? structuredClone(record)
      : undefined;
  }
  restore(route, key, record) {
    if (fresh(record, route, this.now()))
      this.cache.set(this.identity(route, key), structuredClone(record));
  }
  cancel() {
    this.running?.controller.abort();
    this.running = null;
  }
  clear() {
    this.cancel();
    this.cache.clear();
  }
  async probe(route, key, { force = false } = {}) {
    const id = this.identity(route, key);
    const cached = this.cached(route, key);
    if (!force && cached) {
      if (this.running?.id !== id) this.cancel();
      return cached;
    }
    if (this.running?.id === id && !force) return this.running.promise;
    this.cancel();
    const controller = new AbortController();
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(this.timeoutMs),
    ]);
    const task = { id, controller };
    this.running = task;
    task.promise = this.run(route, key, signal)
      .then((result) => {
        controller.signal.throwIfAborted();
        if (this.running !== task)
          throw new DOMException("Superseded", "AbortError");
        this.cache.set(id, result);
        while (this.cache.size > 32)
          this.cache.delete(this.cache.keys().next().value);
        return structuredClone(result);
      })
      .finally(() => {
        if (this.running === task) this.running = null;
      });
    return task.promise;
  }
  remember(config, route, key, changedKey = false) {
    const record = this.cached(route, key);
    // A replaced key invalidates ALL models at this endpoint, not just the
    // selected model. Neither model switching nor rechecking can revive it.
    const old = records(config).filter(
      (r) => !changedKey || r?.host !== route.host || r?.base !== route.base,
    );
    const keep = old.filter((r) => scope(r) !== scope(route)).slice(-23);
    return record ? [...keep, record] : old.slice(-24);
  }
  async run(route, key, signal) {
    const start = this.now();
    const base = { host: route.host, base: route.base, model: route.model };
    let requests = 0;
    const unknown = (reason) => ({
      ...base,
      status: "unknown",
      reason,
      checkedAt: this.now(),
      requests,
      durationMs: Math.max(0, this.now() - start),
    });
    const rule = reasoning.describe(route.host, route.model);
    if (route.host === "ollama" || !rule.off || !rule.levels.length)
      return unknown("not-probed");
    const preferred = reasoning.fields({
      ...route,
      reasoningProtocol: undefined,
      effort: "none",
    });
    const first = preferred.chat_template_kwargs
      ? "template"
      : preferred.thinking
        ? "deepseek"
        : preferred.enable_thinking !== undefined
          ? "enable"
          : "effort";
    const candidates = [...new Set([first, ...protocols])];
    const level = rule.levels.includes("low") ? "low" : rule.levels[0];
    const check = async (protocol, enabled, vision = false) => {
      if (requests >= 8) return null;
      signal.throwIfAborted();
      requests++;
      const {
        startRequest,
        readChat,
        isModernModel,
      } = require("../model-request");
      const text = vision
        ? 'What color is the square? Reply only JSON with a "color" field.'
        : 'Calculate 17 * 23 + 19 * 7. Reply only JSON with the numeric field "value". Do not describe your reasoning.';
      const body = {
        model: route.model,
        stream: false,
        [isModernModel(route.model) ? "max_completion_tokens" : "max_tokens"]:
          512,
        messages: [
          {
            role: "user",
            content: vision
              ? [
                  { type: "text", text },
                  { type: "image_url", image_url: { url: redImage } },
                ]
              : text,
          },
        ],
        ...fields(protocol, enabled, level),
      };
      const opened = await startRequest({
        url: route.base.replace(/\/+$/, "") + "/chat/completions",
        headers: key ? { Authorization: "Bearer " + key } : {},
        body,
        request: this.request,
        signal,
        timeoutMs: this.requestTimeoutMs,
        diagnosticProfile: "capability",
        scheduler: this.scheduler,
        scheduling: { priority: "P3" },
      });
      // startRequest consumes HTTP errors and releases their scheduler lease.
      if ([400, 422].includes(opened.response.status)) return null;
      if (!opened.response.ok) throw Error("Probe unavailable");
      let result;
      try {
        result = await readChat({
          ...opened,
          reader: readProbe,
          label: "capability probe",
        });
      } catch (error) {
        signal.throwIfAborted();
        if (
          error.finishReason ||
          error.message === "The model sent an invalid response."
        )
          return null;
        throw error;
      }
      const counts = [
        result.usage?.completion_tokens_details?.reasoning_tokens,
        result.usage?.reasoning_tokens,
      ].filter((n) => n !== undefined);
      if (
        !counts.length ||
        counts.some((n) => !Number.isSafeInteger(n) || n < 0 || n !== counts[0])
      )
        return null;
      const n = counts[0];
      if (result.message?.tool_calls?.length) return null;
      let answer;
      try {
        answer = JSON.parse(result.message?.content);
      } catch {
        return null;
      }
      if (vision ? answer?.color !== "red" : answer?.value !== 524) return null;
      if (
        !enabled &&
        (n !== 0 ||
          result.message?.reasoning_content ||
          result.message?.reasoning)
      )
        return null;
      return n;
    };
    try {
      for (const protocol of candidates) {
        if (requests >= 8) break;
        const off = await check(protocol, false);
        if (off !== 0) continue;
        // Positive control distinguishes toggling from an endpoint that
        // always returns zero (or ignores every flag) in its usage metadata.
        const on = await check(protocol, true);
        if (!(on > 0)) continue;
        const visual = await check(protocol, false, true);
        if (visual !== 0) continue;
        return {
          ...base,
          status: "verified",
          protocol,
          checkedAt: this.now(),
          evidence: {
            textReasoning: off,
            imageReasoning: visual,
            thinkingReasoning: on,
          },
          requests,
          durationMs: Math.max(0, this.now() - start),
        };
      }
      return unknown("unconfirmed");
    } catch (error) {
      return unknown(
        signal.reason?.name === "TimeoutError" || error.name === "TimeoutError"
          ? "timeout"
          : "unavailable",
      );
    }
  }
}
module.exports = { ReasoningProbe, fields, fresh, stored, apply, scope };
