const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  version,
  nodes,
  edges,
  loops,
  scenarios,
  snapshot,
  adjacent,
} = require("../docs/information-flow/review-architecture");

test("the current diagram names real modules and separates sources, shared state, reasoning and output", () => {
  assert.equal(version, "2026-12-29 · local-first");
  const ids = new Set(nodes.map((node) => node.id));
  assert.equal(ids.size, nodes.length);
  for (const node of nodes)
    for (const file of node.code.split(" · "))
      assert(fs.existsSync(path.join(__dirname, "..", file)), file);
  for (const edge of edges) {
    assert(ids.has(edge.from));
    assert(ids.has(edge.to));
  }
  assert(edges.some((edge) => edge.from === "slow" && edge.to === "bus"));
  assert(!edges.some((edge) => edge.from === "slow" && edge.to === "hand"));
});

test("fast and slow loop routes use existing edges and close back to shared state", () => {
  for (const spec of Object.values(loops)) {
    assert.equal(spec.stages.length, 5);
    for (const edge of spec.edges)
      assert(edges.some((item) => item.id === edge));
    for (const route of Object.values(spec.routes)) {
      for (let i = 1; i < route.length; i++)
        assert.equal(route[i], (route[i - 1] + 1) % spec.stages.length);
    }
    assert(Object.values(spec.routes).some((route) => route.at(-1) === 0));
  }
  assert(!loops.slow.edges.includes("fast-hand"));
});

test("loop projections show concurrent stages, return flow and fresh pending progress without inventing a response", () => {
  const parallel = snapshot("parallel", 2500).loops;
  assert.deepEqual(new Set(parallel.fast.running), new Set(["F2", "E1"]));
  assert.deepEqual(parallel.slow.running, ["S1"]);
  assert(parallel.fast.active.includes(1));
  assert(parallel.fast.active.includes(3));
  assert.equal(parallel.slow.adviceUsed, false);
  const returning = snapshot("parallel", 4250);
  assert(returning.loops.fast.packets.some((p) => p.from === 4 && p.to === 0));
  assert.equal(returning.loops.slow.latestProgressWaiting, true);
  assert.equal(returning.requests.find((r) => r.id === "S1").output, undefined);
  assert.equal(snapshot("parallel", 9700).loops.slow.packets[0].to, 0);
});

test("slow advice consumption and cancelled results remain distinct in both loop diagrams", () => {
  assert.equal(snapshot("recovery", 1800).loops.slow.adviceUsed, false);
  assert.equal(snapshot("recovery", 2500).loops.slow.adviceUsed, true);
  const late = snapshot("steer", 4800).loops.slow;
  assert.equal(late.adviceUsed, false);
  assert.deepEqual(late.running, []);
  assert(late.packets.every((p) => p.rejected && p.to === 2));
  assert(!late.active.includes(3) && !late.active.includes(4));
  assert.match(late.status, /取消/);
  assert.equal(snapshot("steer", 3100).loops.slow.packets.length, 0);
});

test("loop highlights rewind with the cursor and never spin after the scenario ends", () => {
  const future = snapshot("recovery", 5600);
  future.loops.slow.active.push(999);
  const past = snapshot("recovery", 500).loops;
  assert.equal(past.slow.adviceUsed, false);
  assert(!past.slow.active.includes(999));
  for (const [id, scene] of Object.entries(scenarios)) {
    for (const loop of Object.values(snapshot(id, scene.duration).loops)) {
      assert.equal(loop.running.length, 0);
      assert.equal(loop.packets.length, 0);
    }
  }
});

test("all demonstrations have ordered events, independent request identities and finite terminal states", () => {
  const edgeIds = new Set(edges.map((edge) => edge.id));
  for (const [id, scene] of Object.entries(scenarios)) {
    const seen = new Set(),
      ended = new Set();
    let previous = -1;
    for (const event of scene.events) {
      assert(event.at > previous && event.at < scene.duration);
      previous = event.at;
      for (const link of event.links) assert(edgeIds.has(link), link);
      for (const job of event.start || []) {
        assert(!seen.has(job.id));
        seen.add(job.id);
      }
      for (const job of event.finish || []) {
        assert(seen.has(job.id));
        assert(!ended.has(job.id));
        ended.add(job.id);
      }
    }
    assert.deepEqual([...seen].sort(), [...ended].sort());
    assert(
      snapshot(id, scene.duration).requests.every((r) => r.state !== "running"),
    );
  }
});

test("foreground planning, independent eyes and slow reasoning really overlap in the demonstration", () => {
  const view = snapshot("parallel", 2500);
  assert.deepEqual(
    view.requests.filter((r) => r.state === "running").map((r) => r.id),
    ["S1", "E1", "F2"],
  );
  assert.equal(view.requests.find((r) => r.id === "S1").output, undefined);
  assert.equal(
    view.state.progress,
    2,
    "dispatch and planning do not certify progress",
  );
  const verified = snapshot("parallel", 3800);
  assert.equal(verified.state.progress, 3);
  assert.equal(verified.state.verify, "verified · zoom out");
  assert.equal(verified.requests.find((r) => r.id === "S1").state, "running");
});

test("slow advice keeps older evidence and never impersonates whole-task completion", () => {
  const view = snapshot("parallel", 6500);
  const advice = view.requests.find((r) => r.id === "S1").output;
  assert.equal(advice.snapshotProgress, 2);
  assert.equal(view.state.progress, 3);
  assert.equal(view.state.goal, "active");
  assert.equal(view.state.delivered, 0);
  assert.equal(snapshot("parallel", 9700).state.goal, "completed");
});

test("recovery illustration obtains a new frame before handing back one decision", () => {
  assert.equal(snapshot("recovery", 1800).state.frame, 31);
  const next = snapshot("recovery", 2500);
  assert.equal(next.state.frame, 32);
  assert.equal(next.requests.find((r) => r.id === "F1").input.extraDecision, 1);
  assert.equal(snapshot("recovery", 5600).state.book, "candidate · 按软件隔离");
  assert.equal(snapshot("recovery", 8500).state.goal, "active");
});

test("partial duck and admitted steering differ; a late old result cannot mutate current progress", () => {
  const partial = snapshot("steer", 2000);
  assert.equal(partial.state.revision, 1);
  assert.equal(partial.requests.find((r) => r.id === "S1").state, "running");
  const updated = snapshot("steer", 3500);
  assert.equal(updated.state.revision, 2);
  assert.equal(updated.state.mouth, "旧回复 interrupted");
  const late = snapshot("steer", 4700);
  assert.equal(late.requests.find((r) => r.id === "S1").state, "cancelled");
  assert.equal(late.state.progress, updated.state.progress);
  assert.equal(late.state.delivered, 0);
});

test("seeking rewinds outputs and progress rather than accumulating mutations from the future", () => {
  const future = snapshot("parallel", 11000);
  future.requests[0].input.progress = 99;
  const past = snapshot("parallel", 600);
  assert.equal(past.state.progress, 2);
  assert.equal(past.requests.length, 1);
  assert.equal(past.requests[0].output, undefined);
  assert.equal(past.requests[0].input.progress, 2);
  assert.equal(snapshot("parallel", -20).at, 0);
  assert.equal(snapshot("parallel", Infinity).at, 0);
  assert.equal(adjacent("parallel", 700, 1), 1400);
  assert.equal(adjacent("parallel", 700, -1), 500);
  assert.equal(adjacent("parallel", 11000, 1), 11000);
  assert.throws(() => snapshot("unknown"));
});
