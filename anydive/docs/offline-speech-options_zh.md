# 中英混读与可选离线 ASR / TTS

日期：2026-12-25。**候选与接入设计，未实现的新引擎不能在设置中选择。** 本轮没有下载模型、安装运行时、更换默认引擎或新增供应商/凭证；按最新反馈重新评估可选开源离线引擎，但不新增云供应商/凭证。具体模型档位要结合用户 Mac 芯片、内存及真机录音选择。

## 1. 先改善现有链路

- ASR 保留当前 Apple recognizer 和已接通的最多 24 条短 contextual phrases（App、当前选项、配置称呼）。提示是识别偏置，不是指令，不读取大段网页当词表；不能保证解决中英 code-switch。
- 先固定主语言，与自动检测在同一组短句上比较；不逐个英文单词切 recognizer，不把数字/联系人交给模型猜。含混的收件人/金额应澄清，不能因低延迟目标降低身份阈值或绕过 commit。
- TTS 继续使用设置中的音色选择、试听、语速和预热；混合句优先验证一个能自然处理两种语言的声音，不为每个英文词切声音。“温柔”由用户试听选择，不宣称某个音色一定符合。
- 测试含“打开 WeChat，找测试联系人”“把 README 发到测试草稿，不要发送”“选第二个 tab，不是第一个”等合成短句；保存逐字转写和实体准确率，TTS 检查缩写/数字/停顿。模型声称支持中英文，不等于短句混说必然准确。

## 2. 开源离线候选

仅依据项目官方文档列能力，不提供未实测的内存、延迟或优胜排名。运行库开源许可证与具体模型/音色许可证分别核对，不能把库许可证当成所有权重的许可证。

| 候选 | 适合的角色 | 边界及 AnyDive 当前状态 |
| --- | --- | --- |
| sherpa-onnx + 中英流式 Paraformer | 需要 partial、实时字幕和快速预选的 ASR 候选 | 官方列出中英双语 streaming 模型；AnyDive 尚无适配器。模型档位、混说准确率和打断预算要实测 |
| sherpa-onnx + SenseVoiceSmall int8 | 短段最终转写/可选纠错候选 | **non-streaming**；用 VAD 切短段不使其变成原生流式。不能把它的整段结果当低延迟 partial，也不默认再加一条阻塞主链的复核 |
| whisper.cpp 多语模型 | 复用现有本地 Whisper 通路的兼容候选 | 项目支持 Apple Silicon / Metal。滑窗示例不等于天然低延迟流式；中英混读使用多语模型，不选 `.en` |
| sherpa-onnx + Kokoro v1.1 多语 TTS | 中英及混读、可选音色的本地合成候选 | 官方明确支持中文、英文和混读；AnyDive 尚未接入。试听自然度并测试分句/取消，不以“多语”保证温柔或固定延迟 |

**本轮建议先评测的组合：中英流式 Paraformer INT8 + Kokoro v1.1 多语 INT8，统一采用 sherpa-onnx 运行时。** 这是候选排序，不是实测优胜排名；保留 Apple 为可选回退，与现有 Whisper 多语模型做同场景 A/B。SenseVoiceSmall 是单独的最终转写候选，不默认加到每句话的串行关键路径。DeepSeek/Qwen 仍处理文字/图片，不因替换 ASR/TTS 就变成原生音频全双工。

- Paraformer 官方中英在线模型页列出 INT8 encoder/decoder 示例，文件列表分别约 158 M / 68 M；这只是两个权重的磁盘体积，不含其他文件，也不是内存或延迟保证。模型仓库标注 Apache-2.0。
- Kokoro 官方多语 v1.1 方案明确列出中文、英文、混读及 INT8 变体；中文/英文声音要逐个试听。Kokoro-82M 模型卡标注 Apache-2.0；发布时仍逐项核对实际导入的模型、音色及前端依赖许可证。
- 首字/最终字/首音 p50 与 p95、中英 App 名/人名/数字准确率、连续监听 CPU/RAM、取消尾音、崩溃后下一轮可用都要测。不开常驻双 ASR，不为换引擎另造 speaker/Goal 权限通道。
- **引擎替换不解决“每次要靠语音触发”**：持续观察任务仍需 Goal-owned 帧事件、稳定变化过滤、single-flight/latest-only、语义结果/动作回执去重及取消；普通摄像头聊天当前没有持续裁判调度器。

### 官方来源

- [sherpa-onnx 中英流式 Paraformer 模型文件](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-paraformer/paraformer-models.html)
- [中英 Paraformer 模型许可证](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en)
- [Kokoro-82M 模型卡/许可证](https://huggingface.co/hexgrad/Kokoro-82M)
- [sherpa-onnx SenseVoice 非流式模型及 int8 文件](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)
- [sherpa-onnx Kokoro v1.1 多语/混读模型](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html)
- [whisper.cpp 官方仓库](https://github.com/ggml-org/whisper.cpp)

## 3. 与当前代码的距离

- 已有 `app/local-services.js` 的 `whisper-server` `/inference` 接口，默认 `127.0.0.1:8178`，支持 `ANYDIVE_WHISPER_PORT`。现有安装说明见 [本地模型和 Whisper](local_zh.md)。不是从零实现离线 ASR。
- 但当前 Whisper 开关受连接类型约束；**不是已实现“DeepSeek 后端＋任意独立本地 ASR/TTS”自由组合设置**。新候选需要独立引擎选择与适配，不应逼用户更换任务模型。
- `app/asr-context.js` 已接 Apple context；`app/narrator.js` 使用现有系统合成/可取消播放。尚无 sherpa/Kokoro adapter，不要把下面的接口约束写成现有产品功能。

## 4. 后续接入约束（待实现）

1. **独立选择**：ASR、TTS 与文字/视觉后端分别配置；设置展示本地模型版本、健康状态、试听/测试结果和实际离线能力，不默认下载。
2. **用户安装/导入**：独立本地进程只绑定 loopback，支持手动导入或离线拷贝模型包；核对校验和与许可证，不运行模型仓库任意安装脚本。不得对公网开放录音接口。
3. **监听时预载**：用户开启监听后预载，不在第一句话才临时加载；报告冷/热首字、内存和 CPU，不能只报平均速度。
4. **统一所有权**：ASR 片段绑定 utterance/generation；TTS 绑定回复 token、顺序队列及取消信号。引擎迟到结果不能重启旧 Goal 或播报；复用现有声纹/回声准入，不让外部语音成为控制指令。
5. **双路有条件启用**：确有收益才加最终转写仲裁；partial 仅预选，final 决策在 commit 前完成。两路在身份/收件人/数字上冲突要澄清，不“投票”出授权，也不能先执行再被精修改写。
6. **离线失败不偷换云端**：明确提示服务不可用；仅在用户显式允许且 on-device 验证可用时才用 Apple 本地兜底。纯离线 ASR/TTS 不代表 DeepSeek 收不到转写和屏幕；任务后端的数据路径仍须说明。

验收沿用 [Mac 真机模板](mac-acceptance_zh.md)，补充中英实体错误、热词偏置误识别、取消尾音、功耗/内存、服务崩溃及离线断网场景。本轮仅提出方案，未宣称接入、性能或真机准确率已通过。
