const test = require("node:test");
const assert = require("node:assert/strict");
const { readOnly } = require("../app/interaction");
const {
  actionRequest,
  artCommand,
  callIntro,
  captionCommand,
  replyKind,
  spokenReply,
  speechCommand,
  turnStopCommand,
} = require("../app/interaction");

test("one shared terse reply policy excludes internal status without truncating requested reading/translation", () => {
  const {
    composeInstructions,
    answerOnly,
    conciseReplies,
    callAssistAnswerOnly,
  } = require("../app/interaction");
  for (const blocks of [
    [answerOnly],
    [callAssistAnswerOnly],
    [answerOnly, conciseReplies, callAssistAnswerOnly],
  ]) {
    const prompt = composeInstructions(...blocks);
    assert.equal(prompt.split("Default to ONE short sentence").length - 1, 1);
    assert.match(
      prompt,
      /Internal verification, retry and slow-loop status are not user-facing answers/,
    );
    assert.match(
      prompt,
      /do not summarize or truncate an explicitly requested reading or translation/,
    );
    assert.match(
      prompt,
      /Never omit necessary uncertainty, safety checks or clarification/,
    );
    assert.match(
      prompt,
      /When the user explicitly asks to see intermediate steps/,
    );
    assert.match(prompt, /A marker is not execution or success/);
  }
});

test("clarifying a lookup target does not turn its factual answer into an operation notice", () => {
  const text = "邵文琪目前的任教城市是**上海**。";
  assert.equal(replyKind(text), "answer");
  assert.equal(replyKind(text, { clarified: true }), "answer");
  assert.equal(replyKind(text, { readOnly: true, acted: true }), "answer");
  assert.equal(
    replyKind("这是根据当前页面的解释。", { clarified: true }),
    "answer",
  );
  assert.equal(replyKind("打开网页后可以看到作者的引用。"), "answer");
  assert.equal(replyKind("已打开网页。", { clarified: true }), "result");
  assert.equal(replyKind("打开了网页。"), "result");
  assert.equal(
    replyKind("I have saved the file.", { clarified: true }),
    "result",
  );
  assert.equal(replyKind("Done", { clarified: true }), "result");
  assert.equal(replyKind("Done"), "result");
  assert.equal(replyKind("预览 · 未执行操作", { clarified: true }), "result");
  assert.equal(
    replyKind("操作结束", { clarified: true, acted: true }),
    "result",
  );
  assert.equal(replyKind("操作结束"), "result");
  assert.equal(replyKind("网页已打开。", { acted: true }), "result");
});

test("call introductions answer greetings and AI-name questions directly", () => {
  assert.match(
    callIntro("hi Andy"),
    /I'm Andy, your personal assistant from AnyDive/,
  );
  assert.equal(
    callIntro("hi Andy", { speakerName: "Alex" }),
    "Hi Alex, I'm Andy, your personal assistant from AnyDive. What can I help you with today?",
  );
  assert.equal(
    callIntro("你好"),
    "你好！我是 Andy，AnyDive 的个人助手。怎么称呼你？",
  );
  assert.equal(
    callIntro("人工智能叫啥"),
    "我是 Andy，AnyDive 的个人助手，帮你解决问题。怎么称呼你？",
  );
  assert.equal(callIntro("帮我打开微信"), null);
  assert.equal(callIntro("hi Andy，你看到了什么"), null);
});

