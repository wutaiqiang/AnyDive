const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parse } = require("../app/pilot/dsl");
const { TaskState, parseIntent } = require("../app/pilot/task-state");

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

test("single open, close, reload and URL goals complete after one action", () => {
  const open = state("打开 Calculator");
  assert.deepEqual(open.after(parse("open Calculator"), { completed: 1 }), {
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
  assert.deepEqual(
    site.after(parse("open_url https://www.xiaohongshu.com"), {
      completed: 1,
    }),
    { achieved: { kind: "open", target: "小红书" } },
  );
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

test("a toggle completes playback on a visible change and blocks a blind second toggle", () => {
  const play = state("播放这个视频");
  const space = parse("press space");
  const after = play.after(space, { completed: 1 });
  assert.equal(after, null);
  assert.deepEqual(play.observe({ digest: "b", screenChanged: true }), {
    achieved: { kind: "media" },
  });

  const blind = state("播放这个视频");
  blind.after(space, { completed: 1 });
  blind.observe({ digest: "same", screenChanged: false });
  assert.equal(blind.before(space), null); // one focus retry is allowed
  blind.after(space, { completed: 1 });
  blind.observe({ digest: "same", screenChanged: false });
  const stopped = blind.before(space);
  assert.equal(stopped.pause, true);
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

test("one scroll satisfies the request and prevents repeated scroll batches", () => {
  const t = state("网页往下滑一点");
  assert.equal(t.before(parse("scroll 400")), null);
  assert.deepEqual(t.after(parse("scroll 400"), { completed: 1 }), {
    achieved: { kind: "scroll" },
  });
  // Even before completion reaches the loop, a multi-scroll batch is rejected.
  const before = state("网页往下滑一点");
  assert.equal(before.before(parse("scroll 200\nscroll 200")).block, true);
});

test("failed foreground verification revokes cached completion; unknown evidence cannot repair it", () => {
  const t = state("open Safari");
  assert(t.after(parse("open Safari"), { completed: 1 }).achieved);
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
