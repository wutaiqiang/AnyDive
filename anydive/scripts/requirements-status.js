// Build the review index from explicit per-requirement evidence. File presence
// and passing tests do NOT certify product acceptance or native performance.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const manifestPath = path.join(root, "docs/requirements-ledger.json");
const outputPath = path.join(root, "docs/requirements-ledger_zh.md");
const labels = Object.freeze({
  path: "有路径",
  partial: "部分",
  missing: "缺实现/成果",
});
function validate(data, base = root) {
  const fail = (message) => {
    throw Error(`Requirement ledger: ${message}`);
  };
  if (data?.schemaVersion !== 1) fail("unknown schema");
  for (const key of ["reviewedAt", "baseline", "scope"])
    if (typeof data[key] !== "string" || !data[key].trim())
      fail(`missing ${key}`);
  if (!Array.isArray(data.groups) || !data.groups.length)
    fail("missing groups");
  if (!Array.isArray(data.requirements) || !data.requirements.length)
    fail("missing requirements");
  const groups = new Set();
  for (const group of data.groups) {
    if (!/^[A-Z]+$/.test(group.id) || !group.title || groups.has(group.id))
      fail("invalid/duplicate group");
    groups.add(group.id);
  }
  const ids = new Set();
  const usedGroups = new Set();
  for (const row of data.requirements) {
    if (
      !groups.has(row.group) ||
      !new RegExp(`^${row.group}-[0-9]{2}$`).test(row.id) ||
      ids.has(row.id)
    )
      fail(`invalid/duplicate ID ${row.id}`);
    ids.add(row.id);
    usedGroups.add(row.group);
    if (!Object.hasOwn(labels, row.status)) fail(`${row.id}: invalid status`);
    for (const field of ["title", "acceptance", "gap"])
      if (typeof row[field] !== "string" || !row[field].trim())
        fail(`${row.id}: missing ${field}`);
    // Never derive Mac acceptance from JS unit tests or a linked source file.
    if (!["pending", "not-required"].includes(row.native))
      fail(`${row.id}: native acceptance needs a separately reviewed artifact`);
    if (
      !Array.isArray(row.code) ||
      !row.code.length ||
      !Array.isArray(row.tests) ||
      (row.status !== "missing" && !row.tests.length)
    )
      fail(`${row.id}: missing code/test references`);
    for (const [kind, names] of [
      ["code", row.code],
      ["test", row.tests],
    ])
      for (const name of names) {
        if (
          typeof name !== "string" ||
          !/^(app|scripts|test|docs)\//.test(name) ||
          name
            .split("/")
            .some((part) => !part || part === "." || part === "..") ||
          /[\\\r\n?#]/.test(name) ||
          (kind === "test" &&
            !/^(test\/.*\.test\.js|scripts\/verify-[^/]+\.js)$/.test(name)) ||
          !fs.existsSync(path.join(base, name)) ||
          !fs.statSync(path.join(base, name)).isFile()
        )
          fail(`${row.id}: broken ${kind} reference ${name}`);
      }
  }
  if (usedGroups.size !== groups.size) fail("empty group");
  return data;
}
function counts(rows) {
  return rows.reduce(
    (sum, row) => {
      sum.total++;
      sum[row.status]++;
      if (row.native === "pending") sum.nativePending++;
      return sum;
    },
    { total: 0, path: 0, partial: 0, missing: 0, nativePending: 0 },
  );
}
const cell = (value) =>
  String(value).replaceAll("|", "\\|").replace(/\r?\n/g, " ");
const references = (names) =>
  names.map((name) => `[\`${name}\`](../${name})`).join("<br>") ||
  "尚无对应回归";
function render(data) {
  const total = counts(data.requirements);
  const lines = [
    "# AnyDive 原子需求台账（非完工声明）",
    "",
    `核对日期：${data.reviewedAt}。代码基线：\`${data.baseline}\`。`,
    "",
    data.scope,
    "",
    `共 **${total.total} 项**：**${total.path} 项有对应代码路径、${total.partial} 项部分覆盖、${total.missing} 项缺实现或缺最终成果**。这是代码覆盖分类，不是已验收数量；不输出完成百分比。`,
    "",
    "- **有路径**：找到对应实现和回归入口，仍需按本行判据验证；不等于完整实现或产品验收通过。",
    "- **部分**：已明确存在代码/集成/场景缺口，不能仅等编译就关闭。",
    "- **缺实现/成果**：未实现该能力，或尚无所要求的实测/录像成果；列出的文件仅是相关基础/验收计划。",
    `- **Mac 待验 ${total.nativePending} 项**：没有把 Node/Chromium 结果或旧构建日志当新版真机证据。编译由同事负责；功能验收仍需单独记录。`,
    "- 本表的测试链接是**核查入口，不是该条所有行为已自动通过的证明**；全量运行记录见 [持续执行记录](multistream-runtime-progress_zh.md)。",
    "- 每行必须有验收判据和具体遗留。数据源为 `requirements-ledger.json`；运行 `node scripts/requirements-status.js` 生成，`--check` 检查链接和生成漂移。",
    "",
    "## 分类汇总",
    "",
    "| 组 | 总项数 | 有路径 | 部分 | 缺实现/成果 |",
    "| --- | ---: | ---: | ---: | ---: |",
  ];
  for (const group of data.groups) {
    const sum = counts(
      data.requirements.filter((row) => row.group === group.id),
    );
    lines.push(
      `| ${group.id} ${cell(group.title)} | ${sum.total} | ${sum.path} | ${sum.partial} | ${sum.missing} |`,
    );
  }
  lines.push("", "## 明确未闭环，不能当成只差真机", "");
  for (const row of data.requirements.filter((row) => row.status !== "path"))
    lines.push(
      `- **${row.id} ${row.title}**（${labels[row.status]}）：${row.gap}`,
    );
  for (const group of data.groups) {
    lines.push(
      "",
      `## ${group.id} ${group.title}`,
      "",
      "| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |",
      "| --- | --- | --- | --- | --- | --- |",
    );
    for (const row of data.requirements.filter(
      (item) => item.group === group.id,
    ))
      lines.push(
        `| **${row.id}** ${cell(row.title)} | ${labels[row.status]} | ${references(row.code)} | ${references(row.tests)} | ${cell(row.acceptance)} | ${cell(row.gap)}；${row.native === "pending" ? "Mac 待验" : "不涉及 Mac 验收"} |`,
      );
  }
  return lines.join("\n") + "\n";
}
if (require.main === module) {
  const data = validate(JSON.parse(fs.readFileSync(manifestPath, "utf8")));
  const markdown = render(data);
  if (process.argv.includes("--check")) {
    if (fs.readFileSync(outputPath, "utf8") !== markdown)
      throw Error(
        "Requirement index drifted: run node scripts/requirements-status.js",
      );
  } else fs.writeFileSync(outputPath, markdown);
  process.stdout.write(JSON.stringify(counts(data.requirements)) + "\n");
}
module.exports = { validate, render, counts };
