# 多流改造执行记录：持续推进，不代表整体完成

日期：2026-12-26。需求范围仍是[逐项拆解的十二组需求](aua-multistream-implementation-plan_zh.md)，提交只是可回归、可回滚的工作记录，不作为功能验收终点。

## 已合入：日志驱动的本地语音修复

`75db620` 合入工作区原有语音安装检查、错误分类、设置恢复入口与脱敏诊断，补齐异步检查结果过期处理。全量 Node：1502 项、1500 通过、2 跳过；Chromium 安装设置检查通过。文件存在不等于模型已安装成功，也不等于 ASR 准确率已提高。

## 已改代码：音频块连续播放

### 路径

`稳定文本片段 → AVSpeechSynthesizer.write → 分块 PCM 拉取 → 单轮播放队列 → WebAudio 调度 → 本地 WebRTC 输出`

- 新增兼容的 `anydive_tts_read_chunk` 协议：等待、PCM、结束、失败分开。原 `read` 保留，旧 native 库和缺失音色仍可在**尚未播放任何音频**时回退 CLI。
- 原生积压和单次音频长度有上限；JS 每次拉取至多 4096 个单声道样本。首块可用即交给播放，不等整段合成完。
- 一次回复使用一个 playback ID，文字后续到达时继续入队。最多四个约 100 ms 的块等待播放，用实际消费 ACK 返回容量，不无限推 IPC。
- WebAudio 按时间连续安排音频源，只在整轮结束排空一次 WebRTC 尾音，不再每句固定等待 250 ms。
- duck 作用于同一 gain，后续块继承音量；取消将全部已排队 AudioBufferSource 停止，迟到 PCM/ACK 不会复活旧输出。
- 合成首次出块、合成结束、实际播放、结束分别记录。已经进入播放的文本失败后不重试，避免重复念出半句话。
- 录屏仍订阅同一 post-gain 输出流；没有绕过 AEC 或另开系统朗读。
- 本地 Kokoro/CLI 回退目前仍按文字片段合成完整 PCM，但这些片段也可进入同一个连续播放队列；不把它们描述成原生块合成。

### 已验证与未验证

- Node 全量：**1513 项、1511 通过、2 跳过、0 失败**。新增 11 项覆盖原生块边界、过期/取消、背压、异常音频、连续文本与失败后不重播。
- 真实 Chromium：8 块连续播放只产生一次 playing/ended；duck 正常；经相同输出流录制为 Opus/WebM，解码得到约 0.84 秒非静音音频，无页面错误。取消和代际隔离由 Node 主进程/renderer 联合测试覆盖。
- **未在此 Linux 环境编译 Swift，也未测 Mac 原生首声、打断 p50/p95。** 同事需用更新后的 Speech.dylib 真机验证；没有新 dylib 时保留旧兼容路径。

## 已改代码：ASR/TTS 通道独立性

ASR/TTS 是两个可关闭的通道，不是“交互会话开关”：

| 操作            | 应取消                           | 必须保留                                                   |
| --------------- | -------------------------------- | ---------------------------------------------------------- |
| 关闭 ASR        | 未提交识别、麦克风识别订阅       | 文字输入、文字输出、图像、当前有效 Goal、TTS（若单独开启） |
| 关闭 TTS        | 在途合成及待播音频               | ASR、文字回复、图像、动作、录制                            |
| 摄像头/看屏开关 | 对应感知订阅及不再有效的来源证据 | 无依赖的 Goal、其他通道                                    |

本轮已改：

- 关闭 ASR 使用独立 `voiceStop`，撤销该输入代的权限等待、初始化和迟到识别；不改变 goal/epoch，不清除问题，也不取消当前 TTS 或已开启相机。
- renderer 仅释放自己的麦克风/ASR 音频上下文，保留相机流、桌面流、文字输入和独立播放上下文；新旧 AudioWorklet 输出用独立代号隔离。
- TTS 按 `speakReplies` 开关运行，不再依赖 `voice && dictation`。没有 ASR 配置也可以用文字输入触发朗读。
- 开视频不自动开麦、不自动开启 TTS；首次开启由用户点击相应通道按钮。
- 桌面语义观察的准入改为看屏 opt-in/通话 assist，而非麦克风状态；原有前台截图/动作保护仍在，尚未取消所有捕获互斥。
- Node 全量 **1518 项，1516 通过、2 跳过、0 失败**。新增回归覆盖旧 ASR 回调、晚到麦克风授权、目标/问题/TTS 保留、文字输入时的独立朗读与图像准入。
- 真实 Chromium：视频开启不请求 ASR/TTS；显式启动/关闭 ASR 后相机帧继续，文字收发可用。Mac 真人声纹、设备路由和真实捕获延迟未在此环境验收。

