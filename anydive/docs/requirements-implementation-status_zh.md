# AnyDive 需求与实现对照（交付清单）

> 状态：截至 2026-12-24 晚的工作快照  
> 分支：`feat/macos-apple-online-fallback`（remote：`fork`，即 `wutaiqiang/AnyDive`）  
> 代码基线：`3db1c9e fix(aua): unify scoped goals, audio admission and grounded commits`  
> 关联总纲：[AUA 架构与交互总纲](aua-architecture-principles_zh.md)

本文档逐项记录用户此前提出的需求，以及每项需求是怎么完成的：改了什么机制、落在哪些文件和提交、用什么验证、还差什么。

状态标记：

- ✅ 已实现并已提交，已有代码路径和对应回归测试；仍可能需要 macOS 真机验收。
- 🟡 部分实现，或核心逻辑已落地但边界、UI、性能、真机验证还不完整。
- 🟠 工作区进行中，尚未提交或尚未通过全部测试。
- ❌ 尚未实现。

> 注意：本文以 `3db1c9e` 为代码基线；工作区还有 `handbook` 模块化、goal blocker/goalToken、语音门控及相关测试的未提交改动。本次文档提交不包含这些未提交代码，最终以合并前重新运行的测试和 `git status` 为准。

## 1. 总体交付概述

这轮工作不是按单个 bad case 打补丁，而是围绕七条主线完成架构收敛：

| 主线 | 核心变化 | 主要代码 |
| --- | --- | --- |
| Harness 总线 | 事件、P0–P3 lane、intent/revision、取消、桌面/通话 scope、goal 账本、blocker、预算 | `app/harness/bus.js`、`budget.js`、`quorum.js` |
| Goal 与对话边界 | Goal 不再等于每句话；新指令默认替换旧目标；显式继续/合并/入栈；应答不进 Planner | `app/interaction.js`、`pilot/turn-policy.js`、`pilot/goal-state.js`、`pilot/task-state.js`、`pilot/session.js` |
| 语音准入与打断 | 声纹、包络、回声文本、系统音 ASR 联合判断；主人打断；外放自动 duck | `audio-gate.js`、`voiceprint.js`、`speaker-gate.js`、`speaker-directory.js`、`media-duck.js`、`main.js` |
| 点位与执行安全 | 多 crop/quorum/融合/局部放大、preselect→commit、display revision、重复操作与目标完成守卫 | `pilot/grounding.js`、`harness/screen-fast-path.js`、`pilot/session.js`、`pilot/task-state.js`、`pilot/loop-guard.js`、`main.js` |
| 跨 App 与 handbook | Command+Space Spotlight、Mission Control、focus、快捷键、应用知识库 | `applications.js`、`shortcuts.js`、`handbook.js`、`handbook/catalog.js` |
| 翻译与 TTS | 系统音 ASR + 字幕视觉、连续翻译、停止取消、顺序播报、流式回复 | `live-captions.js`、`audio-captions.js`、`caption-speech.js`、`narration-playback.js`、`narrator.js`、`speech-turn.js` |
| 电话/摄像头/画画/UI | 通话模式、Andy 人设、一对多、手势、圣诞树/爱心/名字、协助模式、诊断 | `main.js`、`pilot/session.js`、`pilot/camera-capture.js`、`gesture.js`、`mac-gesture.js`、`festive-art.js`、`name-art.js`、`bar.js`、`bar.html` |

## 2. 需求与实现对照

### 2.1 产品定位与输入输出模型

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| AnyDive 是 AUA：任意终端可做 computer-use / anything-use agent，macOS 为主力 | ✅ | 写入 `aua-architecture-principles_zh.md` 作为最高指导原则；macOS 主进程、Pilot、语音、视觉、动作共享一套 Harness 和 actions | 文档与代码结构一致；跨平台仍沿用原有桌面端实现 |
| 输入是音频/图片/文字，输出是回答/动作/音频 | ✅ | 音频经 ASR 或系统音 ASR 转文字，与屏幕/摄像头帧进入模型；模型输出回答并流式转 TTS 或产出桌面动作；`main.js`、`pilot/session.js`、`narrator.js` | 主链路已有测试；端到端延迟仍需真机日志统计 |
| 音频与文字强绑定：输入音频转文字，输出回答转语音 | ✅ | 输入链路 `speech-turn.js` / `mac-speech.js` / `audio-captions.js`；输出链路 `speechTurn.sayStream()`、`pushReplyStream()`、`CaptionSpeechQueue` | `pushReplyStream` 已不再被听写状态阻断；`narrator.sayStream` 首块门槛和冷启动仍需实测 |
| 语音分两路：控制者语音 + 外部语音（他人/电脑外放）；输出侧触发 TTS 即播放 | 🟡 | 麦克风链路与系统音链路分离；`audio-gate.js` 联合声纹、bleed、echo、系统音 ASR；外部音只用于翻译/回声判断，不直接成为指令 | 外放时主人识别与打断需真实音频回归；当前声纹默认采样窗口约 0.9 秒，还达不到 150–250 ms 打断指标 |
| 最高原则：快、准、狠；尽量 1 秒内，暖路径 0.5 秒 | 🟡 | `harness/budget.js` 设单轮预算；partial 预规划 + 空闲 prefill + 稳定前缀缓存 + ScreenDigest + `groundCache`；流式 TTS | 有架构和部分指标，但还没有完整的 p50/p95 真机报表与自动闸门 |

