// Voice/text turn policy: decide what an utterance means for the live task.
//
// The planner should never receive a half sentence ("把", "把第一个回答") as a
// new goal, a homophone restatement as a brand-new task, or an unrelated
// sentence as a "User update". This module owns utterance completeness,
// ASR near-duplicate detection, correction/continuation classification and the
// short voice buffer that lets a split sentence rejoin before submission.
const interaction = require("../interaction");
const { excerpt } = require("./memory");

// Short or explicitly connected follow-ups usually add to the task that just
// finished (for example “再点一下保存” or “换成第二个”). Long unrelated requests
// still start a fresh goal.
const supplementPrefix =
  /^(?:还有|另外|顺便|补充|对了|不过|但是|而且|并且|然后|再|也|先别|不要|别|不对|不是|不[，,\s]|就是|我是说|我说的是|意思是|准确地说|更正|纠正|改成|改为|换成|换用|用|加|加上|去掉|删掉|删除|接着|以及|and\b|also\b|plus\b|then\b|but\b|actually\b|instead\b|i mean\b|use\b|change\b|make\b|add\b|no[，,\s])/iu;
const supplementaryReference =
  /(?:这个|那个|它|这里|那里|刚才|上面|前面|之前|当前|里面|下面|右边|左边)/u;
// A direct alternative to the current choice ("选第二个", "不是第一个，是第二个")
// revises the same goal instead of starting another task.
const revisionLead =
  /^(?:不[，,\s]*|不对[，,\s]*|不是[，,\s]*|错了[，,\s]*|更正[，,\s]*|纠正[，,\s]*|改成[，,\s]*|改为[，,\s]*|换成[，,\s]*|换用[，,\s]*|选[，,\s]*|选择[，,\s]*|点[，,\s]*|点击[，,\s]*|no[，,\s]+|not[，,\s]+|instead[，,\s]+)(?:第?\s*(?:[一二两三四五六七八九十\d]+)\s*(?:个|项|张|条|位|号)?|这个|那个|[^\s，,。.!！?？]{1,16})/iu;
const ordinalChoice =
  /^(?:请|麻烦)?(?:选|选择|点|点击|要|用)?\s*(?:第?\s*)?(?:一|二|两|三|四|五|六|七|八|九|十|\d+)\s*(?:个|项|张|条|位|号)?(?:吧|就行|即可|就好)?$/u;
const continueLead =
  /^(?:(?:继续|接着)(?:执行|做|操作|发送|搜索|找|打开|播放)?|往下(?:吧|继续)?$|continue(?:\s|$)|keep\s+going(?:\s|$))/iu;
const discoursePrefix =
  /^(?:(?:好了|好啦|行了|行吧|嗯+|哦+|啊+)[，,\s]*|(?:算了|不做了|不用了|放弃|别管了|先不管|先放下|重新开始|重新来|换个任务|另一个任务|forget\s+it|drop\s+it|start\s+over)[，,\s]*)+/iu;
const actionLike =
  /(?:打开|进入|点击|双击|点一下|点开|搜索|查找|筛选|排序|关闭|保存|发送|发给|发送给|转发|转发给|转发到|分享给|分享到|转给|删除|输入|滚动|切换|返回|刷新|open\b|go to\b|click\b|search\b|find\b|sort\b|filter\b|close\b|save\b|send\b|share\b|forward\b|delete\b|type\b|scroll\b|switch\b)/iu;
const clarificationPrefix =
  /^(?:(?:不对|不是|我是说|我说的是|意思是|准确地说|更正|纠正)[，,\s]*)?(?:只要|只说|只讲|简短|再短|详细|具体|用中文|用英文|英文|中文|总结|概括|解释|说明|(?:actually|i mean|instead)\s+(?:explain|summarize|in English|in Chinese)\b)/iu;
