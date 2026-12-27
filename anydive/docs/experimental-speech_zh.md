# 可选实验语音：Qwen3-ASR / FunASR 输入，系统 / CosyVoice 输出

更新：2026-12-27。**默认仍为 Apple Speech + 系统音色**。按本轮试用要求新增独立的 `experimentalSpeech` 配置；不会复活旧 `localSpeech` / Kokoro / Melo 设置。

## 已接入与尚未验收

- **Qwen3-ASR 0.6B** 新增 opt-in 本地路径：官方权重 + 社区 `mlx-qwen3-asr`，仅 Apple Silicon / macOS 14+。持续输入 PCM、每 0.8 秒窗口增量解码，15 秒有界窗口、文本尾部允许修订；结束会立即处理剩余音频，不凑齐下个窗口。不是官方 vLLM 服务或模型原生全双工，也不是端到端 0.8 秒延迟保证。
- FunASR 使用本地 **Paraformer-zh-streaming**，CPU、600 ms 分块；不要填离线 Paraformer / SenseVoice checkpoint。首次启动验证并预热流式模型。
- CosyVoice 使用本地仓库和 **Fun-CosyVoice3-0.5B-2512**，CPU、授权参考音色。文本由现有 Harness 按句段送入，引擎返回分块 PCM；不是整篇回复结束后才播，也**不声称这版已接模型原生的跨句文本生成器**。
- CosyVoice 流式固定自然语速 **1×**；保留的语速设置仍供系统音色使用，不将上游不支持的流式变速当作已经生效。
- 常驻的是模型进程，不是无限循环模型请求。麦克风 / 系统声音拥有独立进程、cache 和 generation；系统音不获得主人权限。
- ASR 沿用 VAD、声纹准入、partial 预理解 / final 授权；不通过换 ASR 放宽 owner/guest 隔离。TTS 复用现有 WebRTC 播放、duck、字幕进度、录屏混音和取消屏障。
- 无新增云推理供应商、Key 或监听端口。运行时禁止网络连接，不下载权重、不录音到磁盘；只有用户点击安装并通过原生确认框后，独立安装器才联网下载依赖与模型。
- 当前验证为 Node 逻辑/协议、Python 子进程协议 smoke 和 UI 检查。**未在 Mac 真机加载真实模型或测得准确率、首字/首声 p50/p95；不保证比系统引擎更快。** 不自动切换到联网服务，失败会提示，可手动切回系统。

## 先用一键安装（不需要终端）

设置 → 连接 → 语言与朗读 → **实验本地语音**：

1. 停止当前实时语音 / 通话，点 **一键安装 Qwen3-ASR 0.6B**、**一键安装 FunASR** 或 **一键安装 CosyVoice**。
2. 确认下载。程序在 AnyDive 私有数据目录自动准备独立 Python、依赖与权重，随后加载检查、填写路径。无需先装 Python、Git 或 Homebrew；不修改系统 Python / PATH，不请求管理员权限。
3. Qwen3-ASR / FunASR 安装成功后在设置表单选中该输入引擎，点保存再试用；安装动作本身不会打开麦克风，也不会自动保存新设置。两个引擎安装在独立目录，不覆盖彼此；再次点对应安装按钮会复用完成的安装并恢复对应路径。切回 Apple 只需选择系统输入引擎并保存。
4. CosyVoice 安装后，点 **选择参考音色 WAV…**，选自己或获授权的录音，填写录音逐字稿并确认使用权，再试听、选择 CosyVoice 并保存。不会自动使用陌生人的音色，也不会替换现有系统朗读；换参考录音会清掉旧逐字稿与授权勾选。

安装界面显示当前步骤和下载字节数，支持取消与重试；已完整安装的环境复用，取消保留缓存。只有本地模型加载检查通过才写入完成记录，失败不更改原语音设置。取消/退出会终止安装进程组，不能留下后台安装任务。

