const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { RecordingRecovery } = require("../app/case-recording-recovery");
const NAME = "AnyDive-2026-12-26T10-00-00-000Z-abcd1234.webm.partial";
async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "anydive-recover-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, NAME);
  await fs.writeFile(file, Buffer.from([1, 2, 3, 4]), { mode: 0o600 });
  const r = new RecordingRecovery({ directory, enabled: true, ...options });
  return { r, file, directory };
}
test("discovers only own nonempty interrupted files and never active files, symlinks or finalized output", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.directory, "Other.webm.partial"), "private");
  await fs.writeFile(
    path.join(f.directory, NAME.replace("abcd1234", "aaaaaaaa")),
    "",
  );
  await fs.symlink(
    f.file,
    path.join(f.directory, NAME.replace("abcd1234", "bbbbbbbb")),
  );
  await fs.writeFile(
    path.join(f.directory, NAME.replace(".partial", "")),
    "saved",
  );
  const entries = await f.r.discover();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].bytes, 4);
  assert(!JSON.stringify(entries).includes(f.directory));
  const again = await f.r.discover();
  assert.equal(again[0].id, entries[0].id);
  f.r.active = () => f.file;
  assert.deepEqual(await f.r.discover(), []);
});
test("recovery is bounded copy, keeps original, private permissions, no false playable claim", async (t) => {
  const f = await fixture(t),
    [e] = await f.r.discover();
  const a = f.r.recover(e.id),
    b = f.r.recover(e.id);
  assert.equal(a, b);
  const result = await a;
  assert.equal(result.state, "recovered-unverified");
  assert.match(result.file, /\.recovered-[a-f0-9]{8}\.webm$/);
  assert.deepEqual(await fs.readFile(result.file), await fs.readFile(f.file));
  assert.equal((await fs.stat(result.file)).mode & 0o777, 0o600);
  assert.match(result.warning, /封装可能不完整/);
  assert.equal((await f.r.discover()).length, 1);
});
test("UI cannot choose a path or recover a changed inode, active recording or replaced symlink", async (t) => {
  const f = await fixture(t),
    [e] = await f.r.discover();
  await assert.rejects(f.r.recover(f.file), /expired/);
  await fs.appendFile(f.file, "new");
  await assert.rejects(f.r.recover(e.id), /changed/);
  const [fresh] = await f.r.discover();
  f.r.active = () => f.file;
  await assert.rejects(f.r.recover(fresh.id), /active/);
  f.r.active = () => null;
  await fs.rename(f.file, f.file + ".old");
  await fs.symlink(f.file + ".old", f.file);
  await assert.rejects(f.r.recover(fresh.id));
  assert.equal((await fs.readdir(f.directory)).length, 2);
});
test("production mode and missing directory never write recovery files", async (t) => {
  const f = await fixture(t, { enabled: false });
  await assert.rejects(f.r.discover(), /internal-only/);
  assert.throws(() => f.r.recover("id"), /internal-only/);
  const r = new RecordingRecovery({
    directory: path.join(f.directory, "missing"),
    enabled: true,
  });
  assert.deepEqual(await r.discover(), []);
});
