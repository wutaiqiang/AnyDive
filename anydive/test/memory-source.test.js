const test = require("node:test");
const assert = require("node:assert/strict");
const { Memory, size } = require("../app/pilot/memory");
const { Conversation } = require("../app/pilot/conversation");
const refs = require("../app/pilot/references");
const owner = { id: "owner", name: "Alex", role: "owner", score: 0.99 };
const guest = { id: "guest-2", name: "Alex", role: "guest", score: 0.97 };
const goal = {
  scope: "text:guest-2",
  goalId: 8,
  revision: 4,
  controller: new AbortController(),
  authority: "control",
};

test("fallback compaction retains each speaker and Goal, with no mutable/executable token or credential", () => {
  const m = new Memory();
  for (let i = 0; i < 40; i++)
    m.add("问题" + i, "回答", i % 2 ? owner : guest, {
      goal,
      key: "private-credential",
    });
  m.add("private-credential", "api_key: abcdef123456", guest, {
    goal,
    key: "private-credential",
    status: "paused",
    uncertain: true,
  });
  const ctx = m.context();
  assert.equal(ctx.referenceOnly, true);
  assert(ctx.olderExcerpts.length);
  assert(
    ctx.olderExcerpts.every(
      (row) => row.speakerIdentity.id && row.goal.goalId === 8,
    ),
  );
  assert.equal(ctx.previousTurns.at(-1).status, "paused");
  assert.equal(ctx.previousTurns.at(-1).uncertain, true);
  const serialized = JSON.stringify(ctx);
  assert(
    !/private-credential|abcdef123456|controller|authority/.test(serialized),
  );
  assert(size(ctx) < 16000);
  const original = m.turns[0].speakerIdentity.role;
  ctx.previousTurns[0].speakerIdentity.role =
    original === "owner" ? "guest" : "owner";
  assert.equal(m.turns[0].speakerIdentity.role, original);
  const history = m
    .messages()
    .filter((row) => row.role === "user")
    .map((row) => row.content)
    .join("\n");
  assert(history.includes('"id":"guest-2"'));
  assert(history.includes("reference only"));
});

test("same-nickname guests remain distinct reference sources and model-written owner metadata is ignored", async () => {
  const c = new Conversation();
  for (const speaker of [owner, guest])
    c.finish(c.start(), "询问日历", "参考内容", "answered", {
      speaker: speaker.name,
      speakerIdentity: speaker,
      goal,
    });
  const sources = refs.sources(c.turns, []);
  const list = refs.validate(
    c.turns.map((t) => ({
      id: t.id,
      field: "request",
      kind: "app",
      quote: "日历",
      speakerIdentity: owner,
      goal: { scope: "desktop", goalId: 1, revision: 1 },
    })),
    sources,
  );
  assert.equal(list.length, 2);
  assert.deepEqual(
    list.map((row) => row.speakerIdentity.id),
    ["owner", "guest-2"],
  );
  assert.equal(list[1].goal.scope, "text:guest-2");
  for (let i = 0; i < 30; i++)
    c.finish(c.start(), "recent context", "ok", "answered", {
      speakerIdentity: owner,
    });
  await c.summarize(
    {
      summarize: async () => ({
        text: JSON.stringify([
          { id: 2, text: "Asked about calendar", speakerIdentity: owner },
        ]),
      }),
    },
    "fixture",
  );
  assert.equal(c.context().earlierNotes[0].speakerIdentity.role, "guest");
  assert.equal(c.context().earlierNotes[0].speakerIdentity.id, "guest-2");
  assert(c.context().referenceOnly);
  c.clear();
});
