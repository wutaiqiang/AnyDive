const { normalizeLetteringText, isLetteringText } = require("./ink-art");

const unsupported =
  "Stroke lettering supports the bundled Chinese characters, A–Z, a–z and digits, up to 32 characters.";
const pinyinFailed =
  "Could not convert that text to pinyin. Please type the pinyin instead.";

// Screen lettering is a bounded local stroke scene. Pinyin is the portable
// conversion only when the owner explicitly asks for pinyin.
function resolveLetteringRequest(request, romanize) {
  if (request?.action === "batch") {
    if (
      !Array.isArray(request.requests) ||
      request.requests.length < 2 ||
      request.requests.length > 4 ||
      request.requests.some(
        (r) => !r || !["art", "draw", "paths"].includes(r.action),
      )
    )
      throw Error("Unsupported screen annotation.");
    return {
      ...request,
      requests: request.requests.map((r) =>
        resolveLetteringRequest(r, romanize),
      ),
    };
  }
  if (!request || request.action !== "art" || request.kind !== "letters")
    return request;
  const raw = typeof request.text === "string" ? request.text.trim() : "";
  if (!raw) throw Error(unsupported);
  let text = raw;
  if (
    (request.pinyin === true || request.romanize === true) &&
    /\p{Script=Han}/u.test(text)
  ) {
    let syllables = [];
    try {
      syllables = typeof romanize === "function" ? romanize(text) : [];
    } catch {
      syllables = [];
    }
    if (
      !Array.isArray(syllables) ||
      !syllables.length ||
      !syllables.every(
        (part) => typeof part === "string" && /^[a-zü]{1,12}$/iu.test(part),
      )
    )
      throw Error(pinyinFailed);
    text = syllables.join(" ");
  }
  text = normalizeLetteringText(text);
  if (!isLetteringText(text)) throw Error(unsupported);
  const { pinyin: _pinyin, romanize: _romanize, ...rest } = request;
  return { ...rest, text };
}

module.exports = { resolveLetteringRequest };
