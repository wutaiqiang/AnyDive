const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  incomplete,
  nextGoal,
  classifyInstruction,
  sameSpokenIntent,
  TurnGate,
} = require("../app/pilot/turn-policy");

const pinyin = {
  搜: "sou",
  索: "suo",
  何: "he",
  凯: "kai",
  明: "ming",
  和: "he",
  打: "da",
  开: "kai",
  微: "wei",
  信: "xin",
  李: "li",
  佳: "jia",
  艺: "yi",
  毅: "yi",
};
const romanize = (text) => [...text].map((ch) => pinyin[ch]).filter(Boolean);

test("incomplete phrases are separated from real commands", () => {
  for (const value of ["把", "把第一个回答", "把链接发给", "然后把", "给"])
    assert.equal(incomplete(value), true, value);
  for (const value of [
    "把汇总放好",
    "按 Tab",
    "帮我查查今天北京天气",
    "这个视频往回拖10秒不要播放",
    "继续",
    "打开设置",
  ])
    assert.equal(incomplete(value), false, value);
});

test("a half sentence during a task neither replaces the goal nor becomes an update", () => {
  const base = {
    goal: "打开知乎",
    pending: true,
    endedAt: 0,
    windows: false,
    resume: false,
    question: false,
    answered: false,
  };
  assert.deepEqual(nextGoal({ ...base, text: "把" }), {
    merging: false,
    ignored: true,
    redirected: false,
    goal: "打开知乎",
  });
  assert.deepEqual(nextGoal({ ...base, text: "把第一个回答" }), {
    merging: false,
    ignored: true,
    redirected: false,
    goal: "打开知乎",
  });
});

test("corrections merge, contradictions replace and follow-ups reuse the finished goal", () => {
  const pending = {
    goal: "整理页面",
    pending: true,
    endedAt: 0,
    windows: false,
    resume: false,
    question: false,
    answered: false,
  };
  const merged = nextGoal({ ...pending, text: "换成第二个" });
  assert.equal(merged.merging, true);
  assert.equal(merged.goal, "整理页面\nUser update: 换成第二个");

  const replaced = nextGoal({
    ...pending,
    goal: "播放这个视频",
    text: "这个视频往回拖10秒不要播放",
  });
  assert.equal(replaced.merging, false);
  assert.equal(replaced.goal, "这个视频往回拖10秒不要播放");

  const followUp = nextGoal({
    ...pending,
    goal: "把文件保存到桌面",
    pending: false,
    endedAt: performance.now(),
    text: "再复制一份",
  });
  assert.equal(followUp.merging, true);
  assert.equal(followUp.goal, "把文件保存到桌面\nUser update: 再复制一份");
});

test("homophone restatements of the same command are recognized", () => {
  assert.equal(sameSpokenIntent("搜索何凯明", "搜索凯明和", romanize), true);
  assert.equal(sameSpokenIntent("搜索何凯明", "打开微信", romanize), false);
  assert.equal(sameSpokenIntent("搜索何凯明", "搜索何凯明", romanize), true);
});

test("the voice gate joins split fragments and drops homophone repeats", () => {
  let now = 1000;
  const gate = new TurnGate({
    romanize,
    clock: () => now,
    bufferMs: 6000,
    dedupeMs: 12000,
  });
  assert.deepEqual(gate.accept("把"), {
    submit: false,
    buffered: true,
    text: "把",
  });
  now += 800;
  assert.deepEqual(gate.accept("第一个回答"), {
    submit: false,
    buffered: true,
    text: "把第一个回答",
  });
  now += 800;
  assert.deepEqual(gate.accept("点开"), {
    submit: true,
    text: "把第一个回答点开",
    combined: true,
  });
  const accepted = gate.accept("搜索何凯明");
  assert.equal(accepted.submit, true);
  now += 4000;
  assert.deepEqual(gate.accept("搜索凯明和"), {
    submit: false,
    duplicate: true,
    text: "搜索凯明和",
  });
  now += 20000;
  assert.equal(gate.accept("搜索凯明和").submit, true);
});

