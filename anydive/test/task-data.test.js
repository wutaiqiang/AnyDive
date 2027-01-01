const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");
const { InputArbiter } = require("../app/harness/input-arbiter");
const { run, transform } = require("../app/pilot/task-data");
const { intent, tool } = require("../app/task-data-tool");
const { parseCollection } = require("../app/browser-task-dom");
const collect = {
  action: "collect_links",
  key: "",
  keys: [],
  limit: 8,
  operations: [],
};
const derived = {
  action: "transform",
  key: "draft",
  keys: ["one"],
  limit: 8,
  operations: [],
};
const coverage = {
  scope: "loaded-top-document",
  truncated: false,
  reason: "",
  omittedFrames: 0,
};
const provenance = {
  bindingId: "a".repeat(32),
  page: "https://example.test/news",
  coverage,
};
const sample = () => ({
  status: "collected",
  records: [
    { title: "中国新闻", url: "https://example.test/news?a=1&b=2#正文" },
    { title: "世界新闻", url: "https://example.test/other?x=2#详情" },
  ],
  provenance,
  durationMs: 7,
});
function fixture() {
  const bus = new HarnessBus();
  bus.beginGoal("Collect links for later use");
  const reports = [],
    controller = new AbortController();
  const context = {
    bus,
    token: bus.goalToken(),
    signal: controller.signal,
    frame: 42,
    check() {},
    env: {
      collectBrowserTask: async () => sample(),
      diagnose: (_, row) => reports.push(row),
    },
  };
  const put = (key, value) =>
    bus.putTaskMaterial({ key, value }, { source: "clipboard" }, context.token);
  return { bus, context, reports, controller, put };
}
test("typed data calls are bounded, explicit, and cannot carry code or selectors", () => {
  assert.deepEqual(intent(collect), collect);
  assert.equal(tool.strict, true);
  for (const bad of [
    { ...collect, script: "fetch('x')" },
    { ...collect, selector: "a" },
    { ...collect, limit: 33 },
    { ...collect, keys: ["one"] },
    { ...derived, keys: [] },
    { ...derived, key: "../../private" },
    { ...derived, operations: [{ op: "eval", field: "value", value: "x" }] },
    {
      ...derived,
      operations: [{ op: "sort", field: "value", value: "random" }],
    },
  ])
    assert.throws(() => intent(bad), /task_data/);
});
test("mixed collection and filtering returns task_data-specific repair without silently changing the request", () => {
  const input = {
    action: "collect_links",
    key: "home_links",
    keys: [],
    limit: 32,
    operations: [{ op: "filter", field: "title", value: "中国" }],
  };
  const before = structuredClone(input);
  assert.throws(
    () => intent(input),
    (error) => {
      assert.equal(error.code, "task-data-format");
      assert.match(
        error.recovery,
        /Correct the task_data arguments, not desktop commands/,
      );
      assert.match(error.recovery, /exact material keys/);
      assert.match(error.recovery, /silently drop the filter/);
      assert.equal(
        require("../app/pilot/protocol-feedback").feedback(error),
        error.recovery,
      );
      const example = JSON.parse(
        error.recovery.match(/Example: (\{[^}]+\})/)[1],
      );
      assert.deepEqual(intent(example), { ...collect, limit: 32 });
      return true;
    },
  );
  assert.deepEqual(input, before);
});
test("page parser retains exact full links but drops injected fields and invalid bindings", () => {
  const value = {
    version: 1,
    kind: "links",
    url: "https://example.test/?q=1#hash",
    documentRevision: 123,
    records: sample().records,
    coverage,
  };
  value.records[0].script = "not executable";
  const result = parseCollection(JSON.stringify(value), "links", 8);
  assert.equal(result.records[0].url, value.records[0].url);
  assert.equal(result.records[0].script, undefined);
  for (const patch of [
    { version: 2 },
    { kind: "page" },
    { url: "file:///tmp/a" },
    { url: "https://user:password@example.test" },
    { records: Array(9).fill(value.records[0]) },
    { coverage: { ...coverage, scope: "full-site" } },
    { documentRevision: -1 },
  ])
    assert.equal(
      parseCollection(JSON.stringify({ ...value, ...patch }), "links", 8),
      null,
    );
  assert.equal(parseCollection("x".repeat(180001), "links", 8), null);
});
test("collection immediately publishes exact retained results without input lease or task completion", async () => {
  const f = fixture(),
    arbiter = new InputArbiter();
  const lease = await arbiter.acquire({ source: "other-hand" });
  try {
    f.context.env.inputArbiter = arbiter;
    const receipt = await run(collect, f.context);
    assert.equal(receipt.status, "collected");
    assert.equal(receipt.items.length, 2);
    assert.equal(arbiter.active.source, "other-hand");
    assert.equal(arbiter.queue.length, 0);
    const data = f.bus.taskMaterials(f.context.token, receipt.items[0].key)
      .items[0];
    assert.equal(JSON.parse(data.value).url, sample().records[0].url);
    assert.equal(data.source, "browser-dom");
    assert.equal(data.state, "collected");
    assert.equal(data.provenance.bindingId, provenance.bindingId);
    assert.equal(f.bus.goalCurrent().status, "active");
    assert.equal(f.reports.filter((r) => r.state === "stored").length, 2);
    assert.equal(f.reports.at(-1).status, "collected");
    assert(!JSON.stringify(f.reports).includes("example.test"));
    const again = await run(collect, f.context);
    assert.deepEqual(again.items, receipt.items);
    assert.equal(f.bus.taskMaterials(f.context.token).version, 2);
  } finally {
    lease.release();
  }
});
test("transform composes local operations and maps exact key/version provenance", async () => {
  const f = fixture();
  f.put(
    "one",
    JSON.stringify([
      { title: "中国 B", url: "https://example.test/2?q=1#b" },
      { title: "中国 A", url: "https://example.test/1?q=1#a" },
      { title: "世界", url: "https://example.test/3" },
      { title: "中国 A", url: "https://example.test/1?q=1#a" },
    ]),
  );
  const args = {
    ...derived,
    operations: [
      { op: "filter", field: "title", value: "中国" },
      { op: "dedupe", field: "url", value: "" },
      { op: "sort", field: "title", value: "asc" },
      { op: "format", field: "value", value: "{title} {url}" },
    ],
  };
  const receipt = await run(intent(args), f.context);
  assert.equal(receipt.status, "stored");
  assert.equal(receipt.count, 2);
  assert.equal(
    receipt.value,
    "中国 A https://example.test/1?q=1#a\n中国 B https://example.test/2?q=1#b",
  );
  const row = f.bus.taskMaterials(f.context.token, "draft").items[0];
  assert.deepEqual(row.provenance, {
    inputs: [{ key: "one", version: 1 }],
    operation: "builtin-transform",
  });
  assert.equal(row.state, "derived");
  assert.equal(f.bus.goalCurrent().status, "active");
});
test("transform preserves scalar/custom fields, bounds total input without silently slicing it", () => {
  const rows = [
    { key: "scalar", version: 1, value: "2027" },
    {
      key: "data",
      version: 2,
      value: JSON.stringify([
        {
          title: "A",
          extra: { label: "keep" },
          inputs: [{ key: "spoof", version: 7 }],
        },
        false,
        null,
      ]),
    },
  ];
  const { records } = JSON.parse(transform(rows, [], 8).value);
  assert.equal(records[0].value, "2027");
  assert.deepEqual(records[1].extra, { label: "keep" });
  assert.deepEqual(records[1].inputs, [{ key: "data", version: 2 }]);
  assert.equal(records[2].value, "false");
  assert.equal(records[3].value, "null");
  const long = (n) => [
    {
      key: "many",
      version: 1,
      value: JSON.stringify(
        Array.from({ length: n }, (_, i) => ({ title: String(i) })),
      ),
    },
  ];
  const result = transform(
    long(100),
    [{ op: "filter", field: "title", value: "99" }],
    8,
  );
  assert.equal(
    JSON.parse(result.value).records[0].title,
    "99",
    "not silently clipped at row 64",
  );
  assert.throws(() => transform(long(257), [], 8), /bounded transform/);
  assert.equal(transform(long(30), [], 8).truncated, true);
  assert.throws(
    () =>
      transform(
        rows,
        [
          { op: "format", field: "value", value: "{value}" },
          { op: "dedupe", field: "value", value: "" },
        ],
        8,
      ),
    /last operation/,
  );
});
test("duplicate rows preserve distinct provenance only once", () => {
  const rows = [
    {
      key: "a",
      version: 1,
      value: JSON.stringify([{ url: "x" }, { url: "x" }]),
    },
    { key: "b", version: 2, value: JSON.stringify({ url: "x" }) },
  ];
  const { records } = JSON.parse(
    transform(rows, [{ op: "dedupe", field: "url", value: "" }], 8).value,
  );
  assert.equal(records.length, 1);
  assert.deepEqual(records[0].inputs, [
    { key: "a", version: 1 },
    { key: "b", version: 2 },
  ]);
});
test("zero matches and invalid formatting do not destroy a previously prepared draft", async () => {
  const f = fixture();
  f.put("one", "keep");
  f.put("draft", "old message");
  const empty = await run(
    {
      ...derived,
      operations: [
        { op: "filter", field: "value", value: "absent" },
        { op: "format", field: "value", value: "{value}" },
      ],
    },
    f.context,
  );
  assert.equal(empty.status, "empty");
  const blank = await run(
    {
      ...derived,
      operations: [{ op: "format", field: "value", value: "{title}" }],
    },
    f.context,
  );
  assert.equal(blank.status, "unavailable");
  assert.match(blank.reason, /empty output/);
  assert.equal(
    f.bus.taskMaterials(f.context.token, "draft").items[0].value,
    "old message",
  );
});
test("only consumed material versions invalidate deterministic work, not unrelated publications", async () => {
  for (const related of [false, true]) {
    const f = fixture();
    f.put("one", "retained");
    let checks = 0;
    f.context.check = () => {
      if (++checks === 2) f.put(related ? "one" : "other", "new data");
    };
    const result = await run(derived, f.context);
    assert.equal(result.status, related ? "unavailable" : "stored");
    if (related) assert.equal(result.reason, "input-material-changed");
  }
});
test("capacity preserves existing results and returns partial saved prefix rather than restarting", async () => {
  const f = fixture();
  for (let i = 0; i < 47; i++) f.put("prior-" + i, "existing " + i);
  const result = await run(collect, f.context);
  assert.equal(result.status, "partial");
  assert.equal(result.items.length, 1);
  assert.equal(result.missing, 1);
  assert.equal(f.bus.taskMaterials(f.context.token).total, 48);
  assert.equal(
    f.bus.taskMaterials(f.context.token, "prior-0").items[0].value,
    "existing 0",
  );
});
test("aborted/obsolete collection cannot write into a changed goal or revive old work", async () => {
  for (const cancel of [true, false]) {
    const f = fixture();
    let resolve;
    f.context.env.collectBrowserTask = () => new Promise((r) => (resolve = r));
    const pending = run(collect, f.context);
    if (cancel) f.controller.abort();
    else f.bus.replaceGoal("New independent task");
    resolve(sample());
    if (cancel) await assert.rejects(pending, { name: "AbortError" });
    else {
      const r = await pending;
      assert.equal(r.items.length, 0);
      assert.equal(r.missing, 2);
    }
    assert.equal(f.bus.taskMaterials(f.bus.goalToken()).total, 0);
  }
});
test("unavailable adapters and diagnostic failures do not add task-stop gates", async () => {
  const f = fixture();
  f.context.env.collectBrowserTask = async () => ({
    status: "unavailable",
    reason: "disabled",
  });
  assert.equal((await run(collect, f.context)).reason, "disabled");
  f.context.env.collectBrowserTask = async () => sample();
  f.context.env.diagnose = () => {
    throw Error("logging failed");
  };
  assert.equal((await run(collect, f.context)).status, "collected");
  assert.equal(f.bus.goalCurrent().status, "active");
});