## 本轮继续实现：Goal、记忆与工作所有权

这不是另一个 LLM 总线，也不是固定「压缩→决策→定位」串行链。总线仍是确定性权限/版本管理；模型只提出候选。

- 新增 `harness/work-context.js`：planner、observer、memory、speech 工作有固定的 Goal token；screen/camera/call/control 有独立 source revision。工作声明自己实际使用的输入，来源关闭只取消依赖它的工作。已经错过来源代际的旧工作不能在稍后偷偷订阅新来源。
- Harness scope 内的 intent 才互相 supersede。一个通话观察 intent 不再直接 abort 无关的桌面 intent。
- `Pilot` 主任务捕获一次 token，动作、问题、计划和记忆写回均使用它。恢复设置、结束通话和任务出栈以 Harness 账本为准；旧本地快照不能复活已替换目标。局部兼容视图仍保留，不能据此说已经消除了所有双写。
- `syncGoalPlan` 已接入真实回执，动作计划标记为 `dispatched-unverified`/`needs-check`，不是把驱动返回当成功。动态 plan/effect 放在 checkpoint 后部，避免破坏稳定前缀复用。
- 问题有独立 ID：来源取消后只能清理自己那一个挂起问题，不会误删下一轮的问题；迟到确认不能修改新 Goal。
- `Conversation` 的压缩属于只读 memory work；原始轮次、压缩笔记、短引用都保留 speaker/Goal 来源。模型输出中的自填 owner/scope 被忽略，只继承真实来源。摘要不持有桌面权限，也不阻塞前台。

## 本轮继续实现：副作用回执与恢复

新增 `harness/effect-ledger.js` 并接入原生执行边界：

1. `prepared → dispatched` 仅表示准备/发送；驱动可能已经投递后抛错时保留 `unknown`，部分打字保留实际发送字符计数。
2. 同 fingerprint 的未知风险输入即使跨 Goal 替换也不能自动重放。更换 frame 号不能绕过。未知记录不因历史满了而静默淘汰；满容量时拒绝新操作。
3. `unknown` 阻止所属 Goal 被模型的“完成”结束；收到具体 effect ID、有效时间戳和可信回执/观察/主人确认才可协调为 verified/failed/compensated。
4. 在实际 Pilot 流程里向主人展示具体回执编号和动作种类。确认“没有发生”也必须重新截图、重新规划，不能接着发送存下来的旧队列；模糊回答或来源被关闭则继续暂停。
5. 原生释放某一个按键失败时，仍尝试释放其余按键/鼠标，不让 abort listener 抛错终止进程；回执保留释放错误。

**不是通用回滚引擎。** 这里只实现记录、未知结果核对和重试屏障，没有根据模型口头指令盲目 Undo，也不自动撤回消息/转账/删除。正常 dispatched 的应用级成功仍需要具体场景的观察；没有宣称所有 App 副作用都可以核实。

## 本轮继续实现：捕获、视觉与文本通道

