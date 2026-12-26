// Two visible lines, advancing one measured line at a time. Audio unlocks
// sentences on actual PCM consumption; no model-arrival/word-timing fiction.
const reply = document.getElementById("reply");
const viewport = document.getElementById("viewport");
let captionId,
  text = "",
  mode = "text",
  progressEnd = 0,
  line = 0;
let timer,
  lines = [];
function measure() {
  lines = [];
  if (!reply.firstChild) return;
  const range = document.createRange();
  const top = reply.getBoundingClientRect().top;
  for (let i = 0; i < text.length;) {
    const end = i + (text.codePointAt(i) > 0xffff ? 2 : 1);
    range.setStart(reply.firstChild, i);
    range.setEnd(reply.firstChild, end);
    const rect = range.getBoundingClientRect();
    const y = Math.round(rect.top - top);
    if (!lines.length || Math.abs(lines.at(-1).y - y) > 3)
      lines.push({ y, start: i, end });
    else lines.at(-1).end = end;
    i = end;
  }
}
function render() {
  reply.style.transform = `translateY(-${(lines[line]?.y || 0) - (lines[0]?.y || 0)}px)`;
}
function schedule() {
  clearTimeout(timer);
  timer = null;
  const limit =
    mode === "speech" ? Math.min(progressEnd, text.length) : text.length;
  // Do not roll beyond the last two lines or past the current spoken sentence.
  if (line + 2 >= lines.length || lines[line + 2].start >= limit) return;
  const delay = Math.max(
    900,
    Math.min(2400, (lines[line].end - lines[line].start) * 85),
  );
  const id = captionId;
  timer = setTimeout(() => {
    if (captionId !== id) return;
    timer = null;
    line++;
    render();
    schedule();
  }, delay);
}
anydive.on("replyCaption", (value) => {
  const next = typeof value?.text === "string" ? value.text : "";
  const reset = value?.id !== captionId || !next.startsWith(text);
  if (reset) {
    clearTimeout(timer);
    line = 0;
    reply.style.transform = "translateY(0)";
  }
  captionId = value?.id;
  const changed = next !== text;
  text = next;
  mode = value?.mode === "speech" ? "speech" : "text";
  const previousEnd = progressEnd;
  progressEnd = Number.isSafeInteger(value?.progressEnd)
    ? value.progressEnd
    : 0;
  if (changed || reset) {
    reply.textContent = text;
    measure();
    render();
  }
  // A new actually-playing sentence may advance past a slow reading timer.
  // Preserve one context line, never jump on unplayed model output.
  if (
    mode === "speech" &&
    progressEnd > previousEnd &&
    Number.isSafeInteger(value?.progressStart)
  ) {
    const at = lines.findIndex((l) => l.end > value.progressStart);
    if (at > line + 1) {
      line = at - 1;
      render();
    }
  }
  // Streaming deltas/PCM ACKs must not continually reset the reading timer.
  if (reset || !timer || (mode === "speech" && progressEnd === 0)) schedule();
});
new ResizeObserver(() => {
  measure();
  render();
}).observe(viewport);
