// Read the active tab from common macOS browsers. Web prewarm uses this only
// as an optimization; failures (no Automation permission, no window, an
// unsupported browser) silently disable the prefetch for that capture.
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);

const browsers = [
  {
    key: "chrome",
    label: "Google Chrome",
    names: [
      "google chrome",
      "chrome",
      "chrome浏览器",
      "谷歌浏览器",
      "google chrome canary",
      "chrome canary",
    ],
    bundleIds: ["com.google.Chrome", "com.google.Chrome.canary"],
    dialect: "chromium",
  },
  {
    key: "edge",
    label: "Microsoft Edge",
    names: ["microsoft edge", "edge", "msedge"],
    bundleIds: ["com.microsoft.edgemac", "com.microsoft.Edge"],
    dialect: "chromium",
  },
  {
    key: "brave",
    label: "Brave Browser",
    names: ["brave browser", "brave"],
    bundleIds: ["com.brave.Browser"],
    dialect: "chromium",
  },
  {
    key: "arc",
    label: "Arc",
    names: ["arc", "arc browser"],
    bundleIds: ["company.thebrowser.Browser"],
    dialect: "chromium",
  },
  {
    key: "vivaldi",
    label: "Vivaldi",
    names: ["vivaldi"],
    bundleIds: ["com.vivaldi.Vivaldi"],
    dialect: "chromium",
  },
  {
    key: "chromium",
    label: "Chromium",
    names: ["chromium"],
    bundleIds: ["org.chromium.Chromium"],
    dialect: "chromium",
  },
  {
    key: "safari",
    label: "Safari",
    names: ["safari", "safari浏览器"],
    bundleIds: ["com.apple.Safari"],
    dialect: "safari",
  },
];

function normalizeName(value) {
  return String(value || "")
    .normalize("NFKC")
    .trim()
    .replace(/\.app$/i, "")
    .replace(/\s+/gu, " ")
    .toLowerCase();
}

function browserFor(app = "", bundlePath = "") {
  const names = [normalizeName(app)];
  if (bundlePath) names.push(normalizeName(path.basename(String(bundlePath))));
  const match = browsers.find((browser) =>
    names.some((name) => name && browser.names.includes(name)),
  );
  return match || null;
}

function appleScript(browser) {
  const id = browser.bundleIds[0];
  if (!id) return "";
  if (browser.dialect === "chromium") {
    return [
      `tell application id ${JSON.stringify(id)}`,
      '  if (count of windows) is 0 then return ""',
      "  set activeTab to active tab of front window",
      "  return (URL of activeTab) & linefeed & (title of activeTab)",
      "end tell",
    ].join("\n");
  }
  if (browser.dialect === "safari") {
    return [
      `tell application id ${JSON.stringify(id)}`,
      '  if (count of windows) is 0 then return ""',
      "  set activeTab to current tab of front window",
      "  return (URL of activeTab) & linefeed & (name of activeTab)",
      "end tell",
    ].join("\n");
  }
  return "";
}

function normalizeUrl(value) {
  const raw = String(value || "")
    .trim()
    .replace(/\0/g, "");
  if (!raw || raw.length > 4096) return "";
  let url;
  try {
    url = new URL(raw);
  } catch {
    return "";
  }
  if (!["http:", "https:"].includes(url.protocol)) return "";
  url.hash = "";
  return url.href.length <= 2048 ? url.href : "";
}

async function readActiveTab({
  app = "",
  bundlePath = "",
  exec = run,
  timeout = 1800,
} = {}) {
  const browser = browserFor(app, bundlePath);
  if (!browser) return null;
  const script = appleScript(browser);
  if (!script) return null;
  try {
    const result = await exec("/usr/bin/osascript", ["-e", script], {
      timeout,
      maxBuffer: 16 * 1024,
    });
    const stdout = String(result?.stdout || "")
      .replace(/\r\n?/g, "\n")
      .replace(/\n+$/u, "");
    if (!stdout) return null;
    const [rawUrl, ...rest] = stdout.split("\n");
    const url = normalizeUrl(rawUrl);
    if (!url) return null;
    return {
      browser: browser.key,
      app: browser.label,
      url,
      title: rest.join(" ").trim().slice(0, 240),
    };
  } catch {
    return null;
  }
}

module.exports = {
  browserFor,
  appleScript,
  normalizeUrl,
  readActiveTab,
};