### 2.2 语音输入、声纹、打断、duck 与记忆

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 识别主人声纹；其他人/电脑外放不触发打断 | 🟡 | `voiceprint.js` 本地声纹 embedding + 加密存储；`speaker-gate.js` 多 profile 匹配；`main.js` 的 `ownerGate()` 接入 `profiles()` 和 `classifyMic()`；区分 owner/guest/unknown | `audio-gate.test.js`、`voice-interruption.test.js`、`voiceprint.test.js` 覆盖核心逻辑；macOS 真机仍需验证不同音量、回声和混响 |
| 主人打断必须实时响应 | 🟡 | 主人开口时 `armBargeIn()` 约 120 ms 触发停止 `speechTurn`/`cancelReplyStream()`；任务链路通过 `harness.intent` 新 revision 和 `AbortController` 取消下游请求 | 逻辑已接；声纹窗口约 0.9 秒，真实打断延迟和“未确认身份不能打断”需要继续优化、实测 |
| 上下文管理、记忆 | 🟡 | `pilot/working-memory.js` 保存当前目标、动作、补充和未完成项；`pilot/memory.js` 保存近期对话；goal ledger 记录 scope 内历史、问题、阻塞；记忆摘要异步执行，可被新语音取消 | 桌面与通话 scope 隔离已加入；仍需用长任务和多人对话案例验证不串话、不丢失 |
| 支持主人/来宾身份、通话中改名、主动称呼 | 🟡 | `speaker-directory.js` 聚合同一说话人并维护 owner/guest 标签；`voiceprint.js` 提供 owner + guests 存储 API；通话面板有参会者列表和改名字段；提示词要求未知说话人主动问称呼 | 主人录入 UI 已有；来宾声纹录制/列表/重命名/删除 UI 和 IPC 未完整接线；通话改名还没全部持久化到 profile |
| 视频外放时仍能识别主人语音 | 🟡 | `audio-gate.js` 把声纹身份与包络/系统音分开：主人高置信匹配且麦克风压过系统音时可通过；外放时不因 `playing=true` 直接关掉声纹；`main.js` 在 `ensureSystemAudio`/`ensureSystemSpeech` 下采集系统音和回声 | 核心策略已实现；macOS 外放、戴耳机、噪音、多人同时说话仍未真机闭环 |
| 主人说话时自动降低外放音量，说完恢复 | 🟡 | `media-duck.js` 用系统媒体键降低/恢复音量；`audio-gate.audibleForDuck()` 结合 bleed、score、recentBleedAt；`main.js` 在语音开始/partial 时 `duck.touch()`、final/clear/stop 时 `restore()` | `media-duck.test.js` 和 `audio-gate.test.js` 有测试；VAD onset 早于声纹确认时可能提前 duck，需真机调阈值和时机 |
| 第三方语音开关 / 一对多通话 | ✅ | 通话面板 `Others` 开关控制 `othersAllowed()`；`speaker-directory` 维护多个 guest；允许来宾说话不等于允许打断 TTS（`audio-gate` 的 `purpose="interrupt"` 单独判断） | `camera-call.test.js`、`speaker-directory.test.js`、`audio-gate.test.js` 覆盖；多人声纹归并准确率待真机评估 |
| ASR 同音字/多音字处理：拼音搜索、不确定主动询问 | 🟡 | `asr-phonetics.js` 生成原文/紧凑拼音/带空格拼音候选；`session.js` 的 `phoneticHint()` 注入提示；微信/联系人 handbook 要求最多尝试两种拼写，仍不唯一就用 `ask_user` 列出可见候选 | 规则和 handbook 已有；需要在真实微信/联系人搜索中验证召回、误匹配和询问时机 |
| 模型上下文与记忆使用得不好 | 🟡 | 在 `session.js` 注入结构化工作记忆、goal 约束/历史、屏幕摘要和语音起点参考图；稳定前缀布局让前缀缓存可复用；通话和桌面用不同 scope | 仍需以真实长任务日志检查 token 使用、上下文丢失和摘要串话 |

### 2.3 点击跟手跟嘴、多路 Grounding 与执行安全

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 点击跟手跟嘴：“选第一个，不，选第二个”未提交前可改 | ✅ | `pilot/session.js` 在 partial ASR 阶段 `speculate()`/`preview()`；`harness/screen-fast-path.js` 从 ScreenDigest 控件做本地 `preselectTarget()`；真实执行前校验 revision 与 `displayRevision`；新 partial 使旧请求 abort | 已有 preselect/commit 测试；实际 pointer 视觉反馈和 200 ms 指标待真机测 |
| DeepSeek grounding 不准，要多路并发 | ✅ | `pilot/grounding.js` 支持 coarse-to-fine `refine`、1/2/4/6/9 宫格 crop；`harness/quorum.js` 并发、quorum、grace、deadline、早停取消；`fuse()` 融合坐标；无效结果不再授权点击 | `grounding.test.js`、`harness-quorum.test.js` 覆盖；真实页面的命中率仍需评测集量化 |
| 点得准一些，不要点边缘 / 点不准稍微调整 | 🟡 | `groundRefine()` 对规划点做局部放大再定位，融合时比较多个 crop 与 planner 点；prompt 要求读相邻标签再点；重复/无变化有 LoopGuard | 还没有独立的“边缘点击热区修正”规则；需结合日志评估是否要在控件边缘做微调 |
| 动作太多、重复点击、播放/暂停点好几下、点赞点满屏 | ✅ | `pilot/task-state.js` 把 goal 结构化为一组 expectations，按动作语义和画面证据判断完成；`pilot/action-semantics.js` 区分单次快捷键/位置重复；`pilot/loop-guard.js` 对同点/无变化做拦截；达到完成条件即退出 | `task-state.test.js`、`action-semantics.test.js`、`grounding.test.js`、`pilot.test.js` 大量用例；真实页面仍需用日志检查误判的确切命中率 |
| 达成目标后继续操作，需要退出机制 | ✅ | 单一目标由 `TaskState.completion()` 直接完成；同快捷键第二次重规划、第三次暂停；连续多批无可见变化暂停；24 轮/48 动作预算兜底；`harness/bus.js` 的 goal state 支持 paused/completed/cancelled/superseded | 常规目标已覆盖；复杂跨 App 任务仍由模型 `done` + 预算兜底 |
| 多路并发可能贵，要提升缓存命中 | ✅ | `runQuorum` 早到早停并取消慢路；`main.js` 的 `groundCache` 按画面/请求 key 缓存 15 秒；稳定前缀顺序 + 空闲 prefill + ScreenDigest hash；上下文只追加必要片段 | `harness-budget`、`harness-screen-digest`、`harness-quorum` 测试；费用和命中率需要真实日志统计 |
| 流式前缀、过期结果不能操新任务 | ✅ | `harness/bus.js` 的 intent revision + cancel；`execute()` 每次动作前核对 `displayRevision` 和 revision；流式动作前缀单独保留实际回执；`3db1c9e` 修复取消/reset 后 revision 单调 | 已有回归用例；需要继续观察多模型流式交错 |
| 屏幕信息要拿到，并做实时语义理解与预热 | 🟡 | `harness/screen-digest.js` 缓存画面 hash、OCR、控件、视觉中心；`harness/screen-semantic.js` 在监听空闲时常驻采样；`harness/web-digest.js` 读取浏览器页面标题/链接/文本摘要；`main.js` 的 `scheduleWebPrewarm()` 触发网页预热 | 常驻语义读取仅限 macOS、监听中且无任务/翻译/朗读时；语音关闭时不会后台常驻抓屏（避免耗电和费用） |

