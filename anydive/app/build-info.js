function normalizeBuild(value = {}) {
  return Object.freeze({
    channel: value.channel === "internal" ? "internal" : "production",
    revision: /^[a-f0-9]{40}$/.test(value.revision) ? value.revision : "",
    tag: /^internal-(?:macos|voice)-[0-9]{8}(?:\.[0-9]+)?$/.test(value.tag)
      ? value.tag
      : "",
    upload: false,
  });
}
let build;
try {
  build = require("./build-info.json");
} catch {}
module.exports = { buildInfo: normalizeBuild(build), normalizeBuild };
