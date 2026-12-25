(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveScreenInk = api;
})(globalThis, function () {
  const colors = Object.freeze({
    yellow: "#ffd43b",
    red: "#ff5c70",
    blue: "#4da3ff",
    green: "#45dc97",
    white: "#ffffff",
  });
  const positions = Object.freeze({
    center: [500, 500],
    left: [250, 500],
    right: [750, 500],
    top: [500, 250],
    bottom: [500, 750],
    "top-left": [250, 250],
    "top-right": [750, 250],
    "bottom-left": [250, 750],
    "bottom-right": [750, 750],
  });
  const places = {
    中央: "center",
    中间: "center",
    中心: "center",
    左边: "left",
    右边: "right",
    上方: "top",
    下方: "bottom",
    左上角: "top-left",
    右上角: "top-right",
    左下角: "bottom-left",
    右下角: "bottom-right",
  };
  const shades = {
    红: "red",
    黄: "yellow",
    蓝: "blue",
    绿: "green",
    白: "white",
  };
  const shapes = {
    圆圈: "circle",
    圆: "circle",
    圈: "circle",
    直线: "line",
    横线: "line",
    竖线: "line",
    斜线: "line",
    线: "line",
    箭头: "arrow",
    方框: "box",
    矩形: "box",
  };
  const placePattern = Object.keys(places).join("|");
  const placement = `在(?:(?:当前)?(?:屏幕|桌面)(?:上|的)?\\s*)?(${placePattern})?\\s*`;
  const draw = new RegExp(
    `^(?:${placement})?(?:画出|绘制|画)(?:一个|一条|个|条|一笔)?\\s*(?:([红黄蓝绿白])色?的?)?(?:(水平|横|垂直|竖|斜)的?)?(${Object.keys(shapes).join("|")})(?:\\s*${placement})?(?:一下|吧)?$`,
    "u",
  );

  // Strict local commands only. Unknown targets, negations, questions and
  // mixed requests must not be silently turned into a center-screen circle.
  function command(input) {
    if (typeof input !== "string" || input.length > 120) return null;
    const text = input
      .trim()
      .replace(/[。.!！]+$/u, "")
      .trim()
      .replace(/^(?:(?:请你?|帮我|给我|再)\s*){1,3}/u, "")
      .replace(/^please\s+/iu, "");
    if (
      /^(?:(?:清除|清空|擦掉|擦除)(?:(?:当前)?(?:屏幕|桌面)(?:上|上的|的)?)?(?:所有)?(?:标注|圈注|画线|笔迹|涂鸦)|(?:clear|erase|remove)(?: all)?(?: screen)? (?:annotations|ink|drawings))$/iu.test(
        text,
      )
    )
      return { action: "clear" };
    if (
      /^(?:撤销|撤回|擦掉)上一笔(?:标注)?$|^undo (?:the )?(?:last )?(?:stroke|annotation)$/iu.test(
        text,
      )
    )
      return { action: "undo" };
    const match = draw.exec(text);
    if (match) {
      if (match[1] && match[5]) return null;
      const direction = match[3] || match[4];
      return {
        action: "draw",
        shape: shapes[match[4]],
        color: shades[match[2]] || "yellow",
        position: places[match[1] || match[5]] || "center",
        direction: /垂直|竖/u.test(direction)
          ? "vertical"
          : /斜/u.test(direction)
            ? "diagonal"
            : "horizontal",
      };
    }
    const english =
      /^draw (?:a |an )?(?:(red|yellow|blue|green|white) )?(?:(horizontal|vertical|diagonal) )?(line|circle|arrow|box)(?: (?:on|in|at) (?:the )?(?:(center|left|right|top|bottom|top left|top right|bottom left|bottom right)(?: of (?:the )?)? ?)?(?:screen|desktop))?$/iu.exec(
        text,
      );
    return english
      ? {
          action: "draw",
          shape: english[3].toLowerCase(),
          color: english[1]?.toLowerCase() || "yellow",
          direction: english[2]?.toLowerCase() || "horizontal",
          position: english[4]?.toLowerCase().replace(" ", "-") || "center",
        }
      : null;
  }

  function stroke(request, id, bounds) {
    if (
      !Object.hasOwn(positions, request.position) ||
      !Object.hasOwn(colors, request.color) ||
      !["line", "arrow", "circle", "box"].includes(request.shape) ||
      !["horizontal", "vertical", "diagonal"].includes(request.direction)
    )
      throw Error("Unsupported screen annotation.");
    const [x, y] = positions[request.position];
    const size = Math.min(bounds.width, bounds.height) * 0.13;
    const dx = Math.round((size * 1000) / bounds.width);
    const dy = Math.round((size * 1000) / bounds.height);
    return {
      id,
      shape: request.shape,
      color: request.color,
      points:
        request.shape === "circle" || request.shape === "box"
          ? [x - dx, y - dy, x + dx, y + dy]
          : request.direction === "vertical"
            ? [x, y - dy, x, y + dy]
            : request.direction === "diagonal"
              ? [x - dx, y - dy, x + dx, y + dy]
              : [x - dx, y, x + dx, y],
    };
  }

  function validScene(value) {
    return (
      !!value &&
      Number.isSafeInteger(value.revision) &&
      value.revision >= 0 &&
      Number.isInteger(value.width) &&
      value.width > 0 &&
      value.width <= 32768 &&
      Number.isInteger(value.height) &&
      value.height > 0 &&
      value.height <= 32768 &&
      Array.isArray(value.strokes) &&
      value.strokes.length <= 64 &&
      new Set(value.strokes.map((s) => s?.id)).size === value.strokes.length &&
      value.strokes.every(
        (s) =>
          s &&
          Number.isSafeInteger(s.id) &&
          s.id > 0 &&
          ["line", "arrow", "circle", "box"].includes(s.shape) &&
          Object.hasOwn(colors, s.color) &&
          Array.isArray(s.points) &&
          s.points.length === 4 &&
          s.points.every((n) => Number.isInteger(n) && n >= 0 && n <= 1000),
      )
    );
  }
  return { command, stroke, validScene, colors };
});