### 2.4 Goal 与对话边界

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| Goal 不是每句话：“好啦/没事没事/嗯嗯”不能变成任务 | ✅ | `interaction.js` 扩展 `fillerPattern` 与 `smallTalkPattern`；`turn-policy.js` 的 `nextGoal()` 对 filler/smallTalk 返回 ignored 或保留原 goal；`classifyInstruction()` 不再把这类输入送入 Planner | `interaction.test.js`、`turn-policy.test.js`、`pilot.test.js` 已加“应答不创建 goal”用例 |
| 新目标默认替换/暂停旧目标，不再四选一询问 | ✅ | `classifyInstruction()` 新动作默认 `operation: "new"`；`syncHarnessGoal()` 替换旧 goal；旧的 `uncertain` 自动确认已移除；显式“继续/合并/先新后旧”才走其他分支 | 已覆盖多组 turn-policy/pilot 用例；真实语音碎片仍需继续调参 |
| 只有明确“继续 / 合并 / 先做新任务再回原任务”才保留旧 goal | ✅ | `continueLead`、`explicitMerge`、`explicitStack` 分别映射 `continue/modify/stack`；`bus.js` 提供 `replaceGoal/updateGoal/resumeGoal/stackGoal/popGoal`；新 goal 入栈不丢旧目标 | 已有单元测试；多说话人/多 scope 栈行为需结合日志验证 |
| 不正面回答旧任务时，默认不继续旧任务 | ✅ | `pendingQuestion` 绑定在 goal/scope；用户明确说“先不管/取消”或给出新目标会放弃旧问题；不把含糊附和当作继续 | 仍需收集真实对话日志确认误判率 |
| 需要主动询问的时机：只在目标歧义、身份/金额/收件人不清楚或风险操作 | 🟡 | `questions.ask`/`ask_user` 只在模型不确定、联系人候选冲突、付款/发送核对等场景使用；handbook 明确规定不猜、不点多个候选、不自动确认转账 | 真实环境中的提问时机仍需优化；不能因每句新指令就弹确认 |
| 误操作修正：开错软件/页面要关掉或退回，继续原任务 | 🟡 | `task-state.js` 的 `verifyOpen()`/`repairHintText()` 生成恢复义务；`session.js` 用 `goal.blockers` 和 `goalToken` 记录与解除 foreground blocker；handbook 有 recovery 条目；prompt 禁止清用户窗口或盲发 undo | 新增 foreground recovery 用例已在全量回归中通过；真实 App 误切换、撤销窗口和用户自有内容保护仍需真机验收 |
| 动手前要确认焦点，不能随便点屏幕来聚焦 | ✅ | DSL 新增 `focus [NAME]`；`switch NAME` 在 macOS 通过 Command+Space Spotlight；prompt 明确“never click video, a link or page center to focus”；`TaskState` 校验 foreground app | `applications.test.js`、`pilot.test.js`、handbook 测试覆盖部分路径；需真实窗口验证 |
| 长任务支持合并、修改、先新后旧，不要越拼越长 | 🟡 | `GoalState`/Harness goal ledger 保存 `objective`、`constraints`、`updates`、`pendingQuestion`、`blockers`、计划与历史；只保留最近若干更新；`conversation` scope 与 `desktop` 隔离 | 复杂长任务的 checkpoint 与用户交互仍需逐场景验收 |

### 2.5 Harness 总线、Scope 与并发调度

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 建立总线（harness），组件流式处理，总线做调度与规划 | ✅ | `harness/bus.js` 实现事件发布/订阅、P0–P3 lane、intent/revision、`AbortController`、cancel、budget、goal ledger、history；`main.js`、`session.js`、`visual-lanes.js`、`media-duck` 已接入 | `harness-bus.test.js` 覆盖 scope、revision、取消、goal 转换；旧组件仍在逐条迁移，不是全部事件都已总线化 |
| 桌面任务与通话/多说话人上下文隔离 | ✅ | `bus.js` 支持多 scope；`session.js` 定义 `goalScope()`、`callScope()`、`beginConversationScope()`/`endConversationScope()`；`main.js` 提交 intent 时传入当前 scope；挂断 `endCall()` 递增 `callEpoch` | `harness-bus.test.js`、`camera-call.test.js`、`pilot.test.js` 有 scope 用例；需真实挂断/重拨/协助切换验收 |
| 多路流水线不互相抢执行，旧结果丢弃 | ✅ | 每个 intent 带单调 revision；异步结果校验 `harness.isCurrent()` 或 goalToken；父请求取消时 `runQuorum` 不等待慢路；P0 打断优先于 P2 规划 | 单元测试覆盖；仍需日志观察复杂并发交错 |
| 单一事实来源 | 🟡 | 目标状态已向 `HarnessBus` goal ledger 收敛；`GoalState` 改为兼容/投影视图；`session.js` 用 `syncHarnessGoal()` 同步 | `session`/`main` 里仍有少量旧 goal 字段写入，完全消除双写还需要下一轮清理 |
| 常驻屏幕语义 + 空闲预热 + prompt 缓存 | 🟡 | `ScreenSemantic` 在空闲监听时采样；`ScreenDigest` 缓存 hash/OCR/控件；idle prefill 使用稳定前缀；`WebDigest` 可预热网页源码；视频/播放中不无限触发 | 需要真机验证预热命中率、功耗和“语音关闭时不抓屏”的边界 |
| 监控/诊断上传与回放 | 🟡 | 本地 `diagnostics.jsonl` + 截图缩略图（脱敏）+ 内测构建自动上传 GitHub；`eval-replay.js` 可回放 | 还缺覆盖九条需求的完整回放评测集和 CI 延迟/准确率闸门 |

### 2.6 实时翻译与语音播放

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 实时截图/字幕翻译并播放出来 | ✅ | `translate-caption.js` 用视觉模型读取字幕区并翻译；`LiveCaptions` 流式显示译文；完整译文进入 `CaptionSpeechQueue`，支持 `speak` 播放 | `translate-caption.test.js`、`live-captions.test.js`、`caption-speech.test.js` 有覆盖 |
| 视频外放声音翻译：优先系统音 ASR，静音/烧录字幕回落 OCR | ✅ | `ensureSystemAudio()` + `ensureSystemSpeech()` + `AudioCaptions` 处理系统音；`Silero` 判断是否有人在说话；`screenCaptionActive()` 控制 OCR 回落；`SystemSpeechGate` 防止重复 | 单测覆盖核心逻辑；macOS ScreenCaptureKit 权限/无声失败有诊断，需真机验证 |
| 翻译一句就不继续，需要连续翻译 | ✅ | `AudioCaptions.finalize()` 对每个 ASR 语段按顺序入队；限制最大排队，过期丢弃计数；`ScheduleSystemSpeechRetry` 重试系统音识别 | 已有测试；长视频连续性和自然度仍需用真实视频验收 |
| 播放视频翻译时软件卡死 / 纯 GUI 太慢 | 🟡 | 字幕翻译只裁剪字幕区（`captionFrame()`），用 VAD/自适应采样避免每帧都调模型；`ScreenWatch` 保持单飞、过期取消；浏览器页面可用 `web-digest` 预热摘要 | 缺少长时间视频的 CPU/内存/帧率压测；需在真实视频上确认卡顿是否消失 |
| 停止翻译必须彻底停 | ✅ | `stopCaptions()` 一次性清空 `captions`、`captionGate`、`audioCaptions` 翻译器、`captionSpeechQueue`、`speechTurn`、overlay 和翻译状态；相关修复在 `109cd11`、`c3954a7` | `live-captions`/`caption-speech` 测试覆盖；需真机验证停止后无残留播放 |
| 下一帧出现不能吞掉上一帧正在播的语音；异步匹配速度 | 🟡 | `AudioCaptions` 改为按顺序翻译而不是新句到来就 abort 旧句；`CaptionSpeechQueue` 顺序播放并可丢过期 backlog；`captionEmit` 对重复字幕去重 | 核心队列已有；正在播语音与过期帧的精确裁剪、自然断句和延迟仍待调优 |
| 英文不自然、一段一段，想连贯 | 🟡 | `translate-caption.js` 携带最近 2–3 条原文/译文作为上下文，要求完整句子、保持术语和代词；流式字幕先显示，完整句再朗读 | 提示词与上下文已加；需用真实视频评估自然度和分段 |
| 翻译字幕放在原字幕附近 | ❌ | 当前 `overlay.html` 的 `#subtitle` 固定在底部（`bottom: 8vh`），没有根据检测到的原字幕 bbox 定位 | 需要把字幕区域位置传回 overlay，并处理多屏/全屏/缩放 |
| 翻译时主人可打断，非主人不触发 | 🟡 | 朗读和任务打断共用 `audio-gate` + 声纹；系统音/回放被标成 echo/bleed，不作为主人打断 | 需真机验证视频外放和多人说话时误打断率 |
| 通话/视频通话实时翻译 | ❌ | 当前翻译主链挂在桌面字幕 `LiveCaptions`/`AudioCaptions`，`callMode` 启动时不会启动 `ensureSystemAudio`/`ensureSystemSpeech` | 需要统一 `TranslationSession` 覆盖通话音频/摄像头/字幕 |

