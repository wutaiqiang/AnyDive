const test = require("node:test");
const assert = require("node:assert/strict");
const { ExperienceBook } = require("../app/handbook/experience");
const token = { scope: "desktop", goalId: 1, revision: 1 };
const scope = { app: "Editor", platform: "darwin", token };
const step = { id: 1, status: "verified", actions: ["press meta+f"] };
test("only independent, non-submitting methods become scoped historical candidates", () => {
  const book = new ExperienceBook();
  for (const actions of [
    ["type secret"],
    ["press enter"],
    ["press meta+w"],
    ["click 400,500"],
    ["press meta+f", "type private"],
    ["press delete"],
  ])
    book.record({ ...step, actions }, scope);
  book.record({ ...step, status: "pending" }, scope);
  for (const change of [
    { partial: true },
    { evidenceSource: "user" },
    { evidenceSource: "current-state" },
    { id: undefined },
  ])
    book.record({ ...step, ...change }, scope);
  book.record(step, { ...scope, app: "x".repeat(161) });
  book.record(step, { ...scope, token: { scope: "desktop" } });
  book.record(step, { ...scope, token: { ...token, scope: "call:guest" } });
  assert.equal(book.context("Editor", "darwin"), undefined);
  book.record(step, scope);
  book.record(step, scope);
  assert.equal(book.context("Editor", "darwin").methods[0].verified, 1);
  assert.equal(book.context("Editor", "darwin").methods[0].state, "candidate");
  assert.equal(book.context("Mail", "darwin"), undefined);
  assert.equal(book.context("Editor", "win32"), undefined);
  book.record({ ...step, id: 2 }, scope);
  assert.equal(book.context("Editor", "darwin").methods[0].state, "supported");
  book.record({ ...step, id: 3, status: "not-achieved" }, scope);
  assert.equal(
    book.context("Editor", "darwin").methods[0].state,
    "needs-review",
  );
  assert(book.context("Editor", "darwin").referenceOnly);
  assert.doesNotMatch(
    JSON.stringify(book.context("Editor", "darwin")),
    /secret|private|400,500/,
  );
});
test("procedural candidates stay bounded and cannot mutate through a checkpoint", () => {
  const book = new ExperienceBook();
  for (let i = 0; i < 150; i++)
    book.record({ ...step, id: i }, { ...scope, app: "app" + i });
  assert.equal(book.rows.size, 24);
  assert.equal(book.seen.size, 128);
  const context = book.context("app149", "darwin");
  context.methods[0].verified = 100;
  assert.equal(book.context("app149", "darwin").methods[0].verified, 1);
  book.clear();
  assert.equal(book.rows.size, 0);
  assert.equal(book.seen.size, 0);
  assert.equal(book.context("app149", "darwin"), undefined);
});
