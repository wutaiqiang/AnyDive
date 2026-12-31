const path = require("node:path");
const { promisify } = require("node:util");
const run = promisify(require("node:child_process").execFile);
const { knownBrowser } = require("./pilot/action-semantics");

function inventory(rows = []) {
  const seen = new Set();
  return (Array.isArray(rows) ? rows : []).filter((row) => {
    if (
      !row ||
      !Number.isSafeInteger(row.pid) ||
      row.pid <= 0 ||
      row.pid === process.pid ||
      seen.has(row.pid) ||
      typeof row.name !== "string" ||
      !row.name.trim() ||
      row.name.length > 160 ||
      /[\p{Cc}\p{Cf}]/u.test(row.name) ||
      typeof row.bundlePath !== "string" ||
      !path.isAbsolute(row.bundlePath) ||
      !row.bundlePath.endsWith(".app")
    )
      return false;
    seen.add(row.pid);
    return true;
  });
}

function findRunningApp(name, rows, foregroundPid) {
  const { normalize, aliasesOf } = require("./applications");
  const names = new Set([normalize(name), ...aliasesOf(name)].filter(Boolean));
  const matches = inventory(rows).filter(
    (row) =>
      names.has(normalize(row.name)) ||
      names.has(normalize(path.basename(row.bundlePath, ".app"))),
  );
  return (
    matches.find((row) => row.pid === foregroundPid) ||
    (matches.length === 1 ? matches[0] : matches.length ? null : undefined)
  );
}

function preferredBrowser(rows, foregroundPid, previousPid) {
  const browsers = inventory(rows).filter(
    (row) =>
      knownBrowser(row.name) ||
      knownBrowser(path.basename(row.bundlePath, ".app")),
  );
  return (
    browsers.find((row) => row.pid === foregroundPid) ||
    browsers.find((row) => row.pid === previousPid) ||
    browsers[0] ||
    null
  );
}

function context(rows, foregroundPid, previousPid) {
  const apps = inventory(rows);
  const browser = preferredBrowser(apps, foregroundPid, previousPid);
  return {
    applications: apps.map(({ name, pid }) => ({ name, pid })),
    preferredBrowser: browser ? { name: browser.name, pid: browser.pid } : null,
    policy:
      "Native running-app snapshot, not focus proof. Unless the user names a browser, reuse the current browser or preferredBrowser; do not guess Chrome or launch Safari. Use open_url for a requested website, or focus the listed running browser and verify foreground before keyboard input. Preserve existing tabs and reuse an already-open task tab. Recheck native identity at dispatch; this list can become stale.",
  };
}

async function openWebsite(
  url,
  { driver, previousPid, signal, openExternal, exec = run },
) {
  signal?.throwIfAborted();
  const browser = preferredBrowser(
    driver.runningApplications?.() || [],
    driver.active?.(),
    previousPid,
  );
  if (browser && driver.bundlePath?.(browser.pid) === browser.bundlePath) {
    // No -n: hand the URL to the existing browser, not another client instance.
    // Do not retry via a second browser on error: the first handoff may have run.
    await exec("/usr/bin/open", ["-a", browser.bundlePath, url], {
      signal,
      timeout: 2500,
    });
  } else {
    // No usable running browser: respect the OS default, never assume Safari.
    await openExternal(url);
  }
  signal?.throwIfAborted();
}

module.exports = {
  inventory,
  findRunningApp,
  preferredBrowser,
  context,
  openWebsite,
};