### 2.7 跨 App、快捷键、动作空间与 Handbook

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 切换软件走 Command+Space 搜索 | ✅ | `applications.js` 的 `spotlight()` 打开 Spotlight、输入应用名并等待目标前台；`switch NAME` 使用该路径；`e250b66` 明确把 macOS 切换统一到 Command+Space | `applications.test.js`、`pilot.test.js` 和切换诊断覆盖；真实 Spotlight 延迟需观察 |
| 用 Command+Space 切换/聚焦时不能把监听或当前任务打断 | 🟡 | 应用切换走 `spotlightProgram()`，切换后 `awaitFrontmost`、`scheduleWebPrewarm` 并检查前台；`focus` 只激活窗口，不点击页面；语音/听写与前台切换解耦 | 需要真机验证 Spotlight 抢焦点时听写不中断、任务不误判为操作失败 |
| 三指上滑进入 macOS 切换界面 | ✅ | `shortcuts.js` 将“三指上滑/调度中心/Mission Control”映射到 `ctrl+up`（macOS 键盘等价），`handbook` 要求 `ctrl+up` 后等待概览、按标题选窗口再校验 | 现有实现走键盘等价而非合成触控板手势；需要真机验证快捷键可配置性 |
| 监听/回复完成后悬浮 UI 自动隐藏或让位 | ✅ | `visibility.park()` 在听写空闲/指针动作时收纳悬浮条；回复结束 1.2 秒后 `voiceHideTimer` 自动 park；通话模式按条件保持可见 | 已有窗口/可见性测试；不同多屏和全屏应用下需真机确认 |
| 切应用后先确认前台，不能继续向旧窗口发键 | ✅ | `TaskState.verifyOpen()`/foreground 检查；`session` 在切换后 inspect；`9faf5b0`、`ae16c4d` 记录 switch 诊断与未落地重规划；失败最多重试一次 | foreground recovery 回归用例已通过；Spotlight/Mission Control 的真实切换时序仍需真机验收 |
| 常见键盘操作：音量、亮度、媒体键、播放暂停、窗口/标签 | ✅ | `shortcuts.js` 实现 volumeup/volumedown/mute、brightnessup/brightnessdown、媒体键；DSL prompt 指导用 space/方向键/PageUp/PageDown/primary+=/- 等；`main.js` 接入 systemMedia | `shortcuts.test.js`、`mac-keyboard.test.js` 等覆盖；亮度/音量真机行为需确认 |
| 滚动按人的阅读顺序，不要直接滑到底；上移/下移 | 🟡 | `handbook` 规定 300–600 小步滚动、确认再继续；`task-state.js` 有 `scrollIntent()`/`scrollViolation()`；`74e080b` 修复 `native.js` 的 `CGEventCreateScrollWheelEvent` 固定 `wheel1` 参数错位 | 垂直滚动错传水平已修；`scroll half / page / percent` 等语义动作尚未全部进 DSL |
| 地图缩放、页面缩放 | 🟡 | handbook 指导地图用 `primary+= / primary+-` 或可见 +/-，页面缩放使用浏览器快捷键；`zoomRegion` 用于视觉定位局部放大，不是页面操作 | 需要补明确 DSL 语义动作并在高德/百度地图真机验证 |
| 亮度调节失败 / 不随便点屏幕聚焦 | 🟡 | `shortcuts.js` 已有 brightnessup/down；focus 规则和 prompt 已改；handbook 明确优先系统亮度键 | 真机未验收；如果视频画面亮度是 App 内调节，需要额外区分 |
| 网页版/本地 App 区分（如小红书） | 🟡 | `handbook/catalog.js` 定义小红书“网页版”走 `open_url https://www.xiaohongshu.com`，普通“打开小红书”优先本地 App；`open_url` 与 `switch` 分开 | 新 catalog 还在未提交工作区；需真机确认本机未安装时的行为 |
| 微信搜索联系人用拼音/同音字、候选不唯一时主动问 | 🟡 | `handbook` 微信条目 + `asr-phonetics` + `session.phoneticHint()`；联系人搜索最多两次拼写，仍不唯一就 `ask_user` 给可见候选 | 已有单测与提示词；需用真实姓名/多音字案例验收 |
| 知乎回答时间、每天使用软件的常识 | 🟡 | `handbook` 包含知乎时间戳、微信、小红书、微博、B站、YouTube、淘宝/京东、支付宝、地图、备忘录、浏览器、邮件、飞书、滚动、音量/亮度、切换、误操作恢复等条目；`handbook/catalog.js` 在做按域名/前台 App/任务词的检索和来源记录 | `handbook.js` 模块化及 `catalog.js`/`sources.js` 当前工作区未提交；`handbook.test.js` 也改了，尚未纳入提交 |
| 小红书复制链接 → 切微信 → 找人 → 发送 | 🟡 | handbook 给出工作流：复制已验证链接，`switch 微信`，搜联系人并核对聊天标题，粘贴，再按明确授权发送；应用切换与焦点校验已有基础 | 多步骤本地 checkpoint 还没有完整实现，仍依赖模型规划；必须真机跑通并加回放样本 |
| 转账/收款/下单等高风险动作 | ✅ | `handbook` 与锁屏/DSL prompt 要求核对收款人、金额、商品、地址，发送/支付前确认；`delete` 标记与输入风险检查保留；不把搜索/准备草稿当作授权发送 | 需产品层继续定义确认 UI/文案；不能自动确认资金操作 |
| 剪贴板、wait_for、undo 等动作空间扩充 | 🟡 | 已有 `open/open_url/switch/focus/move/click/double/right/down/up/drag/scroll/press/hotkey/keydown/keyup/release/type/paste/sleep/wait/inspect/observe/display/label/box/circle/highlight/line/arrow/clear/delete/done`；`paste` 用 Unicode 注入；`task-state` 有恢复提示 | `scroll half/percent`、`wait_for`、`clipboard read/write`、`undo`、`media`、`brightness/volume` 专用语义动作尚未全部成为一等 DSL 动词 |
| 核心逻辑修复：滚动参数错位导致不执行 | ✅ | `native.js` 按 Apple 官方签名声明 `CGEventCreateScrollWheelEvent(void *, int, uint32_t, int32_t, ...)`，补上固定 `wheel1`；`74e080b` | 代码注释和 `mac-scroll.test.js` 覆盖；需真机复测向上/向下/水平 |

