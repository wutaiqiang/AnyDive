const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../app/pilot/dsl");
const { TaskState, parseIntent, appMatch } = require("../app/pilot/task-state");
const { installed } = require("../app/applications");

function state(goal, app = null) {
  return new TaskState(goal, { app, clock: () => 0 });
}

test("goals parse into structured intents with explicit quantity", () => {
  assert.deepEqual(parseIntent("打开 Calculator"), {
    kind: "open",
    target: "Calculator",
    url: false,
    quantity: { mode: "one", count: 1 },
    goal: "打开 Calculator",
  });
  assert.equal(parseIntent("打开小红书网页版").url, true);
  assert.equal(parseIntent("关闭这个网页").kind, "close");
  assert.equal(parseIntent("关闭这个网页").quantity.mode, "one");
  assert.equal(parseIntent("关闭所有标签页").quantity.mode, "all");
  assert.equal(parseIntent("关闭两个标签页").quantity.count, 2);
  assert.equal(parseIntent("刷新一下").kind, "reload");
  assert.equal(parseIntent("播放这个视频").kind, "media");
  assert.equal(parseIntent("关闭这个网页然后打开微信").kind, "general");
  assert.equal(parseIntent("连续打开知乎").kind, "general");
  assert.equal(
    parseIntent("整理页面\nUser update: 关闭这个网页").kind,
    "general",
  );
});

test("app and URL launches need foreground evidence; other legacy actions retain receipt policy", () => {
  const open = state("打开 Calculator");
  assert.equal(open.after(parse("open Calculator"), { completed: 1 }), null);
  assert.equal(open.needsForegroundVerification(), true);
  open.verifyOpen("Calculator");
  assert.deepEqual(open.completion(), {
    achieved: { kind: "open", target: "Calculator" },
  });

  const close = state("关闭这个网页");
  assert.deepEqual(close.after(parse("hotkey cmd+w"), { completed: 1 }), {
    achieved: { kind: "close" },
  });

  const reload = state("刷新页面");
  assert.deepEqual(reload.after(parse("hotkey cmd+r"), { completed: 1 }), {
    achieved: { kind: "reload" },
  });

  const site = state("打开小红书网页版");
  assert.equal(
    site.after(parse("open_url https://www.xiaohshu.com"), { completed: 1 }),
    null,
  );
  assert.equal(site.needsForegroundVerification(), true);
  site.verifyPage({ url: "https://www.xiaohongshu.com" });
  assert.equal(site.completion(), null, "a different address is not evidence");
  site.after(parse("open_url https://www.xiaohongshu.com"), { completed: 1 });
  site.verifyPage({ url: "https://www.xiaohongshu.com/" });
  assert.deepEqual(site.completion(), {
    achieved: { kind: "open", target: "小红书" },
  });
});

test("a failed receipt never completes a goal", () => {
  const open = state("打开 Calculator");
  assert.equal(
    open.after(parse("open Calculator"), { completed: 1, error: "failed" }),
    null,
  );
  assert.equal(open.achieved, null);
});

test("close-all stays open for the planner; a counted close completes on the count", () => {
  const all = state("关闭所有标签页");
  all.after(parse("hotkey cmd+w"), { completed: 1 });
  all.observe({ digest: "b", screenChanged: true });
  assert.equal(all.before(parse("hotkey cmd+w")), null);
  assert.equal(all.achieved, null);

  const two = state("关闭两个标签页");
  two.after(parse("hotkey cmd+w"), { completed: 1 });
  assert.equal(two.achieved, null);
  two.observe({ digest: "b", screenChanged: true });
  assert.equal(two.before(parse("hotkey cmd+w")), null);
  assert.deepEqual(two.after(parse("hotkey cmd+w"), { completed: 1 }), {
    achieved: { kind: "close" },
  });
});

test("two identical close shortcuts without a change replan once and then pause", () => {
  const t = state("整理当前页面");
  const close = parse("hotkey cmd+w");
  t.after(close, { completed: 1 });
  t.observe({ digest: "same", screenChanged: false });
  const first = t.before(close);
  assert.equal(first.replan, true);
  assert.equal(first.block, true);
  const second = t.before(close);
  assert.equal(second.pause, true);
});

test("repeated batches are allowed when each attempt changed the screen", () => {
  const t = state("next page");
  const click = parse("click 500,500");
  t.after(click, { completed: 1 });
  t.observe({ digest: "b", screenChanged: true });
  assert.equal(t.before(click), null);
  t.after(click, { completed: 1 });
  t.observe({ digest: "c", screenChanged: true });
  assert.equal(t.before(click), null);
});

