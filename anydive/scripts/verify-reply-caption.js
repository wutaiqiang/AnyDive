// Node + a local Chromium executable. No Electron profile, credentials,
// microphone, desktop input or network service is used by this fixture.
// ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-bar-layout.js
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const executable = process.env.ANYDIVE_LAYOUT_BROWSER;
if (!executable) throw Error("Set ANYDIVE_LAYOUT_BROWSER to a local Chromium.");
const directory = fs.mkdtempSync(
  path.join(os.tmpdir(), "anydive-interaction-"),
);
const child = spawn(
  executable,
  [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--no-first-run",
    "--remote-debugging-pipe",
    "--user-data-dir=" + directory,
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);
let sequence = 0;
let buffer = "";
const pending = new Map();
const send = (method, params = {}, sessionId) =>
  new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    child.stdio[3].write(
      JSON.stringify({ id, method, params, sessionId }) + "\0",
    );
  });
child.stdio[4].setEncoding("utf8");
child.stdio[4].on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const request = pending.get(message.id);
    if (!request) continue;
    pending.delete(message.id);
    if (message.error) request.reject(Error(message.error.message));
    else request.resolve(message.result);
  }
});
child.stderr.on("data", () => {});
child.once("error", failPending);
child.once("exit", (code) => failPending(Error("Chromium exited: " + code)));
function failPending(error) {
  for (const request of pending.values()) request.reject(error);
  pending.clear();
}
const deadline = setTimeout(() => {
  failPending(Error("Layout verification timed out"));
  child.kill("SIGKILL");
}, 30000);

async function verify() {
  const { targetId } = await send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const cdp = (method, params) => send(method, params, sessionId);
  const run = async (expression) => {
    const result = await cdp("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      replMode: true,
    });
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text,
      );
    return result.result.value;
  };
  const root = path.join(__dirname, "../app");
  await cdp("Page.enable");
  const { frameTree } = await cdp("Page.getFrameTree");
  await cdp("Emulation.setDeviceMetricsOverride", {
    width: 720,
    height: 120,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const html = fs
    .readFileSync(path.join(root, "reply-caption.html"), "utf8")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, "");
  await cdp("Page.setDocumentContent", { frameId: frameTree.frame.id, html });
  await run(
    `const handlers = {}; const anydive = {on: (name, fn) => handlers[name] = fn}; void 0;`,
  );
  await run(fs.readFileSync(path.join(root, "reply-caption.js"), "utf8"));
  const text =
    "第一行：眼睛观察。\n第二行：手执行动作。\n第三行：验证结果。\n第四行：嘴继续朗读。\n第五行：新意图取消旧流。\n末行：文字独立滚动。";
  const emit = (v) =>
    run(`handlers.replyCaption(${JSON.stringify(v)}); void 0;`);
  const wait = (ms) =>
    run(`await new Promise(r => setTimeout(r, ${ms})); void 0;`);
  const state = () =>
    run(
      `({text: reply.textContent, y: new DOMMatrix(getComputedStyle(reply).transform).m42, height: viewport.clientHeight, lineHeight: parseFloat(getComputedStyle(reply).lineHeight), lines: lines.length})`,
    );
  await emit({ id: 1, text, mode: "speech", progressEnd: 0 });
  await wait(1100);
  let s = await state();
  assert.equal(s.y, 0);
  assert.equal(s.height, s.lineHeight * 2);
  assert(s.lines >= 6);
  assert.equal(s.text, text);
  await emit({
    id: 1,
    text,
    mode: "speech",
    progressEnd: text.indexOf("第四行"),
    progressStart: 0,
  });
  await wait(1400);
  s = await state();
  assert(
    s.y < 0,
    "actual two-line viewport must roll after played-sentence progress",
  );
  const before = s.y;
  await emit({ id: 1, text, mode: "text", complete: true });
  await wait(100);
  assert(
    (await state()).y <= before,
    "finishing model/TTS must not rewind the caption",
  );
  await emit({ id: 2, text, mode: "text", complete: true });
  await wait(250);
  assert.equal((await state()).y, 0);
  // Repeated model deltas do not starve the line timer.
  for (let i = 0; i < 12; i++) {
    await emit({ id: 2, text: text + ".".repeat(i), mode: "text" });
    await wait(100);
  }
  assert((await state()).y < 0);
  await wait(4300);
  const last = await state();
  assert(
    last.y <= -4 * last.lineHeight,
    "text-only captions must reveal the tail, not truncate at 120 characters",
  );
  if (process.env.ANYDIVE_INK_PREVIEW_DIR) {
    fs.mkdirSync(process.env.ANYDIVE_INK_PREVIEW_DIR, { recursive: true });
    const shot = await cdp("Page.captureScreenshot");
    fs.writeFileSync(
      path.join(process.env.ANYDIVE_INK_PREVIEW_DIR, "rolling-caption.png"),
      Buffer.from(shot.data, "base64"),
    );
  }
  await emit({ id: 3, text: "", mode: "text" });
  await wait(1100);
  assert.equal((await state()).text, "");
  assert.equal((await state()).y, 0);
  console.log(
    "production reply captions: two measured lines, PCM-gated rolling, completion continuity, text-only tail, cancellation: passed",
  );
}
verify()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    clearTimeout(deadline);
    const stopped = require("node:events").once(child, "exit");
    child.kill();
    await stopped;
    fs.rmSync(directory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 50,
    });
  });
