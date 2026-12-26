# AnyDive 原子需求台账（非完工声明）

核对日期：2026-12-26。代码基线：`8bf13e0 + 本台账所在提交`。

按用户累计反馈和十二组设计拆出的去重检查项；数量取决于拆分粒度，不是完成率或全部自然语言意图覆盖证明。

共 **147 项**：**118 项有对应代码路径、27 项部分覆盖、2 项缺实现或缺最终成果**。这是代码覆盖分类，不是已验收数量；不输出完成百分比。

- **有路径**：找到对应实现和回归入口，仍需按本行判据验证；不等于完整实现或产品验收通过。
- **部分**：已明确存在代码/集成/场景缺口，不能仅等编译就关闭。
- **缺实现/成果**：未实现该能力，或尚无所要求的实测/录像成果；列出的文件仅是相关基础/验收计划。
- **Mac 待验 147 项**：没有把 Node/Chromium 结果或旧构建日志当新版真机证据。编译由同事负责；功能验收仍需单独记录。
- 本表的测试链接是**核查入口，不是该条所有行为已自动通过的证明**；全量运行记录见 [持续执行记录](multistream-runtime-progress_zh.md)。
- 每行必须有验收判据和具体遗留。数据源为 `requirements-ledger.json`；运行 `node scripts/requirements-status.js` 生成，`--check` 检查链接和生成漂移。

## 分类汇总

| 组 | 总项数 | 有路径 | 部分 | 缺实现/成果 |
| --- | ---: | ---: | ---: | ---: |
| SRC 多源输入、持续感知与总线 | 13 | 12 | 1 | 0 |
| GOAL Goal、记忆与恢复 | 13 | 11 | 2 | 0 |
| ASR ASR、停顿与本地引擎 | 11 | 9 | 2 | 0 |
| ID 主人、来宾与授权 | 9 | 7 | 2 | 0 |
| TTS TTS、表达与打断 | 13 | 9 | 4 | 0 |
| ACT 点击、焦点、多屏与提交 | 13 | 11 | 2 | 0 |
| CALL 通话、翻译与视觉互动 | 11 | 9 | 2 | 0 |
| INK 桌面画画、文字与定位 | 13 | 12 | 1 | 0 |
| GAME 手势、游戏与动作映射 | 12 | 9 | 3 | 0 |
| APP 常用软件、浏览器与 handoff | 11 | 5 | 6 | 0 |
| UI 界面、沉浸与可操作性 | 14 | 14 | 0 | 0 |
| OPS 录制、诊断、凭证与验收 | 14 | 10 | 2 | 2 |

## 明确未闭环，不能当成只差真机

- **SRC-12 全局设备、CPU、系统输出资源统一调度**（部分）：目前 HTTP、截图、原生输入分资源管理，未统一覆盖全部设备
- **GOAL-10 Goal 完成须检查问题、阻碍和未知副作用**（部分）：已核验 App 打开/切换及前台网页地址；地址匹配不证明页面成功加载。关闭/刷新/媒体/发送等应用级成功仍未全部接入可信核验
- **GOAL-13 通用自动补偿、撤回与回滚**（部分）：已接 typed compensation、确认 UI、共享输入锁、原生前后置条件、模式/来源代际与单次尝试账本；不合作适配器可取消，未退场的输入会封锁交接。具体适配器仅恢复已核验 App 焦点，消息/付款/删除仍不能通用撤回
- **ASR-04 中英混合识别与语言选择**（部分）：依赖引擎实际语言支持，识别质量未验收
- **ASR-07 外放时继续听主人而非关闭 ASR**（部分）：旧日志存在系统音读取失败；新版 Mac 检出率待测
- **ID-05 来宾须主人授权且随撤销失效**（部分）：完整带操作范围和期限的临时能力模型仍未闭环
- **ID-06 身份不明不能永久当来宾或直接放权**（部分）：已阻止 UNKNOWN/弱匹配短句继承上一个来宾昵称或污染声纹簇；重确认主人体验和真实短句误识别仍需复测
- **TTS-03 语音 worker 和音色热启**（部分）：所有 fallback 尚非原生块输出；首声提速无实测
- **TTS-09 中英文朗读分段策略**（部分）：系统音色混合语言能力与听感未测
- **TTS-11 回复精简；无必要时 silence/noop**（部分）：不是仅靠 prompt 即可保证全场景自然交流
- **TTS-13 主人开口降低电脑外放音量（可选）**（部分）：系统音量能力依设备而异，不保证每个 App 或路由可独立降低
- **ACT-12 危险发送、删除、付款不能超时重放**（部分）：所有 App 支付与发送语义识别未覆盖
- **ACT-13 首击准确率和响应速度回归集**（部分）：尚无新版 Mac ground truth 与 p50/p95 闸门
- **CALL-06 非通话模式系统外放 ASR/翻译**（部分）：系统音路由旧失败需新版真机复测
- **CALL-07 通话系统音实时翻译**（部分）：真实通话路由/AEC 与双向音轨尚未闭环
- **INK-11 任意图形受限矢量生成**（部分）：自由图形美观、布局与模型生成可靠性未闭环
- **GAME-09 控制手关联不清时暂停**（部分）：可靠多人手身份绑定尚未完成
- **GAME-10 规则自适应与映射保存**（部分）：映射已本地持久化，载入整组确认且不保留窗口/授权；已有舒适区校准，仍没有自动学习新的动作语义或可靠多手身份
- **GAME-12 英雄联盟、王者荣耀实际对战支持**（部分）：新增 LoL/王者模拟器参考映射、语音/文字技能键、右击、多手势和有界按住；必须用户先核对实际键位。没有真实对战录像/帧率数据，也不是自动代打
- **APP-03 微信搜索联系人和群聊、同名澄清**（部分）：目前手册与 GUI 主链，专用可信回执未齐
- **APP-04 微信发送文本、表情与语音**（部分）：语音录制时长/控件差异与发送回执未端到端验收
- **APP-05 新闻圈选、进入详情、问答后分享到微信**（部分）：未录出完整真实端到端 case
- **APP-06 邮件收件人、草稿与发送核验**（部分）：真实客户端版本和应用回执未验
- **APP-10 可选视频播放、音量、跳到指定秒**（部分）：在线视频精确进度和音量未真机测，demo 可剔除
- **APP-11 不支持或结果未知时一次询问/安全停止**（部分）：并非所有软件都有结构化恢复策略
- **OPS-04 桌面画作、光标和视频能入录制**（部分）：Mac 原生排除/包含窗口组合待验
- **OPS-12 贯穿输入到动作/首声的完整 trace**（部分）：文字/ASR、Goal/work/effect/input lease、POST/response、TTS/renderer ACK、相机、本地跟踪、系统音翻译及屏幕预热已有来源关联；字幕合并保留相关 ID。主进程单调时钟可离线分组统计；少数独立初始化/辅助供应商仍未完全串联，不能替代原生采样
- **OPS-13 新版真机 p50/p95、点击与语音误差统计**（缺实现/成果）：已提供内部日志阶段 p50/p95 汇总工具，保留缺失/失败/取消和预计算计数；没有当前分支 Mac 样本，不生成伪统计、不把播放 ACK 当实际声音
- **OPS-14 三个主 Case 完整可展示录屏**（缺实现/成果）：尚未产生三条真实 demo 文件；可选网页视频单独验收

