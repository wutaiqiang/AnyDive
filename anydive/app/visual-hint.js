(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.AnyDiveVisualHint = api;
})(globalThis, function () {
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
    const prefix =
      /^(?:(?:在)?(?:当前)?(屏幕|桌面|视频|摄像头|镜头|通话画面)(?:里面|上|里|中)?(?:的)?[，,\s]*)/u.exec(
        body,
      );
    if (prefix) {
      source = /屏幕|桌面/u.test(prefix[1]) ? "screen" : "camera";
      body = body.slice(prefix[0].length);
    }
    const match =
      /^(?:圈出|框出|标出)(.+)$|^(.+?)(?:在(?:哪儿|哪里|哪|什么位置|哪个位置))$|^(?:哪个位置|哪里)(?:有|是)(.+)$/u.exec(
        body,
      ) || /^(?:where is|locate|highlight) (.+)$/iu.exec(body);
    const target = (match?.[1] || match?.[2] || match?.[3] || "")
      .trim()
      .replace(/(?:吗|吧)$/u, "")
      .replace(/的位置$/u, "")
      .trim();
    if (
      !target ||
      target.length > 80 ||
      /[，,。.!！?？;；\n]|然后|并且|并(?:点击|打开|发送)|不要|别|怎么|如何/u.test(
        target,
      )
    )
      return null;
    return { target, ...(source && { source }) };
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
  function parse(message) {
    if (
      message?.tool_calls?.length ||
      message?.function_call ||
      typeof message?.content !== "string"
    )
      return null;
    let v;
    try {
      v = JSON.parse(message.content);
    } catch {
      return null;
    }
    if (
      !v ||
      Array.isArray(v) ||
      Object.keys(v).some(
        (k) => !["found", "ambiguous", "confidence", "box"].includes(k),
      ) ||
      v.found !== true ||
      v.ambiguous !== false ||
      !Number.isFinite(v.confidence) ||
      v.confidence < 0.8 ||
      v.confidence > 1 ||
      !validBox(v.box)
    )
      return null;
    return { box: [...v.box] };
  }
  return { command, parse, validBox };
});