- 新增 `harness/capture-broker.js`：共享 Mac 桌面、屏幕语义预热和字幕裁剪的捕获准入；当前容量 1、队列 8。前台必须用新捕获，后台可以借同一上下文的 overview；区域裁剪不能被当成完整屏幕。
- 被复用帧保留原始 timestamp/sequence，不能把同一张缓存图算作第二次稳定证据。显示器、应用、来源关闭和 clear 都 fence 迟到结果。外接屏 bounds/DPR 变化后旧截图不能套进新坐标系。
- 背景捕获/HTTP 被前台抢占属于让路，不再误报为 Key 错误或翻译故障；记录 `schedulerYields`。字幕和语义读取有不同 waiting key，不相互覆盖队列。
- 屏幕开关不再重建支持 Pilot 的 DeepSeek/compatible 客户端。摄像头、assist、通话生命周期分别使相应工作失效；独立文字、问题、已完成回复的播放与 ASR 不被统一 stop。
- 新增 `pilot/text-session.js`：关闭实时看屏时仍通过同一个 DeepSeek/Qwen transport 和记忆处理文字，不携带旧截图，不开放桌面动作。显式屏幕画画仍可执行，来宾不能借文字通道取得控制权。
- SceneWatch 在固定观察 Goal 下注册只读 camera/call 工作；关闭来源或替换 Goal 后，旧 VLM 回来不能发表结果，也不取消无关屏幕工作。
- ASR/TTS 同时关闭时，文字和图像路径照常独立使用。Logo 折叠状态新增独立半透明、click-through、无焦点字幕：流式更新，最终短答停留约 9 秒；全文仍在主面板。字幕不是绘图，不启用 TTS。
- 一个 Goal 里每次模型响应使用独立输出 token：工具撤销自己的临时解说后，后续回答仍能继续流式发声。只读 inspect 不再被误算为真实桌面动作而静音。

本次续作又把纯通话显式屏幕参考、一次性页面翻译、定位提示及游戏结束区域采样迁入 broker（详见下节）。仍有 legacy `media()` 等专用捕获路径未统一，本地设备/CPU/所有动作也不是一个全局抢占队列。

## 12/26 继续复盘：跨管线所有权与组合场景

本节接续 `a57b3ef` / `941624b`，不是重新交付一个“第一阶段”。这些修改针对任务、记忆、截图和输出之间的契约，不是放松权限或扩大重试。

| 问题 | 修改机制 | 对应代码与回归 |
| --- | --- | --- |
| 页面翻译迟到后还能输出；停止翻译、切换来源不能及时释放请求 | 独立 `PageTranslation` 只读 worker；绑定提交时 signal，不新建/替换桌面 Goal；snapshot/截图/模型/最终 URL 核查均 race 取消，最终结果还需通过应用、屏幕与活动页面校验 | `page-translation.js`、`main.js`、`page-translation.test.js`、`voice-interruption.test.js` |
| 多个网页消费者共用请求，一个取消误伤另一个；reset 后旧内容重填新缓存 | WebDigest 按请求保留 reader 集合，最后一个 reader 离开才取消；generation 阻止旧请求覆盖缓存，等待数有界。预热 worker 独立注册，活动 tab 与 app/display/source 锁定，不再用“最近抓过的任意页面”冒充当前页 | `harness/web-digest.js`、对应单测 |
| 相同像素跨 App/外接屏/DPR 被错误视为相同语义上下文 | ScreenDigest 同时比较图像和捕获几何，保存 bounds 副本；每次分析有取消 controller。AX 在捕获屏幕 bounds 下归一化，OCR 只作失败回退；结果接受前再次检查显示器和 App | `harness/screen-digest.js`、`pilot/capture.js`、主进程 AX 回归 |
| broker clear 后新任务借到了尚未退场的旧 promise | 每个借用检查 generation/source/signal；clear 即刻释放本地等待，即使旧捕获适配器不合作，也不能复活或污染缓存 | `harness/capture-broker.js`、对应单测 |
| 调设置后 bus Goal 指向设置请求，本地却恢复旧任务；恢复丢约束 | Harness 内部不透明 checkpoint；仅在同 scoped intent、同栈、无新 effect、精确 Goal token 下协调旁路操作。保留完整账本而非截短的 model summary；旧 Goal 只恢复为新 revision 的 paused 状态，不恢复截图、点击队列或执行权 | `harness/bus.js`、`pilot/session.js`、`pilot/text-session.js`、Goal/Pilot 回归 |
| 关闭看屏后文字输入不能调助手设置，或调设置吃掉未回答问题 | 新增 `localOnly` 工具权限，区别于更严格的 `inkOnly`。只暴露 assistant/显式绘画，不暴露 desktop/ask_user；owner 设置旁路保留原问题，来宾不能取得权限。Qwen 走真实 transport + mock HTTP 核验 payload | `pilot/text-session.js`、`pilot/transport.js`、`windows/chat.js`、Pilot 回归 |
| 新的本地指令没启动下一次 Pilot.ask，旧 planner 仍返回动作/发言 | planner 捕获自己的 scope intent signal；直接绘画/清除等快路也能撤销旧工作并清除 busy。另一位来宾/摄像头 intent 不因此取消无关桌面工作 | `pilot/session.js`、`main.js`、主进程语音/文字接线回归 |
| 绘画把迟到结果标成全局“最新输入”，或借用另一说话人的状态 | 在请求准入时捕获身份、scope/revision 和显示器几何；主进程提交与渲染 ACK 使用同一 token。新的同 scope 输入/换屏拒绝旧结果，独立来宾输入不会把 owner 的画作改属给来宾；已接受动画生命周期不随普通说话被清掉 | `main.js`、Pilot 与主进程交叉 scope 绘画测试 |
| 等待记忆恢复时已改 Goal；取消/准入失败留下假 busy run | 先等待可取消恢复并确认仍拥有本轮，再修改文字 Goal。视觉入口也检查已取消 admission；容量不足、恢复失败均释放本轮，不暂停无关任务，不让取消路径创建新 Goal | `pilot/text-session.js`、`pilot/session.js`、Pilot 回归 |
| 摘要适配器不响应 abort，内存工作 promise 长期占住 | 压缩等待 race 本地取消；迟到 provider 成功/失败均不能发布内容或清除下一份摘要工作。历史来源仍保留，前台无需等压缩模型 | `pilot/conversation.js`、`conversation.test.js` |
| 游戏结束观察因前台截图抢占就被永久关掉；重复缓存帧被算两次确认 | 游戏观察请求使用 P2；抢占/排队上限只让路、清除跨间隙证据，不撤销订阅。两次确认必须来自不同捕获时间；无效/未来时间戳拒绝。真实 provider 失败和总预算仍停止，不无限重试 | `game-end-watch.js`、`game-mode.js`、真实 CaptureBroker 组合回归 |

