// Provider-reported counters only. Missing cache usage is UNKNOWN, not a miss;
// a repeated local prompt or a successful prefill is not proof of a KV hit.
const count = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 1e9;
function usageMetrics(value) {
  const out = {};
  for (const [key, candidates] of [
    ["input", [value?.prompt_tokens, value?.input_tokens]],
    ["output", [value?.completion_tokens, value?.output_tokens]],
    [
      "cached",
      [
        value?.prompt_cache_hit_tokens,
        value?.prompt_tokens_details?.cached_tokens,
        value?.input_tokens_details?.cached_tokens,
      ],
    ],
    ["cacheMiss", [value?.prompt_cache_miss_tokens]],
    ["cacheWrite", [value?.input_tokens_details?.cache_write_tokens]],
  ]) {
    const n = candidates.find(count);
    if (
      n !== undefined &&
      (!key.startsWith("cache") || out.input === undefined || n <= out.input)
    )
      out[key] = n;
  }
  const reasoning =
    value?.completion_tokens_details?.reasoning_tokens ??
    value?.reasoning_tokens;
  if (count(reasoning) && out.output !== undefined && reasoning <= out.output)
    out.reasoning = reasoning;
  return { ...out, cacheReported: out.cached !== undefined };
}
function cleanUsage(value) {
  if (!value || typeof value !== "object") return;
  const out = {};
  for (const key of ["input", "output", "cached", "cacheMiss", "cacheWrite"])
    if (count(value[key])) out[key] = value[key];
  if (
    count(value.reasoning) &&
    out.output !== undefined &&
    value.reasoning <= out.output
  )
    out.reasoning = value.reasoning;
  out.cacheReported = value.cacheReported === true && out.cached !== undefined;
  return out;
}
module.exports = { usageMetrics, cleanUsage };