- FunASR 支持 macOS arm64 / x64 的实验安装；Qwen3-ASR / CosyVoice 一键入口暂限 **Apple 芯片原生 arm64 构建**。Intel / Rosetta 构建不支持此 MLX 路线，请保留 Apple 输入 / 系统朗读。
- 首次需要联网并下载较多文件；安装前分别检查至少 **8 GiB / 16 GiB** 空闲空间（预留缓存与展开空间，不是声称下载恰好这么大）。网络不通、某些依赖缺少编译工具时会报明具体步骤；不自动安装 Xcode，不隐藏失败。
- 16 GiB 是本安装器给 CosyVoice 的保守**可用磁盘空间**门槛，不是要求 16 GB 内存，也不是模型权重大小。空间不足时显示实测可用量和差额，在任何下载前停止；不会删除个人文件或自动改语音设置。Qwen3-ASR 与系统朗读可独立搭配，不必安装 CosyVoice。
- 固定 uv 0.14.0 和 Python 3.11.18，uv 与两份源码包使用固定 SHA256 校验；CosyVoice / Matcha 使用固定 commit。Python 依赖从 PyPI，权重从对应 ModelScope 官方模型仓库下载；FunASR / CosyVoice 的模型仓库 `master` 权重不是本地固定 hash 锁定，不声称供应链全部冻结。Qwen3-ASR 使用下述固定权重版本和文件校验。
- 这是实验安装通路。**安装流程主要由安装器模拟、真实 Python 辅助进程与 Chromium UI 测试覆盖；官方源码下载与 SHA256 已在本环境实测，尚未在 Mac 上完成真实依赖下载/模型安装。** 不把自动填路径当作真实模型速度/准确率验收。

### Qwen3-ASR 本地试用边界

- 路线：Qwen 官方 `Qwen/Qwen3-ASR-0.6B` 权重 → 社区 `mlx-qwen3-asr==0.4.4` → MLX / Metal → 现有 NativeDictation → 声纹准入 / Harness。不是新增云服务，安装后推理不需要 API Key。
- 固定 ModelScope revision `3b885f72b1733a6a50dc17a597fb4135c3d656a0`，下载白名单中的 JSON、词表与 safetensors；逐文件 SHA256 验证，不执行模型仓库代码。运行时 wheel 也固定 SHA256；MLX 固定 `0.30.6`（有 macOS 14 的 arm64 wheel）。依赖树并非全部哈希锁定，不宣称供应链完全冻结。
- 官方 safetensors 大约 **1.75 GiB**（不是 4-bit 权重）；安装前预留 **8 GiB 磁盘空间**。这不是运行内存保证；内存占用、麦克风 + 系统音双路的 Metal 争用和视频并行负载要在目标 Mac 测试。
- 不安装 Torch / vLLM / pyannote 或额外麦克风服务。现有应用继续负责采音，输入保持 24 kHz PCM，再转换为模型要求的 16 kHz；每路单独模型进程、每句话重新建 streaming state，模型本身预热复用。
- 窗口输出是**可修订的累计文本**，不能像 FunASR 片段一样重复拼接。worker 的输入有信用窗口/有界队列；取消时先退休 generation，正在计算的旧结果不能授权下一轮。既有 partial 只预理解、final 通过准入再执行的边界不变。
- 自动语言识别允许中英混说；**不等于自动分离混音、识别主人身份或声纹更宽松**。访客聊天/主人操作授权依旧由 Harness 决定，不能因为模型识别到了文字就让访客控制电脑。
- 一键安装会检查本地加载和同一增量 API，失败/取消不动原来的设置；只打开设置不下载、不启动模型。缺失依赖或模型时明确报错，不偷偷使用云端或退到其他引擎。
- **本轮没有 Mac 真机完成下载、加载和实录对照**。Linux 下实际跑过 JSONL 子进程、PCM 重采样、修订/取消等协议测试，模型计算由 fixture 替代；这些不能证明准确率或跟嘴程度。优先用同一批“AnyDive / AnyDad”、中英混说、自然停顿、耳机/外放和桌面↔视频切换做对照。
- TTS 不因选择 Qwen3-ASR 而改变；建议先保留你已选的系统音色。设置仅列实际能被第三方接口调用的音色，不承诺系统 Speak & Read 中所有 Siri 声音都可用。

### 安装进度与下载失败

- 设置中显示 **当前第几步 / 总步骤数**、已耗时、当前下载文件、真实接收量；已知当前文件大小时显示该文件百分比。模型下载还显示已下载文件数和并发下载数；**这不是整个安装的百分比**。
- Python、依赖安装和本地加载检查没有可靠百分比时，显示不定进度条和最新脱敏输出。30 秒没有新输出会提示仍在等待进程，并可取消；不把计时器当作下载心跳，不伪造预计剩余时间。
- 关闭、重开设置会读取同一安装任务的当前状态，不重新开始安装。取消和失败后停止计时；迟到的旧输出不会覆盖下一步或下一次安装。
- CosyVoice / Matcha 源码优先从 GitHub `codeload.github.com` 固定提交直链获取，避免每次先经过 GitHub API；连接或 HTTP 失败时最多使用一次官方 API 备用路线。两条路线都必须通过原有固定 SHA256，不使用第三方镜像或关闭校验。
- 错误会显示失败域名、HTTP 状态（例如 403 / 429）、可用的限流等待秒数或网络错误码；不回显响应正文、凭证或完整私有路径。每条源码/工具下载路线最多等待 90 秒。
- 旧版只有“官方下载失败”，无法据此断定是断网、GitHub 限流还是其他 HTTP 错误。更新构建后可直接重新点击安装，复用已验证缓存；不用删除本地目录。完整的 Mac 模型安装与推理仍需真机验证。

