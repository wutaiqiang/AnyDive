// Only confirmed control rules, never target handles, screenshots, camera
// consent or input authority, survive a restart. A load always proposes rules.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { profile } = require("./game-dialogue");
function name(value) {
  if (typeof value !== "string") throw Error("Enter a game profile name.");
  const n = value.normalize("NFKC").trim();
  if (!n || [...n].length > 40 || /[\p{Cc}]/u.test(n))
    throw Error("Use a profile name of 1–40 characters.");
  return n;
}
const examples = [
  {
    id: "example-fruit",
    name: "切水果 · 本地滑动",
    value: {
      bindings: [],
      mapping: { action: "drag", trigger: "continuous", key: "" },
    },
  },
  {
    id: "example-lol",
    name: "英雄联盟 · 参考键位，先核对",
    value: {
      bindings: [
        ["一技能", "q"],
        ["二技能", "w"],
        ["三技能", "e"],
        ["终极技能", "r"],
      ].map(([name, key]) => ({ name, command: { type: "key", key } })),
      mapping: {
        action: "move",
        trigger: "continuous",
        key: "",
        extras: [
          { action: "click", trigger: "ok", button: "right" },
          { action: "key", trigger: "fist", key: "q" },
          { action: "key", trigger: "one", key: "e" },
          { action: "key", trigger: "thumbUp", key: "r" },
        ],
      },
    },
  },
  {
    id: "example-honor",
    name: "王者荣耀 / 模拟器 · 自定义键位参考",
    value: {
      bindings: [
        ["一技能", "q"],
        ["二技能", "e"],
        ["三技能", "r"],
        ["普攻", "space"],
      ].map(([name, key]) => ({ name, command: { type: "key", key } })),
      mapping: {
        action: "move",
        trigger: "continuous",
        key: "",
        extras: [
          { action: "click", trigger: "ok" },
          { action: "key", trigger: "fist", key: "space" },
          { action: "key", trigger: "one", key: "q" },
          { action: "key", trigger: "thumbUp", key: "e" },
        ],
      },
    },
  },
];
class GameProfiles {
  constructor(file) {
    this.file = file;
    this.rows = [];
    this.loaded = false;
  }
  read() {
    if (this.loaded) return;
    let value;
    try {
      const stat = fs.lstatSync(this.file);
      if (!stat.isFile() || stat.size > 128 * 1024)
        throw Error("Invalid game profile file.");
      value = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") {
        this.loaded = true;
        return;
      }
      this.loaded = false;
      throw error;
    }
    if (
      value.schema !== 1 ||
      !Array.isArray(value.profiles) ||
      value.profiles.length > 20
    ) {
      this.loaded = false;
      throw Error("Invalid game profile file.");
    }
    const checked = value.profiles.map((r) => ({
      id: r.id,
      name: name(r.name),
      value: profile(r.value),
    }));
    if (
      checked.some(
        (r) => typeof r.id !== "string" || !/^saved-[a-f0-9-]{36}$/.test(r.id),
      ) ||
      new Set(checked.map((r) => r.id)).size !== checked.length
    ) {
      this.loaded = false;
      throw Error("Invalid game profile file.");
    }
    this.rows = checked;
    this.loaded = true;
  }
  list() {
    this.read();
    return [
      ...examples.map((r) => ({ ...r, example: true })),
      ...this.rows,
    ].map(({ id, name, example }) => ({ id, name, example: !!example }));
  }
  get(id) {
    this.read();
    const row = [...examples, ...this.rows].find((r) => r.id === id);
    if (!row) throw Error("Game profile not found.");
    return { ...row, value: profile(row.value) };
  }
  write(next) {
    const tmp = this.file + "." + randomUUID() + ".tmp";
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      fs.writeFileSync(tmp, JSON.stringify({ schema: 1, profiles: next }), {
        flag: "wx",
        mode: 0o600,
      });
      fs.renameSync(tmp, this.file);
    } finally {
      try {
        fs.unlinkSync(tmp);
      } catch {}
    }
    this.rows = next;
  }
  save(label, value) {
    this.read();
    const n = name(label),
      checked = profile(value);
    const old = this.rows.find((r) => r.name === n);
    if (!old && this.rows.length >= 20)
      throw Error("At most 20 saved game profiles.");
    const row = {
      id: old?.id || "saved-" + randomUUID(),
      name: n,
      value: checked,
    };
    this.write([...this.rows.filter((r) => r.id !== row.id), row]);
    return row.id;
  }
  remove(id) {
    this.read();
    if (!this.rows.some((r) => r.id === id))
      throw Error("Saved profile not found.");
    this.write(this.rows.filter((r) => r.id !== id));
  }
}
module.exports = { GameProfiles };
