(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveScreenInk = api;
})(globalThis, function () {
  const colors = Object.freeze({
    yellow: "#b77b05",
    red: "#a81232",
    blue: "#4da3ff",
    green: "#0a5639",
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
  const artNames = Object.freeze({
    圣诞树: "tree",
    "christmas tree": "tree",
    "xmas tree": "tree",
    爱心: "heart",
    heart: "heart",
    太阳: "sun",
    sun: "sun",
    月亮: "moon",
    moon: "moon",
    云朵: "cloud",
    cloud: "cloud",
    星星: "star",
    五角星: "star",
    star: "star",
    小花: "flower",
    花朵: "flower",
    flower: "flower",
    房子: "house",
    小房子: "house",
    house: "house",
    小猫: "cat",
    猫: "cat",
    cat: "cat",
    小鱼: "fish",
    fish: "fish",
    蝴蝶: "butterfly",
    butterfly: "butterfly",
    笑脸: "smile",
    smile: "smile",
    小鸟: "bird",
    鸟: "bird",
    bird: "bird",
    兔子: "rabbit",
    小兔: "rabbit",
    rabbit: "rabbit",
    小狗: "dog",
    狗: "dog",
    dog: "dog",
    乌龟: "turtle",
    海龟: "turtle",
    turtle: "turtle",
    小鸭: "duck",
    鸭子: "duck",
    duck: "duck",
    鲸鱼: "whale",
    whale: "whale",
    大象: "elephant",
    elephant: "elephant",
    老虎: "tiger",
    tiger: "tiger",
    狮子: "lion",
    lion: "lion",
    猫头鹰: "owl",
    owl: "owl",
  });
  const artKinds = [...new Set(Object.values(artNames)), "letters"];
  const artPattern = Object.keys(artNames).join("|");
  const retentionSeconds = (value) =>
    [0, 10, 30].includes(value) ? value : 30;
  const pinyinLetters = /^[A-Za-zÜü0-9 .,!?+'-]{1,32}$/u;
  const pinyinName = /^[\p{Script=Han}·•\s]{1,16}$/u;
  // "无太强三个字的拼音" names the recipient and the word count; only the
  // name should be romanized. Require the explicit 字 suffix: the 三 in
  // 张三 and the 一 in 王一 are part of the name, not a word count.
  const nameCount =
    /(?:(?:这|那)[一二三四五六七八九十两几0-9]*个?|(?:[二三四五六七八九]十[一二三四五六七八九]?|十[一二三四五六七八九]?|[一二三四五六七八九两几]|[0-9]{1,2})个?)字$/u;
  // Reject acknowledgements and instructions, not individual characters
  // that also occur in real names (那英、张好、王一).
  const notName =
    /^(?:(?:好的?|可以|行|对|是|没问题|嗯|哦|啊|呀|吧)[\s，,！!。.]*)+$|^(?:我|你|他|她|这|那)$|请|帮我|给我|不要|不用|别写|别画|然后|拼音|屏幕|桌面|(?:写|画)(?:吧|呀|啊|一下|出来)/u;
  const normalizePinyin = (value) =>
    String(value)
      .normalize("NFD")
      .replace(/u\u0308/gu, "ü")
      .replace(/U\u0308/gu, "Ü")
      .replace(/\p{M}+/gu, "")
      .replace(/[’‘`]/gu, "'")
      .replace(/\s+/gu, " ")
      .trim();
  function cleanName(value) {
    const raw = String(value || "")
      .trim()
      .replace(/^[“"『「《【]+|[”"』」》】]+$/gu, "")
      .replace(nameCount, "")
      .trim();
    if (!raw || raw.length > 24 || notName.test(raw)) return "";
    return pinyinName.test(raw) ? raw : "";
  }
  // Replies to the lettering prompt arrive as raw speech; "好呀好呀写吧"
  // is a confirmation, never a name to romanize.
  function romanizeName(value) {
    return cleanName(value) || "";
  }
  function pinyinRequest(raw) {
    const value = String(raw || "")
      .trim()
      .replace(/^[“"『「《【]+|[”"』」》】]+$/gu, "")
      .trim();
    if (!value || value.length > 64) return null;
    const text = normalizePinyin(value);
    if (pinyinLetters.test(text)) return { text };
    const name = cleanName(value);
    if (name) return { text: name, romanize: true };
    return null;
  }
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
  // Compose only fully understood local drawing clauses. Never execute just
  // the first half of a mixed drawing + desktop action, negation or question.
  function command(input) {
    if (typeof input !== "string" || input.length > 360) return null;
    const text = input
      .trim()
      .replace(
        /^(?:嗨|嘿|你好|hi|hey)[\s，,]*(?:Andy|安迪|and)\s*[,，:：]?\s*/iu,
        "",
      );
    const direct = singleCommand(text);
    if (direct) return direct;
    const parts = [];
    let start = 0,
      quote = "";
    const quotes = { '"': '"', "'": "'", "“": "”", "「": "」" };
    for (let i = 0; i < text.length; i++) {
      if (quote) {
        if (text[i] === quote) quote = "";
        continue;
      }
      if (quotes[text[i]]) {
        quote = quotes[text[i]];
        continue;
      }
      const join =
        /^(?:[,，;；]\s*)?(?:然后|接着|并且|同时|并|再|\+|and then)\s*(?=(?:在|画|写|书写|绘制|draw\b|write\b))/iu.exec(
          text.slice(i),
        );
      if (!join) continue;
      parts.push(text.slice(start, i).trim());
      start = i + join[0].length;
      i = start - 1;
    }
    if (!parts.length || quote) return null;
    parts.push(text.slice(start).trim());
    if (parts.length > 4) return null;
    const requests = parts.map(singleCommand);
    if (requests.some((r) => !r || !["art", "draw"].includes(r.action)))
      return null;
    for (let i = 1; i < requests.length; i++)
      if (
        requests[i].kind === "letters" &&
        !requests[i].position &&
        requests.slice(0, i).some((r) => r.kind === "tree")
      )
        requests[i] = { ...requests[i], position: "auto-tree" };
    return { action: "batch", requests };
  }
  function singleCommand(input) {
    if (typeof input !== "string" || input.length > 120) return null;
    const text = input
      .trim()
      .replace(/[。.!！]+$/u, "")
      .trim()
      .replace(/^(?:OK|好的?|好嘞)[，,\s]+/iu, "")
      // Live speech often prefixes praise before the actual request, e.g.
      // “不错不错 在屏幕上写无太强三个字的拼音”.
      .replace(
        /^(?:(?:不错|很好|真棒|漂亮|厉害|可以|棒|对|嗯|哦|啊)(?:[\s,，、。!！~]+|$))+/u,
        "",
      )
      .replace(/^(?:不错|很好|真棒|漂亮|厉害|可以|棒){2,}[\s,，、。!！~]*/u, "")
      .replace(/^(?:(?:请你?|帮我|给我|再|补充)\s*){1,3}/u, "")
      .replace(/^please\s+/iu, "");
    const clearArt = new RegExp(
      `^(?:清除|清空|擦掉|擦除|去掉|移除)(?:(?:当前)?(?:屏幕|桌面)(?:上的|上|的)?)?(${artPattern}|英文字母|字母|文字|拼音字母|拼音)(?:一下|吧)?$`,
      "iu",
    ).exec(text);
    const fadeArt = new RegExp(
      `^(?:让)?(${artPattern}|英文字母|字母|文字|拼音字母|拼音)(?:消失|消退)$`,
      "iu",
    ).exec(text);
    const englishClear =
      /^(?:clear|erase|remove) (?:the )?(christmas tree|xmas tree|heart|sun|moon|cloud|star|flower|house|cat|fish|butterfly|smile|letters|text|pinyin)$/iu.exec(
        text,
      );
    const target = clearArt?.[1] || fadeArt?.[1] || englishClear?.[1];
    if (target)
      return {
        action: "clear",
        kind: artNames[target.toLowerCase()] || "letters",
      };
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
    const location = new RegExp(
      `^在(?:(?:当前)?(?:屏幕|桌面)(?:上|的)?)?(${placePattern})\\s*`,
      "u",
    ).exec(text);
    let position = location ? places[location[1]] : undefined;
    let body = (location ? text.slice(location[0].length) : text)
      .replace(/^(?:(?:在)?(?:当前)?(?:屏幕|桌面)(?:上|的)?\s*)/u, "")
      .replace(
        /\s*(?:在(?:当前)?(?:屏幕|桌面)上|on (?:the )?(?:screen|desktop))$/iu,
        "",
      )
      .replace(/^(?:一笔一笔地?|逐笔|慢慢地?)\s*/u, "");
    const art =
      new RegExp(
        `^(?:画|画出|绘制)(?:一笔一笔地?|逐笔)?(?:一棵|一个|一颗|一只|一朵|棵|个)?(?:漂亮的|好看的)?(${artPattern})(?:吧)?$`,
        "u",
      ).exec(body) ||
      new RegExp(`^(?:draw|sketch) (?:a |an )?(${artPattern})$`, "iu").exec(
        body,
      );
    if (art)
      return {
        action: "art",
        kind: artNames[art[1].toLowerCase()],
        ...(position && { position }),
      };
    const aboveTree =
      /(?:在圣诞树(?:的)?(?:上面|上方)|above (?:the )?(?:christmas |xmas )?tree)$/iu;
    const aboveTreePrefix =
      /^(?:在圣诞树(?:的)?(?:上面|上方)|above (?:the )?(?:christmas |xmas )?tree)\s*/iu;
    if (aboveTreePrefix.test(body)) {
      position = "above-tree";
      body = body.replace(aboveTreePrefix, "");
    }
    if (aboveTree.test(body)) {
      position = "above-tree";
      body = body.replace(aboveTree, "").trim();
    }
    const belowTree =
      /(?:在圣诞树(?:的)?(?:下面|下方)|below (?:the )?(?:christmas |xmas )?tree)$/iu;
    const belowTreePrefix =
      /^(?:在圣诞树(?:的)?(?:下面|下方)|below (?:the )?(?:christmas |xmas )?tree)\s*/iu;
    if (belowTreePrefix.test(body) || belowTree.test(body)) {
      position = "below-tree";
      body = body.replace(belowTreePrefix, "").replace(belowTree, "").trim();
    }
    const top = /^(?:在(?:(?:当前)?(?:屏幕|桌面)(?:的)?)?(?:上方|顶部)\s*)/u;
    if (top.test(body)) {
      position = "top";
      body = body.replace(top, "");
    }
    if (
      /^(?:写|画|书写|绘制)(?:几个|一些|一个)?(?:英文字母|字母|英文|单词|文字|数字)(?:吧)?$|^(?:write|draw) (?:letters|text)$/iu.test(
        body,
      )
    )
      return { action: "ask", kind: "letters", ...(position && { position }) };
    if (
      /^(?:写|画|书写|绘制)\s*(?:一下|几个|一些|一个|个)?\s*[:：]?\s*(?:拼音字母|拼音)(?:吧)?$|^(?:write|draw)\s+(?:the\s+)?pinyin$/iu.test(
        body,
      )
    )
      return {
        action: "ask",
        kind: "letters",
        pinyin: true,
        ...(position && { position }),
      };
    body = body
      .replace(/(?:一下|吧)$/u, "")
      .trim()
      .replace(/^(?:写上|写下|写出)/u, "写");
    const pinyinRaw =
      /^(?:写|画|书写|绘制)\s*(?:一下|一个|一些|几个|个)?\s*(.+?)\s*的\s*(?:拼音字母|拼音)$/u.exec(
        body,
      )?.[1] ||
      /^(?:write|draw)\s+(?:the\s+)?pinyin\s+(?:of|for)\s+(.+)$/iu.exec(
        body,
      )?.[1] ||
      /^(?:write|draw)\s+(.+?)[’']s\s+pinyin$/iu.exec(body)?.[1] ||
      /^(?:写|画|书写|绘制)\s*(?:一下|一个|一些|几个|个)?\s*[:：]?\s*(?:拼音字母|拼音)\s*[:：]?\s*(.+)$/u.exec(
        body,
      )?.[1] ||
      /^(?:write|draw)\s+(?:the\s+)?pinyin\s*[:：]?\s*(.+)$/iu.exec(
        body,
      )?.[1] ||
      /^把\s*(.+?)\s*的\s*(?:拼音字母|拼音)\s*(?:写|画)(?:一下|出来)?$/u.exec(
        body,
      )?.[1] ||
      /^把\s*(?:拼音字母|拼音)\s*[:：]?\s*(.+?)\s*(?:写|画)(?:一下|出来)?$/u.exec(
        body,
      )?.[1];
    if (pinyinRaw != null) {
      const pinyin = pinyinRequest(pinyinRaw);
      if (pinyin)
        return {
          action: "art",
          kind: "letters",
          text: pinyin.text,
          pinyin: true,
          ...(pinyin.romanize && { romanize: true }),
          ...(position && { position }),
        };
    }
    // Only quoted Chinese is a local shortcut. Free-form instructions go to
    // the model tool, so trailing actions/negations cannot become literal ink.
    const quoted =
      /^(?:写|画|书写|绘制)(?:一笔一笔地?|逐笔)?\s*(?:中文|汉字|文字)?\s*[“"「]([^“”"「」]{1,32})[”"」]$/u.exec(
        body,
      );
    if (
      quoted &&
      /^[A-Za-z0-9 .,!?+'\-，。！？：；（）\p{Script=Han}]+$/u.test(quoted[1])
    )
      return {
        action: "art",
        kind: "letters",
        text: quoted[1],
        ...(position && { position }),
      };
    const letters =
      /^(?:画|画出|写|书写|绘制)(?:一笔一笔地?|逐笔)?(?:出)?(?:几个|一些|一个)?\s*(?:英文字母|字母|英文|单词|文字|数字)?\s*[:：]?\s*[“"']?([A-Za-z0-9 .,!?+\-]{1,32})[”"']?$/u.exec(
        body,
      ) ||
      /^(?:draw|write) (?:letters? |text |word )?["']([A-Za-z0-9 .,!?+\-]{1,32})["']$/iu.exec(
        body,
      ) ||
      /^(?:draw|write) (?:letters? |text |word )([A-Za-z0-9 .,!?+\-]{1,32})$/iu.exec(
        body,
      );
    if (letters?.[1].trim())
      return {
        action: "art",
        kind: "letters",
        text: letters[1].trim(),
        ...(position && { position }),
      };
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
          s.durationMs > 900)) ||
      (s.artKind !== undefined && !artKinds.includes(s.artKind)) ||
      (s.effect !== undefined && s.effect !== "twinkle")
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
    let start = 0,
      previousKind;
    return strokes
      .filter((s) => ids.includes(s.id))
      .map((s) => {
        if (previousKind === "tree" && s.artKind === "letters") start += 120;
        const duration = s.durationMs ?? 300;
        const row = { id: s.id, start, duration, end: start + duration };
        start = row.end + (s.artKind ? 18 : 45);
        previousKind = s.artKind;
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
      (value.fading === undefined ||
        (Array.isArray(value.fading) &&
          value.fading.length <= 256 &&
          value.fading.every((g) => Number.isSafeInteger(g) && g > 0))) &&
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
  return {
    command,
    stroke,
    validScene,
    validStroke,
    timeline,
    colors,
    artNames,
    artKinds,
    retentionSeconds,
    positions,
    romanizeName,
  };
});
