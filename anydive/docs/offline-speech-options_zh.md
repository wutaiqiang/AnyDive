# 可选本地 ASR / TTS：安装与试用

更新：2026-12-27。**已经接入可选引擎，不改变默认设置，不新增云供应商或 Key。**

- ASR：sherpa-onnx **2.0.4** + 流式 Paraformer **INT8**，另可选 SenseVoice **INT8** 整段识别用于对比。
- TTS：同一运行时 + Kokoro **v1.1-zh 多语 INT8** / MeloTTS **中英 INT8**，可加载音色、试听、选择语速。详见 [方案对比](realtime-comparison_zh.md)。
- DeepSeek / Qwen 仍是任务文字/视觉后端，不用为了本地语音换任务模型。
- 仍叫 **Harness 近似全双工**。这不是持续音频直进直出同一个模型。

## 1. 最快试用

1. Mac 准备 **Python 3.10–3.13**。不需要 sudo，不在 AnyDive 里填写新语音 Key。
2. 设置 → 语音输入 → **本地语音 · 可选模型**，再选 Paraformer 或 SenseVoice。
3. 展开“语音与朗读”，朗读引擎选择 **本地 Kokoro · 中英双语**。两项可以单独选择，Apple ASR + Kokoro 或 Paraformer + 系统音色也可。
4. 点击 **安装方法**，复制显示的命令，在终端运行。该按钮只展示命令；**不会执行、不会下载**。
5. 安装完成，点击 ASR 的“检查可用性”；再点 TTS 的“加载音色”、选择音色并“试听”。喜欢哪个就保存哪个，不根据名字保证“温柔”。
6. 保存设置，重新开启语音输入，试“打开 Safari，选第二个 tab，不是第一个”。先在无破坏性的网页测试，再测试视频外放、耳机和轻声。

如果系统 `python3` 是 3.9 或 3.14+，请安装/指定 `python3.13`，并用它运行安装命令；不要用不匹配的 wheels。

源码环境也可以在 `anydive/` 执行：

```sh
python3 scripts/install-local-speech.py --install
```

默认目录：

```text
~/.anydive/speech/venv/bin/python3
~/.anydive/speech/models/sherpa-onnx-streaming-paraformer-bilingual-zh-en/
~/.anydive/speech/models/kokoro-int8-multi-lang-v1_1/
```

设置中支持绝对路径和 `~/`；空路径采用上述默认值。选择的是包含模型文件的**目录**，不是单个 ONNX 文件。首次加载比热态慢，检查与试听也会加载模型。不开麦且不开系统字幕时不会自动启动 ASR。显式开启系统字幕可在不开麦时识别电脑声音。

## 2. 离线安装 / 自行导入

安装脚本固定 runtime / 模型版本，并校验模型 SHA-256。在线下载源为 PyPI、官方发布者 Hugging Face 固定 revision、sherpa-onnx 官方 GitHub release；不执行模型仓库脚本。下载失败可以重新运行，已校验文件会复用。缺少模型时明确报错，**不自动把音频发到云端**。

全离线准备一个目录：

```text
bundle/
  wheels/                  # 对应目标 Mac 架构和 Python 版本的可信 wheel
  encoder.int8.onnx
  decoder.int8.onnx
  tokens.txt
  kokoro-int8-multi-lang-v1_1.tar.bz2
```

提前在相同 Mac/Python 环境下载 `sherpa-onnx==2.0.4`、`numpy==2.2.6` **及依赖**的 wheels，再拷贝模型文件。Windows/Linux wheels 不能直接用于 Mac。

```sh
python3 scripts/install-local-speech.py --install --offline /absolute/path/bundle
```

离线模式为 pip 加 `--no-index`，模型只从 bundle 读取。模型 revision、URL、SHA-256 见脚本内常量。压缩包只允许普通文件/目录，拒绝链接、越界路径和超限体积。也可以自己安装运行时/解压官方模型，再在设置中选择路径；这时由用户核对来源/校验和。

