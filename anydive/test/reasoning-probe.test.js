const test = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const {
  ReasoningProbe,
  fields,
  fresh,
  stored,
  apply,
} = require("../app/pilot/reasoning-probe");
const { WorkScheduler } = require("../app/harness/scheduler");
const {
  resolveVision,
  currentVision,
  routeFor,
} = require("../app/pilot/routes");
const { completionOptions } = require("../app/model-request");
const route = resolveVision({
  host: "compatible",
  model: "test-model",
  base: "https://example.test/v1",
  effort: "auto",
});
const protocol = (b) =>
  b.chat_template_kwargs
    ? "template"
    : b.thinking
      ? "deepseek"
      : b.enable_thinking !== undefined
        ? "enable"
        : "effort";
const enabled = (b) =>
  b.chat_template_kwargs?.enable_thinking ??
  b.enable_thinking ??
  (b.thinking ? b.thinking.type === "enabled" : b.reasoning_effort !== "none");
function reply(body, n = 0, changes = {}) {
  return {
    choices: [
      {
        index: 0,
        finish_reason: "stop",
        message: {
          role: "assistant",
          content: JSON.stringify(
            Array.isArray(body.messages[0].content)
              ? { color: "red" }
              : { value: 524 },
          ),
        },
      },
    ],
    usage: { completion_tokens_details: { reasoning_tokens: n } },
    ...changes,
  };
}
function harness(accepted = "template", mutate = (v) => v, options = {}) {
  const calls = [];
  const scheduler = new WorkScheduler({ capacity: 1 });
  const p = new ReasoningProbe({
    scheduler,
    ...options,
    request: async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push({ body, url, init });
      const n = protocol(body) === accepted ? (enabled(body) ? 42 : 0) : 91;
      return Response.json(mutate(reply(body, n), body, calls.length));
    },
  });
  return { p, calls, scheduler };
}

test("actual toggle evidence selects template instead of an ignored parameter", async () => {
  const { p, calls, scheduler } = harness();
  const result = await p.probe(route, "private-test-key");
  assert.equal(result.status, "verified");
  assert.equal(result.protocol, "template");
  assert.deepEqual(result.evidence, {
    textReasoning: 0,
    imageReasoning: 0,
    thinkingReasoning: 42,
  });
  assert.equal(result.requests, 5);
  assert.equal(calls.length, 5);
  assert.equal(scheduler.snapshot().active, 0);
  for (const { body, url } of calls) {
    assert.equal(url, route.base + "/chat/completions");
    assert.equal(body.model, route.model);
    assert.equal(body.stream, false);
    assert.equal(body.max_tokens, 512);
    assert.equal(body.messages.length, 1);
    assert.equal(body.tools, undefined);
  }
  const data = calls.at(-1).body.messages[0].content[1].image_url.url;
  const png = Buffer.from(data.split(",")[1], "base64");
  assert.equal(png.subarray(1, 4).toString(), "PNG");
  assert.equal(png.readUInt32BE(16), 32);
  assert.equal(png.readUInt32BE(20), 32);
  assert.equal(JSON.stringify(result).includes("private-test-key"), false);
  const saved = {
    modelReasoningCapabilities: p.remember({}, route, "private-test-key"),
  };
  assert.equal(JSON.stringify(saved).includes("private-test-key"), false);
  assert.equal(apply(route, saved).reasoningProtocol, "template");
});

for (const dialect of ["deepseek", "template", "enable", "effort"]) {
  test(`candidate ${dialect} is independently verified`, async () => {
    const { p } = harness(dialect);
    const result = await p.probe(route, "k");
    assert.equal(result.status, "verified");
    assert.equal(result.protocol, dialect);
  });
}

const corruptions = {
  "absent usage": (r) => {
    delete r.usage;
    return r;
  },
  "numeric string is not usage": (r) => {
    r.usage.completion_tokens_details.reasoning_tokens = "0";
    return r;
  },
  "negative usage": (r) => {
    r.usage.completion_tokens_details.reasoning_tokens = -1;
    return r;
  },
  "conflicting counters": (r) => {
    r.usage.reasoning_tokens = 123;
    return r;
  },
  "reasoning text contradicts zero": (r) => {
    r.choices[0].message.reasoning_content = "thinking";
    return r;
  },
  "truncated JSON": (r) => {
    r.choices[0].finish_reason = "length";
    return r;
  },
  "missing completion marker": (r) => {
    delete r.choices[0].finish_reason;
    return r;
  },
  "incorrect arithmetic": (r, b) => {
    if (!Array.isArray(b.messages[0].content))
      r.choices[0].message.content = '{"value":525}';
    return r;
  },
  "incorrect visual answer": (r, b) => {
    if (Array.isArray(b.messages[0].content))
      r.choices[0].message.content = '{"color":"blue"}';
    return r;
  },
  "malformed content": (r) => {
    r.choices[0].message.content = "not json";
    return r;
  },
  "all flags ignored and always on": (r) => {
    r.usage.completion_tokens_details.reasoning_tokens = 17;
    return r;
  },
  "all flags ignored and always off": (r) => {
    r.usage.completion_tokens_details.reasoning_tokens = 0;
    return r;
  },
  "unsolicited tool": (r) => {
    r.choices[0].message.tool_calls = [
      { function: { name: "desktop", arguments: '{"commands":"click 1 1"}' } },
    ];
    return r;
  },
};
for (const [name, mutate] of Object.entries(corruptions)) {
  test(`${name} cannot prove a capability`, async () => {
    const { p, scheduler, calls } = harness("effort", mutate);
    const result = await p.probe(route, "k");
    assert.equal(result.status, "unknown");
    assert.equal(result.protocol, undefined);
    assert.ok(calls.length <= 8);
    assert.equal(scheduler.snapshot().active, 0);
  });
}