test("a shortcut repeated inside one batch is rejected", () => {
  const t = state("do the thing");
  const blocked = t.before(parse("hotkey cmd+w\nhotkey cmd+w"));
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /appears twice/);
});

test("a new-tab shortcut may repeat only after a visible change", () => {
  const tab = parse("hotkey cmd+t");
  const stuck = state("连续打开知乎");
  stuck.after(tab, { completed: 1 });
  stuck.observe({ digest: "a", screenChanged: false });
  assert.equal(stuck.before(tab).block, true);

  const moving = state("连续打开知乎");
  moving.after(tab, { completed: 1 });
  moving.observe({ digest: "b", screenChanged: true });
  assert.equal(moving.before(tab), null);
});

test("address-bar recovery compares destinations, not the repeated cmd+l prerequisite", () => {
  const t = state("找到新闻并分享", "Microsoft Edge");
  const before = (steps) =>
    t.before(steps, { app: "Microsoft Edge", nativeApp: "Microsoft Edge" });
  const missing = parse(
    'hotkey cmd+l\ntype "https://example.test/missing"\npress enter\nwait 2500\ninspect',
  );
  t.after(missing, { frame: 1, completed: missing.length });
  t.observe({ digest: "404", screenChanged: false });
  const correction = parse(
    'hotkey cmd+l\ntype "https://example.test/"\npress enter\nwait 3000\ninspect',
  );
  assert.equal(before(correction), null);
  assert(!JSON.stringify(t.ledger).includes("https://example.test"));
  // Cosmetic timing/expectation changes cannot reopen an identical attempt.
  assert(
    before(
      parse(
        'expect "try again"\nhotkey cmd+l\ntype "https://example.test/missing"\npress enter\nwait 3000\ninspect',
      ),
    ).block,
  );
  t.after(correction, { frame: 2, completed: correction.length });
  t.observe({ digest: "404", screenChanged: false });
  assert(before(correction).block);
  assert(
    before(
      parse(
        'hotkey cmd+l\nhotkey cmd+a\npaste "https://example.test/"\npress enter',
      ),
    ).block,
  );
  assert.equal(
    before(
      parse(
        'hotkey cmd+l\nhotkey cmd+a\ntype "https://example.test/news"\npress enter',
      ),
    ),
    null,
  );
});

test("find corrections use the whole query, while close/new-tab remain single-shot", () => {
  const t = state("查找不同标题", "Safari");
  const prefix = "x".repeat(80);
  const first = parse(`hotkey cmd+f\ntype "${prefix}甲"\npress enter`);
  t.after(first, { completed: first.length });
  t.observe({ digest: "same", screenChanged: false });
  assert.equal(
    t.before(parse(`hotkey cmd+f\ntype "${prefix}乙"\npress enter`)),
    null,
  );
  assert(t.before(first).block);
  assert(t.before(parse("hotkey cmd+f")).block);
  for (const shortcut of ["cmd+w", "cmd+t", "cmd+r", "cmd+q"]) {
    const t = state("继续整理", "Safari");
    const first = parse(`hotkey ${shortcut}\ntype "one"`);
    t.after(first, { completed: first.length });
    t.observe({ digest: "same", screenChanged: false });
    assert(t.before(parse(`hotkey ${shortcut}\ntype "two"`)).block);
  }
});

test("video motion never completes playback; fresh player state fences all toggle forms", () => {
  const play = state("播放这个视频");
  const space = parse("press space");
  const after = play.after(space, { completed: 1 });
  assert.equal(after, null);
  assert.equal(play.observe({ digest: "b", screenChanged: true }), null);
  assert.equal(play.before(space).code, "media-unverified");
  play.verifyMedia("playing");
  assert.deepEqual(play.completion(), { achieved: { kind: "media" } });
  assert.equal(play.before(space).code, "media-complete");
  play.observe({ digest: "c", screenChanged: true });
  assert.equal(
    play.completion(),
    null,
    "a later frame revokes the old observation",
  );

  const blind = state("播放这个视频");
  blind.after(space, { completed: 1 });
  blind.observe({ digest: "same", screenChanged: false });
  assert.equal(blind.before(space).code, "media-unverified");
  blind.verifyMedia("paused");
  assert.equal(blind.before(parse("press k")), null);
  blind.after(parse("press k"), { completed: 1 });
  blind.observe({ digest: "same", screenChanged: false });
  blind.verifyMedia("paused");
  const stopped = blind.before(space);
  assert.equal(stopped.pause, true);
  assert.equal(stopped.code, "media-no-progress");
});

