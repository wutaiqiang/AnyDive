# 可选实验语音：FunASR 输入 / CosyVoice 输出

更新：2026-12-27。**默认仍为 Apple Speech + 系统音色**。按本轮试用要求新增独立的 `experimentalSpeech` 配置；不会复活旧 `localSpeech` / Kokoro / Melo 设置。

## 已接入与尚未验收

- FunASR 使用本地 **Paraformer-zh-streaming**，CPU、600 ms 分块；不要填离线 Paraformer / SenseVoice checkpoint。首次启动验证并预热流式模型。
- CosyVoice 使用本地仓库和 **Fun-CosyVoice3-0.5B-2512**，CPU、授权参考音色。文本由现有 Harness 按句段送入，引擎返回分块 PCM；不是整篇回复结束后才播，也**不声称这版已接模型原生的跨句文本生成器**。
- CosyVoice 流式固定自然语速 **1×**；保留的语速设置仍供系统音色使用，不将上游不支持的流式变速当作已经生效。
- 常驻的是模型进程，不是无限循环模型请求。麦克风 / 系统声音拥有独立进程、cache 和 generation；系统音不获得主人权限。
- ASR 沿用 VAD、声纹准入、partial 预理解 / final 授权；不通过换 ASR 放宽 owner/guest 隔离。TTS 复用现有 WebRTC 播放、duck、字幕进度、录屏混音和取消屏障。
- 无新增云供应商、Key 或监听端口。运行时禁止网络连接，不下载权重、不录音到磁盘；依赖安装与模型下载由用户**显式**进行。
- 当前验证为 Node 逻辑/协议、Python 子进程协议 smoke 和 UI 检查。**未在 Mac 真机加载真实模型或测得准确率、首字/首声 p50/p95；不保证比系统引擎更快。** 不自动切换到联网服务，失败会提示，可手动切回系统。

## 1. FunASR：独立 Python 环境

建议使用已有的 Python 3.10；不要使用系统目录安装包。下面是用户主动运行的联网安装/下载命令，应用不会代跑。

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

## 2. CosyVoice：另一套 Python 环境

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
- 本地 Python 或模型缺失、协议错误、推理失败分别报错；第三方 stderr 不进入诊断包，避免路径和音频文本泄露。
- CosyVoice 真正的首声延迟包含模型加载、音色准备、生成和播放；“引擎已加载”不等于首声达标。系统音色更快时可独立切回，不用更换 ASR。
- 手动关闭 ASR、TTS 是两条独立通路的设置；不影响文字输入输出与图像通路。设置只是记录本地路径，不会删除用户已有环境或权重。

## 真机对照清单

用同一设备/声纹/音量分别试：Apple、FunASR；系统 TTS、CosyVoice。

1. 中英混说、短句暂停、自然停顿后的完整指令；partial 只能预理解，不能抢先执行。
2. 30 分钟桌面/通话切换；同时开系统音，检查两路 cache 不串、旧 generation 不回流。
3. 外放、耳机和背景人声分开记录；换麦克风后重新校准声纹，不把 ASR 文本正确当作 owner 认证。
4. TTS 正在播 → owner 开口 duck → final 接纳后旧回复取消 → 下一轮继续有声。
5. 记录识别终点→final、模型首字→首个 PCM→实际播放的 p50/p95、失败率和积压次数。不能用 API RTT 或合成准备时间替代耳朵听到的延迟。

参考：
- https://github.com/modelscope/FunASR/blob/main/README_zh.md
- https://github.com/FunAudioLLM/CosyVoice
- https://github.com/FunAudioLLM/CosyVoice/blob/main/example.py
