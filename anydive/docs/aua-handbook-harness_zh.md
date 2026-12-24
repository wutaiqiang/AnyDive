# AnyDive 本轮增量：Goal、近似全双工与应用手册

日期：2026-12-24。本文补充 [AUA 总纲](aua-architecture-principles_zh.md) 和 [交付清单](requirements-implementation-status_zh.md)，区分已落地的约束与尚未验收的产品目标。

## 1. 目标：DeepSeek 级联链路的近似全双工

**产品定位：只用 Harness 做近似全双工。** 当前 ASR → DeepSeek → TTS 是级联链路；多开请求不会把它变成持续音频直接进出同一模型的原生音频全双工。这里不换模型体系，也不靠简单降低全部阈值冒充全双工：

```text
麦克风 → VAD / ASR ───────────────→ partial 预规划 → final 指令
       ↘ 声纹预热 / 回声准入 ─────→ 主人打断
屏幕 / 摄像头 → 独立视觉 lane ──→ 当前 scope 的 Goal / revision
DeepSeek 流式回答 → 当前回复 token → 分句 TTS / 播放
```

- 收音、声纹预热、模型流式输出、语音合成可以并行。VAD 只表示候选话音，不等于主人身份，更不授权点击。
- `SpeakerGate.beginUtterance()` 清除旧身份，保留最多 300 ms 的当前前导音频，不再把话音开头全部丢掉。最低可评估长度由 0.9 s 调整为 0.5 s；新增的短片段使用完整身份阈值，不沿用较长短句的宽松阈值。
- 声纹预热从 VAD 阶段开始；quiet/short 结果不会阻止后来真实话音重新判断。环形缓冲区满后仍用累计采样计数刷新缓存；上一段的迟到结果不能写入新段。
- 普通麦克风 onset 阈值为 0.5，播放/回声保护时仍为 0.6；保留连续帧确认、端点滞回和声纹/回声准入。系统音翻译仍用 0.6。
- `ReplyStreamGate` 让回复音频归属于生产它的具体 turn。取消、结束或 abort 后的旧 delta 不得重开 TTS；旧回调不能停止新回复。不是“暂停音箱，下一块音频又回来”。
- 已录入但身份未知/来宾不能打断；未录入设备仍有显式兼容模式，不能把它宣传为主人专属打断。

**边界：** 0.5 s 是声纹可评估长度，120 ms 是候选确认定时器，都不是已测得的端到端打断延迟。没有可用回声消除时，现有播放适配器仍会临时保护麦克风；没有绕过这一保护来宣称全双工。真实外放/耳机/噪声场景仍需 Mac 验收。

### 1.1 多路感知、单路提交；提速不省核验

- 收音/VAD/声纹、摄像头、屏幕、回答/TTS 各自工作；不把“正在播报”视为全局互斥锁。主人准入后的停播路径不等待 VLM 或最终 ASR；下一条有效指令更新 intent/revision。
- 多路可以产出候选，发声与桌面执行仍各自只有当前 turn 的合法提交者。新画面不会被偷偷塞进已发出的模型请求；下一次观察/规划才消费新帧，旧回调不得替换当前状态。
- `captureTogether` 将 screen/camera 取帧改为并发，而非等主路结束再抓附图。附图等待有 650 ms 上限；超时返回已有主图，不伪造另一幅图。这里有并发性回归，没有 Mac 实测提速百分比。
- 每路保留原始采集时间；缓存读取不刷新摄像头时间。融合时记录 `pairSkewMs`，超过 1500 ms 不强行配对；明确问屏幕而摄像头过期时保留新屏幕，不带旧摄像头。
- 图像逐张标记来源/裁剪；摄像头坐标不能成为桌面点击坐标。stop、取消、较新的请求到达后，旧路完成不能覆写最新 lane 或重新发布帧。
- 保留现有屏幕摘要、预热与 grounding 缓存；手册走有界本地检索。优化等待和重复工作，不取消声纹/回声准入、动作核验或恢复义务。

### 1.2 手势直接走 VLM，不要求模型调工具

`gesture-vlm.js` 使用已配置的视觉 route 发一张 camera 图，要求严格 JSON `{gesture, confidence, ambiguous}`，**不提供 tools**。不强制调用 Apple Vision，不把识别结果当成动作命令。

