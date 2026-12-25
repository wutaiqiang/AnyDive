const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { CaseRecording, extension } = require("../app/case-recording");
const { normalizeBuild } = require("../app/build-info");
const { buildInfo } = require("../scripts/build-info");
async function fixture(t, options = {}) {
  const directory = await fs.mkdtemp(
    path.join(os.tmpdir(), "anydive-case-test-"),
  );
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const sink = new CaseRecording({
    enabled: true,
    directory,
    revision: "a".repeat(40),
    ...options,
  });
  t.after(async () => {
    if (sink.active) await sink.abort(sink.active.id);
  });
  return { directory, sink };
}
test("case recording is separately opt-in and cannot be enabled by a production build", () => {
  assert.equal(
    normalizeBuild({ channel: "production", caseRecording: true })
      .caseRecording,
    undefined,
  );
  assert.equal(
    buildInfo({ ANYDIVE_CASE_RECORDING: "1" }).caseRecording,
    undefined,
  );
  assert.equal(
    buildInfo({ ANYDIVE_INTERNAL_BUILD: "1" }).caseRecording,
    undefined,
  );
  const b = buildInfo({
    ANYDIVE_INTERNAL_BUILD: "1",
    ANYDIVE_CASE_RECORDING: "1",
  });
  assert.equal(b.caseRecording, true);
  assert.equal(b.upload, false);
  assert.throws(() => extension("video/mp4;../../outside"));
});
test("streamed chunks commit one local file with a content-free sidecar and exact bytes", async (t) => {
  const f = await fixture(t);
  const s = await f.sink.start({
    mime: "video/webm;codecs=vp8,opus",
    displayId: 1,
  });
  await f.sink.append(s.id, 0, Uint8Array.from([1, 2, 3]));
  await f.sink.append(s.id, 1, Uint8Array.from([4, 5]));
  const result = await f.sink.finish(s.id, 2, {
    systemAudio: true,
    microphone: false,
    text: "private",
    path: "/outside",
  });
  assert.equal(result.state, "saved");
  assert.deepEqual([...(await fs.readFile(result.file))], [1, 2, 3, 4, 5]);
  assert.match(result.file, /\.webm$/);
  assert.equal((await fs.stat(result.file)).mode & 0o777, 0o600);
  const meta = await fs.readFile(result.file + ".json", "utf8");
  assert.doesNotMatch(meta, /private|outside/);
  assert.equal(JSON.parse(meta).systemAudio, true);
  assert.equal(f.sink.active, null);
});
test("double start, stale chunks, format spoofing, empty output and wrong sequence are rejected", async (t) => {
  const f = await fixture(t);
  const first = f.sink.start({ mime: "video/mp4", displayId: 1 });
  await assert.rejects(
    f.sink.start({ mime: "video/mp4", displayId: 1 }),
    /already active/,
  );
  const s = await first;
  assert.throws(() => f.sink.append("old", 0, Uint8Array.of(1)), /Stale/);
  assert.throws(() => f.sink.append(s.id, 1, Uint8Array.of(1)), /order/);
  await assert.rejects(f.sink.finish(s.id, 0), /no video/);
  await f.sink.abort(s.id);
  assert.deepEqual(await fs.readdir(f.directory), []);
});
test("abort retains a nonempty partial but never reports it as saved", async (t) => {
  const f = await fixture(t);
  const s = await f.sink.start({ mime: "video/webm", displayId: 1 });
  await f.sink.append(s.id, 0, Uint8Array.of(1, 2));
  const result = await f.sink.abort(s.id);
  assert.equal(result.state, "failed");
  assert.match(result.partial, /\.partial$/);
  assert.equal(f.sink.last, undefined);
  assert.equal(f.sink.active, null);
});
test("disabled builds never create a recording directory", async (t) => {
  const f = await fixture(t, { enabled: false });
  await assert.rejects(
    f.sink.start({ mime: "video/mp4", displayId: 1 }),
    /internal builds/,
  );
  assert.deepEqual(await fs.readdir(f.directory), []);
});
test("recorder has bounded chunks and an enforced total duration", async (t) => {
  let now = Date.now();
  const f = await fixture(t, { now: () => now });
  const s = await f.sink.start({ mime: "video/webm", displayId: 1 });
  assert.throws(
    () => f.sink.append(s.id, 0, new Uint8Array(16 * 1024 ** 2 + 1)),
    /size limit/,
  );
  now += 16 * 60 * 1000;
  assert.throws(
    () => f.sink.append(s.id, 0, Uint8Array.of(1)),
    /duration limit/,
  );
});
test("abort during file preparation cleans up the late-opened empty file", async (t) => {
  const f = await fixture(t);
  const starting = f.sink.start({ mime: "video/webm", displayId: 1 });
  const id = f.sink.active.id;
  const aborting = f.sink.abort(id);
  await assert.rejects(starting, /cancelled/);
  await aborting;
  assert.equal(f.sink.active, null);
  assert.deepEqual(await fs.readdir(f.directory), []);
});
test("finish and crash-abort share one terminal file operation, including pending writes", async (t) => {
  const f = await fixture(t);
  const s = await f.sink.start({ mime: "video/webm", displayId: 1 });
  const writing = f.sink.append(s.id, 0, Uint8Array.of(7, 8));
  const finishing = f.sink.finish(s.id, 1, { durationMs: 2345 });
  const aborting = f.sink.abort(s.id);
  await writing;
  const [saved, aborted] = await Promise.all([finishing, aborting]);
  assert.equal(saved.state, "saved");
  assert.equal(saved.file, aborted.file);
  assert.equal(saved.durationMs, 2345);
  assert.deepEqual([...(await fs.readFile(saved.file))], [7, 8]);
  assert.equal(f.sink.active, null);
});
test("abort wins before finish, and duplicate aborts close the handle only once", async (t) => {
  const f = await fixture(t);
  const s = await f.sink.start({ mime: "video/webm", displayId: 1 });
  await f.sink.append(s.id, 0, Uint8Array.of(1));
  const aborting = f.sink.abort(s.id);
  const second = f.sink.abort(s.id);
  await assert.rejects(f.sink.finish(s.id, 1), /Incomplete/);
  const values = await Promise.all([aborting, second]);
  assert.equal(values[0].partial, values[1].partial);
  assert.deepEqual([...(await fs.readFile(values[0].partial))], [1]);
});