## 1. 手动安装备用：FunASR 独立 Python 环境

如果不用一键入口，可使用已有的 Python 3.10 手动安装；不要使用系统目录安装包。下面是用户主动运行的备用命令，不会因为打开设置而执行。

```bash
python3.10 -m venv "$HOME/anydive-funasr"
"$HOME/anydive-funasr/bin/python" -m pip install --upgrade pip
"$HOME/anydive-funasr/bin/python" -m pip install funasr torch torchaudio scipy modelscope
"$HOME/anydive-funasr/bin/python" - <<'PY'
from pathlib import Path
from modelscope import snapshot_download
snapshot_download(
    'iic/speech_paraformer-large_asr_nat-zh-cn-16k-common-vocab8404-online',
    local_dir=str(Path.home() / 'AnyDiveModels' / 'paraformer-online'))
PY
```

安装后建议保存 `python -m pip freeze` 以便复现依赖；本轮没有把未经实机验证的依赖组合标为已验收版本。

在设置 → 连接 → 语言与朗读 → **实验本地语音**：

1. ASR Python 填 `/Users/你的用户名/anydive-funasr/bin/python`。
2. 模型目录填 `/Users/你的用户名/AnyDiveModels/paraformer-online`。
3. 点“检查 / 预热 ASR”（不会录音）。
4. 选择 FunASR 并保存，再打开实时语音。选择 FunASR 后 Apple 的在线开关不参与识别。

## 2. 手动安装备用：CosyVoice 的另一套 Python 环境

CosyVoice 依赖更多，不与 FunASR 共用虚拟环境。官方仓库依赖对 macOS 使用 CPU onnxruntime；不要强装 CUDA、TensorRT 或 Linux wheel。编译依赖失败先处理环境，不能仅凭 UI 有按钮就称安装成功。

```bash
git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git "$HOME/CosyVoice"
python3.10 -m venv "$HOME/anydive-cosyvoice"
"$HOME/anydive-cosyvoice/bin/python" -m pip install --upgrade pip
"$HOME/anydive-cosyvoice/bin/python" -m pip install -r "$HOME/CosyVoice/requirements.txt"
"$HOME/anydive-cosyvoice/bin/python" - <<'PY'
from pathlib import Path
from modelscope import snapshot_download
snapshot_download('FunAudioLLM/Fun-CosyVoice3-0.5B-2512',
                  local_dir=str(Path.home() / 'AnyDiveModels' / 'CosyVoice3'))
PY
```

设置填：

- TTS Python：`/Users/你的用户名/anydive-cosyvoice/bin/python`
- 仓库：`/Users/你的用户名/CosyVoice`
- 模型：`/Users/你的用户名/AnyDiveModels/CosyVoice3`
- 音色参考 WAV：自己录制或明确获授权的清晰短录音；参考文本必须是该录音的逐字稿。
- 勾选使用权确认，再点“检查 / 试听 TTS”。选择 CosyVoice 并保存后用于助手回复。系统音色的试听仍独立使用系统引擎。

音色参考只做本地 TTS 音色提示，不加入主人声纹库。没有内置“女大学生”或其他身份音色包，也不自动下载、冒充真人或抓取第三方声音。

## 生命周期与故障边界

- 模型进程启动有 90 秒上限；TTS 生产/消费采用 4 个 PCM 块信用窗口，等待超过 30 秒停止该轮。取消先退休 generation，后到结果不能恢复旧声音/旧指令。
- CosyVoice 正常完成后保持进程预热。上游生成线程没有可靠的协作取消/回收入口，**半句打断会关闭当前 Python 进程**，下一次回复按需重新加载；旧迭代器迟到退出不能关闭新进程。这个安全取舍可能增加打断后的首声延迟，需真机对照，不能承诺常驻热模型在任何取消后都复用。
- ASR 的 PCM 背压仍由 NativeDictation 管理；超载不能截掉半句继续执行。现有引擎连续积压的恢复策略仍需实机验收；接 FunASR 不等于已经消除所有音频故障。
- 短时 VAD 堵塞按一次退场事件处理：旧队列清空期间不重复累加失败次数，不提交这段残缺指令；保留已预热 ASR，恢复后请重说完整指令。检测器持续三秒仍不退场才报明确故障并释放 worker。日志区分 VAD 排队和识别 PCM 排队，不再仅凭“跟不上”归咎于模型。
- 本地 Python 或模型缺失、协议错误、推理失败分别报错；第三方 stderr 不进入诊断包，避免路径和音频文本泄露。
- CosyVoice 真正的首声延迟包含模型加载、音色准备、生成和播放；“引擎已加载”不等于首声达标。系统音色更快时可独立切回，不用更换 ASR。
- 手动关闭 ASR、TTS 是两条独立通路的设置；不影响文字输入输出与图像通路。设置只是记录本地路径，不会删除用户已有环境或权重。

