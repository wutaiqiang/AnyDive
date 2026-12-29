const test = require("node:test");
const assert = require("node:assert/strict");
const { parse, planBatch } = require("../app/pilot/dsl");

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
