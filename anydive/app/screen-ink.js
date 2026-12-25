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
    if (/^(?:停止(?:画画|绘制|绘画)|停画|stop drawing)$/iu.test(text))
      return { action: "stop" };
    if (
      /^(?:撤销|撤回|擦掉)上一(?:幅|次)(?:绘画|画画|图案)?$|^undo (?:the )?(?:last )?drawing$/iu.test(
        text,
      )
    )
      return { action: "undo" };
    if (
      /^(?:(?:清除|清空|擦掉|擦除)(?:(?:当前)?(?:屏幕|桌面)(?:上|上的|的)?)?(?:所有)?(?:标注|圈注|画线|笔迹|涂鸦|画画|绘画|图案)|(?:clear|erase|remove)(?: all)?(?: screen)? (?:annotations|ink|drawings))$/iu.test(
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
    // The explicit call surface keeps its existing decorative card. Screen
    // paths are a separate, click-through surface, never an app-input tool.
    let body = text
      .replace(/^(?:在(?:当前)?(?:屏幕|桌面)(?:上|的)?\s*)/u, "")
      .replace(
        /\s*(?:在(?:当前)?(?:屏幕|桌面)上|on (?:the )?(?:screen|desktop))$/iu,
        "",
      )
      .replace(/^(?:一笔一笔地?|逐笔|慢慢地?)\s*/u, "");
    const art =
      /^(?:画|画出|绘制)(?:一笔一笔地?|逐笔)?(?:一棵|一个|一颗|棵|个)?(?:漂亮的|好看的)?(圣诞树|爱心)(?:吧)?$/u.exec(
        body,
      ) ||
      /^(?:draw|sketch) (?:a |an )?(christmas tree|xmas tree|heart)$/iu.exec(
        body,
      );
    if (art)
      return {
        action: "art",
        kind: /爱心|heart/iu.test(art[1]) ? "heart" : "tree",
      };
    const letters =
      /^(?:画|画出|写|书写|绘制)(?:一笔一笔地?|逐笔)?(?:出)?\s*(?:字母|英文|单词|文字|数字)\s*[:：]?\s*[“"']?([A-Za-z0-9 .,!?+\-]{1,32})[”"']?$/u.exec(
        body,
      ) ||
      /^(?:draw|write) (?:letters? |text |word )?["']([A-Za-z0-9 .,!?+\-]{1,32})["']$/iu.exec(
        body,
      ) ||
      /^(?:draw|write) (?:letters? |text |word )([A-Za-z0-9 .,!?+\-]{1,32})$/iu.exec(
        body,
      );
    if (letters?.[1].trim())
      return { action: "art", kind: "letters", text: letters[1].trim() };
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

  function validStroke(s) {
    if (
      !s ||
      !Number.isSafeInteger(s.id) ||
      s.id <= 0 ||
      !Object.hasOwn(colors, s.color) ||
      (s.group !== undefined &&
        (!Number.isSafeInteger(s.group) || s.group <= 0)) ||
      (s.width !== undefined &&
        (!Number.isFinite(s.width) || s.width < 2 || s.width > 10)) ||
      (s.durationMs !== undefined &&
        (!Number.isInteger(s.durationMs) ||
          s.durationMs < 80 ||
          s.durationMs > 900))
    )
      return false;
    const coordinate = (n) => Number.isInteger(n) && n >= 0 && n <= 1000;
    if (["line", "arrow", "circle", "box"].includes(s.shape))
      return (
        Array.isArray(s.points) &&
        s.points.length === 4 &&
        s.points.every(coordinate)
      );
    if (
      s.shape !== "path" ||
      !Array.isArray(s.path) ||
      s.path.length < 2 ||
      s.path.length > 96
    )
      return false;
    const arity = { M: 3, L: 3, Q: 5, C: 7, Z: 1 };
    return s.path.every(
      (c, i) =>
        Array.isArray(c) &&
        Object.hasOwn(arity, c[0]) &&
        c.length === arity[c[0]] &&
        (i === 0 ? c[0] === "M" : c[0] !== "M") &&
        (c[0] !== "Z" || i === s.path.length - 1) &&
        c.slice(1).every(coordinate),
    );
  }
  function timeline(strokes, ids = strokes.map((s) => s.id)) {
    let start = 0;
    return strokes
      .filter((s) => ids.includes(s.id))
      .map((s) => {
        const duration = s.durationMs ?? 300;
        const row = { id: s.id, start, duration, end: start + duration };
        start = row.end + 45;
        return row;
      });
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
      value.strokes.length <= 256 &&
      new Set(value.strokes.map((s) => s?.id)).size === value.strokes.length &&
      value.strokes.every(validStroke) &&
      value.strokes.reduce((sum, s) => sum + (s.path?.length || 1), 0) <=
        4096 &&
      (value.play === undefined ||
        (Array.isArray(value.play) &&
          value.play.length <= value.strokes.length &&
          new Set(value.play).size === value.play.length &&
          value.play.every((id) => value.strokes.some((s) => s.id === id)))) &&
      (timeline(value.strokes, value.play).at(-1)?.end || 0) <= 30000
    );
  }
  return { command, stroke, validScene, validStroke, timeline, colors };
});
