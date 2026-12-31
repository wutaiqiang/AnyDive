// Exhaustive Cartesian combinations within this explicitly bounded model.
// This is component integration (Recovery + StepCycle + Supervisor + Bus),
// not a claim to enumerate every possible desktop or model behavior.
const assert = require("node:assert/strict");
const { StepCycle } = require("../app/pilot/step-cycle");
const { compile } = require("../app/pilot/desktop-actions");
const { planBatch, parse } = require("../app/pilot/dsl");
const { fixture, supervision } = require("./eval-recovery-noise");

const axes = {
  expired: [false, true],
  reply: ["valid", "unquoted", "mixed-schema", "garbage"],
  receipt: ["success", "not-dispatched", "interrupted"],
  evidence: ["fresh", "stale", "late", "duplicate"],
  rebuild: [false, true],
  provider: ["healthy", "timeout", "garbage"],
  route: ["focus", "structured-ui"],
  destination: ["requested-app", "unrelated-app"],
  order: [
    "advice,worker,pixels",
    "advice,pixels,worker",
    "worker,advice,pixels",
    "worker,pixels,advice",
    "pixels,advice,worker",
    "pixels,worker,advice",
  ],
};
function* combinations(entries = Object.entries(axes), row = {}) {
  if (!entries.length) {
    yield row;
    return;
  }
  const [[key, values], ...rest] = entries;
  for (const value of values)
    yield* combinations(rest, { ...row, [key]: value });
}
const corrupt = {
  unquoted: JSON.stringify({ commands: "type 中国" }),
  "mixed-schema": JSON.stringify({
    commands: 'type "prefix"',
    actions: [{ action: "type", text: "duplicate" }],
  }),
  garbage: "�{not JSON}\u0000",
};

async function runCombination(options, seed = 1) {
  const f = fixture(seed);
  try {
    // Model reply corruption precedes route admission and must not dispatch a
    // syntactically valid prefix. Correction is separate from action budget.
    if (options.reply !== "valid") {
      assert.throws(() =>
        planBatch(compile(JSON.parse(corrupt[options.reply]))),
      );
      assert(f.loop.formatRetry());
      assert(f.loop.consumeFormatRetry());
      assert.equal(f.loop.formatRetry(), false);
    }
    if (options.provider !== "healthy") {
      // The negative fast-timeout branch is covered separately. This campaign
      // provides an eventual useful assessment, then perturbs its execution.
      f.forceFastSuccess = true;
      await supervision(f, options.provider);
    }
    if (options.expired) f.advance(13000);
    const advice = f.advice(options.route);
    assert(f.loop.advice(advice, f.contract));
    assert(f.loop.plan());
    // Wrong interface, rejected before input, followed by the still-untried
    // structured route. No unlimited readmissions of divergent proposals.
    if (options.route === "structured-ui") {
      const wrong = parse("click 500,500"),
        id = f.frame();
      const key = f.loop.proposed(wrong, id);
      f.loop.dispatched(wrong, { completed: 0 }, id, key);
      assert(f.loop.advice(f.advice(options.route), f.contract));
      assert(f.loop.plan());
      assert.equal(f.loop.context().attemptedAdvice.length, 0);
    }
    const selectedApp =
      options.destination === "requested-app" ? "ChatApp" : "OtherApp";
    const steps = parse('focus "' + selectedApp + '"'),
      frame = f.frame();
    const cycle = new StepCycle({}, f.token);
    const id = cycle.begin({
      expectation: "",
      steps,
      frame: { frame, displayId: 1, lane: "screen" },
      image: "before",
      displayRevision: 0,
      source: "screen",
    });
    const key = f.loop.proposed(steps, frame);
    const receipt = {
      completed: options.receipt === "not-dispatched" ? 0 : 1,
      requested: 1,
      ...(options.receipt !== "success" && {
        error: "Injected adapter interruption",
        interrupted: true,
      }),
    };
    const boundary = { sequence: 1, at: f.now };
    cycle.dispatched(id, receipt, boundary);
    f.loop.dispatched(steps, receipt, frame, key);
    assert.equal(
      f.loop.plan(),
      false,
      "unverified dispatch cannot release dependent input",
    );
    for (const event of options.order.split(",")) {
      if (event === "worker" && options.rebuild) f.rebuild();
      if (event === "advice") {
        const paraphrase = f.advice(options.route);
        paraphrase.nextStep.purpose += " with a different wording";
        assert.equal(f.loop.advice(paraphrase, f.contract), false);
      }
      if (event === "pixels") f.noise(3);
    }
    if (options.evidence === "late") f.advance(18000);
    const observed = f.frame();
    const ticket = cycle.ticket(
      {
        frame: observed,
        displayId: 1,
        lane: "screen",
        captureFence: options.evidence === "stale" ? 0 : boundary.sequence,
        frameTime: options.evidence === "stale" ? boundary.at - 1 : f.now,
      },
      0,
    );
    const verified = cycle.settle(ticket, {
      outcome: "verified",
      evidence: "Native foreground matches " + selectedApp,
    });
    if (verified?.status === "verified")
      f.loop.progress("step:" + id, {
        frame: observed,
        dispatchedFrame: frame,
        steps,
        evidence: verified.evidence,
      });
    const expected =
      options.receipt === "success" && options.evidence !== "stale";
    assert.equal(
      f.loop.plan(),
      expected,
      "a fresh planning decision requires successful preparation, not an advisory target label",
    );
    if (expected && options.destination === "unrelated-app")
      assert.equal(
        f.loop.context().activeAdvice.verifiedStep,
        undefined,
        "another app's arrival cannot certify the advisory destination",
      );
    assert.equal(
      cycle.settle(ticket, {
        outcome: "verified",
        evidence: "Duplicate result",
      }),
      null,
      "duplicate/late callbacks cannot settle the same step twice",
    );
    if (options.evidence === "duplicate" && verified?.status === "verified") {
      for (let n = 0; n < 28; n++) {
        f.loop.progress("duplicate:" + n, {
          frame: f.frame(),
          dispatchedFrame: frame,
          steps,
          evidence: verified.evidence,
        });
        assert.equal(
          f.loop.plan(),
          false,
          "duplicate evidence must not manufacture more input",
        );
      }
    }
    assert(
      f.loop.state.methods.length,
      "unrelated failed methods remain excluded",
    );
    return {
      seed,
      options,
      status: "passed",
      outcome: expected ? "continued-once" : "withheld-input",
    };
  } catch (e) {
    return {
      seed,
      options,
      status: "failed",
      error: e.message,
      trace: f.trace,
    };
  }
}