test("holiday drawing commands render a tree or heart without entering the planner", () => {
  assert.deepEqual(artCommand("画个圣诞树"), {
    action: "draw",
    shape: "tree",
    surface: "auto",
  });
  assert.deepEqual(artCommand("在屏幕上画一棵发光的圣诞树"), {
    action: "draw",
    shape: "tree",
    surface: "screen",
  });
  assert.deepEqual(artCommand("在通话界面画个爱心"), {
    action: "draw",
    shape: "heart",
    surface: "call",
  });
  assert.deepEqual(artCommand("可以帮我画颗心吗"), {
    action: "draw",
    shape: "heart",
    surface: "auto",
  });
  assert.deepEqual(artCommand("please draw a Christmas tree"), {
    action: "draw",
    shape: "tree",
    surface: "auto",
  });
  assert.deepEqual(artCommand("draw a heart on the screen"), {
    action: "draw",
    shape: "heart",
    surface: "screen",
  });
  assert.deepEqual(artCommand("画个名字叫张伟"), {
    action: "draw",
    shape: "text",
    text: "张伟",
    surface: "auto",
  });
  assert.deepEqual(artCommand("在屏幕上写李雷的名字"), {
    action: "draw",
    shape: "text",
    text: "李雷",
    surface: "screen",
  });
  assert.deepEqual(artCommand("画个名字"), {
    action: "ask",
    shape: "text",
    surface: "auto",
  });
  assert.deepEqual(artCommand("画个名字吧"), {
    action: "ask",
    shape: "text",
    surface: "auto",
  });
  assert.deepEqual(artCommand("你能画个名字吗"), {
    action: "ask",
    shape: "text",
    surface: "auto",
  });
  assert.deepEqual(artCommand("画个名字，一个字一个字问"), {
    action: "ask",
    shape: "text",
    surface: "auto",
    mode: "char-by-char",
  });
  assert.deepEqual(artCommand("画个名字，不确定"), {
    action: "ask",
    shape: "text",
    surface: "auto",
    mode: "char-by-char",
  });
  assert.deepEqual(artCommand("画个名字，不确定的字可以问"), {
    action: "ask",
    shape: "text",
    surface: "auto",
    mode: "char-by-char",
  });
  assert.deepEqual(artCommand("画个名字叫张伟，一个字一个字问"), {
    action: "ask",
    shape: "text",
    surface: "auto",
    mode: "char-by-char",
  });
});

test("holiday drawings clear explicitly, automatically by context, and never hijack other commands", () => {
  assert.deepEqual(artCommand("清除圣诞树"), {
    action: "clear",
    surface: "auto",
  });
  assert.deepEqual(artCommand("把屏幕上的爱心擦掉"), {
    action: "clear",
    surface: "screen",
  });
  assert.deepEqual(artCommand("clear drawing"), {
    action: "clear",
    surface: "auto",
  });
  assert.deepEqual(artCommand("别画了", { active: true }), {
    action: "clear",
    surface: "auto",
  });
  assert.equal(artCommand("别画了", { active: false }), null);
  assert.equal(artCommand("停止翻译", { active: true }), null);
  assert.equal(artCommand("画面上的圣诞树是什么"), null);
  assert.equal(artCommand("画个圣诞树然后打开微信"), null);
  assert.equal(artCommand("draw attention"), null);
});
test("spoken result questions are read-only while explicit and polite action requests still operate", () => {
  for (const text of [
    "这位作者主要研究什么",
    "帮我总结一下当前页面",
    "这是什么意思",
    "现在有多少篇论文",
    "如何打开这个页面",
    "解释一下为什么失败了",
    "请比较这两个结果",
    "What does this result mean?",
    "Can you explain this page?",
  ])
    assert.equal(readOnly(text), true, text);
  for (const text of [
    "打开谷歌学术",
    "你能帮我打开谷歌学术吗",
    "查找这个作者有哪些论文",
    "把论文按年份排序",
    "然后打开第二篇",
    "继续",
    "Can you open Google Scholar?",
    "Please sort by year",
    "总结这页，然后打开下一页",
  ])
    assert.equal(readOnly(text), false, text);
});

test("useful final results are read like answers; bare completion stays quiet", () => {
  assert.equal(spokenReply("已点击暂停按钮。", "result"), true);
  assert.equal(spokenReply("已打开网页。"), true);
  assert.equal(spokenReply("已打开所选文章，正文显示在右侧。", "result"), true);
  assert.equal(spokenReply("Done"), false);
  assert.equal(spokenReply("这是根据当前页面的解释。", "answer"), true);
  assert.equal(spokenReply("邵文琪目前的任教城市是上海。"), true);
  assert.equal(spokenReply("网页已打开。", "answer"), true);
  assert.equal(spokenReply("", "answer"), false);
  assert.equal(spokenReply("尚未确认上一步的结果", "status"), false);
  assert.equal(spokenReply("尚未确认上一步的结果", "answer"), true);
});