模型及音色、espeak-ng 数据等前端文件的许可证需要分别核对；不能用运行库许可证概括所有音色/资源。AnyDive 不把这些权重打进安装包。

## 3. 接线与边界

- ASR 与 TTS 使用隔离的 stdio 子进程，**没有监听网络端口**。TTS 合成长句不能堵住 ASR。
- 系统音也可使用选中的 Paraformer（否则沿用 Apple），但与主人麦克风分开 recognizer/进程，不串 utterance、声纹或工具权限；同时监听会多占一份 ASR 模型内存，需在 Mac 测 CPU/RAM。系统音跨包拼帧/截图解耦见交付对照 §1.17。
- 现有采集链路为 24 kHz PCM16，ASR 内部重采样；VAD/声纹/回声、自然停顿、scope 与最终准入复用 `NativeDictation`。partial 可更新字幕/预选，不能直接执行动作。
- Paraformer 的尾部需要补零上下文；补的是音频数据，不是 `sleep` 等一秒。最终返回仍走同一 final 屏障。
- TTS 复用 `Narrator → SpeechTurn → NarrationPlayback`。主人开口可 duck；新完整指令到达后撤销旧回复。取消本地合成会丢弃旧 PCM，给短段最多 1.5 秒排空时间；超时才终止 **TTS worker，不关闭 ASR**。重建会有冷启动开销。
- 本地音色来自固定 v1.1 模型的真实索引，不混用 v1.0 的名字/编号。系统音色偏好和本地偏好分别保存。
- 缺依赖、缺模型、超时、进程退出、非法 PCM 都失败关闭，不更换任务供应商，不隐式回退云语音。
- 本地语音不表示整个 AnyDive 离线：转写文字/任务截图仍按 DeepSeek/Qwen 配置发给任务后端；持续观察相机也会发给配置的 VLM。
- 不降低主人声纹阈值，不把 ASR 准确率等同于声纹准确率。

## 4. 验证范围

自动回归覆盖：实际主进程选择本地 recognizer（无需语音 Key）、partial/final/cancel、背压不重发、旧 utterance 丢弃、TTS 取消后下一轮重建、无效 PCM、配置路径验证、系统回退选择、真实 Chromium 的加载/试听/安装说明/滚动。

当前 Linux 上已安装固定运行时、校验 ASR/TTS 官方模型，并实际运行 Paraformer final、Kokoro 103 音色枚举/PCM 合成、TTS 取消且 ASR 存活、下一轮重新合成。另做了 TTS→ASR 合成音频冒烟测试，**转写有错误（例如 Safari 变成 sufory）**，这不是真人准确率评测，不能据此宣称本地 ASR 比 Apple 更好。

Mac 的原生采集、播放器、沙盒/签名环境与冷热延迟 **仍未验收**。不声称中英实体错误率、外放识别、温柔程度或 150–250 ms 打断已达标。验收记录见 [本轮 case 核对](case-review-2026-12-25_zh.md)，真机沿用 [Mac 验收模板](mac-acceptance_zh.md)。

建议比较 Apple 与本地 Paraformer，同一组中英文混合短句至少重复 20 次，记录 App 名/数字/收件人、首字幕、final、误打断、CPU/RAM；试听短句、长句、减号、缩写，以及“停当前 → 下一轮继续说”。SenseVoice 已作为独立整段识别方案接入；whisper.cpp 仍是候选。本轮没有新增串行双 ASR 仲裁或人声分离。

## 官方资料

- [流式 Paraformer](https://k2-fsa.github.io/sherpa/onnx/pretrained_models/online-paraformer/paraformer-models.html)
- [固定 ASR 权重 revision](https://huggingface.co/csukuangfj/sherpa-onnx-streaming-paraformer-bilingual-zh-en/tree/8e40c43232a1c5c66c82111efc5820d3accca11b)
- [sherpa-onnx 2.0.4](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.4)
- [Kokoro 模型与音色](https://k2-fsa.github.io/sherpa/onnx/tts/pretrained_models/kokoro.html)
- [Kokoro v1.1-zh 模型卡](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh)
