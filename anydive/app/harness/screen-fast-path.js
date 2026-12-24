const { findLabel } = require("../controls/map");

function targetLabel(text) {
  const raw = String(text || "")
    .trim()
    .replace(/^(?:请|請)?(?:帮我|幫我)?(?:一下)?/u, "")
    .replace(/[。.!！?？]+$/u, "")
    .trim();
  if (!raw || raw.length > 80) return "";
  let match =
    /^(?:点击|點擊|点一下|點一下|点开|點開|点|點|按一下|按|选择|選擇|选中|選中|打开|打開)\s*(.{1,64}?)(?:按钮|按鈕|链接|鏈接|标签|標籤)?$/u.exec(
      raw,
    );
  if (!match) {
    match =
      /^(?:please\s+)?(?:click|tap|press|select|choose)\s+(?:on\s+)?(?:the\s+)?(.{1,64}?)(?:\s+(?:button|link|tab|menu item|option))?$/iu.exec(
        raw,
      );
  }
  const label = match?.[1]?.trim() ?? "";
  if (!label || /[，,。.!！?？;；]/u.test(label)) return "";
  if (/^(?:这个|那個|那个|它|这里|那里|this|that|it|here|there)$/iu.test(label))
    return "";
  return label;
}

function controlsOf(controls) {
  if (!Array.isArray(controls)) return [];
  return controls
    .map((item) =>
      Array.isArray(item)
        ? { role: item[0], name: item[1], x: item[2], y: item[3] }
        : item,
    )
    .filter(
      (item) =>
        item &&
        typeof item.name === "string" &&
        typeof item.role === "string" &&
        Number.isFinite(item.x) &&
        Number.isFinite(item.y),
    );
}

// A tentative pointer target from the resident screen digest. The transcript
// still commits through the normal final decision; an incorrect or ambiguous
// label simply yields no early marker.
function preselectTarget(text, controls) {
  const label = targetLabel(text);
  if (!label) return null;
  const items = controlsOf(controls);
  if (!items.length) return null;
  const found = findLabel(items, { label });
  return found ? { x: found.x, y: found.y, source: "screenDigest" } : null;
}

module.exports = { targetLabel, preselectTarget };
