const fs = require("node:fs");
const path = require("node:path");
const { normalizeBuild } = require("../app/build-info");
function buildInfo(env = process.env) {
  return normalizeBuild({
    channel: env.ANYDIVE_INTERNAL_BUILD === "1" ? "internal" : "production",
    revision: env.GITHUB_SHA,
    tag: env.GITHUB_REF_NAME,
  });
}
function writeBuildInfo(root) {
  fs.writeFileSync(
    path.join(root, "app/build-info.json"),
    JSON.stringify(buildInfo()),
  );
}
module.exports = { buildInfo, writeBuildInfo };