function cleanUtterance(text) {
  return String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
}
function discourseText(text) {
  const value = String(text || "").trim();
  const stripped = value.replace(discoursePrefix, "").trim();
  return stripped || value;
}
// Repair particles ("不不不") and connectors ("另外") are not a request
// to merge goals. A self-contained new instruction after them replaces the
// old task. Keep relative choices/patches such as "不，选第二个" on the
// correction path; do not try to infer arbitrary topic similarity here.
function standaloneRequest(text) {
  const original = cleanUtterance(text);
  const value = original
    .replace(
      /^(?:(?:不对|不是|错了|不+(?![要用必许能得准再])|no\b|actually\b)[，,\s]*)+/iu,
      "",
    )
    .replace(/^(?:(?:另外|还有|顺便|对了|然后)[，,\s]*)+/u, "");
  if (/^(?:我们|咱们)(?:一起|来)?(?:玩|做|开始|换|试)/u.test(value))
    return true;
  if (
    /^(?:我(?:想要|想|要)|请(?:你)?|帮我|麻烦(?:你)?|你帮我)/u.test(value) &&
    hasPredicate(value) &&
    !ordinalChoice.test(value) &&
    !supplementaryReference.test(value)
  )
    return true;
  return (
    value !== original &&
    interaction.actionRequest(value) &&
    !ordinalChoice.test(value) &&
    !supplementaryReference.test(value)
  );
}
function supplement(text) {
  const value = cleanUtterance(text);
  if (!value) return false;
  if (interaction.filler(value)) return false;
  if (supplementPrefix.test(value)) return true;
  // A separate instruction replaces the goal instead of rewriting it.
  if (interaction.actionRequest(value)) return false;
  return value.length <= 24 || supplementaryReference.test(value);
}
// After a finished task only an explicit continuation or a reference to the
// previous context reuses it. A short standalone command starts fresh.
function continuation(text) {
  const value = cleanUtterance(text);
  if (!value) return false;
  if (interaction.filler(value)) return false;
  if (standaloneRequest(value)) return false;
  if (supplementPrefix.test(value)) return true;
  if (interaction.actionRequest(value)) return false;
  return (
    value.length <= 24 &&
    (interaction.readOnly(value) || supplementaryReference.test(value))
  );
}
// While a task is paused or running, only an explicit correction or a very
// short addition is merged into it. Other commands start a fresh goal.
function correction(text) {
  const value = cleanUtterance(text);
  if (!value) return false;
  if (interaction.filler(value)) return false;
  if (standaloneRequest(value)) return false;
  if (supplementPrefix.test(value)) return true;
  if (/\binstead$/iu.test(value)) return true;
  if (
    /^(?:(?:now|please)\s+)?(?:do not|don't|stop\s+(?:typing|sending|clicking))\b/iu.test(
      value,
    )
  )
    return true;
  if (ordinalChoice.test(value) || revisionLead.test(value)) return true;
  if (interaction.actionRequest(value)) return false;
  return supplementaryReference.test(value) && value.length <= 24;
}
// Conversation is a positive classification: greetings, questions and explicit
// feedback. A pronoun ("我/你/这") is not evidence of conversation: commands
// such as "你点你帮我点" must not lose their tools. Unknown text stays on the model path instead
// of being silently downgraded to chatter.
function conversationLike(text) {
  if (interaction.smallTalk(text) || interaction.readOnly(text)) return true;
  const value = cleanUtterance(text);
  if (!value || interaction.taskIntent(value)) return false;
  if (!/\p{Script=Han}/u.test(value)) return false;
  return /^(?:(?:这里|那里|这边|那边|这个|那个|刚才|刚刚).{0,12}(?:有(?:一个|些|点)?问题|不太对|不对劲)|(?:字|话|语音|声音|回答)(?:还)?(?:没说完|没念完|太长|太短|不清楚)|(?:我)?(?:感觉|觉得|好像).{1,32})$/u.test(
    value,
  );
}
// An instruction that negates the action the current goal asks for is a
// correction of the task, not an addition to it. Merging both ("播放这个视频 /
// User update: 这个视频往回拖10秒不要播放") leaves the model contradicting
// itself, so start a fresh goal instead.
function contradicts(goal, text) {
  if (!goal) return false;
  const hit =
    /(?:不要|别|不用|先别|停止|停掉|取消)(?:再)?(?:播放|打开|开启|关闭|发送|发给|转发|分享|删除|点击|输入|搜索|查找|滚动|切换|放大|缩小|静音|翻译|全屏|暂停)/u.exec(
      String(text),
    );
  if (!hit) return false;
  const verb = hit[0].replace(
    /^(?:不要|别|不用|先别|停止|停掉|取消)(?:再)?/u,
    "",
  );
  return !!verb && String(goal).includes(verb);
}
// Keep the original goal and only the newest updates so a long session cannot
// grow into one request that mixes unrelated instructions.
const maxGoalUpdates = 3;
function mergeGoal(goal, text) {
  const [original, ...prior] = String(goal).split("\nUser update: ");
  if (prior.some((value) => value.trim() === String(text).trim())) return goal;
  const updates = [...prior, text].slice(-maxGoalUpdates);
  return excerpt(
    [original, ...updates.map((value) => "User update: " + value)].join("\n"),
    12000,
  );
}
// The same words inside the current goal add nothing ("微信" after already
// asking to send something in WeChat).
function redundant(goal, text) {
  const compact = (value) =>
    String(value || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\p{P}\p{S}]+/gu, "");
  const current = compact(goal);
  const next = compact(text);
  return !!next && current.includes(next);
}
// A quick addition or correction keeps the previous goal; a separate
// instruction replaces it instead of piling up "User update" lines.
function nextGoal({
  goal,
  pending,
  endedAt,
  windows,
  resume,
  question,
  answered,
  text,
}) {
  // Fillers ("嗯", "OK", "然后") and words already in the goal change
  // nothing. They must not replace the running goal or reset progress.
  if (!resume && !question && interaction.filler(text))
    return {
      merging: false,
      ignored: true,
      redirected: false,
      goal,
    };
  if (!resume && !question && interaction.smallTalk(text))
    return {
      merging: false,
      ignored: false,
      redirected: false,
      goal,
    };
  const control =
    !resume &&
    !question &&
    (pauseOnly.test(cleanUtterance(text)) ||
      cancelOnly.test(cleanUtterance(text)) ||
      (abandonPrefix.test(cleanUtterance(text)) &&
        !interaction.taskIntent(text)));
  if (control && goal)
    return {
      merging: false,
      ignored: false,
      redirected: false,
      goal,
    };
  // "继续发送" after a pause means resume the same goal; it is not a fresh
  // task just because it repeats an action verb already present in the goal.
  const continueCurrent =
    !!goal &&
    pending &&
    !resume &&
    !question &&
    continueLead.test(cleanUtterance(text)) &&
    !/(?:新任务|另一个|换个任务|重新开始|重来|算了|取消)/iu.test(text);
  if (continueCurrent)
    return {
      merging: false,
      ignored: false,
      redirected: false,
      goal,
    };
  if (goal && !resume && !question && redundant(goal, text))
    return {
      merging: false,
      ignored: true,
      redirected: false,
      goal,
    };
  // An unfinished clause cannot become an answer merely because an earlier
  // clause looks conversational. Voice-side buffering will join its sequel.
  if (!resume && !question && incomplete(text))
    return { merging: false, ignored: true, redirected: false, goal };
  // A positive conversational classification outranks the weak "this/here"
  // reference heuristic and short-fragment filter. Feedback about our answer
  // must not become a task update merely because a goal is still pending.
  if (
    !windows &&
    !resume &&
    !question &&
    !contradicts(goal, text) &&
    !supplementPrefix.test(cleanUtterance(text)) &&
    conversationLike(text) &&
    (interaction.readOnly(text) || cleanUtterance(text).length >= 4)
  )
    return {
      merging: false,
      ignored: false,
      redirected: false,
      goal,
    };
  const followUp =
    !windows &&
    !pending &&
    !answered &&
    !!goal &&
    !!endedAt &&
    performance.now() - endedAt <= 90000 &&
    continuation(text);
  const merging =
    !!goal &&
    ((pending && (windows || (correction(text) && !contradicts(goal, text)))) ||
      followUp);
  // While a task runs, a very short fragment without any action verb
  // ("要住", "在网上") is noise from the microphone, not a replacement goal.
  const fragment =
    !!goal &&
    pending &&
    !resume &&
    !question &&
    !merging &&
    cleanUtterance(text).length <= 4 &&
    !actionLike.test(text) &&
    !interaction.actionRequest(text) &&
    !interaction.taskIntent(text) &&
    !supplementaryReference.test(text);
  if (fragment)
    return {
      merging: false,
      ignored: true,
      redirected: false,
      goal,
    };
  const contradiction =
    !!goal && !resume && !question && contradicts(goal, text);
  // Anything that is not an explicit action, correction or continuation is a
  // conversational turn. Keep the previous goal untouched; the caller answers
  // without creating or replacing a task goal.
  if (
    !resume &&
    !question &&
    !continueCurrent &&
    !merging &&
    !contradiction &&
    !windows &&
    conversationLike(text)
  )
    return {
      merging: false,
      ignored: false,
      redirected: false,
      goal,
    };
  return {
    merging,
    ignored: false,
    redirected:
      pending &&
      !resume &&
      !question &&
      !continueCurrent &&
      (windows || !merging),
    goal:
      resume || question || continueCurrent
        ? goal
        : merging
          ? mergeGoal(goal, text)
          : discourseText(text),
  };
}
function questionClarification(text) {
  const value = String(text)
    .trim()
    .replace(/[.。!！?？]+$/u, "")
    .trim();
  if (!value) return false;
  if (actionLike.test(value) || interaction.taskIntent(value)) return false;
  return (
    (interaction.readOnly(value) && supplement(value)) ||
    clarificationPrefix.test(value)
  );
}

