# AnyDive 需求与实现对照（非整体验收）

> **2026-12-29 Harness 根因复盘：** 接入同帧局部优先定位（单一截止、慢局部并行扩展）、修正独立眼已核验进度被旧无进展计数器挡住的问题、对齐预热/正式请求的规则与工具前缀。整项任务默认不限时，单环节/Token/重复输入保护仍在。最新旧包的定位分歧暴露了键盘焦点与最终任务名词混淆；已补即时步骤语义与分类暂停诊断。证据及边界见 [按原因归位](common-app-handoff_zh.md#按错误原因归位不把所有问题都写成手册)。不是 Mac 真机或全部需求验收，历史统计不代表本轮覆盖率。

> 2026-12-28 20 点复盘：已定位复制结果被错误交给截图验收、通用确认泄漏、切换 App 验收范围和定位修复轮的问题；代码修复与未验收边界见 [异步动作微循环](async-step-microcycle_zh.md#20-点追加不能把眼的复核工作转交给主人)。

> **2026-12-28 晚间复盘：** 相机开启即常驻只读理解，最短 1 秒请求间隔、一个在途 + 最新帧槽；换语义任务不关闭服务。标记回执静默、验证类问题继续只读回答；纯通话预热不再隐藏 UI。未注册多人通话做临时来宾分组，不能都冒充 owner。见 [相机晚间追加](scene-observation-review_zh.md)。桌面步骤改为页面变化重采、共享复核截止时间、具体澄清及不重放的续接，见 [微循环晚间追加](async-step-microcycle_zh.md)。这是代码与模拟回归，尚非 Mac 真机验收；偶发 TTS 漏读仍需新诊断关联。

> **2026-12-28 长任务报错边界复盘：** 定位/滚动/重复点击等内部暂停统一作为静默状态；两次定位失败后给中枢一个有界澄清或替代路线回合，保留已验证进度；Scroll/Tab/复制不再洗掉定位阻塞。历史回执与当前 blocker/恢复证据分开。见 [长程任务说明第 6 节](long-horizon-steer-queue_zh.md#6-长任务会不会被无法定位这样的提示中断)。这是代码回归，不代表所有故障都能自动恢复或 Mac 真机验收。

> **2026-12-28 长程任务续接：** 同一 Goal 的 Steer、显式 Queue/Stack、验效后的单次异步交接已接入现有微循环。保留选择和进度，隔离未来待办与当前指令；Stop、迟到复核、来源/授权变化及未知副作用仍能阻止自动推进。契约、测试与明确边界见 [长程任务说明](long-horizon-steer-queue_zh.md)。该轮全量 2605 项：2603 通过、2 跳过、0 失败；不是全部需求或 Mac 真机验收。

> 2026-12-27 当前状态：按用户要求已撤回外置 ASR/TTS，只保留 macOS 系统语音；本文较早的安装/外挂测试为历史记录，不是当前入口。当前设置见 [系统语音与迁移](offline-speech-options_zh.md)。

> **逐条核对入口已拆出：[原子需求台账](requirements-ledger_zh.md)**。累计反馈目前拆为 147 条可追踪检查项，每项有代码/回归入口、验收判据和遗留。最新代码覆盖计数由台账生成，不等于通过了真机验收。本文保留历史记录，不直接相加历史 ✅，也不把旧日志当新版 Mac 验收。

> **12/26 续作：** 运行时 Goal 改为 Harness 只读投影；设置/通话的回执恢复增加来源 token 校验；内部版新增脱敏 POST 请求/响应快照。最新机制、验证与缺口见 [多流进展末节](multistream-runtime-progress_zh.md#1226-续作goal-实时投影与可复盘的模型请求) 与 [内部诊断说明](internal-test_zh.md)。下方历史状态不能直接相加为“已完成需求数”。

> **12/26 本次代码补齐：** 独立相机 PiP（执行时自动穿透）、多手势/有界按住/游戏档案、录屏残片发现与另存、按 effect ID 确认的焦点补偿、输入到 POST/TTS 的关联 trace，以及未知声纹不继承来宾身份，见 [实际接线与使用边界](multistream-runtime-progress_zh.md#1226-补齐窗口映射恢复与追踪)。不是只修改台账，也没有把逻辑测试说成真机通过。

> **12/26 后续：** App 打开/切换新增独立的原生前台核验；AnyDive 后面的 remembered app、旧截图和模型 `done` 不再当作成功证据；输入后等待期中断保留未知回执，避免重放。机制与剩余边界见 [原生前台证据与中断回执](multistream-runtime-progress_zh.md#1226-续作原生前台证据与中断回执)。这不是通用应用级完成判定，`GOAL-10` 仍为部分覆盖。


> 状态：持续复盘，更新于 2026-12-26（Asia/Shanghai）
> 分支：`feat/macos-apple-online-fallback`（remote：`fork`，即 `wutaiqiang/AnyDive`）
> 后端代码基线：`c537527 feat(aua): support official Qwen Flash with scoped encrypted credentials`；追加视频设置滚动修复见 §1.4；本轮真机 case、沉浸界面与语音边界修复见 §1.5；请求/TTS 诊断与三层验收见 §1.7；隔空控制初版见 §1.8；启动时间快照见 §1.9；开局规则锁见 §1.10；微信工作流见 §1.11。
> 12/25 晚间真机反馈修复：[缩放、复合画画、本地语音与录屏退出](live-case-fixes-2026-12-25_zh.md)（自动验证与 Mac 实测边界分开记录）。
> 关联总纲：[AUA 架构与交互总纲](aua-architecture-principles_zh.md)

**12/26 续作，不作为交付终点：** [多流持续执行记录](multistream-runtime-progress_zh.md) 更新了 Goal/工作所有权、记忆来源、未知副作用核对、共享截图调度、独立文字通道和流式短字幕；继续补齐了页面翻译/预热取消、外接屏几何、完整 Goal 旁路恢复、带作用域的绘画提交、等待记忆时的取消、游戏观察让路与缓存帧去重，并继续补齐了原生输入互斥/清理屏障、Spotlight 取消、游戏/预选争用、文字 Goal 问题/入栈、历史身份与 Goal 来源，并按十二组列出缺口。下文各历史提交数字不是最新版真机成绩，不能把 ✅ 等同于已录出可展示的 Mac case；看屏/麦克风/TTS 的独立开关和未授权来宾限制没有放松。

本文档逐项记录用户此前提出的需求，以及每项需求是怎么完成的：改了什么机制、落在哪些文件和提交、用什么验证、还差什么。

状态标记：

- ✅ 已实现并已提交，已有代码路径和对应回归测试；仍可能需要 macOS 真机验收。
- 🟡 部分实现，或核心逻辑已落地但边界、UI、性能、真机验证还不完整。
- 🟠 工作区进行中，尚未提交或尚未通过全部测试。
- ❌ 尚未实现。

> 本文从 `95c1df3` 原交付清单逐项复盘，更新至 `750fe25` 后的绘画清除/英文补写、瞬时定位与界面可见性收敛（2026-12-25）。`9f70d59` 是 Harness 增量，`f2d9d2a` 是语音边界/现有引擎优化，`5cc5025` 是对顶层契约及私有真机 case 的进一步修正，不是仅补文档；`c3db7f5` 统一空闲观测复用与通话视觉生命周期；`148f116` 补齐回复流完成 token 和手势上传提示；`c537527` 接入官方 Qwen Flash、北京地址与凭证隔离回归；`1d60d8d` 修复视频设置滚动，`1b03e29` 收敛沉浸交互与语音边界。产品定位是 **Harness 近似全双工**，不是原生音频全双工；流式输入输出不意味着可以向已经发出的普通模型请求追加输入。具体机制与限制见 [本轮增量说明](aua-handbook-harness_zh.md)。

## 12/25 四个演示 Case 增量

追加复核：同事拼音功能的姓名截断、`ü` 丢失、桌面/相机来源及定位圈动画，详见 [拼音与定位圈验收](pinyin-region-review_zh.md)。同音字规则已进入共享系统提示；这是代码/浏览器验收，不代表 Mac 真机发音或 VLM 点击命中已验收。

基于 `57b959a` 定向交付：

| 项             | 实现 / 状态                                                                                                                                   | 验证与遗留                                                                      |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 内测本地录屏   | `case-recorder.js` + `case-recording.js`；internal 与单独 build flag 双门控、分片落盘、停止后 MP4/WebM、只存本机；桌面笔画/游戏光标临时可捕获 | 有真实 Chromium 编码/音轨导出与竞态回归；Mac 权限/多音轨/叠加层待测，不上传主线 |
| 无语音逐轮 RPS | `scene-watch.js` + `rps-judge.js`；显式裁判 Goal，VLM 认拳，本地胜负，稳定确认/去重/预算                                                      | 全部拳型规则、模糊拒判、迟到取消测试；真人 VLM 准确率/延迟待测                  |
| 游戏结算停手   | `game-end-watch.js` + `game-mode.js`；单独 screen consent、区域截取、两次确认、释放后询问、不自动恢复                                         | 阶段/route/epoch/预算/迟到结果回归；结算检测可能误判/延迟，Esc兜底              |
| 视频+桌面录制  | 游戏钉住尊重用户选择，游玩期精简相机/状态区；鼠标光标与桌面画线可入镜                                                                         | Chromium UI 通过；Mac 原生穿透与捕获待测                                        |
| 可选网页视频   | Chrome只读媒体状态 + 有界核验 handbook；不私接页面API、不扩大 DOM 执行权                                                                      | 本地真实HTMLVideoElement采样通过；在线视频精确跳转/音量未真机验收，不稳就剔除   |

四条排练脚本、录制操作和放行表见 [12/25 内测演示](demo-cases-2026-12-25_zh.md)。上述“实现”不代表四条真机影片已经录好；录制需同事在 Mac 上执行。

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
| 电话/摄像头/画画/UI | 通话模式、Andy 人设、一对多、手势、圣诞树/爱心/名字、协助模式、诊断 | `main.js`、`pilot/session.js`、`pilot/camera-capture.js`、`gesture.js`、`gesture-vlm.js`、`visual-lanes.js`、`festive-art.js`、`name-art.js`、`bar.js`、`bar.html` |

### 1.1 对 `95c1df3` 的复盘结论

**方向基本符合，但不能整体判定“已验收”。** 多路感知、单路提交、Goal 证据义务、scope 隔离、VLM 手势直接感知是保留的方向；不能把并发请求本身叫作全双工，也不能用更多提示词替代提交/恢复边界。

本次在 2026-12-25 重新核对私有 GitHub 真机诊断仓库，并取回新增包：共 **132 个诊断包**；按完整记录去重后 15,654 条，剔除 2 条 `testOnly` 后为 **34 个真机会话、15,652 条记录**。记录跨度为 **2026-12-20 至 2026-12-24（Asia/Shanghai）**，最后一条记录是 **2026-12-24 23:47:30**。阅读了问题附近的 Goal/question/ASR/Planner 时序及跨 App 截图；重复上传包不能当作独立失败次数。

这些是**旧构建的历史真机记录**，用于发现问题与构造脱敏回归，不是当前代码已通过真机复测的证据。公开分支不包含私有原始转写、截图、联系人或会话标识；下面仅记录抽象症状与机制。

| 复盘项 | 发现的问题 / 取舍 | 本次处理 | 验收状态 |
| --- | --- | --- | --- |
| partial 与真实动作 | 遗留 `earlyVoice` 路径能在最终句子落定前原生打开 App，绕过统一提交 | 删除主进程的提前启动/截取剩余句路径；final 完整指令统一走 `submit`，保留本地快捷键快路径和预规划 | 自动回归通过；最终前无副作用，真机提速比例未验收 |
| Goal 暂停/入栈/出栈 | id 不变、revision 未失效时，旧写回能重新命中恢复的 Goal | 生命周期转换推进 revision；终态不能被 pause/resume/update/cancel 复活；已完成任务的追加请求创建新 lifetime；空 replacement 不取消原任务 | 新增失败复现后修复，覆盖旧计划、问题、修复与完成回调 |
| 跨 scope 资源/身份 | 历史淘汰会 abort 仍被其他 scope 引用的 Goal；新 intent 使用上一位说话人的投影 | 只淘汰无引用的历史；intent 绑定本次准入的 speaker；已有 ledger 状态优先于过期兼容投影 | 自动回归通过；没有声称消除全部双写 |
| 每句话变 Goal / 反复询问 | 历史分享流程不断进入问题；抱怨回答中断、带“这里”的反馈被弱指代规则并入任务 | 新指令默认替换已保留；正向对话判定优先于弱指代/短片段规则；确认、附和、继续、修正区分测试 | 单元和 Pilot 接线通过；复杂自然语言仍不是完整分类器 |
| 播报截断 / 外放串入 | 历史通话中用户反馈没说完；外放文本也出现在 ASR final，记录不足以还原全部混音真值 | 主人准入 + 有效语义才停播；附和保留；回复 token 防旧 delta 重开；短句身份预热不降授权门槛 | 自动回归通过；必须做新 Mac 录音/误打断率复测 |
| 多次尝试同控件 | 历史记录有同批次/同点/同快捷键拦截与重规划 | 保留 grounded commit、TaskState/LoopGuard、完成/修复 blocker；失败不授权点击 | 逻辑回归通过；历史拦截次数不是当前点击准确率 |
| 视频与屏幕协同 | 历史通话只有进入协助才拿到屏幕，不能假装纯通话已经看到屏幕 | 明确问屏幕时只读取帧、并发采集/真实时间戳/过期配对拒绝；不因此开放桌面 tools | 自动回归通过；权限、网络、帧率待真机验收 |
| 画画落点 | 历史 `surface=auto + call=true` 会落到通话面板，与默认整屏要求不符 | 默认 screen；显式 `surface=call` / 通话按钮才落 call | 路由回归通过；桌面 tree/heart/英文现已接逐笔路径，旧通话/中文卡片仍不是逐笔引擎，见 §1.12 |
| 总线与恢复完整度 | P0–P3 目前主要是事件标签与调用方取消，尚非完整全局抢占调度器；缺 effect ledger | 如实降为部分实现，不用新增标签/提示词冒充完成 | 未闭环，继续列为架构工作 |

### 1.2 逐项功能验收矩阵

“自动通过”只表示当前 Linux 测试中的逻辑与接线通过；“待真机”不表示缺陷已经消失。以下是最终检查清单，详细实现见第 2 节。

| 功能点 | 自动验收依据 | 当前结论 / 必须补的验收 |
| --- | --- | --- |
| partial 预选 → final commit、改口与旧结果隔离 | `voice-interruption`、`pilot`、`harness-bus`、`grounding`、`reply-stream-gate` | 自动通过；Mac 指针反馈、点击命中和改口窗口待测 |
| 声纹、短句、回声/主人打断、duck | `speaker-gate`、`voice-interruption`、`speech-turn`、`audio-gate`、`media-duck` | 自动通过；耳机/外放/轻声/多人必须真机标注，未登记仍是兼容模式 |
| Goal 新建/替换/继续/合并/入栈/问题/完成 | `turn-policy`、`harness-bus`、`goal-state`、`pilot`、`camera-call` | 自动通过；旧 token、终态、防反馈误合并已补；兼容状态仍未全清理 |
| 误操作恢复 | `task-state`、`harness-bus`、`pilot` | effect 台账及具体焦点补偿已接入，恢复前需确认并核验原生前后置条件；发送/付款等不可盲目撤销 |
| 流式回复与播放边界 | `speech-turn`、`reply-stream-gate`、`mac-narration`、`voice-interruption` | 自动通过；首音/连续自然度无当前 Mac p50/p95 |
| 现有 ASR context / 设置音色与试听 | `asr-context`、`native-dictation`、`mac-narration`、`voice-interruption` | 接线通过；不增加供应商，系统安装音色的听感需用户试听 |
| 屏幕/相机并发、只读屏幕、过期帧 | `visual-lanes`、`camera-capture`、`camera-call`、`voice-interruption` | 自动通过；系统权限、网络与真实采样协同待测 |
| VLM 手势与问题绑定 | `gesture-vlm`、`gesture`、`voice-interruption` | 自动通过；仅纯通话明确选项可自动作答，不能据手势授权付款/发送 |
| 截图/视频系统音翻译、顺序队列、停止 | `live-captions`、`audio-captions`、`caption-speech`、`translate-caption` | 自动通过；通话系统音翻译、字幕贴位尚未完成 |
| 微信/邮件等跨 App 与 handbook | `handbook`、`applications`、`shortcuts`、`pilot` | 本地检索/保护规则通过；真实 App 版本与端到端发送流程待复测 |
| 英雄联盟 / 王者荣耀 | `game-profiles`、`game-mode`、`game-motion`、`handbook` | 已接参考 profile、右击/技能键、多手势和有界按住；实际键位需确认，不是自动代打或已通过真实对战 |
| 画画、PiP 与 UI | `festive-art`、`name-art`、绘画路由回归 | 默认整屏及桌面逐笔路径已接通；独立 PiP 已接入；原生拖拽/录制仍待验，中文真笔顺不等同于现有矢量描边；tooltip 已接入 |
| Key、本地诊断与构建辅助 | `mac-vault`、`diagnostics`、`diagnostics-upload`、构建相关测试 | Linux 自动回归通过；Mac 签名/权限/安装覆盖未在本环境验收 |
| 全局性能/费用与优先级 | `harness-budget`、`harness-quorum`、离线 evaluator | 局部预算与取消通过；统一真实回放 ground truth、p50/p95 和 CI 闸门未完成 |

### 1.3 预热、通话与通话＋屏幕：底层复盘增量

`c3db7f5` 保留“多路感知、单路合法输出”的方向，没有另外开启一个常驻 VLM 请求循环。本轮再次核对私有诊断仓库，未发现比 1.1 节统计更新的诊断包；仍不能把旧构建的 case 当作新构建真机通过。

| 复盘发现 | 公共机制修正 | 自动验收 / 边界 |
| --- | --- | --- |
| 屏幕语义读取与 idle prefill 各自抓屏 | macOS idle prefill 复用 `ScreenSemantic` 最近一帧；最多保留 2.5 s 可复用观测，绑定前台 App / display revision；两次不同采样序号的相同画面才预热，重复读缓存不算第二次观察 | 复用测试确认零额外截图；正式点击仍重新取帧并走 grounding/commit，不把预热当点击授权 |
| 预热只认 image hash，取消后仍可能标记 warm | 单飞覆盖抓屏与网络；默认 5 s 截止，失败 5–60 s 退避；就绪 key 包含模型路由、prompt、显示器及通话/协助/相机模式，30 s 后不再沿用本地 warm 标记 | 不配合 AbortSignal 的迟到结果也不能写回；warm 是本地就绪提示，实际 provider cache hit 仍看 usage，不能保证命中 |
| 后台分析取消不彻底 | 用户输入/预规划/暂停撤销预热；语义读取暂停时 abort 在途捕获/分析，同 hash 的新分析不被旧 pending 占住 | 旧分析迟到不能覆盖新摘要；缺失/过期样本只跳过，不另开截图补偿循环 |
| 通话/协助/相机切换的取消边界分散 | 集中推进视觉 epoch/display revision，撤销旧预热、onset、preview、模型请求、挂起问题与旧 TTS；切换前话语的迟到 partial/final 丢弃，新话语照常接收 | 同时覆盖“请求结束但音频还没播完”、权限结果迟到、旧 call finally 覆盖新 call 状态；保留 scope 内 Goal/记忆，不自动重跑任务 |
| 纯通话截图 finally 可能关闭新协助模式的共享采集 | 只读参考使用独立 snapshot（不启用原生全局连续流），仅释放自己的资源；仍遵守屏幕权限、附图预算和无桌面工具约束 | 无权限/超时不伪造图；退出纯通话后不会被旧参考请求 stop 掉共享屏幕流 |
| 相机 fence 未生效；overview/crop 可能跨帧 | fence 以 renderer 到达序号判断新帧；overview/detail 由一次 observation 编码；关相机/清理推进 generation | 保留真实 frameTime；取消/关闭后未交付的图像拒绝返回；双路已有 skew 核验继续保留 |

纯通话开始监听时仅复用现有 transport 的连接预热，**不后台上传相机或桌面**；只有明确屏幕问题才取只读屏幕参考。桌面与显式协助模式才允许空闲屏幕语义/prompt 预热。现有 ASR/TTS 引擎、音色设置与供应商不变。

本轮增加 20 个回归用例。全量结果见 2.10；**截图次数减少与取消机制已由逻辑测试验证，真实端到端提速、功耗、缓存命中率和 Mac 通话稳定性仍待真机验收**。

### 1.4 视频开启后设置无法滚到底

- 原因：通话区与固定高度的设置表单叠加，超过原生窗口的 670 px / 工作区上限；`body` 隐藏溢出，表单滚到底后保存按钮仍在窗口外。
- 修复：设置开启时由 `main` 统一滚动，按真实视口限制高度；设置不再嵌套滚动。窗口请求高度仍取自然内容高度，避免从小悬浮条打开设置后无法扩展；观察子区尺寸变化，切页/退出时重置真正的滚动容器。不关闭或重建摄像头，不调整通话/任务取消策略。
- `test/bar-layout.test.js` 增加 5 项逻辑回归。`scripts/verify-bar-layout.js` 使用真实 HTML/CSS、生产 resize 代码、原生 `BarBounds` 预算与合成视频轨道，验证滚轮到底、保存按钮命中、音色选项焦点、小工作区、切页、退出恢复。旧代码在同一脚本中复现：670 px 视口内保存按钮底部约 953 px。
- 已在 Linux / Chromium 133 验证，不等于 macOS Electron 真机验收。可复跑：`ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-bar-layout.js`。不读取真实 Key、相机或麦克风，不发模型请求。


### 1.5 2026-12-25 真机 case 与沉浸交互增量

本轮重新拉取私有诊断：**154 个包、16,682 条去重记录**，最新记录为 **2026-12-25 10:33:35（Asia/Shanghai）**。只公开抽象结论，不提交转写、截图、联系人、会话 ID 或凭证。以下是新代码的自动回归结果，**不是新构建的 Mac 真机验收**。

| 问题 | 确认 / 修改 | 边界 |
| --- | --- | --- |
| 设置页面移不动，视频开启后滚不到底 | 主面板是唯一 scrollport；新增置顶拖动条，独立于滚动表单和视频。指针捕获触发主进程按系统光标移动窗口；字段仍是 no-drag，拖动不触发提交 | Chromium 真实鼠标/滚轮验证通过；Mac 非激活面板、多屏、缩放与输入法仍待验 |
| 总挡在前台 | 原生窗口收缩为 **64×64**，可见半透明圆球 **40×40**；点击展开、拖动不误展开。实际操作、语音空闲、离开通话面板时收起；设置、未发送文本和待答问题不做离焦自动收起。透明角落透传鼠标，目标与球重叠时临时隐藏，完成只恢复球 | 不只是把 HTML 隐藏；没有全屏透明可点击层。纯文字问答仍恢复可读面板；展开由用户显式触发，不因新状态不断抢焦点 |
| 通话控件过多 | 视频上方只留文字输入/发送；下方保留实时看屏、语音输入、朗读输出、控制/预览、设置、收起、挂断；删除 Gesture/Art 按钮，来宾开关移入设置。视频支持 ± 和拖动缩放 | 摄像头流在缩放/收起/设置时不重启；隐藏预览不代表停止向已配置模型发送相机帧 |
| 说“别念了”后下一轮没有声音 | 日志中短停止被解析为永久关闭朗读；现在短停止只取消当前轮，保留 ASR 和朗读偏好。明确“关闭朗读”仍修改偏好。模型失败也不再连带关掉听写 | 停播后下一轮、挂起问题、失败后重试均有回归；不能据旧日志声称 TTS 引擎自身故障 |
| 主人说话先降低播报，讲完再换轮 | 主人准入后当前 TTS 降至 25%，跨音频块保持；等待最终身份确认期间不回弹音量。完整、非重复、非回声的新指令先停止旧播报/队列并撤销旧回复 token，再异步提交；片段、附和或无效输入恢复旧播报音量，不取消它。明确短停止可立即停。迟到 volume ID 不影响新回复 | 新增主进程回归验证 stop 先于新请求、等待身份时不发全音量包、新请求悬挂不阻塞 final 返回；仍是 Harness 近似全双工，Mac 延迟与多人效果未测 |
| 外放视频时主人漏识别 | 修正 VAD 已允许较强混合人声、声纹缓冲却仍丢弃同一音频的不一致；没有降低身份阈值或把音量当身份 | 新日志仍有系统音 `read-failed`；无足够证据证明外放场景已恢复。**未更换/安装 ASR 引擎** |
| 昵称/来宾管理 | 设置 → Permissions 新增主人昵称、来宾同意后声纹录入、列表/改名/重录/删除，通话中可编辑；客人模板加密保存，不保存录制 PCM。录制 token 隔离重入和迟到授权 | 来宾仅聊天：不能操作桌面、改设置或打断主人；关闭设置时迟到录音请求不能再开麦。录音质量仍需真机验收 |
| Qwen stream failed 与点击失败 | 同一失败出现在双图和单屏，且失败时 completed=0；补充只允许安全机器码/请求 ID 的 SSE 错误诊断，错误流不释放半截工具 | **供应商底层原因未知，未声称已修复 Qwen 路由**。另有 grounding 重规划/单路远距离点位记录；未放宽提交校验 |
| 减号、冗长回答 | 本地 say 输入按语境朗读独立减号、负数/明确算式，不改显示文字、路径、日期或范围；默认回答 1–3 个短句，保留操作与安全约束 | 新供应商和“温柔声音包”未安装；沿用系统音色设置 |
| 屏幕画线/圈注 | 独立 click-through SVG 层，明确本地指令支持线/圈/箭头/框、颜色/方位、上一笔撤销/清除；升级为最多 256 笔 / 4096 命令，按 display 与 revision 校验；ready ACK 只表示准备好，finished ACK 才报告完成 | 支持树/爱心/英文字母逐笔路径（§1.12）；不是任意对象定位或自由手绘；真实 macOS overlay 待验。已支持独立采样帧定位框，连续实时物体跟踪仍未实现 |

回归命令：`node --test`、`ANYDIVE_LAYOUT_BROWSER=/path/to/chromium node scripts/verify-bar-layout.js`、`... node scripts/verify-bar-interaction.js`、`git diff --check`。完整计数见 §5.1。浏览器脚本执行完整生产 renderer（含设置/通话），但 native IPC 使用替身，不能替代 Mac 验收。

本次语音时序补充修复涉及 `main.js`、`speech-turn.js` 和 `voice-interruption.test.js`：原来 final 在身份确认前恢复音量、完整性/去重判断前停播；现在准入和语义判断先行，停止旧音频后才复位播放音量。新增 4 项回归覆盖顺序、片段/重复、放弃输入恢复以及回声不污染去重；相关 5 个测试文件共 **61 项全通过**。没有更换引擎，也没有降低声纹门槛。

### 1.6 按有限场景验收，不按零散按钮判完成

所有场景共用身份准入、Goal/revision、取消和提交边界，不另造互相矛盾的旁路。每组都要验证：**正常完成 → 途中改口 → 打断/取消 → 切模式 → 失败后下一轮可用**；涉及来宾再验证只聊天、不能操作或抢占主人。下表是验收索引，不是“全部已解决”的声明。

| 场景 | 最小完整流程与关键边界 | 当前缺口 |
| --- | --- | --- |
| 文字输入与电脑操作 | 问答、预览/控制、点击/滚动；替换或继续 Goal；旧 revision 不得继续执行，完成即退出 | 有逻辑回归；真实 grounding 命中率与 Qwen 流错误根因未闭环 |
| 语音操作与朗读 | 主人开口旧播报降音量；有效 final 停旧队列后异步处理；附和不换轮，“别念了”不永久关闭朗读 | 顺序回归通过；轻声、中英混说、外放/耳机的识别率和真实停音延迟待测 |
| 纯通话/视频聊天 | 主人和来宾聊天；昵称不反复称呼；明确问屏幕时只读取帧，无桌面操作权限；挂断后旧输出失效 | 身份/UI/权限逻辑有回归；多人质量、模式切换体验与相机延迟待测 |
| 视频＋实时看屏协助 | 相机/屏幕分路取帧，绑定来源与时间；点击仅以新鲜屏幕图为依据；失去权限/切模式时取消旧请求 | 双路与过期隔离有回归；实际点击失败仍需复测；摄像头采样图定位提示已接入；连续实时跟踪、独立 PiP 未实现 |
| 视频外放与翻译 | 系统音只作外部内容，译文顺序播放；主人可介入，来宾/外放不得提交电脑指令 | 队列逻辑有回归；系统音 `read-failed` 未解决，通话系统音翻译未实现 |
| 跨 App 与常用软件 | 微信/邮件等测试草稿：切前台、核对联系人和内容、授权后提交；错误不得靠盲目重复点击弥补 | handbook/提交保护有回归，真实版本流程待验；通用副作用回滚未实现。游戏目前仅手册/只读建议，不是自动对战 |
| 设置、沉浸界面与屏幕标注 | 视频中改设置/拖动/滚动，收起球不遮操作，展开不重启通话；圈线可撤销/清除且穿透点击 | Linux 逻辑/Chromium 回归通过；Mac 原生窗口与 overlay 待验；桌面模板逐笔已实现，中文笔画未实现；自定义 tooltip 已接入 |

逐场景使用 [Mac 真机验收模板](mac-acceptance_zh.md)，记录失败和下一轮恢复情况；不能只验第一轮成功，也不能用七类入口都存在代替端到端验收。

### 1.7 请求/TTS 诊断与宣传前验收

- 共享请求边界新增 `model-request` 生命周期：本地 request trace、路由类别、模型、图片数、HTTP 状态、安全错误码/request ID、headers/首字节/首 token/总耗时；区分用户取消、超时、网络、HTTP 与 SSE 失败。HTTP 错误只读取 16 KiB / 300 ms 的副本，不消耗业务响应正文，不增加动作重试；SSE 错误在 EOF 缺少空行时仍保留完整安全字段，不提交半截工具。
- 本地 TTS 新增 `speechId → playbackId`：区分偏好关闭/语音链路未开而跳过、音色发现/选择、合成重试、播放器实际 ACK、duck 与取消/失败。非流式播报不再吞掉错误；流式失败不用等模型结束才记录。不记录 TTS 正文、PCM、Key 或供应商自由文本。
- 新字段经过 record/export/upload 同一过滤边界；诊断关闭或写入失败不改变业务结果。模型 request trace 与 speech trace 仍分开，**不是贯穿 Goal 的全局 trace**。本地打包可用 Git HEAD 补上构建 SHA；验收用干净已提交工作区。
- 原有 Qwen 历史包丢失错误正文，**确切后端根因仍未知**；不能将余额、限流、多图或网络猜测写成结论。新字段需同事从新分支构建后重测；旧包不会自动补数据。
- [Mac 验收 §7](mac-acceptance_zh.md#7-宣传片之前三层验收而不是看测试总数) 给出自动故障回归、七类真机完整回合和三条宣传排练脚本。主路径连续 10 次只作冒烟，不能据此宣传 p95；拍摄前连续 3 轮完整排练，失败记录并复测，不靠重启/剪辑掩盖。

实现位于 `runtime-diagnostics.js`、`model-error.js`、`model-request.js`、`chat-stream.js`、`diagnostics.js`、`main.js`、`narrator.js`、`narration-playback.js`、`voice-playback.js` 和 `scripts/build-info.js`。新增合成 HTTP/SSE、日志失效、语音选择/播放失败、取消与下一轮恢复回归。详见 [内部诊断字段](internal-test_zh.md)。

### 1.8 隔空控制初版（已接通，Mac 未验收）

- 独立按钮、目标窗口/区域选择、相机预览/校准、虚拟光标、移动/拖动/点击/单键映射已接通。用户先打开游戏；切水果是首个真机候选，不仅限于游戏，也不承诺英雄联盟/王者荣耀实时对战。
- 采用用户确认的混合路线：连续位置在 macOS Vision Worker 本地处理；离散姿态复用配置的 VLM。连续划动无需 VLM；离散手势在预览/操作期间发帧，需显式同意，暂停停止请求。语音不代替该同意。
- 文字与现有 owner 听写保留：`暂停`、`按空格`、`向右移动100`、`向左划一下`、`OK映射为点击` 等有界指令接入同一控制权。新指令先撤销手势/旧 epoch；partial、来宾和迟到的旧 final 不执行，普通 Pilot 不抢鼠标。开局前/明确调整时，更多自然语言走可取消的模型协商/追问与确认提案；可定义最多 12 个会话命名绑定，如 `攻击 → space`。模型建议从不直接执行，不猜游戏键位。
- 预览绝不注入输入；暂停/失焦/真实输入接管/过期/锁屏/故障会释放本模式持有的按钮。文字划动逐段核对窗口并有独立过期释放；恢复回预览，再显式启用。不把 `180 ms` 过期策略写成实测延迟。
- 初版限制：一只手/一个映射、单键非持续按住、映射不持久化、未自动理解任意游戏键位；通话与普通桌面任务仍互斥，但支持现有独立 ASR。自适应仅限显式舒适范围校准与速度相关滤波。

实现见 `game-mode.js`、`game-motion.js`、`game-command.js`、`game-dialogue.js`、`game-ui.js`、`game-tracking-worker.js`、`game-overlay*`、`Gesture.swift` 与 `main.js`。须同事重建带 `motionProtocol: 1` 的 native dylib；此轮未编译 Mac，真机性能、准确率、窗口穿透和权限异常仍待验收。完整边界见 [隔空控制](game-motion-mode_zh.md)；持续键/组合键、多映射、profile、场景理解、通话协同与恢复纳入 [完整设计](air-control-roadmap_zh.md)，设计项不冒充已交付。

### 1.9 软件初始化时间与时区

`system-clock.js` 在软件初始化读取一次运行设备的本地日期/时间、UTC 时间、IANA 时区与 UTC offset，不硬编码北京、不查询 IP 地理位置、不轮询。不可变快照带「仅启动时观测，不是后续请求的当前时间」标签，供 Pilot（含 DeepSeek/Qwen 桌面/通话）与 DeepSeek 文本请求复用；识别手势无需时间信息。帧租约/取消/延迟仍用单调时钟。

已测上海跨午夜、纽约夏令时/冬令时、印度半小时时差与 UTC；启动后修改系统时间/时区不会自动更新快照，重启应用才重新读取。这不是实时钟或定时任务功能。

### 1.10 开局一次确认，游玩期间锁定规则

- 开局前收集真实键位和需求，支持一次提出/确认多个语义绑定（会话合计最多 12 个）及一个可选手势映射；程序展示每个实际动作签名，整组验证失败不部分保存。
- 「开始游戏」只锁定规则，不启动游戏、不注入输入；手势启用也锁定。游玩未知指令不调用协商模型、不弹追问、不暂停现有手部控制。已配置绑定与明确短指令仍走同一个输入出口。
- 普通暂停、丢手、失焦和恢复预览保留锁；只有「暂停并调整规则」解锁。目标/映射/校准都受主进程锁保护，不只是禁用表单。撤回帧共享同意永远可用；撤回后不能从旧预览恢复上传。
- 自动回归覆盖锁定/解锁、文本-only 开始、待确认禁止开始、批量原子校验、旧 VLM 和权限撤回、owner final、真实 renderer 按钮。Mac 开局体验与延迟未验收。

### 1.11 微信任务化 handbook

- 联系人、群聊、表情和语音按任务+可信 App 身份检索，而不是每轮附整本手册；付款/恢复/跨 App 约束仍优先。修正“把链接发到…”跨 App 命中。
- 联系人：全局搜索与聊天记录分开，同音/同名有限重试且消歧；群聊：核对完整群名与可见成员/上下文，不误把个人或历史消息当群。
- 表情：选择可能立即发送，授权检查放到点击前；发送后核对气泡/错误指示，不再补 Enter 重发。保留已有草稿，仅处理 Agent 自己的草稿。
- **微信语音录制发送尚未实现**：复用现有能力先找到正确聊天，再交给主人录制；不将 TTS 外放当语音消息，不静默改发文字或发起语音通话。这是流程提示与检索增强，不是新增原生录音通道，也不是真机成功率承诺。

详见 [微信工作流与真机验收](wechat-workflows_zh.md)。

### 1.12 桌面逐笔绘画与事务兜底

- `ink-art.js` 提供原创中心线 A–Z/a–z/数字和简单标点路径、圣诞树与爱心；圣诞树现为 29 笔红绿主题，带红色圣诞帽、白帽沿及绒球。模板本地生成，不为每笔请求模型。`ink.js` 按顺序展开笔画和显示笔尖，不是静态字形淡入。
- `screen-ink-window.js` 按绘画请求分组，区分 ready/play/finished；新请求或主人新任务撤销未完成整幅，保留更早完成图案。停止/撤销/清除都拒绝迟到与重复回执；来宾不能绘画或撤销。
- 最大 256 笔、4096 指令、新动画 30 秒；非法路径和超预算替换不破坏旧状态。窗口创建/IPC/渲染错误、准备或完成超时都销毁故障窗口，下轮重建，不假报成功。
- Node 和生产 Chromium 回归覆盖逐笔、笔尖、清除中断、减少动画、大小写路径、显示器变更及 video+screen 路由。Mac 穿透点击/多屏/Spaces 未验收；连续视频跟踪、中文笔画、任意构图规划与自由手绘仍未实现。

用法和准确撤销语义见 [桌面逐笔绘画](screen-drawing_zh.md)。

### 1.13 普通后端的连续交互与 Chrome 结构参考

- 主线是普通请求式后端＋Harness；非流式后端也能并行收集输入/预热、及时取消和连续反馈，但真实回答要等模型产出，不能将 loading 当作首字/首音。全局抢占调度、完全单一事实来源和通用回滚仍未完成，见 [边界清单](harness-boundaries_zh.md)。
- 旧 `WebDigest` 是 HTML 源码摘要，不是登录后的运行时 DOM。本轮增加默认关闭的 Chrome 页面结构实验设置，固定只读程序与截图并行；没有 DOM 点击/私有 API 重放，没有新供应商/凭证。
- 仅正常 Chrome/Canary 当前标签；过滤输入值/编辑区/隐藏节点，URL 去 query/fragment，不读 Cookie/存储。350 ms 截止、单飞、失败退避、任务/模式/前台变更与撤权屏障；失败回退截图。参考是不可信异步局部数据，不作为坐标或提交证据。
- Node 与 Chromium 合成回归通过；Mac AppleScript/浏览器权限及准确率/延迟收益未测。尚未接通 CDP、扩展连接器和官方业务 API，详见 [浏览器通道](browser-reference_zh.md)。

### 1.14 本轮日志复盘、绘画与定位/UI 收敛

- 私有真机记录确认运行 `750fe25`；清除语音转写正确，实际遗漏了新笔画层；上方补写英文掉到普通模型分支。现在统一桌面笔画所有权，旧 call 装饰保持独立，英文补写走本地受限模板。
- 新增 10 类简笔画、大小写完整字库回归、固定方位、缺内容的一次询问、按图案清除与 10/30 秒/手动保留。时间从完成回执起算，旧计时器不能清掉新图案。生命周期诊断只新增阶段/计数等有界字段。
- 定位提示是独立只读通道：桌面 3 秒，摄像头同一采样图＋框 5 秒；轮次/来源/模式/显示器隔离。不是连续实时跟踪，也不是自动操作授权。见 [定位边界](visual-location_zh.md)。
- 通话栏给“设置”“收起”加文字；实时看屏明确已开启/已关闭并有自绘 tooltip；悬浮球使用现有 Logo、有底色及轻微呼吸光，减少动态效果时不闪烁。真实原生点击穿透/提示位置仍待 Mac 验收。
- 权限页按主人/来宾分组，每人的昵称和声纹就近放置；来宾列表及新增录入按需展开。重录同意按来宾分别确认，录入进度不再串到主人栏；通话中改名不重启相机/监听。350 px 窄窗口布局与滚动有 Chromium 回归，实际 Mac 仍待验收。
- 后续真机记录仍是 `750fe25`：同一句画树请求在声纹判为非主人时掉进聊天分支，模型错误解释为“通话不能画”；身份匹配后桌面路径可以触发。现在本地绘画/定位请求在非主人状态给出真实权限提示，不发模型、不偷偷提高权限；日志保留脱敏的角色枚举。声纹误拒绝率尚未解决，不能靠降低阈值宣布通过。
- 日志中的“你能框出 那个吊灯的位置”此前只得到模型文字，未调用标注层。现已纳入只读定位入口回归；多盏灯歧义/缺失/低置信度不猜框。生产 VLM 与真实 Mac 框位置仍未验收。
- Bar 和通话工具栏共用一个“退出”按钮，调用现有应用退出/历史写入/资源清理流程；IPC 仅接受 Bar 主 frame。收起仍保留通话，挂断只结束通话，退出才关闭应用。

### 1.15 基础交互修复：身份、语义路由、Goal 与窗口生命周期

本轮复盘的最新私有诊断记录截至 **2026-12-25 15:17:16（Asia/Shanghai）**，运行构建仍是 **`750fe25`**；代码基线为 `c28dbc8`。以下是待同事构建的新代码，不能把旧日志当作修复后的真机效果。公开文档只记抽象结论，私有转写、截图与诊断包不纳入提交。

| 日志 / 代码证据 | 公共机制修正 | 验证边界 |
| --- | --- | --- |
| 主人转写正确的点击/窗口请求仍被判聊天，最终请求没有桌面 tools | 去掉以“我/你/这”开头就降级聊天的规则；只读反馈仍无 tools；最终 speaker 按轮次冻结，partial 预规划不再改写已准入 actor | `turn-policy`、`camera-call` 覆盖来宾→主人、异步 actor、旧问答上下文和实际 mock click；不降低来宾权限 |
| 相对滚动几十毫秒就被报完成，没有观测效果 | 有屏幕时不再执行“当前鼠标位置直接滚轮”的 shortcut；送入视觉规划/后验观察路径 | 接线回归；真实焦点、滚动区域与效果待 Mac 验收；不能据此宣称滚动成功率 |
| grid 多路在 800 ms 截止前未形成有效点；planner 与 grounding 独立抓图 | 同一张 planner 帧供全图参考/裁剪；并发预热一个目标中心 zoom，grid 未验证时最多等有界恢复结果 | 不执行 planner fallback，不绕过 `verifiedPoint`；额外 API 成本与真实延迟/命中率未测 |
| 声纹沿用早期片段匹配/不匹配，完整话语到达后未及时刷新 | PCM、采样率、样本计数同批快照；新增足够 PCM 时 final 等一次刷新，沿用现有 90 ms 准入预算 | 不降阈值、不缓存永久 owner 信任；真机短句/外放误拒绝仍未闭环 |
| 被身份拒绝的输入看起来像 ASR 没听到 | 转写、身份准入、最终路由分开记录：`voice-transcript`、`voice-admission`、`task-route` | 同一脱敏/export 边界；无 PCM、embedding、昵称或 Key 新字段 |
| 自然停顿被抢答，半句新建 Goal | 总静音预算按短命令/聊天/未完句区分（420/600/850 ms），扣除已在 VAD/ASR 等过的时间；悬空主语/量词继续缓存；纯通话和预规划同样不处理未完句 | 数字是策略值，不是实测响应时间；语言启发式仍需真机校准，不是完整语义 endpoint 模型 |
| 新游戏话题被修正前缀并入旧点击任务 | 修正口头填充词与自包含新请求分开；新话题默认替换；明确改选、继续/合并仍沿用旧 Goal | 覆盖纯通话→协助恢复旧 scope 后的新目标；不是通用语义相似度分类器 |
| 通话离焦/播报结束后自行收起；用户无法持续打字 | 通话只在显式点击时收起；新增会话级“固定”输入面板；执行/截图临时原生隐藏，结束不抢焦点恢复；屏蔽晚到的语音隐藏 timer | `bar-presentation` 和生产 Chromium renderer 回归；macOS 原生避让与输入法待验 |
| 切水果请求仍走通话规划，诊断里未进入 `game-mode` | 通话栏显式“转隔空控制”，以及 owner 的“开启游戏模式 / 进入隔空控制 / 打开手势追踪”进入同一设置入口；明确离开通话后选区域/映射、预览、单独启用 | 普通“玩游戏”不自动授予相机/鼠标控制；开启设置不等于追踪已运行，native tracker 仍待同事构建和真机验收 |
| 摄像头裁判要反复口头触发；模型许诺一直看却无调度器 | 模型上下文明确 `request-snapshot`、无自主观察/手到鼠标追踪，禁止声称已经启动 | 本节提交时未实现；本轮显式入口见 §1.16，仍不把隔空鼠标模块测试冒充自然语言自动裁判已验收 |

自动验证见 §5.1。未改变现有 ASR/TTS 供应商；正式输出/动作仍要过 final 准入，稳定 partial 只作可撤销预规划。默认用户可见回复收敛为一句短句，必要不确定性最多两句。

本节提交时持续视觉任务的下一步契约（后续有限实现见 §1.16）：显式观察目标与 scope/revision；帧身份与有效变化过滤；单飞/latest-only 合并；区分同一局重复帧与真正下一局；结果/副作用回执去重；owner 输入、停止、切模式撤销；旧结果不得播报或执行。不能靠持续重发同一截图来模拟流式交互。

### 1.16 可试用本地语音与显式持续观察（2026-12-25 历史记录）

**当前状态（2026-12-28）**：本节记载的 sherpa/Kokoro，以及后续试用的 Qwen3-ASR / FunASR / CosyVoice 入口均已按要求撤回，不能再按本节配置。Mac 原生语音使用 Apple Speech / 系统音色；[实验模型清理说明](experimental-speech_zh.md)提供显式确认的安全卸载入口，不自动删除外部环境。下文旧引擎的 Linux 冒烟结果仅为历史记录，不代表当前入口或 Mac 真机验收。

本轮从 `2831d3f` 继续开发。私有仓库最新记录仍运行 `750fe25`（北京时间 2026-12-25 15:17:16），没有新 Mac 真机验收结果；不将 Linux/Chromium 测试冒充旧 case 已真机修复。

- **当时的本地语音接入（现已撤回）**：曾试用 sherpa-onnx 2.0.4 / Paraformer bilingual INT8 与 Kokoro v1.1-zh INT8；ASR/TTS/任务后端独立。现行配置见 [系统语音与旧配置迁移](offline-speech-options_zh.md)。
- **仍复用统一语音边界**：本地 ASR 接 `NativeDictation` 的同一声纹/回声/final callbacks；TTS 分进程复用 `Narrator`/`SpeechTurn` 的顺序、duck 与取消。取消 TTS 不关 ASR，下一轮可重建；不自动转云端，不降低 owner 门槛。
- **修复 final 后静音卡住**：`NativeDictation.flush()` 的 settle 扣掉已过去的端点时间，即使 PCM 完全停了也不会永远按旧 quiet 计数重排。
- **持续相机观察已有限接通**：明确指令“持续观察：<目标>”创建独立 Goal；帧推动、单飞、静态帧限频、两次语义确认、事件去重、中性状态重置、owner/模式取消、3 分钟/90 请求预算。相机上传到所选 VLM；只看和回答，绝不因此控制桌面。
- **诚实边界**：普通“你当裁判”等任意自然语言不会自动建立观察 Goal；没有持续桌面动作 Goal、通用 effect ledger、通话系统音翻译或自主游戏对战。本地引擎的 Mac 实际识别/播放质量仍待测。
- **真实引擎冒烟**：Linux 校验/加载 Paraformer 与 Kokoro，跑通 final、103 音色 PCM、取消后 ASR 存活与下一轮合成；TTS→ASR 合成测试仍有混读错误，不是真人准确率验收、不保证胜过 Apple。
- 全部反馈与 GitHub case 的验收索引见 [2026-12-25 case 复盘](case-review-2026-12-25_zh.md)，不只跟踪新语音功能。

### 1.17 系统外放音 ASR：跨模式统一（2026-12-25 增量）

基线 `ba781ca`。私有诊断最新仍为 `24bef8f`，没有更新构建的真机记录。旧包有音频已到达后 `read-failed` 的记录，但不足以判定每次 native 故障原因。

- **确认缺口**：系统音依附截图流；通话启动跳过系统 ASR；原生 PCM 每包不足 480 点的尾部被丢弃，小包可能整包无效，影响 ASR 和外放包络判断。
- **独立采集**：`Screen.swift` 分别持有音频流/截图流，音频只注册 audio output，不产桌面 JPEG，不因视觉 lane 停止而停掉。不额外启用摄像头；缺少既有录屏权限时记 unavailable，不弹权限/影响麦克风。
- **统一入口**：桌面、浏览器视频、通话、视频+看屏、游戏语音在开启语音监听时共用系统音通道；显式开启字幕也可单独运行。所有监听/字幕关闭后停止，不是 App 常驻就一直录音。移除显示器后选有效 display。
- **分帧/恢复**：24 kHz PCM 跨包拼接为 480 点/20 ms 帧，再同时供包络和 ASR；断流重启不拼旧尾包。采集最多退避重启 3 次，ASR 最多重试 5 次（不再只有翻译模式可重试）；停止会撤销旧启动、PCM、在途译文，晚到结果不能复活。
- **引擎/权限**：显式本地 Paraformer 同时可用于系统音，否则沿用 Apple；系统音与主人麦克风为独立 recognizer。外放仅供 echo 判断与显式字幕/翻译，不进入 owner 指令 callback、不自动调用桌面工具、不每段都触发模型。
- **诊断**：分别记录 capture/实际 PCM/recognizer ready/partial-final 字数、native stage/code/callback/sample 数；静音无帧记 waiting，不凭无帧断言权限损坏。不上传媒体原文、音频或 native 私有报错字符串。
- **验证**：全量 Node **1319 项 / 1317 通过 / 2 跳过 / 0 失败**；最终音频专项 **54 项全通过**（包含显示切换时清旧包络的增量），格式与 `git diff --check` 通过。
- **边界**：新增分片/尾包、FFI 旧读隔离、启动取消、多模式、有限恢复、无权限与脱敏测试。Mac 原生行为仍待同事构建/真机复测；此次新增 `Screen.dylib` 导出，旧库不能验收新代码。系统混音不等于电话 App 独立音轨、双向电话翻译或原生音频全双工。

验收矩阵见 [Mac 验收 §13](mac-acceptance_zh.md#13-系统外放-asr跨模式增量mac-均未测)。

## 2. 需求与实现对照

### 2.1 产品定位与输入输出模型

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| AnyDive 是 AUA：任意终端可做 computer-use / anything-use agent，macOS 为主力 | ✅ | 写入 `aua-architecture-principles_zh.md` 作为最高指导原则；macOS 主进程、Pilot、语音、视觉、动作共享一套 Harness 和 actions | 文档与代码结构一致；跨平台仍沿用原有桌面端实现 |
| 输入是音频/图片/文字，输出是回答/动作/音频 | ✅ | 音频经 ASR 或系统音 ASR 转文字，与屏幕/摄像头帧进入模型；模型输出回答并流式转 TTS 或产出桌面动作；`main.js`、`pilot/session.js`、`narrator.js` | 主链路已有测试；端到端延迟仍需真机日志统计 |
| 音频与文字强绑定：输入音频转文字，输出回答转语音 | ✅ | 输入链路 `speech-turn.js` / `mac-speech.js` / `audio-captions.js`；输出链路 `speechTurn.sayStream()`、`pushReplyStream()`、`CaptionSpeechQueue` | `pushReplyStream` 已不再被听写状态阻断；`narrator.sayStream` 首块门槛和冷启动仍需实测 |
| 语音分两路：控制者语音 + 外部语音（他人/电脑外放）；输出侧触发 TTS 即播放 | 🟡 | 麦克风链路与系统音链路分离；`audio-gate.js` 联合声纹、bleed、echo、系统音 ASR；外部音只用于翻译/回声判断，不直接成为指令 | 外放时主人识别与打断需真实音频回归；最低可评估声纹窗口为 0.5 秒；不代表完整识别/停播延迟，150–250 ms 打断指标未验收 |
| 最高原则：快、准、狠；尽量 1 秒内，暖路径 0.5 秒 | 🟡 | `harness/budget.js` 设单轮预算；partial 预规划 + 空闲 prefill + 稳定前缀缓存 + ScreenDigest + `groundCache`；流式 TTS | 有架构和部分指标，但还没有完整的 p50/p95 真机报表与自动闸门 |

### 2.2 语音输入、声纹、打断、duck 与记忆

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 识别主人声纹；其他人/电脑外放不触发打断 | 🟡 | `voiceprint.js` 本地声纹 embedding + 加密存储；`speaker-gate.js` 多 profile 匹配；`main.js` 的 `ownerGate()` 接入 `profiles()` 和 `classifyMic()`；区分 owner/guest/unknown | `audio-gate.test.js`、`voice-interruption.test.js`、`voiceprint.test.js` 覆盖核心逻辑；macOS 真机仍需验证不同音量、回声和混响 |
| 主人打断必须实时响应 | 🟡 | `armBargeIn()` 的 120 ms 定时器只复查当前 partial/问题/主人准入，不再单凭 VAD 停播；附和/继续听保留播报，有效修正才撤销回复 token；动作仍走 final/commit | 语义边界与问题生命周期回归已过；120 ms 和 0.5 s 都不是实测端到端指标 |
| 上下文管理、记忆 | 🟡 | `pilot/working-memory.js` 保存当前目标、动作、补充和未完成项；`pilot/memory.js` 保存近期对话；goal ledger 记录 scope 内历史、问题、阻塞；记忆摘要异步执行，可被新语音取消 | 桌面与通话 scope 隔离已加入；仍需用长任务和多人对话案例验证不串话、不丢失 |
| 支持主人/来宾身份、通话中改名、主动称呼 | 🟡 | `speaker-directory.js` 聚合同一说话人并维护 owner/guest 标签；`voiceprint.js` 提供 owner + guests 存储 API；设置中可在通话期间编辑主人昵称、录入/改名/删除来宾，模板加密保存；称呼沿用对话上下文，不要求每句话叫名字 | profile UI 与 IPC 已接通，迟到录音授权有回归；多人归并、录入质量与自然称呼仍需真机验收 |
| 视频外放时仍能识别主人语音 | 🟡 | `audio-gate.js` 把声纹身份与包络/系统音分开：主人高置信匹配且麦克风压过系统音时可通过；外放时不因 `playing=true` 直接关掉声纹；`main.js` 在 `ensureSystemAudio`/`ensureSystemSpeech` 下采集系统音和回声 | 核心策略已实现；macOS 外放、戴耳机、噪音、多人同时说话仍未真机闭环 |
| 主人说话时自动降低外放音量，说完恢复 | 🟡 | `media-duck.js` 用系统媒体键降低/恢复音量；`audio-gate.audibleForDuck()` 结合 bleed、score、recentBleedAt；`main.js` 在语音开始/partial 时 `duck.touch()`、final/clear/stop 时 `restore()` | `media-duck.test.js` 和 `audio-gate.test.js` 有测试；VAD onset 早于声纹确认时可能提前 duck，需真机调阈值和时机 |
| 第三方语音开关 / 一对多通话 | ✅ | 来宾聊天开关已移入设置，控制 `othersAllowed()`；`speaker-directory` 维护多个 guest；允许来宾说话不等于允许打断 TTS（`audio-gate` 的 `purpose="interrupt"` 单独判断） | `camera-call.test.js`、`speaker-directory.test.js`、`audio-gate.test.js` 覆盖；多人声纹归并准确率待真机评估 |
| ASR 同音字/多音字处理：拼音搜索、不确定主动询问 | 🟡 | `asr-phonetics.js` 生成原文/紧凑拼音/带空格拼音候选；`session.js` 的 `phoneticHint()` 注入提示；微信/联系人 handbook 要求最多尝试两种拼写，仍不唯一就用 `ask_user` 列出可见候选 | 规则和 handbook 已有；需要在真实微信/联系人搜索中验证召回、误匹配和询问时机 |
| 模型上下文与记忆使用得不好 | 🟡 | 在 `session.js` 注入结构化工作记忆、goal 约束/历史、屏幕摘要和语音起点参考图；稳定前缀布局让前缀缓存可复用；通话和桌面用不同 scope | 仍需以真实长任务日志检查 token 使用、上下文丢失和摘要串话 |
| 语音灵敏度与短指令 | 🟡 | `beginUtterance()` 保留最多 300 ms 前导；VAD 预热声纹；最低可评估 0.5 s，新增短片段用完整身份门槛；普通 onset 0.5、受保护时 0.6；缓存可重判、旧 verdict/旧 final 不覆写新句 | 单测已覆盖前导、guest 优先、饱和缓存和迟到结果；没有用放松身份阈值冒充灵敏度改善，真机录音仍需测 |
| 输入反馈不等于替换 Goal | ✅ | “嗯、对、继续说”保留播报；当前问题的短回答按问题身份处理；带“这里”的抱怨不会仅因指代词并入旧目标 | `speech-turn`、`voice-interruption`、`turn-policy`、`camera-call`；复杂语义仍需真实样本 |
| 只优化现有 ASR，不增加供应商 | 🟡 | Apple `setContext()` 接入最多 24 条有界短语：主人称呼、最多 4 个问题选项、常用 App；提示失败照常收音 | `asr-context`/`native-dictation` 接线测试通过；没有更换 ASR 模型，真实识别率收益未验收 |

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
| 建立总线（harness），组件流式处理，总线做调度与规划 | 🟡 | `harness/bus.js` 实现事件发布/订阅、P0–P3 lane、intent/revision、`AbortController`、cancel、budget、goal ledger、history；`main.js`、`session.js`、`visual-lanes.js`、`media-duck` 已接入 | `harness-bus.test.js` 覆盖 scope、revision、取消、goal 转换；旧组件仍在迁移；`publish` 并发调用订阅者，lane 主要是标签，不是完整全局优先级执行队列 |
| 桌面任务与通话/多说话人上下文隔离 | ✅ | `bus.js` 支持多 scope；`session.js` 定义 `goalScope()`、`callScope()`、`beginConversationScope()`/`endConversationScope()`；`main.js` 提交 intent 时传入当前 scope；挂断 `endCall()` 递增 `callEpoch` | `harness-bus.test.js`、`camera-call.test.js`、`pilot.test.js` 有 scope 用例；需真实挂断/重拨/协助切换验收 |
| 多路流水线不互相抢执行，旧结果丢弃 | ✅ | 每个 intent 带单调 revision；异步结果校验 `harness.isCurrent()` 或 goalToken；父请求取消时 `runQuorum` 不等待慢路；打断通过直接取消独立处理，不等待主规划；尚非全局抢占调度器 | 单元测试覆盖；仍需日志观察复杂并发交错 |
| 单一事实来源 | 🟡 | 目标状态向 `HarnessBus` 收敛；`GoalState` 是兼容投影；相同目标的已有 ledger 不再被旧投影状态覆盖；生命周期统一失效 token | `session`/`main` 里仍有少量旧 goal 字段写入，完全消除双写还需要下一轮清理 |
| 常驻屏幕语义 + 空闲预热 + prompt 缓存 | 🟡 | `ScreenSemantic` 作为 macOS 空闲截图来源，prefill 复用近期观测；稳定双采样、上下文 key、单飞、截止、退避、取消后拒绝写回；`WebDigest` 预热沿用 | 新增零重复截图/过期/取消/模式/失败预算回归；命中率、功耗和实际响应延迟待真机 |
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
| 通话/视频通话实时翻译 | 🟡 | §1.17 通话/桌面共用独立系统混音 ASR，由显式字幕链翻译；移除 `callMode` 不启动系统音的例外 | Mac 未验收；不是电话 App 独立音轨/双向翻译，也未提供统一的摄像头/通话 `TranslationSession` |

### 2.7 跨 App、快捷键、动作空间与 Handbook

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 切换软件走 Command+Space 搜索 | ✅ | `applications.js` 的 `spotlight()` 打开 Spotlight、输入应用名并等待目标前台；`switch NAME` 使用该路径；`e250b66` 明确把 macOS 切换统一到 Command+Space | `applications.test.js`、`pilot.test.js` 和切换诊断覆盖；真实 Spotlight 延迟需观察 |
| 用 Command+Space 切换/聚焦时不能把监听或当前任务打断 | 🟡 | 应用切换走 `spotlightProgram()`，切换后 `awaitFrontmost`、`scheduleWebPrewarm` 并检查前台；`focus` 只激活窗口，不点击页面；语音/听写与前台切换解耦 | 需要真机验证 Spotlight 抢焦点时听写不中断、任务不误判为操作失败 |
| 三指上滑进入 macOS 切换界面 | ✅ | `shortcuts.js` 将“三指上滑/调度中心/Mission Control”映射到 `ctrl+up`（macOS 键盘等价），`handbook` 要求 `ctrl+up` 后等待概览、按标题选窗口再校验 | 现有实现走键盘等价而非合成触控板手势；需要真机验证快捷键可配置性 |
| 监听/回复完成后悬浮 UI 自动隐藏或让位 | ✅ | `visibility.park()` 在听写空闲/指针动作时收纳悬浮条；回复结束 1.2 秒后 `voiceHideTimer` 自动 park；通话模式按条件保持可见 | 已有窗口/可见性测试；不同多屏和全屏应用下需真机确认 |
| 切应用后先确认前台，不能继续向旧窗口发键 | ✅ | `TaskState.verifyOpen()`/foreground 检查；`session` 在切换后 inspect；`9faf5b0`、`ae16c4d` 记录 switch 诊断与未落地重规划；失败最多重试一次 | foreground recovery 回归用例已通过；Spotlight/Mission Control 的真实切换时序仍需真机验收 |
| 常见键盘操作：音量、亮度、媒体键、播放暂停、窗口/标签 | ✅ | `shortcuts.js` 实现 volumeup/volumedown/mute、brightnessup/brightnessdown、媒体键；DSL prompt 指导用 space/方向键/PageUp/PageDown/primary+=/- 等；`main.js` 接入 systemMedia | `shortcuts.test.js`、`mac-keyboard.test.js` 等覆盖；亮度/音量真机行为需确认 |
| 滚动按人的阅读顺序，不要直接滑到底；上移/下移 | 🟡 | `handbook` 规定 300–600 小步滚动、确认再继续；`task-state.js` 有 `scrollIntent()`/`scrollViolation()`；`74e080b` 补全固定 `wheel1`，`c487c6c` 改为固定签名的 `CGEventCreateScrollWheelEvent2`，发送前读取事件类型、像素轴及位置；`51f70ee` 恢复仅滚轮的 HID 投递入口 | 同事反馈曾真机复现旧声明造成的错轴，该声明已修正；较新固定签名构建仍出现“不移动”，不能混为旧 ABI 缺陷；HID 恢复待同机验收，不能标作修好；`scroll half / page / percent` 等语义动作尚未全部进 DSL |
| 地图缩放、页面缩放 | 🟡 | handbook 指导地图用 `primary+= / primary+-` 或可见 +/-，页面缩放使用浏览器快捷键；`zoomRegion` 用于视觉定位局部放大，不是页面操作 | 需要补明确 DSL 语义动作并在高德/百度地图真机验证 |
| 亮度调节失败 / 不随便点屏幕聚焦 | 🟡 | `shortcuts.js` 已有 brightnessup/down；focus 规则和 prompt 已改；handbook 明确优先系统亮度键 | 真机未验收；如果视频画面亮度是 App 内调节，需要额外区分 |
| 网页版/本地 App 区分（如小红书） | 🟡 | `handbook/catalog.js` 定义小红书“网页版”走 `open_url https://www.xiaohongshu.com`，普通“打开小红书”优先本地 App；`open_url` 与 `switch` 分开 | catalog 已提交并有本地检索测试；需真机确认本机未安装时的行为 |
| 微信搜索联系人用拼音/同音字、候选不唯一时主动问 | 🟡 | `handbook` 微信条目 + `asr-phonetics` + `session.phoneticHint()`；联系人搜索最多两次拼写，仍不唯一就 `ask_user` 给可见候选 | 已有单测与提示词；需用真实姓名/多音字案例验收 |
| 知乎回答时间、每天使用软件的常识 | 🟡 | `handbook` 包含知乎时间戳、微信、小红书、微博、B站、YouTube、淘宝/京东、支付宝、地图、备忘录、浏览器、邮件、飞书、滚动、音量/亮度、切换、误操作恢复等条目；`handbook/catalog.js` 按域名/前台 App/任务词检索，保留来源记录 | 模块化及检索测试已提交；部分国内来源被拒绝访问，不能当作已核实快捷键；真实 App 仍需验收 |
| 小红书复制链接 → 切微信 → 找人 → 发送 | 🟡 | handbook 给出工作流：复制已验证链接，`switch 微信`，搜联系人并核对聊天标题，粘贴，再按明确授权发送；应用切换与焦点校验已有基础 | 多步骤本地 checkpoint 还没有完整实现，仍依赖模型规划；必须真机跑通并加回放样本 |
| 转账/收款/下单等高风险动作 | 🟡 | handbook 与 DSL prompt 要求核对收款人、金额、商品、地址，发送/支付前确认；输入风险检查保留；搜索/准备草稿不是授权发送 | 当前提示词/检查不等于完整交易授权 UI 或通用补偿系统；不能声称已覆盖所有资金操作或任意回滚 |
| 剪贴板、wait_for、undo 等动作空间扩充 | 🟡 | 已有 `open/open_url/switch/focus/move/click/double/right/down/up/drag/scroll/press/hotkey/keydown/keyup/release/type/paste/sleep/wait/inspect/observe/display/label/box/circle/highlight/line/arrow/clear/delete/done`；`paste` 用 Unicode 注入；`task-state` 有恢复提示 | `scroll half/percent`、`wait_for`、`clipboard read/write`、`undo`、`media`、`brightness/volume` 专用语义动作尚未全部成为一等 DSL 动词 |
| 核心逻辑修复：滚动已规划但页面不移动 | 🟡 | 采用固定签名、发送前 native event 回读；补齐 trace / planner / diagnostics 丢失的 scroll 回执，区分 native packet 与屏幕 moved/unchanged/unknown | 日志证明两次滚动后截图未动；本轮是原生调用加固与可观测性修复，非 Mac 已修复证明，不用补点/键盘回退掩盖 |
| 游戏：英雄联盟、王者荣耀优先 | 🟡 | 新增 `league`、`honor-of-kings`、启动器与 game-session 条目；区分客户端/对局、投屏/云游戏/模拟器、当前键位、训练/观战/设置；充值/退赛/锁定单独考虑授权 | 仅手册与工作流支持，不是实测过的对战控制；官方站点受限已标记，不硬编码当前英雄出装或 Mac 原生王者客户端 |

### 2.8 电话模式、摄像头、手势、画画与协助 UI

| 你提的需求 | 状态 | 我是怎么完成的 | 验证 / 遗留 |
| --- | --- | --- | --- |
| 电话按钮和通话界面：摄像头、语音、挂断、第三者语音、桌面协助 | ✅ | `bar.html` 的 `#callPanel` 统一实时看屏/语音输入/朗读输出，保留控制/预览、设置、缩放/收起及挂断；视频上方仅文本输入；`main.js` 的 `setCall()` 维护 `callMode/cameraOn/gestureMode/callAssist`；`109f2d6` 起逐步完善 | `camera-call.test.js`、`window-lifecycle.test.js` 有测试；真机 UI/动画/权限需验收 |
| 通话模式也要有 goal 与上下文管理 | ✅ | 纯通话使用 `call:<epoch>:<speakerId>` scope；`beginConversationScope()` 保存桌面 goal/working memory，`endConversationScope()` 恢复；通话中的 `pendingQuestion` 绑定到对应 call goal；挂断 `endCall()` 递增 epoch 清理旧上下文 | `camera-call.test.js`、`harness-bus.test.js` 覆盖 scope 用例；真实多人长通话需继续验收 |
| 电话里叫 Andy，是 AnyDive 的个人助手；开场问候/自我介绍 | 🟡 | call prompt 保留 Andy 人设，所有通话模式共享自然称呼规则；按 speaker entry 记住已介绍，只在初次/纠正/消歧时自然称呼，不每句冠名字 | 单测已同步并覆盖重复介绍；真实多人连贯性与语音自然度仍需验收 |
| 纯通话不操作电脑；问屏幕内容时只读回答；无权限要如实说明 | 🟡 | 已接通 `secondaryFrame({lane:"screen"})`，只在明确屏幕问题且系统权限允许时取独立只读 snapshot；相机关闭也可用；不开放桌面工具，清理不停止共享原生屏幕流 | `camera-call`、主进程权限测试通过；Mac 系统权限与实际抓屏仍需验收 |
| 一对多通话，支持第三方语音接入、来宾身份/称呼 | 🟡 | `speakerDirectory` + `speaker-gate` + `voiceprint` 多 profile；通话 UI 显示参会者和改名表单；设置中的“允许来宾聊天”控制准入 | `speaker-directory.test.js`、`voiceprint.test.js`、`camera-call.test.js` 覆盖客人强制聊天、工具拒绝与 scope；profile UI 已补，声纹质量仍待真机 |
| 主人昵称 + 声纹在 UI 设置，通话中也可加入；来宾同理 | 🟡 | 设置页已有“Owner voiceprint”录制/重置；`voiceprintStatus/Enroll/Reset` IPC；`setCall()` 支持通话中改主人名并写 `ownerName`；`VoiceprintStore` 已支持 guest CRUD API | 新增 `speakerProfiles` / `voiceprintRecording` IPC，设置可即时编辑；客人模板加密持久化、录入需同意和时效 token；Mac 采集仍待验 |
| 摄像头对话：能实时识别视频内容并回答 | 🟡 | camera/screen 独立 lane，取帧并发且可取消；缓存帧保留真实时间，融合逐图标来源，超过 1500 ms 时差不配对；显式屏幕问题保留新屏幕，不混入旧摄像头 | 是最新帧/有界采样，不是原生连续视频模型；图像融合、过期/取消测试通过，真实摄像头与 VLM 性能待测 |
| 摄像头手势：比手势作答/选择 | 🟡 | `gesture-vlm.js` 直接图片请求，不提供 tools，不强依赖原生 Vision；严格 JSON、两帧稳定、单飞/1800 ms 时效、question/scope/goal/intent/display/route 校验；通话面板常驻提示帧可能发往远程 VLM，涵盖选项自动手势 | 单测和主进程接线通过；模拟格式不兼容 HTTP 400 时单次请求安全失败，不盲重试；真实路由 JSON 支持/延迟/准确率未测。手势不是主人身份，协助模式不自动授权动作 |
| 边打电话边操作 UI（通话协助），桌面流与摄像头流分两路 | 🟡 | `visual-lanes.js` 分离 `screen` 与 `camera`；`callAssist` 时 `primaryVisualLane` 走屏幕、`secondaryFrame` 走摄像头；Harness/事件带 lane/source；通话协助的桌面动作受 Harness 和执行器约束 | 双路和纯通话按需只读屏幕均已接通；模式变化取消旧请求/问题/TTS 的体验及真机并发流畅度未验收 |
| 屏幕协助时显示可移动摄像头小窗（PiP） | ❌ | 目前没有独立的 PiP `BrowserWindow`；摄像头画面只在通话面板或作为帧输入使用 | 需要新窗口、拖动/记住位置、置顶/透明、仅 callAssist+camera 显示、不随悬浮条 park 隐藏、转发 `cameraFrame` |
| 图标悬浮显示功能说明，移走立即隐藏 | ❌ | 目前按钮只有原生 `title`/`aria-label`（含按钮与 logo 功能说明），没有自定义 tooltip | 需在 `bar.html`/`bar.js`/`style.css` 加 `data-tip`、事件代理和自定义浮层，并同步动态 `title` |
| 通话画画：爱心、圣诞树、名字、自定义文字；自动消退 | 🟡 | 显式 call 的 `festive-art.js` 装饰卡片保留旧显示/消退；默认 desktop 的树/爱心/英文字母改走持久逐笔层，清除由主人控制 | 中文卡片仍是旧文字渲染，不能冒充中文笔画；桌面绘画不再套用旧 30 秒自动消退 |
| 圣诞树要一笔一笔画；字母画不了；自定义绘画需设计 | 🟡 | `ink-art.js` 生成 tree/heart/Latin 数值路径，`ink.js` 顺序展开，`screen-ink-window.js` 管理请求分组与两阶段回执；大小写字母/数字不是 `<text>` | 逻辑与 Chromium 通过，Mac 待验；自由手绘、中文笔画及任意自然语言构图规划未实现 |
| 画画默认整屏，而不是通话面板 | ✅ | `showFestive()` 默认/auto 统一落 `screen`；仅显式 `surface=call` 且通话开启才画 call；通话 Art 按钮已移除。当前桌面圈线走独立屏幕标注层 | 路由自动回归通过；桌面逐笔引擎已接通；实际 Mac overlay 效果和穿透点击仍待真机验证 |
| 通话语音播报延迟、不是异步流式 | 🟡 | `speech-turn.js` + `narrator.js` 有 `sayStream()`；`main.js` 有 `pushReplyStream()`/`finishReplyStream()`；`3db1c9e` 去掉听写 group 对 `pushReplyStream` 的阻断；`148f116` 将生产者 token 传至 `done`，幂等完成流且拒绝旧/无 token | 主进程真实回调回归通过，模拟仅 `done` 收尾及正常重复收尾；短完整首句、音色缓存/预热不等于首音延迟已达标；冷启动收益仍需真机测量 |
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
| 首轮历史基线 | ✅ | `3db1c9e` 提交说明记录 Linux/Node 22.13：981 项、979 通过、2 跳过；仅为历史记录，最新结果见下一行 |
| 当前代码全量测试 | ✅ | 系统音增量：**1319 项、1317 通过、0 失败、2 跳过**，另跑最终音频专项 54 项全通过；修改的 JavaScript 格式与 `git diff --check` 通过。此前本地语音的 Chromium/Python/真实 TTS 结果仍有效，但不是此次 Mac 原生验证；本轮修改与限制见 §1.17 |
| macOS 真机验收 | 🟡 | 已有真实日志和诊断，但 150–250 ms 打断、0.5–1 s 响应、外放/耳机/多人声纹、翻译延迟/自然度、PiP/手势、画画笔画都还没有完整的一轮验收报告 |
| 回放评测集与自动闸门 | 🟡 | 有 `app/eval-replay.js` 和大量单元测试；还没有覆盖九条硬需求的标准化“截图 + 指令 + 正确目标 + 延迟/准确率”评测集 |

Qwen 接入轮修改的 9 个 JavaScript 文件通过 `node --check`，10 个代码/UI 文件通过 touched-files Prettier。视频设置布局轮的 4 个 JavaScript 文件通过语法检查，5 个代码/UI 文件通过 touched-files Prettier；`git diff --check` 通过。上一轮已检查当时相对 `95c1df3` 修改的 48 个 JavaScript 文件。上一轮全仓 Prettier 有 5 个接手前告警（`controls/mac.js`、`speaker-directory.js`、`voiceprint.js`、`goal-state.test.js`、`shortcuts.test.js`），本轮未顺手格式化无关文件。

真机结果仍为 **未测**，不是 0 ms 或已达标。执行时使用 [Mac 真机验收模板](mac-acceptance_zh.md)，分别记录冷热、外放/耳机、模式、真实路由的 p50/p95、失败及误打断；本轮未新增 Mac 真机数据或真实 VLM 路由验证。

### 2.11 官方 Qwen 后端与凭证

| 需求 | 状态 | 实现与验证 | 遗留 |
| --- | --- | --- | --- |
| 除 DeepSeek 外使用 Qwen 官方视觉/任务模型 | 🟡 | 增加 `qwen3.8-flash` 托管模型预设，北京地址为默认；保留工作空间官方地址；SSE 图片、任务/快速请求、思考关闭及 low/medium/xhigh 回归 | 未使用用户 Key 实际请求；账户模型权限、工具/JSON 兼容、定位质量及 p50/p95 待测 |
| API Key 本机保存、重启不重填 | ✅ | 复用钥匙串保护的加密保险库；按角色/供应商/完整地址绑定；新增真实加密文件重启测试及锁定、删除、跨地域隔离、UI 清空输入回归 | 不代表 Mac 钥匙串或覆盖安装真机已验收；存储不可用明确失败，可由用户选择仅会话 |
| 不借新增模型放松安全或偷换供应商 | ✅ | Qwen 入口只接受官方地址，拒绝重定向；错误不换地域/模型、不把桌面 tools 降成自由文本；旧模型/ASR/TTS 配置不自动迁移 | 使用步骤及真实验证边界见 [Qwen 官方 API 接入](qwen-official_zh.md) |

## 3. 关键机制是怎么工作的

### 3.1 Harness 总线与作用域

`app/harness/bus.js` 把原来散落在 `main.js`、`session.js`、多个模块里的调度状态收敛到一处：

- 事件带 `lane`（P0 打断、P1 快路径、P2 主推理、P3 后台）、`intentId`、`revision`、`scope`、`source`。
- `intent()` 每次递增 revision，并 abort 上一个 controller；异步请求回来前必须检查 revision 或 `goalToken()`。
- `scopes` 支持 `desktop` 和 `call:<epoch>:<speakerId>`；纯通话时保存桌面 goal/working memory，挂断恢复；`endCall()` 递增 `callEpoch`，防止旧通话回调污染新通话。
- goal ledger 支持 `begin/replace/update/pause/resume/complete/cancel/stack/pop`，记录 `objective/constraints/updates/plan/pendingQuestion/blockers/outcome`。
- `pause/stack/pop/resume` 推进 revision；终态不可复活，已完成任务的后续修改使用新 Goal id；历史淘汰不 abort 其他 scope/栈引用的任务。
- 本轮已提交增量增加 `goalToken()`、`blockGoal()`、`resolveGoalBlock()`，要求异步写回只能修改 token 对应的 goal；`completeGoal` 遇到未解决问题或 blocker 会拒绝完成。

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

0. **partial 不启动 App**：删除遗留提前启动旁路；完整 final 进入与文字相同的 `submit` 路径，本地快捷键仍可快执行。
1. **ScreenDigest** 缓存最近画面 hash、OCR、控件和视觉中心；`screen-fast-path.preselectTarget()` 可在 partial 阶段给出本地候选。
2. **Planner 与 Grounding 并行**：`groundScreenshot` 按 `refine` 或 1/2/4/6/9 crop 发起 `runQuorum`，先到/共识即取消慢路；`fuse()` 融合坐标；`groundRefine()` 对规划点局部放大再定位。
3. **Commit 屏障**：真正执行前校验目标 revision 和当前 `displayRevision`；画面变化则重新观察；planner fallback 只用于诊断，不能单独授权点击。
4. **完成守卫**：`TaskState` 记录每批动作的语义和 receipt，`LoopGuard` 拦截重复/无变化；3db1c9e 还要求 grounding 早停必须有可融合的可用点。

### 3.5 翻译管线与 TTS

- **图像字幕**：`captionFrame()` 裁剪字幕区 → `translateCaption()` 流式读译文 → `captionEmit()` 更新 overlay 和 `CaptionSpeechQueue`。
- **视频系统音**：`ensureSystemAudio()` → `SystemAudio` → `AudioCaptions`/`Silero` → `translateText()` → 字幕/TTS；视频静音或无语音时由 `screenCaptionActive()` 回到 OCR。
- **顺序与去重**：`AudioCaptions` 不再在新句到达时 abort 上一句；以链式队列按顺序翻译；`captionEmit` 对重复字幕做相似度去重；`CaptionSpeechQueue` 控制积压和丢弃。
- **停止**：`stopCaptions()` 取消 `LiveCaptions`、`CaptionGate`、`AudioCaptions`、字幕语音队列、`speechTurn` 和 overlay。
- **设置音色**：Language & playback 里可选本机已安装音色、自动按语言选声、试听/停止/刷新；偏好不跨语言强套，试听不抢当前任务，停止仅作用于自己的 token。沿用系统引擎，不新增供应商/凭证。
- **流式回复**：`speechTurn.sayStream()` 按可播片段合成/播放；`pushReplyStream()` 在模型流式输出时边收边播，`cancelReplyStream()` 在主人打断时停止。`ReplyStreamGate` 绑定生产者 token，已取消/结束/abort 的旧 delta 不能复活 TTS，旧取消不能停止新回复。

### 3.6 跨 App 与 handbook

- `switch NAME` 在 macOS 调 `applications.spotlight()`（Command+Space → 输入名称 → 等待前台变化），`focus` 只恢复焦点，不点击页面。
- “三指上滑”映射为 `ctrl+up`（Mission Control 键盘等价），`handbook` 要求等待概览、按窗口标题选择并校验。
- `handbook` 已模块化为 `app/handbook/catalog.js`（按 app/workflow/topic 检索，带 `domains`、`foreground`、`sources`、优先级和字符上限）与 `sources.js`（记录来源 URL 和可信状态）；旧的 `app/handbook.js` 已改为本地检索入口，不联网、不调用模型。
- 已覆盖微信、小红书、知乎、微博、B站、YouTube、邮件、飞书/钉钉、地图、购物、支付宝、记事本、浏览器、滚动、视频、音量、亮度、切换、恢复等常识规则。

### 3.7 电话、摄像头与画画

- `setCall()` 维护 `callMode/cameraOn/gestureMode/callAssist`；`visualLanes` 把 `screen` 与 `camera` 分开；纯通话和通话协助共用同一个 `Pilot` 但使用不同的 scope、prompt 和工具权限。
- `speakerDirectory` 识别 owner/guest 并聚类同一声音，`bar.js` 显示参会者；昵称/声纹与来宾聊天开关统一在设置中管理。
- 摄像头帧由 `CameraCapture` 汇总；`captureTogether` 并发取 camera/screen，保留真实采集时间、来源和配对时差。`gesture-vlm.js` 用已配置视觉 route 做结构化感知，不提供 tools；有单飞/超时/当前问题与 revision 检查。仅纯通话的明确选项可自动回答；协助模式显示手势但不据此授权动作。
- `ink-art.js`/`screen-ink-window.js`/`ink.js` 实现桌面逐笔树、爱心和大小写字母路径；旧显式 call / 中文姓名卡片保留 `festive-art.js`，不是中文笔画库。渲染时序、取消、完成 ACK 和故障恢复见 §1.12。

## 4. 关键提交索引

| 提交 | 主要完成内容 |
| --- | --- |
| `67a68d5` | 新增 AUA 架构与交互总纲文档 |
| `95c1df3` | 原交付清单与 README 入口；本次在同一文件复盘，不另起一份替代清单 |
| `1b03e29` | 沉浸悬浮球、最小通话控件、设置拖动、短停止/来宾边界、屏幕标注与安全错误诊断；本次在其上补齐降音量至有效 final 的时序 |
| `1d60d8d` | 视频设置单一滚动容器与真实视口高度 |
| `c537527` | 官方 Qwen Flash、官方北京/工作空间地址、思考档位、加密恢复/接口隔离回归 |
| `148f116` | 回复流 `done` token 一致性、手势上传可见提示、格式不兼容失败回归 |
| `c3db7f5` | 空闲观测/prefill 复用、取消防迟到、通话只读 snapshot、模式/相机生命周期 |
| `f2d9d2a` | 附和/打断边界、现有 ASR context、系统音色选择/试听与流式首句 |
| `5cc5025` | 本次评审修正：final-only 提交、Goal 生命周期与历史淘汰、说话人 scope、反馈分类、默认整屏画画 |
| `9f70d59` | 中间代码基线：Goal token/证据义务、语音前导与准入、旧回复 token、视频/屏幕并发与 VLM 手势、应用/游戏手册 |
| `3db1c9e` | 首轮基线：scoped goals、音频准入、grounded commits、音频/目标边界测试 |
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

## 5. 当前未完成与风险

### 5.1 提交与验证状态

- 代码基线：`2831d3f` 加本轮本地语音/显式观察（§1.16）；真机日志仍运行 `750fe25`；后端基线为 `c537527`，回复 token 为 `148f116`，预热和通话生命周期为 `c3db7f5`。
- 最终全量：Linux / Node 22.13.0，**1280 项、1278 通过、0 失败、2 跳过**；修改的 JavaScript 语法、touched-files Prettier、两个 Chromium 布局/交互脚本和 `git diff --check` 通过。此前 991–1253 项结果只作历史记录。
- 私有日志与截图未加入提交；测试采用合成数据。逻辑测试不等于 Mac 真机准确率或端到端延迟验收。
- 本轮没有实现原生音频全双工。Harness 管理多路流式信息、取消与结果准入；AEC 不可用时保留播放保护，不为宣传全双工绕过它。

### 5.2 明确尚未实现或未闭环

1. **真实近似全双工验收**：纯通话只读屏幕已接通；外放+主人说话+VLM/TTS 并发时的误打断率、p50/p95、采样率/功耗仍未形成真机报告。
2. **PiP 摄像头小窗**：没有独立可拖动窗口，也没有位置持久化、置顶和悬浮条隐藏时的独立显示。
3. **图标 hover tooltip 真机验收**：自定义 tooltip 已接入并通过 Chromium 回归；macOS 实际位置、键盘可达性与遮挡仍待验收。
4. **画画能力范围**：桌面 tree/heart/大小写字母/数字逐笔路径已接通，输入是模板或受限数值路径；中文笔画、任意自然语言构图和自由手绘未实现。Mac overlay 与逐笔效果待真机验收；摄像头连续实时物体跟踪仍未实现。
5. **来宾身份真机质量**：昵称/录入/列表/重命名/删除 UI 与 IPC 已补，客人权限隔离有回归；仍需检验录入质量、多人误识别和现场同意流程。
6. **翻译细节**：译文 overlay 固定在底部，未贴近原字幕区域；§1.17 已接系统混音 ASR（通话同用），电话 App 双向/独立音轨未接；上一帧语音与下一帧的精确队列裁剪、自然英文分段和延迟尚未做完整真机验收。
7. **流式 TTS 延迟**：`pushReplyStream` 阻断已修复，但 `narrator.sayStream` 短完整首句和音色缓存/预热已优化；通话后 `voice-ready`、首音和自然度仍需新构建实测。
8. **动作空间**：`scroll half / page / percent`、`wait_for`、`clipboard read/write`、`undo`、专用 `media/volume/brightness` 语义动作还未全部进入 DSL。
9. **单一事实来源与调度**：goal 已向 Harness 收敛，但 `main.js`/`session.js`/`GoalState` 仍有双写旧字段；P0–P3 标签与局部取消不等于完整统一抢占调度。
10. **handbook 运维**：`catalog.js`/`sources.js` 与本地检索测试已提交；热更新、用户覆盖、真实按 App 的回放集未建立。
11. **通用恢复**：foreground/grounding blocker 不等于 effect ledger；没有通用补偿执行器，不能保证自动撤销所有错发/错付/错误编辑。
12. **回放评测与指标闸门**：有 `eval-replay.js` 和单元测试，但没有覆盖九条需求的统一回放集与 p50/p95 自动闸门。
13. **持续视觉观察 Goal**：§1.16 已接通显式“持续观察：目标”的相机只读 lane、确认/去重与预算。普通自然语言自动建观察 Goal、持续桌面动作 Goal、可靠比赛轮次跟踪仍未闭环；不能拿它冒充隔空鼠标控制。
14. **隔空控制真机闭环**：独立入口、手部追踪、VLM 姿态、文字/owner 语音控制与释放已接通；native 构建、实际游戏兼容、跟手性、权限/进程故障仍未验收。仅单手/单映射，不自动识别游戏键位，不持久化映射，不支持持续按键/自主对战。

### 5.3 已知风险

- 最低可评估声纹窗口为 0.5 秒，不代表端到端延迟；不能对外宣称已达 150–250 ms 打断；要降低延迟需要在真实噪声场景中重新验证阈值和窗口。
- 本轮 VAD onset 的 duck 已增加主人准入检查，不能用旧 owner verdict 或音量直接授予权限；仍需观察 `duck` 与 `audio.gate` 的对应关系和现场误降音量率。
- `handbook/sources.js` 记录部分国内站点为 `blocked-403`，表示来源页不可直接抓取；handbook 内容不能把不可得来源当成已核实快捷键。
- 本轮完整回归是 Linux/Node 22.13 逻辑测试；macOS 真机的权限、焦点、文本输入法和实际点击命中仍未等价于单元测试。
- 部分视觉路由可能不支持 `response_format: json_object`。模拟 HTTP 400 只证明单次失败策略，不证明真实兼容，也未实现不兼容路由的持续熔断；不能静默放宽解析/改 tools 或换供应商。相机/协助切换的统一取消是安全边界，是否需要更平滑的显式续接仍待真机反馈。

## 6. 下一步优先级

1. 真机验收近似全双工：外放/耳机、轻声/短指令、主人与来宾交替、视频+屏幕、边播边纠正；记录首字幕、身份确认、停播、首段 TTS、首次有效动作的 p50/p95 与误打断率。
2. 在准确率不回退的前提下再调预算/预热：现有并发取帧、单飞感知、旧 delta 屏障是结构性提速，尚无真机提速比例；不要缩短核验流程冒充性能改善。
3. 补 PiP，并真机验收已接通的 hover tooltip、逐笔路径与瞬时定位框；中文笔画与任意构图规划另行设计，不能由已实现的有限模板推断。
4. 完整恢复系统仍需 effect ledger / compensation executor：切回 App 不等于撤销错发、错付；不盲目 Cmd+Z 或关闭用户窗口。
5. 验收来宾 profile UI/IPC，补翻译字幕定位、通话系统音翻译、摄像头 frame-bound bounding box、语义动作与标准化回放评测集。

## 7. 关联文档

- [AUA 架构与交互总纲](aua-architecture-principles_zh.md)
- [Harness 近似全双工、Goal 与本轮增量](aua-handbook-harness_zh.md)
- [Mac 真机验收模板与宣传前放行（当前未测）](mac-acceptance_zh.md)
- [隔空控制：混合追踪与文字/语音输入（Mac 未验收）](game-motion-mode_zh.md)
- [中英混读与可选离线 ASR/TTS（候选，未接入）](offline-speech-options_zh.md)
- [Qwen 官方北京 API、模型选择与本机密钥](qwen-official_zh.md)
- [本地桌面指令](commands_zh.md)
- [macOS 视觉控制](vision_zh.md)
- [本机运行与本地模型](local_zh.md)
- [内测说明](internal-test_zh.md)
- [隐私和安全](../SECURITY_zh.md)

- [桌面逐笔绘画：用法与边界](screen-drawing_zh.md)
- [浏览器结构通道与后续适配器](browser-reference_zh.md)
- [普通后端＋Harness 的边界清单](harness-boundaries_zh.md)


### 2026-12-26 接续修复（代码路径，不等同 Mac 验收）

- PiP、多映射档案、明确焦点补偿和残片恢复之外，又修复持续字幕的捕获/分析跨代际取消、过期译音抢话以及系统音 trace 错归主人轮次。
- 网页打开增加可信原生前台地址回执；模型 `done`/驱动返回不再自动证明 URL 打开成功，取消或慢激活不重复打开。未增加固定结句等待。
- `scripts/diagnostics-latency.js` 使用主进程单调时间分组输出程序阶段统计，缺数据/失败/取消均保留；实际听感、手势跟手、点击命中和 demo 录制仍须真机测量。
- 补偿确认/准备可取消；来源切换撤销资格，不合作的在途输入不能把锁直接交给下一路。


### 2026-12-26 相机降频、通话尺寸与多流边界复盘

- **“眼”的运输层**：模型用相机采样由约 300 ms 改为默认 600 ms；1280 长边与 JPEG 质量不变。`camera-sampler.js` 异步编码，encode→IPC 确认共用一个在途槽，无旧帧 FIFO，无计时器补帧风暴。普通本地预览仍使用原 video stream，PiP 独立节拍，游戏本地手部追踪不走此节拍。
- **总线代际/新鲜度**：`camera-frame-admission.js` 校验 call visual epoch、递增帧序号、真实采样时间；超过 1500 ms、乱序、上一通话的帧在 decode 前拒绝。`CameraCapture` 保留传输年龄，不再用收到帧的时刻伪装新鲜。IPC 确认只等待本机准入，不等 VLM；持续观察仍使用独立 Goal、单请求＋最新等待帧、事件去重和发布门控，摄像头不获得桌面控制权。
- **语音互不拖累**：开启/关闭相机、PiP、协助时不跟随重启 ASR/TTS，也不自动打开用户关闭的语音。新增渲染器生命周期测试；最新私有日志并未证明“进入通话导致关闭麦克风”，混音声纹拒绝仍是另一条待验问题，未降低身份阈值。
- **尺寸抖动**：通话默认固定 560 高（PiP 默认紧凑 320，用户拖动优先，最终受显示器工作区裁剪）；摄像头区域只随用户尺寸/工作区改变，不随 partial、回复、参与人文本重分配高度。文本在下方滚动；ResizeObserver 合帧，重复尺寸不发 native resize。设置仍保持独立尺寸和单一滚动容器。
- **收起与原生滚动**：收起只 blur 自己，不调用任务的 stale previous-app 恢复路径；原生滚动事件回执贯穿 Harness/effect/诊断。两项均需 Mac 新构建复测，尤其网页焦点、系统滚动是否生效。
- **诊断**：`camera-ingress` 每约 10 秒汇总接收/丢弃数和最大入站年龄，不附原始图片；下一轮据它及 model timing 判断积压，不能直接归因为“视频压力大”。
- **未解决**：头发框随头部移动仍未实现（当前是明确标注的单帧定位图）；通话模型尚缺统一语义标记工具；屏幕写字的澄清上下文/过期作品记忆、网页封面圈选复用更强定位证据、重叠人声身份分离仍需继续补齐。本轮降帧不等于解决这些缺口，也不等于原生音频全双工。
- **验收口径**：Node 使用合成数据；Chromium 实际驱动四边尺寸、长短字幕/回复/名单更新、设置滚动和存活 camera stream。它们不能替代 macOS 功耗、延迟 p50/p95、真实摄像头/声纹/焦点验收；同事负责 Mac 构建。

本轮最终验证：Node 全量 1904 项，1902 通过、2 跳过、0 失败；`verify-bar-layout.js` 与 `verify-bar-interaction.js` 的 Chromium 实际布局/交互验证通过；`git diff --check` 通过。未编译 Mac 包，未新增 Mac 真机 p50/p95 数据。


### 2026-12-26 视频短时圈注：语义工具与总线准入

- **模型负责意图**：新增 display-only `visual_hint(target, source, shape)`，与 `screen_ink` 自由绘画、desktop 鼠标键盘工具区分。Pilot 的纯通话/屏幕协助可通过工具定位；Responses、DeepSeek/Qwen 共用 Chat Transport 均传递并校验同一 schema。通话不再由本地定位句式/泛化绘画关键词拦截；像“把我的头发圈一下”交给模型决定能力。能力询问/反馈不等于授权自动示范。
- **眼负责定位**：工具不接受坐标；定位路读取新的来源帧，并结合当前请求（及本轮完整澄清问题/回答）定位目标。缺失/歧义不画，仍保留原置信门槛；没有放宽 owner 身份，也没有授予 guest 桌面输入权限。
- **Harness 负责边界**：在语音/文字准入时捕获 owner、scope、intent revision、visual/display revision、模型路由；派生只读 observer 工作，沿调用方取消信号运行。迟到响应不能借用新意图，不能重新出现或清除新圈；摄像头关闭、来源/路由改变也丢弃。显示标记不调用电脑输入执行器。
- **UI 负责表现**：主视频与 PiP 复用同一采样图片、圈/框及镜像坐标；统一 **2500 ms** TTL，旧客户端发送 5 秒也会被渲染器限幅。显示的是带“非实时跟踪”标签的定位快照，后台摄像头/语音继续运行，超时只清定位层。
- **泛化而非物体规则**：同一个工具覆盖头发、手中笔、衣服纽扣和网页按钮，目标是自由语义描述；不由名词决定来源。混合来源不明确先询问；纯通话的 `ask_user` 仅作澄清，不能借此获得 desktop/设置权限。
- **上下文与速度**：query 补全/改写是上下文管理面向模型的出口，不是额外串行的“改写模型”。本次落实的是原话＋本轮澄清问题/回答传到定位路，保留 speaker/scope/source/revision，不把“左边”单独当成新指令。测试约束无歧义圈注只有原来的决策请求＋视觉定位请求，没有第三次 query 改写调用。跨轮任意省略语义、圈大小编辑等不在本轮验收范围。
- **短句被吞的根因**：原完整性门控把短句“把笔圈一下”误认为缺少动作谓语，较长说法反而放行。补上圈/框/标记的句法完整性识别，只让完整句到模型，不直接执行；“请圈出…”仍等待宾语。不增加结句等待，完整圈注使用现有命令静默预算，而非未完成句预算；这些是策略常量，不是真机延迟测量。
- **范围限制**：这是短时视频定位圈注，不是 live object tracker；头发随头转动、遮挡后重识别仍未做。真实 VLM 命中率/端到端定位延迟未验收；模拟 DeepSeek/Qwen 信封测试不是实际付费 API 验收。前一节“通话模型尚缺统一语义标记工具”的缺口已由本节补上，其余声纹/画画记忆/网页圈选证据缺口没有因此消失。

本轮验证：Node 全量 **1926 项，1924 通过、2 跳过、0 失败**；`verify-bar-layout.js` 与 `verify-bar-interaction.js` 的 Chromium 布局/交互验证通过（包括主视频/PiP 圈注到期、camera/voice 存活）；变更 JS 格式检查与 `git diff --check` 通过。未编译 Mac 包，也没有把模拟后端测试当作真机准确率或延迟验收。
