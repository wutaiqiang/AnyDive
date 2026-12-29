const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function fixture(invoke) {
  const elements = new Map();
  const $ = (id) => {
    if (!elements.has(id))
      elements.set(id, { hidden: false, disabled: false, textContent: "" });
    return elements.get(id);
  };
  $("settings").hidden = true;
  const source = fs.readFileSync(
    path.join(__dirname, "../app/setup.js"),
    "utf8",
  );
  const context = vm.createContext({
    $,
    prefs: {},
    tr: (s) => s,
    anydive: { invoke },
  });
  vm.runInContext(
    source.slice(
      source.indexOf("let diagnosticUploadState ="),
      source.indexOf("function showMode(preview)"),
    ),
    context,
  );
  return { $, render: (state) => context.renderDiagnosticUpload(state) };
}

test("manual upload button is wired, keeps cancel/pause usable, and ignores stale status", async () => {
  const pending = Promise.withResolvers();
  const calls = [];
  const f = fixture((...args) => {
    calls.push(args);
    return pending.promise;
  });
  const state = {
    enabled: true,
    connected: true,
    paused: true,
    phase: "paused",
    revision: 1,
  };
  f.render(state);
  assert.equal(f.$("uploadDiagnosticsNow").hidden, false);
  const uploading = f.$("uploadDiagnosticsNow").onclick();
  assert.equal(f.$("uploadDiagnosticsNow").disabled, true);
  assert.equal(f.$("disconnectDiagnostics").disabled, false);
  assert.equal(f.$("pauseDiagnostics").disabled, false);
  assert.deepEqual(calls, [["diagnostics", "upload-now"]]);
  f.render({
    ...state,
    revision: 3,
    manualState: "succeeded",
    lastReportTime: Date.UTC(2026, 11, 29, 12, 30),
  });
  pending.resolve({ ...state, revision: 2, manualState: "uploading" });
  await uploading;
  assert.match(
    f.$("diagnosticsManualStatus").textContent,
    /Latest logs uploaded/,
  );
  assert.match(
    f.$("diagnosticsUploadDetail").textContent,
    /Latest uploaded log time/,
  );
  assert.equal(f.$("pauseDiagnostics").textContent, "Resume uploads");
  assert.equal(f.$("uploadDiagnosticsNow").disabled, false);
  f.render({ ...state, revision: 4, connected: false });
  assert.equal(f.$("uploadDiagnosticsNow").hidden, true);
  const html = fs.readFileSync(path.join(__dirname, "../app/bar.html"), "utf8");
  assert.match(html, /id="uploadDiagnosticsNow"/);
  const main = fs.readFileSync(path.join(__dirname, "../app/main.js"), "utf8");
  assert.match(
    main,
    /action === "upload-now"\) return diagnosticUpload\.uploadNow\(\)/,
  );
});

test("manual failure displays its actual reason beside the retry message and leaves export available", () => {
  const f = fixture(assert.fail);
  let revision = 0;
  for (const [problem, message] of [
    ["report-too-large", /size limit.*not a folder-permission/],
    ["invalid-report", /could not be validated/],
    ["storage-permission", /not writable/],
    ["storage-full", /disk space/],
    ["storage-error", /prepare or save/],
    ["auth-required", /authorization/],
    ["network", /reach GitHub/],
  ]) {
    f.render({
      enabled: true,
      connected: true,
      phase: "retry",
      manualState: "failed",
      pending: 3,
      problem,
      revision: ++revision,
    });
    assert.match(f.$("diagnosticsUploadStatus").textContent, message);
    assert.match(f.$("diagnosticsManualStatus").textContent, message);
    assert.match(
      f.$("diagnosticsManualStatus").textContent,
      /Logs are kept locally/,
    );
    assert.match(
      f.$("diagnosticsUploadDetail").textContent,
      /Pending reports: 3/,
    );
    assert.equal(f.$("uploadDiagnosticsNow").disabled, false);
    assert.equal(f.$("exportDiagnostics").disabled, false);
  }
});
