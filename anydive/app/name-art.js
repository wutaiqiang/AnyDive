// Helpers for the custom name drawing flow. Interactive questions are owned by
// main.js; these pure parsers keep ASR cleanup, character descriptions and
// confirmation choices testable without Electron.
const cjk = /[\u3400-\u9fff\uf900-\ufaff]/u;
const allowedName = /^[\p{L}\p{N}\s·•.'’_-]+$/u;
const control = /[\u0000-\u001f\u007f]/u;
const chineseDigits = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const englishDigits = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};
const charByCharPattern =
  /(?:一个字一个(?:字)?(?:地问|问|说|确认|来)?|逐字(?:问|确认|说|来)?|(?:不确定|不知道|不认识|不会写)(?:.{0,8}(?:字|怎么写|可以?问|问一下))?|character\s+by\s+character|(?:ask\s+(?:me\s+)?)?one\s+(?:character\s+)?at\s+a\s+time|한\s+글자씩(?:\s*묻기)?)/iu;

function asksCharByChar(value) {
  return typeof value === "string" && charByCharPattern.test(value);
}

function cleanName(value, { max = 24 } = {}) {
  if (typeof value !== "string") return "";
  let text = value
    .trim()
    .replace(/^[\s“”"'「」『』《》【】:：]+|[\s“”"'「」『』《》【】]+$/gu, "")
    .replace(/[。.!！?？,，、~～…]+$/gu, "")
    .replace(
      /^(?:我的名字(?:是|叫)?|我叫|我是|就是|是|名字(?:是|叫)?|姓名(?:是)?|叫做|就叫|叫|写|画|name\s+is|called|for)\s*/iu,
      "",
    )
    .replace(/[，,\s]*(?:吧|呀|啊|哦|呢|谢谢|please|\s)+$/giu, "")
    .trim();
  if (!text || control.test(text)) return "";
  if (/[，,。.!！?？;；:：\n\r\t]/u.test(text)) return "";
  if (Array.from(text).length > max) return "";
  if (!allowedName.test(text)) return "";
  return text.replace(/\s+/g, " ");
}

function parseCountWord(word) {
  if (!word) return 0;
  if (englishDigits[word.toLowerCase()])
    return englishDigits[word.toLowerCase()];
  if (/^\d{1,2}$/u.test(word)) {
    const value = Number(word);
    return value >= 1 && value <= 12 ? value : 0;
  }
  if (/^十[一二]$/u.test(word))
    return 10 + (chineseDigits[word.slice(-1)] || 0);
  if (word === "十") return 10;
  if (chineseDigits[word]) return chineseDigits[word];
  return 0;
}

function nameCount(value) {
  if (typeof value !== "string") return 0;
  const text = value.trim();
  const digits = text.match(/(\d{1,2})/u);
  if (digits) return parseCountWord(digits[1]);
  const english = text.match(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/iu,
  );
  if (english) return parseCountWord(english[1]);
  const words =
    text.match(/([一二两三四五六七八九十]{1,3})\s*(?:个\s*)?(?:字|个)/u) ||
    text.match(/([一二两三四五六七八九十]{1,3})/u);
  return words ? parseCountWord(words[1]) : 0;
}

function characterFromReply(value) {
  if (typeof value !== "string") return "";
  let text = value
    .trim()
    .replace(/^[\s“”"'「」『』《》【】]+|[\s“”"'「」『』《》【】]+$/gu, "")
    .replace(/[。.!！?？,，、~～…]+$/gu, "")
    .trim();
  text = text.replace(/[吧呀啊哦呢吗嘛么]+$/gu, "").trim();
  text = text
    .replace(/^(?:不对|错了|不是|应该是|应为|是)[，,\s]*/u, "")
    .replace(
      /^(?:(?:第?\s*[一二三四五六七八九十\d]+\s*个?\s*字)|(?:这个字|那个字))?(?:是|叫|为|应该是|应为)?\s*/u,
      "",
    )
    .trim();
  if (!text) return "";
  const chars = Array.from(text);
  if (chars.length === 1)
    return cjk.test(chars[0]) || /[\p{L}\p{N}]/u.test(chars[0]) ? chars[0] : "";
  // Accept common spoken character descriptions such as 弓长张 / 木子李 /
  // 双人徐. The target character is always the final character.
  if (
    chars.length >= 2 &&
    chars.length <= 6 &&
    chars.every((char) => cjk.test(char)) &&
    !/(?:不|没|重|开始|完成|取消|继续|错|重新|名字|叫|画|问|什么|怎么|我)/u.test(
      text,
    )
  )
    return chars.at(-1);
  return "";
}

function nameChoice(value) {
  if (typeof value !== "string") return "";
  const text = value
    .trim()
    .replace(/[。.!！?？]+$/gu, "")
    .trim();
  if (asksCharByChar(text)) return "char-by-char";
  if (/^(?:取消|算了|不用了|cancel|stop|취소)$/iu.test(text)) return "cancel";
  if (
    /^(?:重新|重新说|重新說|重新開始|重新开始|重说|重說|重来|重來|再说一次|再說一次|再問一次|不对|不對|不是|retry|again|redo|say\s+it\s+again|start\s+over|다시\s+말하기|처음부터)$/iu.test(
      text,
    )
  )
    return "retry";
  if (
    /^(?:对|對|是的|确认|確認|开始画|開始畫|好|好的|可以|画吧|畫吧|(?:对|對|是的|好|好的|可以)[，,\s]*(?:开始画|開始畫|画吧|畫吧|画它|畫它|画的?|畫的?)|yes(?:[,\s]+(?:draw|please|go\s+ahead).*)?|ok(?:ay)?|confirm|draw(?:\s+it)?|start\s+drawing|네(?:[,\s]+그려\s+주세요)?|그리기\s+시작)$/iu.test(
      text,
    )
  )
    return "confirm";
  const ch = characterFromReply(text);
  if (ch && Array.from(text).length === 1) return ch;
  return "";
}

module.exports = {
  asksCharByChar,
  characterFromReply,
  cleanName,
  nameChoice,
  nameCount,
};
