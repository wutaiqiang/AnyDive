anydive.on("replyCaption", (value) => {
  document.getElementById("reply").textContent = String(value?.text || "");
});