纯通话只读桌面参考使用独立 snapshot Capture，清理它不会停止进程级 native 主截图源。不同消费者共享准入，不等于把相机、麦克风、本地跟踪都串进同一把截图锁。

## 本轮验证记录

- `a57b3ef` / `941624b` 时的 Node 基线：**1569 项，1567 通过、2 跳过、0 失败**。下列原有记录属于该基线；本次续作结果另列在本节末尾。
- 新回归覆盖：来源粒度取消、跨 scope intent、旧记忆写回、来宾权限、真实 executor 未知输入、主人核对后新截图重规划、迟到确认、Goal 恢复/出栈、动态计划前缀、DeepSeek/Qwen 真 transport mock 的无屏文字路由。
- 真实 Chromium：相机开启不启动 ASR/TTS；关 ASR 后相机帧继续、文本可提交。8 个 PCM 块只有一次 playing/ended，duck 生效；相同播放流录为 Opus/WebM 并解码得到约 **0.84 秒非静音音频**。这不是 Mac 外放 AEC 成绩，也不是演示影片。
- 从暂存区独立导出代码（不含工作区残留）再跑全量：同为 **1569 项 / 1567 通过 / 2 跳过 / 0 失败**。
- 完整 Chromium renderer 脚本：通话单输入框/单工具栏、看屏状态文字与键盘 tooltip、带 padding 的动画定位圈/显式框、旧 revision 拒收、设置拖动/小屏滚动、主人来宾昵称声纹分组与独立 consent、迟到麦克风/相机授权、悬浮球展开、游戏预览/规则锁/暂停、真实 SVG 顺序播放 ACK/取消/减弱动态效果、DOM 私密输入过滤通过。修正了旧脚本仍期待 rect、默认 10 秒和“零安装文件探测”的过时断言，没有去掉动画、几何和不自动下载/开麦检查。
- 字幕 renderer 在 280/720 px 宽度通过两行布局、Unicode、HTML 不执行、pointer-events 测试；Electron 原生窗口穿透/焦点/外接屏仍需 Mac 测试。
- 修改文件格式与 `git diff --check` 检查。仓库全量 Prettier 另有 4 个原有未改文件报格式警告（`controls/mac.js`、`ink-data/README.md`、`goal-state.test.js`、`shortcuts.test.js`），没有把它说成全仓格式检查通过。
- 本轮再次读取私有仓库增量：最新包时间为 **2026-12-26 00:06:02（北京时间）**，包内仍是旧构建 `f34427b`；它只能作为历史症状证据，不证明本次代码真机有效。原始转写、截图、联系人、Key 均未加入分支。