### 2.8 电话模式、摄像头、手势、画画与协助 UI

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 电话按钮和通话界面：摄像头、语音、挂断、第三者语音、桌面协助 | ✅ | `bar.html` 的 `#callPanel` 提供 Camera、Voice、Others、Desktop assist、End call；`main.js` 的 `setCall()` 维护 `callMode/cameraOn/gestureMode/callAssist`；`109f2d6` 起逐步完善 | `camera-call.test.js`、`window-lifecycle.test.js` 有测试；真机 UI/动画/权限需验收 |
| 通话模式也要有 goal 与上下文管理 | ✅ | 纯通话使用 `call:<epoch>:<speakerId>` scope；`beginConversationScope()` 保存桌面 goal/working memory，`endConversationScope()` 恢复；通话中的 `pendingQuestion` 绑定到对应 call goal；挂断 `endCall()` 递增 epoch 清理旧上下文 | `camera-call.test.js`、`harness-bus.test.js` 覆盖 scope 用例；真实多人长通话需继续验收 |
| 电话里叫 Andy，是 AnyDive 的个人助手；开场问候/自我介绍 | 🟡 | `interaction.callIntro` 和 call prompt 写明“Andy / AnyDive personal assistant”，首次可询问称呼；`a890d4b` 加入 Andy intro；语音语言跟随最新说话人 | 旧 `camera-call` 测试中 prompt 关键词曾变化，需同步；问候、问答和打断连贯性需要真机测 |
| 纯通话不操作电脑；问屏幕内容时只读回答；无权限要如实说明 | 🟡 | `conversationOnly` 模式禁止桌面动作和工具；prompt 明确若没附屏幕图就说明看不到；`session.screenContext()` 判断用户是否在问屏幕；`speculate/preview` 会尝试以只读附屏幕调用 `env.secondaryFrame(...,{lane:"screen"})` | **关键缺口**：`main.js` 的 `secondaryFrame()` 仍要求 `callAssist && cameraOn`，纯通话只读屏幕没有真正接上；需实现 camera 主图 + screen 只读附图，并处理无屏幕权限提示 |
| 一对多通话，支持第三方语音接入、来宾身份/称呼 | 🟡 | `speakerDirectory` + `speaker-gate` + `voiceprint` 多 profile；通话 UI 显示参会者和改名表单；`Others` 控制是否接第三者语音 | `speaker-directory.test.js`、`voiceprint.test.js`、`camera-call.test.js` 部分覆盖；来宾 profile 录制/管理 UI 未完成 |
| 主人昵称 + 声纹在 UI 设置，通话中也可加入；来宾同理 | 🟡 | 设置页已有“Owner voiceprint”录制/重置；`voiceprintStatus/Enroll/Reset` IPC；`setCall()` 支持通话中改主人名并写 `ownerName`；`VoiceprintStore` 已支持 guest CRUD API | guests 的 IPC、设置页列表/录制/重命名/删除，以及通话改名写入 profile 还没完成；`voiceprintStatus()` 目前不含 guests 列表 |
| 摄像头对话：能实时识别视频内容并回答 | ✅ | `CameraCapture` + `visual-lanes` 提供 camera lane；`callMode` 下主视觉 lane 使用 camera；`session` 把摄像头帧作为图片输入；`pilot/camera-capture.js`、`gesture` 联动 | 单测和基础日志；真实摄像头帧率、光照、VLM 延迟需测 |
| 摄像头手势：比手势作答/选择 | ✅ | `mac-gesture.js` 原生识别 + `gesture.js` 稳定性/置信度跟踪；`GestureTracker` 通过多帧稳定才触发；`mapGestureToAnswer()` 映射选项；“Gesture”按钮和演示流程；`7703ff9` | `gesture.test.js`、`camera-call.test.js`；手势误判、距离、光照需真机调参 |
| 边打电话边操作 UI（通话协助），桌面流与摄像头流分两路 | 🟡 | `visual-lanes.js` 分离 `screen` 与 `camera`；`callAssist` 时 `primaryVisualLane` 走屏幕、`secondaryFrame` 走摄像头；Harness/事件带 lane/source；通话协助的桌面动作受 Harness 和执行器约束 | 已实现双路；纯通话摄像头 + 只读屏幕未接；真机并发流畅度未验收 |
| 屏幕协助时显示可移动摄像头小窗（PiP） | ❌ | 目前没有独立的 PiP `BrowserWindow`；摄像头画面只在通话面板或作为帧输入使用 | 需要新窗口、拖动/记住位置、置顶/透明、仅 callAssist+camera 显示、不随悬浮条 park 隐藏、转发 `cameraFrame` |
| 图标悬浮显示功能说明，移走立即隐藏 | ❌ | 目前按钮只有原生 `title`/`aria-label`（如 `bar.html` 的 Call mode、Camera gestures、Art 等），没有自定义 tooltip | 需在 `bar.html`/`bar.js`/`style.css` 加 `data-tip`、事件代理和自定义浮层，并同步动态 `title` |
| 通话画画：爱心、圣诞树、名字、自定义文字；自动消退 | ✅ | `festive-art.js` 生成 tree/heart/text SVG，`overlay` 整屏显示，`callArt` 通话面板显示；`main.js` `showFestive()` 30 秒后 `clearFestive()` 自动消退；`name-art.js` 支持清理、逐字询问、确认/重试/取消；`a890d4b`、`7703ff9` | `festive-art.test.js`、`name-art.test.js` 有测试；但“逐笔绘制”和“矢量字母”尚未实现（见下条） |
| 圣诞树要一笔一笔画；字母画不了；自定义绘画需设计 | ❌/🟡 | 当前 `festive-art.js` 仍是静态 SVG 结构 + CSS 动画（不是逐笔 stroke 引擎）；`textMarkup()` 用 `<text>` 渲染字形，不是 A–Z/0–9 矢量笔画；`name-art.js` 只做输入清洗和逐字确认 | 需要 `DrawingSession` + 带 revision 的矢量场景：先画树干/树层/装饰/星星；A–Z/0–9 用 stroke path；中文有笔画字体则逐笔，否则逐字显示并确认 |
| 画画默认整屏，而不是通话面板 | ❌ | `main.js` 的 `showFestive()` 仍然是 `surface` 为 `auto` 或 `call` 且处于通话时落到 call surface；通话中默认不是整屏 | 按你的要求应改为默认 `screen`，只有显式 `surface=call` 或点击通话画画按钮才画 call |
| 通话语音播报延迟、不是异步流式 | 🟡 | `speech-turn.js` + `narrator.js` 有 `sayStream()`；`main.js` 有 `pushReplyStream()`/`finishReplyStream()`；`3db1c9e` 去掉听写 group 对 `pushReplyStream` 的阻断 | 需要真机测量首块延迟；`narrator.sayStream` 目前要等 `takeChunk` 达到一定长度/句末，首次 `listVoices` 也可能增加冷启动 |
| 通话/视频通话后台诊断可上传 | ✅ | `main.js` 记录 `diagnose("call", ...)`、gesture、art、voice-ready、caption、system-audio、question、voiceprint 等事件；`diagnostics.js` 脱敏和缩略图；内测包 `ANYDIVE_DIAGNOSTICS_UPLOAD=1` 上传 GitHub | 本地/上传链路已有测试；上传仍依赖网络与 `gh` helper，离线时会超时 |

