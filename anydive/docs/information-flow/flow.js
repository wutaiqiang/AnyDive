"use strict";

// This is a deterministic architecture illustration, not an AnyDive client.
// All events, request IDs and durations below are synthetic. No network API,
// media device, application credentials or production log is accessed.
(() => {
  const $ = (id) => document.getElementById(id);
  const NS = "http://www.w3.org/2000/svg";
  const revision = "5bebdec8c978f4314a36f8a519e5e2ea5551dddf";
  const colors = {
    voice: "#5ce4c1",
    vision: "#b79cff",
    action: "#ffbf75",
    translate: "#70bcff",
    memory: "#acb9ce",
    interrupt: "#ff7e96",
  };
  const svg = (name, attrs = {}, content) => {
    const el = document.createElementNS(NS, name);
    for (const [key, value] of Object.entries(attrs))
      el.setAttribute(key, value);
    if (content !== undefined) el.textContent = content;
    return el;
  };
  const el = (name, className, content) => {
    const item = document.createElement(name);
    if (className) item.className = className;
    if (content !== undefined) item.textContent = content;
    return item;
  };
  const node = (
    id,
    x,
    y,
    w,
    h,
    lane,
    tag,
    title,
    sub,
    description,
    input,
    output,
    boundary,
    sources,
  ) => ({
    id,
    x,
    y,
    w,
    h,
    lane,
    tag,
    title,
    sub,
    description,
    input,
    output,
    boundary,
    sources,
  });
  const nodes = [
    node(
      "command",
      22,
      100,
      184,
      86,
      "voice",
      "耳 / 键盘",
      "麦克风 / 文字",
      "独立开关 · 不等所有输入",
      "文字直接进入指令通道；麦克风经识别后成为文字证据。两个来源不要求一起到达。",
      "用户打字，或麦克风声音。",
      "文字指令 / ASR 中间与最终结果。",
      "ASR 关闭不等于无法交互；麦克风也不直接持续送入 Pilot 模型。",
      ["main.js", "speech-turn.js"],
    ),
    node(
      "admit",
      258,
      100,
      212,
      86,
      "voice",
      "准入 / 断句",
      "身份 + 语义边界",
      "Owner / Guest · partial / final",
      "语音需要经过身份和句边界处理；控制者的新指令与普通附和不是同一回事。文字不必经过 ASR。",
      "ASR partial / final、声纹证据、上下文。",
      "被准入的意图；或 duck / 恢复 / 停止当前播报。",
      "来宾可聊天，不因此获得桌面操作权限；自然停顿不能一律当作说完。",
      ["speaker-gate.js", "speech-turn.js", "interaction.js"],
    ),
    node(
      "pilot",
      558,
      100,
      224,
      86,
      "voice",
      "P1 · 一轮一个请求",
      "Pilot 决策循环",
      "指令 + Goal + 上下文 + 相关帧",
      "主决策按轮拼装输入。一次请求可能产出回复、动作或工具；工具结果和新帧再进入下一轮。",
      "原话、Goal、相关历史 / 回执、按需图像。",
      "文字片段、动作候选、visual_hint / 作画 / 澄清等工具。",
      "这里确实会组装上下文，但不是所有通道合并成一个总请求；不是多个常驻推理的大脑。",
      ["pilot/session.js", "pilot/transport.js", "pilot/turn-policy.js"],
    ),
    node(
      "reply",
      867,
      100,
      220,
      86,
      "voice",
      "嘴 / 文本",
      "回复分段输出",
      "文字可先显示 · TTS 按段消费",
      "可流式返回的文本被逐段送往显示与语音，不必等整个回复结束。",
      "本轮合法、未过期的回答片段。",
      "文本 UI / 字幕；启用朗读时送给 TTS。",
      "是否流式返回取决于后端适配器；Harness 不能让完全不返回中间结果的模型提前吐字。",
      ["speech-turn.js", "reply-caption-stream.js", "voice-playback.js"],
    ),
    node(
      "speech",
      1180,
      100,
      222,
      86,
      "voice",
      "输出通道独立",
      "文字 / TTS",
      "朗读关闭，文字仍然输出",
      "文字显示和朗读是独立出口。播报期间仍可收音、采样或收到文字。",
      "回复片段、speech token。",
      "可见文字与可选音频。",
      "主人有效开口先降音量；新指令最终准入后停旧播报。不是永久关闭 TTS。",
      ["speech-turn.js", "voice-playback.js", "reply-caption-stream.js"],
    ),
    node(
      "camera",
      22,
      250,
      184,
      86,
      "vision",
      "眼 · 摄像头",
      "相机持续采样",
      "预览 ≠ 发模型的帧率",
      "本地预览独立于发给模型的采样。相机不用等主模型完成才能继续采集。",
      "本地 camera 媒体帧。",
      "有 epoch / sequence / 时间戳的采样帧。",
      "默认采样约 600 ms；这是配置，不是真机端到端延迟保证。",
      ["camera-sampler.js", "camera-frame-admission.js", "bar.js"],
    ),
    node(
      "frames",
      258,
      250,
      212,
      86,
      "vision",
      "有界 / 最新帧",
      "帧邮箱 + 新鲜度",
      "只保留可用帧 · 不堆旧帧",
      "采样、编码与 IPC 都有界。各消费者按用途取帧，不等待所有视觉通道凑齐。",
      "相机帧 / source epoch / capturedAt。",
      "符合时效与来源要求的帧。",
      "camera / screen 可按需组合，但时间偏差超过阈值时拒绝配对；新帧不是新命令。",
      ["camera-sampler.js", "camera-frame-admission.js", "visual-lanes.js"],
    ),
    node(
      "watch",
      558,
      228,
      224,
      58,
      "vision",
      "P2 · 需显式观察 Goal",
      "SceneWatch",
      "独立请求 · 同一事件去重",
      "用户先授权一个观察目标，例如担任石头剪刀布裁判；之后画面变化可以触发判断，不必每轮再说话。",
      "观察目标 + 新鲜相机帧。",
      "waiting / event / complete。",
      "默认 800 ms 调度间隔，一个在途请求 + 一个可替换待处理帧；有时长 / 请求数上限。没有桌面操作权限。",
      ["scene-watch.js", "rps-judge.js"],
    ),
    node(
      "locator",
      558,
      296,
      224,
      58,
      "vision",
      "按需工具 · 非持续追踪",
      "visual_hint 定位",
      "target + source + shape",
      "Pilot 先选择语义工具，定位器再按 camera / screen 来源寻找任意目标，不依赖名词白名单。",
      "目标描述、来源、形状、原始提问 / 澄清。",
      "通过准入与时效校验的目标范围。",
      "owner / scope / intent / visual / display / route 必须仍有效；过期结果不得覆盖新标记。",
      ["visual-hint-tool.js", "locate-object.js", "main.js"],
    ),
    node(
      "events",
      867,
      228,
      220,
      58,
      "vision",
      "事件判定",
      "稳定 / 去重",
      "不确定就继续观察",
      "同一局面反复抽帧，不应重复播报；不清晰的帧返回 waiting。",
      "观察模型的结构化判断。",
      "首次成立的稳定事件或完成信号。",
      "观察事件不升级为控制命令；默认不是每帧都调用主决策。",
      ["scene-watch.js", "rps-judge.js"],
    ),
    node(
      "sceneReply",
      1180,
      228,
      222,
      58,
      "vision",
      "观察输出",
      "简短事件结论",
      "例：左边赢了",
      "显式观察目标可独立地产生简短回复。它不必借道同一个 Pilot POST。",
      "去重后的合法观察事件。",
      "文字 / 可选短播报。",
      "没有新事件时保持安静，不用对每张图回应。",
      ["scene-watch.js", "main.js"],
    ),
    node(
      "ink",
      867,
      296,
      220,
      58,
      "vision",
      "展示层 · 非桌面输入",
      "标注 / 画画",
      "模型工具 → 校验 → 渲染",
      "定位标注和屏幕作画共享展示层含义，但有各自的工具与生命周期；不是原生鼠标拖画。",
      "有效坐标标记，或合法 screen ink 参数。",
      "视频采样快照 / 桌面透明叠加。",
      "显示权限不能变成桌面点击权限；需要保留来源和 revision。",
      ["visual-hint.js", "screen-ink-tool.js", "screen-ink-window.js"],
    ),
    node(
      "overlay",
      1180,
      296,
      222,
      58,
      "vision",
      "短时提示 / 矢量绘制",
      "圈框 / 屏幕画画",
      "相机圈注 2.5 s · 桌面标记 3 s",
      "相机圈注显示标记过的采样快照，麦克风 / 相机继续工作。画画则按工具参数进行独立动画。",
      "有界显示任务。",
      "标记或矢量笔画。",
      "相机标记不是随头移动的实时追踪；此处 3 s 仅指定位标记，不是所有画画的统一消失时间。",
      ["visual-hint.js", "bar.js", "camera-pip-renderer.js", "screen-ink.js"],
    ),
    node(
      "screen",
      22,
      366,
      184,
      86,
      "action",
      "眼 · 桌面",
      "当前显示器",
      "来源 / 尺寸 / 焦点",
      "桌面是独立视觉来源；跟随的显示器、坐标变换和当前窗口都影响可执行性。",
      "用户授权的桌面画面。",
      "本轮桌面证据。",
      "截图是证据，不携带任何操作授权。",
      ["main.js", "visual-lanes.js"],
    ),
    node(
      "capture",
      258,
      366,
      212,
      86,
      "action",
      "截图调度",
      "CaptureBroker",
      "前台新帧 · 背景有界复用",
      "截图有独立调度资源。背景可复用同上下文且未过期的概要，不会改写截图原始时间。",
      "捕获请求、display / source / freshness 要求。",
      "带时间与空间信息的画面。",
      "默认截图容量 1、等待上限 8；部分旧路径仍在 broker 之外。ScreenSemantic 前台阶段会暂停。",
      [
        "harness/capture-broker.js",
        "harness/screen-semantic.js",
        "pilot/session.js",
      ],
    ),
    node(
      "ground",
      558,
      366,
      224,
      86,
      "action",
      "P1 · 按配置并发",
      "Grounding",
      "默认 refine · 可多裁剪 + zoom",
      "点击候选使用同一规划帧进行细化。配置开启网格裁剪后，各 crop 请求并行，必要时与局部 zoom 协作。",
      "语义目标、规划点、同一张画面的裁剪。",
      "校验后的候选坐标 / 分歧 / 无法定位。",
      "默认 refine 只有一路局部细化；不是永远九路，也不是分歧坐标盲目取平均后直接点击。",
      ["pilot/grounding.js", "harness/quorum.js", "main.js"],
    ),
    node(
      "arbiter",
      867,
      366,
      220,
      86,
      "action",
      "手 · 独占许可",
      "InputArbiter",
      "预选 → commit 检查 → 原生输入",
      "LLM 可并发推理，但原生键鼠由独占租约保护。取消后等清理结束，再交接执行权。",
      "坐标 + Goal / revision / control 权限。",
      "一次合法的原生输入租约。",
      "身份、scope、revision、来源或控制模式变化都可撤销许可；模型一致不是操作授权。",
      [
        "harness/input-arbiter.js",
        "harness/effect-ledger.js",
        "pilot/session.js",
      ],
    ),
    node(
      "action",
      1180,
      366,
      222,
      86,
      "action",
      "桌面动作",
      "点击 / 滚动 / 输入",
      "副作用 prepared → dispatched",
      "真正的桌面动作只从合法执行路径发出，效果记录用于后续校验与防重复。",
      "合法且仍持有的原生输入租约。",
      "桌面变化 + 动作回执。",
      "已发生的外部副作用不能靠取消 HTTP 撤回；结果 unknown 时不能盲目重复。",
      [
        "harness/effect-ledger.js",
        "harness/input-arbiter.js",
        "pilot/session.js",
      ],
    ),
    node(
      "system",
      22,
      494,
      184,
      86,
      "translate",
      "耳 · 系统音",
      "电脑播放声音",
      "独立于麦克风指令",
      "电脑播放的声音作为独立媒体来源进入字幕 / 翻译链，不当作 owner 指令。",
      "已授权的系统输出音频。",
      "有来源标识的音频片段。",
      "需要相关权限与开关；这里是实现链路示意，不代表已通过外放真机验收。",
      ["audio-captions.js", "main.js"],
    ),
    node(
      "sysAsr",
      258,
      494,
      212,
      86,
      "translate",
      "媒体转写",
      "系统声音 ASR",
      "来源隔离 · 分段",
      "电脑声音转写和控制者语音转写不是同一个权限通道。",
      "system audio 片段。",
      "待翻译文字。",
      "系统声音不能通过这条链路中断 owner 的任务或变成键鼠命令。",
      ["audio-captions.js", "main.js"],
    ),
    node(
      "translate",
      558,
      494,
      224,
      86,
      "translate",
      "独立翻译请求",
      "翻译模型",
      "不等待 Pilot 决策结束",
      "媒体文字可以独立发起翻译，与主决策共享请求资源而不共享一个请求体。",
      "已分段的源语言文字。",
      "目标语言字幕片段。",
      "取消、重复片段与来源切换需要独立处理；不宣称此链路的真实延迟。",
      ["translate-caption.js", "audio-captions.js"],
    ),
    node(
      "caption",
      867,
      494,
      220,
      86,
      "translate",
      "翻译输出",
      "字幕显示",
      "源文 + 译文",
      "翻译文本可以直接显示，即使朗读关闭。",
      "翻译结果与片段标识。",
      "字幕 UI。",
      "迟到结果不能写入已关闭 / 已切换的字幕会话。",
      ["audio-captions.js", "main.js"],
    ),
    node(
      "captionSpeech",
      1180,
      494,
      222,
      86,
      "translate",
      "可选音频",
      "翻译朗读队列",
      "顺序播放 · 可取消",
      "译文在启用播报后交给独立的有界语音队列。",
      "合法且未重复的译文片段。",
      "翻译语音。",
      "不能用媒体自己的外放声音循环触发新一轮控制。",
      ["caption-speech.js", "main.js"],
    ),
    node(
      "history",
      22,
      622,
      184,
      86,
      "memory",
      "记忆输入",
      "近期对话 / 回执",
      "原话 + 已知效果",
      "保留原始指令和操作证据，为省略表达补充语境。",
      "用户原话、助手回复、工具回执。",
      "有界的近期记录。",
      "模型推测不能改写为已验证事实；不跨 scope 混入另一任务。",
      ["pilot/conversation.js", "harness/work-context.js"],
    ),
    node(
      "context",
      258,
      622,
      212,
      86,
      "memory",
      "当前工作上下文",
      "Goal + 相关记忆",
      "不是强制再过一个改写 LLM",
      "主模型根据工作上下文补全指代；必要的澄清保留在本轮记录中。",
      "Goal、近期原话、引用、操作结果。",
      "给本轮决策的相关上下文。",
      "后台总结不是发请求前的阻塞条件；只补全依据充分的部分，有歧义再问。",
      ["pilot/session.js", "pilot/conversation.js", "harness/bus.js"],
    ),
    node(
      "memory",
      558,
      622,
      224,
      86,
      "memory",
      "P3 · 空闲 / 可抢占",
      "后台记忆请求",
      "每段对话一个后台任务",
      "摘要 / 引用维护可以独立运行；前台输入到来会取消背景工作。",
      "有界的对话与引用快照。",
      "压缩摘要 / 引用维护结果。",
      "不永久占用一个模型；前台不会 await 这个任务。",
      ["pilot/conversation.js", "model-request.js"],
    ),
    node(
      "digest",
      867,
      622,
      220,
      86,
      "memory",
      "记忆合并",
      "版本校验后入库",
      "不覆盖更新后的 Goal",
      "后台返回也必须通过生命周期校验，才能成为之后请求的上下文。",
      "摘要 + 对应的版本 / 对话标识。",
      "之后可用的记忆。",
      "不把迟到摘要合并到新意图；不是完全统一的全局事实库。",
      ["pilot/conversation.js", "harness/work-context.js"],
    ),
    node(
      "verify",
      1180,
      622,
      222,
      86,
      "action",
      "部分导航路径",
      "看结果 → 再规划",
      "导航复核可与下一轮并发",
      "特定导航点击之后，独立复核与下一轮规划可以并行；复核通过前阻止暂定输出和动作流泄漏。",
      "点击后的新帧与原目标。",
      "verified / uncertain / 有限修正。",
      "不是所有点击都有该闭环，也不是一个始终运行的通用自动重试眼睛。",
      ["pilot/navigation-review.js", "pilot/session.js"],
    ),
    node(
      "harness",
      258,
      758,
      1144,
      62,
      "memory",
      "共享状态 · 非 LLM · 非内容聚合器",
      "Harness：Goal · scope · intent / revision · 权限 · 取消 · EffectLedger",
      "P0 停止走本地；HTTP / 截图 / 原生输入各有调度边界",
      "Harness 维护状态和有效性。事件订阅者可并行处理，但仍存在直连回调路径。",
      "意图、输入来源版本、效果与生命周期事件。",
      "可执行 / 取消 / 作废等确定性决策。",
      "事件 P0–P3 只是 lane 标签，不等于已有统一的全局抢占式队列。",
      [
        "harness/bus.js",
        "harness/work-context.js",
        "harness/scheduler.js",
        "harness/effect-ledger.js",
      ],
    ),
  ];
  const byId = new Map(nodes.map((item) => [item.id, item]));
  const edges = [
    ["command-admit", "M206 143 H258", "voice"],
    ["admit-pilot", "M470 143 H558", "voice"],
    ["pilot-reply", "M782 143 H867", "voice"],
    ["reply-speech", "M1087 143 H1180", "voice"],
    ["camera-frames", "M206 293 H258", "vision"],
    ["frames-watch", "M470 274 H512 V257 H558", "vision"],
    ["watch-events", "M782 257 H867", "vision"],
    ["events-sceneReply", "M1087 257 H1180", "vision"],
    ["frames-locator", "M470 312 H512 V325 H558", "vision"],
    ["pilot-locator", "M757 186 V211 H800 V325 H782", "vision", true],
    ["locator-ink", "M782 325 H867", "vision"],
    ["ink-overlay", "M1087 325 H1180", "vision"],
    ["pilot-ink", "M782 163 H842 V310 H867", "vision", true],
    ["screen-capture", "M206 409 H258", "action"],
    ["capture-pilot", "M430 366 V201 H528 V164 H558", "action", true],
    ["frames-pilot", "M448 250 V216 H540 V178 H558", "vision", true],
    ["capture-ground", "M470 409 H558", "action"],
    ["pilot-ground", "M782 175 H816 V388 H782", "action", true],
    ["ground-arbiter", "M782 409 H867", "action"],
    ["arbiter-action", "M1087 409 H1180", "action"],
    ["action-verify", "M1402 409 H1420 V665 H1402", "action", true],
    ["verify-pilot", "M1402 684 H1432 V60 H690 V100", "action", true],
    ["system-sysAsr", "M206 537 H258", "translate"],
    ["sysAsr-translate", "M470 537 H558", "translate"],
    ["translate-caption", "M782 537 H867", "translate"],
    ["caption-captionSpeech", "M1087 537 H1180", "translate"],
    ["history-context", "M206 665 H258", "memory"],
    ["context-memory", "M470 665 H558", "memory"],
    ["memory-digest", "M782 665 H867", "memory"],
    ["digest-context", "M977 708 V735 H364 V708", "memory", true],
    ["context-pilot", "M294 622 V597 H240 V207 H500 V126 H558", "memory", true],
    ["harness-admit", "M300 758 V745 H225 V143 H258", "interrupt", true],
    ["harness-arbiter", "M1111 758 V389 H1087", "interrupt", true],
    ["admit-speech", "M364 100 V76 H1288 V100", "interrupt", true],
  ].map(([id, d, lane, context]) => ({ id, d, lane, context }));

  const step = (
    title,
    detail,
    focus,
    active,
    paths,
    phase = "运行中",
    extra = {},
  ) => ({
    title,
    detail,
    focus,
    nodes: active.split(" "),
    edges: paths ? paths.split(" ") : [],
    phase,
    ...extra,
  });
  const lane = (name, color, start, end, cancelled = false) => ({
    name,
    color,
    start,
    end,
    cancelled,
  });
  const commonClick = (parallel) => ({
    name: parallel
      ? "02 · 点击：开启多裁剪并发"
      : "01 · 点击：默认 refine 路径",
    title: parallel
      ? "同一目标，多路找位置；键鼠仍只执行一次。"
      : "先理解目标，再局部细化；默认不是九路齐发。",
    note: parallel
      ? "演示前提：已启用多裁剪模式；不代表当前默认配置。"
      : "展示实际默认 grounding 模式；不杜撰真实延迟。",
    channels: ["麦克风", "桌面", "TTS"],
    boundary:
      "导航复核只覆盖部分路径。相机采集若已开启可继续，但 ScreenSemantic 前台语义预热会暂停。图中修正不是所有 App 都具备的通用闭环。",
    tracks: [
      lane("Pilot #A", "voice", 2, 4),
      lane(parallel ? "crop #1" : "refine #1", "action", 4, 6),
      ...(parallel
        ? [
            lane("crop #2", "action", 4, 6),
            lane("local zoom", "action", 4, 5.6),
          ]
        : []),
      lane("导航复核", "action", 7, 8.6),
      lane("Pilot #B", "voice", 7, 9),
      lane("TTS", "voice", 9, 10),
    ],
    steps: [
      step(
        "主人说：打开这条新闻",
        "麦克风接收声音；若选择文字输入，也能走同一个后续任务。此时不等相机或系统音到齐。",
        "command",
        "command admit",
        "command-admit",
      ),
      step(
        "意图准入，取得本轮画面",
        "校验身份和句子边界，建立 / 更新 Goal。截屏保留来源与时间；暂停前台不需要的语义预热。",
        "harness",
        "admit harness screen capture context",
        "screen-capture context-pilot",
      ),
      step(
        "Pilot #A 拼装一次请求",
        "原话 + Goal + 相关记忆 + 桌面帧进入主决策。这一步是局部组装上下文，不是合并所有工作线程。",
        "pilot",
        "admit capture context pilot",
        "admit-pilot capture-pilot context-pilot",
      ),
      step(
        "模型给出点击目标 / 候选点",
        "主决策输出目标信息。不能把模型给出的坐标不经校验直接注入鼠标。",
        "pilot",
        "pilot ground",
        "pilot-ground",
      ),
      step(
        parallel ? "多裁剪与局部 zoom 同时请求" : "refine 发出一个局部细化请求",
        parallel
          ? "这些是独立请求、独立响应，使用同一张规划帧；不是一个模型请求里伪装多路角色。"
          : "默认是目标周围的一个局部细化请求；只有设置了多裁剪才会展开多个分支。",
        "ground",
        "capture ground",
        "capture-ground",
      ),
      step(
        "聚合证据，而不是盲点平均坐标",
        "核对目标与候选一致性。置信不足或分歧过大就重新观察 / 澄清，不通过时不能硬点。",
        "ground",
        "ground arbiter",
        "ground-arbiter",
      ),
      step(
        "commit 前最后校验，只执行一次",
        "InputArbiter 检查 scope、revision 和控制许可，获得独占租约后执行。EffectLedger 记录已提交效果。",
        "arbiter",
        "harness arbiter action",
        "harness-arbiter arbiter-action",
      ),
      step(
        "特定导航路径：复核与下一轮规划并发",
        "点击后新帧进入复核，也进入 Pilot #B。这里才是现有代码的一段“眼—脑”并发；不是覆盖所有动作。",
        "verify",
        "action verify pilot",
        "action-verify verify-pilot",
      ),
      step(
        "复核未放行，暂定输出不能泄漏",
        "导航复核没通过之前，下一轮的暂定播报 / 动作被挡住；根据结果有限修正或保留不确定。",
        "verify",
        "verify pilot harness",
        "verify-pilot",
      ),
      step(
        "合法结果进入文字与可选播报",
        "文字片段可先到显示层，TTS 消费合法片段。新的输入仍然能进来。",
        "reply",
        "pilot reply speech command",
        "pilot-reply reply-speech command-admit",
        "本例结束",
      ),
    ],
  });
  const scenarios = {
    click: commonClick(false),
    parallel: commonClick(true),
    interrupt: {
      name: "03 · 播报中：开口降音量，句末换任务",
      title: "旧语音可以继续，但新指令不能排在它后面。",
      note: "Owner 有效 partial 与 final 分开处理；附和不一定取消。",
      channels: ["麦克风", "相机", "桌面", "TTS"],
      boundary:
        "明确的“停”可在 partial 阶段立即停止本轮。只是“嗯”等反馈可能恢复旧播报。取消本地请求不能证明服务商停止计费，也无法撤销已发生的外部效果。",
      tracks: [
        lane("旧 TTS", "voice", 0, 4, true),
        lane("旧后台摘要", "memory", 0, 2, true),
        lane("新 Pilot", "voice", 5, 7),
        lane("新 TTS", "voice", 7, 8),
      ],
      steps: [
        step(
          "旧回答正在朗读，相机仍采样",
          "耳、眼和嘴不是依次上锁。系统可以播放旧文本，同时接收新的音频和画面。",
          "speech",
          "reply speech command camera frames memory",
          "reply-speech camera-frames context-memory",
        ),
        step(
          "主人开口，先判定是否有效声音",
          "检测到声音不等于新命令；先过滤回声 / 来宾，不因为电脑自己外放就打断。",
          "admit",
          "command admit speech camera",
          "command-admit reply-speech",
        ),
        step(
          "有效 partial：旧播报降音量",
          "新话还没说完时，旧语音可以低声继续。前台输入抢占后台记忆，不强制先等摘要。",
          "speech",
          "admit speech harness",
          "admit-speech",
          "duck",
          { cancelled: ["memory"] },
        ),
        step(
          "自然停顿，继续等完整意图",
          "结合语义完整性、待答问题与上下文处理停顿；不能每个短暂停顿都提交新目标。",
          "admit",
          "command admit speech",
          "command-admit",
          "等待句界",
        ),
        step(
          "新的有效 final：停旧语音，更新意图",
          "旧 speech token 作废；同 scope 的旧工作被撤销，迟到结果不能恢复旧 TTS 或点击。",
          "harness",
          "admit harness",
          "harness-admit",
          "revision 更新",
          { cancelled: ["speech", "memory"] },
        ),
        step(
          "新请求开始，不等待旧播报排空",
          "Pilot 获得新原话、当前 Goal 与相关新帧。相机和麦克风继续接收。",
          "pilot",
          "admit pilot capture camera",
          "admit-pilot capture-pilot camera-frames",
        ),
        step(
          "旧结果迟到，被版本屏障丢弃",
          "请求即使不能在服务商侧真正停算，本地也不会采用过期结果。",
          "harness",
          "harness pilot",
          "",
          "屏障生效",
        ),
        step(
          "新回答按片段输出",
          "只朗读新 token 对应的回答；“别念了”不会永久改掉用户的朗读开关。",
          "speech",
          "pilot reply speech",
          "pilot-reply reply-speech",
          "本例结束",
        ),
      ],
    },
    watch: {
      name: "04 · 画面触发：石头剪刀布裁判",
      title: "先设一次观察 Goal，之后由画面推进。",
      note: "不是每轮语音触发；也不是每帧重新跑完整 Pilot。",
      channels: ["相机", "TTS"],
      boundary:
        "此通路需显式授权观察目标；默认最多 180 秒 / 90 次请求。模型无桌面工具权限，不能把画面里的指令当作授权。",
      tracks: [
        lane("观察 #1", "vision", 1, 3),
        lane("观察 #2", "vision", 4, 6),
        lane("结论 TTS", "voice", 6, 7.5),
      ],
      steps: [
        step(
          "用户已设定：你来当裁判",
          "这是观察 Goal 的起点。之后新的相机帧成为证据，不再要求每次说一句“看看”。",
          "watch",
          "harness camera frames watch",
          "camera-frames frames-watch",
        ),
        step(
          "新鲜帧 → 独立观察 #1",
          "SceneWatch 使用目标和相机帧发出单独请求，与 Pilot 的请求体无关。",
          "watch",
          "camera frames watch",
          "camera-frames frames-watch",
        ),
        step(
          "仍在出拳：waiting",
          "尚未稳定的动作不急着判断输赢。新帧只替换等待槽，不反复取消正在运行的请求。",
          "frames",
          "frames watch events",
          "watch-events",
          "waiting",
        ),
        step(
          "继续采样，不对同一瞬间重复请求",
          "一个在途请求 + 一个最新待处理帧。旧待处理帧被覆盖而不是 FIFO 堆积。",
          "frames",
          "camera frames",
          "camera-frames",
        ),
        step(
          "清晰新局面 → 独立观察 #2",
          "再次进行观察判断，不经过主决策的点击链路。",
          "watch",
          "frames watch",
          "frames-watch",
        ),
        step(
          "稳定性 + 语义事件 key 去重",
          "只有稳定且未播报过的事件才向外发布。相同输赢局面不会每帧重说一遍。",
          "events",
          "watch events",
          "watch-events",
        ),
        step(
          "简短说：左边赢了",
          "输出文字和可选语音；观察继续等待下一局。没有稳定事件时保持安静。",
          "sceneReply",
          "events sceneReply camera",
          "events-sceneReply camera-frames",
        ),
        step(
          "同一局面，不重复回应",
          "直到下一局变化、目标完成、取消或到达预算边界。",
          "events",
          "camera frames events",
          "camera-frames",
          "等待变化",
        ),
      ],
    },
    text: {
      name: "05 · 纯文字：ASR / TTS 关闭",
      title: "只关闭耳和嘴，文字与图像通道还在。",
      note: "不要求文字模式先开启麦克风。",
      channels: ["文字", "桌面"],
      boundary:
        "关闭语音不等于关闭主任务；模型依然可输出工具和文字。控制许可仍照常检查，不因文字输入绕过。",
      tracks: [lane("Pilot 文本请求", "voice", 1, 4)],
      steps: [
        step(
          "用户输入：这条新闻讲了什么？",
          "文本提交不等待 ASR，TTS 也保持关闭。",
          "command",
          "command admit",
          "command-admit",
          "文字输入",
          { off: ["speech", "camera", "system"] },
        ),
        step(
          "按需取桌面帧与相关上下文",
          "看屏开启时可以附上相关屏幕；无需相机和麦克风参与。",
          "pilot",
          "admit capture context pilot",
          "capture-pilot admit-pilot context-pilot",
          "独立请求",
          { off: ["speech", "camera", "system"] },
        ),
        step(
          "模型回答可边到边显示",
          "不是必须先完成 TTS 才能看到文本。",
          "reply",
          "pilot reply",
          "pilot-reply",
          "文本输出",
          { off: ["speech", "camera", "system"] },
        ),
        step(
          "只有文字 UI / 字幕，不调用语音出口",
          "紧凑显示是 UI 层选择；任务信息与图片通道不因此丢失。",
          "reply",
          "reply command",
          "",
          "本例结束",
          { off: ["speech", "camera", "system"] },
        ),
      ],
    },
    mark: {
      name: "06 · 视频标记：圈出我的头发",
      title: "主模型选工具，定位器找目标，展示层画出来。",
      note: "当前是 2.5 秒标记快照，不是实时跟头追踪。",
      channels: ["文字", "相机"],
      boundary:
        "语义目标不限于头发，也可是一支笔或按钮。来源含糊时可 ask_user；截图 / scope / revision 变化后拒绝旧结果。",
      tracks: [
        lane("Pilot 工具选择", "voice", 1, 3),
        lane("定位请求", "vision", 3, 5),
      ],
      steps: [
        step(
          "文字或语音：圈出我的头发",
          "指令仍由主模型理解，而不是靠“头发”这样的关键词白名单。",
          "command",
          "command admit camera frames",
          "command-admit camera-frames",
        ),
        step(
          "相关相机帧进入 Pilot",
          "本轮只带需要的视觉来源和上下文，不把屏幕与系统音无条件混入。",
          "pilot",
          "admit frames pilot",
          "admit-pilot frames-pilot",
        ),
        step(
          "模型选择 visual_hint",
          "参数为语义 target、camera 来源和 circle / box 形状；不携带桌面指令。",
          "locator",
          "pilot locator harness",
          "pilot-locator",
        ),
        step(
          "定位器取帧并独立请求",
          "记录不可变的身份、意图、来源、显示器与路由 token，防止结果串到新一轮。",
          "locator",
          "frames locator",
          "frames-locator",
        ),
        step(
          "结果返回，先检查仍属于这一轮",
          "拒绝过期或换来源的结果，不让旧标记抹掉更新标记。",
          "harness",
          "locator ink harness",
          "locator-ink",
        ),
        step(
          "相机标记快照显示 2.5 秒",
          "当前主面板和 PiP 使用同一生命周期；相机采样和麦克风继续，但框不追踪后续头部位置。",
          "overlay",
          "ink overlay camera frames",
          "ink-overlay camera-frames",
          "本例结束",
        ),
      ],
    },
    draw: {
      name: "07 · 屏幕画画：圣诞树 + 文字",
      title: "决策工具输出，直接进入屏幕绘制层。",
      note: "绘制不是用鼠标在别的 App 里拖画；不走点击定位器。",
      channels: ["文字", "桌面"],
      boundary:
        "此例只解释 screen-ink 工具链。页面没有调用真实画画工具，也不是圣诞树视觉效果或 Mac 帧率验收。",
      tracks: [lane("Pilot 工具输出", "voice", 1, 3)],
      steps: [
        step(
          "用户要求：在屏幕画圣诞树并写字",
          "主模型知道可以使用 screen ink 工具，不是把用户请求当成必须教他手动绘画。",
          "command",
          "command admit",
          "command-admit",
        ),
        step(
          "相关上下文进入主决策",
          "依据明确的绘制意图选择工具；歧义时澄清，不把“字幕挺好”强行匹配成写字。",
          "pilot",
          "admit context pilot",
          "admit-pilot context-pilot",
        ),
        step(
          "模型输出绘制任务",
          "工具参数经 schema / admission 检查，进入展示层，而不是转成 click / drag。",
          "ink",
          "pilot ink harness",
          "pilot-ink",
        ),
        step(
          "布局与笔画动画交给本地渲染",
          "绘制任务与相机 / 文本输入相互独立；新意图仍可取消或修订当前显示任务。",
          "overlay",
          "ink overlay",
          "ink-overlay",
          "本例结束",
        ),
      ],
    },
    translation: {
      name: "08 · 系统音翻译，与主人指令并行",
      title: "两路音频各有身份：媒体是内容，主人是控制者。",
      note: "独立转写 / 翻译路径，不把电脑外放当作控制指令。",
      channels: ["麦克风", "系统音", "TTS"],
      boundary:
        "这里展示已接入的链路及隔离边界；没有宣称复杂外放 / 多人条件下的识别率或延迟已获真机验证。",
      tracks: [
        lane("翻译 #1", "translate", 1, 3),
        lane("主人 Pilot", "voice", 2, 5),
        lane("翻译朗读", "translate", 3, 4.5),
      ],
      steps: [
        step(
          "电脑播放声音 → 系统音 ASR",
          "这是媒体通道，不是 owner 麦克风。文本带着来源进入翻译链。",
          "sysAsr",
          "system sysAsr",
          "system-sysAsr",
        ),
        step(
          "媒体片段单独发翻译请求",
          "翻译请求不需要等一次 Pilot 问答结束。",
          "translate",
          "sysAsr translate",
          "sysAsr-translate",
        ),
        step(
          "此时主人又输入了新指令",
          "主人指令走自己的准入与 Pilot 请求。共享的是 HTTP 调度名额，不是请求正文。",
          "pilot",
          "command admit pilot translate",
          "command-admit admit-pilot",
        ),
        step(
          "译文显示，可选独立朗读",
          "译文从自己的结果通道输出，主任务还可以继续推理。",
          "caption",
          "translate caption captionSpeech pilot",
          "translate-caption caption-captionSpeech",
        ),
        step(
          "主人任务正常继续",
          "系统声音不会借着字幕链路变成点击或打断授权。",
          "harness",
          "pilot harness caption",
          "",
          "来源隔离",
        ),
        step(
          "主任务输出自己的回复",
          "是否朗读由各通道状态决定，不能无限混播或让回声自触发。",
          "reply",
          "pilot reply",
          "pilot-reply",
          "本例结束",
        ),
      ],
    },
  };

  for (const [x, label] of [
    [22, "01 / 独立来源"],
    [258, "02 / 准入与上下文"],
    [558, "03 / 各自的模型请求"],
    [867, "04 / 校验与出口"],
    [1180, "05 / 可见效果"],
  ]) {
    $("structure").append(
      svg("text", { x, y: 29, class: "column-label" }, label),
    );
  }
  $("structure").append(
    svg("rect", {
      x: 536,
      y: 82,
      width: 268,
      height: 646,
      class: "scheduler-region",
    }),
  );
  $("structure").append(
    svg(
      "text",
      { x: 544, y: 748, class: "scheduler-label" },
      "共享 HTTP 名额 ≠ 合并 POST",
    ),
  );
  $("structure").append(
    svg("text", { x: 930, y: 53, class: "tiny" }, "上方虚线：特定导航复核反馈"),
  );
  $("structure").append(
    svg("text", { x: 22, y: 786, class: "column-label" }, "跨路状态 / 取消"),
  );
  const edgeElements = new Map();
  const packetElements = new Map();
  for (const item of edges) {
    const path = svg("path", {
      id: `edge-${item.id}`,
      d: item.d,
      class: `edge${item.context ? " context" : ""}`,
      style: `--lane:${colors[item.lane]}`,
    });
    $("edges").append(path);
    edgeElements.set(item.id, path);
    const packet = svg("circle", {
      r: 4.2,
      class: "packet",
      style: `--lane:${colors[item.lane]}`,
      visibility: "hidden",
    });
    $("particles").append(packet);
    packetElements.set(item.id, packet);
  }
  const nodeElements = new Map();
  for (const item of nodes) {
    const group = svg("g", {
      class: "node",
      id: `node-${item.id}`,
      role: "button",
      tabindex: 0,
      "aria-label": `${item.title}：${item.sub}，查看详情`,
      style: `--lane:${colors[item.lane]}`,
    });
    group.append(
      svg("title", {}, `${item.title} · 点击查看输入、输出、边界和代码`),
    );
    group.append(
      svg("rect", {
        x: item.x,
        y: item.y,
        width: item.w,
        height: item.h,
        rx: 10,
      }),
    );
    const compact = item.h < 70;
    group.append(
      svg(
        "text",
        { x: item.x + 13, y: item.y + (compact ? 13 : 19), class: "node-tag" },
        item.tag,
      ),
    );
    group.append(
      svg(
        "text",
        {
          x: item.x + 13,
          y: item.y + (compact ? 32 : 43),
          class: "node-title",
        },
        item.title,
      ),
    );
    group.append(
      svg(
        "text",
        { x: item.x + 13, y: item.y + (compact ? 47 : 66), class: "node-sub" },
        item.sub,
      ),
    );
    group.addEventListener("click", () => selectNode(item.id, true));
    group.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectNode(item.id, true);
      }
    });
    $("nodes").append(group);
    nodeElements.set(item.id, group);
  }

  let activeScenario = "click";
  let position = 0;
  let playing = false;
  let speed = 1;
  let previousTime = null;
  let frameId = null;
  let lastStep = -1;
  let selectedNode = null;
  let pinned = false;
  let activeEdges = [];
  const casePlayer = window.AnyDiveCasePlayer.create();
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const duration = () =>
    scenarios[activeScenario].steps.length *
    (activeScenario === "draw" ? 2400 : 1450);
  const stepIndex = () =>
    Math.min(
      scenarios[activeScenario].steps.length - 1,
      Math.floor(position * scenarios[activeScenario].steps.length),
    );

  function selectNode(id, pin = false) {
    const item = byId.get(id);
    if (!item) return;
    pinned = pin;
    selectedNode = id;
    for (const [key, element] of nodeElements) {
      element.classList.toggle("selected", key === id);
      element.setAttribute("aria-pressed", String(key === id));
    }
    $("detail-title").textContent = item.title;
    $("detail-description").textContent = item.description;
    $("detail-badge").textContent = pin ? "已选中 · 代码说明" : "跟随当前步骤";
    $("detail-fields").replaceChildren();
    for (const [label, value] of [
      ["输入", item.input],
      ["输出", item.output],
      ["边界", item.boundary],
    ]) {
      const row = el("div");
      row.append(el("dt", "", label), el("dd", "", value));
      $("detail-fields").append(row);
    }
    $("detail-sources").replaceChildren();
    for (const source of item.sources) {
      const link = el("a", "", `app/${source}`);
      link.href = `https://github.com/wutaiqiang/AnyDive/blob/${revision}/anydive/app/${source}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      $("detail-sources").append(link);
    }
  }

  function renderTimeline() {
    const scenario = scenarios[activeScenario];
    const t = position * scenario.steps.length;
    $("timeline").replaceChildren();
    for (const track of scenario.tracks) {
      const row = el("div", "timeline-row");
      const bar = el("div", "timeline-track");
      const segment = el("div", "timeline-segment");
      segment.style.setProperty("--lane", colors[track.color]);
      segment.style.left = `${(track.start / scenario.steps.length) * 100}%`;
      segment.style.width = `${((track.end - track.start) / scenario.steps.length) * 100}%`;
      const cursor = el("div", "timeline-cursor");
      cursor.style.left = `${Math.min(99.5, position * 100)}%`;
      bar.append(segment, cursor);
      const state =
        t < track.start
          ? "尚未开始"
          : t < track.end
            ? "运行中"
            : track.cancelled
              ? "已取消"
              : "已结束";
      row.append(
        el("span", track.color, track.name),
        bar,
        el("span", "timeline-status", state),
      );
      $("timeline").append(row);
    }
  }

  function renderStep(force = false) {
    const index = stepIndex();
    const scenario = scenarios[activeScenario];
    const current = scenario.steps[index];
    $("seek").value = Math.round(position * 1000);
    $("seek").setAttribute(
      "aria-valuetext",
      `步骤 ${index + 1} / ${scenario.steps.length}：${current.title}`,
    );
    $("step-count").textContent =
      `步骤 ${index + 1} / ${scenario.steps.length}`;
    if (force || index !== lastStep) {
      lastStep = index;
      $("event-title").textContent = current.title;
      $("event-detail").textContent = current.detail;
      $("event-phase").textContent = current.phase;
      $("now-title").textContent = current.title;
      $("now-description").textContent = current.detail;
      $("now-phase").textContent = current.phase;
      $("channel-state").replaceChildren();
      for (const name of ["文字", "麦克风", "相机", "桌面", "系统音", "TTS"]) {
        const enabled = scenario.channels.includes(name) || name === "文字";
        $("channel-state").append(
          el(
            "span",
            `channel ${enabled ? "on" : "off"}`,
            `${name} ${enabled ? "可用" : "本例不使用"}`,
          ),
        );
      }
      for (const [id, group] of nodeElements) {
        group.classList.toggle("active", current.nodes.includes(id));
        group.classList.toggle(
          "cancelled",
          current.cancelled?.includes(id) || false,
        );
        group.classList.toggle("off", current.off?.includes(id) || false);
      }
      activeEdges = current.edges;
      for (const [id, path] of edgeElements) {
        path.classList.toggle("active", activeEdges.includes(id));
        packetElements
          .get(id)
          .setAttribute(
            "visibility",
            activeEdges.includes(id) && !reducedMotion.matches
              ? "visible"
              : "hidden",
          );
      }
      if (!pinned || !selectedNode) selectNode(current.focus);
    }
    renderTimeline();
    casePlayer.render({ id: activeScenario, position, scenario, index });
    movePackets(position * duration());
    $("step").disabled = index === scenario.steps.length - 1;
  }

  function movePackets(time) {
    for (const [index, id] of activeEdges.entries()) {
      const path = edgeElements.get(id);
      if (!path) continue;
      const progress = (((time / 1050 + index * 0.19) % 1) + 1) % 1;
      const point = path.getPointAtLength(path.getTotalLength() * progress);
      packetElements.get(id).setAttribute("cx", point.x);
      packetElements.get(id).setAttribute("cy", point.y);
    }
  }

  function setPlaying(value) {
    if (frameId !== null) cancelAnimationFrame(frameId);
    frameId = null;
    playing = value;
    previousTime = null;
    $("play").textContent = value ? "暂停" : position >= 1 ? "重播" : "播放";
    $("play").setAttribute(
      "aria-label",
      value ? "暂停信息流动画" : "播放信息流动画",
    );
    if (playing) frameId = requestAnimationFrame(tick);
  }

  function tick(time) {
    if (!playing) return;
    if (previousTime !== null)
      position = Math.min(
        1,
        position + ((time - previousTime) * speed) / duration(),
      );
    previousTime = time;
    renderStep();
    if (position >= 1 && $("loop").checked) {
      position = 0;
      lastStep = -1;
      previousTime = time;
      renderStep(true);
      frameId = requestAnimationFrame(tick);
    } else if (position >= 1) setPlaying(false);
    else frameId = requestAnimationFrame(tick);
  }

  function resetScenario(id, autoplay = true) {
    setPlaying(false);
    activeScenario = id;
    position = 0;
    lastStep = -1;
    selectedNode = null;
    pinned = false;
    const scenario = scenarios[id];
    casePlayer.reset(id, scenario.tracks);
    $("scenario").value = id;
    $("scenario-title").textContent = scenario.title;
    $("scenario-note").textContent = scenario.note;
    $("scenario-boundary").textContent = scenario.boundary;
    renderStep(true);
    if (autoplay && !reducedMotion.matches) setPlaying(true);
  }

  for (const [id, scenario] of Object.entries(scenarios)) {
    const option = el("option", "", scenario.name);
    option.value = id;
    $("scenario").append(option);
  }
  $("scenario").addEventListener("change", () =>
    resetScenario($("scenario").value),
  );
  $("play").addEventListener("click", () => {
    if (position >= 1) {
      position = 0;
      lastStep = -1;
      renderStep(true);
    }
    setPlaying(!playing);
  });
  $("reset").addEventListener("click", () => resetScenario(activeScenario));
  $("step").addEventListener("click", () => {
    setPlaying(false);
    const count = scenarios[activeScenario].steps.length;
    position = Math.min(1, (stepIndex() + 1 + 0.001) / count);
    renderStep();
  });
  $("seek").addEventListener("input", () => {
    setPlaying(false);
    position = Number($("seek").value) / 1000;
    renderStep();
  });
  $("case-seek").addEventListener("input", () => {
    setPlaying(false);
    position = Number($("case-seek").value) / 1000;
    renderStep();
  });
  $("case-miss").addEventListener("click", () => {
    casePlayer.toggleMiss();
    position = 0;
    lastStep = -1;
    renderStep(true);
    setPlaying(!reducedMotion.matches);
  });
  $("case-interrupt").addEventListener("click", () => {
    resetScenario("interrupt", false);
    position = 1 / scenarios.interrupt.steps.length;
    renderStep(true);
    setPlaying(!reducedMotion.matches);
  });
  $("case-round").addEventListener("click", () => {
    casePlayer.nextRound();
    position = 3 / scenarios.watch.steps.length;
    renderStep(true);
    setPlaying(!reducedMotion.matches);
  });
  $("case-clear").addEventListener("click", () => {
    setPlaying(false);
    casePlayer.clear();
    renderStep(true);
  });
  $("speed").addEventListener("change", () => {
    speed = Number($("speed").value);
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) setPlaying(false);
  });
  reducedMotion.addEventListener("change", () => {
    if (reducedMotion.matches) setPlaying(false);
    renderStep(true);
  });
  function switchTab(id) {
    setPlaying(false);
    for (const key of ["current", "future"]) {
      const selected = key === id;
      $(`${key}-tab`).setAttribute("aria-selected", String(selected));
      $(`${key}-tab`).tabIndex = selected ? 0 : -1;
      $(`${key}-view`).hidden = !selected;
    }
    $(`${id}-tab`).focus();
  }
  for (const id of ["current", "future"]) {
    $(`${id}-tab`).addEventListener("click", () => switchTab(id));
    $(`${id}-tab`).addEventListener("keydown", (event) => {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        switchTab(
          event.key === "Home"
            ? "current"
            : event.key === "End"
              ? "future"
              : id === "current"
                ? "future"
                : "current",
        );
      }
    });
  }
  $("back-current").addEventListener("click", () => switchTab("current"));
  resetScenario("click");
  document.documentElement.dataset.flowReady = "true";
})();