// Explicitly abandoning the paused goal. Such an utterance starts a fresh
// goal without asking whether the old one should continue.
const abandonPrefix =
  /^(?:算了|不做了|不用了|放弃|别管了|先不管|先放下|重新开始|重新来|换个任务|另一个任务|取消|forget it|drop it|start over)/iu;
const pauseOnly = /^(?:停|暂停|停一下|等一下|先别动|pause|wait|hold on)$/u;
const cancelOnly = /^(?:取消|取消任务|停止|停止任务|stop|cancel|cancel task)$/u;
const explicitMerge =
  /(?:合并(?:进|到)?(?:原|旧|当前)?任务|加到原任务|合在一起|修改原任务|在原任务上|merge\s+(?:it\s+)?(?:into|with)\s+(?:the\s+)?(?:old|current)\s+task)/iu;
const explicitStack =
  /(?:先(?:做|执行|处理|完成)[^，,。.!！?？]{0,18}(?:新|这个|它|新任务)[^，,。.!！?？]{0,18}(?:再|然后|之后|做完|回头)[^，,。.!！?？]{0,18}(?:回|旧|原|继续)|先做新任务|先执行新任务|先做这个再回原任务|做完再回原任务|稍后再继续原任务|stack\s+(?:the\s+)?new\s+task)/iu;

