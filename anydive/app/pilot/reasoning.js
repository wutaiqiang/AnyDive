// Shared by the macOS model picker and the request builder. Persist a single
// choice so an old level cannot override a later Non-think selection.
const pilotReasoning = (() => {
  const isInkling = (host, model) =>
    ["compatible", "inkling"].includes(host) &&
    ["thinkingmachines/Inkling-2-Small", "Inkling-2-Small"].includes(model);
  const standard = ["low", "medium", "high"];
  const extended = [...standard, "xhigh"];
  const budgets = { low: 1024, medium: 4096, high: 8192 };
  function describe(host, model, local) {
    const id = String(model || "")
      .toLowerCase()
      .replace(/^(?:openai|deepseek|google|qwen)\//, "");
    const rule = (levels, off = true, initial = "auto", format = "effort") => ({
      levels,
      off,
      initial,
      format,
    });
    const unsupported = rule([], false);
    if (!id) return unsupported;
    if (isInkling(host, model))
      return rule(
        ["minimal", ...standard],
        true,
        host === "inkling" ? "none" : "minimal",
        "inkling",
      );
    if (host === "ollama") {
      if (local === false) return unsupported;
      if (/^gpt-oss/.test(id)) return rule(standard, false);
      if (local?.levels?.length) return rule(local.levels, local.off);
      return rule(["on"]);
    }
    if (host === "direct" || /^deepseek-(?:v4|flash|pro)/.test(id))
      return rule(["low", "high", "max"], true, "none", "deepseek");
    if (/^gpt-6\.1-terra/.test(id)) return rule(extended, true, "low");
    if (/^gpt-4|^gpt-5.*(?:chat|realtime)|^qwen-vl-/.test(id))
      return unsupported;
    if (/^gpt-5\.1(?:-|$)/.test(id)) return rule(standard);
    if (/^gpt-(?:[6-9]|5\.)/.test(id))
      return rule(extended, !/-pro(?:-|$)/.test(id));
    if (/^gpt-5(?:-|$)/.test(id)) return rule(["minimal", ...standard], false);
    if (/^(?:gpt-oss|o[134])/.test(id)) return rule(standard, false);
    if (/^gemini-2\.5-/.test(id)) return rule(standard, !id.includes("-pro"));
    if (/^gemini-[34]/.test(id)) return rule(standard, false);
    // Official hosted Qwen3.8 uses effort levels, not Qwen3-VL's token budget.
    // Default to non-thinking for the interactive desktop/voice hot path.
    if (host === "qwen" && /^qwen3\.8(?:-|$)/.test(id))
      return rule(["low", "medium", "xhigh"], true, "none", "qwen38");
    if (
      ["qwen", "compatible", "inkling"].includes(host) &&
      /^qwen3(?:-vl|\.[56])/.test(id)
    )
      return rule(standard, true, "auto", "qwen");
    if (["compatible", "gateway", "inkling"].includes(host))
      return rule(standard, true, "auto", "compatible");
    return unsupported;
  }
  function allowed(rule, choice) {
    return (
      choice === "auto" ||
      (choice === "none" && rule.off) ||
      rule.levels.includes(choice)
    );
  }
  function choice(host, model, effort) {
    const rule = describe(host, model);
    const value = effort ?? rule.initial;
    // The live Ollama catalog provides the per-model levels.
    if (host === "ollama" && [...extended, "minimal", "max"].includes(value))
      return value;
    if (!allowed(rule, value))
      throw Error("Choose a supported thinking mode for this model.");
    return value;
  }
  // The deployed JD DeepSeek endpoint uses vLLM's template parameters, not
  // the official DeepSeek API's top-level thinking field. Do not infer this
  // dialect from the model name for unrelated OpenAI-compatible gateways.
  function usesJDTemplate(host, base) {
    if (!["compatible", "inkling"].includes(host)) return false;
    try {
      const url = new URL(base);
      const internal = "inference-jdaip-inner-cn-north-1.jdcloud.com";
      const external = "inference-jdaip-cn-north-1.jdcloud.com";
      return (
        [internal, external].includes(url.hostname) &&
        (url.protocol === "https:" ||
          (url.protocol === "http:" && url.hostname === internal)) &&
        !url.username &&
        !url.password &&
        !url.port &&
        !url.search &&
        !url.hash &&
        /^\/queue-[0-9a-f]{32}\/api\/predict\/[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\/v1\/?$/.test(
          url.pathname,
        )
      );
    } catch {
      return false;
    }
  }
  function protocolFields(protocol, value) {
    const on = value !== "none";
    const level = value === "on" ? "low" : value;
    if (protocol === "deepseek")
      return {
        thinking: { type: on ? "enabled" : "disabled" },
        ...(on && { reasoning_effort: level }),
      };
    if (protocol === "template")
      return {
        chat_template_kwargs: {
          enable_thinking: on,
          ...(on && { reasoning_effort: level }),
        },
      };
    if (protocol === "enable")
      return { enable_thinking: on, ...(on && { reasoning_effort: level }) };
    if (protocol === "effort") return { reasoning_effort: level };
    return null;
  }
  function hasProbe(route) {
    return (
      ["deepseek", "template", "enable", "effort"].includes(
        route?.reasoningProtocol,
      ) &&
      Number.isFinite(route.reasoningExpiresAt) &&
      route.reasoningExpiresAt > Date.now()
    );
  }
  function fields(route) {
    const { host, model, effort, base, reasoningProtocol } = route;
    const value = choice(host, model, effort);
    // This field is attached only by the main-process verified capability
    // store. resolveVision deliberately rejects renderer-provided overrides.
    if (hasProbe(route)) {
      const detected = protocolFields(
        reasoningProtocol,
        value === "auto" ? "none" : value,
      );
      if (detected) return detected;
    }
    if (value === "auto") return {};
    const { format } = describe(host, model);
    const on = value !== "none";
    if (format === "deepseek" && usesJDTemplate(host, base))
      return {
        chat_template_kwargs: {
          enable_thinking: on,
          ...(on && { reasoning_effort: value }),
        },
      };
    if (format === "deepseek")
      return {
        thinking: { type: on ? "enabled" : "disabled" },
        ...(on && { reasoning_effort: value }),
      };
    if (format === "qwen")
      return {
        enable_thinking: on,
        ...(on && { thinking_budget: budgets[value] }),
      };
    if (format === "qwen38")
      return {
        enable_thinking: on,
        ...(on && { reasoning_effort: value }),
      };
    return { reasoning_effort: value === "on" ? "low" : value };
  }
  return {
    describe,
    allowed,
    choice,
    fields,
    isInkling,
    protocolFields,
    hasProbe,
  };
})();
if (typeof module !== "undefined") module.exports = pilotReasoning;