### 本次续作的最终自动验证

- 从暂存区独立导出（不含未提交残留/私有日志），使用 Node 22 重跑全量：**1635 项，1633 通过、2 跳过、0 失败**，约 22.1 秒。相较 `941624b` 基线新增 66 项；没有删除原来的权限/取消/inkOnly 检查。
- 导出检查曾发现普通文字提交不该因为绘画而提前依赖显示器对象；已将几何获取限制在绘画路径，保留原 typed-command 回归，修复后重新导出并跑完整套件。
- 完整 Chromium `verify-bar-layout.js` / `verify-bar-interaction.js` 再跑通过：视频设置滚动与拖动、昵称声纹/授权、单输入框、看屏状态/tooltip、相机镜像标注、悬浮球展开、游戏预览/暂停、实际 SVG 笔画 start/finish/cancel，以及 DOM 私密输入过滤。
- 修改过的 JavaScript Prettier 检查、暂存区 `git diff --check` 通过。历史 Markdown 表格没有为格式化整篇重排；全仓仍有前述 4 个原有格式警告。
- 推送前再次 fetch fork 并核对私有诊断仓库；没有新的同事提交需要合并，也没有更新构建的真机日志。仍不能把旧构建 `f34427b` 的记录当成本次通过。
- **没有 Mac 编译、真人声纹/外放 AEC、点击命中率/首声/打断 p50/p95，也没有三条完整 demo 录像。** 原生编译由同事处理；这里的自动检查只是回归证据，不是整体验收或性能承诺。

## 十二组需求覆盖与缺口

| 需求组                 | 当前代码覆盖                                                  | 不能据此声称通过的项目                                            |
| ---------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------- |
| 多源/总线/持续触发     | HTTP/捕获准入，来源 revision，视觉观察独立于播报              | 并非全部设备/CPU/执行资源已统一调度；混合压力真机未测             |
| Goal/记忆/恢复         | 权威 Goal token、来源化摘要/引用、回执、挂起问题所有权        | 兼容 TaskMemory/GoalState 尚存；通用自动补偿未做                  |
| ASR/停顿/灵敏度        | 既有 partial/结句/声纹准入、本地引擎诊断与独立开关            | 中英混说识别率、自然停顿、外放主人检出率没有新真机数字            |
| 主人/来宾/昵称         | 既有本地身份授权；新工作/记忆不提升来宾权限                   | 多人真实声纹误判/授权 UI 全链路未验收                             |
| TTS/表达/打断          | PCM 连续队列、独立 mute、逐响应 token、duck/cancel            | 新 native dylib 编译和实际首声 p50/p95 未做                       |
| 点击/焦点/多屏/副作用  | 既有 grounding 屏障保留；捕获代际、未知重放屏障               | 未测新版真实点击命中；不同 UI 状态不是同一 fingerprint 的完备识别 |
| 通话/双画面/翻译/时间  | 来源选择性取消、固定观察 Goal、字幕捕获调度；既有系统时间快照 | 系统音路由/同步翻译/摄像头开关 Mac 压力测试未做                   |
| 画画/文字/标注         | 既有语义工具、字母/汉字笔画、布局/TTL/清除                    | 本轮未重画素材；圣诞树 + Merry Christmas 真机片段未录             |
| 手势/游戏/文本语音控制 | 既有 VLM + 本地跟踪、映射确认/停止保护                        | 切水果实际跟手率、LoL/王者专用自动操作不在已验收范围              |
| 软件/浏览器/手册       | 既有常用 App 手册、只读 DOM/reference 保留                    | 微信联系人/群聊/发送到目标联系人仍须逐例真机验证                  |
| UI/沉浸                | 既有 pin/手动收起保留；独立流式短字幕                         | Mac 原生 resize、遮挡、焦点、hover 全矩阵未验收                   |
| 录制/诊断/Key          | internal 开关保留；新增 work/effect 技术字段；音轨浏览器回归  | Mac 音频混录/清晰度/异常退出与三条真实 demo 视频未完成            |

这些是持续工作的可验证记录，不是“100 多项功能全部完成”或“99% 全双工”的声明。一次 push 不构成验收，不把 mock 的成功算成 Mac 实机点击、语音或录制成绩。编译仍交给同事，本环境不冒充 Mac 真机。