test("semantic player expectation covers ASR filler, forbids compound inputs and resets on revision", () => {
  const t = new TaskState("嗯 暂停播放 这个视频", {
    completion: { kind: "media", state: "paused" },
  });
  assert.equal(t.intent.state, "paused");
  assert.equal(
    t.before(parse("move 400,500")),
    null,
    "hover reveals controls without toggling",
  );
  t.verifyMedia("playing");
  assert.equal(t.before(parse("click 33,733\npress k")).code, "media-batch");
  assert.equal(t.before(parse("press volumeup")).code, "media-route");
  assert.equal(t.before(parse("press k")), null);
  t.after(parse("press k"), { completed: 1 });
  assert.equal(t.before(parse("click 33,733")).code, "media-unverified");
  t.setGoal("继续播放这个视频", {
    completion: { kind: "media", state: "playing" },
  });
  assert.equal(t.mediaAttempts, 0);
  assert.equal(t.mediaState, "uncertain");
  assert.equal(t.intent.state, "playing");
});

test("a browser shortcut in a non-browser app is blocked with a reason", () => {
  const t = state("整理页面", "WeChat");
  const blocked = t.before(parse("hotkey cmd+l"), { app: "WeChat" });
  assert.equal(blocked.block, true);
  assert.match(blocked.reason, /web browser/);
  const again = t.before(parse("hotkey cmd+l"), { app: "WeChat" });
  assert.equal(again.pause, true);
  t.observe({ app: "Safari" });
  assert.equal(t.before(parse("hotkey cmd+l"), { app: "Safari" }), null);
});

test("a scroll instruction parses into a signed direction and one-step amount", () => {
  assert.deepEqual(parseIntent("网页往下滑一点"), {
    kind: "scroll",
    direction: "down",
    amount: "one",
    goal: "网页往下滑一点",
  });
  assert.equal(parseIntent("往上移动一点").direction, "up");
  assert.equal(parseIntent("往下滑一点点别滑多了").amount, "one");
  assert.equal(parseIntent("往下滑到底").amount, "all");
  // Meta-discussion about scrolling must not become a scroll action.
  assert.equal(parseIntent("上移 下移 的操作你没做好").kind, "general");
});

test("scroll dispatch alone is not completion and repeated batches need observation", () => {
  const t = state("网页往下滑一点");
  assert.equal(t.before(parse("scroll 400")), null);
  assert.equal(t.after(parse("scroll 400"), { completed: 1 }), null);
  assert.equal(t.completion(), null);
  // Even before completion reaches the loop, a multi-scroll batch is rejected.
  const before = state("网页往下滑一点");
  assert.equal(before.before(parse("scroll 200\nscroll 200")).block, true);
});

test("failed foreground verification revokes cached completion; unknown evidence cannot repair it", () => {
  const t = state("open Safari");
  assert.equal(t.after(parse("open Safari"), { completed: 1 }), null);
  t.verifyOpen("Safari");
  assert(t.completion().achieved);
  assert(t.verifyOpen("Notes"));
  assert.equal(t.observe({ app: "Notes" }).achieved, undefined);
  assert.equal(t.observe({ app: "" }).achieved, undefined);
  assert(t.verifyOpen(null));
  assert(t.repair);
  assert.match(
    t.repairHintText(),
    /never close user-owned work or blindly send undo/,
  );
  assert(t.observe({ app: "Safari" }).achieved);
  assert.equal(t.repair, null);
});

test("scroll direction and size are guarded before execution", () => {
  const down = state("向下滑动网页");
  const wrong = down.before(parse("scroll -300"));
  assert.equal(wrong.block, true);
  assert.match(wrong.reason, /negative DY scrolls up/);
  assert.equal(down.before(parse("scroll 350")), null);
  const horizontal = down.before(parse("scroll 0,340"));
  assert.equal(horizontal.block, true);
  assert.match(horizontal.reason, /0,300 is horizontal/);

  const small = state("往下滑一点点别滑多了");
  assert.equal(small.before(parse("scroll 400\nscroll 400")).block, true);
  assert.match(small.before(parse("scroll 900")).reason, /whole screen/);
  assert.equal(small.before(parse("scroll 250")), null);
});
test("a scroll update inside a merged goal still guards horizontal-only scrolls", () => {
  const merged = state("我要看一篇新闻\nUser update: 往上滑");
  assert.equal(parseIntent(merged.goal).kind, "general");
  const horizontal = merged.before(parse("scroll 0,340"));
  assert.equal(horizontal.block, true);
  assert.match(horizontal.reason, /scroll 0,300 is horizontal/);
  assert.equal(merged.before(parse("scroll -340")), null);
});

