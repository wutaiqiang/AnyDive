const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { uninstallManagedSpeech } = require("../app/speech-cleanup");
async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "speech-cleanup-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const user = path.join(dir, "user"),
    root = path.join(user, "speech-experiments");
  await fs.mkdir(root, { recursive: true });
  return { dir, user, root };
}
test("cleanup removes all managed model/runtime caches, preserves arbitrary user data, and is idempotent", async (t) => {
  const f = await fixture(t);
  const owned = [
    "asr-2026-12-27-v1-arm64",
    "qwen3-asr-2026-12-27-v1-arm64",
    "tts-2026-12-27-v1-arm64",
    "downloads",
    "runtime",
  ];
  for (const name of owned) {
    await fs.mkdir(path.join(f.root, name));
    await fs.writeFile(path.join(f.root, name, "model"), "owned");
  }
  for (const name of [
    "preferences.json",
    "voiceprint.dat",
    "reference.wav",
    "case.mp4",
  ])
    await fs.writeFile(path.join(f.user, name), "preserved");
  await fs.writeFile(path.join(f.root, "unknown.txt"), "preserved");
  assert.deepEqual(await uninstallManagedSpeech(f.user), {
    removed: 5,
    remaining: 1,
  });
  assert.deepEqual(await fs.readdir(f.root), ["unknown.txt"]);
  assert.equal(
    await fs.readFile(path.join(f.user, "voiceprint.dat"), "utf8"),
    "preserved",
  );
  await fs.rm(path.join(f.root, "unknown.txt"));
  assert.deepEqual(await uninstallManagedSpeech(f.user), {
    removed: 0,
    remaining: 0,
  });
  assert.deepEqual(await uninstallManagedSpeech(f.user), {
    removed: 0,
    remaining: 0,
  });
});
test("cleanup refuses a redirected root and never follows child symlinks outside the managed directory", async (t) => {
  const f = await fixture(t),
    external = path.join(f.dir, "external");
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "keep"), "safe");
  await fs.symlink(external, path.join(f.root, "runtime"));
  assert.equal((await uninstallManagedSpeech(f.user)).removed, 1);
  assert.equal(await fs.readFile(path.join(external, "keep"), "utf8"), "safe");
  await fs.symlink(external, f.root);
  await assert.rejects(uninstallManagedSpeech(f.user), /未删除/);
  assert.equal(await fs.readFile(path.join(external, "keep"), "utf8"), "safe");
});