// Classify one voice/text instruction against the live goal.
//
// The result separates the five things an utterance can do to a goal:
//   continue  — resume a paused goal
//   modify    — correct/extend the current goal (goal revision grows)
//   interrupt — pause or cancel the current goal
//   new       — replace the goal with a fresh instruction
//   stack     — explicitly run a new goal first, then return to the old one
//   conversation/question — answer without creating or replacing a goal
// A new action instruction replaces a paused goal by default. The caller never
// interrupts the user to confirm whether an old task should be kept.
function classifyInstruction({
  goal,
  pending,
  status = pending ? "active" : "idle",
  endedAt = 0,
  pausedAt = 0,
  windows = false,
  resume = false,
  question = false,
  answered = false,
  text,
  now = performance.now(),
}) {
  const base = nextGoal({
    goal,
    pending,
    endedAt,
    windows,
    resume,
    question,
    answered,
    text,
  });
  const value = cleanUtterance(text).toLowerCase();
  if (question) return { ...base, operation: "question" };
  if (resume) return { ...base, operation: "continue" };
  if (base.ignored) {
    if (cancelOnly.test(value)) return { ...base, operation: "cancel" };
    if (pauseOnly.test(value)) return { ...base, operation: "interrupt" };
    // Repeating the FULL request after a failed/paused attempt asks us to
    // resume it. A substring or ASR fragment is still not a new instruction.
    // Never turn completed effects into automatic retries here.
    if (
      status === "paused" &&
      goal &&
      value === cleanUtterance(goal).toLowerCase() &&
      !interaction.filler(text) &&
      !incomplete(text)
    )
      return { ...base, operation: "continue", ignored: false };
    return { ...base, operation: "ignore" };
  }
  if (cancelOnly.test(value)) return { ...base, operation: "cancel" };
  if (pauseOnly.test(value)) return { ...base, operation: "interrupt" };
  if (
    goal &&
    (pending || status === "paused" || status === "active") &&
    continueLead.test(value) &&
    !mergeIntent(value)
  )
    return {
      ...base,
      merging: false,
      ignored: false,
      redirected: false,
      operation: "continue",
      goal,
    };
  if (goal && explicitStack.test(value))
    return {
      ...base,
      merging: false,
      ignored: false,
      redirected: true,
      operation: "stack",
      goal: text,
    };
  if (goal && explicitMerge.test(value))
    return {
      ...base,
      merging: true,
      ignored: false,
      redirected: false,
      operation: "modify",
      goal: mergeGoal(goal, text),
    };
  // An explicit "算了 / 不做了" cancels the paused work instead of becoming a
  // task whose objective is the phrase itself.
  if (
    goal &&
    abandonPrefix.test(cleanUtterance(text)) &&
    !interaction.taskIntent(text)
  )
    return {
      ...base,
      operation: "cancel",
      merging: false,
      redirected: false,
    };
  if (base.merging) return { ...base, operation: "modify" };
  const conversational =
    !resume &&
    !question &&
    !base.ignored &&
    conversationLike(text) &&
    !contradicts(goal, text);
  if (conversational && !windows) return { ...base, operation: "conversation" };
  // Explicit "merge" / "stack" wording is the only path that keeps old work.
  // A separate actionable request replaces the paused goal silently.
  return { ...base, operation: "new" };
}

