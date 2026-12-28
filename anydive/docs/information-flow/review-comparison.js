"use strict";
// An explicitly illustrative comparison, separate from private log playback.
// No request, camera, microphone, model call or wall-clock performance claim.
(() => {
  const $ = (id) => document.getElementById(id);
  const cases = {
    rps: [
      {
        title: "先约定任务：持续当裁判，不必每局说话",
        paper: [
          "视频持续传到后端；麦克风 / 文字可提供任务。",
          "交互模型接收当前任务与抽样帧。",
          "需要慢工作时可委派；不是每一步都委派。",
          "会话保留任务与历史；无新结论可以沉默。",
        ],
        ours: [
          "相机持续采集；ASR 可以空闲。",
          "脑必须实际调用 scene_watch 建立 RPS 订阅。",
          "此任务只裁判，不授权鼠标键盘操作。",
          "等待订阅的画面证据；还不能宣布胜负。",
        ],
        paperActive: [0, 1, 3],
        oursActive: [0, 1],
        note: "关键不是‘视频开着’，而是当前 Goal 已经连接到画面触发器。旧日志的断点就在这条连接。",
      },
      {
        title: "用户没有说话，只改变手势",
        paper: [
          "新的采样帧到达（论文默认 1 Hz，可配置）。",
          "模型逐步判断：现在值得说，还是继续观察？",
          "已有后台任务可以独立运行，不要求新语音。",
          "异步记忆整理不应卡住前台本步。",
        ],
        ours: [
          "新相机帧进入现有订阅；不等待 ASR final。",
          "scene_watch 使用有界新帧触发独立判断请求。",
          "仍不执行电脑动作。",
          "帧序号、证据年龄和订阅上下文用于丢弃过时结果。",
        ],
        paperActive: [0, 1, 3],
        oursActive: [0, 1, 3],
        note: "耳朵没输入，不等于系统停住。绿灯可同时亮；它们不是被拼成一次请求的串行组件。",
      },
      {
        title: "证据不足：先别抢答",
        paper: [
          "手势仍在变化；新的采样继续到达。",
          "专门训练的 speak / silent 决策允许本步不说。",
          "需要更多理解时可 delegate；后台返回有界摘要。",
          "只回填对应会话，不把后台结果当新用户命令。",
        ],
        ours: [
          "手势不清晰或缺一只手。",
          "订阅保留 waiting pair / pose 状态；不是结束 Goal。",
          "不发假动作，也不触发下一轮鼠标输入。",
          "保留短时观测继续等；超时 / 取消有明确回执。",
        ],
        paperActive: [0, 1, 2],
        oursActive: [0, 1, 3],
        note: "沉默是一种有意决策；但不能把请求积压、超时或订阅没启动伪装成‘智能沉默’。",
      },
      {
        title: "手势稳定：形成一次结论",
        paper: [
          "采样继续，不因输出停掉。",
          "交互模型选择现在发言；图 2 不保证特定游戏准确率。",
          "若曾委派，ready 摘要回到当前会话。",
          "输出本步结论，并更新相应历史。",
        ],
        ours: [
          "把观测绑定到本次订阅与帧。",
          "模型识别手势；RPS 的胜负由确定规则判定。",
          "裁判结果不转换成电脑控制权限。",
          "通过时效 / 去重检查后再交给文字与独立 TTS。",
        ],
        paperActive: [0, 1, 3],
        oursActive: [0, 1, 3],
        note: "这部分当前有接线回归测试，但还需要 Mac 真机验证识别准确率、触发速度与重复播报。",
      },
      {
        title: "换下一局：仍然不用再喊‘现在’",
        paper: [
          "视频流与下一次采样继续。",
          "结合变化和历史再决定是否发言。",
          "后台任务有自己的结束 / 超时 / 取消。",
          "异步整理较旧上下文，不反复塞完整历史。",
        ],
        ours: [
          "继续采新帧；同一局不应重复判。",
          "订阅跟随有效 Goal；停止或切换后旧结果失效。",
          "没有额外动作授权。",
          "新局经变化 / 去重边界才产生新输出。",
        ],
        paperActive: [0, 1, 3],
        oursActive: [0, 1, 3],
        note: "当前 AnyDive 是具体场景的订阅闭环，不是论文式通用、训练出的主动交互策略；二者不能直接画等号。",
      },
    ],
    desktop: [
      {
        title: "用户要求：点开新闻，然后继续处理",
        paper: [
          "帧 + 当前问题进入实时前台。",
          "交互模型决定把慢任务委派给后台。",
          "bridge 建立 task-id、问题与有界帧快照。",
          "foreground note 与会话上下文一起保留。",
        ],
        ours: [
          "桌面眼提供当前页面；耳 / 文字提供已准入指令。",
          "脑取 Goal、历史进度、软件知识，生成本批动作和预期结果。",
          "尚未提交输入；定位 / 权限 / 来源仍要检查。",
          "任务尚未完成，不先念‘已经打开’。",
        ],
        paperActive: [0, 1, 2],
        oursActive: [0, 1],
        note: "论文的前台/后台两环，和 AnyDive 的眼耳脑手嘴，是两种切分维度，不要求一一对应成两个 API。",
      },
      {
        title: "动作派发：回执只代表发出输入",
        paper: [
          "前台仍接收实时画面 / 用户输入。",
          "前台可继续交互，不必等后台完成。",
          "后台 Agent 在数字世界执行任务。",
          "后台 started 不代表任务成功。",
        ],
        ours: [
          "桌面 / 相机采集保持独立。",
          "本批预期限定为下一步可见结果，不是整个 Goal。",
          "手通过屏障后派发点击 / 快捷键；记下实际输入边界。",
          "等待动作后新帧，工具回执不能证明页面已打开。",
        ],
        paperActive: [0, 1, 2],
        oursActive: [0, 2, 3],
        note: "这是‘手做了什么’与‘世界实际变成什么’的分界；缺少后者就不能自动宣布完成。",
      },
      {
        title: "事后新证据：验效与下一步准备并行",
        paper: [
          "新采样继续送往交互模型。",
          "模型可结合新现场与后台状态再交互。",
          "任务有独立 deadline / cancel，不积压无限请求。",
          "结果按任务回填，不把所有产物塞满前台。",
        ],
        ours: [
          "新帧必须晚于动作边界，且匹配显示器 / scope。",
          "下一步脑提前准备草稿，不等验效请求串行结束。",
          "依赖上步成功的动作仍被屏障拦住。",
          "独立眼同时核对实际派发动作与声明的可见结果。",
        ],
        paperActive: [0, 1, 2, 3],
        oursActive: [0, 1, 3],
        note: "快在重叠计算，而不是删掉验效。旧截图、只到达鼠标坐标、只看到 loading，都不能冒充成功。",
      },
      {
        title: "通过则推进；没通过则有界修正",
        paper: [
          "当前现场仍更新。",
          "基于后台回填决定下一次说话 / 沉默 / 委派。",
          "ready / error 携带摘要；图 2 不规定我们的逐步屏障。",
          "完整产物留在上下文外，避免越堆越长。",
        ],
        ours: [
          "这一帧只证明这个步骤，不证明整个任务。",
          "verified 更新同一 Goal 的进度；失败废弃依赖旧假设的草稿。",
          "放行准备好的下一批，或重新观察 / 有界纠偏，不盲点十二次。",
          "结果与内部状态分开：不能把‘尚未确认’当正式回答反复朗读。",
        ],
        paperActive: [0, 1, 2, 3],
        oursActive: [0, 1, 2, 3],
        note: "导航、滚动和媒体还保留各自专用验效器；当前不是所有路径都已经统一到同一 stepId 生命周期。",
      },
      {
        title: "用户改口：取消旧依赖，不丢整个会话",
        paper: [
          "新输入继续进入会话。",
          "实时循环接续判断。",
          "后台清理 / 超时 / 取消避免旧任务无限挂住。",
          "按推理序号回填正确历史，旧结果不能串轮。",
        ],
        ours: [
          "耳继续接收，主人开口可 duck。",
          "更新当前 Goal / revision；保留相关已验证进度。",
          "旧目标的待提交动作失效；安全授权不因并发放宽。",
          "按新意图处理旧 TTS；旧结果不能给新轮播报成功。",
        ],
        paperActive: [0, 1, 2, 3],
        oursActive: [0, 1, 2, 3],
        note: "借鉴后台协议与有界回填；保留 AnyDive 的 scope、revision、提交屏障和独立输出策略。",
      },
    ],
  };
  const names = {
    paper: ["采集 / 抽帧", "前台交互模型", "后台任务", "记忆 / 输出"],
    ours: ["眼 / 耳", "订阅 / 脑", "手 / 提交", "验效 / 嘴 / 记忆"],
  };
  let index = 0;
  let playing = false;
  let timer = null;
  const steps = () => cases[$("comparison-scenario").value];
  function render() {
    const step = steps()[index];
    const board = $("comparison-board");
    board.dataset.playing = String(playing);
    board.dataset.step = String(index);
    board.replaceChildren();
    for (const [key, title] of [
      ["paper", "论文机制 · 前台交互 + 后台委派"],
      ["ours", "AnyDive 机制 · 当前代码的组织方式"],
    ]) {
      const column = document.createElement("article");
      column.className = "comparison-loop";
      const heading = document.createElement("h3");
      heading.textContent = title;
      column.append(heading);
      step[key].forEach((text, i) => {
        const row = document.createElement("div");
        row.className = "comparison-node";
        row.dataset.active = String(step[`${key}Active`].includes(i));
        const label = document.createElement("strong");
        label.textContent = names[key][i];
        const content = document.createElement("span");
        content.textContent = text;
        row.append(label, content);
        column.append(row);
      });
      board.append(column);
    }
    $("comparison-position").textContent =
      `${index + 1} / ${steps().length} · ${step.title} · ${playing ? "播放中" : "已暂停，可单步"}`;
    $("comparison-takeaway").textContent = step.note;
    $("comparison-play").textContent = playing ? "暂停示意" : "播放机制示意";
    $("comparison-play").setAttribute("aria-pressed", String(playing));
    $("comparison-prev").disabled = index === 0;
    $("comparison-next").disabled = index === steps().length - 1;
  }
  function stop() {
    playing = false;
    clearTimeout(timer);
    timer = null;
    render();
  }
  function schedule() {
    timer = setTimeout(() => {
      if (!playing) return;
      if (index === steps().length - 1) return stop();
      index++;
      if (index === steps().length - 1) return stop();
      render();
      schedule();
    }, 2600);
  }
  $("comparison-play").onclick = () => {
    if (playing) return stop();
    if (index === steps().length - 1) index = 0;
    playing = true;
    render();
    schedule();
  };
  $("comparison-prev").onclick = () => {
    index = Math.max(0, index - 1);
    stop();
  };
  $("comparison-next").onclick = () => {
    index = Math.min(steps().length - 1, index + 1);
    stop();
  };
  $("comparison-reset").onclick = $("comparison-scenario").onchange = () => {
    index = 0;
    stop();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stop();
  });
  window.addEventListener("pagehide", stop);
  window
    .matchMedia("(prefers-reduced-motion: reduce)")
    .addEventListener("change", stop);
  // Case content stays private: only an id is referenced by public source.
  const caseId = "rps-subscription-gap";
  document.addEventListener("review-ready", ({ detail }) => {
    const present = detail.caseIds.includes(caseId);
    $("comparison-evidence").disabled = !present;
    $("comparison-evidence-status").textContent = present
      ? "本机已加载该历史案例。点按钮查看原始 POST；它不是当前修复后的真机验收。"
      : "此私有副本没有该案例；不编造缺失请求。仍可查看下方已有日志。";
  });
  document.addEventListener("review-failed", () => {
    $("comparison-evidence").disabled = true;
    $("comparison-evidence-status").textContent =
      "私有日志未能加载；机制说明仍可查看，不补造真实案例。";
  });
  $("comparison-evidence").onclick = () => {
    stop();
    document.dispatchEvent(
      new CustomEvent("review-case-open", { detail: { id: caseId } }),
    );
  };
  render();
})();
