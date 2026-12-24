// Small local phrase hints for the existing Apple recognizer. No webpage
// text, whole conversation, credentials or model-generated instructions.
const applications = [
  "AnyDive",
  "Andy",
  "微信",
  "小红书",
  "邮件",
  "飞书",
  "钉钉",
  "英雄联盟",
  "王者荣耀",
];
function asrContext({ ownerName, options = [] } = {}) {
  return [
    ...new Set(
      [
        ownerName,
        ...(Array.isArray(options) ? options.slice(0, 4) : []),
        ...applications,
      ]
        .filter(
          (value) =>
            typeof value === "string" &&
            value.trim().length >= 2 &&
            value.trim().length <= 64 &&
            !/[\p{Cc}]/u.test(value),
        )
        .map((value) => value.trim()),
    ),
  ].slice(0, 24);
}
module.exports = { asrContext };
