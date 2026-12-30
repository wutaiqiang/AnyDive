// Typed, read-only local capability. No model-supplied program, shell, flags,
// working directory or absolute path. Independent of the desktop input lease.
const nodeFS = require("node:fs");
const path = require("node:path");
const { spawn: nodeSpawn } = require("node:child_process");
const { createHash } = require("node:crypto");
const { decisionTime } = require("./system-clock");
const { intent, roots: aliases, relativePath } = require("./task-files-tool");
const hash = (v) => createHash("sha256").update(v).digest("hex").slice(0, 32);
const identity = (s) => `${s.dev}:${s.ino}`;
const revision = (s) =>
  hash(`${identity(s)}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`);
const excluded = (p) =>
  p
    .split("/")
    .some(
      (s) =>
        s.startsWith(".") ||
        s === "node_modules" ||
        /\.(app|bundle|framework|photoslibrary)$/iu.test(s),
    );
const fail = (reason) => {
  throw Object.assign(new Error(reason), { reason });
};
const reasonOf = (e) =>
  e?.reason ||
  {
    EACCES: "permission-denied",
    EPERM: "permission-denied",
    ENOENT: "not-found",
    ELOOP: "symlink-not-supported",
    ENOTDIR: "path-changed",
  }[e?.code] ||
  "local-read-unavailable";