test("HTTP rejection leases are released; 200 alone never selects a dialect", async () => {
  const scheduler = new WorkScheduler({ capacity: 1 });
  let requests = 0;
  const p = new ReasoningProbe({
    scheduler,
    request: async () => {
      requests++;
      return Response.json(
        { error: { message: "unsupported parameter" } },
        { status: 422 },
      );
    },
  });
  const result = await p.probe(route, "k");
  assert.equal(result.status, "unknown");
  assert.equal(requests, 4);
  assert.equal(scheduler.snapshot().active, 0);
  assert.equal(scheduler.snapshot().queued, 0);
});

test("budget is across candidates, never replenished on a new dialect", async () => {
  const { p, calls } = harness("effort", (r) => {
    // Every candidate claims off even when enabled; must not verify.
    r.usage.completion_tokens_details.reasoning_tokens = 0;
    return r;
  });
  assert.equal((await p.probe(route, "k")).status, "unknown");
  assert.equal(calls.length, 8);
});

test("timeouts return unknown, release leases and do not prevent saving", async () => {
  const scheduler = new WorkScheduler({ capacity: 1 });
  const p = new ReasoningProbe({
    scheduler,
    timeoutMs: 25,
    requestTimeoutMs: 500,
    request: async () => {
      await delay(50);
      return Response.json({});
    },
  });
  const result = await p.probe(route, "k");
  assert.equal(result.reason, "timeout");
  assert.equal(result.status, "unknown");
  assert.equal(scheduler.snapshot().active, 0);
  const config = { modelReasoningCapabilities: p.remember({}, route, "k") };
  assert.equal(apply(route, config), route);
});

test("credential, endpoint and model isolate cache; force bypasses it", async () => {
  const { p, calls } = harness("effort");
  const first = await p.probe(route, "one");
  first.protocol = "poison";
  assert.equal((await p.probe(route, "one")).protocol, "effort");
  assert.equal(calls.length, 3);
  await p.probe(route, "two");
  await p.probe({ ...route, model: "second" }, "two");
  await p.probe({ ...route, base: "https://second.test/v1" }, "two");
  await p.probe(route, "two", { force: true });
  assert.equal(calls.length, 15);
  assert.equal(p.cached(route, "three"), undefined);
});

test("successful and unknown cache entries have bounded distinct lifetimes", async () => {
  let now = Date.now();
  const { p, calls } = harness("effort", (r) => r, { now: () => now });
  await p.probe(route, "k");
  now += 23 * 60 * 60 * 1000;
  await p.probe(route, "k");
  assert.equal(calls.length, 3);
  now += 2 * 60 * 60 * 1000;
  await p.probe(route, "k");
  assert.equal(calls.length, 6);
  const bad = { ...route, status: "unknown", checkedAt: now };
  assert.equal(fresh(bad, route, now + 60001), false);
  assert.equal(fresh({ ...bad, checkedAt: now + 60001 }, route, now), false);
});

test("superseded and duplicate probes neither publish stale results nor multiply work", async () => {
  const scheduler = new WorkScheduler({ capacity: 1 });
  let began;
  const ready = new Promise((resolve) => {
    began = resolve;
  });
  const p = new ReasoningProbe({
    scheduler,
    request: async (_url, init) => {
      const b = JSON.parse(init.body);
      if (b.model === route.model) {
        began();
        await delay(30);
      }
      return Response.json(reply(b, enabled(b) ? 42 : 0));
    },
  });
  const old = p.probe(route, "old");
  const aborted = assert.rejects(old, { name: "AbortError" });
  await ready;
  const next = { ...route, model: "next" };
  const [a, b] = await Promise.all([
    p.probe(next, "new"),
    p.probe(next, "new"),
  ]);
  await aborted;
  assert.deepEqual(a, b);
  assert.equal(a.status, "verified");
  await delay(35);
  assert.equal(p.cached(route, "old"), undefined);
  assert.equal(scheduler.snapshot().active, 0);
  p.clear();
  assert.equal(p.cached(next, "new"), undefined);
});

