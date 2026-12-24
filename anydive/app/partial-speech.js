// Shared rules for replaceable partial transcripts. Partials never execute;
// they may only pre-plan or pre-select while the user is still speaking.
const spokenControl =
  /^(停|暂停|停一下|等一下|先别动|取消|取消任务|停止|停止任务|stop|cancel|cancel task|pause|wait|hold on)[.。!！?？]*$/i;

function enoughPartial(text) {
  const value = String(text || "");
  return (
    value.trim().replace(/\s+/g, "").length >= 3 || /\S+\s+\S+/.test(value)
  );
}

const sameSpeech = (left, right) =>
  String(left || "")
    .trim()
    .replace(/[.。!！?？,，、;；:：]+$/u, "") ===
  String(right || "")
    .trim()
    .replace(/[.。!！?？,，、;；:：]+$/u, "");

module.exports = { spokenControl, enoughPartial, sameSpeech };