test("missing foreground never completes a launch, but a fresh matching app can complete without another action", () => {
  const task = state("open Calculator", "Notes");
  assert.equal(task.observe({ app: "Notes" }), null);
  assert.equal(
    task.repair,
    null,
    "the initially different app is not yet a failed launch",
  );
  task.after(parse("open Calculator"), { completed: 1 });
  assert.equal(task.verifyOpen(null), null);
  assert.equal(task.completion(), null);
  assert.equal(task.needsForegroundVerification(), true);
  assert.deepEqual(task.observe({ app: "Calculator" }), {
    achieved: { kind: "open", target: "Calculator" },
  });
  assert.equal(task.needsForegroundVerification(), false);
});

test("generic page/site requests are not forced through native app-name matching", () => {
  for (const goal of ["open the first page", "打开示例文档", "打开 YouTube"])
    assert.equal(state(goal).needsForegroundVerification(), false, goal);
  const custom = state("open My Custom App");
  custom.after(parse('open "My Custom App"'), { completed: 1 });
  assert.equal(custom.needsForegroundVerification(), true);
  custom.verifyOpen("My Custom App");
  assert.equal(custom.needsForegroundVerification(), false);
  custom.observe({ app: "My Custom App", foreground: null });
  assert.equal(custom.completion(), null);
  assert.equal(custom.needsForegroundVerification(), true);
});

test("exact native app names win over qualifier stripping without fuzzy substring success", () => {
  assert.equal(appMatch("My Custom App", "My Custom App.app"), true);
  assert.notEqual(appMatch("My Custom App", "My Custom App Helper"), true);
  assert.equal(appMatch("计算器", "Calculator"), true);
  assert.equal(appMatch("System Settings", "System Preferences"), true);
  assert.equal(appMatch("System Settings", "Notes"), false);
  assert.equal(appMatch("Mail", "Mail Helper"), false);
});

test("unknown foreground revokes even an exactly matched custom app", () => {
  const task = state("open My Custom App");
  task.after(parse('open "My Custom App"'), { completed: 1 });
  assert(task.observe({ app: "My Custom App" }).achieved);
  assert.equal(task.observe({ app: "Unknown Helper" }), null);
  assert.equal(task.completion(), null);
  assert.equal(task.needsForegroundVerification(), true);
  assert.equal(task.repair, null, "unknown is not a confidently wrong app");
});

test("installed custom and multi-word app goals require foreground evidence before any dispatch", (t) => {
  t.mock.method(installed, "find", (name) =>
    name === "my custom app"
      ? { path: "/Applications/My Custom App.app" }
      : undefined,
  );
  assert.equal(state("open My Custom App").needsForegroundVerification(), true);
  assert.equal(
    state("open System Settings").needsForegroundVerification(),
    true,
  );
  assert.equal(state("open Google Chrome").needsForegroundVerification(), true);
});

test("installed display names can verify their actual bundle without substring guesses", (t) => {
  t.mock.method(installed, "find", (name) =>
    name === "my custom app"
      ? { path: "/Applications/Native Desktop.app" }
      : undefined,
  );
  assert.equal(appMatch("My Custom App", "Native Desktop"), true);
  assert.equal(appMatch("My Custom App", "Native Desktop Helper"), false);
});

test("URL dispatch cannot complete or repeat until its foreground address is observed", () => {
  const task = state("打开 https://example.com/page?id=2#comments");
  assert.equal(
    task.after(parse("open_url https://example.com/page?id=2#comments"), {
      completed: 1,
    }),
    null,
  );
  assert.equal(task.needsForegroundVerification(), true);
  assert.equal(
    task.before(parse("open_url https://example.com/page?id=2#comments")).pause,
    true,
  );
  for (const url of [
    "https://example.com/page?id=3#comments",
    "https://example.com/page?id=2",
    "https://example.com/other",
  ])
    assert.equal(task.observe({ page: { url } }), null);
  assert.deepEqual(
    task.observe({ page: { url: "https://example.com/page?id=2#comments" } }),
    {
      achieved: {
        kind: "open",
        target: "https://example.com/page?id=2#comments",
      },
    },
  );
  assert.equal(task.observe({ page: null }), null);
  assert.equal(task.needsForegroundVerification(), true);
});