## SRC 多源输入、持续感知与总线

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **SRC-01** 麦克风与系统音分源处理 | 有路径 | [`app/audio-gate.js`](../app/audio-gate.js)<br>[`app/system-speech.js`](../app/system-speech.js) | [`test/audio-gate.test.js`](../test/audio-gate.test.js)<br>[`test/system-speech.test.js`](../test/system-speech.test.js) | 外放含控制词时只主人有效指令能提交 | Mac 设备路由及真实回声误判待测；Mac 待验 |
| **SRC-02** 摄像头预览与桌面输入并行 | 有路径 | [`app/visual-lanes.js`](../app/visual-lanes.js)<br>[`app/pilot/camera-capture.js`](../app/pilot/camera-capture.js) | [`test/visual-lanes.test.js`](../test/visual-lanes.test.js)<br>[`test/camera-capture.test.js`](../test/camera-capture.test.js) | 关相机后桌面及文字仍能工作 | Mac 相机掉线与双画面压力待测；Mac 待验 |
| **SRC-03** 关闭 ASR 不关闭文字、图像和 Goal | 有路径 | [`app/main.js`](../app/main.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/typed-command.test.js`](../test/typed-command.test.js) | ASR 关后文字仍能提问、绘画与操作 | 原生权限迟到与实际设备释放待测；Mac 待验 |
| **SRC-04** 关闭 TTS 保留其他输入输出 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/reply-stream-gate.js`](../app/reply-stream-gate.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/reply-stream-gate.test.js`](../test/reply-stream-gate.test.js) | 静音后文字回复和动作继续，下一轮可重新朗读 | Mac 合成与播放清理待测；Mac 待验 |
| **SRC-05** 持续画面触发，不要求每轮说话 | 有路径 | [`app/scene-watch.js`](../app/scene-watch.js)<br>[`app/rps-judge.js`](../app/rps-judge.js) | [`test/scene-watch.test.js`](../test/scene-watch.test.js)<br>[`test/rps-judge.test.js`](../test/rps-judge.test.js) | 授权裁判后无语音连续两轮均可识别 | 真实 VLM 延迟与识别质量待测；Mac 待验 |
| **SRC-06** 观察只保留一个在途和一个最新待处理帧 | 有路径 | [`app/scene-watch.js`](../app/scene-watch.js) | [`test/scene-watch.test.js`](../test/scene-watch.test.js) | 慢请求期间百帧只留下最新帧；结束后自行接续 | 本提交补齐；不是逐帧上传或不间断 HTTP；Mac 待验 |
| **SRC-07** 同一画面不重复发言，新回合相同拳型可再触发 | 有路径 | [`app/scene-watch.js`](../app/scene-watch.js)<br>[`app/rps-judge.js`](../app/rps-judge.js) | [`test/scene-watch.test.js`](../test/scene-watch.test.js) | 保持同一姿势不复读，中立重置后可再次裁判 | 真人中立阶段与快速回合待测；Mac 待验 |
| **SRC-08** 同屏捕获复用且不把缓存当新证据 | 有路径 | [`app/harness/capture-broker.js`](../app/harness/capture-broker.js)<br>[`app/harness/screen-digest.js`](../app/harness/screen-digest.js) | [`test/harness-capture-broker.test.js`](../test/harness-capture-broker.test.js)<br>[`test/harness-screen-digest.test.js`](../test/harness-screen-digest.test.js) | 多消费者复用真实时间戳，前台取得新画面 | legacy 专用捕获路径未全部迁入；Mac 待验 |
| **SRC-09** 模型后台请求让路，前台保留容量 | 有路径 | [`app/harness/scheduler.js`](../app/harness/scheduler.js)<br>[`app/model-request.js`](../app/model-request.js) | [`test/harness-scheduler.test.js`](../test/harness-scheduler.test.js)<br>[`test/model-scheduler.test.js`](../test/model-scheduler.test.js) | 前台到来时背景释放名额，迟到结果丢弃 | 不能保证服务端取消计算或计费；Mac 待验 |
| **SRC-10** P0 停止不等待模型 | 有路径 | [`app/harness/input-arbiter.js`](../app/harness/input-arbiter.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/input-arbiter.test.js`](../test/input-arbiter.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 请求悬挂时仍同步撤权并释放已按键 | 原生释放失败需人工恢复，不是假装成功；Mac 待验 |
| **SRC-11** 来源单独关闭只撤销依赖它的工作 | 有路径 | [`app/harness/work-context.js`](../app/harness/work-context.js)<br>[`app/main.js`](../app/main.js) | [`test/harness-work.test.js`](../test/harness-work.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 关闭 camera 不取消独立 screen planner | 所有 legacy 路径仍需审计；Mac 待验 |
| **SRC-12** 全局设备、CPU、系统输出资源统一调度 | 部分 | [`app/harness/scheduler.js`](../app/harness/scheduler.js)<br>[`app/harness/capture-broker.js`](../app/harness/capture-broker.js)<br>[`app/harness/input-arbiter.js`](../app/harness/input-arbiter.js) | [`test/harness-scheduler.test.js`](../test/harness-scheduler.test.js)<br>[`test/input-arbiter.test.js`](../test/input-arbiter.test.js) | 混合录制、语音、跟踪无无限排队或饿死 | 目前 HTTP、截图、原生输入分资源管理，未统一覆盖全部设备；Mac 待验 |
| **SRC-13** 用户下指令前理解屏幕并预热连接/前缀 | 有路径 | [`app/harness/screen-semantic.js`](../app/harness/screen-semantic.js)<br>[`app/harness/screen-digest.js`](../app/harness/screen-digest.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/harness-screen-semantic.test.js`](../test/harness-screen-semantic.test.js)<br>[`test/harness-screen-digest.test.js`](../test/harness-screen-digest.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 看屏开启才观察；App/屏幕变化撤销旧 warm，正式动作仍取新帧 | 预热预算和取消有回归，真实缓存命中率/首响应提速待测；Mac 待验 |

## GOAL Goal、记忆与恢复

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **GOAL-01** 新指令默认替换而非每句话建立任务 | 有路径 | [`app/pilot/turn-policy.js`](../app/pilot/turn-policy.js)<br>[`app/harness/bus.js`](../app/harness/bus.js) | [`test/turn-policy.test.js`](../test/turn-policy.test.js)<br>[`test/harness-bus.test.js`](../test/harness-bus.test.js) | 新任务替换，附和不生成电脑任务 | 复杂中文换题边界仍需场景验证；Mac 待验 |
| **GOAL-02** 修正、合并与显式继续 | 有路径 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/pilot/text-session.js`](../app/pilot/text-session.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/turn-policy.test.js`](../test/turn-policy.test.js) | 第二个覆盖第一个；继续不重放旧动作队列 | 语义歧义不能仅凭固定规则完全解决；Mac 待验 |
| **GOAL-03** 插问与任务入栈、出栈 | 有路径 | [`app/harness/bus.js`](../app/harness/bus.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/harness-bus.test.js`](../test/harness-bus.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 子任务结束恢复父 Goal 为暂停而非自动执行 | 实际多次插问与嵌套使用待测；Mac 待验 |
| **GOAL-04** 问题绑定 ID，迟到答案不能回答新问题 | 有路径 | [`app/questions.js`](../app/questions.js)<br>[`app/harness/bus.js`](../app/harness/bus.js) | [`test/questions.test.js`](../test/questions.test.js)<br>[`test/harness-bus.test.js`](../test/harness-bus.test.js) | 旧问题关闭不误删新问题 | 真实语音短答案的语义关联待测；Mac 待验 |
| **GOAL-05** 文字与语音遵守相同 Goal 边界 | 有路径 | [`app/pilot/text-session.js`](../app/pilot/text-session.js)<br>[`app/pilot/turn-policy.js`](../app/pilot/turn-policy.js) | [`test/typed-command.test.js`](../test/typed-command.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 文字可暂停、继续、入栈和回答，不依赖 ASR | 混合输入乱序的 Mac 端到端待测；Mac 待验 |
| **GOAL-06** Harness 是 Goal 唯一权威读写来源 | 有路径 | [`app/harness/goal-view.js`](../app/harness/goal-view.js)<br>[`app/harness/bus.js`](../app/harness/bus.js) | [`test/goal-view.test.js`](../test/goal-view.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | UI/缓存只能投影，不能恢复旧控制权 | TaskMemory/WorkingMemory 仍是分别存放的证据缓存；Mac 待验 |
| **GOAL-07** 桌面、通话与来宾 scope 隔离 | 有路径 | [`app/harness/work-context.js`](../app/harness/work-context.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/harness-work.test.js`](../test/harness-work.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 一个 scope 改口不误杀无关 planner | 更多来源组合仍须真机测；Mac 待验 |
| **GOAL-08** 摘要并行压缩而非阻塞前台 | 有路径 | [`app/pilot/conversation.js`](../app/pilot/conversation.js) | [`test/conversation.test.js`](../test/conversation.test.js) | 摘要悬挂时新请求继续，旧摘要迟到不回写 | 压缩质量和长会话 token 实测待补；Mac 待验 |
| **GOAL-09** 记忆保留真实说话人和 Goal 来源 | 有路径 | [`app/pilot/memory-source.js`](../app/pilot/memory-source.js)<br>[`app/pilot/memory.js`](../app/pilot/memory.js) | [`test/memory-source.test.js`](../test/memory-source.test.js)<br>[`test/voice-memory.test.js`](../test/voice-memory.test.js) | 同名来宾不混淆，模型摘要不能提升权限 | 跨长期会话的检索质量未量化；Mac 待验 |
| **GOAL-10** Goal 完成须检查问题、阻碍和未知副作用 | 部分 | [`app/harness/bus.js`](../app/harness/bus.js)<br>[`app/harness/effect-ledger.js`](../app/harness/effect-ledger.js)<br>[`app/pilot/task-state.js`](../app/pilot/task-state.js)<br>[`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/pilot/effect-observation.js`](../app/pilot/effect-observation.js)<br>[`app/browser-tabs.js`](../app/browser-tabs.js) | [`test/harness-bus.test.js`](../test/harness-bus.test.js)<br>[`test/task-state.test.js`](../test/task-state.test.js)<br>[`test/effect-observation.test.js`](../test/effect-observation.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/browser-tabs.test.js`](../test/browser-tabs.test.js) | 未知 effect 不可标完成；App 打开须有当前原生前台证据；URL 打开须核对前台浏览器地址（路径、query、fragment），旧画面/模型 done 不算 | 已核验 App 打开/切换及前台网页地址；地址匹配不证明页面成功加载。关闭/刷新/媒体/发送等应用级成功仍未全部接入可信核验；Mac 待验 |
| **GOAL-11** 误操作记账，未知发送不自动重放 | 有路径 | [`app/harness/effect-ledger.js`](../app/harness/effect-ledger.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/harness-work.test.js`](../test/harness-work.test.js)<br>[`test/effect-observation.test.js`](../test/effect-observation.test.js) | 输入后等待期中断仍保留未知回执；跨 Goal/屏幕或改 open 为 switch 不可绕过 | fingerprint 尚不能识别所有语义等价副作用；Mac 待验 |
| **GOAL-12** 主人核对后重新观察与规划 | 有路径 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/harness/effect-ledger.js`](../app/harness/effect-ledger.js) | [`test/pilot.test.js`](../test/pilot.test.js) | 核对带具体回执 ID，不继续存下来的旧队列 | 真实 App 的核对 UI 与权限待测；Mac 待验 |
| **GOAL-13** 通用自动补偿、撤回与回滚 | 部分 | [`app/harness/effect-recovery.js`](../app/harness/effect-recovery.js)<br>[`app/harness/effect-ledger.js`](../app/harness/effect-ledger.js)<br>[`app/pilot/effect-observation.js`](../app/pilot/effect-observation.js)<br>[`app/main.js`](../app/main.js) | [`test/effect-recovery.test.js`](../test/effect-recovery.test.js)<br>[`test/effect-observation.test.js`](../test/effect-observation.test.js) | 误操作后按 App 能力核实并执行明确补偿 | 已接 typed compensation、确认 UI、共享输入锁、原生前后置条件、模式/来源代际与单次尝试账本；不合作适配器可取消，未退场的输入会封锁交接。具体适配器仅恢复已核验 App 焦点，消息/付款/删除仍不能通用撤回；Mac 待验 |

## ASR ASR、停顿与本地引擎

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **ASR-01** partial 持续输入与候选预选 | 有路径 | [`app/partial-speech.js`](../app/partial-speech.js)<br>[`app/main.js`](../app/main.js) | [`test/early-transcription.test.js`](../test/early-transcription.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | partial 可预热/预选但不提交不可逆动作 | 实际中文 partial 提前量未测；Mac 待验 |
| **ASR-02** 句首短缓冲不漏第一个字 | 有路径 | [`app/audio.js`](../app/audio.js)<br>[`app/native-dictation.js`](../app/native-dictation.js) | [`test/native-dictation.test.js`](../test/native-dictation.test.js)<br>[`test/dictation.test.js`](../test/dictation.test.js) | 轻声和短命令首音保留 | 不同麦克风与噪声的识别率待测；Mac 待验 |
| **ASR-03** 自然停顿不抢话、等待有上限 | 有路径 | [`app/turn-endpoint.js`](../app/turn-endpoint.js)<br>[`app/speech-turn.js`](../app/speech-turn.js) | [`test/turn-endpoint.test.js`](../test/turn-endpoint.test.js)<br>[`test/speech-turn.test.js`](../test/speech-turn.test.js) | 然后我们停顿后续说不提前回复，短停令及时响应 | 真人间隙 p50/p95 未测；Mac 待验 |
| **ASR-04** 中英混合识别与语言选择 | 部分 | [`app/native-dictation.js`](../app/native-dictation.js)<br>[`app/languages.js`](../app/languages.js)<br>[`app/local-speech.js`](../app/local-speech.js) | [`test/native-dictation.test.js`](../test/native-dictation.test.js)<br>[`test/languages.test.js`](../test/languages.test.js)<br>[`test/local-speech.test.js`](../test/local-speech.test.js) | 中英人名和命令不被强制转成中文近音 | 依赖引擎实际语言支持，识别质量未验收；Mac 待验 |
| **ASR-05** App、联系人及页面短词表 | 有路径 | [`app/asr-context.js`](../app/asr-context.js) | [`test/asr-context.test.js`](../test/asr-context.test.js) | 有界词表更新，不把全部页面塞给识别器 | 真实同名联系人识别待测；Mac 待验 |
| **ASR-06** 同音字、拼音和姓名澄清 | 有路径 | [`app/asr-phonetics.js`](../app/asr-phonetics.js)<br>[`app/lettering-request.js`](../app/lettering-request.js) | [`test/asr-phonetics.test.js`](../test/asr-phonetics.test.js)<br>[`test/name-art.test.js`](../test/name-art.test.js) | 不确定人名询问，不静默改字发送 | 中文姓名覆盖与实际发音待测；Mac 待验 |
| **ASR-07** 外放时继续听主人而非关闭 ASR | 部分 | [`app/audio-gate.js`](../app/audio-gate.js)<br>[`app/speaker-gate.js`](../app/speaker-gate.js)<br>[`app/system-speech.js`](../app/system-speech.js) | [`test/audio-gate.test.js`](../test/audio-gate.test.js)<br>[`test/speaker-gate.test.js`](../test/speaker-gate.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 视频外放仍可插入主人短命令，外放不能控制电脑 | 旧日志存在系统音读取失败；新版 Mac 检出率待测；Mac 待验 |
| **ASR-08** 开源离线语音可由用户选择安装 | 有路径 | [`app/local-speech.js`](../app/local-speech.js)<br>[`app/local-speech-worker.py`](../app/local-speech-worker.py)<br>[`scripts/install-local-speech.py`](../scripts/install-local-speech.py) | [`test/local-speech-install.test.js`](../test/local-speech-install.test.js)<br>[`test/local-speech.test.js`](../test/local-speech.test.js) | 不自动下载模型；安装后探测解释器、引擎和文件 | 此环境未做用户 Mac 安装与资源占用测试；Mac 待验 |
| **ASR-09** 本地引擎启动、依赖错误可诊断恢复 | 有路径 | [`app/local-speech.js`](../app/local-speech.js)<br>[`app/setup-guide.js`](../app/setup-guide.js) | [`test/local-speech-settings.test.js`](../test/local-speech-settings.test.js)<br>[`test/local-speech-install.test.js`](../test/local-speech-install.test.js) | Unavailable 给出阶段与修复入口，不吞错 | 短音频真机自测与模型质量仍待测；Mac 待验 |
| **ASR-10** 引擎切换后旧识别不能进入新会话 | 有路径 | [`app/local-speech.js`](../app/local-speech.js)<br>[`app/native-dictation.js`](../app/native-dictation.js) | [`test/local-speech.test.js`](../test/local-speech.test.js)<br>[`test/native-dictation.test.js`](../test/native-dictation.test.js) | 旧 worker 迟到结果丢弃，新一轮仍能收音 | 原生权限和设备切换待测；Mac 待验 |
| **ASR-11** 说停只打断当前轮，后续继续收音 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/speech-turn.js`](../app/speech-turn.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/speech-turn.test.js`](../test/speech-turn.test.js) | 停后下一句仍有 ASR，朗读偏好不被永久关闭 | 用户自然措辞的误判率待测；Mac 待验 |

## ID 主人、来宾与授权

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **ID-01** 主人声纹录入与 utterance 绑定 | 有路径 | [`app/speaker-gate.js`](../app/speaker-gate.js)<br>[`app/voiceprint.js`](../app/voiceprint.js) | [`test/speaker-gate.test.js`](../test/speaker-gate.test.js)<br>[`test/voiceprint.test.js`](../test/voiceprint.test.js) | 身份判断并行，不把响度作为 owner 依据 | 误拒主人、误放来宾需真人分项统计；Mac 待验 |
| **ID-02** 主人昵称与声纹同组编辑 | 有路径 | [`app/bar.js`](../app/bar.js)<br>[`app/speaker-directory.js`](../app/speaker-directory.js) | [`test/speaker-directory.test.js`](../test/speaker-directory.test.js)<br>[`test/bar-layout.test.js`](../test/bar-layout.test.js) | 通话中改昵称不重启无关输入源 | Mac 设置操作待测；Mac 待验 |
| **ID-03** 来宾昵称、声纹录入与删除 | 有路径 | [`app/speaker-directory.js`](../app/speaker-directory.js)<br>[`app/bar.js`](../app/bar.js) | [`test/speaker-profiles.test.js`](../test/speaker-profiles.test.js)<br>[`test/speaker-directory.test.js`](../test/speaker-directory.test.js) | 来宾明确同意后录入，删除后不再匹配 | 真实录入质量与多人场景待测；Mac 待验 |
| **ID-04** 来宾默认只聊天不能操作桌面 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/speaker-profiles.test.js`](../test/speaker-profiles.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 来宾发送点击或设置指令不取得控制权 | 模拟声音/电视多人环境待测；Mac 待验 |
| **ID-05** 来宾须主人授权且随撤销失效 | 部分 | [`app/speaker-directory.js`](../app/speaker-directory.js)<br>[`app/main.js`](../app/main.js) | [`test/speaker-profiles.test.js`](../test/speaker-profiles.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 授权变化立即影响准入，不靠模型自报身份 | 完整带操作范围和期限的临时能力模型仍未闭环；Mac 待验 |
| **ID-06** 身份不明不能永久当来宾或直接放权 | 部分 | [`app/speaker-gate.js`](../app/speaker-gate.js)<br>[`app/main.js`](../app/main.js)<br>[`app/speaker-directory.js`](../app/speaker-directory.js) | [`test/speaker-gate.test.js`](../test/speaker-gate.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/speaker-directory.test.js`](../test/speaker-directory.test.js) | 不确定时拒绝电脑提交但不永久改身份 | 已阻止 UNKNOWN/弱匹配短句继承上一个来宾昵称或污染声纹簇；重确认主人体验和真实短句误识别仍需复测；Mac 待验 |
| **ID-07** 外放、系统声不能授权或打断主人 | 有路径 | [`app/audio-gate.js`](../app/audio-gate.js)<br>[`app/system-speech.js`](../app/system-speech.js) | [`test/audio-gate.test.js`](../test/audio-gate.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 视频中出现助手名及控制词不执行 | 真实外放混音误判待测；Mac 待验 |
| **ID-08** 初见可称呼，不每句叫名字 | 有路径 | [`app/pilot/session.js`](../app/pilot/session.js) | [`test/camera-call.test.js`](../test/camera-call.test.js) | 多人自然寒暄，称呼用于歧义而非固定前缀 | 对话体验依赖真实模型，未验收；Mac 待验 |
| **ID-09** 声纹与昵称安全保存，不保存录音 PCM | 有路径 | [`app/speaker-directory.js`](../app/speaker-directory.js)<br>[`app/mac-vault.js`](../app/mac-vault.js) | [`test/speaker-profiles.test.js`](../test/speaker-profiles.test.js)<br>[`test/mac-vault.test.js`](../test/mac-vault.test.js) | 重启恢复配置；导出无原始声纹 PCM | Mac 钥匙串和升级覆盖待测；Mac 待验 |

## TTS TTS、表达与打断

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **TTS-01** 文字先显示，不等全文结束才朗读 | 有路径 | [`app/narrator.js`](../app/narrator.js)<br>[`app/reply-stream-gate.js`](../app/reply-stream-gate.js) | [`test/reply-stream-gate.test.js`](../test/reply-stream-gate.test.js)<br>[`test/narration-playback.test.js`](../test/narration-playback.test.js) | 稳定短句先合成，工具结果未完成不伪报成功 | 模型首字到首声实际时延待测；Mac 待验 |
| **TTS-02** PCM 分块连续调度与有界背压 | 有路径 | [`app/mac-native-narration.js`](../app/mac-native-narration.js)<br>[`app/voice-playback.js`](../app/voice-playback.js)<br>[`app/narration-playback.js`](../app/narration-playback.js) | [`test/pcm-stream.test.js`](../test/pcm-stream.test.js)<br>[`test/voice-playback.test.js`](../test/voice-playback.test.js) | 多块同一播放代，队列不无限增长 | Mac 新 dylib 首块与音频连续性未验收；Mac 待验 |
| **TTS-03** 语音 worker 和音色热启 | 部分 | [`app/mac-native-narration.js`](../app/mac-native-narration.js)<br>[`app/local-speech.js`](../app/local-speech.js) | [`test/mac-native-narration.test.js`](../test/mac-native-narration.test.js)<br>[`test/local-speech.test.js`](../test/local-speech.test.js) | 选定音色复用 worker，改音色使 warm 失效 | 所有 fallback 尚非原生块输出；首声提速无实测；Mac 待验 |
| **TTS-04** 主人开口先 duck，讲完有效指令再停旧播报 | 有路径 | [`app/speech-turn.js`](../app/speech-turn.js)<br>[`app/main.js`](../app/main.js)<br>[`app/voice-playback.js`](../app/voice-playback.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/speech-turn.test.js`](../test/speech-turn.test.js) | 跨 PCM 音量保持，stop 早于新请求 | 主人准入与实际 gain 生效 p95 待测；Mac 待验 |
| **TTS-05** 附和与无效输入不取消正在播放 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/speech-turn.js`](../app/speech-turn.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 嗯等附和恢复旧音量，不生成新动作 | 自然语义边界仍待真人验证；Mac 待验 |
| **TTS-06** 别念了只停当前 output，不永久关闭 TTS | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/reply-stream-gate.js`](../app/reply-stream-gate.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/reply-stream-gate.test.js`](../test/reply-stream-gate.test.js) | 本轮取消后下一轮可朗读，按钮才改偏好 | 明确关朗读和短停的歧义仍需反馈；Mac 待验 |
| **TTS-07** 取消清理在途合成与排队音频 | 有路径 | [`app/narration-playback.js`](../app/narration-playback.js)<br>[`app/voice-playback.js`](../app/voice-playback.js) | [`test/narration-playback.test.js`](../test/narration-playback.test.js)<br>[`test/voice-playback.test.js`](../test/voice-playback.test.js) | 迟到 PCM/ACK 不复活旧输出 | 原生音频设备异常待测；Mac 待验 |
| **TTS-08** 音色设置、试听及可用性提示 | 有路径 | [`app/mac-narration.js`](../app/mac-narration.js)<br>[`app/bar.js`](../app/bar.js) | [`test/mac-narration.test.js`](../test/mac-narration.test.js)<br>[`test/local-speech-settings.test.js`](../test/local-speech-settings.test.js) | 可选择喜欢音色，缺包不静默伪报可用 | 温柔听感由用户试听，不保证系统装齐；Mac 待验 |
| **TTS-09** 中英文朗读分段策略 | 部分 | [`app/mac-narration.js`](../app/mac-narration.js)<br>[`app/narrator.js`](../app/narrator.js) | [`test/mac-narration.test.js`](../test/mac-narration.test.js)<br>[`test/narration-playback.test.js`](../test/narration-playback.test.js) | 英文词和数值不被随意切碎 | 系统音色混合语言能力与听感未测；Mac 待验 |
| **TTS-10** 减号按语义朗读，不把列表符号全念出来 | 有路径 | [`app/mac-narration.js`](../app/mac-narration.js) | [`test/mac-narration.test.js`](../test/mac-narration.test.js) | 算式读减号，路径日期列表保留正确语义 | 真实文本朗读听感待验；Mac 待验 |
| **TTS-11** 回复精简；无必要时 silence/noop | 部分 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/scene-watch.js`](../app/scene-watch.js) | [`test/camera-call.test.js`](../test/camera-call.test.js)<br>[`test/scene-watch.test.js`](../test/scene-watch.test.js) | 简单操作短答，静态画面不不断主动插话 | 不是仅靠 prompt 即可保证全场景自然交流；Mac 待验 |
| **TTS-12** 合成失败保留文字，下一轮可恢复 | 有路径 | [`app/narrator.js`](../app/narrator.js)<br>[`app/mac-narration.js`](../app/mac-narration.js) | [`test/mac-narration.test.js`](../test/mac-narration.test.js)<br>[`test/narration-playback.test.js`](../test/narration-playback.test.js) | 失败展示具体原因，已播片段不自动重念 | Unavailable 真机恢复待测；Mac 待验 |
| **TTS-13** 主人开口降低电脑外放音量（可选） | 部分 | [`app/media-duck.js`](../app/media-duck.js)<br>[`app/main.js`](../app/main.js) | [`test/media-duck.test.js`](../test/media-duck.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 只在获准主人话音时 duck，结束后恢复且不覆盖用户主动调音量 | 系统音量能力依设备而异，不保证每个 App 或路由可独立降低；Mac 待验 |

## ACT 点击、焦点、多屏与提交

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **ACT-01** 选第一个改第二个：预选与提交屏障 | 有路径 | [`app/partial-speech.js`](../app/partial-speech.js)<br>[`app/pilot/grounding.js`](../app/pilot/grounding.js)<br>[`app/main.js`](../app/main.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/grounding.test.js`](../test/grounding.test.js) | partial 只预选，修正旧 token 不可点击 | 真实跟嘴窗口与命中率未量化；Mac 待验 |
| **ACT-02** 同一参考帧多 crop 并行定位 | 有路径 | [`app/pilot/grounding.js`](../app/pilot/grounding.js)<br>[`app/harness/quorum.js`](../app/harness/quorum.js) | [`test/grounding.test.js`](../test/grounding.test.js)<br>[`test/harness-quorum.test.js`](../test/harness-quorum.test.js) | 结果同源，冲突时不取任意最先坐标 | 真实模型质量与首次命中率待测；Mac 待验 |
| **ACT-03** 本地 AX/DOM/OCR 候选可用时走快路 | 有路径 | [`app/harness/screen-fast-path.js`](../app/harness/screen-fast-path.js)<br>[`app/harness/screen-digest.js`](../app/harness/screen-digest.js) | [`test/harness-screen-fast-path.test.js`](../test/harness-screen-fast-path.test.js)<br>[`test/harness-screen-digest.test.js`](../test/harness-screen-digest.test.js) | 满足证据时减少模型路数，不降低提交检查 | 不同 App 暴露控件质量待测；Mac 待验 |
| **ACT-04** 定位前后检查局部变化而非要求整屏静止 | 有路径 | [`app/pilot/visual-session.js`](../app/pilot/visual-session.js)<br>[`app/screen-frame.js`](../app/screen-frame.js) | [`test/visual-session.test.js`](../test/visual-session.test.js)<br>[`test/screen-frame.test.js`](../test/screen-frame.test.js) | 无关动画和助手 UI 不导致永远不稳定 | Mac 动画页面与临时遮挡待测；Mac 待验 |
| **ACT-05** 提交核对权限、Goal、帧与目标应用 | 有路径 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/control-guard.test.js`](../test/control-guard.test.js) | 旧 revision/失焦/权限撤销拒绝输入 | 真实窗口切换竞态待测；Mac 待验 |
| **ACT-06** Retina、多屏负原点与缩放坐标变换 | 有路径 | [`app/pilot/capture.js`](../app/pilot/capture.js)<br>[`app/controls/mac.js`](../app/controls/mac.js) | [`test/capture-geometry.test.js`](../test/capture-geometry.test.js)<br>[`test/mac-controls.test.js`](../test/mac-controls.test.js) | 缩略图坐标唯一映射到显示器逻辑坐标 | 外接屏、旋转和热插拔待测；Mac 待验 |
| **ACT-07** 跟随指定或所在显示器，换屏使旧帧失效 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/harness/capture-broker.js`](../app/harness/capture-broker.js) | [`test/capture-geometry.test.js`](../test/capture-geometry.test.js)<br>[`test/harness-capture-broker.test.js`](../test/harness-capture-broker.test.js) | 换屏后不在旧显示器提交坐标 | 实际选择策略和多屏 UI 待测；Mac 待验 |
| **ACT-08** 应用焦点未就绪不能键入 | 有路径 | [`app/applications.js`](../app/applications.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js)<br>[`app/main.js`](../app/main.js)<br>[`app/pilot/effect-observation.js`](../app/pilot/effect-observation.js) | [`test/applications.test.js`](../test/applications.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/effect-observation.test.js`](../test/effect-observation.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | Spotlight 取消不继续键入；AnyDive 获焦时 remembered app 不能伪造当前前台 | LaunchServices 已投递动作无法撤销，须核验结果；Mac 待验 |
| **ACT-09** 滚动一点而非到底、地图缩放 | 有路径 | [`app/controls/mac.js`](../app/controls/mac.js)<br>[`app/handbook.js`](../app/handbook.js) | [`test/mac-scroll.test.js`](../test/mac-scroll.test.js)<br>[`test/handbook.test.js`](../test/handbook.test.js) | 有界滚动与缩放，不把一点解释成到底 | 不同地图 App 手势与惯性待测；Mac 待验 |
| **ACT-10** 移动、拖动、点击与快捷键动作空间 | 有路径 | [`app/pilot/dsl.js`](../app/pilot/dsl.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/drag.test.js`](../test/drag.test.js)<br>[`test/mac-keyboard.test.js`](../test/mac-keyboard.test.js) | 动作数量和持续时间有界，取消释放全部持有键 | 原生组合键与控件版本待测；Mac 待验 |
| **ACT-11** Pilot、游戏、预选共享输入租约 | 有路径 | [`app/harness/input-arbiter.js`](../app/harness/input-arbiter.js)<br>[`app/main.js`](../app/main.js) | [`test/input-arbiter.test.js`](../test/input-arbiter.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 取消撤权后等清理完成再交接，预选不抢游戏 | 原生持键释放失败人工兜底待验；Mac 待验 |
| **ACT-12** 危险发送、删除、付款不能超时重放 | 部分 | [`app/harness/effect-ledger.js`](../app/harness/effect-ledger.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/input-guard.test.js`](../test/input-guard.test.js) | 未知副作用先核对，不跨 GUI/API 重发 | 所有 App 支付与发送语义识别未覆盖；Mac 待验 |
| **ACT-13** 首击准确率和响应速度回归集 | 部分 | [`app/eval-replay.js`](../app/eval-replay.js)<br>[`scripts/eval-replay.js`](../scripts/eval-replay.js) | [`test/eval-replay.test.js`](../test/eval-replay.test.js) | 真实标注 case 同时报告命中、拒绝、重试和延迟 | 尚无新版 Mac ground truth 与 p50/p95 闸门；Mac 待验 |

## CALL 通话、翻译与视觉互动

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **CALL-01** 纯通话 VQA 与桌面控制权限分开 | 有路径 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/visual-lanes.js`](../app/visual-lanes.js) | [`test/camera-call.test.js`](../test/camera-call.test.js)<br>[`test/visual-lanes.test.js`](../test/visual-lanes.test.js) | 问物体看摄像头，纯通话不能借图操作桌面 | Mac 权限与真实 VQA 待测；Mac 待验 |
| **CALL-02** 视频与桌面双画面来源和时间显式关联 | 有路径 | [`app/visual-lanes.js`](../app/visual-lanes.js)<br>[`app/pilot/camera-capture.js`](../app/pilot/camera-capture.js) | [`test/visual-lanes.test.js`](../test/visual-lanes.test.js)<br>[`test/camera-capture.test.js`](../test/camera-capture.test.js) | 不同步帧不假装同一瞬间，不把相机坐标用于点击 | 真实相机与桌面时差待测；Mac 待验 |
| **CALL-03** 通话中可文字输入、文字输出 | 有路径 | [`app/bar.js`](../app/bar.js)<br>[`app/pilot/text-session.js`](../app/pilot/text-session.js) | [`test/camera-call.test.js`](../test/camera-call.test.js)<br>[`test/typed-command.test.js`](../test/typed-command.test.js) | ASR/TTS 同关仍文字聊与看图 | Mac 输入法与折叠恢复待测；Mac 待验 |
| **CALL-04** 模式开关不无条件杀掉无关 Goal/TTS | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/harness/work-context.js`](../app/harness/work-context.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/harness-work.test.js`](../test/harness-work.test.js) | 只取消失去必需来源的工作 | legacy 兼容路径与真人体验待验；Mac 待验 |
| **CALL-05** 实时截图翻译 | 有路径 | [`app/live-captions.js`](../app/live-captions.js)<br>[`app/page-translation.js`](../app/page-translation.js) | [`test/live-captions.test.js`](../test/live-captions.test.js)<br>[`test/page-translation.test.js`](../test/page-translation.test.js) | 页面切走或取消后旧译文不能发布 | 真实页面布局与翻译延迟待测；Mac 待验 |
| **CALL-06** 非通话模式系统外放 ASR/翻译 | 部分 | [`app/system-audio.js`](../app/system-audio.js)<br>[`app/system-speech.js`](../app/system-speech.js)<br>[`app/audio-captions.js`](../app/audio-captions.js) | [`test/system-audio.test.js`](../test/system-audio.test.js)<br>[`test/system-speech.test.js`](../test/system-speech.test.js)<br>[`test/audio-captions.test.js`](../test/audio-captions.test.js) | 普通视频播放也有系统字幕，非 owner 控制输入 | 系统音路由旧失败需新版真机复测；Mac 待验 |
| **CALL-07** 通话系统音实时翻译 | 部分 | [`app/audio-captions.js`](../app/audio-captions.js)<br>[`app/caption-speech.js`](../app/caption-speech.js) | [`test/audio-captions.test.js`](../test/audio-captions.test.js)<br>[`test/caption-speech.test.js`](../test/caption-speech.test.js) | 电话外部语音顺序翻译，主人能介入 | 真实通话路由/AEC 与双向音轨尚未闭环；Mac 待验 |
| **CALL-08** 翻译积压有界且保持顺序 | 有路径 | [`app/audio-captions.js`](../app/audio-captions.js)<br>[`app/caption-speech.js`](../app/caption-speech.js) | [`test/audio-captions.test.js`](../test/audio-captions.test.js)<br>[`test/caption-speech.test.js`](../test/caption-speech.test.js) | 不会无限读历史译文，停止清空旧队列 | 长视频真实语速压力待测；Mac 待验 |
| **CALL-09** 相机物体框镜像、缩放与过期清理 | 有路径 | [`app/visual-hint.js`](../app/visual-hint.js)<br>[`app/locate-object.js`](../app/locate-object.js) | [`test/visual-hint.test.js`](../test/visual-hint.test.js)<br>[`test/location-hint-renderer.test.js`](../test/location-hint-renderer.test.js) | 框落在对应物体，下一轮或过期消失 | 连续移动物体跟踪尚不完整；Mac 待验 |
| **CALL-10** 两人石头剪刀布判输赢 | 有路径 | [`app/rps-judge.js`](../app/rps-judge.js)<br>[`app/scene-watch.js`](../app/scene-watch.js) | [`test/rps-judge.test.js`](../test/rps-judge.test.js)<br>[`test/scene-watch.test.js`](../test/scene-watch.test.js) | 九种拳型规则确定；模糊、遮挡和多人拒判 | 真人 VLM 速度与快速回合待测；Mac 待验 |
| **CALL-11** 启动读取本地时间和时区 | 有路径 | [`app/system-clock.js`](../app/system-clock.js) | [`test/system-clock.test.js`](../test/system-clock.test.js) | 快照明确是启动时观测，不冒充稍后实时天气 | 长时间运行后的日期更新策略尚未实现，天气需独立数据；Mac 待验 |

## INK 桌面画画、文字与定位

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **INK-01** 绘画工具向所有支持路由模型暴露 | 有路径 | [`app/screen-ink-tool.js`](../app/screen-ink-tool.js)<br>[`app/screen-ink-skill.js`](../app/screen-ink-skill.js)<br>[`app/pilot/transport.js`](../app/pilot/transport.js) | [`test/screen-ink-tool.test.js`](../test/screen-ink-tool.test.js)<br>[`test/screen-ink-skill.test.js`](../test/screen-ink-skill.test.js)<br>[`test/pilot-routes.test.js`](../test/pilot-routes.test.js) | 自然语言画/写可调工具，不只依赖规则命中 | 真实 DeepSeek/Qwen 调用率待测；Mac 待验 |
| **INK-02** 绘画目的地不清晰时询问 | 有路径 | [`app/screen-ink-skill.js`](../app/screen-ink-skill.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/screen-ink-skill.test.js`](../test/screen-ink-skill.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 询问一次是在桌面还是 App，避免擅自操作画图软件 | 实际自然措辞覆盖待测；Mac 待验 |
| **INK-03** 桌面透明穿透画线、圈、框、箭头 | 有路径 | [`app/screen-ink.js`](../app/screen-ink.js)<br>[`app/screen-ink-window.js`](../app/screen-ink-window.js) | [`test/screen-ink.test.js`](../test/screen-ink.test.js)<br>[`test/location-hint-renderer.test.js`](../test/location-hint-renderer.test.js) | 标注可见但不抢鼠标焦点 | Mac 原生 overlay 与权限待验；Mac 待验 |
| **INK-04** 圣诞树红绿主调、帽子、粗深笔画 | 有路径 | [`app/ink-templates.js`](../app/ink-templates.js)<br>[`app/festive-art.js`](../app/festive-art.js) | [`test/festive-art.test.js`](../test/festive-art.test.js)<br>[`test/screen-ink.test.js`](../test/screen-ink.test.js) | 树大小合适，颜色深，顺序笔画完成 | 真机美观与录制效果待用户确认；Mac 待验 |
| **INK-05** 逐笔书写大小写英文字母和短语 | 有路径 | [`app/inkling.js`](../app/inkling.js)<br>[`app/lettering-request.js`](../app/lettering-request.js) | [`test/inkling.test.js`](../test/inkling.test.js)<br>[`test/screen-ink-skill.test.js`](../test/screen-ink-skill.test.js) | Merry Christmas 全文画完，不在 as 处提前隐藏 | 真实动画流畅度与字形观感待验；Mac 待验 |
| **INK-06** 中文字和拼音笔画 | 有路径 | [`app/hanzi-ink.js`](../app/hanzi-ink.js)<br>[`app/name-art.js`](../app/name-art.js) | [`test/name-art.test.js`](../test/name-art.test.js)<br>[`test/screen-ink.test.js`](../test/screen-ink.test.js) | 已有字形按资源笔画画出，缺字明确回退 | 不是所有中文字体或书法均覆盖；Mac 待验 |
| **INK-07** 布局避开已有画作和屏幕边缘 | 有路径 | [`app/ink-layout.js`](../app/ink-layout.js) | [`test/ink-layout.test.js`](../test/ink-layout.test.js) | 文字优先树下，无空间换侧边，追加不重画树 | 复杂多作品布局待真机测；Mac 待验 |
| **INK-08** 动画本地推进，完成后才开始消退 | 有路径 | [`app/ink.js`](../app/ink.js)<br>[`app/screen-ink.js`](../app/screen-ink.js) | [`test/screen-ink.test.js`](../test/screen-ink.test.js)<br>[`test/inkling.test.js`](../test/inkling.test.js) | 完成 ACK 后保留时长，慢生成不提前消失 | 掉帧与渲染性能尚无 Mac 数字；Mac 待验 |
| **INK-09** 清除、撤销、追加有 scene 生命周期 | 有路径 | [`app/screen-ink.js`](../app/screen-ink.js)<br>[`app/main.js`](../app/main.js) | [`test/screen-ink.test.js`](../test/screen-ink.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 普通说话不清作品，清除后迟到笔画不复活 | 真人复合指令与误识别待测；Mac 待验 |
| **INK-10** 常用简笔画内置模板 | 有路径 | [`app/ink-templates.js`](../app/ink-templates.js) | [`test/screen-ink.test.js`](../test/screen-ink.test.js)<br>[`test/festive-art.test.js`](../test/festive-art.test.js) | 可复用图案与文字，不只硬编码一棵树 | 模板覆盖有限，不等于任意形状都精美；Mac 待验 |
| **INK-11** 任意图形受限矢量生成 | 部分 | [`app/screen-ink-tool.js`](../app/screen-ink-tool.js)<br>[`app/screen-ink.js`](../app/screen-ink.js) | [`test/screen-ink-tool.test.js`](../test/screen-ink-tool.test.js)<br>[`test/screen-ink.test.js`](../test/screen-ink.test.js) | 只接受有界路径，不执行任意 SVG/代码 | 自由图形美观、布局与模型生成可靠性未闭环；Mac 待验 |
| **INK-12** 物体定位圈略大于目标并带动画 | 有路径 | [`app/locate-object.js`](../app/locate-object.js)<br>[`app/visual-hint.js`](../app/visual-hint.js) | [`test/visual-hint.test.js`](../test/visual-hint.test.js)<br>[`test/location-hint-renderer.test.js`](../test/location-hint-renderer.test.js) | padding 后不越界，桌面约 3 秒、视频约 5 秒 | 真实 grounding 目标准确率待测；Mac 待验 |
| **INK-13** 视频与桌面同时开仍能桌面绘画 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/screen-ink-window.js`](../app/screen-ink-window.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/camera-call.test.js`](../test/camera-call.test.js) | 相机标注和桌面作品来源不同，互不清除 | 原生叠加、多屏及录制待测；Mac 待验 |

## GAME 手势、游戏与动作映射

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **GAME-01** 独立游戏/隔空控制入口 | 有路径 | [`app/game-ui.js`](../app/game-ui.js)<br>[`app/bar.js`](../app/bar.js) | [`test/game-mode.test.js`](../test/game-mode.test.js)<br>[`test/bar-layout.test.js`](../test/bar-layout.test.js) | 用户打开游戏后显式进入，不因看图自动控制 | Mac UI 和权限待测；Mac 待验 |
| **GAME-02** 开局一次确认游戏、窗口和映射 | 有路径 | [`app/game-dialogue.js`](../app/game-dialogue.js)<br>[`app/game-mode.js`](../app/game-mode.js) | [`test/game-dialogue.test.js`](../test/game-dialogue.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 开始前协商映射，游戏中不反复询问 | 复杂游戏理解与按键表待补；Mac 待验 |
| **GAME-03** VLM 识别类型，本地跟踪连续位置 | 有路径 | [`app/gesture-vlm.js`](../app/gesture-vlm.js)<br>[`app/game-tracking-worker.js`](../app/game-tracking-worker.js)<br>[`app/game-motion.js`](../app/game-motion.js) | [`test/gesture-vlm.test.js`](../test/gesture-vlm.test.js)<br>[`test/game-motion.test.js`](../test/game-motion.test.js) | 鼠标不逐帧等 HTTP，离散姿态仍需授权 | Mac tracker 及真实端到端延迟待测；Mac 待验 |
| **GAME-04** 切水果映射滑动与鼠标拖动 | 有路径 | [`app/game-motion.js`](../app/game-motion.js)<br>[`app/game-mode.js`](../app/game-mode.js) | [`test/game-motion.test.js`](../test/game-motion.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 轨迹连续、丢手松键、目标窗口不串 | 切水果真人跟手与成功率未验收；Mac 待验 |
| **GAME-05** 移动、点击、键盘与组合映射 | 有路径 | [`app/game-command.js`](../app/game-command.js)<br>[`app/game-motion.js`](../app/game-motion.js)<br>[`app/game-mode.js`](../app/game-mode.js)<br>[`app/game-dialogue.js`](../app/game-dialogue.js)<br>[`app/native.js`](../app/native.js) | [`test/game-command.test.js`](../test/game-command.test.js)<br>[`test/game-motion.test.js`](../test/game-motion.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js)<br>[`test/game-dialogue.test.js`](../test/game-dialogue.test.js) | 连续位置 latest-only，点击边沿不帧帧重复 | 已接最多 5 个不同手势、右击与 50–500 ms 有界按住键；失焦/过期/失手/撤权释放，释放失败锁死输入；不是任意宏或无限持续键；Mac 待验 |
| **GAME-06** 显示虚拟鼠标且不挡游戏 | 有路径 | [`app/game-overlay.js`](../app/game-overlay.js)<br>[`app/game-overlay-window.js`](../app/game-overlay-window.js) | [`test/game-overlay.test.js`](../test/game-overlay.test.js) | 用户能看到位置，overlay 不吃游戏输入 | Mac cursor 捕获与穿透待测；Mac 待验 |
| **GAME-07** 游戏中语音和文字均可暂停/控制 | 有路径 | [`app/game-command.js`](../app/game-command.js)<br>[`app/main.js`](../app/main.js) | [`test/game-command.test.js`](../test/game-command.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | owner 指令撤销旧手势 epoch，来宾不能操作 | 真实 ASR 灵敏度影响仍待测；Mac 待验 |
| **GAME-08** 丢手、失焦、接管时释放按键 | 有路径 | [`app/game-mode.js`](../app/game-mode.js)<br>[`app/harness/input-arbiter.js`](../app/harness/input-arbiter.js) | [`test/game-mode.test.js`](../test/game-mode.test.js)<br>[`test/input-arbiter.test.js`](../test/input-arbiter.test.js) | watchdog 失效立即停，不持键跨模式 | 原生释放失败兜底待测；Mac 待验 |
| **GAME-09** 控制手关联不清时暂停 | 部分 | [`app/game-motion.js`](../app/game-motion.js)<br>[`app/game-mode.js`](../app/game-mode.js) | [`test/game-motion.test.js`](../test/game-motion.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 多人进入不把任意手当主人控制手 | 可靠多人手身份绑定尚未完成；Mac 待验 |
| **GAME-10** 规则自适应与映射保存 | 部分 | [`app/game-motion.js`](../app/game-motion.js)<br>[`app/game-dialogue.js`](../app/game-dialogue.js)<br>[`app/game-profiles.js`](../app/game-profiles.js)<br>[`app/game-ui.js`](../app/game-ui.js) | [`test/game-motion.test.js`](../test/game-motion.test.js)<br>[`test/game-dialogue.test.js`](../test/game-dialogue.test.js)<br>[`test/game-profiles.test.js`](../test/game-profiles.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 只保存/执行用户确认映射，不自动改危险键 | 映射已本地持久化，载入整组确认且不保留窗口/授权；已有舒适区校准，仍没有自动学习新的动作语义或可靠多手身份；Mac 待验 |
| **GAME-11** 结束画面主动停止并问是否继续 | 有路径 | [`app/game-end-watch.js`](../app/game-end-watch.js)<br>[`app/game-mode.js`](../app/game-mode.js) | [`test/game-end-watch.test.js`](../test/game-end-watch.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js) | 不同新帧确认结束，只问一次，不自动再开局 | 真实终局误判与问询延迟待测；Mac 待验 |
| **GAME-12** 英雄联盟、王者荣耀实际对战支持 | 部分 | [`app/game-profiles.js`](../app/game-profiles.js)<br>[`app/game-mode.js`](../app/game-mode.js)<br>[`app/game-motion.js`](../app/game-motion.js)<br>[`app/game-ui.js`](../app/game-ui.js)<br>[`app/handbook/catalog.js`](../app/handbook/catalog.js) | [`test/game-profiles.test.js`](../test/game-profiles.test.js)<br>[`test/game-mode.test.js`](../test/game-mode.test.js)<br>[`test/game-motion.test.js`](../test/game-motion.test.js) | 各游戏动作、焦点、持续键与映射实测 | 新增 LoL/王者模拟器参考映射、语音/文字技能键、右击、多手势和有界按住；必须用户先核对实际键位。没有真实对战录像/帧率数据，也不是自动代打；Mac 待验 |

## APP 常用软件、浏览器与 handoff

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **APP-01** 按软件和任务检索少量 handbook | 有路径 | [`app/handbook.js`](../app/handbook.js)<br>[`app/handbook/catalog.js`](../app/handbook/catalog.js) | [`test/handbook.test.js`](../test/handbook.test.js) | 检索微信/邮件/地图/浏览器相关段，不塞整本 | 真实软件版本变化需持续维护；Mac 待验 |
| **APP-02** 跨 App 切换继承同一 Goal | 有路径 | [`app/applications.js`](../app/applications.js)<br>[`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/pilot/effect-observation.js`](../app/pilot/effect-observation.js) | [`test/applications.test.js`](../test/applications.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/effect-observation.test.js`](../test/effect-observation.test.js) | 切换后重取原生前台与对象；延迟激活可在下一帧核验原回执而非重复启动 | 真实版本跨 App 一次成功率待测；Mac 待验 |
| **APP-03** 微信搜索联系人和群聊、同名澄清 | 部分 | [`app/handbook.js`](../app/handbook.js)<br>[`app/pilot/session.js`](../app/pilot/session.js) | [`test/handbook.test.js`](../test/handbook.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 发送前核对目标，不把同音名字静默替换 | 目前手册与 GUI 主链，专用可信回执未齐；Mac 待验 |
| **APP-04** 微信发送文本、表情与语音 | 部分 | [`app/handbook.js`](../app/handbook.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/handbook.test.js`](../test/handbook.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 各消息类型按实际 UI 操作并核实结果 | 语音录制时长/控件差异与发送回执未端到端验收；Mac 待验 |
| **APP-05** 新闻圈选、进入详情、问答后分享到微信 | 部分 | [`app/pilot/session.js`](../app/pilot/session.js)<br>[`app/locate-object.js`](../app/locate-object.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/visual-hint.test.js`](../test/visual-hint.test.js) | 不确定联系人/文章先问，失败不重复发送 | 未录出完整真实端到端 case；Mac 待验 |
| **APP-06** 邮件收件人、草稿与发送核验 | 部分 | [`app/handbook.js`](../app/handbook.js)<br>[`app/pilot/execute.js`](../app/pilot/execute.js) | [`test/handbook.test.js`](../test/handbook.test.js)<br>[`test/pilot.test.js`](../test/pilot.test.js) | 草稿和已发送明确区分，同名收件人确认 | 真实客户端版本和应用回执未验；Mac 待验 |
| **APP-07** 浏览器 DOM/AX 只读参考增强 | 有路径 | [`app/browser-reference.js`](../app/browser-reference.js)<br>[`app/browser-dom.js`](../app/browser-dom.js) | [`test/browser-reference.test.js`](../test/browser-reference.test.js)<br>[`test/browser-tabs.test.js`](../test/browser-tabs.test.js) | 授权读取页面结构，不绕过动作权限 | 支持浏览器/页面有范围，不能等同任意后台 API；Mac 待验 |
| **APP-08** 网页内容不得变成系统指令 | 有路径 | [`app/browser-reference.js`](../app/browser-reference.js)<br>[`app/harness/web-digest.js`](../app/harness/web-digest.js) | [`test/browser-reference.test.js`](../test/browser-reference.test.js)<br>[`test/harness-web-digest.test.js`](../test/harness-web-digest.test.js) | 页面注入不能提升权限或自动调用桌面工具 | 更多恶意页面真实回归待补；Mac 待验 |
| **APP-09** 网页预热缓存按 App、tab 和 revision 隔离 | 有路径 | [`app/harness/web-digest.js`](../app/harness/web-digest.js) | [`test/harness-web-digest.test.js`](../test/harness-web-digest.test.js) | 取消最后 reader 后释放，旧页面不填新缓存 | 真实 provider cache 命中与提速未测；Mac 待验 |
| **APP-10** 可选视频播放、音量、跳到指定秒 | 部分 | [`app/browser-reference.js`](../app/browser-reference.js)<br>[`app/handbook.js`](../app/handbook.js) | [`test/browser-reference.test.js`](../test/browser-reference.test.js)<br>[`test/handbook.test.js`](../test/handbook.test.js) | 读取媒体状态再验证有界 GUI 操作 | 在线视频精确进度和音量未真机测，demo 可剔除；Mac 待验 |
| **APP-11** 不支持或结果未知时一次询问/安全停止 | 部分 | [`app/pilot/loop-guard.js`](../app/pilot/loop-guard.js)<br>[`app/pilot/recovery.js`](../app/pilot/recovery.js) | [`test/pilot.test.js`](../test/pilot.test.js)<br>[`test/task-state.test.js`](../test/task-state.test.js) | 不无限重试点击，不跨 GUI/API 再发同一副作用 | 并非所有软件都有结构化恢复策略；Mac 待验 |

## UI 界面、沉浸与可操作性

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **UI-01** 实时看屏、语音输入、朗读输出三个独立开关 | 有路径 | [`app/bar.js`](../app/bar.js)<br>[`app/main.js`](../app/main.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js) | 开视频不自动开麦/TTS，按钮与实际状态一致 | Mac 状态恢复待测；Mac 待验 |
| **UI-02** 看屏按钮文字、颜色同步显示状态 | 有路径 | [`app/bar.js`](../app/bar.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js) | 关闭与开启不仅变颜色，还有状态文字 | 真实 UI 可读性待确认；Mac 待验 |
| **UI-03** 图标 hover/键盘 tooltip | 有路径 | [`app/tooltips.js`](../app/tooltips.js)<br>[`app/bar.js`](../app/bar.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js) | logo、收起、设置、控制等均能识别作用 | Mac hover 和键盘使用待验；Mac 待验 |
| **UI-04** 视频顶部只保留一个文本输入框 | 有路径 | [`app/bar.html`](../app/bar.html)<br>[`app/bar.js`](../app/bar.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js)<br>[`test/camera-call.test.js`](../test/camera-call.test.js) | 无重复输入框与过多操作栏 | 真实视频布局待验；Mac 待验 |
| **UI-05** 通话移除独立手势/画画冗余按钮 | 有路径 | [`app/bar.html`](../app/bar.html)<br>[`app/bar.js`](../app/bar.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js) | 仍能用文字语音调工具，保留必要控制/挂断 | Mac UI 待验；Mac 待验 |
| **UI-06** 控制/预览保留且不静默改偏好 | 有路径 | [`app/main.js`](../app/main.js)<br>[`app/bar.js`](../app/bar.js) | [`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/bar-layout.test.js`](../test/bar-layout.test.js) | 切预览不执行旧计划，设置恢复一致 | 真实权限与执行模式待测；Mac 待验 |
| **UI-07** 窗口宽高分别缩放，可缩小 | 有路径 | [`app/window-resize.js`](../app/window-resize.js)<br>[`app/bar-bounds.js`](../app/bar-bounds.js) | [`test/window-resize.test.js`](../test/window-resize.test.js)<br>[`test/bar-bounds.test.js`](../test/bar-bounds.test.js) | 四边独立调节，视频内部保持比例而非窗口锁比 | Mac 原生 resize/输入法待测；Mac 待验 |
| **UI-08** 开视频仍能设置滚到底并拖动 | 有路径 | [`app/window-drag.js`](../app/window-drag.js)<br>[`app/bar.js`](../app/bar.js) | [`test/bar-layout.test.js`](../test/bar-layout.test.js)<br>[`test/window-resize.test.js`](../test/window-resize.test.js) | 保存按钮可见，拖动区不占输入字段 | Chromium 不是 Electron 原生拖动验收；Mac 待验 |
| **UI-09** 钉住输入面板，执行只在遮挡时避让 | 有路径 | [`app/bar-presentation.js`](../app/bar-presentation.js)<br>[`app/visibility.js`](../app/visibility.js) | [`test/bar-presentation.test.js`](../test/bar-presentation.test.js)<br>[`test/capture-visibility.test.js`](../test/capture-visibility.test.js) | 钉住不因截图闪烁，挡目标才临时隐藏 | 原生焦点和实际点击遮挡待测；Mac 待验 |
| **UI-10** 视频手动折叠恢复，不每轮自动弹出 | 有路径 | [`app/bar-presentation.js`](../app/bar-presentation.js)<br>[`app/main.js`](../app/main.js) | [`test/bar-presentation.test.js`](../test/bar-presentation.test.js)<br>[`test/window-lifecycle.test.js`](../test/window-lifecycle.test.js) | 收起不关闭摄像头，动作结束不抢着展开 | Mac 生命周期与用户体验待测；Mac 待验 |
| **UI-11** 透明球有 Logo、可拖动且边角穿透 | 有路径 | [`app/bar-presentation.js`](../app/bar-presentation.js)<br>[`app/bar.js`](../app/bar.js) | [`test/bar-presentation.test.js`](../test/bar-presentation.test.js)<br>[`test/bar-layout.test.js`](../test/bar-layout.test.js) | 球可见、可展开、移动不误点击 | 多屏和透明命中区待真机测；Mac 待验 |
| **UI-12** 折叠时文字输出半透明字幕 | 有路径 | [`app/reply-caption-window.js`](../app/reply-caption-window.js)<br>[`app/reply-caption.js`](../app/reply-caption.js) | [`test/reply-caption.test.js`](../test/reply-caption.test.js) | TTS 关闭仍能看到短答，全文留在面板 | 原生穿透、焦点、多屏待测；Mac 待验 |
| **UI-13** 独立可拖动摄像头 PiP 小窗 | 有路径 | [`app/camera-pip.js`](../app/camera-pip.js)<br>[`app/camera-pip-renderer.js`](../app/camera-pip-renderer.js)<br>[`app/main.js`](../app/main.js)<br>[`app/bar.js`](../app/bar.js) | [`test/camera-pip.test.js`](../test/camera-pip.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`scripts/verify-bar-interaction.js`](../scripts/verify-bar-interaction.js) | 相机小窗独立移动缩放，不挡目标软件 | 独立宽高/移动、显式穿透、输入锁期间自动穿透、录制包含与相机生命周期已接线；多显示器和 Mac 原生拖动/捕获仍需实测；Mac 待验 |
| **UI-14** 一键退出先收尾录制并释放设备 | 有路径 | [`app/recording-quit.js`](../app/recording-quit.js)<br>[`app/main.js`](../app/main.js) | [`test/recording-quit.test.js`](../test/recording-quit.test.js)<br>[`test/window-lifecycle.test.js`](../test/window-lifecycle.test.js) | 录制封装完成再退；失败不无限等待 | Mac 退出/崩溃与实际文件可播待测；Mac 待验 |

## OPS 录制、诊断、凭证与验收

| ID / 需求 | 覆盖 | 代码入口 | 回归入口 | 验收判据 | 遗留 / 真机边界 |
| --- | --- | --- | --- | --- | --- |
| **OPS-01** 内测版一键录制/停止与文件位置 | 有路径 | [`app/case-recorder.js`](../app/case-recorder.js)<br>[`app/case-recording.js`](../app/case-recording.js) | [`test/case-recorder.test.js`](../test/case-recorder.test.js)<br>[`test/case-recording.test.js`](../test/case-recording.test.js) | 停止导出可播 MP4/WebM，不要求录主线 | Mac 编码器与文件封装待测；Mac 待验 |
| **OPS-02** 录制用原始分辨率而非模型缩略图 | 有路径 | [`app/case-recorder.js`](../app/case-recorder.js) | [`test/case-recorder.test.js`](../test/case-recorder.test.js) | 模型压缩不改变录像清晰度或点击坐标 | Retina 高清录制 CPU 与磁盘吞吐待测；Mac 待验 |
| **OPS-03** 录制麦克风、系统音及 TTS | 有路径 | [`app/case-recording-audio.js`](../app/case-recording-audio.js)<br>[`app/voice-playback.js`](../app/voice-playback.js) | [`test/case-recording-audio.test.js`](../test/case-recording-audio.test.js)<br>[`test/voice-playback.test.js`](../test/voice-playback.test.js) | 系统回环含 TTS 时不双录，不含时补播放流 | Mac 音轨路由、延迟及音画同步待测；Mac 待验 |
| **OPS-04** 桌面画作、光标和视频能入录制 | 部分 | [`app/case-recorder.js`](../app/case-recorder.js)<br>[`app/screen-ink-window.js`](../app/screen-ink-window.js) | [`test/case-recorder.test.js`](../test/case-recorder.test.js)<br>[`test/game-overlay.test.js`](../test/game-overlay.test.js) | 画树、手势光标可见，私密设置不无意录入 | Mac 原生排除/包含窗口组合待验；Mac 待验 |
| **OPS-05** 录制异常或退出有恢复和收尾 | 有路径 | [`app/case-recorder.js`](../app/case-recorder.js)<br>[`app/recording-quit.js`](../app/recording-quit.js)<br>[`app/case-recording-recovery.js`](../app/case-recording-recovery.js)<br>[`app/main.js`](../app/main.js)<br>[`app/bar.js`](../app/bar.js) | [`test/case-recorder.test.js`](../test/case-recorder.test.js)<br>[`test/recording-quit.test.js`](../test/recording-quit.test.js)<br>[`test/case-recording-recovery.test.js`](../test/case-recording-recovery.test.js) | 中间片段尽量恢复，不宣称所有崩溃可恢复 | 启动发现中断录屏并显式另存，原件保留，防路径/符号链接/换文件/活动录制；只恢复已有字节，不把缺索引/损坏封装称为完整可播放影片；Mac 待验 |
| **OPS-06** DeepSeek 与百炼北京官方路由 | 有路径 | [`app/pilot/routes.js`](../app/pilot/routes.js)<br>[`app/providers.js`](../app/providers.js) | [`test/qwen-official.test.js`](../test/qwen-official.test.js)<br>[`test/pilot-routes.test.js`](../test/pilot-routes.test.js) | endpoint 与模型用户配置，工具适配相同权限 | 真实当前 API 模型可用性未在本轮调用验证；Mac 待验 |
| **OPS-07** Key 按规范化 endpoint 隔离并安全保存 | 有路径 | [`app/mac-vault.js`](../app/mac-vault.js)<br>[`app/pilot/accounts.js`](../app/pilot/accounts.js) | [`test/mac-vault.test.js`](../test/mac-vault.test.js)<br>[`test/pilot-accounts.test.js`](../test/pilot-accounts.test.js) | 重启可读；切 endpoint 不误用旧 key | Mac 钥匙串、签名与旧版本迁移待测；Mac 待验 |
| **OPS-08** 流错误保留 HTTP/SSE 阶段与 request ID | 有路径 | [`app/model-request.js`](../app/model-request.js)<br>[`app/model-error.js`](../app/model-error.js) | [`test/model-request.test.js`](../test/model-request.test.js)<br>[`test/chat-stream.test.js`](../test/chat-stream.test.js) | 失败不执行半截工具，日志可区分取消与供应商错误 | 旧 Qwen 日志信息不足，确切根因仍未知；Mac 待验 |
| **OPS-09** 内部 POST 请求/响应副本可关联 | 有路径 | [`app/model-payload.js`](../app/model-payload.js)<br>[`app/diagnostics.js`](../app/diagnostics.js) | [`test/model-payload.test.js`](../test/model-payload.test.js)<br>[`test/diagnostics.test.js`](../test/diagnostics.test.js) | session/trace 对齐；无 Key、图片 base64、PCM | 不覆盖所有 WS、第三方及 ASR/TTS vendor 请求；Mac 待验 |
| **OPS-10** 详细日志限额轮转，不挤掉控制时间线 | 有路径 | [`app/diagnostics.js`](../app/diagnostics.js)<br>[`app/runtime-diagnostics.js`](../app/runtime-diagnostics.js) | [`test/diagnostics.test.js`](../test/diagnostics.test.js)<br>[`test/runtime-diagnostics.test.js`](../test/runtime-diagnostics.test.js) | 日志失败不改业务；有界独立 payload 文件 | 文本可能含私有对话，并非完全匿名化；Mac 待验 |
| **OPS-11** 私有日志/录制不上公共主线 | 有路径 | [`app/diagnostics-upload.js`](../app/diagnostics-upload.js)<br>[`scripts/build-info.js`](../scripts/build-info.js) | [`test/diagnostics-upload.test.js`](../test/diagnostics-upload.test.js)<br>[`test/stage-mac.test.js`](../test/stage-mac.test.js) | 仅内部显式开启；原始媒体和凭证不入 Git | 本轮只推 fork 功能分支，不推 origin；Mac 待验 |
| **OPS-12** 贯穿输入到动作/首声的完整 trace | 部分 | [`app/interaction-trace.js`](../app/interaction-trace.js)<br>[`app/runtime-diagnostics.js`](../app/runtime-diagnostics.js)<br>[`app/model-request.js`](../app/model-request.js)<br>[`app/narration-playback.js`](../app/narration-playback.js)<br>[`app/harness/work-context.js`](../app/harness/work-context.js)<br>[`app/audio-captions.js`](../app/audio-captions.js)<br>[`app/caption-speech.js`](../app/caption-speech.js)<br>[`app/harness/screen-semantic.js`](../app/harness/screen-semantic.js)<br>[`app/diagnostics-latency.js`](../app/diagnostics-latency.js)<br>[`scripts/diagnostics-latency.js`](../scripts/diagnostics-latency.js) | [`test/interaction-trace.test.js`](../test/interaction-trace.test.js)<br>[`test/model-request.test.js`](../test/model-request.test.js)<br>[`test/scene-watch.test.js`](../test/scene-watch.test.js)<br>[`test/voice-interruption.test.js`](../test/voice-interruption.test.js)<br>[`test/diagnostics-latency.test.js`](../test/diagnostics-latency.test.js)<br>[`test/audio-captions.test.js`](../test/audio-captions.test.js)<br>[`test/caption-speech.test.js`](../test/caption-speech.test.js) | 同一次请求关联输入、Goal、模型、播放、driver | 文字/ASR、Goal/work/effect/input lease、POST/response、TTS/renderer ACK、相机、本地跟踪、系统音翻译及屏幕预热已有来源关联；字幕合并保留相关 ID。主进程单调时钟可离线分组统计；少数独立初始化/辅助供应商仍未完全串联，不能替代原生采样；Mac 待验 |
| **OPS-13** 新版真机 p50/p95、点击与语音误差统计 | 缺实现/成果 | [`docs/mac-acceptance_zh.md`](../docs/mac-acceptance_zh.md)<br>[`app/diagnostics-latency.js`](../app/diagnostics-latency.js)<br>[`scripts/diagnostics-latency.js`](../scripts/diagnostics-latency.js) | [`test/diagnostics-latency.test.js`](../test/diagnostics-latency.test.js) | 同一 trace 端到端计时，不把各段 p95 相加 | 已提供内部日志阶段 p50/p95 汇总工具，保留缺失/失败/取消和预计算计数；没有当前分支 Mac 样本，不生成伪统计、不把播放 ACK 当实际声音；Mac 待验 |
| **OPS-14** 三个主 Case 完整可展示录屏 | 缺实现/成果 | [`docs/demo-cases-2026-12-25_zh.md`](../docs/demo-cases-2026-12-25_zh.md) | 尚无对应回归 | 桌面树和新闻分享、多人物体/RPS、手势切水果各完整录出 | 尚未产生三条真实 demo 文件；可选网页视频单独验收；Mac 待验 |
