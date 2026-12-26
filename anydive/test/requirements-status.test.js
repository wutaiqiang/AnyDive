const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { validate, render, counts } = require("../scripts/requirements-status");
const data = require("../docs/requirements-ledger.json");
const copy = () => structuredClone(data);

test("atomic requirement inventory has unique stable IDs, acceptance criteria and real evidence links", () => {
  validate(data);
  assert.equal(data.groups.length, 12);
  assert(data.requirements.length > 100);
  const summary = counts(data.requirements);
  assert.equal(summary.total, summary.path + summary.partial + summary.missing);
  assert.equal(summary.nativePending, summary.total);
  for (const id of ["SRC-06", "GOAL-13", "GAME-12", "UI-13", "OPS-14"])
    assert(data.requirements.some((row) => row.id === id));
});

test("generated index is current and cannot turn test counts into native acceptance", () => {
  const markdown = render(data);
  assert.equal(
    fs.readFileSync(
      path.join(__dirname, "../docs/requirements-ledger_zh.md"),
      "utf8",
    ),
    markdown,
  );
  assert.match(markdown, /不是已验收数量/);
  assert.match(markdown, /不是该条所有行为已自动通过的证明/);
  assert.match(markdown, /Mac 待验/);
  assert.doesNotMatch(markdown, /100%|全部完成/);
});

test("inventory rejects vanished evidence, duplicate IDs, missing tests and blanket done flags", () => {
  for (const mutate of [
    (value) => value.requirements.push(value.requirements[0]),
    (value) => {
      value.requirements[0].code = ["app/no-such-code.js"];
    },
    (value) => {
      value.requirements[0].tests = [];
    },
    (value) => {
      value.requirements[0].tests = ["app/scene-watch.js"];
    },
    (value) => {
      value.requirements[0].gap = "";
    },
    (value) => {
      value.requirements[0].status = "complete";
    },
    (value) => {
      value.requirements[0].native = "passed";
    },
    (value) => {
      value.requirements[0].code = ["docs/../../private.json"];
    },
  ]) {
    const value = copy();
    mutate(value);
    assert.throws(() => validate(value), /Requirement ledger/);
  }
});
