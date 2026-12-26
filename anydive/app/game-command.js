// Deliberately small, anchored grammar. Never infer a game key from its name,
// accept multiple actions, or turn arbitrary prose into desktop operations.
const { keys } = require("./game-motion");
const keyNames = {
  空格: "space",
  空格键: "space",
  回车: "enter",
  回车键: "enter",
  上: "up",
  下: "down",
  左: "left",
  右: "right",
};
const directions = {
  左: [-1, 0],
  右: [1, 0],
  上: [0, -1],
  下: [0, 1],
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
};
// Enter only the setup UI, not tracking or mouse control. Ordinary mentions
// of games (including camera rock-paper-scissors) are not input consent.
function opensSetup(text) {
  return (
    typeof text === "string" &&
    /^(?:请|帮我)?(?:进入|打开|开启|启动)(?:游戏模式|隔空控制|手势追踪)[。.!！]?$/u.test(
      text.trim(),
    )
  );
}
function command(text) {
  if (typeof text !== "string" || text.length > 160) return null;
  const s = text
    .normalize("NFKC")
    .trim()
    .replace(/[。.!！?？]$/u, "")
    .trim()
    .toLowerCase();
  if (
    /^(?:确认这次操作|确认这个映射|确认这个绑定|确认这组规则|确认规则|confirm proposal)$/u.test(
      s,
    )
  )
    return { type: "confirm" };
  if (/^(?:开始游戏|开始游玩|start playing)$/u.test(s))
    return { type: "start" };
  if (
    /^(?:暂停并调整规则|暂停并修改规则|调整规则|修改规则|pause and edit controls|edit controls)$/u.test(
      s,
    )
  )
    return { type: "edit" };
  if (/^(?:取消建议|取消这次操作|cancel proposal)$/u.test(s))
    return { type: "pause" };
  if (/^(?:暂停|停|停止|停下|暂停游戏|暂停控制|pause|stop)$/u.test(s))
    return { type: "pause" };
  if (
    /^(?:退出游戏模式|退出隔空控制|关闭隔空控制|退出控制|exit game mode|exit air control)$/u.test(
      s,
    )
  )
    return { type: "close" };
  if (/^(?:预览|重新预览|继续|恢复|preview|resume)$/u.test(s))
    return { type: "preview" };
  if (
    /^(?:启用手势|启用控制|开始控制|enable gestures|enable control)$/u.test(s)
  )
    return { type: "activate" };
  if (/^(?:校准|重新校准|calibrate)$/u.test(s)) return { type: "calibrate" };
  if (/^(?:帮助|怎么操作|支持哪些指令|help)$/u.test(s)) return { type: "help" };
  if (/^(?:点击|点一下|单击|左键点击|click)$/u.test(s))
    return { type: "click" };
  if (/^(?:右键点击|点击右键|右击|right click)$/u.test(s))
    return { type: "click", button: "right" };
  const key =
    /^(?:按(?:一下)?\s*|press\s+)([a-z0-9]+|空格键?|回车键?|上|下|左|右)(?:键|一下)?$/u.exec(
      s,
    );
  if (key) {
    const value = keyNames[key[1]] || key[1];
    return keys.has(value) ? { type: "key", key: value } : null;
  }
  const move =
    /^(?:向|往)?(左|右|上|下)(移动|移|滑动|滑|划动|划)(?:\s*(\d{1,3})\s*(?:像素)?)?(?:一下)?$/u.exec(
      s,
    );
  const english =
    /^(move|swipe)\s+(left|right|up|down)(?:\s+(\d{1,3})(?:\s*px)?)?$/u.exec(s);
  if (move || english) {
    const direction = move ? move[1] : english[2];
    const distance = Number((move || english)[3] || 120);
    if (distance < 1 || distance > 500) return null;
    const [x, y] = directions[direction];
    return {
      type: (move ? /[滑划]/u.test(move[2]) : english[1] === "swipe")
        ? "swipe"
        : "move",
      dx: x * distance,
      dy: y * distance,
    };
  }
  const map =
    /^(?:把)?(握拳|ok|捏合|一根手指|竖拇指)(?:映射为|改成|设为)(点击|拖动|移动|按(?:一下)?\s*(?:[a-z0-9]+|空格键?|回车键?))$/u.exec(
      s,
    );
  if (map) {
    const trigger = {
      握拳: "fist",
      ok: "ok",
      捏合: "ok",
      一根手指: "one",
      竖拇指: "thumbUp",
    }[map[1]];
    const action = { 点击: "click", 拖动: "drag", 移动: "move" }[map[2]];
    const press = !action && command(map[2]);
    if (action || press?.type === "key")
      return {
        type: "mapping",
        patch: { trigger, action: action || "key", key: press?.key || "" },
      };
  }
  return null;
}
const help =
  "Game commands: start playing, pause, preview, enable control, click, press space, move right 100, swipe left. Set mappings before play; use pause and edit controls to change them. Unknown commands never operate the desktop or start questions during play.";
module.exports = { command, help, opensSetup };
