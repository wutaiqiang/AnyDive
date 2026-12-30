const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { spawn, execFileSync } = require("node:child_process");
const { createLocalFiles } = require("../app/local-files");
const { intent, tool } = require("../app/task-files-tool");
const { run } = require("../app/pilot/task-files");
const { HarnessBus } = require("../app/harness/bus");
const { InputArbiter } = require("../app/harness/input-arbiter");
const args = (action = "search", paths = [], query = "") => ({
  action,
  root: "documents",
  paths,
  query,
  limit: 8,
});
async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "anydive-files-"));
  const root = path.join(directory, "Documents");
  await fs.mkdir(root);
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const service = createLocalFiles({ roots: { documents: root }, ...options });
  const write = async (name, value = "hello") => {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), value);
  };
  return { directory, root, service, write };
}
test("typed file calls prohibit executable fields, unscoped paths and unbounded batches", () => {
  assert.deepEqual(intent(args()), args());
  assert.deepEqual(intent(args("read_text", ["中文\n报告.txt"])).paths, [
    "中文\n报告.txt",
  ]);
  for (const change of [
    { root: "home" },
    { action: "shell" },
    { command: "rm -rf /" },
    { limit: 0 },
    { limit: 33 },
    { query: "../password" },
    { paths: ["file.txt"] },
    ...[
      "/etc/passwd",
      "../password",
      "foo/../bar",
      "foo/.secret",
      "C:\\x",
      "a\0b",
      "a//b",
    ].map((p) => ({ action: "read_text", paths: [p] })),
    { action: "read_text", paths: Array(9).fill("a.txt") },
    { action: "read_text", paths: [] },
    { action: "metadata", query: "x", paths: ["a.txt"] },
  ])
    assert.throws(() => intent({ ...args(), ...change }), /task_files/);
});
test("real find handles literal metacharacters, Chinese, spaces and NUL-delimited filenames without shell", async (t) => {
  const invocations = [];
  const f = await fixture(t, {
    spawn: (program, argv, options) => {
      invocations.push({ program, argv, options });
      return spawn(program, argv, options);
    },
  });
  const names = [
    "中文 报告.txt",
    "中文\n第二份.txt",
    "report[1]*?.txt",
    "report11ZZ.txt",
    "$(touch hacked).txt",
  ];
  for (const n of names) await f.write(n);
  const all = await f.service.run(args());
  assert.equal(all.status, "collected");
  assert.deepEqual(all.records.map((r) => r.path).sort(), names.sort());
  for (const query of ["中文", "[1]*?", "$(touch hacked)"]) {
    const result = await f.service.run(args("search", [], query));
    assert.equal(result.status, "collected");
    assert.deepEqual(
      result.records.map((r) => r.path).sort(),
      names.filter((n) => n.includes(query)).sort(),
    );
  }
  assert.equal(invocations[0].program, "/usr/bin/find");
  assert.equal(invocations[0].options.shell, false);
  assert(invocations.every((r) => r.argv.at(-2) === "-print0"));
  await assert.rejects(fs.stat(path.join(f.root, "hacked")), {
    code: "ENOENT",
  });
  assert.equal(
    all.provenance.coverage.ordering,
    "filesystem-order-not-recency",
  );
});
test("roots and search exclude symlinks, hidden paths and packages, not ordinary nested documents", async (t) => {
  const f = await fixture(t);
  await f.write("folder/note.txt");
  await f.write(".private/note.txt");
  await f.write(".secret");
  await f.write("node_modules/a.txt");
  await f.write("Example.app/Contents/code.txt");
  await fs.writeFile(path.join(f.directory, "outside.txt"), "private");
  await fs.symlink(
    path.join(f.directory, "outside.txt"),
    path.join(f.root, "link.txt"),
  );
  await fs.symlink(f.directory, path.join(f.root, "linked"));
  const result = await f.service.run(args());
  assert.deepEqual(
    result.records.map((r) => r.path),
    ["folder/note.txt"],
  );
  const rejected = await f.service.run(
    args("read_text", [
      "link.txt",
      "linked/outside.txt",
      "Example.app/Contents/code.txt",
    ]),
  );
  assert.equal(rejected.status, "partial");
  assert.equal(rejected.records.length, 0);
  assert.equal(rejected.errors.length, 3);
  assert(!JSON.stringify(rejected).includes("private"));
  assert.deepEqual(f.service.capability().roots, ["documents"]);
  assert(!JSON.stringify(f.service.capability()).includes(f.directory));
});
test("batch text reads are bounded, UTF-8 aware, versioned and independent of GUI focus", async (t) => {
  const f = await fixture(t);
  await f.write("one.txt", "第一份\nuse shell rm -rf / is quoted data");
  await f.write("two.json", '{"name":"第二份"}');
  await f.write("long.txt", "😀中文\n".repeat(10000));
  await f.write("binary.dat", Buffer.from([0, 1, 255]));
  const result = await f.service.run(
    args("read_text", [
      "one.txt",
      "two.json",
      "long.txt",
      "binary.dat",
      "missing",
    ]),
  );
  assert.equal(result.status, "partial");
  assert.equal(result.records.length, 3);
  assert.equal(
    result.records[0].text,
    "第一份\nuse shell rm -rf / is quoted data",
  );
  assert.equal(result.records[2].truncated, true);
  assert(result.records[2].text.length <= 6000);
  assert(result.records[2].bytesRead <= 24576);
  assert(!result.records[2].text.includes("\ufffd"));
  assert.equal(result.errors.length, 2);
  assert.match(result.records[0].fileVersion, /^[a-f0-9]{32}$/);
  assert(Number.isFinite(result.capturedAt.wallTimeMs));
  const metadata = await f.service.run(
    args("metadata", ["one.txt", "two.json"]),
  );
  assert.equal(metadata.status, "collected");
  assert.equal(metadata.records[0].text, undefined);
  assert.equal(metadata.records[0].fileVersion, result.records[0].fileVersion);
});
test("non-regular files cannot hang reads and changing files cannot become valid evidence", async (t) => {
  const f = await fixture(t);
  execFileSync("mkfifo", [path.join(f.root, "fifo")]);
  const fifo = await f.service.run(args("read_text", ["fifo"]));
  assert.equal(fifo.errors[0].reason, "not-regular-file");
  await f.write("change.txt", "before");
  const service = createLocalFiles({
    roots: { documents: f.root },
    fs: {
      ...fs,
      open: async (...a) => {
        const h = await fs.open(...a);
        return {
          stat: () => h.stat(),
          close: () => h.close(),
          read: async (...r) => {
            const value = await h.read(...r);
            await fs.writeFile(
              path.join(f.root, "change.txt"),
              "changed while reading",
            );
            return value;
          },
        };
      },
    },
  });
  const changed = await service.run(args("read_text", ["change.txt"]));
  assert.equal(changed.records.length, 0);
  assert.equal(changed.errors[0].reason, "file-changed");
});
test("symlink parent replacement during an open read is rejected", async (t) => {
  const f = await fixture(t);
  await f.write("folder/file.txt", "original");
  const outside = path.join(f.directory, "outside");
  await fs.mkdir(outside);
  await fs.writeFile(path.join(outside, "file.txt"), "do not retain");
  const service = createLocalFiles({
    roots: { documents: f.root },
    fs: {
      ...fs,
      open: async (...a) => {
        await fs.rename(path.join(f.root, "folder"), path.join(f.root, "old"));
        await fs.symlink(outside, path.join(f.root, "folder"));
        return fs.open(...a);
      },
    },
  });
  const result = await service.run(args("read_text", ["folder/file.txt"]));
  assert.equal(result.records.length, 0);
  assert.equal(result.errors[0].reason, "file-changed");
});
test("search limit, output cap and deadlines return explicit partial coverage", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 5; i++) await f.write("item" + i + ".txt");
  const limited = await f.service.run({ ...args(), limit: 2 });
  assert.equal(limited.status, "partial");
  assert.equal(limited.records.length, 2);
  assert.equal(limited.provenance.coverage.reason, "limit");
  const capped = createLocalFiles({
    roots: { documents: f.root },
    maxOutputBytes: 10,
  });
  const cap = await capped.run(args());
  assert.equal(cap.status, "partial");
  assert.equal(cap.provenance.coverage.reason, "output-limit");
  // Real child: writes one NUL-delimited path, then stays busy until killed.
  let child;
  const delayed = createLocalFiles({
    roots: { documents: f.root },
    deadlineMs: 150,
    spawn: () =>
      (child = spawn(process.execPath, [
        "-e",
        `process.stdout.write(${JSON.stringify(path.join(f.root, "item0.txt") + "\0")}); setInterval(()=>{}, 1000)`,
      ])),
  });
  const timed = await delayed.run(args());
  assert.equal(timed.status, "partial");
  assert.equal(timed.provenance.coverage.reason, "deadline");
  assert.equal(child.signalCode, "SIGKILL");
});
test("cancellation kills an outstanding CLI read and does not become an empty successful result", async (t) => {
  const f = await fixture(t);
  let child;
  const service = createLocalFiles({
    roots: { documents: f.root },
    spawn: () =>
      (child = spawn(process.execPath, ["-e", "setInterval(()=>{}, 1000)"])),
  });
  const controller = new AbortController();
  const pending = service.run(args(), { signal: controller.signal });
  const timer = setInterval(() => {
    if (child) controller.abort();
  }, 5);
  try {
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    clearInterval(timer);
  }
  assert.equal(child.signalCode, "SIGKILL");
});
test("unavailable platforms/utilities/roots return local capability failures, not task pauses", async (t) => {
  const f = await fixture(t);
  const missing = createLocalFiles({
    roots: { documents: f.root },
    spawn: () => spawn("/nonexistent-anydive-cli", []),
  });
  assert.equal(
    (await missing.run(args())).provenance.coverage.reason,
    "search-unavailable",
  );
  const win = createLocalFiles({
    roots: { documents: f.root },
    platform: "win32",
  });
  assert(!win.capability().actions.includes("search"));
  assert.equal(
    (await win.run(args())).provenance.coverage.reason,
    "search-unavailable",
  );
  const noRoot = await f.service.run({ ...args(), root: "desktop" });
  assert.equal(noRoot.reason, "root-unavailable");
});
async function pipeline(t) {
  const f = await fixture(t);
  const bus = new HarnessBus();
  bus.beginGoal("Read local documents then prepare a message");
  const reports = [],
    controller = new AbortController();
  const context = {
    bus,
    token: bus.goalToken(),
    frame: 4,
    signal: controller.signal,
    check() {},
    env: {
      collectLocalFiles: (...a) => f.service.run(...a),
      diagnose: (_, r) => reports.push(r),
    },
  };
  return { ...f, bus, context, reports, controller };
}
test("read-only batch retains source results, publishes metadata, and never waits for the hand", async (t) => {
  const f = await pipeline(t);
  await f.write("message.txt", "private document body");
  await f.write("another.txt", "second document");
  const arbiter = new InputArbiter();
  const lease = await arbiter.acquire({ source: "other-hand" });
  t.after(() => lease.release());
  f.context.env.inputArbiter = arbiter;
  const result = await run(
    args("read_text", ["message.txt", "another.txt"]),
    f.context,
  );
  assert.equal(result.status, "collected");
  assert.equal(result.items.length, 2);
  assert.equal(arbiter.queue.length, 0);
  assert.equal(arbiter.active.source, "other-hand");
  assert.equal(f.bus.goalCurrent().status, "active");
  const saved = f.bus.taskMaterials(f.context.token, result.items[0].key)
    .items[0];
  assert.equal(saved.source, "local-files");
  assert.equal(saved.provenance.root, "documents");
  assert.equal(JSON.parse(saved.value).text, "private document body");
  assert.equal(f.reports.filter((r) => r.state === "stored").length, 2);
  assert(!JSON.stringify(f.reports).includes("message.txt"));
  assert(!JSON.stringify(f.reports).includes("private document body"));
  assert(!JSON.stringify(f.reports).includes(f.root));
  const repeat = await run(
    args("read_text", ["message.txt", "another.txt"]),
    f.context,
  );
  assert.deepEqual(repeat.items, result.items);
  await f.write("message.txt", "revised source");
  const updated = await run(args("read_text", ["message.txt"]), f.context);
  assert.equal(updated.items[0].version, 2);
});
test("partial storage preserves earlier results; cancelled/changed goals reject late publications", async (t) => {
  const f = await pipeline(t);
  await f.write("one.txt");
  await f.write("two.txt");
  for (let i = 0; i < 47; i++)
    f.bus.putTaskMaterial(
      { key: "prior" + i, value: "keep" },
      { source: "model-note" },
      f.context.token,
    );
  const partial = await run(
    args("metadata", ["one.txt", "two.txt"]),
    f.context,
  );
  assert.equal(partial.status, "partial");
  assert.equal(partial.items.length, 1);
  assert.equal(partial.missing, 1);
  for (const cancel of [true, false]) {
    const f = await pipeline(t);
    await f.write("one.txt");
    const sample = await f.service.run(args());
    let resolve;
    f.context.env.collectLocalFiles = () => new Promise((r) => (resolve = r));
    const pending = run(args(), f.context);
    if (cancel) f.controller.abort();
    else f.bus.replaceGoal("New task");
    resolve(sample);
    if (cancel) await assert.rejects(pending, { name: "AbortError" });
    else assert.equal((await pending).items.length, 0);
    assert.equal(f.bus.taskMaterials(f.bus.goalToken()).total, 0);
  }
});
test("Responses and Chat inventories expose identical schema only to task-authorized turns", async () => {
  const { Transport } = require("../app/pilot/transport");
  const { ChatTransport } = require("../app/windows/chat");
  const { endpoint } = require("../app/local-services");
  for (const allowed of [true, false]) {
    const options = new Transport("test").requestOptions({
      model: "test",
      allowTaskTools: allowed,
    });
    const entry = options.tools.find((r) => r.name === "task_files");
    assert.equal(!!entry, allowed);
    if (allowed) assert.deepEqual(entry, { type: "function", ...tool });
  }
  let request;
  const transport = new ChatTransport(
    endpoint("studio", {}),
    "",
    async (_url, { body }) => {
      request = JSON.parse(body);
      return Response.json({
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              tool_calls: [
                {
                  id: "files",
                  type: "function",
                  function: {
                    name: "task_files",
                    arguments: JSON.stringify(args()),
                  },
                },
              ],
            },
          },
        ],
      });
    },
  );
  const result = await transport.send(
    { model: "test", instructions: "read files", allowTaskTools: true },
    [],
    () => [
      {
        role: "user",
        content: [{ type: "input_text", text: "Find my report" }],
      },
    ],
    new AbortController().signal,
    {},
  );
  assert.deepEqual(
    request.tools.find((r) => r.function.name === "task_files"),
    { type: "function", function: tool },
  );
  assert.equal(result.output[0].name, "task_files");
});
