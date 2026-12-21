const fs = require("node:fs");
const path = require("node:path");
const { normalizeBuild } = require("../app/build-info");
function buildInfo(env = process.env) {
  return normalizeBuild({
    channel: env.ANYDIVE_INTERNAL_BUILD === "1" ? "internal" : "production",
    revision: env.GITHUB_SHA,
    tag: env.GITHUB_REF_NAME,
    upload: env.ANYDIVE_DIAGNOSTICS_UPLOAD === "1",
    uploadRepository: env.ANYDIVE_DIAGNOSTICS_REPOSITORY,
    uploadRepositoryId: Number(env.ANYDIVE_DIAGNOSTICS_REPOSITORY_ID),
  });
}
function writeBuildInfo(root) {
  fs.writeFileSync(
    path.join(root, "app/build-info.json"),
    JSON.stringify(buildInfo()),
  );
}
module.exports = { buildInfo, writeBuildInfo };
