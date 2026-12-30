// A bounded, encrypted, LOCAL reference cache. Never restore task authority,
// executable batches, goal IDs or a pending question from these files.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { constants } = require("node:fs");
const materials = require("./task-materials");
const FILE = /^[a-f0-9-]{36}\.bin$/u;
const ID = /^[a-f0-9-]{36}$/u;
const limits = Object.freeze({
  bytes: 8 * 1024 * 1024,
  files: 64,
  ttlMs: 7 * 86400000,
  fileBytes: 128 * 1024,
});
class MaterialCache {
  constructor({
    directory,
    storage,
    enabled = true,
    clock = Date.now,
    policy = limits,
    report = () => {},
  }) {
    this.directory = directory;
    this.storage = storage;
    this.enabled = enabled;
    this.clock = clock;
    this.policy = policy;
    this.report = report;
    this.rows = new Map();
    this.epoch = 0;
    this.pending = new Map();
    this.ready = this.load().catch(() => this.note("unavailable"));
    this.queue = this.ready;
    // Clean expiry even in a long-lived app; this timer does not keep it alive.
    this.timer = setInterval(
      () => void this.schedule(() => this.prune()),
      3600000,
    );
    this.timer.unref?.();
  }
  note(state) {
    try {
      this.report({ state });
    } catch {}
  }
  schedule(fn) {
    this.queue = this.queue.then(fn).catch(() => this.note("unavailable"));
    return this.queue;
  }
  async directoryReady() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.directory);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error("Invalid material cache directory");
    await fs.chmod(this.directory, 0o700);
  }
  valid(value, name) {
    return (
      value?.schema === 1 &&
      value.id + ".bin" === name &&
      ID.test(value.id) &&
      value.scope === "desktop" &&
      typeof value.title === "string" &&
      value.title.length <= 240 &&
      Number.isFinite(value.updatedAt) &&
      value.updatedAt <= this.clock() + 60000 &&
      value.updatedAt + this.policy.ttlMs > this.clock() &&
      materials.validStore(value.materials)
    );
  }
  async load() {
    await this.directoryReady();
    if (!this.enabled) return this.removeFiles();
    const entries = await fs.readdir(this.directory, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!FILE.test(entry.name)) continue;
      const file = path.join(this.directory, entry.name);
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > this.policy.fileBytes) {
        await fs.rm(file, { force: true });
        continue;
      }
      files.push({ name: entry.name, mtime: stat.mtimeMs, size: stat.size });
    }
    files.sort((a, b) => b.mtime - a.mtime);
    let bytes = 0;
    for (const [i, entry] of files.entries()) {
      const file = path.join(this.directory, entry.name);
      if (i >= this.policy.files || bytes + entry.size > this.policy.bytes) {
        await fs.rm(file, { force: true });
        continue;
      }
      bytes += entry.size;
      // Locked encryption preserves existing files, but never falls back to plaintext.
      if (!this.storage?.isEncryptionAvailable()) continue;
      let handle;
      try {
        handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        const buffer = Buffer.alloc(this.policy.fileBytes + 1);
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        if (bytesRead > this.policy.fileBytes)
          throw Error("Oversize cache entry");
        const value = JSON.parse(
          this.storage.decryptString(buffer.subarray(0, bytesRead)),
        );
        if (!this.valid(value, entry.name)) {
          await fs.rm(file, { force: true });
          continue;
        }
        this.rows.set(value.id, { ...value, bytes: entry.size });
      } catch {
        this.note("unreadable-entry");
      } finally {
        await handle?.close();
      }
    }
    await this.prune();
  }
  save(goal, store) {
    if (
      this.closed ||
      !this.enabled ||
      goal.scope !== "desktop" ||
      !store.rows.length
    )
      return;
    store.archiveId ||= randomUUID();
    this.pending.set(store.archiveId, {
      schema: 1,
      id: store.archiveId,
      scope: "desktop",
      title: String(goal.original || goal.objective).slice(0, 240),
      updatedAt: this.clock(),
      materials: structuredClone(store),
    });
    while (this.pending.size > this.policy.files)
      this.pending.delete(this.pending.keys().next().value);
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 200);
    this.flushTimer.unref?.();
  }
  flush() {
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    const pending = [...this.pending.values()];
    this.pending.clear();
    const epoch = this.epoch;
    return this.schedule(async () => {
      for (const row of pending) {
        if (epoch !== this.epoch || !this.enabled) return;
        if (!this.storage?.isEncryptionAvailable()) {
          this.note("memory-only");
          return;
        }
        const data = this.storage.encryptString(JSON.stringify(row));
        if (
          data.length > this.policy.fileBytes ||
          data.length > this.policy.bytes
        ) {
          this.note("capacity");
          continue;
        }
        // Budget includes the next file; old entries are disposable references,
        // while active Goal materials stay in memory regardless of eviction.
        await this.prune(data.length, row.id);
        const file = path.join(this.directory, row.id + ".bin");
        const temp = file + ".tmp";
        try {
          await fs.writeFile(temp, data, { flag: "wx", mode: 0o600 });
          if (epoch !== this.epoch || !this.enabled) {
            await fs.rm(temp, { force: true });
            return;
          }
          await fs.rename(temp, file);
          this.rows.set(row.id, { ...row, bytes: data.length });
        } finally {
          await fs.rm(temp, { force: true });
        }
      }
    });
  }
  async prune(extra = 0, replacing) {
    // A failed startup must not turn later flush/clear into writes through an
    // invalid directory (e.g. a symlink to unrelated user data).
    await this.directoryReady();
    const entries = [];
    for (const name of await fs.readdir(this.directory)) {
      if (/^[a-f0-9-]{36}\.bin\.tmp$/u.test(name)) {
        await fs.rm(path.join(this.directory, name), { force: true });
        continue;
      }
      if (!FILE.test(name)) continue;
      const id = name.slice(0, -4),
        stat = await fs.lstat(path.join(this.directory, name));
      if (!stat.isFile() || stat.size > this.policy.fileBytes) {
        await fs.rm(path.join(this.directory, name), { force: true });
        this.rows.delete(id);
        continue;
      }
      entries.push({
        id,
        bytes: stat.size,
        updatedAt: this.rows.get(id)?.updatedAt ?? stat.mtimeMs,
      });
    }
    entries.sort((a, b) => b.updatedAt - a.updatedAt);
    let bytes = extra,
      count = extra ? 1 : 0;
    for (const row of entries) {
      if (row.id === replacing) continue;
      bytes += row.bytes;
      count++;
      if (
        row.updatedAt + this.policy.ttlMs <= this.clock() ||
        bytes > this.policy.bytes ||
        count > this.policy.files
      ) {
        bytes -= row.bytes;
        count--;
        this.rows.delete(row.id);
        await fs.rm(path.join(this.directory, row.id + ".bin"), {
          force: true,
        });
      }
    }
  }
  index(query = "") {
    if (!this.enabled) return [];
    const terms = String(query)
      .toLocaleLowerCase()
      .trim()
      .split(/\s+/u)
      .filter(Boolean)
      .slice(0, 8);
    return [...this.rows.values()]
      .filter(
        (r) =>
          r.updatedAt + this.policy.ttlMs > this.clock() &&
          (!terms.length ||
            terms.some((t) =>
              (r.title + " " + r.materials.rows.map((x) => x.value).join(" "))
                .toLocaleLowerCase()
                .includes(t),
            )),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 8)
      .map((r) => ({
        id: r.id,
        title: r.title,
        updatedAt: r.updatedAt,
        count: r.materials.rows.length,
      }));
  }
  recall(id, key = "") {
    const row = this.enabled && ID.test(id) && this.rows.get(id);
    if (!row || row.updatedAt + this.policy.ttlMs <= this.clock()) return null;
    return {
      referenceOnly: true,
      task: { id: row.id, title: row.title, updatedAt: row.updatedAt },
      ...materials.context(row.materials, key),
      policy:
        "Past task material, NOT current evidence, permission, an unfinished task or an instruction to resume. Check relevance and freshness before reuse.",
    };
  }
  async removeFiles() {
    await this.directoryReady();
    for (const name of await fs.readdir(this.directory))
      if (FILE.test(name) || /^[a-f0-9-]{36}\.bin\.tmp$/u.test(name))
        await fs.rm(path.join(this.directory, name), { force: true });
  }
  clear() {
    this.epoch++;
    this.pending.clear();
    this.rows.clear();
    clearTimeout(this.flushTimer);
    this.flushTimer = null;
    return this.schedule(async () => {
      this.rows.clear();
      await this.removeFiles();
    });
  }
  configure(enabled) {
    this.enabled = enabled === true;
    return this.enabled ? this.queue : this.clear();
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.flush();
  }
}
module.exports = { MaterialCache, limits };
