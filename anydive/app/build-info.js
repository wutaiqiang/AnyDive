function normalizeBuild(value = {}) {
  const internal = value.channel === "internal";
  const repository =
    typeof value.uploadRepository === "string" &&
    /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(value.uploadRepository)
      ? value.uploadRepository
      : "";
  const repositoryId =
    Number.isSafeInteger(value.uploadRepositoryId) &&
    value.uploadRepositoryId > 0
      ? value.uploadRepositoryId
      : 0;
  const upload =
    internal && value.upload === true && !!repository && !!repositoryId;
  return Object.freeze({
    channel: internal ? "internal" : "production",
    revision: /^[a-f0-9]{40}$/.test(value.revision) ? value.revision : "",
    tag: /^internal-(?:macos|voice)-[0-9]{8}(?:\.[0-9]+)?$/.test(value.tag)
      ? value.tag
      : "",
    upload,
    ...(internal && value.caseRecording === true
      ? { caseRecording: true }
      : {}),
    ...(upload
      ? { uploadRepository: repository, uploadRepositoryId: repositoryId }
      : {}),
  });
}
let build;
try {
  build = require("./build-info.json");
} catch {}
module.exports = { buildInfo: normalizeBuild(build), normalizeBuild };