### 2.9 诊断、Key 缓存与构建

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| GitHub 日志更丰富，能复盘后台执行 | ✅ | `diagnostics.js` 扩展事件 allowlist、分段 timing、缓存命中、grounding 投票、截图缩略图、命令/回答摘要；`bbb5be9`、`7703ff9` | `diagnostics.test.js`、`diagnostics-upload.test.js`；缩略图会脱敏，最多保留最近 8 张 |
| 自动上传日志到内部 GitHub 仓库 | ✅ | 内测构建设置 `ANYDIVE_INTERNAL_BUILD=1`、`ANYDIVE_DIAGNOSTICS_UPLOAD=1`、仓库和 repository id；`diagnostics-upload.js` 通过 GitHub Contents API 上传；`gh` helper 支持 device login | 需要 GitHub 可达；`verify-diagnostics-helper.js` 超时会阻塞构建，见下条 |
| Key 本地有缓存，覆盖安装后不用重新输入 | ✅ | `mac-vault.js` 使用 macOS 登录钥匙串保护本地安装密钥；`bbb5be9` 把手动密钥缓存到本机加密存储；系统钥匙串不可用时仅保留内存 | `mac-vault.test.js`、`diagnostics-upload.test.js`；不同签名重装后的钥匙串行为需真机验证 |
| 构建不能被 GitHub 网络波动卡死 | ✅ | `f218af5` 离线时跳过 live check；`555ca8d`/`4b5a666`/`0731f42` 复用并校验本地 `gh` zip；`diagnostics-helper.js` 支持缓存/手动下载；`b8468ed` 重新签名 `koffi.node` | 构建脚本仍有 `verify-diagnostics-helper` 上传超时分支；如果本机无法连 GitHub，仍需本地包或跳过校验 |
| 本地编译/打包命令清晰 | ✅ | README 与 `internal-test_zh.md` 记录 Node 版本、权限、构建命令；`scripts/pack-mac.js`、`stage-mac.js`、`scripts/diagnostics-helper.js` 支持 `--dmg --zip` 与内测上传环境变量 | 新机器上仍需 Git LFS、依赖安装和 GitHub 网络；本文档不替代构建指南 |
| 说话声音/视频播放时音频门控可诊断 | ✅ | `main.js` 记录 `system-audio`（started/failed/no-frames）、`voiceprint`（score/known/owner）、`audio.gate`（accept/reason）、`duck`（started/completed）到诊断 | 诊断字段完整；真实环境阈值仍需用上传日志调 |

### 2.10 测试与验证

| 验证项 | 状态 | 当前情况 |
| --- | --- | --- |
| 逻辑回归测试（已提交部分） | ✅ | `3db1c9e` 提交说明记录 Linux/Node 22.13：981 项、979 通过、2 跳过；`git diff --check` 通过；全仓 Prettier 仍有 6 个交接前告警 |
| 当前工作区全量测试 | 🟡 | 2026-12-24 晚用 `/opt/code-server/lib/node --test` 跑全量：991 项、986 通过、3 失败、2 跳过；3 个失败都在 `voice-interruption.test.js`，原因是工作区正在接入 `SpeakerGate.beginUtterance()`，测试 mock 尚未同步，见第 5 节 |
| macOS 真机验收 | 🟡 | 已有真实日志和诊断，但 150–250 ms 打断、0.5–1 s 响应、外放/耳机/多人声纹、翻译延迟/自然度、PiP/手势、画画笔画都还没有完整的一轮验收报告 |
| 回放评测集与自动闸门 | 🟡 | 有 `app/eval-replay.js` 和大量单元测试；还没有覆盖九条硬需求的标准化“截图 + 指令 + 正确目标 + 延迟/准确率”评测集 |

## 3. 关键机制是怎么工作的

### 3.1 Harness 总线与作用域

`app/harness/bus.js` 把原来散落在 `main.js`、`session.js`、多个模块里的调度状态收敛到一处：

- 事件带 `lane`（P0 打断、P1 快路径、P2 主推理、P3 后台）、`intentId`、`revision`、`scope`、`source`。
- `intent()` 每次递增 revision，并 abort 上一个 controller；异步请求回来前必须检查 revision 或 `goalToken()`。
- `scopes` 支持 `desktop` 和 `call:<epoch>:<speakerId>`；纯通话时保存桌面 goal/working memory，挂断恢复；`endCall()` 递增 `callEpoch`，防止旧通话回调污染新通话。
- goal ledger 支持 `begin/replace/update/pause/resume/complete/cancel/stack/pop`，记录 `objective/constraints/updates/plan/pendingQuestion/blockers/outcome`。
- 工作区未提交改动进一步增加 `goalToken()`、`blockGoal()`、`resolveGoalBlock()`，要求异步写回只能修改 token 对应的 goal；`completeGoal` 遇到未解决问题或 blocker 会拒绝完成。

### 3.2 Goal 边界与对话状态

`interaction.js` + `pilot/turn-policy.js` 共同回答“这句话是什么”：