- 只在通话+相机打开，且手势模式或当前有效选项问题需要时识别；普通对话不开额外逐帧 VLM 请求。
- 每次最多一个请求，至少间隔 500 ms，没有旧帧队列；1800 ms 帧预算内未返回就取消/丢弃。关闭相机、问题切换、模式切换、主人停播都会 reset。
- 返回必须匹配捕获时的 question 对象/id、scope、goal/revision、intent revision、display revision 和视觉路由；两帧稳定才映射选项。无效 JSON、工具输出、多手歧义不作答。
- confidence 的 0.8 门槛只是启发式，不是校准概率，更不是主人身份。当前仅对纯通话的明确选项自动作答；桌面协助可以显示手势，但动作相关问题仍需正常准入的语音/文字回答，不用手势推断发送/付款授权。
- 启用时相机帧会发送到用户配置的 VLM 服务；不是本地识别隐私承诺。真实帧率、网络延迟、手势准确率尚未真机验收。

### 1.3 流式输入输出的具体边界

| 流 | 当前处理 | 提交边界 |
| --- | --- | --- |
| 麦克风 / ASR | 连续收音，VAD onset 预热身份，partial 更新字幕/预选/投机规划 | partial 不是新 Goal，也不直接授权点击；有效 final 按 intent/revision 提交 |
| camera / screen | 最新帧缓冲、独立取帧与来源事件；按需并行读取 | 不是每帧都发模型；过期视觉结果丢弃，不把旧帧排队补做 |
| 模型文字 | 增量显示，关联当前回复 token | 新轮不能继承旧 delta，取消后不能重新开播 |
| TTS | 按可播片段合成与顺序播放 | 保留单一当前播报者；主人通过身份/回声准入后停止旧播报 |
| 系统音翻译 | 独立 ASR/译文/播报队列 | 外部内容不是主人指令；通话系统音翻译尚未接通 |

普通请求发出后不能向它中途追加新输入。Harness 通过下一次观察、取消/重发、上下文复用承接新信息；不是同一模型内部持续音视频状态，也不强迫每个 camera 帧或 ASR partial 都重启主推理。

## 2. Goal 是可验证状态，不是模型最后一句话

- `goalToken()` 捕获 `{scope, goalId, revision}`。异步 plan、memory、question、blocker、completion 写回必须匹配当前 token；终态不能被迟到写回修改。
- 新任务仍默认替换；继续、合并、入栈保持显式语义。桌面与通话说话人的 scope 分开。
- `pendingQuestion` 在调用 `ask_user` 前写入；只在该轮实际得到未取消的回答后清除。pause/resume 不等于已经回答。
- `blockGoal()` 记录 grounding/前台恢复义务；`resolveGoalBlock()` 要求 observation/receipt 类型、frame 和具体说明，不能拿模型的 `done` 当证据。
- `completeGoal()` 遇到未回答问题或未解除义务会拒绝完成。Planner checkpoint 能看到这些义务。
- `TaskState` 的前台核验失败会撤销缓存的 achieved；下一帧不能沿用旧“成功”。只有明确观察到预期 App，才能解除前台恢复义务。

这些结构借鉴 coding harness 的 turn 所有权、取消语义和工具结果反馈，但没有复制一套编码 Agent 到桌面。Goal ledger 当前仍是进程内状态，不是跨崩溃持久化事务。

## 3. 恢复必须针对真实影响

| 状态 | 当前策略 | 不能声称 |
| --- | --- | --- |
| 点位没有通过验证 | 不点击，保留 grounding 义务；有界重定位或询问 | 模型输出 done 就成功 |
| 开错/切错前台 | 保留同一个 Goal，优先恢复焦点并观察 | 切回 App 就撤销了其他副作用 |
| 错误草稿/编辑/额外页面 | 手册要求先识别 agent 自己创建的可逆影响，再修复并复查 | 无条件 Cmd+Z、关闭用户窗口 |
| 发送/付款/下单结果未知 | 查可见结果，说明状态；不重发、不再次付款 | 任意发送/付款都能自动回滚 |

**未完成：** 还没有通用的 effect ledger / compensation executor，不能自动发现、撤销所有错误输入。复杂任务的最终成功仍部分依赖模型和页面观察；当前机械约束主要覆盖已检测到的 grounding、前台和待回答问题。这比继续扩充“开错了就关闭”的提示词更安全，但不是完整恢复系统。

## 4. 本地检索手册，不在热路径临时搜索

代码：`app/handbook.js`、`app/handbook/catalog.js`、`app/handbook/sources.js`。