test("verified routing preserves explicit effort and deliberate work while auto is fast", async () => {
  const { p } = harness();
  await p.probe(route, "k");
  const config = {
    pilotVision: route,
    modelReasoningCapabilities: p.remember({}, route, "k"),
  };
  const auto = currentVision(config);
  assert.equal(auto.effort, "auto");
  assert.deepEqual(completionOptions(auto, "task").chat_template_kwargs, {
    enable_thinking: false,
  });
  assert.deepEqual(completionOptions(auto, "deliberate").chat_template_kwargs, {
    enable_thinking: true,
    reasoning_effort: "low",
  });
  for (const effort of ["none", "high"]) {
    const manual = currentVision({
      ...config,
      pilotVision: { ...route, effort },
    });
    assert.equal(manual.effort, effort);
    assert.deepEqual(
      completionOptions(manual).chat_template_kwargs,
      effort === "none"
        ? { enable_thinking: false }
        : { enable_thinking: true, reasoning_effort: "high" },
    );
  }
  assert.equal(
    resolveVision({ ...route, reasoningProtocol: "template" })
      .reasoningProtocol,
    undefined,
  );
  assert.equal(
    currentVision({ ...config, pilotVision: { ...route, model: "other" } })
      .reasoningProtocol,
    undefined,
  );
  assert.equal(
    currentVision({
      ...config,
      pilotVision: { ...route, base: "https://other.test/v1" },
    }).reasoningProtocol,
    undefined,
  );
  const sibling = routeFor(
    { host: "direct", model: "deepseek-v4-pro", reasoningProtocol: "template" },
    "fast",
  );
  assert.equal(sibling.reasoningProtocol, undefined);
});

test("key rotation invalidates all models at that endpoint, preserving unrelated records", async () => {
  const { p } = harness();
  await p.probe(route, "old");
  const old = p.remember({}, route, "old");
  const sibling = { ...old[0], model: "sibling" };
  const elsewhere = { ...old[0], base: "https://other.test/v1" };
  const config = { modelReasoningCapabilities: [...old, sibling, elsewhere] };
  assert.deepEqual(p.remember(config, route, "new", true), [elsewhere]);
  await p.probe(route, "new");
  const kept = p.remember(config, route, "new", true);
  assert.equal(kept.length, 2);
  assert.equal(
    kept.some((r) => r.model === "sibling"),
    false,
  );
  const accounts = require("../app/pilot/accounts");
  const c = {
    pilotAccounts: [{ ...route, role: "vision", encrypted: "unused" }],
    modelReasoningCapabilities: [...old, sibling, elsewhere],
  };
  accounts.forget(c, accounts.id(accounts.vision(route)));
  assert.deepEqual(c.modelReasoningCapabilities, [elsewhere]);
  assert.equal(accounts.withoutKeys(c).modelReasoningCapabilities, undefined);
});

test("malformed persistent records, unsupported/Ollama models do not trigger traffic or override defaults", async () => {
  const { p, calls } = harness();
  for (const c of [
    {},
    { modelReasoningCapabilities: {} },
    { modelReasoningCapabilities: [null, "bad"] },
  ]) {
    assert.equal(stored(c, route), undefined);
    assert.equal(apply(route, c), route);
  }
  for (const r of [
    { ...route, host: "ollama" },
    { ...route, host: "openai", model: "gpt-4.1" },
    { ...route, host: "openai", model: "gpt-5-pro" },
  ]) {
    assert.equal((await p.probe(r, "k")).reason, "not-probed");
  }
  assert.equal(calls.length, 0);
  const bad = {
    ...route,
    checkedAt: Date.now(),
    status: "verified",
    protocol: "template",
  };
  assert.equal(apply(route, { modelReasoningCapabilities: [bad] }), route);
});

test("known JD deployment probes template first without changing official endpoint behavior", async () => {
  const jd = resolveVision({
    host: "inkling",
    base:
      "https://inference-jdaip-cn-north-1.jdcloud.com/queue-" +
      "a".repeat(32) +
      "/api/predict/deepseek-deployed/v1",
    model: "deepseek-v4.1-flash-1214-dev",
  });
  const { p, calls } = harness("template");
  assert.equal((await p.probe(jd, "k")).status, "verified");
  assert.equal(calls.length, 3);
  assert.equal(protocol(calls[0].body), "template");
  const official = resolveVision({ host: "direct", model: "deepseek-flash" });
  assert.deepEqual(completionOptions(official).thinking, { type: "disabled" });
  assert.deepEqual(fields("deepseek", true), {
    thinking: { type: "enabled" },
    reasoning_effort: "low",
  });
});

test("frozen transports stop using an expired capability without changing manual preference", async () => {
  const { p } = harness();
  await p.probe(route, "k");
  const detected = apply(route, {
    modelReasoningCapabilities: p.remember({}, route, "k"),
  });
  assert.deepEqual(completionOptions(detected).chat_template_kwargs, {
    enable_thinking: false,
  });
  const expired = { ...detected, reasoningExpiresAt: Date.now() - 1 };
  assert.equal(completionOptions(expired).chat_template_kwargs, undefined);
  assert.equal(
    completionOptions(expired, "deliberate").chat_template_kwargs,
    undefined,
  );
  assert.equal(
    completionOptions(expired, "deliberate").reasoning_effort,
    undefined,
  );
  assert.equal(detected.effort, "auto");
});
