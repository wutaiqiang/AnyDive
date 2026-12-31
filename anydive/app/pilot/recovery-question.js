// Only known user prerequisites justify a question. An internal scheduling
// or formatting failure is not evidence that the owner must describe the UI.
function recoveryQuestion({ reason = "", request = "" } = {}) {
  const zh = /\p{Script=Han}/u.test(request);
  let question;
  if (/capture-context|display-changed/u.test(reason))
    question = zh
      ? "操作窗口持续变化，我还无法取得稳定画面，已保留进度。请先停留在目标窗口：现在窗口的名称是什么？"
      : "The window kept changing, so I could not obtain a stable view. Progress is retained. Please leave the target window visible: what is its name?";
  else if (/capture-timeout/u.test(reason))
    question = zh
      ? "屏幕捕获超时，任务尚未完成。屏幕上是否有权限提示或其他弹窗？有的话，请告诉我提示内容；没有也请说明。"
      : "Screen capture timed out; the task is unfinished. Is there a permission prompt or another dialog on screen? Please describe it, or tell me there is none.";
  else if (/model-unavailable/u.test(reason))
    question = zh
      ? "模型服务连续没有返回可用结果，已保留进度。你能检查网络连接，或在设置中切换到可用模型后告诉我吗？"
      : "The model service repeatedly failed to return a usable result. Progress is retained. Can you check the connection, or select an available model in settings and let me know?";
  else if (/task-deadline/u.test(reason))
    question = zh
      ? "本轮自动执行时间已用完，任务还没完成，已保留进度。是否允许我再用一轮时间完成剩余工作？"
      : "This run reached its execution time limit. The task is unfinished and progress is retained. May I use another run to finish the remaining work?";
  else return null;
  return { question, options: [] };
}
module.exports = { recoveryQuestion };