## 本地 ASR 分段诊断（内部测试版）

更新到包含本次修改的构建后，Qwen3-ASR / FunASR 自动沿用现有的内部诊断与私有 GitHub 上传。**无需重装模型**。旧版本没有采集的 Python 内部耗时无法事后补回；需要更新后再复现。

- 新增 `local-asr` 元数据事件：分别记录启动依赖导入、模型加载、预热、分块 `feed` 和尾音 `finish` 的开始/结束。即使推理卡住没有返回，超时/恢复记录也保留最后阶段和 `progressAgeMs`。
- 每条记录通过 `session + workerId + lane + generation + segmentId` 区分进程、麦克风/系统音/设置测试、已退休语音段；`interactionId` 接回同一条语音、准入、任务日志。主进程同时标明是否通话、相机和协助开启。旧 generation 的迟到结果/进度不能写进新轮。
- `queuedVadMs` 是前置检测积压；`queuedAudioMs` 是主进程尚未送给识别器的音频；`asr.pendingAudioMs` 是已送出但 Python 尚未确认接收的音频。**收到 `accepted` 只代表音频被取出，不代表识别完成。** `queueMs / maxQueueMs` 是 Python 收到命令到模型线程取出命令的排队耗时。
- `feed/finish.durationMs` 是该次模型调用的墙钟耗时，不是 GPU kernel 时间；`endWaitMs` 是主进程发送结束到当前记录的等待时间，不应与排队/推理时间再次相加。`workerElapsedMs` 使用 Python 自己的单调时钟，只用于其内部时间线；不能直接与 Node 单调时钟相减。
- 同步记录分块/上下文/token 上限配置、Python/MLX/runtime 版本、音频时长与文字字符数。**不额外记录 PCM、音频文件、逐包内容、转写正文、stderr、文件路径、Key 或声纹。** 原有授权诊断中的转写记录保持原政策，不在本次扩充其范围。
- 本地元数据单独存放于 `local-asr.jsonl`，每份最多 128 KiB，最多三份轮转；不会挤掉原有前台指令/Goal 日志。只按阶段记录，不给每个 20 ms 音频包落盘。
- 仍须原有“私有仓库上传”已授权、未暂停。ASR 元数据通常触发约一分钟一次的打包上传，沿用网络退避、上传频率和体积限制；不是逐条请求 GitHub，也不会传到公开代码仓库。普通非内部构建不请求这些 worker 元数据。

排查时先找 `voice-segment(reason=recognition-timeout)` 的 `asr` 快照：停在 `feed started` 与 `finish started` 是不同问题；`end-received` 已有而 `finish` 没开始，结合 `queueMs` 判断排队。再沿同一 `interactionId` 看是否已经产生 final、是否被声纹准入/权限/任务调度挡住。不能把所有“没反应”都算作 ASR 慢。

这次只增加可观测性，不调整 ASR 分块、超时、声纹阈值、任务策略或 TTS，也不声称真机延迟已降低。

## 真机对照清单

用同一设备/声纹/音量分别试：Apple、Qwen3-ASR、FunASR；系统 TTS、CosyVoice。

1. 中英混说、短句暂停、自然停顿后的完整指令；partial 只能预理解，不能抢先执行。
2. 30 分钟桌面/通话切换；同时开系统音，检查两路 cache 不串、旧 generation 不回流。
3. 外放、耳机和背景人声分开记录；换麦克风后重新校准声纹，不把 ASR 文本正确当作 owner 认证。
4. TTS 正在播 → owner 开口 duck → final 接纳后旧回复取消 → 下一轮继续有声。
5. 记录识别终点→final、模型首字→首个 PCM→实际播放的 p50/p95、失败率和积压次数。不能用 API RTT 或合成准备时间替代耳朵听到的延迟。

参考：
- https://github.com/modelscope/FunASR/blob/main/README_zh.md
- https://github.com/FunAudioLLM/CosyVoice
- https://github.com/FunAudioLLM/CosyVoice/blob/main/example.py

Qwen 参考：
- https://github.com/QwenLM/Qwen3-ASR
- https://github.com/moona3k/mlx-qwen3-asr
- https://modelscope.cn/models/Qwen/Qwen3-ASR-0.6B
