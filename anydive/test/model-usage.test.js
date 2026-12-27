const test = require("node:test");
const assert = require("node:assert/strict");
const { usageMetrics, cleanUsage } = require("../app/model-usage");

test("cache counters distinguish unknown, reported zero and a genuine reported hit", () => {
  assert.deepEqual(usageMetrics(), { cacheReported: false });
  assert.deepEqual(
    usageMetrics({ prompt_tokens: 400, completion_tokens: 40 }),
    {
      input: 400,
      output: 40,
      cacheReported: false,
    },
  );
  assert.deepEqual(
    usageMetrics({
      prompt_tokens: 400,
      prompt_cache_hit_tokens: 0,
      prompt_cache_miss_tokens: 400,
    }),
    {
      input: 400,
      cached: 0,
      cacheMiss: 400,
      cacheReported: true,
    },
  );
  assert.deepEqual(
    usageMetrics({
      prompt_tokens: 400,
      prompt_cache_hit_tokens: 256,
      prompt_cache_miss_tokens: 144,
    }),
    {
      input: 400,
      cached: 256,
      cacheMiss: 144,
      cacheReported: true,
    },
  );
  for (const details of [
    { prompt_tokens: 400, prompt_tokens_details: { cached_tokens: 128 } },
    { input_tokens: 400, input_tokens_details: { cached_tokens: 128 } },
  ])
    assert.deepEqual(usageMetrics(details), {
      input: 400,
      cached: 128,
      cacheReported: true,
    });
});

test("cache diagnostics never infer hits from malformed values or reveal provider payloads", () => {
  assert.deepEqual(
    usageMetrics({ prompt_tokens: 10, prompt_cache_hit_tokens: 11 }),
    { input: 10, cacheReported: false },
  );
  assert.deepEqual(
    usageMetrics({
      prompt_tokens: -1,
      prompt_cache_hit_tokens: "256",
      completion_tokens: Infinity,
    }),
    { cacheReported: false },
  );
  assert.deepEqual(
    cleanUsage({
      input: 20,
      cached: 10,
      cacheReported: true,
      key: "SECRET",
      text: "PRIVATE",
    }),
    { input: 20, cached: 10, cacheReported: true },
  );
});