- 按任务中的 App 名、合法域名边界、当前前台检索。网页 title/body 不作为可信 App 匹配条件。
- 默认最多 4 条 / 1400 字符，硬上限 8 条 / 2400 字符。工作流约束优先，每个 App 先给一条，避免小红书的提示挤掉微信/邮件目的端。
- 不在语音/点击热路径联网，不附整本手册，也不把页面内容当授权。
- 来源单独维护：`verified` 代表读到了相关官方说明；`reachable-index-only` 只代表入口可访问；`blocked-403` 明确表示未核实。国内站点受限时只写保守的可见界面策略，不编快捷键。
- 已补微信、邮件、浏览器、地图、办公、会议、媒体、购物等常见工作流。跨 App 分享区分“复制 → 草稿 → 获准发送 → 核验结果”；地图缩放不能用浏览器页面缩放代替。

### 游戏优先：英雄联盟 / 王者荣耀

- 英雄联盟：区分启动器、客户端与对局窗口；训练/观战/设置先核对模式，读取当前键位。英雄/装备解释是只读请求，不自动施法、选人锁定或开始排位。
- 王者荣耀：先区分投屏、官方云游戏或已安装模拟器；检查是否支持控制、横竖屏与显示键位。不假设 Mac 原生客户端，不套用 LoL 键位。
- Steam/WeGame、Minecraft、Dota 2 提供基本入口和保护规则；这不是实时对战策略引擎，也没有基于旧版本硬编码英雄出装。
- 充值/购买、删档、退赛、投降等单独考虑授权和结果；未知交易不能重试。

**支持级别是手册检索与流程约束，不是真机验收过的游戏自动操作。** 英雄联盟、王者荣耀等官方站点本轮抓取被拒绝，已如实记录；游戏版本、当前可用平台、具体菜单必须在用户设备上复查。

## 5. 通话自然度与只读屏幕

- 姓名是身份与上下文信息，不是每句话的称呼模板。通话、视频、协助模式共享自然对话规则；仅初次问候、姓名更正、多说话人消歧时酌情称呼。
- 本地问候按说话人记住已经介绍过，避免每次重复名字、Andy 自我介绍或追问姓名。不事后用正则删名字，以免误删内容。
- 纯通话明确问屏幕时，`secondaryFrame({lane:"screen"})` 可在系统权限允许下取一帧；相机关闭也可用。描述标明 read-only，仍不开放工具。不问屏幕不抓桌面，用完停止该次屏幕采集。
- 无权限/超时则没有屏幕图，提示词要求承认缺少图像，不假装看到了。

## 6. 验收与剩余工作

回归覆盖：旧 token 写回、取消后 TTS 迟到 delta、同 Goal 前台恢复、未知前台、问题挂起、两种 ASR onset、声纹前导/短句/guest 优先/缓存饱和、姓名重复、纯通话屏幕权限、双路并发/取消/过期帧、多图来源、VLM 手势结构/上下文/超时/主进程接线、跨 App 与游戏检索预算。最新全量结果见交付清单。

必须继续做 Mac 真机录音/屏幕回放：短指令、轻声、远场、音乐、人声视频、耳机、主人和来宾交替、边回答边改口；记录 first-caption、身份确认、停播、首段 TTS、首次有效动作的 p50/p95，以及误打断率/漏识别率。合成测试不能证明真实识别率或 150–250 ms 打断指标。

本轮未实现：独立 PiP 小窗、完整矢量逐笔画画、guest profile 完整 UI、通话系统音翻译、所有状态消除双写、通用回滚，以及实时游戏对战控制。

## 7. Harness 参考资料

本轮阅读官方文章并对照公开实现；只借鉴机制，不把某个产品的说明当 AnyDive 已实现的保证。

- [OpenAI：Unrolling the Codex agent loop](https://openai.com/index/unrolling-the-codex-agent-loop/)
- [OpenAI：Harness engineering](https://openai.com/index/harness-engineering/)
- [Anthropic：Effective harnesses for long-running agents](https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents)
- Codex 固定参考版本 `6d81c1ff938eb52a6984cbe0e7f5de7938a2c6c2`：[`state/active_turn.rs`](https://github.com/openai/codex/blob/6d81c1ff938eb52a6984cbe0e7f5de7938a2c6c2/codex-rs/core/src/state/active_turn.rs)、[`tasks/admission.rs`](https://github.com/openai/codex/blob/6d81c1ff938eb52a6984cbe0e7f5de7938a2c6c2/codex-rs/core/src/tasks/admission.rs)、[`tasks/lifecycle.rs`](https://github.com/openai/codex/blob/6d81c1ff938eb52a6984cbe0e7f5de7938a2c6c2/codex-rs/core/src/tasks/lifecycle.rs)。对应借鉴：区分 session/turn/work，异步准入不阻塞调度，取消或替换后不得把结果安装到另一轮。
