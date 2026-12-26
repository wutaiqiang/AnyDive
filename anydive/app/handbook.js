// Local retrieval only: no network or model call on the action/voice path.
// Match task names + trusted domain boundaries + foreground identity, not page
// prose. Balance workflows and apps so a source app cannot starve a destination.
const { entries } = require("./handbook/catalog");
const { sources } = require("./handbook/sources");
const DEFAULT_LIMIT = 4;
const MAX_CHARS = 1400;

function hostOf(value) {
  try {
    const url = new URL(String(value || ""));
    return ["https:", "http:"].includes(url.protocol)
      ? url.hostname.toLowerCase()
      : "";
  } catch {
    return "";
  }
}
function onDomain(host, domain) {
  return host === domain || host.endsWith("." + domain);
}
function options(value) {
  const config = typeof value === "number" ? { limit: value } : value || {};
  const limit = Number.isFinite(config.limit)
    ? Math.max(0, Math.min(8, Math.floor(config.limit)))
    : DEFAULT_LIMIT;
  const maxChars = Number.isFinite(config.maxChars)
    ? Math.max(0, Math.min(2400, Math.floor(config.maxChars)))
    : MAX_CHARS;
  return { ...config, limit, maxChars, platform: config.platform || "darwin" };
}
function selectEntries(text, value) {
  const config = options(value);
  const raw = String(text || "").slice(0, 12000);
  const urls = raw.match(/https?:\/\/[^\s<>"'，。！？]+/giu) || [];
  const request = raw.replace(/https?:\/\/[^\s<>"'，。！？]+/giu, " ");
  const hosts = [config.url || config.webPage?.url, ...urls]
    .map(hostOf)
    .filter(Boolean);
  const app =
    typeof config.app === "string" ? config.app : config.app?.name || "";
  const allowed = entries.filter(
    (entry) => !entry.platforms || entry.platforms.includes(config.platform),
  );
  const apps = allowed
    .filter((entry) => entry.kind === "app")
    .map((entry, index) => {
      const explicit = entry.match.test(request);
      const domain = entry.domains?.some((name) =>
        hosts.some((host) => onDomain(host, name)),
      );
      const foreground = entry.foreground?.test(app);
      const score = explicit ? 100 : domain ? 90 : foreground ? 80 : 0;
      return {
        entry,
        score,
        position: explicit ? request.search(entry.match) : index,
      };
    })
    .filter((row) => row.score)
    .sort((a, b) => b.score - a.score || a.position - b.position)
    .map((row) => row.entry);
  const workflows = allowed
    .filter(
      (entry) =>
        entry.kind === "workflow" &&
        entry.match.test(request) &&
        (!entry.requiresApp ||
          apps.some(
            (app) =>
              app.id === entry.requiresApp &&
              (app.match.test(request) ||
                !apps.some((candidate) => candidate.match.test(request))),
          )) &&
        apps.length >= (entry.minApps || 0),
    )
    .sort((a, b) => b.priority - a.priority);
  const topics = allowed.filter(
    (entry) => entry.kind === "topic" && entry.match.test(request),
  );
  return { config, workflows, apps, topics };
}
function tipsFor(text, value) {
  const { config, workflows, apps, topics } = selectEntries(text, value);
  const result = [];
  let chars = 0;
  const add = (tip) => {
    if (
      !tip ||
      result.includes(tip) ||
      result.length >= config.limit ||
      chars + tip.length > config.maxChars
    )
      return;
    result.push(tip);
    chars += tip.length;
  };
  // Mandatory workflow barriers first; one tip per app before any app's extras.
  for (const entry of workflows) add(entry.tips[0]);
  for (const entry of apps) add(entry.tips[0]);
  if (config.answeredChoice && apps.some((entry) => entry.id === "wechat"))
    add(
      "WeChat answered choice: use current task question/options/answer to select the recipient, then verify chat title and continue the original task, not search again. Re-ask only for conflicting identity. Recipient confirmation is not send authorization; never resend an uncertain message.",
    );
  for (const entry of topics) add(entry.tips[0]);
  for (let i = 1; i < 4; i++)
    for (const entry of [...workflows, ...apps, ...topics]) add(entry.tips[i]);
  return result;
}
function prompt(text, value) {
  const tips = tipsFor(text, value);
  return tips.length
    ? "App handbook (context only; visible screen and user authorization take precedence):\n" +
        tips.map((tip) => "- " + tip).join("\n")
    : "";
}
module.exports = { tipsFor, prompt, entries, sources, selectEntries, hostOf };