function mergeIntent(text) {
  return /(?:合并(?:进|到)?(?:原|旧|当前)?任务|加到原任务|合在一起|修改原任务|在原任务上|merge\s+(?:it\s+)?(?:into|with)\s+(?:the\s+)?(?:old|current)\s+task|先做新任务|先执行新任务|先做这个再回原任务|做完再回原任务|stack\s+(?:the\s+)?new\s+task)/iu.test(
    String(text || ""),
  );
}

// A predicate is any wording that asks for an action, a key press or a
// read-only answer. It separates an object fragment ("把第一个回答", "把")
// from a complete instruction ("把第一个回答点开", "按 Tab").
const predicate =
  /(?:打开|開啟|开启|启动|啟動|关闭|關閉|关掉|點擊|点击|双击|点开|点一下|按|敲|搜索|查找|查查|查看|查|下单|支付|付款|转账|点赞|收藏|关注|评论|回复|截图|录屏|輸入|输入|发送|發送|发给|分享|转发|复制|複製|剪切|粘贴|切換|切换|切到|选择|選擇|选中|滾動|滚动|拖动|拖|刷新|播放|暂停|暫停|停止|静音|翻譯|翻译|朗读|读出来|换|換|改|加|删|刪|去掉|保存|下载|上传|截图|返回|回去|回来|进入|進入|退出|整理|合并|处理|完成|准备|弄|放|写|画|绘制|读|听|说|问|找|搜|发|收|买|卖|转|付|拉|调|点|开|关|播|停|选|进|退|翻|滑|滚|填|剪|截|录|存|移|设|装|登|取消|确认|提交|浏览|查询|放大|缩小|\bopen\b|\bclose\b|\bclick\b|\bpress\b|\btype\b|\bsearch\b|\bfind\b|\bsend\b|\bshare\b|\bcopy\b|\bpaste\b|\bswitch\b|\bscroll\b|\bplay\b|\bpause\b|\bstop\b|\brefresh\b|\breload\b)/iu;
const danglingEnd =
  /(?:然后|而且|并且|还有|另外|以及|或者|但是|不过|把|将|給|给|在|到|就是|比如|例如)$/u;
// A connector followed only by a subject/measure word is still an unfinished
// clause, even if an earlier clause contained an action or a question.
const danglingClause =
  /(?:然后|而且|并且|但是|不过|另外|还有)[，,\s]*(?:我(?:们)?|你(?:们)?|他(?:们)?|她(?:们)?|咱们)(?:先|再|想|要|来|是|的|(?:[一两二三四五六七八九十]|\d+)(?:只|个|条|张|次|件|位|项)?)?$/u;
const transitiveEnd =
  /(?:发给|发送给|分享给|转发给|转给|复制到|粘贴到|切换到|切到|打开|关闭|搜索|查找|输入|播放|暂停|刷新)$/u;
