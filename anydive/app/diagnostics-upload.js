const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { gunzipSync } = require("node:zlib");
const { normalizeBuild } = require("./build-info");
const { sanitizeBundle, maxBundleBytes } = require("./diagnostics");
const { DiagnosticFailure } = require("./diagnostics-github");

const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
const blobSha = (buffer) =>
  createHash("sha1")
    .update("blob " + buffer.length + "\0")
    .update(buffer)
    .digest("hex");
const maxReportBytes = maxBundleBytes;
const maxReports = 8;
function uploadProblem(error) {
  if (error instanceof DiagnosticFailure) return error.code;
  if (["EACCES", "EPERM", "EROFS"].includes(error?.code))
    return "storage-permission";
  if (["ENOSPC", "EDQUOT"].includes(error?.code)) return "storage-full";
  return "storage-error";
}
function sanitizedSnapshot(buffer) {
  try {
    if (!Buffer.isBuffer(buffer)) throw Error("Invalid diagnostic buffer");
    if (buffer.length > maxReportBytes)
      throw new DiagnosticFailure("report-too-large");
    return sanitizeBundle(buffer);
  } catch (error) {
    if (error instanceof DiagnosticFailure) throw error;
    throw new DiagnosticFailure(
      error?.code === "ERR_BUFFER_TOO_LARGE"
        ? "report-too-large"
        : "invalid-report",
    );
  }
}
function reportTime(buffer) {
  const report = JSON.parse(gunzipSync(buffer));
  return [...(report.records || []), ...(report.frames || [])].reduce(
    (latest, row) => Math.max(latest, Date.parse(row.time) || 0),
    0,
  );
}