1. **filler/小聊**：“嗯、好的、然后、好啦、没事没事、收到”只保留当前 goal，不进入 Planner。
2. **只读提问/普通对话**：回答或结合屏幕只读回答，不创建桌面 goal；没有正面回答时不会推断成继续旧任务。
3. **新动作指令**：默认 `operation: "new"`，替换/暂停旧 goal，不再自动弹合并/替换四选一。
4. **显式继续/修改/入栈**：`继续发送` → continue；`合并到原任务` → modify；`先做新任务再回原任务` → stack。
5. **修正/补充**：对仍在执行的目标，`不对/换成/选第二个` 保留目标并更新候选或约束。
6. **待回答问题**：`pendingQuestion` 挂在 goal/scope 上，下一句优先作为回答；用户明确取消/换目标才放弃。

`pilot/task-state.js` 再将 goal 转成 expectations，例如“打开某 App”“打开 URL”“关闭一个页面”“刷新”“播放/暂停”，执行动作后用前台应用/画面证据核对；`completion()` 返回完成结果后立即退出，避免模型继续刷动作。

### 3.3 声纹、外放与自动 duck

`audio-gate.js` 的输入不是单一分数，而是：

- `owner`：声纹 verdict（known/owner/score/speakerId）；
- `media`：系统音 `playing/bleed/mic/system`；
- `mediaSpeech`：系统音 ASR 是否正在说话；
- `echo`：当前文本是否和系统音 ASR 重合；
- `othersAllowed`：通话里是否接受第三者；
- `purpose`：`command` 还是 `interrupt`。

规则刻意把“谁说”和“声音从哪来”分开：

- 回声文本且主人不占优 → `echo` 丢弃；
- 已确认非主人且 `othersAllowed=false` → `voiceprint` 丢弃；
- 已录入声纹但身份未决 → 打断直接拒绝（`identity-pending`）；未录入声纹的设备保留兼容路径，因此不能在该模式下承诺主人专属打断；
- 外放 bleed 且麦克风没压过系统音 → `bleed` 丢弃，同时根据 `audibleForDuck` 触发 duck；
- 主人强匹配或麦克风明显压过系统音 → 通过。

`MediaDuck` 通过系统 `volumedown` / `volumeup` 调音量（不是拖 App 滑块），合成期间 `touch()` 保活、final/cancel/stop 调用 `restore()` 精确恢复原步数。戴耳机没有 bleed 时不触发。

### 3.4 Preselect → Commit 与多路 Grounding

1. **ScreenDigest** 缓存最近画面 hash、OCR、控件和视觉中心；`screen-fast-path.preselectTarget()` 可在 partial 阶段给出本地候选。
2. **Planner 与 Grounding 并行**：`groundScreenshot` 按 `refine` 或 1/2/4/6/9 crop 发起 `runQuorum`，先到/共识即取消慢路；`fuse()` 融合坐标；`groundRefine()` 对规划点局部放大再定位。
3. **Commit 屏障**：真正执行前校验目标 revision 和当前 `displayRevision`；画面变化则重新观察；planner fallback 只用于诊断，不能单独授权点击。
4. **完成守卫**：`TaskState` 记录每批动作的语义和 receipt，`LoopGuard` 拦截重复/无变化；3db1c9e 还要求 grounding 早停必须有可融合的可用点。

### 3.5 翻译管线与 TTS

- **图像字幕**：`captionFrame()` 裁剪字幕区 → `translateCaption()` 流式读译文 → `captionEmit()` 更新 overlay 和 `CaptionSpeechQueue`。
- **视频系统音**：`ensureSystemAudio()` → `SystemAudio` → `AudioCaptions`/`Silero` → `translateText()` → 字幕/TTS；视频静音或无语音时由 `screenCaptionActive()` 回到 OCR。
- **顺序与去重**：`AudioCaptions` 不再在新句到达时 abort 上一句；以链式队列按顺序翻译；`captionEmit` 对重复字幕做相似度去重；`CaptionSpeechQueue` 控制积压和丢弃。
- **停止**：`stopCaptions()` 取消 `LiveCaptions`、`CaptionGate`、`AudioCaptions`、字幕语音队列、`speechTurn` 和 overlay。
- **流式回复**：`speechTurn.sayStream()` 按句合成/播放；`pushReplyStream()` 在模型流式输出时边收边播，`cancelReplyStream()` 在主人打断时停止。

### 3.6 跨 App 与 handbook

- `switch NAME` 在 macOS 调 `applications.spotlight()`（Command+Space → 输入名称 → 等待前台变化），`focus` 只恢复焦点，不点击页面。
- “三指上滑”映射为 `ctrl+up`（Mission Control 键盘等价），`handbook` 要求等待概览、按窗口标题选择并校验。
- `handbook` 目前正在重构为 `app/handbook/catalog.js`（按 app/workflow/topic 检索，带 `domains`、`foreground`、`sources`、优先级和字符上限）与 `sources.js`（记录来源 URL 和可信状态）；旧的 `app/handbook.js` 已改为本地检索入口，不联网、不调用模型。
- 已覆盖微信、小红书、知乎、微博、B站、YouTube、邮件、飞书/钉钉、地图、购物、支付宝、记事本、浏览器、滚动、视频、音量、亮度、切换、恢复等常识规则。

### 3.7 电话、摄像头与画画

- `setCall()` 维护 `callMode/cameraOn/gestureMode/callAssist`；`visualLanes` 把 `screen` 与 `camera` 分开；纯通话和通话协助共用同一个 `Pilot` 但使用不同的 scope、prompt 和工具权限。
- `speakerDirectory` 识别 owner/guest 并聚类同一声音，`bar.js` 显示参会者、支持改名和 Others 开关。
- 摄像头帧由 `CameraCapture` 汇总，`mac-gesture.js` + `GestureTracker` 多帧稳定后映射为选项答案；手势只在需要回答问题时稳定触发。
- `festive-art.js` 目前提供静态 SVG 的 tree/heart/text 与 30 秒自动消退；`name-art.js` 提供名字清洗、逐字询问、确认/重试/取消。笔画引擎和矢量字母仍是下一步。

## 4. 关键提交索引