test("short spoken commands can turn replies on or off", () => {
  for (const text of ["静音", "只显示文字就行", "don't read it aloud", "mute"])
    assert.equal(speechCommand(text), "off", text);
  for (const text of ["朗读", "念出来", "打开朗读", "read aloud", "unmute"])
    assert.equal(speechCommand(text), "on", text);
  for (const text of [
    "这个视频讲了什么",
    "为什么没有声音",
    "打开网页后读一下标题",
    "把这段翻译成中文",
  ])
    assert.equal(speechCommand(text), null, text);
});

test("polite media commands keep the desktop tools instead of becoming spoken answers", () => {
  for (const text of [
    "可以帮我暂停这个视频吗",
    "你能把视频暂停吗",
    "能把视频暂停吗",
    "可以把视频声音关掉吗",
    "能帮我翻译一下这个视频吗",
    "帮我把视频翻译成英文",
    "把这个视频暂停一下",
    "把实时翻译关掉",
  ]) {
    assert.equal(readOnly(text), false, text);
    assert.equal(actionRequest(text), true, text);
  }
  for (const text of ["怎么暂停视频", "为什么视频没暂停", "这个视频讲什么"]) {
    assert.equal(readOnly(text), true, text);
    assert.equal(actionRequest(text), false, text);
  }
});

test("live caption commands are recognized before the model and carry the target language", () => {
  assert.deepEqual(captionCommand("实时翻译"), {
    action: "start",
    target: "",
  });
  assert.deepEqual(captionCommand("把视频翻译成英文"), {
    action: "start",
    target: "en",
  });
  assert.deepEqual(captionCommand("能帮我翻译一下这个视频吗"), {
    action: "start",
    target: "",
  });
  assert.deepEqual(captionCommand("把屏幕上的字幕翻译成中文并播放出来"), {
    action: "start",
    target: "zh-Hans",
    speak: true,
  });
  assert.deepEqual(captionCommand("停止实时翻译"), { action: "stop" });
  assert.deepEqual(captionCommand("把实时翻译关掉"), { action: "stop" });
  assert.deepEqual(captionCommand("别翻译了"), { action: "stop" });
  assert.deepEqual(captionCommand("关闭实时字幕翻译"), { action: "stop" });
  assert.deepEqual(captionCommand("暂停翻译"), { action: "stop" });
  assert.deepEqual(captionCommand("先别翻译了"), { action: "stop" });
  assert.deepEqual(captionCommand("停止英文翻译"), { action: "stop" });
  assert.deepEqual(captionCommand("停一下实时翻译"), { action: "stop" });
  assert.deepEqual(captionCommand("不要再翻译视频了"), { action: "stop" });
  assert.deepEqual(captionCommand("stop live subtitle translation"), {
    action: "stop",
  });
  assert.deepEqual(captionCommand("继续翻译"), {
    action: "start",
    target: "",
  });
  assert.deepEqual(captionCommand("翻译成英文", { active: true }), {
    action: "start",
    target: "en",
  });
  assert.equal(captionCommand("翻译成英文"), null);
  assert.deepEqual(captionCommand("继续翻译视频的中文实时", { active: true }), {
    action: "start",
    target: "",
  });
  assert.equal(captionCommand("翻译视频怎么用"), null);
  assert.equal(captionCommand("这个视频讲了什么"), null);
  assert.equal(captionCommand("暂停视频"), null);
  assert.equal(captionCommand("停止播放视频"), null);
  assert.equal(captionCommand("把视频暂停"), null);
  assert.equal(captionCommand("不要翻译这句"), null);
});