test("a lone marker is dropped when a fresh imperative follows", () => {
  const gate = new TurnGate({ romanize });
  assert.equal(gate.accept("把").buffered, true);
  assert.deepEqual(gate.accept("打开设置"), { submit: true, text: "打开设置" });
});

test("a stale fragment is discarded instead of joining a later command", () => {
  let now = 0;
  const gate = new TurnGate({ romanize, clock: () => now, bufferMs: 6000 });
  assert.equal(gate.accept("把").buffered, true);
  now = 20000;
  assert.deepEqual(gate.accept("打开设置"), { submit: true, text: "打开设置" });
});

test("a fresh instruction replaces a paused goal without a merge question", () => {
  const base = {
    goal: "打开小红书搜索咖啡",
    pending: true,
    status: "paused",
    pausedAt: 1000,
    endedAt: 0,
    windows: false,
    resume: false,
    question: false,
    answered: false,
    now: 5000,
  };
  const asked = classifyInstruction({ ...base, text: "打开知乎" });
  assert.equal(asked.operation, "new");
  assert.equal(asked.goal, "打开知乎");
  assert.equal(asked.ask, undefined);
  assert.deepEqual(
    classifyInstruction({ ...base, text: "改成搜奶茶" }).operation,
    "modify",
  );
  assert.equal(
    classifyInstruction({ ...base, text: "算了，换个任务" }).operation,
    "cancel",
  );
  assert.equal(
    classifyInstruction({ ...base, text: "停一下" }).operation,
    "interrupt",
  );
  assert.equal(
    classifyInstruction({ ...base, text: "取消" }).operation,
    "cancel",
  );
  assert.equal(
    classifyInstruction({ ...base, resume: true, text: "继续" }).operation,
    "continue",
  );
  assert.equal(
    classifyInstruction({ ...base, question: true, text: "进度如何" })
      .operation,
    "question",
  );
  assert.equal(
    classifyInstruction({ ...base, now: 1000 + 500000, text: "打开知乎" })
      .operation,
    "new",
  );
});

test("short directional commands execute instead of becoming chatter or resume", () => {
  for (const text of ["往上滑", "向上滑", "往下滑", "往下滚动一点"]) {
    for (const pending of [false, true]) {
      const result = classifyInstruction({
        text,
        goal: pending ? "打开微信" : "",
        pending,
        status: pending ? "paused" : "idle",
      });
      assert.equal(result.operation, "new", text);
      assert.equal(result.goal, text);
    }
  }
});

test("acknowledgements and conversational complaints never create a goal", () => {
  for (const text of ["好啦", "没事没事", "嗯嗯", "知道了"]) {
    const result = classifyInstruction({
      text,
      goal: "打开地图",
      pending: true,
    });
    assert.equal(result.operation, "ignore", text);
    assert.equal(result.goal, "打开地图");
  }
  for (const text of [
    "字没说完",
    "我的头发比较长还是比较短",
    "你觉得这里是什么地方",
  ]) {
    const result = classifyInstruction({ text, goal: "", pending: false });
    assert.equal(result.operation, "conversation", text);
    assert.equal(result.goal, "");
  }
});

test("referential feedback stays conversational even while a goal is pending or recently finished", () => {
  for (const pending of [true, false]) {
    for (const text of [
      "这里有一个问题",
      "字没说完",
      "你觉得这里是什么地方",
      "这俩不是一个任务吗",
    ]) {
      const result = classifyInstruction({
        goal: "把链接发到微信",
        pending,
        status: pending ? "paused" : "completed",
        endedAt: performance.now(),
        text,
      });
      assert.equal(result.operation, "conversation", text);
      assert.equal(result.goal, "把链接发到微信");
      assert.equal(result.merging, false);
    }
  }
  for (const text of ["选第二个", "改成第二个", "不要发送"]) {
    assert.notEqual(
      classifyInstruction({ goal: "把链接发到微信", pending: true, text })
        .operation,
      "conversation",
      text,
    );
  }
});