const objectPrefix = /^(?:请|請|麻烦|幫我|帮我|把|将|給|给|跟|和|对|向)/u;
const objectMarker = /^(?:把|将|給|给|跟|和|对|向)/u;
const pressPredicate = /^(?:按|按下|敲|press)\s+\S+/iu;

function hasPredicate(text) {
  const value = cleanUtterance(text);
  return (
    interaction.actionRequest(value) ||
    interaction.readOnly(value) ||
    pressPredicate.test(value) ||
    // Annotation verbs complete a clause just like click/type. This is only
    // an endpoint completeness hint: target/source/intent still go to the
    // model, never directly to a drawing or input tool.
    /(?:圈|框|标注|标记|定位)/u.test(value) ||
    predicate.test(value)
  );
}

// True when the utterance sets up an object or stops mid-phrase and cannot
// stand alone as a command.
function incomplete(text) {
  const value = cleanUtterance(text);
  if (!value) return true;
  if (
    interaction.filler(value) ||
    interaction.smallTalk(value) ||
    interaction.resume(value)
  )
    return false;
  // Trailing connectors ("然后把") and a transitive verb still waiting for
  // its object ("把链接发给") end mid-phrase by construction.
  if (danglingEnd.test(value) || danglingClause.test(value)) return true;
  if (
    /^(?:(?:请|帮我|麻烦)\s*)*(?:圈出|框出|标出|标注|标记|定位)$/u.test(value)
  )
    return true;
  // Structural incompleteness, not an art/content shortcut. A destination
  // alone or a transitive clause ending in a measure word cannot authorize an
  // effect, even when a previous clause names a finished drawing.
  if (
    /^(?:(?:请|帮我|我想|然后)\s*)*(?:在)?(?:当前)?(?:屏幕|桌面)(?:上|上面)?$/u.test(
      value,
    )
  )
    return true;
  if (
    /(?:写|画|绘制|输入|发送|打开|选择|点开)(?:上|下|出)?\s*(?:一个|一段|一句|一行|几个|一些)$/u.test(
      value,
    )
  )
    return true;
  if (/\b(?:write|draw|type|send|open)\s+(?:a|an|the)$/iu.test(value))
    return true;
  if (/(?:我|我们|咱们)(?:想|要|是)$/u.test(value)) return true;
  if (objectPrefix.test(value) && transitiveEnd.test(value)) return true;
  if (objectMarker.test(value) && !hasPredicate(value) && value.length <= 10)
    return true;
  if (hasPredicate(value)) return false;
  // A one- or two-character Chinese particle ("把", "给") cannot stand alone;
  // short English words ("go") may still be valid commands.
  return value.length <= 2 && /\p{Script=Han}/u.test(value);
}

function joinSpoken(a, b) {
  if (!a) return b;
  if (!b) return a;
  return /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b) ? a + " " + b : a + b;
}

