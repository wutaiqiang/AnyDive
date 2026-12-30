const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const setup = fs.readFileSync(require.resolve("../app/setup"), "utf8");
const main = fs.readFileSync(require.resolve("../app/main"), "utf8");
function ui(invoke) {
  let selection = {
    host: "compatible",
    model: "demo",
    base: "https://example.test/v1",
    effort: "high",
    line: "cdn",
  };
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id)) elements.set(id, { value: "", hidden: false });
    return elements.get(id);
  };
  $("pilotKey").value = "private-ui-key";
  const context = vm.createContext({
    $,
    anydive: { invoke },
    visionSelection: () => ({ ...selection }),
    isOtherVision: () => true,
    useGatewayTask: () => false,
    pilotZh: () => true,
    visionHost: () => selection.host,
    pilotID: () => selection.model,
    prefs: { pilotVision: selection, gatewayLine: "cdn" },
  });
  vm.runInContext(
    setup.slice(
      setup.indexOf("let reasoningProbeVersion"),
      setup.indexOf("const customSpeechSelection"),
    ),
    context,
  );
  return {
    $,
    context,
    set: (values) => {
      selection = { ...selection, ...values };
    },
  };
}

test("settings probe does not overwrite a manual mode and deduplicates a pending save", async () => {
  let resolve;
  let count = 0;
  const h = ui((name, args) => {
    assert.equal(name, "pilotReasoningProbe");
    assert.equal(args.effort, "high");
    count++;
    return new Promise((r) => {
      resolve = r;
    });
  });
  const one = h.context.probeThinking();
  const two = h.context.probeThinking();
  resolve({ status: "verified", protocol: "template", durationMs: 42 });
  assert.equal(await one, true);
  assert.equal(await two, true);
  assert.equal(count, 1);
  assert.match(h.$("reasoningProbeResult").textContent, /已验证/);
  assert.equal(h.context.visionSelection().effort, "high");
  assert.equal(h.$("probeReasoning").disabled, false);
});

test("editing connection or closing settings discards late results and cancels requests", async () => {
  const calls = [];
  let resolve;
  const h = ui((_, args) => {
    calls.push(args);
    if (args.cancel) return Promise.resolve(null);
    return new Promise((r) => {
      resolve = r;
    });
  });
  const pending = h.context.probeThinking();
  h.set({ model: "second" });
  h.context.clearReasoningProbe();
  resolve({ status: "verified", protocol: "template" });
  assert.equal(await pending, false);
  assert.equal(calls[1].cancel, true);
  assert.equal(h.$("reasoningProbeResult").textContent, "");
  const next = h.context.probeThinking();
  h.$("settings").hidden = true;
  resolve({ status: "verified", protocol: "template" });
  assert.equal(await next, false);
});

test("failed capability checks still allow save, with no provider error/secret displayed", async () => {
  const h = ui(async () => {
    throw Error("private provider response");
  });
  assert.equal(await h.context.probeThinking(), true);
  assert.match(h.$("reasoningProbeResult").textContent, /未确认/);
  assert.equal(
    h.$("reasoningProbeResult").textContent.includes("private"),
    false,
  );
  assert.match(
    setup,
    /pilotProfile\(\) && !remove && !\(await probeThinking\(\)\)/,
  );
});

test("main process uses normalized scoped credentials and never accepts renderer evidence", async () => {
  const routes = require("../app/pilot/routes");
  const { ReasoningProbe } = require("../app/pilot/reasoning-probe");
  let handler,
    calls = 0;
  const reasoningProbe = new ReasoningProbe({
    request: async (_, init) => {
      calls++;
      assert.equal(init.headers.Authorization, "Bearer entered");
      const body = JSON.parse(init.body);
      return Response.json({
        choices: [
          {
            finish_reason: "stop",
            message: {
              role: "assistant",
              content: Array.isArray(body.messages[0].content)
                ? '{"color":"red"}'
                : '{"value":524}',
            },
          },
        ],
        usage: {
          completion_tokens_details: {
            reasoning_tokens: body.reasoning_effort === "none" ? 0 : 10,
          },
        },
      });
    },
  });
  const context = vm.createContext({
    ipcMain: {
      handle: (name, callback) => {
        assert.equal(name, "pilotReasoningProbe");
        handler = callback;
      },
    },
    checkBarSender: (event) => assert.equal(event.sender, "bar"),
    routes,
    reasoningProbe,
    reasoningCapabilities: require("../app/pilot/reasoning-probe"),
    config: {},
    visionKey: (_r, entered) => entered || "saved",
    directEnvironment: () => false,
  });
  const start = main.indexOf('ipcMain.handle("pilotReasoningProbe"');
  const end = main.indexOf('ipcMain.handle("pilotCatalog"', start);
  vm.runInContext(main.slice(start, end), context);
  const input = {
    host: "compatible",
    model: "demo",
    base: "https://example.test/v1/",
    key: "entered",
    reasoningProtocol: "template",
    evidence: { textReasoning: 0 },
    status: "verified",
  };
  const result = await handler({ sender: "bar" }, input);
  assert.equal(result.protocol, "effort");
  assert.equal(result.base, "https://example.test/v1");
  assert.equal(calls, 3);
  assert.equal(JSON.stringify(result).includes("entered"), false);
  assert.equal((await handler({ sender: "bar" }, input)).protocol, "effort");
  assert.equal(calls, 3);
  await handler({ sender: "bar" }, { ...input, force: true });
  assert.equal(calls, 6);
  await assert.rejects(handler({ sender: "untrusted" }, input));
});

test("environment credentials do not apply an unsaved or previous-process probe", () => {
  const routes = require("../app/pilot/routes");
  const r = routes.resolveVision({ host: "direct", model: "deepseek-flash" });
  const record = {
    ...r,
    checkedAt: Date.now(),
    status: "verified",
    protocol: "template",
    evidence: { textReasoning: 0, imageReasoning: 0, thinkingReasoning: 10 },
  };
  let cached;
  const config = { pilotVision: r };
  const context = vm.createContext({
    routes,
    reasoningCapabilities: require("../app/pilot/reasoning-probe"),
    reasoningProbe: { cached: () => cached },
    config,
    directEnvironment: () => true,
    process: { env: { DEEPSEEK_API_KEY: "environment-test-key" } },
  });
  const start = main.indexOf("function activeReasoningCapability");
  const end = main.indexOf("const pilotProfile", start);
  vm.runInContext(main.slice(start, end), context);
  cached = record;
  assert.equal(context.activeReasoningCapability(r), undefined);
  config.modelReasoningCapabilities = [record];
  assert.equal(context.activeReasoningCapability(r).protocol, "template");
  cached = undefined;
  assert.equal(context.activeReasoningCapability(r), undefined);
  cached = { ...record, checkedAt: record.checkedAt + 1 };
  assert.equal(context.activeReasoningCapability(r), undefined);
});
