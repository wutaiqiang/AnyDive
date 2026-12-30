const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ChatHistory } = require("../app/pilot/chat-history");
const base = { model: "test", instructions: "fixed rules" };
const times = { taskId: 1, revision: 1, screen: 1 };
const call = (id, args = { commands: "observe" }) => ({
  role: "assistant",
  content: null,
  tool_calls: [
    {
      id,
      type: "function",
      function: { name: "desktop", arguments: JSON.stringify(args) },
    },
  ],
});
const output = (id, text = '{"verified":false}') => [
  { type: "custom_tool_call_output", call_id: id, output: text },
];

test("a real matching receipt creates a complete pair, including a format failure", () => {
  const h = new ChatHistory();
  assert.deepEqual(h.prepare(base, { ...times }), []);
  h.remember(call("a", { commands: 'expect "done"' }));
  const rows = h.prepare(
    base,
    { ...times },
    output("a", "No actions executed: empty batch"),
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].tool_calls[0].id, rows[1].tool_call_id);
  assert.equal(rows[1].content, "No actions executed: empty batch");
  assert.deepEqual(h.prepare(base, { ...times }), rows);
});

test("only two exact pairs survive, and callers cannot mutate retained records", () => {
  const h = new ChatHistory();
  h.prepare(base, { ...times });
  let rows;
  for (const id of ["a", "b", "c"]) {
    h.remember(call(id));
    rows = h.prepare(base, { ...times }, output(id));
  }
  assert.deepEqual(
    rows.filter((r) => r.role === "tool").map((r) => r.tool_call_id),
    ["b", "c"],
  );
  rows[0].tool_calls[0].id = "forged";
  assert.equal(h.prepare(base, { ...times })[0].tool_calls[0].id, "b");
});

test("changed goal/configuration or unmatched receipt cannot reuse an old pending call", () => {
  for (const changed of [{ taskId: 2 }, { revision: 2 }, { screen: 2 }]) {
    const h = new ChatHistory();
    h.prepare(base, { ...times });
    h.remember(call("a"));
    assert.deepEqual(
      h.prepare(base, { ...times, ...changed }, output("a")),
      [],
    );
  }
  const h = new ChatHistory();
  h.prepare(base, { ...times });
  h.remember(call("a"));
  assert.deepEqual(h.prepare(base, { ...times }, output("wrong")), []);
  h.remember(call("b"));
  assert.deepEqual(
    h.prepare(
      { ...base, instructions: "new rules" },
      { ...times },
      output("b"),
    ),
    [],
  );
});

test("oversized receipts and memory-only work do not accumulate hidden history", () => {
  const h = new ChatHistory();
  h.prepare(base, { ...times });
  h.remember(call("a"));
  assert.deepEqual(
    h.prepare(base, { ...times }, output("a", "x".repeat(15000))),
    [],
  );
  h.remember(call("b"));
  assert.deepEqual(
    h.prepare({ ...base, memoryOnly: true }, { ...times }, output("b")),
    [],
  );
});

test("late completions cannot enter a newer request or a closed session", () => {
  const h = new ChatHistory();
  h.prepare(base, { ...times });
  const old = h.generation;
  h.prepare(base, { ...times, taskId: 2 });
  h.remember(call("stale"), old);
  assert.equal(h.pending, null);
  const active = h.generation;
  h.clear();
  h.remember(call("closed"), active);
  assert.equal(h.pending, null);
});

test("background summaries preserve task pairs; changed capabilities clear them", () => {
  const h = new ChatHistory();
  h.prepare(base, { ...times });
  h.remember(call("a"));
  const generation = h.generation;
  h.prepare({ ...base, memoryOnly: true }, {});
  assert.equal(h.generation, generation);
  assert.equal(h.prepare(base, { ...times }, output("a")).length, 2);
  assert.deepEqual(h.prepare({ ...base, allowInk: true }, { ...times }), []);
});
