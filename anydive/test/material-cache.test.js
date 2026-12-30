const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const {
  createCipheriv,
  createDecipheriv,
  randomBytes,
} = require("node:crypto");
const { MaterialCache, limits } = require("../app/harness/material-cache");
const { HarnessBus } = require("../app/harness/bus");
function encrypted() {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = randomBytes(12),
        c = createCipheriv("aes-256-gcm", key, iv);
      const b = Buffer.concat([c.update(text, "utf8"), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), b]);
    },
    decryptString(b) {
      const c = createDecipheriv("aes-256-gcm", key, b.subarray(0, 12));
      c.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([c.update(b.subarray(28)), c.final()]).toString(
        "utf8",
      );
    },
  };
}
async function fixture(t, extra = {}) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "anydive-materials-"),
  );
  const storage = encrypted();
  const cache = new MaterialCache({ directory, storage, ...extra });
  await cache.ready;
  t.after(async () => {
    await cache.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const bus = new HarnessBus();
  bus.materialArchive = cache;
  return { cache, bus, directory, storage };
}
function put(bus, value, name = "collect news") {
  bus.replaceGoal(name);
  const token = bus.goalToken();
  bus.putTaskMaterial(
    { key: "url", value },
    { source: "clipboard", frame: 3 },
    token,
  );
  return bus.taskMaterials(token).archiveId;
}
test("bounded encrypted temp survives process replacement as reference only; active goals never restore", async (t) => {
  const f = await fixture(t);
  const url = "https://example.test/news?lang=zh&item=1";
  const id = put(f.bus, url);
  await f.cache.flush();
  const raw = await fs.readFile(path.join(f.directory, id + ".bin"));
  assert(!raw.includes(url));
  assert.equal(
    (await fs.stat(path.join(f.directory, id + ".bin"))).mode & 0o777,
    0o600,
  );
  const restored = new MaterialCache({
    directory: f.directory,
    storage: f.storage,
  });
  await restored.ready;
  t.after(() => restored.close());
  assert.equal(restored.index("news")[0].id, id);
  assert.equal(restored.recall(id, "url").items[0].value, url);
  assert.equal(restored.recall(id).referenceOnly, true);
  const empty = new HarnessBus();
  empty.materialArchive = restored;
  assert.equal(empty.goalCurrent(), null);
});
test("expiry, disk limit and count evict only cache references, never active materials or unrelated files", async (t) => {
  let now = Date.now();
  const f = await fixture(t, {
    clock: () => now,
    policy: { ...limits, files: 2, bytes: 1800, ttlMs: 1000 },
  });
  await fs.writeFile(path.join(f.directory, "unrelated.txt"), "keep");
  const ids = [];
  for (let i = 0; i < 5; i++) {
    now++;
    ids.push(put(f.bus, "https://example.test/" + i));
    await f.cache.flush();
  }
  const files = (await fs.readdir(f.directory)).filter((s) =>
    s.endsWith(".bin"),
  );
  const size = (
    await Promise.all(
      files.map(async (s) => (await fs.stat(path.join(f.directory, s))).size),
    )
  ).reduce((a, b) => a + b, 0);
  assert(files.length <= 2);
  assert(size <= 1800);
  assert.equal(f.cache.recall(ids[0]), null);
  assert.equal(
    f.bus.taskMaterials(f.bus.goalToken(), "url").items[0].value,
    "https://example.test/4",
  );
  now += 1001;
  assert.deepEqual(f.cache.index(), []);
  await f.cache.prune();
  assert.deepEqual(
    (await fs.readdir(f.directory)).filter((s) => s.endsWith(".bin")),
    [],
  );
  assert.equal(
    await fs.readFile(path.join(f.directory, "unrelated.txt"), "utf8"),
    "keep",
  );
});
test("clear beats queued writes, respects pause-recording and never writes plaintext without encryption", async (t) => {
  const f = await fixture(t);
  put(f.bus, "private copied text");
  const flushing = f.cache.flush();
  await f.cache.clear();
  await flushing;
  assert.deepEqual(f.cache.index(), []);
  assert.deepEqual(await fs.readdir(f.directory), []);
  await f.cache.configure(false);
  put(f.bus, "disabled text");
  await f.cache.flush();
  assert.deepEqual(await fs.readdir(f.directory), []);
  await f.cache.configure(true);
  f.storage.isEncryptionAvailable = () => false;
  put(f.bus, "locked text");
  await f.cache.flush();
  assert.deepEqual(await fs.readdir(f.directory), []);
  assert.equal(
    f.bus.taskMaterials(f.bus.goalToken(), "url").items[0].value,
    "locked text",
  );
});
test("startup bounds corrupted cache, symlinks and partial writes without reading unrelated paths", async (t) => {
  const f = await fixture(t);
  const id = put(f.bus, "valid text");
  await f.cache.flush();
  const invalid = "11111111-1111-1111-1111-111111111111";
  await fs.writeFile(
    path.join(f.directory, invalid + ".bin"),
    Buffer.alloc(limits.fileBytes + 1),
  );
  await fs.writeFile(path.join(f.directory, id + ".bin.tmp"), "partial");
  const outside = path.join(f.directory, "keep.txt");
  await fs.writeFile(outside, "outside");
  const link = "22222222-2222-2222-2222-222222222222";
  await fs.symlink(outside, path.join(f.directory, link + ".bin"));
  const next = new MaterialCache({
    directory: f.directory,
    storage: f.storage,
  });
  await next.ready;
  t.after(() => next.close());
  assert.equal(next.index().length, 1);
  assert.equal(await fs.readFile(outside, "utf8"), "outside");
  assert.deepEqual(
    (await fs.readdir(f.directory)).sort(),
    [id + ".bin", "keep.txt"].sort(),
  );
});
test("orderly close flushes debounced materials and rejects later saves", async (t) => {
  const f = await fixture(t);
  const id = put(f.bus, "last result before quit");
  assert.equal(f.cache.pending.size, 1);
  await f.cache.close();
  assert.equal(f.cache.pending.size, 0);
  assert.equal(f.cache.flushTimer, null);
  assert((await fs.stat(path.join(f.directory, id + ".bin"))).isFile());
  put(f.bus, "late result after shutdown");
  await f.cache.flush();
  assert.equal((await fs.readdir(f.directory)).length, 1);
});
test("invalid cache directory cannot read, write or clear a symlink destination", async (t) => {
  const f = await fixture(t);
  const outside = path.join(f.directory, "outside");
  const link = path.join(f.directory, "linked-cache");
  await fs.mkdir(outside);
  const name = "11111111-1111-1111-1111-111111111111.bin";
  await fs.writeFile(path.join(outside, name), "untouched");
  await fs.symlink(outside, link);
  const cache = new MaterialCache({ directory: link, storage: f.storage });
  t.after(() => cache.close());
  await cache.ready;
  f.bus.materialArchive = cache;
  put(f.bus, "must not escape task-temp");
  await cache.flush();
  await cache.clear();
  await cache.configure(false);
  assert.deepEqual(cache.index(), []);
  assert.deepEqual(await fs.readdir(outside), [name]);
  assert.equal(
    await fs.readFile(path.join(outside, name), "utf8"),
    "untouched",
  );
});

test("browser and transformed materials retain typed provenance across encrypted archive restart", async (t) => {
  const f = await fixture(t);
  f.bus.beginGoal("Collect news");
  const token = f.bus.goalToken();
  const url = "https://example.test/article?edition=zh#section";
  f.bus.putTaskMaterial(
    { key: "article", value: JSON.stringify({ title: "News", url }) },
    {
      source: "browser-dom",
      frame: 11,
      provenance: {
        bindingId: "f".repeat(32),
        page: "https://example.test",
        coverage: {
          scope: "loaded-top-document",
          truncated: true,
          reason: "item-limit",
          omittedFrames: 1,
        },
      },
    },
    token,
  );
  f.bus.putTaskMaterial(
    { key: "message", value: "News " + url },
    {
      source: "derived",
      frame: 12,
      provenance: { inputs: [{ key: "article", version: 1 }] },
    },
    token,
  );
  const id = f.bus.taskMaterials(token).archiveId;
  await f.cache.flush();
  const raw = await fs.readFile(path.join(f.directory, id + ".bin"));
  assert(!raw.includes(url));
  const restored = new MaterialCache({
    directory: f.directory,
    storage: f.storage,
  });
  await restored.ready;
  t.after(() => restored.close());
  assert.equal(
    restored.recall(id, "article").items[0].provenance.coverage.truncated,
    true,
  );
  assert.deepEqual(restored.recall(id, "message").items[0].provenance, {
    inputs: [{ key: "article", version: 1 }],
    operation: "builtin-transform",
  });
  assert.equal(restored.recall(id).referenceOnly, true);
});

test("local CLI/native file results retain acquisition provenance in the bounded encrypted archive", async (t) => {
  const f = await fixture(t);
  f.bus.beginGoal("Read reports");
  const token = f.bus.goalToken();
  const provenance = {
    capability: "files.read_text",
    root: "documents",
    version: "a".repeat(32),
    coverage: {
      scope: "configured-root",
      truncated: true,
      reason: "text-prefix",
    },
  };
  f.bus.putTaskMaterial(
    {
      key: "report",
      value: JSON.stringify({
        path: "report.txt",
        text: "private-source-value",
      }),
    },
    {
      source: "local-files",
      provenance,
    },
    token,
  );
  const id = f.bus.taskMaterials(token).archiveId;
  await f.cache.flush();
  const raw = await fs.readFile(path.join(f.directory, id + ".bin"));
  assert(!raw.includes("private-source-value"));
  const restored = new MaterialCache({
    directory: f.directory,
    storage: f.storage,
  });
  await restored.ready;
  t.after(() => restored.close());
  const record = restored.recall(id, "report").items[0];
  assert.equal(record.source, "local-files");
  assert.equal(record.provenance.root, "documents");
  assert.equal(record.provenance.coverage.truncated, true);
  assert.equal(record.provenance.version, provenance.version);
  assert.equal(restored.recall(id).referenceOnly, true);
  for (const bad of [
    { root: "home" },
    { version: "forged" },
    { capability: "files.shell" },
    { coverage: { scope: "entire-computer" } },
  ]) {
    assert.throws(
      () =>
        f.bus.putTaskMaterial(
          { key: "bad", value: "bad" },
          {
            source: "local-files",
            provenance: { ...provenance, ...bad },
          },
          token,
        ),
      /Invalid task material/,
    );
  }
});
