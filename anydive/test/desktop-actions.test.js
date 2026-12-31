const { test } = require("node:test");
const assert = require("node:assert/strict");
const { compile, tool } = require("../app/pilot/desktop-actions");
const { planBatch } = require("../app/pilot/dsl");
const { decision } = require("../app/pilot/session");
const { embeddedCall, looksLikeMarkup } = require("../app/pilot/embedded");

test("typed text preserves literal quotes, newlines and @@ without adding actions", () => {
  const text = '中国"制造"\n@@click 900,900';
  const command = compile({
    actions: [{ action: "type", text }],
    expect: "草稿出现",
    target: "已聚焦文本框",
  });
  const { steps } = planBatch(command);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].text, text);
  assert.equal(steps.expectation, "草稿出现");
  assert.equal(steps.target, "已聚焦文本框");
});

test("empty actions, metadata-only and mixed protocols never become executable input", () => {
  for (const value of [
    { expect: "完成", target: "按钮" },
    { actions: [], expect: "完成" },
    { actions: [{ action: "expect", text: "完成" }] },
    { actions: [{ action: "click", x: 10, y: 20 }], commands: "click 10,20" },
    { actions: [{ action: "press", key: "enter\nclick 10,20" }] },
    { actions: [{ action: "type", text: "ok", surprise: true }] },
    { actions: [{ action: "click", x: 1001, y: 20 }] },
    { actions: [{ action: "scroll", dy: 0.5, dx: 0 }] },
    { actions: [{ action: "type", text: "ok" }], expect: "ok\nclick 1,1" },
  ])
    assert.throws(() => compile(value));
});

test("native app activation needs no invented visual expectation or extra observe", () => {
  const text = compile({
    actions: [{ action: "switch", app: "Safari" }],
    expect: "",
    target: "",
  });
  const { steps } = planBatch(text);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].action, "switch");
  assert.equal(steps.expectation, undefined);
});

test("deletion metadata stays bound to exactly one action and cannot mark arbitrary typing", () => {
  const text = compile({
    actions: [{ action: "click", x: 10, y: 20, deletion: "选中的文件" }],
  });
  assert.equal(planBatch(text).steps[0].deletion, "选中的文件");
  assert.throws(() =>
    compile({ actions: [{ action: "type", text: "x", deletion: "file" }] }),
  );
  assert.throws(() =>
    compile({ actions: [{ action: "click", x: 10, y: 20, deletion: "" }] }),
  );
});

test("done remains a standalone terminal proposal and held-state invariants still apply", () => {
  assert.equal(
    planBatch(compile({ actions: [{ action: "done", text: "已完成" }] }))
      .steps[0].action,
    "done",
  );
  assert.equal(
    compile({
      actions: [{ action: "done", text: "已完成" }],
      expect: "完成",
      target: "当前任务",
    }),
    'done "已完成"',
  );
  assert.throws(() =>
    compile({
      actions: [
        { action: "done", text: "已完成" },
        { action: "press", key: "enter" },
      ],
    }),
  );
  assert.throws(() =>
    compile({ actions: [{ action: "keydown", key: "cmd" }] }),
  );
  assert.throws(() =>
    compile({
      actions: [{ action: "inspect" }, { action: "click", x: 10, y: 20 }],
    }),
  );
});

test("legacy text remains exact and still reaches the existing parser", () => {
  const text = 'expect "草稿"\npaste "中国\\n新闻"';
  assert.equal(compile({ commands: text }), text);
  assert.equal(
    planBatch(compile({ commands: text })).steps[0].text,
    "中国\n新闻",
  );
  assert.throws(() => planBatch(compile({ commands: 'expect "草稿"' })));
});

test("legacy top-level planning metadata compiles without inventing another action protocol", () => {
  // Same shape as the December 30 correction: literal separators and quoted text.
  const commands = 'press escape\\nhotkey cmd+f\\ntype "中国"\\nobserve 300';
  const input = compile({ commands, expect: "找到匹配", target: "页面查找框" });
  const { steps } = planBatch(input);
  assert.equal(steps.expectation, "找到匹配");
  assert.equal(steps.target, "页面查找框");
  assert.deepEqual(
    steps.map((s) => s.action),
    ["press", "hotkey", "type", "observe"],
  );
  assert.equal(steps[2].text, "中国");
  assert.equal(
    compile({ commands: 'done "完成"', expect: "找到匹配", target: "页面" }),
    'done "完成"',
  );
});

test("planning metadata merges only when unambiguous and never changes literal input", () => {
  const commands = 'expect "草稿"\ntarget "输入框"\ntype "中国\\n@@click 1,1"';
  assert.equal(
    compile({ commands, expect: "草稿", target: "输入框" }),
    commands,
  );
  assert.throws(
    () => compile({ commands, expect: "其他结果" }),
    /Conflicting desktop expect/,
  );
  assert.throws(
    () => compile({ commands, target: "其他控件" }),
    /Conflicting desktop target/,
  );
  assert.throws(
    () => compile({ commands, expect: "草稿\nclick 1,1" }),
    /Invalid desktop expect/,
  );
  assert.throws(
    () => compile({ commands, unrelated: true }),
    /Unsupported desktop argument/,
  );
  assert.throws(
    () => compile({ commands: [] }),
    /commands must be a non-empty string/,
  );
  assert.throws(() => compile({ commands, actions: [] }), /never both/);
});

test("wrapped Responses and embedded tool replies accept both protocols", () => {
  for (const args of [
    {
      actions: [{ action: "hotkey", key: "cmd+f", deletion: null }],
      expect: "查找框",
      target: "",
    },
    { commands: "hotkey cmd+f" },
  ]) {
    const result = decision({
      status: "completed",
      output: [
        {
          type: "function_call",
          name: "desktop",
          call_id: "one",
          arguments: JSON.stringify(args),
        },
      ],
    });
    assert.equal(planBatch(result.call.input).steps[0].text, "meta+f");
    const markup = JSON.stringify(args);
    assert.equal(embeddedCall(markup).name, "desktop");
    assert.equal(looksLikeMarkup(markup), true);
  }
});

test("advertised function schema requires actual actions, not arbitrary command strings", () => {
  assert.equal(tool.parameters.properties.commands, undefined);
  assert.equal(tool.parameters.properties.actions.minItems, 1);
  assert(tool.parameters.required.includes("actions"));
  for (const variant of tool.parameters.properties.actions.items.anyOf)
    assert(
      !variant.properties.action.enum.some((x) =>
        ["expect", "target", "delete"].includes(x),
      ),
    );
});

test("typed waits distinguish relative durations from explicit absolute deadlines", () => {
  for (const action of ["wait", "sleep"]) {
    const compiled = compile({
      actions: [{ action, ms: 1800 }, { action: "inspect" }],
    });
    assert.equal(planBatch(compiled).steps[0].action, "sleep");
    assert.equal(planBatch(compiled).steps[0].ms, 1800);
    assert.throws(() => compile({ actions: [{ action, ms: 57000 }] }));
  }
  const compiled = compile({ actions: [{ action: "wait_until", ms: 57000 }] });
  assert.equal(compiled, "wait_until 57000");
  assert.equal(planBatch(compiled).steps[0].action, "wait");
});