test("selection progress remains visible across inspections, but never asserts an edit", () => {
  const t = state("把汉字删掉", "Safari");
  const selection = parse(
    "hotkey cmd+a\npress left\nkeydown shift\npress right\npress right\npress right\nkeyup shift\ninspect",
  );
  t.after(selection, { completed: selection.length });
  assert.match(t.keyboardHintText(), /Only selection keys/);
  assert.match(t.keyboardHintText(), /Selection is NOT deletion/);
  t.after(parse("inspect"), { completed: 1 });
  t.observe({ screenChanged: true }); // selection highlight / unrelated animation
  assert.match(t.keyboardHintText(), /verify the intended editable field/);
  assert.equal(t.completion(), null);
  t.after(parse("press backspace\ninspect"), { completed: 2 });
  assert.equal(t.keyboardHintText(), null);
  assert.equal(t.completion(), null, "a key receipt alone is not visual proof");
});

test("selection evidence uses only dispatched commands and resets on new focus or goal", () => {
  for (const command of ["press shift+left", "hotkey cmd+a"]) {
    const t = state("选中文字", "Safari");
    t.after(parse(command), { completed: 0 });
    assert.equal(t.keyboardHintText(), null);
    t.after(parse(command), { completed: 1 });
    assert.match(t.keyboardHintText(), /goal only asks to select/);
    t.after(parse("click 500,500"), { completed: 1 });
    assert.equal(t.keyboardHintText(), null);
    t.after(parse(command), { completed: 1 });
    t.setGoal("查看页面");
    assert.equal(t.keyboardHintText(), null);
  }
});

test("a revision installs a fresh completion contract, never an old movement result", () => {
  const completion = { kind: "scroll", direction: "down", amount: "one" };
  const t = new TaskState("让正文稍稍往上走一点", { completion });
  assert.equal(t.intent.kind, "scroll");
  assert.equal(t.expectations[0].done, false);
  t.scrollFeedback.result = "moved";
  assert.deepEqual(t.observe({}), { achieved: { kind: "scroll" } });
  assert.equal(
    t.scrollViolation({ action: "scroll", dy: 300 }).code,
    "scroll-complete",
  );
  t.setGoal("再来一点", { completion });
  assert.equal(
    t.completion(),
    null,
    "old evidence cannot satisfy a new revision",
  );
  assert.equal(t.scrollFeedback.result, undefined);
  t.scrollFeedback.result = "moved";
  t.observe({});
  t.scrollFeedback.result = "context-changed";
  assert.equal(t.observe({}), null, "changed pages revoke the old completion");
});

test("compound/history and target-seeking goals cannot be completed by mere displacement", () => {
  for (const goal of [
    "打开新闻后往下找图片",
    "往下移动网页，然后打开新闻",
    "往下滑找到巴西新闻",
    "scroll down until the experimental section is visible",
    "查找这篇新闻\nUser update: 再往下一点",
  ])
    assert.equal(state(goal).expectations.length, 0, goal);
  const t = state("滚动到底");
  t.scrollFeedback.result = "moved";
  assert.equal(
    t.observe({}),
    null,
    "edge arrival is not proven by any movement",
  );
});

test("adopting an output duty retires atomic completion, not scroll evidence or safety", () => {
  const completion = { kind: "scroll", direction: "down", amount: "one" };
  const t = new TaskState("Acquire and read the document", { completion });
  const feedback = t.scrollFeedback;
  feedback.result = "moved";
  assert.deepEqual(t.observe({}), { achieved: { kind: "scroll" } });
  t.requireOutput();
  assert.equal(t.scrollFeedback, feedback, "keep already measured movement");
  assert.equal(t.completion(), null);
  assert.equal(t.scrollViolation({ action: "scroll", dy: 300 }), null);
  assert.equal(
    t.scrollViolation({ action: "scroll", dy: 1200 }).code,
    "scroll-size",
    "output does not remove safe movement bounds",
  );
  t.setGoal("Move down once", { completion });
  assert.equal(t.outputRequired, false);
  t.scrollFeedback.result = "moved";
  assert.deepEqual(t.observe({}), { achieved: { kind: "scroll" } });
  assert.equal(
    t.scrollViolation({ action: "scroll", dy: 300 }).code,
    "scroll-complete",
    "an unrelated atomic task retains its stopping boundary",
  );
});
