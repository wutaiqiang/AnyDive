const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("../scripts/fixtures/semantic-search-history.json");
const {
  admitCollection,
  historicalDecision,
  completeState,
  replayProgress,
} = require("../scripts/replay-semantic-search");
const proposal = {
  kind: "collect",
  obligationId: "collect-news",
  requirementVersion: 1,
};

test("historical searches use only already-available evidence in the same revision", () => {
  const rows = fixture.searches.map(historicalDecision);
  assert.equal(rows.length, 6);
  assert.equal(rows.filter((r) => r.decision === "allow").length, 1);
  assert.equal(rows.filter((r) => r.decision === "inspect").length, 5);
  assert(rows.every((r) => r.decision !== "reuse"));
  assert.equal(historicalDecision(fixture.returnToBrowser).decision, "inspect");
  for (const row of fixture.searches) {
    assert(row.reviews.some((r) => r.state === "verified"));
    assert(row.reviews.every((r) => r.time > row.time));
  }
});

test("real search commands reopen current local recovery despite no new material in the counterfactual", () => {
  const baseline = replayProgress(false);
  assert.equal(baseline.length, 6);
  assert(baseline.every((r) => r.executed && r.nextLocalPlanAdmitted));
  const proposed = replayProgress(true);
  assert(proposed.every((r) => !r.executed && !r.nextLocalPlanAdmitted));
});

const controls = [
  ["complete readable distinct results", () => {}, "reuse"],
  ["only one qualified article", (s) => s.records.pop(), "allow"],
  [
    "same article stored under two keys",
    (s) => {
      s.records[1].url = s.records[0].url;
    },
    "allow",
  ],
  [
    "missing URL",
    (s) => {
      delete s.records[1].url;
    },
    "allow",
  ],
  [
    "model note is not source evidence",
    (s) => {
      s.records[1].provenance = "model-note";
    },
    "allow",
  ],
  [
    "stale article",
    (s) => {
      s.records[1].stale = true;
    },
    "allow",
  ],
  [
    "latest selection is unverified",
    (s) => {
      s.selectionVerified = false;
    },
    "inspect",
  ],
  [
    "material excerpt needs retained full text",
    (s) => {
      s.records[1].readable = false;
    },
    "read-retained",
  ],
  [
    "contradicting source warrants targeted verification",
    (s) => {
      s.invalidated = "source-conflict";
    },
    "allow",
  ],
  [
    "user changed selection requirements",
    (s) => {
      s.requirementVersion++;
    },
    "inspect",
  ],
  [
    "known collection gap",
    (s) => {
      s.coverage = "incomplete";
    },
    "allow",
  ],
  [
    "unknown coverage cannot be guessed complete",
    (s) => {
      s.coverage = "unknown";
    },
    "inspect",
  ],
];
for (const [name, change, expected] of controls)
  test(`coverage admission: ${name}`, () => {
    const state = completeState();
    change(state);
    assert.equal(admitCollection(state, proposal).decision, expected);
  });

test("collection coverage never proves a message was sent", () => {
  assert.equal(
    admitCollection(completeState(), { ...proposal, kind: "verify-send" })
      .decision,
    "outside-scope",
  );
});

test("changing collection wording does not reopen a covered requirement", () => {
  for (const wording of ["搜索中国", "再找中国新闻", "核对新闻列表"]) {
    assert.equal(
      admitCollection(completeState(), { ...proposal, wording }).decision,
      "reuse",
    );
  }
});

for (const requiredCount of [undefined, 0, -1, 1.5, NaN])
  test(`missing or invalid required count cannot declare empty coverage: ${requiredCount}`, () => {
    const state = completeState();
    state.requiredCount = requiredCount;
    state.records = [];
    assert.deepEqual(admitCollection(state, proposal), {
      decision: "inspect",
      reason: "coverage-contract-invalid",
    });
  });

test("unbound or malformed coverage is inspected rather than compared as undefined", () => {
  const state = completeState();
  delete state.obligationId;
  const unboundProposal = { ...proposal };
  delete unboundProposal.obligationId;
  assert.equal(admitCollection(state, unboundProposal).decision, "inspect");
  assert.equal(admitCollection(undefined, proposal).decision, "inspect");
  for (const records of [undefined, {}, [null]]) {
    assert.equal(
      admitCollection({ ...completeState(), records }, proposal).decision,
      "inspect",
    );
  }
});

for (const url of [
  "https://",
  "https:// ",
  "https://[url omitted]",
  "file:///news/a",
  "https://user:password@example.test/a",
])
  test(`invalid or credential-bearing URL cannot count as a complete article: ${url}`, () => {
    const state = completeState();
    state.records[1].url = url;
    assert.equal(admitCollection(state, proposal).decision, "allow");
  });

test("article anchors and default ports do not multiply distinct collected resources", () => {
  const state = completeState();
  state.records[0].url = "https://EXAMPLE.test:443/news/a#top";
  state.records[1].url = "https://example.test/news/a#bottom";
  assert.equal(admitCollection(state, proposal).decision, "allow");
});

test("resource canonicalization preserves query parameters that may identify different documents", () => {
  const state = completeState();
  state.records[0].url = "https://example.test/news?id=a";
  state.records[1].url = "https://example.test/news?id=b";
  assert.equal(admitCollection(state, proposal).decision, "reuse");
});

test("unknown freshness or blank title is not complete coverage", () => {
  for (const change of [
    (s) => delete s.records[1].stale,
    (s) => {
      s.records[1].title = "  ";
    },
  ]) {
    const state = completeState();
    change(state);
    assert.equal(admitCollection(state, proposal).decision, "allow");
  }
});
