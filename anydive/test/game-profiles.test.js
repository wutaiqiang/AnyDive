const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GameProfiles } = require("../app/game-profiles");
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "game-profiles-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, profiles: new GameProfiles(path.join(dir, "rules.json")) };
}
const profile = {
  bindings: [{ name: "攻击", command: { type: "key", key: "q" } }],
  mapping: {
    action: "move",
    trigger: "continuous",
    extras: [
      { action: "click", trigger: "ok", button: "right" },
      { action: "hold", trigger: "fist", key: "w", durationMs: 250 },
    ],
  },
};
test("saved profiles survive restart without target handles, images, authority or consent", (t) => {
  const { dir, profiles } = fixture(t);
  const id = profiles.save("我的游戏", {
    ...profile,
    target: { pid: 99 },
    key: "SECRET",
    consent: true,
    camera: "IMAGE",
    playing: true,
  });
  const read = new GameProfiles(path.join(dir, "rules.json"));
  const row = read.get(id);
  assert.equal(row.name, "我的游戏");
  assert.equal(row.value.mapping.extras[1].durationMs, 250);
  const raw = fs.readFileSync(path.join(dir, "rules.json"), "utf8");
  assert.doesNotMatch(raw, /SECRET|IMAGE|pid|consent|playing/);
  assert.equal(fs.statSync(path.join(dir, "rules.json")).mode & 0o777, 0o600);
  assert.equal(profiles.save("我的游戏", profile), id);
  assert.equal(read.list().filter((x) => !x.example).length, 1);
  profiles.remove(id);
  assert.throws(() => profiles.get(id), /not found/);
});
test("templates are pending illustrative controls, normalize safely and never active", (t) => {
  const { profiles } = fixture(t);
  assert.equal(profiles.list().length, 3);
  for (const p of profiles.list()) {
    const row = profiles.get(p.id);
    assert(row.value.mapping);
    assert.equal(row.value.playing, undefined);
    assert.throws(() => profiles.remove(p.id));
  }
  assert.equal(
    profiles.get("example-lol").value.mapping.extras[0].button,
    "right",
  );
});
test("invalid profiles do not corrupt the last good file; size and count are bounded", (t) => {
  const { dir, profiles } = fixture(t);
  profiles.save("valid", profile);
  const before = fs.readFileSync(path.join(dir, "rules.json"), "utf8");
  assert.throws(() =>
    profiles.save("bad", {
      bindings: [{ name: "a", command: { type: "key", key: "meta+q" } }],
    }),
  );
  assert.equal(fs.readFileSync(path.join(dir, "rules.json"), "utf8"), before);
  for (let i = 0; i < 19; i++) profiles.save("p" + i, profile);
  assert.throws(() => profiles.save("overflow", profile), /20/);
  assert.throws(() => profiles.save("\n", profile));
  fs.writeFileSync(path.join(dir, "bad.json"), "x".repeat(128 * 1024 + 1));
  assert.throws(
    () => new GameProfiles(path.join(dir, "bad.json")).list(),
    /Invalid/,
  );
});
test("persisted mirror preference remains part of the visible confirmed profile", (t) => {
  const { dir, profiles } = fixture(t);
  const id = profiles.save("反向", { ...profile, mirror: false });
  const restored = new GameProfiles(path.join(dir, "rules.json")).get(id);
  assert.equal(restored.value.mirror, false);
  const { signature } = require("../app/game-dialogue");
  assert.match(
    signature({ kind: "profile", ...restored.value }),
    /mirror: off/,
  );
});
