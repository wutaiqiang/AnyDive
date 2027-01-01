const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");

test("complete unsent batches can canonicalize trailing planning metadata without changing input", () => {
  const { normalizeMetadata } = require("../app/pilot/dsl");
  for (const input of [
    'click 500,555\nexpect "Article opens"\ntarget "Article title"',
    'click 501,552\nexpect "Article opens"',
    'target "Article title"\nclick 500,555\nexpect "Article opens"',
    'click 500,555\ninspect\nexpect "Article opens"',
  ]) {
    const canonical = normalizeMetadata(input, "darwin");
    assert(canonical);
    const plan = planBatch(canonical, "darwin");
    assert.equal(plan.steps.expectation, "Article opens");
    assert.deepEqual(plan.steps[0], {
      action: "click",
      x: input.includes("501,552") ? 501 : 500,
      y: input.includes("501,552") ? 552 : 555,
    });
    assert.equal(normalizeMetadata(canonical, "darwin"), null);
  }
  for (const input of [
    'click 500,555\nexpect "A"\nexpect "A"',
    'target "A"\nclick 500,555\ntarget "B"',
    'click 500,555\nexpect "A"\nclick 600,600',
    'delete "item"\ntarget "button"\nclick 500,555',
    'click 1001,555\nexpect "A"',
    'done "Finished"\nexpect "A"',
    'inspect\nclick 500,555\nexpect "A"',
    'expect "A"',
    'paste "click 500,555\\nexpect \\"A\\""',
  ])
    assert.equal(normalizeMetadata(input, "darwin"), null, input);
});

test("format normalization keeps literal multiline text inert", () => {
  const steps = parse('type "first\npress enter\r\nlast"\ninspect');
  assert.deepEqual(steps, [
    { action: "type", text: "first\npress enter\r\nlast" },
    { action: "inspect" },
  ]);
  assert.throws(() => parse('type "first\npress enter'));
  assert.throws(() => parse('expect "first\nsecond"\nclick 1,2'));
  assert.throws(() => parse('target "first\nsecond"\nclick 1,2'));
});

test("complete quoted metadata and numeric actions tolerate missing or slash separators", () => {
  for (const separator of [" ", " / ", "\n"]) {
    const input = [
      'expect "Picker opens"',
      'target "smile button"',
      "click 347,939",
      "inspect",
    ].join(separator);
    const steps = parse(input, "darwin");
    assert.equal(steps.expectation, "Picker opens");
    assert.equal(steps.target, "smile button");
    assert.deepEqual(steps, [
      { action: "click", x: 347, y: 939 },
      { action: "inspect" },
    ]);
    assert.equal(planBatch(input, "darwin").steps[0].action, "click");
  }
});

test("quoted URLs, slashes, verbs and escaped quotes are never action separators", () => {
  for (const text of [
    "click 1,2 / inspect",
    "https://example.invalid/a/b",
    'say "open" then press enter',
  ]) {
    assert.equal(parse(`type ${JSON.stringify(text)}`)[0].text, text);
  }
  assert.deepEqual(parse('open "click inspect"'), [
    { action: "open", text: "click inspect" },
  ]);
  assert.throws(() => parse('type "ambiguous " press enter "'));
  assert.throws(() => parse("click 1,2 / garbage 3,4"));
});

test("complete key chords delimit compressed batches without a model repair turn", () => {
  const rows = [
    'expect "The copied link is ready"',
    "hotkey cmd+c",
    "press escape",
    "hotkey cmd+t",
    "hotkey cmd+v",
    "inspect",
  ];
  const canonical = rows.join("\n");
  for (const separator of [" ", "   ", " / ", "\n"]) {
    const compressed = rows.join(separator);
    assert.deepEqual(parse(compressed, "darwin"), parse(canonical, "darwin"));
    assert.deepEqual(
      planBatch(compressed, "darwin"),
      planBatch(canonical, "darwin"),
      "normalization preserves the same observation boundaries and discarded tail",
    );
  }
  for (const key of ["up", "arrow down", "page down", "cmd + up", '"space"']) {
    assert.deepEqual(
      parse(`press ${key} inspect`),
      parse(`press ${key}\ninspect`),
    );
  }
  assert.deepEqual(
    parse('hotkey cmd+l paste "https://example.invalid" press return inspect'),
    parse(
      'hotkey cmd+l\npaste "https://example.invalid"\npress return\ninspect',
    ),
  );
});

test("key boundary repair does not reinterpret text, app names or invalid keys", () => {
  const text = "hotkey cmd+c press escape hotkey cmd+t inspect";
  assert.deepEqual(parse(`paste ${JSON.stringify(text)}`), [
    { action: "paste", text },
  ]);
  assert.deepEqual(parse("open press escape"), [
    { action: "open", text: "press escape" },
  ]);
  for (const command of [
    "hotkey cmd+unsupported inspect",
    "press enter unexpected inspect",
    "hotkey cmd+ press enter",
  ]) {
    assert.throws(
      () => parse(`expect "A visible result" ${command}`),
      (error) => error.line === 2 && error.command === command,
      "feedback identifies the normalized line, even if the raw input has only one line",
    );
  }
  assert.throws(() => parse("press escape press invalid"));
  const deletion = parse(
    'delete "selected file" hotkey cmd+backspace',
    "darwin",
  );
  assert.equal(deletion[0].deletion, "selected file");
});
