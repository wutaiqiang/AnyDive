(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveVisualHint = api;
})(globalThis, function () {
  const CAMERA_TTL_MS = 2500;
  const cameraTTL = (value) =>
    Number.isFinite(value) && value > 0
      ? Math.min(CAMERA_TTL_MS, Math.round(value))
      : CAMERA_TTL_MS;
  function command(input) {
    if (typeof input !== "string" || input.length > 160) return null;
    let body = input
      .trim()
      .replace(/[。.!！?？]+$/u, "")
      .replace(
        /^(?:(?:请你?|帮我|你能不能|你可不可以|你能|你可以|能不能|可不可以|可以)\s*){1,3}/u,
        "",
      );
    let source;
    const sourcePrefix =
      /^(?:(?:在)?(?:当前)?(屏幕|桌面|视频|摄像头|镜头|通话画面)(?:(?:里面|上|里|中)(?:的)?|的|(?=[，,\s]|圈出|框出|标出|把))[，,\s]*)/u;
    const prefix = sourcePrefix.exec(body);
    if (prefix) {
      source = /屏幕|桌面/u.test(prefix[1]) ? "screen" : "camera";
      body = body.slice(prefix[0].length);
    }
    const match =
      /^(?:圈出|框出|标出)(.+)$|^(.+?)(?:在(?:哪儿|哪里|哪|什么位置|哪个位置))$|^(?:哪个位置|哪里)(?:有|是)(.+)$|^把(.+?)(?:圈|框|标)(?:出来|起来)(?:吧)?$/u.exec(
        body,
      ) || /^(?:where is|locate|highlight) (.+)$/iu.exec(body);
    let target = (match?.[1] || match?.[2] || match?.[3] || match?.[4] || "")
      .trim()
      .replace(/(?:吗|吧)$/u, "")
      .replace(/的位置$/u, "")
      .trim();
    // "圈出屏幕上的按钮" and "屏幕上圈出按钮" have the same source.
    // Never default an explicitly requested desktop object to the camera.
    const targetPrefix = sourcePrefix.exec(target);
    if (targetPrefix) {
      const targetSource = /屏幕|桌面/u.test(targetPrefix[1])
        ? "screen"
        : "camera";
      if (source && source !== targetSource) return null;
      source = targetSource;
      target = target.slice(targetPrefix[0].length).trim();
    }
    if (
      !target ||
      target.length > 80 ||
      /[，,。.!！?？;；\n]|然后|并且|并(?:点击|打开|发送)|不要|别|怎么|如何/u.test(
        target,
      )
    )
      return null;
    return {
      target,
      ...(source && { source }),
      ...(/^(?:框出)|框(?:出来|起来)(?:吧)?$/u.test(body) && { shape: "box" }),
    };
  }
  function validBox(box) {
    return (
      Array.isArray(box) &&
      box.length === 4 &&
      box.every(Number.isFinite) &&
      box.every(Number.isInteger) &&
      box[0] >= 0 &&
      box[1] >= 0 &&
      box[2] >= 5 &&
      box[3] >= 5 &&
      box[0] + box[2] <= 1000 &&
      box[1] + box[3] <= 1000
    );
  }
  function inspect(message) {
    if (
      message?.tool_calls?.length ||
      message?.function_call ||
      typeof message?.content !== "string"
    )
      return { reason: "invalid-location-response" };
    let v;
    try {
      v = JSON.parse(message.content);
    } catch {
      return { reason: "invalid-location-response" };
    }
    if (
      !v ||
      Array.isArray(v) ||
      Object.keys(v).some(
        (k) =>
          !["found", "ambiguous", "confidence", "box", "label"].includes(k),
      ) ||
      typeof v.found !== "boolean" ||
      typeof v.ambiguous !== "boolean" ||
      !Number.isFinite(v.confidence) ||
      v.confidence < 0 ||
      v.confidence > 1 ||
      (v.label !== undefined &&
        (typeof v.label !== "string" ||
          !v.label.trim() ||
          v.label.length > 160 ||
          /[\u0000-\u001f]/u.test(v.label)))
    )
      return { reason: "invalid-location-response" };
    if (!v.found) return { reason: "target-not-found" };
    if (v.ambiguous) return { reason: "ambiguous-target" };
    if (v.confidence < 0.8) return { reason: "low-confidence" };
    // Never infer xyxy from an invalid legacy xywh array, or clamp a box.
    // Named dimensions remove that ambiguity on new requests.
    let box = v.box;
    if (box && !Array.isArray(box) && typeof box === "object") {
      if (
        Object.keys(box).length !== 4 ||
        !["x", "y", "width", "height"].every((k) => Object.hasOwn(box, k))
      )
        return { reason: "invalid-box" };
      box = [box.x, box.y, box.width, box.height];
    }
    if (!validBox(box)) return { reason: "invalid-box" };
    return {
      value: { box: [...box], ...(v.label && { label: v.label.trim() }) },
    };
  }
  function parse(message) {
    return inspect(message).value || null;
  }
  // Padding is display-only. Keep the unexpanded model box for fresh-frame
  // verification and never send this enclosure to an input executor.
  function markerBox(box, width, height) {
    if (
      !validBox(box) ||
      ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 32768)
    )
      return null;
    const [x, y, w, h] = box;
    const padding = Math.max(
      12,
      Math.min(24, Math.min(w * width, h * height) / 10000),
    );
    const px = (padding * 1000) / width,
      py = (padding * 1000) / height;
    const left = Math.max(0, x - px),
      top = Math.max(0, y - py),
      right = Math.min(1000, x + w + px),
      bottom = Math.min(1000, y + h + py);
    return [left, top, right - left, bottom - top];
  }
  function createMarker(document, box, width, height, shape = "circle") {
    const expanded = markerBox(box, width, height);
    if (!expanded || !["circle", "box"].includes(shape)) return null;
    const [x, y, w, h] = expanded.map(
      (n, i) => (n * (i % 2 ? height : width)) / 1000,
    );
    const node = document.createElementNS(
      "http://www.w3.org/2000/svg",
      shape === "circle" ? "ellipse" : "rect",
    );
    const attributes =
      shape === "circle"
        ? { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 }
        : { x, y, width: w, height: h, rx: Math.min(12, w / 4, h / 4) };
    for (const [key, value] of Object.entries(attributes))
      node.setAttribute(key, value);
    node.setAttribute("class", "locationOutline");
    node.setAttribute("pathLength", "1");
    node.setAttribute("fill", "none");
    node.setAttribute("vector-effect", "non-scaling-stroke");
    return node;
  }
  return {
    command,
    parse,
    inspect,
    validBox,
    markerBox,
    createMarker,
    CAMERA_TTL_MS,
    cameraTTL,
  };
});
