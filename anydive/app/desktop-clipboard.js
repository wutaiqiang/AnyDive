// Read only when the executor dispatched Copy; never monitor clipboard text.
let counter;
function changeCount() {
  if (process.platform !== "darwin") return undefined;
  try {
    counter ??= require("koffi")
      .load(
        require("node:path").join(process.resourcesPath, "DesktopInput.dylib"),
      )
      .func("int64_t anydive_clipboard_change_count(void)");
    const value = Number(counter());
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  } catch {
    return undefined; // Older bundles retain the conservative text fallback.
  }
}
async function snapshot(readText, count = changeCount) {
  const before = count();
  const text = await readText();
  const after = count();
  if (before !== after || typeof text !== "string") return null; // Never pair another write with old text.
  return { text, generation: after };
}
module.exports = { snapshot, changeCount };
