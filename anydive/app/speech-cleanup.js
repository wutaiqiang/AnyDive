// Only installer-owned children of this app's private speech directory.
// Never use a model/Python/reference path supplied by a renderer or settings.
const fs = require("node:fs/promises");
const path = require("node:path");
async function uninstallManagedSpeech(userData) {
  const parent = await fs.realpath(userData);
  const root = path.join(parent, "speech-experiments");
  let stat;
  try {
    stat = await fs.lstat(root);
  } catch (error) {
    if (error.code === "ENOENT") return { removed: 0, remaining: 0 };
    throw error;
  }
  if (
    stat.isSymbolicLink() ||
    !stat.isDirectory() ||
    (await fs.realpath(root)) !== root
  )
    throw Error("实验语音目录不是应用管理的普通目录，未删除。请手动检查。");
  const names = await fs.readdir(root);
  let removed = 0;
  for (const name of names) {
    if (
      !/^(?:downloads|runtime|(?:asr|qwen3-asr|tts)-\d{4}-\d{2}-\d{2}-v\d+-(?:arm64|x64))$/.test(
        name,
      )
    )
      continue;
    // rm unlinks child symlinks rather than following them outside the root.
    await fs.rm(path.join(root, name), { recursive: true, force: true });
    removed++;
  }
  const remaining = (await fs.readdir(root)).length;
  if (!remaining) {
    try {
      await fs.rmdir(root);
    } catch (error) {
      if (!["ENOTEMPTY", "ENOENT"].includes(error.code)) throw error;
    }
  }
  return { removed, remaining };
}
module.exports = { uninstallManagedSpeech };
