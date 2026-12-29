(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else {
    root.AnyDiveArchitecture = api;
    api.mount(root.document);
  }
})(globalThis, () => {
  "use strict";
  const version = "2026-12-29 · local-first";
  const nodes = [
    {
      id: "ear",
      title: "耳 · 麦克风 / 系统音",
      sub: "partial → final；系统音只读",
      x: 20,
      y: 40,
      w: 210,
      h: 88,
      color: "input",
      code: "app/native-dictation.js · app/harness/bus.js",
      input: "持续音频、说话人准入、源生命周期。",
      output: "带时间与来源的转写；主人新语音可触发 duck。",
      boundary:
        "系统音不是主人授权；partial 是暂定内容，不能逐字触发桌面动作。",
    },
    {
      id: "screen",
      title: "眼 · 桌面",
      sub: "采集持续，语义按变化触发",
      x: 20,
      y: 175,
      w: 210,
      h: 88,
      color: "evidence",
      code: "app/visual-lanes.js · app/pilot/capture.js",
      input: "当前显示器、软件、全景帧、采集时间。",
      output: "只读观测；动作后重新采集的 AFTER。",
      boundary: "复用观测有时效；旧摘要不能冒充动作后新证据。",
    },
    {
      id: "camera",
      title: "眼 · 摄像头",
      sub: "独立源；不随桌面任务停掉",
      x: 20,
      y: 310,
      w: 210,
      h: 88,
      color: "evidence",
      code: "app/visual-lanes.js · app/scene-watch.js",
      input: "摄像头帧、当前会话、有效场景订阅。",
      output: "只读语义或订阅事件，按作用域进入上下文。",
      boundary:
        "本轮新慢监督接在桌面执行链；不是已经重写视频自主交互或连续跟踪。",
    },
    {
      id: "text",
      title: "文字输入",
      sub: "ASR 关闭后仍可工作",
      x: 20,
      y: 445,
      w: 210,
      h: 88,
      color: "input",
      code: "app/pilot/session.js · app/harness/bus.js",
      input: "用户键入的新指令、纠正、回答。",
      output: "已准入的 Goal / revision 更新。",
      boundary: "新一轮不是简单堆到旧 prompt 尾部；过时任务与输出要失效。",
    },
    {
      id: "bus",
      title: "Harness · 共享状态",
      sub: "Goal / revision / 进度 / 取消",
      x: 295,
      y: 175,
      w: 235,
      h: 132,
      color: "bus",
      code: "app/harness/bus.js · app/pilot/session.js",
      input:
        "准入输入、适用的对话 / 工作记忆、带版本的新证据、执行与输出回执。",
      output: "给各次模型请求提供 scoped 上下文；合并有效进度与建议。",
      boundary:
        "总线是确定性的状态与调度代码，不是另一个 LLM；各路按需取上下文，不等齐所有源后才统一 POST。",
    },
    {
      id: "book",
      title: "Handbook / 经验候选",
      sub: "软件与焦点条件；不自动重放",
      x: 295,
      y: 455,
      w: 235,
      h: 118,
      color: "memory",
      code: "app/handbook/experience.js · app/handbook.js",
      input: "现有软件手册、快捷键；独立核验过的安全键盘方法。",
      output: "快慢两路都读取的适用建议。成功候选遇到矛盾降为待复核。",
      boundary:
        "知识问题改手册；已有知识没取到改检索。闭环/版本/证据问题改 Harness，不能藏进手册。新经验只在当前 Pilot 内存中，未自动写入正式手册。",
    },
    {
      id: "fast",
      title: "脑 · 快循环决策",
      sub: "明确下一步；不等慢路批准",
      x: 620,
      y: 50,
      w: 225,
      h: 112,
      color: "fast",
      code: "app/pilot/session.js · app/handbook/experience.js",
      input: "最新指令、当前帧、已确认进度、handbook、有效后台建议。",
      output: "一个小步 / 简短回复 / 必要澄清；保留用户选定的模型配置。",
      boundary:
        "提前规划不等于提前执行。依赖上一步结果的手与嘴仍须等独立证据。",
    },
    {
      id: "slow",
      title: "脑 · 慢循环推理",
      sub: "整任务 / 依赖 / 偏航分析",
      x: 620,
      y: 365,
      w: 225,
      h: 122,
      color: "slow",
      code: "app/pilot/response-loops.js · app/pilot/task-review.js · app/model-request.js",
      input: "完整目标、阶段证据与交付、同一份手册；purpose=supervision。",
      output: "taskContract.assessment；带证据版本的短建议，不输出执行命令。",
      boundary:
        "正常进度也触发；一在途 + 一最新待处理，普通发起间隔 ≥4s。支持时启用有限思考，未知模型不乱加参数。",
    },
    {
      id: "hand",
      title: "手 · 执行",
      sub: "当前输入许可 + 小步派发",
      x: 1050,
      y: 50,
      w: 235,
      h: 112,
      color: "fast",
      code: "app/pilot/execute.js · app/pilot/step-cycle.js",
      input: "当前 Goal 下获准的小步、焦点和定位证据。",
      output: "真实派发收据；未知结果不得直接重放。",
      boundary: "收据不是成功证明；快捷键与鼠标共用后续证据反馈。",
    },
    {
      id: "verify",
      title: "眼 · 动作微循环",
      sub: "完整 AFTER + 可选同帧局部",
      x: 1050,
      y: 270,
      w: 235,
      h: 124,
      color: "evidence",
      code: "app/pilot/action-attention.js · app/pilot/step-review.js",
      input: "预期结果、已派发步骤、BEFORE、新 AFTER、可选局部细节。",
      output: "verified / not-achieved / uncertain → 更新同一任务进度。",
      boundary:
        "先看全景；DETAIL 只验效。同帧有效范围可供独立定位局部先查，miss 立即扩展、慢请求 180ms 后并发扩展，共用 4.5s 硬截止。新页/源/帧不用旧窗口。",
    },
    {
      id: "mouth",
      title: "嘴 / 文字输出",
      sub: "独立交付；新意图取消旧播报",
      x: 1050,
      y: 500,
      w: 235,
      h: 108,
      color: "output",
      code: "app/pilot/session.js · app/harness/bus.js",
      input: "允许交付的短回复、文本 / TTS 开关、取消与 duck 信号。",
      output: "排队、播放、已交付或中断回执；文本渠道独立保留。",
      boundary:
        "queued / interrupted 不等于读完；正常回复不朗读内部‘尚未确认’提示。",
    },
  ];
  const edges = [
    ["ear-bus", "ear", "bus", "M230 84 C270 84 260 207 295 207", "input"],
    ["screen-bus", "screen", "bus", "M230 219 L295 235", "evidence"],
    [
      "camera-bus",
      "camera",
      "bus",
      "M230 354 C267 354 265 265 295 265",
      "evidence",
    ],
    ["text-bus", "text", "bus", "M230 489 C275 489 260 285 295 285", "input"],
    ["bus-fast", "bus", "fast", "M530 212 C580 212 570 106 620 106", "fast"],
    ["bus-slow", "bus", "slow", "M530 264 C585 264 570 411 620 411", "slow"],
    ["bus-book", "bus", "book", "M403 307 L403 455", "memory"],
    [
      "book-fast",
      "book",
      "fast",
      "M530 486 C595 486 575 142 620 142",
      "memory",
    ],
    [
      "book-slow",
      "book",
      "slow",
      "M530 533 C580 533 565 458 620 458",
      "memory",
    ],
    ["fast-hand", "fast", "hand", "M845 90 L1050 90", "fast"],
    ["hand-bus", "hand", "bus", "M1050 141 C895 207 740 235 530 235", "bus"],
    ["hand-verify", "hand", "verify", "M1167 162 L1167 270", "evidence"],
    [
      "screen-verify",
      "screen",
      "verify",
      "M230 244 C260 244 260 331 290 331 L975 331 L1050 331",
      "evidence",
    ],
    [
      "verify-bus",
      "verify",
      "bus",
      "M1050 365 C905 350 720 320 530 286",
      "evidence",
    ],
    ["slow-bus", "slow", "bus", "M620 453 C550 453 565 365 480 307", "slow"],
    [
      "fast-mouth",
      "fast",
      "mouth",
      "M845 141 C945 141 955 548 1050 548",
      "output",
    ],
    [
      "mouth-bus",
      "mouth",
      "bus",
      "M1050 578 C860 663 565 650 270 620 Q250 620 250 320 Q250 285 295 285",
      "output",
    ],
  ].map(([id, from, to, path, kind]) => ({ id, from, to, path, kind }));
  const loops = {
    fast: {
      title: "快循环 · 当前小步闭环",
      stages: ["共享状态", "快速决策", "执行 / 输出", "独立新证据", "更新进度"],
      note: "手后取新证据，确认后更新同一目标；下一步规划可与核验重叠，不等慢循环批准。",
      returnLabel: "↩ 同一 Goal · 下一小步",
      nodes: ["bus", "book", "fast", "hand", "screen", "verify", "mouth"],
      edges: [
        "bus-fast",
        "book-fast",
        "fast-hand",
        "hand-bus",
        "hand-verify",
        "screen-verify",
        "verify-bus",
        "fast-mouth",
        "mouth-bus",
      ],
      routes: {
        "bus-fast": [0, 1],
        "fast-hand": [1, 2],
        "fast-mouth": [1, 2],
        "hand-verify": [2, 3],
        "screen-verify": [2, 3],
        "verify-bus": [3, 4, 0],
        "mouth-bus": [2, 3, 4, 0],
      },
    },
    slow: {
      title: "慢循环 · 整任务思考闭环",
      stages: ["目标 / 进度", "较深推理", "版本校验", "短建议", "回填 / 取用"],
      note: "读取目标与进度 → 异步推理 → 有效建议回填 → 快路取用 → 新证据再反馈；不直接操控手。",
      returnLabel: "↩ 新进度触发后续监督 · 不是定时空转",
      nodes: ["bus", "book", "slow", "fast", "verify", "mouth"],
      edges: [
        "bus-slow",
        "book-slow",
        "slow-bus",
        "bus-fast",
        "verify-bus",
        "mouth-bus",
      ],
      routes: {
        "bus-slow": [0, 1],
        "slow-bus": [1, 2, 3, 4],
        "verify-bus": [4, 0],
        "mouth-bus": [4, 0],
      },
    },
  };
  const event = (at, title, links, patch = {}, extra = {}) => ({
    at,
    title,
    links,
    patch,
    ...extra,
  });
  const begin = (id, lane, input) => ({ id, lane, input });
  const end = (id, state, output) => ({ id, state, output });
  const scenarios = {
    parallel: {
      title: "正常推进：快路与慢推理同时工作",
      duration: 11000,
      note: "示意从已有两项核验进度开始；慢路因此在正常工作中启动。黄色推理未返回时，快路仍能派发、核验和交付。",
      events: [
        event(
          0,
          "演示起点：已有两步核验，继续选择范围并读结果",
          ["text-bus", "screen-bus", "camera-bus", "bus-book"],
          {
            progress: 2,
            frame: 20,
            goal: "active",
            text: "已准入",
            camera: "独立待命",
            book: "此前键盘方法：candidate",
          },
          {
            payload: {
              source: "合成机制示意",
              goal: "选择范围并读结果",
              progressVersion: 2,
              note: "不是在声称真实用户做过这些步骤",
            },
          },
        ),
        event(
          500,
          "当前决策读取全景与手册",
          ["bus-fast", "book-fast"],
          { fast: "规划下一小步" },
          {
            start: [
              begin("F1", "fast", {
                latestFrame: 20,
                progress: 2,
                handbook: "当前软件的查找范围选项",
              }),
            ],
          },
        ),
        event(
          700,
          "整任务监督并行开始，不挡住 F1",
          ["bus-slow", "book-slow"],
          { slow: "分析完整目标与依赖" },
          {
            start: [
              begin("S1", "slow", {
                profile: "deliberate",
                snapshotProgress: 2,
                role: "advisory-only",
              }),
            ],
          },
        ),
        event(
          1400,
          "F1 返回小步；定位与权限仍在执行链内",
          ["fast-hand"],
          { fast: "下一步已备好" },
          {
            finish: [
              end("F1", "completed", {
                action: "选择已定位的范围选项",
                expectation: "该选项显示已选中",
              }),
            ],
          },
        ),
        event(
          1700,
          "手派发点击；收据不是成功，建立本步骤注意力",
          ["hand-bus", "hand-verify"],
          { hand: "已派发，待证据", verify: "arm：目标周边窗口", step: 3 },
        ),
        event(
          2200,
          "新 AFTER 到达：全景与同帧局部一起送独立眼",
          ["screen-verify"],
          { frame: 21, verify: "全景 + DETAIL 核验" },
          {
            start: [
              begin("E1", "verify", {
                stepId: 3,
                afterFrame: 21,
                images: ["BEFORE", "完整 AFTER", "同帧 DETAIL"],
                coordinates: "仍是全屏 normalized_1000",
              }),
            ],
          },
        ),
        event(
          2300,
          "下一步规划 F2 与 E1 重叠；依赖输出尚不放行",
          ["bus-fast"],
          { fast: "先准备下一步，等 E1" },
          {
            start: [
              begin("F2", "fast", {
                goal: "读取匹配结果",
                priorStep: "pending",
              }),
            ],
          },
        ),
        event(
          3200,
          "F2 已返回，但依赖草稿仍等待独立眼",
          [],
          { fast: "草稿就绪 · 依赖被挡住" },
          {
            finish: [
              end("F2", "completed", {
                replyDraft: "匹配结果摘要",
                release: "blocked-until-E1",
              }),
            ],
          },
        ),
        event(
          3700,
          "E1 确认选中 → 更新进度 → 注意力回全景",
          ["verify-bus"],
          { verify: "verified · zoom out", progress: 3, hand: "当前步完成" },
          {
            finish: [
              end("E1", "completed", {
                outcome: "verified",
                evidence: "新 AFTER 显示选项已选中",
              }),
            ],
          },
        ),
        event(4100, "依赖解除，短回复进入文字 / TTS 输出", ["fast-mouth"], {
          mouth: "播放中，未记已交付",
          fast: "依赖输出已放行",
        }),
        event(
          6400,
          "S1 返回时，快路已推进；建议保留原证据版本",
          ["slow-bus"],
          { slow: "短建议已回填，不直接执行" },
          {
            finish: [
              end("S1", "completed", {
                referenceOnly: true,
                snapshotProgress: 2,
                currentProgress: 3,
                remaining: ["结合最新进度检查内容是否交付完整"],
              }),
            ],
          },
        ),
        event(8000, "嘴交付完成，才更新输出进度", ["mouth-bus"], {
          mouth: "delivered",
          delivered: 1,
        }),
        event(
          8400,
          "完成前独立检查整个目标，而非只看最后一次点击",
          ["screen-verify"],
          { verify: "整任务验收" },
          {
            start: [
              begin("E2", "verify", {
                kind: "finish",
                progress: 3,
                delivered: 1,
              }),
            ],
          },
        ),
        event(
          9600,
          "完整目标确认后结束；慢建议本身不能结算",
          ["verify-bus"],
          { verify: "完整目标已核对", goal: "completed" },
          {
            finish: [
              end("E2", "completed", { outcome: "complete", remaining: [] }),
            ],
          },
        ),
      ],
    },
    recovery: {
      title: "局部修正：失败不重启整件事",
      duration: 8500,
      note: "示意从局部恢复预算已经耗尽开始。只有此时才最多加入在途建议 2.5 秒；有效建议仅多给一次规划机会，必须重新取景。",
      events: [
        event(
          0,
          "当前步骤连续未达成；目标与先前进度仍在",
          ["verify-bus", "bus-slow", "book-slow"],
          {
            progress: 2,
            frame: 31,
            goal: "active",
            verify: "not-achieved · 全景",
            hand: "不重复旧点击",
            slow: "分析不同方法",
            fast: "局部恢复耗尽",
          },
          {
            start: [
              begin("S1", "slow", {
                frame: 31,
                failure: "当前选项未打开",
                recoveryRounds: 2,
              }),
            ],
          },
        ),
        event(
          500,
          "加入已有慢分析；耳、桌面、相机仍接收",
          ["ear-bus", "camera-bus"],
          {
            ear: "仍可停止 / 更正",
            camera: "独立待命",
            fast: "仅恢复耗尽时短暂等建议",
          },
        ),
        event(
          1700,
          "同目标、同版本、故障后的建议返回",
          ["slow-bus"],
          { slow: "建议可用，不证明成功" },
          {
            finish: [
              end("S1", "completed", {
                version: 1,
                frame: 31,
                remaining: ["尝试适用的查找快捷键，再看命名面板是否出现"],
              }),
            ],
          },
        ),
        event(2100, "先重新取景，不能用等待前的帧执行", ["screen-bus"], {
          frame: 32,
          screen: "新的 AFTER / 当前前景",
        }),
        event(
          2400,
          "快路读取新帧、手册和建议，只获一次新规划机会",
          ["bus-fast", "book-fast"],
          { fast: "换方法，不重复旧点" },
          {
            start: [
              begin("F1", "fast", {
                frame: 32,
                recoveryRounds: "保留",
                extraDecision: 1,
                advice: "参考，不是命令",
                adviceFrom: "S1",
              }),
            ],
          },
        ),
        event(
          3300,
          "选择快捷键，仍通过正常输入许可",
          ["fast-hand"],
          { hand: "派发适用快捷键" },
          {
            finish: [
              end("F1", "completed", {
                method: "cmd+f",
                expectation: "命名查找面板出现",
              }),
            ],
          },
        ),
        event(
          3900,
          "新的动作后帧进入独立核验",
          ["screen-verify", "hand-verify"],
          { frame: 33, verify: "核对面板，非指针到达" },
          {
            start: [
              begin("E1", "verify", {
                afterFrame: 33,
                attention: "全景；快捷键不强造局部框",
              }),
            ],
          },
        ),
        event(
          5100,
          "眼确认可见面板 → 当前步骤恢复",
          ["verify-bus"],
          { progress: 3, verify: "verified", fast: "继续剩余目标" },
          {
            finish: [
              end("E1", "completed", {
                outcome: "verified",
                evidence: "命名面板标题可见",
              }),
            ],
          },
        ),
        event(
          5500,
          "合格键盘方法进入会话候选，不变成可执行宏",
          ["bus-book"],
          { book: "candidate · 按软件隔离" },
          {
            payload: {
              method: ["meta+f"],
              state: "candidate",
              storesTextOrCoordinates: false,
            },
          },
        ),
        event(6200, "当前步简短反馈；整个长任务仍继续", ["fast-mouth"], {
          mouth: "短回复交付",
          goal: "active",
        }),
        event(
          7100,
          "快慢两路继续读取同一份更新后的进度",
          ["mouth-bus", "book-fast", "book-slow"],
          {
            delivered: 1,
            hand: "等待下一小步",
            fast: "当前步闭环，目标未重建",
          },
        ),
      ],
    },
    steer: {
      title: "用户插话：duck、改目标、丢弃迟到结果",
      duration: 9500,
      note: "partial 先影响播放音量；已准入的新意图更新 revision，旧草稿、旧播报、旧监督失效。迟到结果不是新的输入授权。",
      events: [
        event(
          0,
          "旧轮正在规划、推理、播放；三路独立",
          ["bus-fast", "bus-slow", "fast-mouth"],
          {
            progress: 2,
            frame: 40,
            mouth: "旧回复播放中",
            slow: "旧 revision 分析",
            fast: "旧草稿准备中",
          },
          {
            start: [
              begin("F1", "fast", { revision: 1 }),
              begin("S1", "slow", { revision: 1, profile: "deliberate" }),
            ],
          },
        ),
        event(
          1600,
          "主人开始说话：旧语音 duck，而非永久关朗读",
          ["ear-bus"],
          {
            ear: "partial · 暂定",
            mouth: "duck · 仍可播放",
            text: "文字入口仍可用",
          },
          {
            payload: {
              phase: "partial",
              effect: "降低当前播报",
              permanentTtsSettingChanged: false,
            },
          },
        ),
        event(
          3000,
          "新最终意图准入：修正目标，旧轮立即失效",
          ["ear-bus", "bus-fast", "bus-slow", "mouth-bus"],
          {
            revision: 2,
            mouth: "旧回复 interrupted",
            fast: "旧草稿取消",
            slow: "旧监督取消",
            goal: "active",
          },
          {
            finish: [
              end("F1", "cancelled", { reason: "revision changed" }),
              end("S1", "cancelled", { reason: "revision changed" }),
            ],
            payload: {
              latestInstruction: "不要读旧范围，改看当前选项",
              preservesUnrelatedProgress: true,
            },
          },
        ),
        event(3400, "取得新指令下的当前画面", ["screen-bus"], {
          frame: 41,
          ear: "继续收音",
        }),
        event(
          3800,
          "新快路读取 revision=2，不重用旧草稿",
          ["bus-fast", "book-fast"],
          { fast: "规划新当前步" },
          {
            start: [
              begin("F2", "fast", { revision: 2, frame: 41, progress: 2 }),
            ],
          },
        ),
        event(
          4600,
          "旧服务即使迟到，结果也不得回填新任务",
          ["slow-bus"],
          { slow: "late result discarded" },
          {
            payload: {
              receivedRevision: 1,
              currentRevision: 2,
              accepted: false,
              noTaskMutation: true,
            },
          },
        ),
        event(
          5300,
          "新的动作仍走正常执行与核验，不因插话越权",
          ["fast-hand"],
          { hand: "新小步派发" },
          {
            finish: [
              end("F2", "completed", {
                nextStep: "选择当前范围控件",
                revision: 2,
              }),
            ],
          },
        ),
        event(
          6000,
          "动作后的新帧核验",
          ["hand-verify", "screen-verify"],
          { frame: 42, verify: "只核验 revision=2 步骤" },
          { start: [begin("E1", "verify", { revision: 2, afterFrame: 42 })] },
        ),
        event(
          7400,
          "新步骤确认，先前无关进度未丢失",
          ["verify-bus"],
          { progress: 3, verify: "verified · zoom out" },
          { finish: [end("E1", "completed", { outcome: "verified" })] },
        ),
        event(8100, "新回复可交付；朗读设置仍开启", ["fast-mouth"], {
          mouth: "新的短回复",
          fast: "继续最新目标",
        }),
      ],
    },
  };
  function snapshot(id, position = 0) {
    const scene = scenarios[id];
    if (!scene) throw Error("Unknown architecture illustration");
    const at = Math.max(
      0,
      Math.min(scene.duration, Number.isFinite(position) ? position : 0),
    );
    const state = {
      goal: "active",
      revision: 1,
      progress: 0,
      delivered: 0,
      frame: 0,
      step: null,
    };
    const jobs = new Map();
    let index = -1;
    for (const [i, item] of scene.events.entries()) {
      if (item.at > at) break;
      index = i;
      Object.assign(state, item.patch);
      for (const job of item.start || [])
        jobs.set(job.id, {
          ...structuredClone(job),
          state: "running",
          started: item.at,
        });
      for (const result of item.finish || []) {
        const job = jobs.get(result.id);
        if (job)
          Object.assign(job, structuredClone(result), { finished: item.at });
      }
    }
    const view = {
      at,
      index,
      state,
      requests: [...jobs.values()],
      event: scene.events[index],
      packets: scene.events
        .filter((item) => at >= item.at && at < item.at + 950)
        .flatMap((item) =>
          item.links.map((edge) => ({
            edge,
            progress: (at - item.at) / 950,
            rejected: item.payload?.accepted === false,
            cancelled:
              item.finish?.some((job) => job.state === "cancelled") || false,
          })),
        ),
    };
    view.loops = loopSnapshot(view);
    return view;
  }
  // Both loop diagrams are projections of this same clock and request ledger.
  // No independent timer, synthetic heartbeat, or automatic replay of a lap.
  function loopSnapshot(view) {
    const pending = view.requests.filter((job) => job.state === "running");
    const slow = view.requests.filter((job) => job.lane === "slow").at(-1);
    const newerProgress =
      slow?.state === "running" &&
      Number.isFinite(slow.input.snapshotProgress) &&
      view.state.progress > slow.input.snapshotProgress;
    const used =
      slow?.state === "completed" &&
      view.requests.some(
        (job) => job.lane === "fast" && job.input.adviceFrom === slow.id,
      );
    return Object.fromEntries(
      Object.entries(loops).map(([id, spec]) => {
        const running = pending.filter((job) =>
          id === "fast"
            ? ["fast", "verify"].includes(job.lane)
            : job.lane === "slow",
        );
        const active = new Set(
          running.map((job) => (job.lane === "verify" ? 3 : 1)),
        );
        if (id === "slow" && newerProgress) active.add(0);
        const packets = view.packets.flatMap((packet) => {
          const route = spec.routes[packet.edge];
          if (!route || packet.cancelled) return [];
          // Evidence returns to the slow loop only after an accepted suggestion.
          if (
            id === "slow" &&
            ["verify-bus", "mouth-bus"].includes(packet.edge) &&
            slow?.state !== "completed"
          )
            return [];
          const path = packet.rejected ? [1, 2] : route;
          const position = Math.min(
            path.length - 1,
            packet.progress * (path.length - 1),
          );
          const segment = Math.min(path.length - 2, Math.floor(position));
          active.add(path[segment + 1]);
          return [
            {
              edge: packet.edge,
              from: path[segment],
              to: path[segment + 1],
              progress: position - segment,
              rejected: packet.rejected,
            },
          ];
        });
        if (id === "slow" && used) active.add(4);
        const status =
          id === "fast"
            ? running.length
              ? `${running.map((job) => job.id).join(" + ")} 在途${running.length > 1 ? " · 规划与核验重叠" : ""}`
              : view.state.goal === "completed"
                ? "当前目标完成 · 本轮停止"
                : view.state.fast || "等待准入输入 / 新证据"
            : slow?.state === "running"
              ? `${slow.id} 推理中 · ${newerProgress ? `共享状态已有进度 ${view.state.progress}，不覆盖在途快照` : "快循环继续"}`
              : slow?.state === "cancelled"
                ? "旧慢循环已取消 · 迟到结果不回填"
                : used
                  ? `${slow.id} 建议已被快循环读取 · 等新证据`
                  : slow?.state === "completed"
                    ? `${slow.id} 建议已回填 · 不是成功证明`
                    : "等待触发 · 不是每帧都推理";
        return [
          id,
          {
            active: [...active],
            packets,
            status,
            running: running.map((job) => job.id),
            adviceUsed: id === "slow" && Boolean(used),
            latestProgressWaiting: id === "slow" && Boolean(newerProgress),
          },
        ];
      }),
    );
  }
  function adjacent(id, position, direction) {
    const times = scenarios[id].events.map((item) => item.at);
    return direction > 0
      ? (times.find((at) => at > position + 1) ?? scenarios[id].duration)
      : ([...times].reverse().find((at) => at < position - 1) ?? 0);
  }
  function mount(document) {
    const root = document?.getElementById("current-architecture");
    if (!root) return;
    const win = document.defaultView;
    const $ = (id) => document.getElementById("architecture-" + id);
    const svgNS = "http://www.w3.org/2000/svg";
    const create = (tag, attrs, parent, text, svg = false) => {
      const node = svg
        ? document.createElementNS(svgNS, tag)
        : document.createElement(tag);
      for (const [key, value] of Object.entries(attrs || {}))
        node.setAttribute(key, String(value));
      if (text != null) node.textContent = text;
      parent?.append(node);
      return node;
    };
    let id = "parallel",
      at = 0,
      playing = false,
      tick = null,
      previousTime = 0,
      selected = "bus",
      focus = "all",
      rendered = "";
    const reduced = win.matchMedia("(prefers-reduced-motion: reduce)");
    const graph = $("graph"),
      nodeEls = new Map(),
      edgeEls = new Map(),
      jobEls = new Map(),
      loopEls = new Map();
    const defs = create("defs", {}, graph, null, true);
    const arrow = create(
      "marker",
      {
        id: "architecture-arrow",
        viewBox: "0 0 10 10",
        refX: 9,
        refY: 5,
        markerWidth: 6,
        markerHeight: 6,
        orient: "auto-start-reverse",
      },
      defs,
      null,
      true,
    );
    create(
      "path",
      { d: "M0 0 L10 5 L0 10 z", fill: "#637a98" },
      arrow,
      null,
      true,
    );
    for (const [key, spec] of Object.entries(loops)) {
      const card = create(
        "article",
        { class: "architecture-loop", "data-loop": key, "data-kind": key },
        $("loops"),
      );
      create("h3", {}, card, spec.title);
      const scroll = create(
        "div",
        {
          class: "architecture-loop-scroll",
          tabindex: 0,
          role: "region",
          "aria-label": spec.title + "路径，可左右滚动",
        },
        card,
      );
      const svg = create(
        "svg",
        {
          viewBox: "0 0 550 130",
          role: "img",
          "aria-label": spec.stages.join(" → ") + " → " + spec.stages[0],
        },
        scroll,
        null,
        true,
      );
      const returnPath =
        "M495 35 L527 35 Q540 35 540 48 L540 86 Q540 99 527 99 L23 99 Q10 99 10 86 L10 48 Q10 35 23 35 L55 35";
      const paths = new Map();
      for (let i = 0; i < spec.stages.length; i++) {
        const target = (i + 1) % spec.stages.length;
        const path = create(
          "path",
          {
            d:
              i === spec.stages.length - 1
                ? returnPath
                : `M${55 + i * 110} 35 L${55 + target * 110} 35`,
            class: "architecture-loop-path",
            "marker-end": "url(#architecture-arrow)",
          },
          svg,
          null,
          true,
        );
        paths.set(`${i}-${target}`, path);
      }
      const steps = spec.stages.map((title, i) => {
        const node = create(
          "g",
          { class: "architecture-loop-step", "data-stage": i },
          svg,
          null,
          true,
        );
        create(
          "rect",
          { x: 5 + i * 110, y: 14, width: 100, height: 42, rx: 9 },
          node,
          null,
          true,
        );
        create(
          "text",
          { x: 55 + i * 110, y: 40, "text-anchor": "middle" },
          node,
          title,
          true,
        );
        return node;
      });
      create(
        "text",
        {
          x: 275,
          y: 122,
          "text-anchor": "middle",
          class: "architecture-loop-return",
        },
        svg,
        spec.returnLabel,
        true,
      );
      const packets = create(
        "g",
        { class: "architecture-loop-packets", "aria-hidden": "true" },
        svg,
        null,
        true,
      );
      const status = create("p", { class: "architecture-loop-status" }, card);
      create("p", { class: "architecture-loop-note" }, card, spec.note);
      loopEls.set(key, {
        card,
        svg,
        steps,
        paths,
        packets,
        status,
        markers: new Map(),
      });
    }
    for (const edge of edges) {
      const path = create(
        "path",
        {
          d: edge.path,
          class: "architecture-edge",
          "data-kind": edge.kind,
          "marker-end": "url(#architecture-arrow)",
        },
        graph,
        null,
        true,
      );
      const packet = create(
        "circle",
        {
          r: 4.5,
          class: "architecture-packet",
          "data-kind": edge.kind,
          display: "none",
        },
        graph,
        null,
        true,
      );
      edgeEls.set(edge.id, { path, packet });
    }
    for (const item of nodes) {
      const g = create(
        "g",
        {
          transform: `translate(${item.x} ${item.y})`,
          class: "architecture-node",
          "data-node": item.id,
          "data-kind": item.color,
          tabindex: 0,
          role: "button",
          "aria-label": item.title + "：查看输入输出与边界",
        },
        graph,
        null,
        true,
      );
      create("rect", { width: item.w, height: item.h, rx: 14 }, g, null, true);
      create(
        "text",
        { x: 14, y: 27, class: "architecture-node-title" },
        g,
        item.title,
        true,
      );
      create(
        "text",
        { x: 14, y: 49, class: "architecture-node-sub" },
        g,
        item.sub,
        true,
      );
      const status = create(
        "text",
        { x: 14, y: item.h - 15, class: "architecture-node-state" },
        g,
        "就绪",
        true,
      );
      const pulse = create(
        "circle",
        { cx: item.w - 17, cy: 18, r: 5, class: "architecture-busy" },
        g,
        null,
        true,
      );
      const select = () => {
        selected = item.id;
        rendered = "";
        render();
      };
      g.addEventListener("click", select);
      g.addEventListener("keydown", (e) => {
        if (["Enter", " "].includes(e.key)) {
          e.preventDefault();
          select();
        }
      });
      nodeEls.set(item.id, { g, status, pulse });
    }
    function render() {
      const view = snapshot(id, at),
        activeEdges = new Map(view.packets.map((p) => [p.edge, p]));
      root.dataset.playing = String(playing);
      root.dataset.scenario = id;
      root.dataset.position = String(Math.round(at));
      root.dataset.event = String(view.index);
      root.dataset.loopFocus = focus;
      for (const button of root.querySelectorAll("[data-loop-focus]"))
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.loopFocus === focus),
        );
      for (const [key, ui] of edgeEls) {
        const packet = activeEdges.get(key);
        const dimmed = focus !== "all" && !loops[focus].edges.includes(key);
        ui.path.dataset.dimmed = String(dimmed);
        ui.packet.dataset.dimmed = String(dimmed);
        ui.path.dataset.active = String(!!packet);
        ui.packet.setAttribute("display", packet ? "inline" : "none");
        ui.packet.dataset.rejected = String(Boolean(packet?.rejected));
        if (packet) {
          const point = ui.path.getPointAtLength(
            ui.path.getTotalLength() *
              (reduced.matches ? 0.5 : packet.progress),
          );
          ui.packet.setAttribute("cx", point.x);
          ui.packet.setAttribute("cy", point.y);
        }
      }
      const pending = view.requests.filter((job) => job.state === "running");
      for (const [key, ui] of nodeEls) {
        const count = pending.filter((job) => job.lane === key).length;
        ui.g.dataset.dimmed = String(
          focus !== "all" && !loops[focus].nodes.includes(key),
        );
        ui.g.dataset.busy = String(count > 0);
        ui.g.setAttribute("aria-pressed", String(key === selected));
        ui.status.textContent = count
          ? `${count} 个示意请求在途`
          : view.state[key] ||
            {
              ear: "持续收音待命",
              screen: "采集持续 / 不逐帧 POST",
              camera: "按需 / 订阅观察",
              text: "文字入口可用",
              book: "提供适用条件",
              bus: "接收各路带版本回执",
            }[key] ||
            "就绪";
      }
      for (const [key, ui] of loopEls) {
        const loop = view.loops[key];
        ui.card.dataset.focused = String(focus === "all" || focus === key);
        ui.card.dataset.running = String(loop.running.length > 0);
        ui.status.textContent = loop.status;
        ui.steps.forEach((step, i) => {
          step.dataset.active = String(loop.active.includes(i));
          step.style.setProperty(
            "--pulse",
            reduced.matches
              ? "1"
              : String(0.72 + 0.28 * Math.sin(view.at / 240)),
          );
        });
        const live = new Set();
        loop.packets.forEach((packet, i) => {
          const markerId = `${packet.edge}-${i}`;
          live.add(markerId);
          let marker = ui.markers.get(markerId);
          if (!marker) {
            marker = create(
              "circle",
              { r: 5, class: "architecture-loop-packet" },
              ui.packets,
              null,
              true,
            );
            ui.markers.set(markerId, marker);
          }
          const path = ui.paths.get(`${packet.from}-${packet.to}`);
          const point = path.getPointAtLength(
            path.getTotalLength() * (reduced.matches ? 0.5 : packet.progress),
          );
          marker.setAttribute("cx", point.x);
          marker.setAttribute("cy", point.y);
          marker.dataset.rejected = String(packet.rejected);
        });
        for (const [markerId, marker] of ui.markers)
          if (!live.has(markerId)) {
            marker.remove();
            ui.markers.delete(markerId);
          }
      }
      $("cursor").value = String(Math.round(at));
      $("clock").textContent =
        `示意 ${(at / 1000).toFixed(1)} / ${(scenarios[id].duration / 1000).toFixed(1)} 秒 · 非实测延迟`;
      $("play").textContent = playing
        ? "暂停信息流"
        : at >= scenarios[id].duration
          ? "重新播放"
          : "播放信息流";
      $("play").setAttribute("aria-pressed", String(playing));
      $("prev").disabled = at <= 0;
      $("next").disabled = at >= scenarios[id].duration;
      const known = new Set();
      for (const job of view.requests) {
        known.add(job.id);
        let chip = jobEls.get(job.id);
        if (!chip) {
          chip = create("span", { class: "architecture-job" }, $("jobs"));
          jobEls.set(job.id, chip);
        }
        chip.dataset.state = job.state;
        chip.textContent = `${job.id} · ${{ running: "在途", completed: "返回", cancelled: "已取消" }[job.state]}`;
      }
      for (const [key, chip] of jobEls)
        if (!known.has(key)) {
          chip.remove();
          jobEls.delete(key);
        }
      const renderKey = `${id}:${view.index}:${selected}`;
      if (renderKey === rendered) return;
      rendered = renderKey;
      $("current").textContent = view.event?.title || "示意尚未开始";
      $("parallel").textContent =
        pending.length > 1
          ? `同时在途：${pending.map((job) => job.id).join(" + ")}。这是一组机制演示，不是历史 POST 测速。`
          : pending.length
            ? `在途：${pending[0].id}；其余通路仍可接收输入。`
            : "当前示意时点无在途请求；不代表耳眼停止采集。";
      $("loop-exchange").textContent = view.loops.slow.adviceUsed
        ? "交汇点：慢循环建议已随新画面进入快循环；执行后仍由独立眼验效，新进度再反馈给慢循环。"
        : view.loops.slow.running.length
          ? "交汇点：慢循环仍在推理，快循环不等它返回；两条回路使用同一目标版本，各自保留在途请求。"
          : view.requests.some(
                (job) => job.lane === "slow" && job.state === "cancelled",
              )
            ? "交汇点：新指令更新 revision；旧慢循环取消，迟到结果在版本校验处丢弃，不污染快循环。"
            : "交汇点：Harness 合并新证据与有效建议；慢建议是参考，不能冒充执行成功，也不能绕过快循环直接驱动手。";
      $("shared").textContent =
        `DEMO Goal · revision ${view.state.revision} · progress ${view.state.progress} · frame ${view.state.frame} · delivered ${view.state.delivered} · ${view.state.goal}`;
      const spec = nodes.find((node) => node.id === selected);
      $("detail-title").textContent = spec.title;
      $("detail-input").textContent = spec.input;
      $("detail-output").textContent = spec.output;
      $("detail-boundary").textContent = spec.boundary;
      $("detail-code").textContent = spec.code;
      $("payload").textContent = JSON.stringify(
        {
          illustrative: true,
          codeSnapshot: version,
          atMs: Math.round(at),
          event: view.event?.title,
          ...(view.event?.payload && { exchange: view.event.payload }),
          state: view.state,
          requests: view.requests,
          loops: view.loops,
        },
        null,
        2,
      );
      $("events").replaceChildren();
      for (const [i, item] of scenarios[id].events.entries()) {
        if (i > view.index) break;
        const li = create("li", {}, $("events"));
        const btn = create(
          "button",
          { type: "button", "aria-current": String(i === view.index) },
          li,
          `${(item.at / 1000).toFixed(1)}s · ${item.title}`,
        );
        btn.addEventListener("click", () => seek(item.at));
      }
    }
    function pause() {
      playing = false;
      win.cancelAnimationFrame(tick);
      tick = null;
      render();
    }
    function seek(value) {
      pause();
      at = Math.max(0, Math.min(scenarios[id].duration, value));
      rendered = "";
      render();
    }
    function frame(now) {
      if (!playing) return;
      at = Math.min(
        scenarios[id].duration,
        at + Math.max(0, now - previousTime) * Number($("speed").value),
      );
      previousTime = now;
      if (at >= scenarios[id].duration) playing = false;
      render();
      tick = playing ? win.requestAnimationFrame(frame) : null;
    }
    function play() {
      if (document.hidden) return;
      if (at >= scenarios[id].duration) at = 0;
      playing = true;
      previousTime = win.performance.now();
      render();
      tick = win.requestAnimationFrame(frame);
    }
    $("scenario").addEventListener("change", () => {
      pause();
      id = $("scenario").value;
      at = 0;
      $("cursor").max = String(scenarios[id].duration);
      $("note").textContent = scenarios[id].note;
      rendered = "";
      render();
    });
    for (const button of root.querySelectorAll("[data-loop-focus]"))
      button.addEventListener("click", () => {
        focus = button.dataset.loopFocus;
        rendered = "";
        render();
      });
    $("play").addEventListener("click", () => (playing ? pause() : play()));
    $("reset").addEventListener("click", () => seek(0));
    $("prev").addEventListener("click", () => seek(adjacent(id, at, -1)));
    $("next").addEventListener("click", () => seek(adjacent(id, at, 1)));
    $("cursor").addEventListener("input", () =>
      seek(Number($("cursor").value)),
    );
    $("speed").addEventListener("change", () => {
      previousTime = win.performance.now();
    });
    reduced.addEventListener("change", () => pause());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) pause();
    });
    win.addEventListener("pagehide", pause);
    $("cursor").max = String(scenarios[id].duration);
    $("note").textContent = scenarios[id].note;
    render();
    root.dataset.ready = "true";
    // Explicit opt-in keeps a mechanism demo separate from live telemetry.
  }
  return { version, nodes, edges, loops, scenarios, snapshot, adjacent, mount };
});