async function main() {
  const args = process.argv.slice(2),
    limitAt = args.indexOf("--limit"),
    caseAt = args.indexOf("--case");
  const limit = limitAt < 0 ? Infinity : Number(args[limitAt + 1]);
  const one = caseAt < 0 ? null : Number(args[caseAt + 1]);
  const failures = [],
    outcomes = {},
    coverage = {},
    pairs = new Set(),
    triples = new Set();
  let failed = 0,
    tested = 0,
    index = 0;
  for (const options of combinations()) {
    index++;
    if (one != null && index !== one) continue;
    if (tested >= limit) break;
    const r = await runCombination(options, index);
    tested++;
    for (const [key, value] of Object.entries(options))
      (coverage[key] ??= new Set()).add(value);
    const entries = Object.entries(options);
    for (let i = 0; i < entries.length; i++)
      for (let j = i + 1; j < entries.length; j++) {
        pairs.add(JSON.stringify([entries[i], entries[j]]));
        for (let k = j + 1; k < entries.length; k++)
          triples.add(JSON.stringify([entries[i], entries[j], entries[k]]));
      }
    if (r.status === "failed") {
      failed++;
      if (failures.length < 12) failures.push({ case: index, ...r });
    } else outcomes[r.outcome] = (outcomes[r.outcome] || 0) + 1;
  }
  console.log(
    JSON.stringify(
      {
        simulated: true,
        axes,
        expectedCombinations: Object.values(axes).reduce(
          (n, v) => n * v.length,
          1,
        ),
        tested,
        passed: tested - failed,
        failed,
        outcomes,
        coveredPairs: pairs.size,
        coveredTriples: triples.size,
        coveredLevels: Object.fromEntries(
          Object.entries(coverage).map(([k, v]) => [k, [...v]]),
        ),
        failureExamples: failures,
      },
      null,
      2,
    ),
  );
  if (failed) process.exitCode = 1;
}
module.exports = { axes, combinations, runCombination };
if (require.main === module)
  main().catch((e) => {
    console.error(e);
    process.exitCode = 1;
  });