function createLocalFiles({
  roots,
  fs = nodeFS.promises,
  spawn = nodeSpawn,
  platform = process.platform,
  deadlineMs = 2000,
  maxOutputBytes = 128 * 1024,
} = {}) {
  const configured = () =>
    typeof roots === "function" ? roots() : roots || {};
  const capability = () => ({
    available: aliases.some((k) => path.isAbsolute(configured()[k] || "")),
    roots: aliases.filter((k) => path.isAbsolute(configured()[k] || "")),
    actions:
      platform === "win32"
        ? ["read_text", "metadata"]
        : ["search", "read_text", "metadata"],
    policy:
      "Read-only configured roots; hidden/package/symlink paths excluded. Search order is not recency. Partial results are not exhaustive.",
    maxBatch: 8,
  });
  async function rootFor(alias) {
    const requested = configured()[alias];
    if (!requested || !path.isAbsolute(requested)) fail("root-unavailable");
    const absolute = await fs.realpath(requested),
      stat = await fs.lstat(absolute);
    if (!stat.isDirectory()) fail("root-unavailable");
    return { requested, absolute, identity: identity(stat) };
  }
  async function checkRoot(root) {
    if (
      (await fs.realpath(root.requested)) !== root.absolute ||
      identity(await fs.lstat(root.absolute)) !== root.identity
    )
      fail("root-changed");
  }
  async function locate(root, relative) {
    if (!relativePath(relative) || excluded(relative))
      fail("path-outside-scope");
    await checkRoot(root);
    let absolute = root.absolute;
    const chain = [];
    const parts = relative.split("/");
    for (let i = 0; i < parts.length; i++) {
      absolute = path.join(absolute, parts[i]);
      const stat = await fs.lstat(absolute);
      if (stat.isSymbolicLink()) fail("symlink-not-supported");
      if (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile())
        fail("not-regular-file");
      chain.push(identity(stat));
      if (i === parts.length - 1) {
        if ((await fs.realpath(absolute)) !== absolute) fail("path-changed");
        return { absolute, stat, chain: chain.join("/") };
      }
    }
  }
  async function inspect(root, relative, text, signal) {
    signal.throwIfAborted();
    const before = await locate(root, relative);
    let value,
      truncated = false,
      bytesRead = 0;
    if (text) {
      const flags =
        nodeFS.constants.O_RDONLY |
        (nodeFS.constants.O_NOFOLLOW || 0) |
        (nodeFS.constants.O_NONBLOCK || 0);
      const handle = await fs.open(before.absolute, flags);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || revision(stat) !== revision(before.stat))
          fail("file-changed");
        const buffer = Buffer.alloc(24 * 1024);
        while (bytesRead < buffer.length) {
          signal.throwIfAborted();
          const r = await handle.read(
            buffer,
            bytesRead,
            buffer.length - bytesRead,
            bytesRead,
          );
          if (!r.bytesRead) break;
          bytesRead += r.bytesRead;
        }
        truncated = stat.size > bytesRead;
        let decoded;
        try {
          // streaming allows a cut UTF-8 sequence only when this is a prefix.
          decoded = new TextDecoder("utf-8", { fatal: true }).decode(
            buffer.subarray(0, bytesRead),
            { stream: truncated },
          );
        } catch {
          fail("not-utf8-text");
        }
        if (/[\x00-\x08\x0b\x0e-\x1f]/u.test(decoded)) fail("not-text-file");
        value = decoded.slice(0, 6000);
        if (/[\uD800-\uDBFF]$/u.test(value)) value = value.slice(0, -1);
        truncated ||= value.length < decoded.length;
        if (revision(await handle.stat()) !== revision(stat))
          fail("file-changed");
      } finally {
        await handle.close();
      }
    }
    signal.throwIfAborted();
    const after = await locate(root, relative);
    if (
      before.chain !== after.chain ||
      revision(before.stat) !== revision(after.stat)
    )
      fail("file-changed");
    return {
      path: relative,
      size: after.stat.size,
      modifiedAtMs: after.stat.mtimeMs,
      extension: path.extname(relative).slice(0, 32),
      fileVersion: revision(after.stat),
      ...(text && { text: value, bytesRead, truncated }),
    };
  }
  async function search(root, args, signal) {
    if (platform === "win32")
      return { records: [], truncated: true, reason: "search-unavailable" };
    signal.throwIfAborted();
    // -P, -iname, -prune and -print0 are shared by BSD/macOS and GNU find.
    // Literal glob escaping, argument arrays and shell:false keep filenames data.
    const pattern = "*" + args.query.replace(/[\\*?\[\]]/gu, "\\$&") + "*";
    const argv = [
      "-P",
      root.absolute,
      "(",
      "-type",
      "d",
      "(",
      "-name",
      ".*",
      "-o",
      "-name",
      "node_modules",
      "-o",
      "-iname",
      "*.app",
      "-o",
      "-iname",
      "*.bundle",
      "-o",
      "-iname",
      "*.framework",
      "-o",
      "-iname",
      "*.photoslibrary",
      ")",
      "-prune",
      ")",
      "-o",
      "(",
      "-type",
      "f",
      "!",
      "-name",
      ".*",
      "-iname",
      pattern,
      "-print0",
      ")",
    ];
    const found = await new Promise((resolve, reject) => {
      const child = spawn("/usr/bin/find", argv, {
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let bytes = 0,
        pending = Buffer.alloc(0),
        reason = "",
        finished = false;
      const candidates = [];
      const stop = (why) => {
        reason ||= why;
        child.kill("SIGKILL");
      };
      const abort = () => stop("cancelled");
      const timer = setTimeout(() => stop("deadline"), deadlineMs);
      const finish = (error, code) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (signal.aborted) return reject(signal.reason);
        if (error && !reason)
          reason =
            error.code === "ENOENT" ? "search-unavailable" : "search-failed";
        if (code && !reason) reason = "search-incomplete";
        resolve({ candidates, reason });
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      child.on("error", (e) => finish(e));
      child.on("close", (code) => finish(null, code));
      child.stderr.on("data", () => {}); // Drain, never log local paths.
      child.stdout.on("data", (chunk) => {
        if (reason || finished) return;
        const remaining = Math.max(0, maxOutputBytes - bytes);
        bytes += chunk.length;
        pending = Buffer.concat([pending, chunk.subarray(0, remaining)]);
        let at;
        while ((at = pending.indexOf(0)) !== -1) {
          const raw = pending.subarray(0, at);
          pending = pending.subarray(at + 1);
          let absolute;
          try {
            absolute = new TextDecoder("utf-8", { fatal: true }).decode(raw);
          } catch {
            stop("unsupported-filename");
            break;
          }
          const relative = path.relative(root.absolute, absolute);
          if (!relativePath(relative)) {
            stop("unsupported-filename");
            break;
          }
          if (excluded(relative)) continue;
          if (
            !path
              .basename(relative)
              .toLocaleLowerCase()
              .includes(args.query.toLocaleLowerCase())
          )
            continue;
          candidates.push(relative);
          if (candidates.length > args.limit) {
            stop("limit");
            break;
          }
        }
        if (bytes > maxOutputBytes) stop("output-limit");
      });
    });
    let reason = found.reason;
    const records = [];
    for (const relative of found.candidates.slice(0, args.limit)) {
      try {
        records.push(await inspect(root, relative, false, signal));
      } catch (error) {
        signal.throwIfAborted();
        reason ||= reasonOf(error);
      }
    }
    return { records, truncated: !!reason, reason };
  }
  async function run(input, { signal = new AbortController().signal } = {}) {
    const args = intent(input),
      started = performance.now();
    signal.throwIfAborted();
    try {
      const root = await rootFor(args.root);
      let records,
        truncated = false,
        reason = "",
        errors = [];
      if (args.action === "search")
        ({ records, truncated, reason } = await search(root, args, signal));
      else {
        const paths = [...new Set(args.paths)];
        records = [];
        // Two independent reads at a time, never dependent on GUI focus/hand.
        for (let i = 0; i < paths.length; i += 2) {
          const rows = await Promise.all(
            paths.slice(i, i + 2).map(async (relative) => {
              try {
                return await inspect(
                  root,
                  relative,
                  args.action === "read_text",
                  signal,
                );
              } catch (error) {
                signal.throwIfAborted();
                errors.push({ path: relative, reason: reasonOf(error) });
                return null;
              }
            }),
          );
          records.push(...rows.filter(Boolean));
        }
        truncated = records.some((r) => r.truncated) || errors.length > 0;
        reason = errors.length
          ? "some-files-unavailable"
          : truncated
            ? "text-prefix"
            : "";
      }
      await checkRoot(root);
      signal.throwIfAborted();
      const coverage = {
        scope: "configured-root",
        truncated,
        reason,
        excluded: "hidden,packages,symlinks,node_modules",
        ordering: "filesystem-order-not-recency",
      };
      const version = hash(
        JSON.stringify({
          action: args.action,
          root: args.root,
          records,
          coverage,
        }),
      );
      return {
        status: truncated ? "partial" : "collected",
        records,
        errors,
        provenance: {
          capability: "files." + args.action,
          root: args.root,
          version,
          coverage,
        },
        capturedAt: decisionTime(),
        durationMs: Math.round(performance.now() - started),
      };
    } catch (error) {
      signal.throwIfAborted();
      return {
        status: "unavailable",
        reason: reasonOf(error),
        durationMs: Math.round(performance.now() - started),
      };
    }
  }
  return { capability, run };
}
module.exports = { createLocalFiles };