test("Responses tool inventory exposes data operations only with task authority", () => {
  const { Transport } = require("../app/pilot/transport");
  const wire = new Transport("test-only");
  for (const allowed of [false, true]) {
    const request = wire.requestOptions({
      model: "test",
      allowTaskMaterials: true,
      allowTaskTools: allowed,
    });
    const data = request.tools.find((r) => r.name === "task_data");
    assert.equal(!!data, allowed);
    if (allowed) assert.deepEqual(data, { type: "function", ...tool });
    assert.equal(request.allowTaskTools, undefined);
    assert(request.tools.some((r) => r.name === "task_material"));
  }
});
test("chat-completions publishes the same bounded schema instead of a browser-code escape hatch", async () => {
  const { ChatTransport } = require("../app/windows/chat");
  const { endpoint } = require("../app/local-services");
  let request;
  const wire = new ChatTransport(
    endpoint("studio", {}),
    "",
    async (_url, { body }) => {
      request = JSON.parse(body);
      return Response.json({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              tool_calls: [
                {
                  id: "data",
                  type: "function",
                  function: {
                    name: "task_data",
                    arguments: JSON.stringify(collect),
                  },
                },
              ],
            },
          },
        ],
      });
    },
  );
  const result = await wire.send(
    { model: "test", instructions: "Collect", allowTaskTools: true },
    [],
    () => [
      {
        role: "user",
        content: [{ type: "input_text", text: "Save current links" }],
      },
    ],
    new AbortController().signal,
    {},
  );
  assert.deepEqual(
    request.tools.find((r) => r.function.name === "task_data"),
    { type: "function", function: tool },
  );
  assert.equal(result.output[0].name, "task_data");
  assert.deepEqual(JSON.parse(result.output[0].arguments), collect);
});

test("time labels and DOM positions are retained as evidence, never silently promoted to publication ranking", () => {
  const value = {
    version: 1,
    kind: "links",
    url: "https://example.test/list",
    documentRevision: 9,
    records: [
      {
        title: "News",
        url: "https://example.test/a",
        position: 1,
        timeEvidence: {
          text: "今天更新",
          datetime: "2026-12-30",
          published: true,
        },
        publishedAt: "made-up",
      },
    ],
    coverage,
  };
  const parsed = parseCollection(JSON.stringify(value), "links", 8);
  assert.deepEqual(parsed.records[0].timeEvidence, {
    text: "今天更新",
    datetime: "2026-12-30",
  });
  assert.equal(parsed.records[0].publishedAt, undefined);
  assert.equal(
    parsed.coverage.ordering,
    "document-order-not-publication-order",
  );
  value.records[0].timeEvidence.text = "x".repeat(201);
  assert.equal(parseCollection(JSON.stringify(value), "links", 8), null);
});
