const test = require("node:test");
const assert = require("node:assert/strict");
const { HarnessBus } = require("../app/harness/bus");

test("a scoped eye proposal changes contract context, not goal lifetime or control authority", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Obtain and read source text");
  const token = bus.goalToken();
  const work = bus.beginWork({ kind: "planner", token, authority: "control" });
  bus.updateTaskContract({}, token);
  const before = bus.goalCurrent();
  const proposal = {
    replyMode: "read-aloud",
    frame: 3,
    evidence: "Source reading remains outstanding.",
    contractVersion: before.taskContract.version,
  };
  assert(bus.proposeTaskRepair(proposal, token));
  assert.equal(
    bus.proposeTaskRepair(
      {
        ...proposal,
        frame: 4,
        contractVersion: bus.goalCurrent().taskContract.version,
      },
      token,
    ),
    null,
  );
  const after = bus.goalCurrent();
  assert.equal(after.revision, before.revision);
  assert.equal(work.signal.aborted, false);
  assert.equal(after.taskContract.replyMode, undefined);
  assert.equal(after.taskContract.proposals[0].state, "proposed");
  after.taskContract.proposals[0].state = "adopted";
  assert.equal(bus.goalCurrent().taskContract.proposals[0].state, "proposed");
  bus.updateTaskContract({ replyMode: "read-aloud" }, token);
  assert.equal(bus.goalCurrent().taskContract.proposals[0].state, "adopted");
  work.close();
});

test("output receipts do not invalidate semantic evidence; late contract interpretations do", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Current user task");
  const token = bus.goalToken();
  bus.updateTaskContract({}, token);
  const before = bus.goalCurrent().taskContract;
  bus.recordTaskOutput(
    { id: 1, purpose: "explanation", state: "queued", source: { frame: 1 } },
    token,
  );
  assert.equal(bus.goalCurrent().taskContract.version, before.version);
  bus.updateTaskContract({}, token);
  assert.equal(
    bus.proposeTaskRepair(
      {
        replyMode: "read-aloud",
        frame: 2,
        evidence: "late interpretation",
        contractVersion: before.version,
      },
      token,
    ),
    null,
  );
  const event = bus.log.find((row) => row.type === "task.contract");
  event.payload.proposals.push({ state: "invented" });
  assert.equal(bus.goalCurrent().taskContract.proposals.length, 0);
});

test("late/foreign producers cannot mutate replacement tasks or undo delivery", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Read source");
  const token = bus.goalToken();
  bus.updateTaskContract({ replyMode: "read-aloud" }, token);
  const row = {
    id: 1,
    purpose: "reading",
    state: "queued",
    source: { kind: "screen", frame: 4 },
  };
  assert(bus.recordTaskOutput(row, token));
  assert(
    bus.recordTaskOutput(
      { ...row, state: "delivered", channel: "text" },
      token,
    ),
  );
  assert.equal(bus.recordTaskOutput(row, token), false);
  assert.equal(
    bus.goalCurrent().status,
    "active",
    "delivery is not whole-task completion",
  );
  const guest = { ...token, scope: "call:1:guest" };
  assert.equal(
    bus.updateTaskContract({ replyMode: "read-aloud" }, guest),
    null,
  );
  bus.beginGoal("A different owner task");
  const next = bus.goalToken();
  bus.updateTaskContract({}, next);
  assert.equal(
    bus.proposeTaskRepair(
      { replyMode: "read-aloud", frame: 4, evidence: "late" },
      token,
    ),
    null,
  );
  assert.equal(
    bus.recordTaskOutput({ ...row, state: "delivered" }, token),
    false,
  );
  assert.equal(bus.goalCurrent().taskContract.outputs.length, 0);
  assert.equal(bus.goalCurrent().taskContract.replyMode, undefined);
});

test("a resumed producer must bind its revision before publishing contract evidence", () => {
  const bus = new HarnessBus();
  bus.beginGoal("Continue acquiring source text");
  const oldToken = bus.goalToken();
  bus.updateTaskContract({}, oldToken);
  const row = {
    id: 1,
    purpose: "reading",
    state: "queued",
    source: { frame: 1 },
  };
  bus.recordTaskOutput(row, oldToken);
  bus.resumeGoal({ instruction: "Continue from the next paragraph" });
  const token = bus.goalToken();
  const proposal = {
    replyMode: "read-aloud",
    frame: 2,
    evidence: "Continue delivering source text.",
    contractVersion: bus.goalCurrent().taskContract.version,
  };
  assert.equal(bus.proposeTaskRepair(proposal, token), null);
  assert.equal(
    bus.recordTaskOutput({ ...row, state: "delivered" }, token),
    false,
  );
  bus.updateTaskContract({ replyMode: "read-aloud" }, token);
  assert.equal(bus.goalCurrent().taskContract.outputs[0].state, "interrupted");
  assert.equal(
    bus.recordTaskOutput({ ...row, state: "delivered" }, oldToken),
    false,
  );
  assert(bus.recordTaskOutput({ ...row, id: 2, source: { frame: 2 } }, token));
});

test("task lifetime changes retire queued receipts once without erasing delivered facts", () => {
  for (const change of [
    (bus) => bus.pauseGoal(),
    (bus) => bus.updateGoal("Use the next paragraph"),
    (bus) => bus.resumeGoal(),
    (bus) => bus.stackGoal("Handle this independent request first"),
    (bus) => bus.replaceGoal("A different task"),
    (bus) => bus.cancelGoal(),
  ]) {
    const bus = new HarnessBus();
    bus.beginGoal("Read source text");
    const token = bus.goalToken();
    bus.updateTaskContract({ replyMode: "read-aloud" }, token);
    bus.updateTaskContract({ replyMode: "read-aloud" }, token);
    bus.recordTaskOutput(
      { id: 1, purpose: "reading", state: "delivered" },
      token,
    );
    bus.recordTaskOutput({ id: 2, purpose: "reading", state: "queued" }, token);
    const version = bus.goalCurrent().taskContract.outputVersion;
    change(bus);
    const retired = bus.goal(token.goalId).taskContract;
    assert.deepEqual(
      retired.outputs.map((row) => row.state),
      ["delivered", "interrupted"],
    );
    assert.equal(retired.outputVersion, version + 1);
    assert.equal(
      bus.log.filter(
        (event) =>
          event.type === "task.output" && event.payload.state === "interrupted",
      ).length,
      1,
    );
    assert.equal(
      bus.recordTaskOutput({ id: 2, state: "delivered" }, token),
      false,
    );
  }
});