test("a single webpage translation is one-shot while real-time page translation stays live", () => {
  assert.deepEqual(captionCommand("翻译这个网页"), {
    action: "page",
    target: "",
  });
  assert.deepEqual(captionCommand("把网页翻译成英文"), {
    action: "page",
    target: "en",
  });
  assert.deepEqual(captionCommand("翻译网页成英文"), {
    action: "page",
    target: "en",
  });
  assert.deepEqual(captionCommand("把这篇文章翻译成中文并念给我听"), {
    action: "page",
    target: "zh-Hans",
    speak: true,
  });
  // Real-time captions remain continuous and subtitle requests stay live.
  assert.deepEqual(captionCommand("实时翻译这个网页"), {
    action: "start",
    target: "",
  });
  assert.deepEqual(captionCommand("翻译这个网页里的字幕"), {
    action: "start",
    target: "",
  });
  // Questions and complaints about page translation must not execute.
  assert.equal(captionCommand("翻译网页怎么用"), null);
  assert.equal(captionCommand("翻译网页看起来一直在翻译"), null);
  assert.deepEqual(captionCommand("停止翻译网页"), { action: "stop" });
});

test("while live translation is active a short bare stop stops it", () => {
  assert.deepEqual(captionCommand("停", { active: true }), { action: "stop" });
  assert.deepEqual(captionCommand("停行", { active: true }), {
    action: "stop",
  });
  assert.deepEqual(captionCommand("停一下", { active: true }), {
    action: "stop",
  });
  // Without an active translation a bare stop still belongs to the desktop.
  assert.equal(captionCommand("停", { active: false }), null);
  assert.equal(captionCommand("停一下", { active: false }), null);
});

test("subtitle-only stop phrases stop an active caption session", () => {
  for (const text of [
    "关掉字幕",
    "把字幕关掉",
    "停止字幕",
    "字幕不要了",
    "停止视频字幕",
  ])
    assert.deepEqual(captionCommand(text, { active: true }), {
      action: "stop",
    });
  // Without an active caption session it belongs to the player's subtitle menu.
  assert.equal(captionCommand("关掉字幕", { active: false }), null);
});

test("turn interruption is not a permanent mute preference or a media command", () => {
  for (const value of [
    "停",
    "别说了",
    "别读了",
    "不要朗读了",
    "不用念了",
    "闭嘴",
    "stop reading",
    "请停止回答。",
    "等一下！",
    "别忙了",
  ]) {
    assert.equal(turnStopCommand(value), true, value);
    assert.equal(speechCommand(value), null, value);
  }
  for (const value of [
    "暂停视频",
    "停止翻译",
    "关闭语音",
    "关闭朗读",
    "stop reading this article and open mail",
  ])
    assert.equal(turnStopCommand(value), false, value);
});

test("thinking aloud or asking for silence stops only this turn, never disables future speech", () => {
  for (const value of ["让我想想", "我还没说完", "先别回答", "不用回复"]) {
    assert.equal(turnStopCommand(value), true);
    assert.equal(speechCommand(value), null);
  }
  for (const value of ["让我想想，然后打开微信", "我想想怎么打开设置"]) {
    assert.equal(turnStopCommand(value), false);
  }
});

test("asking why an action failed or whether something is open remains read-only", () => {
  for (const text of [
    "你刚才为什么不点击",
    "你怎么把窗口铺满屏幕",
    "你知道现在打开了视频吗",
  ]) {
    assert.equal(readOnly(text), true, text);
    assert.equal(actionRequest(text), false, text);
  }
  assert.equal(actionRequest("你能不能帮我点一下"), true);
});

test("acknowledgement plus hesitation is not a new command, but instructions survive", () => {
  const { filler, taskIntent } = require("../app/interaction");
  for (const text of [
    "好的呃",
    "嗯，呃",
    "好啦 嗯",
    "收到啊",
    "嗯 哎呀",
    "哦，哎哟",
    "嗯哎呀",
    "唉呀，呃",
  ]) {
    assert(filler(text), text);
    assert(!taskIntent(text), text);
  }
  for (const text of [
    "好的，打开微信",
    "嗯，选第二个",
    "打开微信呃",
    "哎呀不对",
    "嗯，恢复那个标签",
    "哎呀，怎么又关了",
  ])
    assert(!filler(text), text);
});
