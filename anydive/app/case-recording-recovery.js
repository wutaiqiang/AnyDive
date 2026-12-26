// Internal recordings only. Discover interrupted files without trusting paths
// from a renderer; keep originals and recover bytes, not invented timestamps
// or a claim that an interrupted container has been repaired.
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const PARTIAL =
  /^AnyDive-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[a-f0-9]{8}\.(webm|mp4)\.partial$/;
const stamp = (s) => [s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(":");
class RecordingRecovery {
  constructor({ directory, enabled, active = () => null }) {
    Object.assign(this, { directory, enabled, active });
    this.entries = new Map();
    this.pending = new Map();
  }
  check() {
    if (!this.enabled) throw Error("Case recording recovery is internal-only.");
  }
  async discover() {
    this.check();
    const found = [];
    let dir;
    try {
      dir = await fs.opendir(this.directory);
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
    // Read at most 1000 entries; no recursive traversal or recording contents.
    let count = 0;
    for await (const row of dir) {
      if (++count > 1000) break;
      if (!row.isFile() || !PARTIAL.test(row.name)) continue;
      const file = path.join(this.directory, row.name);
      if (file === this.active()) continue;
      const stat = await fs.lstat(file).catch(() => null);
      if (!stat?.isFile() || !stat.size || stat.size > 4 * 1024 ** 3) continue;
      found.push({
        file,
        name: row.name,
        stamp: stamp(stat),
        bytes: stat.size,
        modifiedAt: stat.mtimeMs,
      });
    }
    found.sort((a, b) => b.modifiedAt - a.modifiedAt);
    // Tokens bind exact inode/content version, not a pathname supplied by UI.
    const old = this.entries,
      next = new Map();
    for (const entry of found.slice(0, 20)) {
      const known = [...old].find(
        ([, e]) => e.file === entry.file && e.stamp === entry.stamp,
      );
      next.set(known?.[0] || randomUUID(), entry);
    }
    this.entries = next;
    return [...next].map(([id, e]) => ({
      id,
      name: e.name,
      bytes: e.bytes,
      modifiedAt: e.modifiedAt,
    }));
  }
  recover(id) {
    this.check();
    if (this.pending.has(id)) return this.pending.get(id);
    const entry = this.entries.get(id);
    if (!entry)
      return Promise.reject(
        Error("Recording recovery expired. Refresh the list."),
      );
    const task = this.copy(entry).finally(() => this.pending.delete(id));
    this.pending.set(id, task);
    return task;
  }
  async copy(entry) {
    if (entry.file === this.active())
      throw Error("Cannot recover an active recording.");
    const source = await fs.open(
      entry.file,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    let output, target;
    try {
      const stat = await source.stat();
      if (!stat.isFile() || stamp(stat) !== entry.stamp)
        throw Error("Recording changed. Refresh the recovery list.");
      output = path.join(
        this.directory,
        entry.name.replace(
          /\.partial$/,
          `.recovered-${randomUUID().slice(0, 8)}.partial`,
        ),
      );
      target = await fs.open(output, "wx", 0o600);
      const chunk = Buffer.alloc(1024 * 1024);
      let offset = 0;
      while (offset < stat.size) {
        const { bytesRead } = await source.read(
          chunk,
          0,
          Math.min(chunk.length, stat.size - offset),
          offset,
        );
        if (!bytesRead) throw Error("Recording changed during recovery.");
        let written = 0;
        while (written < bytesRead) {
          const { bytesWritten } = await target.write(
            chunk,
            written,
            bytesRead - written,
          );
          if (!bytesWritten)
            throw Error("Recording recovery disk write failed.");
          written += bytesWritten;
        }
        offset += bytesRead;
      }
      if (
        stamp(await source.stat()) !== entry.stamp ||
        entry.file === this.active()
      )
        throw Error("Recording changed during recovery.");
      await target.sync();
      await target.close();
      target = null;
      const ext = PARTIAL.exec(entry.name)[1];
      const final = output.replace(
        new RegExp("\\." + ext + "\\.recovered-([a-f0-9]+)\\.partial$"),
        ".recovered-$1." + ext,
      );
      // Destination UUID belongs to this operation and never overwrites a previous recording.
      await fs.link(output, final);
      await fs.unlink(output);
      output = null;
      this.last = final;
      return {
        state: "recovered-unverified",
        file: final,
        bytes: stat.size,
        warning:
          "已另存中断前的数据，原件保留。视频封装可能不完整，请检查播放；这不是已验收的完整录像。",
      };
    } catch (error) {
      await target?.close().catch(() => {});
      if (output) await fs.unlink(output).catch(() => {});
      throw error;
    } finally {
      await source.close();
    }
  }
}
module.exports = { RecordingRecovery };