class DiagnosticUploader {
  constructor({
    directory,
    build,
    diagnostics,
    client,
    onChange = () => {},
    onCode = () => {},
    openBrowser = async () => {},
    onAuth = () => {},
    now = Date.now,
    setTimer = setTimeout,
    clearTimer = clearTimeout,
  }) {
    this.build = normalizeBuild(build);
    this.enabled = this.build.upload && diagnostics?.enabled === true;
    this.directory = directory;
    this.diagnostics = diagnostics;
    this.client = client;
    this.onChange = onChange;
    this.onCode = onCode;
    this.openBrowser = openBrowser;
    this.onAuth = onAuth;
    this.browser = "";
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.stateFile = path.join(directory, "state.json");
    this.queueDirectory = path.join(directory, "outbox");
    this.state = {
      installation: randomUUID(),
      consent: false,
      paused: false,
      lastUpload: 0,
      lastReportTime: 0,
      lastDigest: "",
      nextAttempt: 0,
      failures: 0,
      repositoryId: this.build.uploadRepositoryId,
    };
    this.phase = "disconnected";
    this.problem = "";
    this.code = "";
    this.queue = [];
    this.dirty = true;
    this.manualState = "";
    this.generation = 0;
    this.revision = 0;
    if (!this.enabled) return;
    try {
      fs.mkdirSync(this.queueDirectory, { recursive: true, mode: 0o700 });
      fs.chmodSync(directory, 0o700);
      fs.chmodSync(this.queueDirectory, 0o700);
      this.load();
      this.readQueue();
      this.phase = this.state.paused
        ? "paused"
        : this.state.consent
          ? "ready"
          : "disconnected";
      this.save();
      if (this.state.consent && !this.state.paused) this.schedule(2000);
    } catch (error) {
      this.phase = "storage-error";
      this.problem = uploadProblem(error);
    }
  }
  load() {
    if (!fs.existsSync(this.stateFile)) return;
    const stat = fs.lstatSync(this.stateFile);
    if (!stat.isFile() || stat.size > 4096) return;
    const s = JSON.parse(fs.readFileSync(this.stateFile, "utf8"));
    if (s.repositoryId !== this.build.uploadRepositoryId) return;
    if (/^[a-f0-9-]{36}$/.test(s.installation))
      this.state.installation = s.installation;
    for (const key of ["consent", "paused"]) this.state[key] = s[key] === true;
    for (const key of ["lastUpload", "lastReportTime", "nextAttempt"])
      if (
        Number.isSafeInteger(s[key]) &&
        s[key] >= 0 &&
        s[key] <= this.now() + 15 * 60000
      )
        this.state[key] = s[key];
    if (/^[a-f0-9]{64}$/.test(s.lastDigest))
      this.state.lastDigest = s.lastDigest;
    if (Number.isInteger(s.failures))
      this.state.failures = Math.max(0, Math.min(10, s.failures));
  }
  save() {
    fs.writeFileSync(this.stateFile + ".tmp", JSON.stringify(this.state), {
      mode: 0o600,
    });
    fs.renameSync(this.stateFile + ".tmp", this.stateFile);
    fs.chmodSync(this.stateFile, 0o600);
  }
  readQueue(keep) {
    this.queue = [];
    for (const name of fs.readdirSync(this.queueDirectory)) {
      if (!/^[a-f0-9]{64}\.json\.gz$/.test(name)) continue;
      const file = path.join(this.queueDirectory, name);
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > maxReportBytes) throw Error();
        const buffer = sanitizedSnapshot(fs.readFileSync(file));
        if (digest(buffer) + ".json.gz" !== name) throw Error();
        this.queue.push({ name, time: stat.mtimeMs });
      } catch {
        fs.rmSync(file, { force: true });
      }
    }
    this.queue.sort((a, b) => a.time - b.time);
    while (this.queue.length > maxReports) {
      const index = this.queue.findIndex((entry) => entry.name !== keep);
      const [entry] = this.queue.splice(index, 1);
      fs.rmSync(path.join(this.queueDirectory, entry.name), { force: true });
    }
  }
  status() {
    return {
      enabled: this.enabled,
      repository: this.build.uploadRepository || "",
      phase: this.phase,
      connected: this.state.consent,
      paused: this.state.paused,
      pending: this.queue.length,
      lastUpload: this.state.lastUpload,
      lastReportTime: this.state.lastReportTime,
      manualState: this.manualState,
      problem: this.problem,
      code: this.code,
      browser: this.browser,
      revision: this.revision,
    };
  }
  emit() {
    this.revision++;
    this.onChange(this.status());
  }
  schedule(ms) {
    if (
      this.disposed ||
      !this.enabled ||
      !this.state.consent ||
      this.state.paused
    )
      return;
    const due = Math.max(this.now() + ms, this.state.nextAttempt);
    if (this.timer && this.timerDue <= due) return;
    this.clearTimer(this.timer);
    this.timerDue = due;
    this.timer = this.setTimer(
      () => {
        this.timer = undefined;
        void this.flush();
      },
      Math.max(0, due - this.now()),
    );
    this.timer?.unref?.();
  }
  changed(event) {
    if (!this.enabled) return;
    this.dirty = true;
    this.schedule(
      [
        "error",
        "apple-error",
        "renderer-exit",
        "call",
        "gesture",
        "art",
      ].includes(event)
        ? 20000
        : event === "local-asr"
          ? 60000
          : 5 * 60000,
    );
  }
  async verify(signal) {
    const response = await this.client.request(
      "GET",
      "repos/" + this.build.uploadRepository,
      undefined,
      signal,
    );
    if (response.status === 401) throw new DiagnosticFailure("auth-required");
    if (response.status === 403 || response.status === 404)
      throw new DiagnosticFailure("access-denied");
    if (response.status !== 200) throw new DiagnosticFailure("network");
    const repo = response.data;
    if (
      repo?.private !== true ||
      repo.id !== this.build.uploadRepositoryId ||
      repo.full_name?.toLowerCase() !==
        this.build.uploadRepository.toLowerCase()
    )
      throw new DiagnosticFailure("private-required");
    if (
      repo.permissions?.push !== true ||
      repo.archived === true ||
      repo.disabled === true
    )
      throw new DiagnosticFailure("access-denied");
  }
  connect() {
    if (
      !this.enabled ||
      this.disposed ||
      this.disconnecting ||
      this.auth ||
      this.job
    )
      return this.status();
    this.problem = "";
    this.code = "";
    this.browser = "";
    this.phase = "authorizing";
    this.onAuth({ state: "started" });
    this.state.consent = false;
    this.state.paused = false;
    const generation = ++this.generation;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    this.auth = (async () => {
      try {
        this.save();
        await this.client.login({
          signal,
          onCode: (code) => {
            if (
              generation !== this.generation ||
              !/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code)
            )
              return;
            this.code = code;
            this.onAuth({ state: "ready" });
            this.emit();
            this.onCode(code);
            // Publish and copy the code before opening a page that requires it.
            void this.openAuthorization();
          },
        });
        if (signal.aborted) return;
        this.code = "";
        this.phase = "checking";
        this.emit();
        await this.verify(signal);
        if (signal.aborted) return;
        this.state.consent = true;
        this.state.nextAttempt = 0;
        this.state.failures = 0;
        this.dirty = true;
        this.save();
        this.phase = "ready";
        this.schedule(0);
      } catch (error) {
        if (generation === this.generation) {
          this.problem = uploadProblem(error);
          this.onAuth({ state: "failed", reason: this.problem });
          this.phase = "disconnected";
        }
      } finally {
        if (generation === this.generation) this.code = "";
        this.auth = undefined;
        this.emit();
      }
    })();
    this.emit();
    return this.status();
  }
  async openAuthorization() {
    if (
      !this.enabled ||
      this.disposed ||
      this.phase !== "authorizing" ||
      !this.code
    )
      return this.status();
    const generation = this.generation;
    this.browser = "opening";
    this.emit();
    try {
      await this.openBrowser(this.code);
      if (generation === this.generation) this.browser = "opened";
    } catch {
      if (generation === this.generation) {
        this.browser = "failed";
        this.onAuth({ state: "failed", reason: "browser-open" });
      }
    }
    this.emit();
    return this.status();
  }
  pause(paused) {
    if (!this.enabled || !this.state.consent) return this.status();
    this.generation++;
    this.controller?.abort();
    this.clearTimer(this.timer);
    this.timer = undefined;
    this.state.paused = paused;
    this.manualState = "";
    this.save();
    this.phase = paused ? "paused" : "ready";
    this.problem = "";
    if (!paused) {
      this.dirty = true;
      this.schedule(0);
    }
    this.emit();
    return this.status();
  }
  async disconnect() {
    if (!this.enabled) return this.status();
    this.disconnecting = true;
    this.generation++;
    this.state.consent = false;
    this.state.paused = false;
    this.controller?.abort();
    this.clearTimer(this.timer);
    this.timer = undefined;
    this.code = "";
    this.browser = "";
    this.phase = "disconnected";
    this.manualState = "";
    this.problem = "";
    this.save();
    this.emit();
    await Promise.allSettled([this.auth, this.job]);
    try {
      this.client.forget();
    } finally {
      this.disconnecting = false;
    }
    this.emit();
    return this.status();
  }
  enqueue() {
    if (!this.dirty) return;
    const buffer = sanitizedSnapshot(this.diagnostics.bundle());
    if (buffer.length > maxReportBytes)
      throw new DiagnosticFailure("report-too-large");
    const hash = digest(buffer);
    const name = hash + ".json.gz";
    if (
      hash !== this.state.lastDigest &&
      !this.queue.some((q) => q.name === name)
    ) {
      fs.writeFileSync(path.join(this.queueDirectory, name), buffer, {
        mode: 0o600,
        flag: "wx",
      });
      this.readQueue(name);
    }
    this.dirty = false;
    return name;
  }
  uploadNow() {
    if (
      !this.enabled ||
      this.disposed ||
      !this.state.consent ||
      this.disconnecting ||
      this.auth
    )
      return Promise.resolve(this.status());
    if (this.manualJob) return this.manualJob;
    const generation = this.generation;
    this.manualState = "uploading";
    this.emit();
    // Do not reorder an automatic request already on the wire. Snapshot the
    // CURRENT logs once it settles, then upload that snapshot ahead of backlog.
    // Repeated clicks join this one job; pause/disconnect revoke it.
    this.manualJob = Promise.resolve(this.job)
      .then(() => {
        if (
          generation !== this.generation ||
          this.disposed ||
          !this.state.consent
        )
          return this.status();
        this.dirty = true;
        return this.flush({ manual: true });
      })
      .then(() => {
        if (generation === this.generation && !this.disposed) {
          this.manualState = this.problem ? "failed" : "succeeded";
          this.emit();
        }
        return this.status();
      })
      .finally(() => {
        this.manualJob = undefined;
      });
    return this.manualJob;
  }
  flush({ manual = false } = {}) {
    if (
      !this.enabled ||
      this.disposed ||
      !this.state.consent ||
      (this.state.paused && !manual) ||
      this.auth
    )
      return Promise.resolve(this.status());
    if (this.job) return this.job;
    if (!manual && this.now() < this.state.nextAttempt) {
      this.schedule(0);
      return Promise.resolve(this.status());
    }
    this.clearTimer(this.timer);
    this.timer = undefined;
    const generation = this.generation;
    this.controller = new AbortController();
    const signal = this.controller.signal;
    const active = () => !signal.aborted && generation === this.generation;
    this.job = (async () => {
      try {
        const latest = this.enqueue();
        this.problem = "";
        const entry = manual
          ? this.queue.find((q) => q.name === latest)
          : this.queue[0];
        // An unchanged snapshot may already be uploaded. Do not silently
        // substitute an old queued report for the user's latest-log request.
        if (!entry) {
          if (manual && latest !== this.state.lastDigest + ".json.gz")
            throw new DiagnosticFailure("invalid-report");
          return this.status();
        }
        this.state.nextAttempt = this.now() + 60000;
        this.save();
        this.phase = "uploading";
        this.emit();
        await this.verify(signal);
        if (!active()) return this.status();
        const file = path.join(this.queueDirectory, entry.name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile()) throw new DiagnosticFailure("invalid-report");
        if (stat.size > maxReportBytes)
          throw new DiagnosticFailure("report-too-large");
        const buffer = sanitizedSnapshot(fs.readFileSync(file));
        if (digest(buffer) + ".json.gz" !== entry.name)
          throw new DiagnosticFailure("invalid-report");
        const endpoint =
          "repos/" +
          this.build.uploadRepository +
          "/contents/diagnostics/" +
          this.state.installation +
          "/" +
          entry.name;
        const existing = await this.client.request(
          "GET",
          endpoint + "?ref=main",
          undefined,
          signal,
        );
        if (!active()) return this.status();
        const sha = blobSha(buffer);
        let uploaded = existing.status === 200 && existing.data?.sha === sha;
        if (!uploaded && existing.status === 404) {
          // A stable content path makes retries after lost responses idempotent.
          const result = await this.client.request(
            "PUT",
            endpoint,
            {
              message: "Add sanitized AnyDive diagnostic report",
              branch: "main",
              content: buffer.toString("base64"),
              committer: {
                name: "AnyDive diagnostics",
                email: "diagnostics@users.noreply.github.com",
              },
            },
            signal,
          );
          if (!active()) return this.status();
          uploaded = result.status === 201 && result.data?.content?.sha === sha;
          if (!uploaded && [409, 422].includes(result.status)) {
            const check = await this.client.request(
              "GET",
              endpoint + "?ref=main",
              undefined,
              signal,
            );
            uploaded = check.status === 200 && check.data?.sha === sha;
          }
          if (result.status === 401)
            throw new DiagnosticFailure("auth-required");
        }
        if (!active()) return this.status();
        if (!uploaded) throw new DiagnosticFailure("network");
        this.state.lastUpload = this.now();
        this.state.lastReportTime = Math.max(
          this.state.lastReportTime || 0,
          reportTime(buffer),
        );
        this.state.lastDigest = entry.name.slice(0, 64);
        this.state.failures = 0;
        this.save();
        fs.rmSync(file, { force: true });
        this.queue = this.queue.filter((q) => q.name !== entry.name);
        this.phase = this.state.paused ? "paused" : "ready";
        this.problem = "";
      } catch (error) {
        if (active()) {
          this.problem = uploadProblem(error);
          this.phase = "retry";
          this.state.failures = Math.min(10, this.state.failures + 1);
          this.state.nextAttempt =
            this.now() +
            Math.min(15 * 60000, 60000 * 2 ** (this.state.failures - 1));
          try {
            this.save();
          } catch (error) {
            this.problem = uploadProblem(error);
          }
        }
      } finally {
        this.job = undefined;
        this.emit();
        if (this.queue.length || this.dirty)
          this.schedule(this.queue.length ? 0 : 5 * 60000);
      }
      return this.status();
    })();
    // The async body can finish synchronously when there is no pending report.
    this.job
      .finally(() => {
        this.job = undefined;
      })
      .catch(() => {});
    return this.job;
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    this.clearTimer(this.timer);
    this.controller?.abort();
  }
}

module.exports = {
  DiagnosticUploader,
  digest,
  blobSha,
  maxReports,
  maxReportBytes,
};
