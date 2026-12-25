const fs = require("node:fs");
const path = require("node:path");
const { normalizeBuild } = require("../app/build-info");
function localRevision() {
  try {
    return require("node:child_process")
      .execFileSync("git", ["rev-parse", "HEAD"], {
        cwd: path.resolve(__dirname, "../.."),
        encoding: "utf8",
        timeout: 1500,
        stdio: ["ignore", "pipe", "ignore"],
      })
      .trim();
  } catch {
    return "";
  }
}
function buildInfo(env = process.env, revision = localRevision) {
  return normalizeBuild({
    channel: env.ANYDIVE_INTERNAL_BUILD === "1" ? "internal" : "production",
    revision: /^[a-f0-9]{40}$/.test(env.GITHUB_SHA)
      ? env.GITHUB_SHA
      : revision(),
    tag: env.GITHUB_REF_NAME,
    upload: env.ANYDIVE_DIAGNOSTICS_UPLOAD === "1",
    caseRecording: env.ANYDIVE_CASE_RECORDING === "1",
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