| 提交 | 主要完成内容 |
| --- | --- |
| `67a68d5` | 新增 AUA 架构与交互总纲文档 |
| `3db1c9e` | 收敛 scoped goals、音频准入、grounded commits、音频/目标边界测试；本轮代码基线 |
| `7703ff9` | 通话协助、手势、自定义名字画画、通话诊断 |
| `a890d4b` | 节日画画、群聊说话人、Andy 自我介绍 |
| `109f2d6` | 电话模式、摄像头对话、通话 goal、第三方语音开关 |
| `4295734` | goal state、快路径、自动 duck、prompt 缓存布局 |
| `9faf5b0` | 应用切换诊断与未落地重规划 |
| `ae16c4d` | 微信搜索/列表控件、切换时机、web 上下文绑定当前标签 |
| `03980a1` | 流式滚动守卫、切换目标校验、扩展 handbook |
| `e250b66` | 用 Command+Space Spotlight 切换应用 |
| `4b0b0e1` | 三指上滑等价 Mission Control |
| `c3954a7` | 停止字幕翻译、键盘/焦点指导 |
| `109cd11` | 翻译有限且可停止、播放 bleed 门控、滚动步骤守卫 |
| `229e7e4` | 用 action/task/turn 模型替换零散守卫 |
| `5338447` | 常驻屏幕语义与任务退出守卫 |
| `a47b532` | 应用切换、滚动 DSL、filler 语音处理 |
| `08a32db` | 媒体播放下的语音和 goal 管线修复 |
| `20c1a36` | 主人声纹校准、系统面板 Escape 处理 |
| `63a0408` | 聚焦目标 App、外放中听主人、限制动作循环 |
| `e3b95ea` | 外放中保留主人语音、恢复 DSML 调用、恢复 App 焦点 |
| `74e080b` | 修复 `CGEventCreateScrollWheelEvent` 的 `wheel1` 参数 |
| `7ac1eb4` | 实时语音预算与预选/预 grounding 点击 |
| `73e929c` | 主人声纹录入、Spotlight 应用切换 |
| `bbb5be9` | 诊断、点击循环保护、Key 缓存 |
| `8dece7b` | 翻译文本流式到字幕与 TTS |
| `522c9dd` | 保留 Pilot 视觉上下文、保护本地凭据 |
| `f218af5` / `555ca8d` / `4b5a666` / `0731f42` | 构建脚本的 GitHub helper 复现、缓存和离线降级 |

## 5. 当前未完成、未提交与风险

### 5.1 工作区状态

- `3db1c9e` 是当前代码基线；本次只提交需求清单与 README 链接，不包含工作区的未提交代码。
- 工作区还有活跃的未提交改动：`handbook` 模块化（`handbook.js`、`handbook/catalog.js`、`handbook/sources.js`）、goal token/blocker（`harness/bus.js`、`pilot/goal-state.js`、`pilot/session.js`、`pilot/task-state.js`）、语音门控与听写窗口（`speaker-gate.js`、`speech-threshold.js`、`dictation.js`、`native-dictation.js`、`audio-captions.js`、`main.js`）以及对应测试。
- 最新全量回归：`/opt/code-server/lib/node --test`，**991 项，986 通过，3 失败，2 跳过**。3 个失败项都是 `voice-interruption.test.js` 中 `ownerGate(...).beginUtterance is not a function`，原因是 `SpeakerGate` 新加 `beginUtterance()` 后，测试 harness 的 `ownerGate` mock 还没同步；这属于进行中的改动，合并前必须修复并重新跑全量。

### 5.2 明确尚未实现或未闭环

1. **纯通话只读屏幕**：`main.js` 的 `secondaryFrame()` 仍要求 `callAssist && cameraOn`；纯通话中 `session` 虽然会传 `{lane:"screen"}`，实际拿不到屏幕帧。
2. **PiP 摄像头小窗**：没有独立可拖动窗口，也没有位置持久化、置顶和悬浮条隐藏时的独立显示。
3. **图标 hover tooltip**：只有原生 `title`/`aria-label`，没有自定义即时显示/移走隐藏。
4. **画画引擎**：圣诞树仍是静态 SVG 动画，不是逐笔 stroke；字母/数字仍是 `<text>`；中文逐字确认已做输入侧，但矢量笔画未做；`showFestive()` 在 callMode 下默认仍画 call surface，不是整屏。
5. **来宾身份完整闭环**：`VoiceprintStore` 有 guests API，但 UI/IPC 缺少来宾录制、列表、重命名、删除；`voiceprintStatus()` 不含 guests；通话改名未全部持久化。
6. **翻译细节**：译文 overlay 固定在底部，未贴近原字幕区域；通话模式未启动系统音翻译；上一帧语音与下一帧的精确队列裁剪、自然英文分段和延迟尚未做完整真机验收。
7. **流式 TTS 延迟**：`pushReplyStream` 阻断已修复，但 `narrator.sayStream` 首块门槛、首次 `listVoices` 冷启动、通话后 `voice-ready` 变慢仍需实测和优化。
8. **动作空间**：`scroll half / page / percent`、`wait_for`、`clipboard read/write`、`undo`、专用 `media/volume/brightness` 语义动作还未全部进入 DSL。
9. **单一事实来源**：goal 已向 Harness 收敛，但 `main.js`/`session.js`/`GoalState` 仍有少量双写旧字段。
10. **handbook 运维**：新 `catalog.js`/`sources.js` 仍在未提交工作区，热更新、用户覆盖、按 App 的回归样本未建立。
11. **回放评测与指标闸门**：有 `eval-replay.js` 和单元测试，但没有覆盖九条需求的统一回放集与 p50/p95 自动闸门。

### 5.3 已知风险

- 现有声纹默认采样窗口约 0.9 秒，因此不能对外宣称已达 150–250 ms 打断；要降低延迟需要在真实噪声场景中重新验证阈值和窗口。
- `MediaDuck` 在 VAD onset 时可能早于声纹确认触发，非主人说话或短噪声时可能多降音量；需在日志中观察 `duck` 与 `audio.gate` 的对应关系。
- `handbook/sources.js` 记录部分国内站点为 `blocked-403`，表示来源页不可直接抓取；handbook 内容不能把不可得来源当成已核实快捷键。
- 3db1c9e 的完整回归是 Linux/Node 22.13 逻辑测试；macOS 真机的权限、焦点、文本输入法和实际点击命中仍未等价于单元测试。

## 6. 下一步优先级

1. 清理并提交当前工作区的 handbook + goal blocker + 语音门控改动，同步 `voice-interruption.test.js` 的 `ownerGate` mock（补 `beginUtterance()`），跑全量 `node --test`、`node --check`、`git diff --check`。
2. 接通纯通话只读屏幕（`secondaryFrame` 支持 `screen` lane），做一个可拖动 PiP 摄像头小窗和自定义 hover tooltip。
3. 按本文 5.2 验收画画：整屏默认、逐笔圣诞树、A–Z/0–9 矢量笔画、中文逐字确认与自动消退。
4. 真机验收语音：外放/耳机/多人声纹、主人打断、duck、连续视频翻译、停止翻译、流式 TTS 首块延迟，并把结果写回指标表。
5. 补全来宾 profile UI/IPC、翻译字幕定位、通话系统音翻译、语义动作和回放评测集。

## 7. 关联文档

- [AUA 架构与交互总纲](aua-architecture-principles_zh.md)
- [本地桌面指令](commands_zh.md)
- [macOS 视觉控制](vision_zh.md)
- [本机运行与本地模型](local_zh.md)
- [内测说明](internal-test_zh.md)
- [隐私和安全](../SECURITY_zh.md)
