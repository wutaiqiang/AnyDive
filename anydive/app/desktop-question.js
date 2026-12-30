const $ = (id) => document.getElementById(id);
let pending,
  sent = false;
function submitAnswer(value, kind, id = pending?.id) {
  if (
    !pending ||
    pending.id !== id ||
    sent ||
    typeof value !== "string" ||
    !value.trim()
  )
    return;
  sent = true;
  $("send").disabled = true;
  $("answer").disabled = true;
  for (const button of $("choices").children) button.disabled = true;
  $("hint").textContent = "正在接续任务…";
  anydive.send("command", value.trim(), pending.id, kind);
}
anydive.on("desktopQuestion", (value) => {
  const changed = pending?.id !== value?.id;
  pending = value;
  sent = false;
  $("question").textContent = value?.question || "";
  $("choices").replaceChildren();
  $("send").disabled = !value;
  $("answer").disabled = !value;
  if (changed) $("answer").value = "";
  $("hint").textContent = "点击选项、输入文字，或用语音回答";
  for (const option of value?.options || []) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = option;
    button.onclick = () => submitAnswer(option, "choice", value.id);
    $("choices").append(button);
  }
});
$("answerForm").onsubmit = (event) => {
  event.preventDefault();
  submitAnswer($("answer").value, "text");
};