function normalizeSpoken(text) {
  return String(text || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

function phoneticSyllables(text, romanize) {
  if (typeof romanize !== "function") return null;
  let raw;
  try {
    raw = romanize(text);
  } catch {
    return null;
  }
  if (!Array.isArray(raw)) return null;
  const out = raw
    .filter((part) => typeof part === "string" && /^[a-z]{1,12}$/i.test(part))
    .map((part) => part.toLowerCase())
    .slice(0, 48);
  return out.length ? out : null;
}

// Two ASR transcripts of one command differ by a homophone or a reordered
// syllable ("搜索何凯明" vs "搜索凯明和"). Compare the leading syllable and the
// bag of pinyin syllables so a restatement does not start a second task.
function sameSpokenIntent(a, b, romanize) {
  const x = normalizeSpoken(a);
  const y = normalizeSpoken(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const sx = phoneticSyllables(a, romanize);
  const sy = phoneticSyllables(b, romanize);
  if (!sx || !sy || sx[0] !== sy[0]) return false;
  const bag = (list) => {
    const counts = new Map();
    for (const item of list) counts.set(item, (counts.get(item) || 0) + 1);
    return counts;
  };
  const bx = bag(sx);
  const by = bag(sy);
  let common = 0;
  for (const [key, value] of bx) common += Math.min(value, by.get(key) || 0);
  const total = sx.length + sy.length;
  return total > 0 && (2 * common) / total >= 0.85;
}

// Voice-side gate: buffers incomplete phrases so a split utterance rejoins,
// and drops an immediate homophone restatement of the command just submitted.
class TurnGate {
  constructor({
    romanize = null,
    clock = () => performance.now(),
    bufferMs = 6000,
    dedupeMs = 12000,
  } = {}) {
    this.romanize = romanize;
    this.clock = clock;
    this.bufferMs = bufferMs;
    this.dedupeMs = dedupeMs;
    this.buffer = "";
    this.bufferedAt = 0;
    this.last = null;
  }
  remember(text) {
    this.last = { text, at: this.clock() };
  }
  accept(text) {
    const value = cleanUtterance(text);
    const now = this.clock();
    if (!value) return { submit: false, empty: true };
    if (this.buffer && now - this.bufferedAt > this.bufferMs) this.buffer = "";
    if (this.last && now - this.last.at > this.dedupeMs) this.last = null;
    if (this.last && sameSpokenIntent(value, this.last.text, this.romanize)) {
      const same = normalizeSpoken(value) === normalizeSpoken(this.last.text);
      if (!same || now - this.last.at < 2500)
        return { submit: false, duplicate: true, text: value };
    }
    if (this.buffer) {
      // A lone object marker ("把") followed by a fresh imperative is a new
      // command, not the continuation of a split sentence.
      const noise = this.buffer.length <= 2 && !objectMarker.test(this.buffer);
      const freshImperative =
        (this.buffer.length <= 2 &&
          objectMarker.test(this.buffer) &&
          hasPredicate(value) &&
          /^(?:打开|開啟|关闭|關閉|点|click|open|close|搜|查|切|换|播放|暂停)/iu.test(
            value,
          )) ||
        (noise && !incomplete(value) && hasPredicate(value));
      if (freshImperative) {
        this.buffer = "";
      } else {
        const combined = joinSpoken(this.buffer, value);
        if (!incomplete(combined)) {
          this.buffer = "";
          this.remember(combined);
          return { submit: true, text: combined, combined: true };
        }
        this.buffer = combined;
        this.bufferedAt = now;
        return { submit: false, buffered: true, text: combined };
      }
    }
    if (incomplete(value)) {
      this.buffer = value;
      this.bufferedAt = now;
      return { submit: false, buffered: true, text: value };
    }
    this.remember(value);
    return { submit: true, text: value };
  }
  reset() {
    this.buffer = "";
    this.bufferedAt = 0;
    this.last = null;
  }
}

// Text-only uses the same replacement/correction/stack policy as visual
// requests. A pending question is not a blanket permission to reinterpret any
// new instruction as its answer. Only a plain answer/choice refines that Goal;
// unrelated tasks replace it, conversation remains a separate aside.
function textGoalOperation(previous, text) {
  const planned = classifyInstruction({
    text,
    goal: previous?.objective,
    pending: ["active", "paused"].includes(previous?.status),
    status: previous?.status,
    endedAt: previous?.endedAt || 0,
    pausedAt: previous?.pausedAt || 0,
  });
  const value = cleanUtterance(text);
  const assent = /^(?:好|好的|可以|行|是|不是|不|不用|yes|no|ok|okay)$/iu.test(
    value,
  );
  if (
    previous?.pendingQuestion &&
    ["new", "ignore"].includes(planned.operation) &&
    value &&
    !danglingEnd.test(value) &&
    !danglingClause.test(value) &&
    !objectMarker.test(value) &&
    !/^(?:我|我们|咱们)(?:想|要|是)?$/u.test(value) &&
    (!interaction.filler(value) || assent) &&
    !standaloneRequest(text) &&
    !interaction.actionRequest(text) &&
    !interaction.taskIntent(text) &&
    !conversationLike(text)
  )
    return {
      ...planned,
      ignored: false,
      redirected: false,
      operation: "answer",
      goal: previous.objective,
    };
  return planned;
}

module.exports = {
  cleanUtterance,
  supplement,
  continuation,
  correction,
  contradicts,
  mergeGoal,
  redundant,
  nextGoal,
  classifyInstruction,
  textGoalOperation,
  questionClarification,
  incomplete,
  hasPredicate,
  joinSpoken,
  sameSpokenIntent,
  TurnGate,
};
