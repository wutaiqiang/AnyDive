const test = require("node:test");
const assert = require("node:assert/strict");
const { SpeakerDirectory } = require("../app/speaker-directory");

const vec = (x, y, z = 0) => new Float32Array([x, y, z]);
const translate = (text, values) =>
  text.replace("{n}", values?.n == null ? "" : String(values.n));

test("speaker directory matches the owner, guests and clusters unknown voices", () => {
  const directory = new SpeakerDirectory({ threshold: 0.5, translate });
  assert.equal(directory.identify({ known: false }).role, "guest");
  assert.equal(
    directory.identify({ known: true, owner: true, score: 0.9 }).id,
    "owner",
  );
  const enrolled = directory.identify({
    known: true,
    owner: false,
    speakerId: "guest-li",
    speakerName: "小李",
    score: 0.1,
    embedding: vec(0, 1, 0),
  });
  assert.deepEqual(enrolled, {
    id: "guest-li",
    name: "小李",
    role: "guest",
    known: true,
    score: 0.1,
  });
  assert.deepEqual(
    directory.list().map((person) => person.name),
    ["Owner", "小李"],
  );

  const first = directory.identify({
    known: true,
    owner: false,
    score: 0.1,
    embedding: vec(1, 0.2, 0),
  });
  assert.equal(first.id, "guest-1");
  const same = directory.identify({
    known: true,
    owner: false,
    score: 0.1,
    embedding: vec(1, 0.21, 0),
  });
  assert.equal(same.id, "guest-1");
  const other = directory.identify({
    known: true,
    owner: false,
    score: 0.1,
    embedding: vec(-1, 0.2, 0),
  });
  assert.equal(other.id, "guest-2");
  assert.equal(directory.rename("owner", "泰强"), true);
  assert.equal(directory.owner().name, "泰强");
  assert.equal(directory.rename("guest-1", "阿明"), true);
  assert.equal(
    directory.list().find((person) => person.id === "guest-1").name,
    "阿明",
  );
  directory.reset();
  assert.equal(directory.list().length, 1);
  assert.equal(directory.owner().name, "泰强");
});

test("speaker directory peek does not create a guest cluster", () => {
  const directory = new SpeakerDirectory({ threshold: 0.5, translate });
  assert.equal(
    directory.peek({
      known: true,
      owner: false,
      score: 0.2,
      embedding: vec(1, 0, 0),
    }).id,
    "guest",
  );
  assert.equal(directory.list().length, 1);
  assert.equal(
    directory.identify({
      known: true,
      owner: false,
      score: 0.2,
      embedding: vec(1, 0, 0),
    }).id,
    "guest-1",
  );
  assert.equal(
    directory.peek({
      known: true,
      owner: false,
      score: 0.2,
      embedding: vec(1, 0.05, 0),
    }).id,
    "guest-1",
  );
});
test("unknown or too-short voices never borrow the last guest identity or train profiles", () => {
  const d = new SpeakerDirectory({ threshold: 0.5, translate });
  d.adopt({ id: "profile-guest", name: "Alice", embedding: vec(0, 1) });
  const original = JSON.stringify(d.guests);
  for (const value of [
    {
      known: false,
      owner: true,
      reason: "short",
      embedding: vec(0, 1),
      seconds: 0.2,
    },
    { known: false, speakerId: "profile-guest", speakerName: "Alice" },
    { known: true, owner: false, embedding: vec(1, 0), seconds: 0.2 },
    undefined,
  ]) {
    const who = d.identify(value);
    assert.equal(who.id, "guest");
    assert.equal(who.known, false);
    assert.notEqual(who.name, "Alice");
  }
  assert.equal(JSON.stringify(d.guests), original);
  const owner = d.identify({ known: true, owner: true, score: 0.9 });
  assert.equal(owner.id, "owner");
  assert.equal(d.identify({ known: false, reason: "unenrolled" }).id, "owner"); // explicit existing compatibility, not a failed enrolled match
});
