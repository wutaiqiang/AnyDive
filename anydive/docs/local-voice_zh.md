# Mac 本地语音引擎与模型追问

本轮仅在 Mac 提供新引擎入口和安装包。一个 sherpa-onnx 运行时承担流式 ASR 与 TTS；两项能力使用不同模型，和 LLM 服务、Key、屏幕控制权限独立。

## 架构

麦克风的 24 kHz、单声道 PCM16 音频经过本地 Silero VAD 划分语句，送入独立 worker 的流式识别器。每次中间结果替换临时字幕；只有句末确认的结果会提交给任务。识别器和朗读各有 worker，模型推理不阻塞 Electron 主线程，音频队列有背压与代次隔离。

LLM 的 `ask_user` 工具包含一个问题和最多四个选项。调用在用户真正回答前保持未完成，桌面执行停止，不启动定时自动选择。回答返回原工具调用，保留原任务与动作记录，并重新抓屏。Pilot 的等待时间不占执行时间预算。停止、关闭、切换设置或取消任务会拒绝等待中的工具；迟到结果不能复活已取消任务。等待状态不跨应用重启恢复。

TTS 按句合成并串行播放，默认使用中文声线 `zf_001`，可独立选择 macOS 系统声音。关闭朗读不影响 ASR。为避免自触发，Mac 在生成、播放和短暂回声尾音期间暂停向识别器送音；结束后自动继续，按钮支持提前停止朗读。此实现不是全双工语音打断。输入法提供的候选文字不等同于音频流，也没有接管其私有语音接口。

## 构建与验证

```sh
npm ci
npm run voice:prepare
npm run voice:verify
npm run check
npm run dmg:mac -- --zip
```

`voice:prepare` 只在构建时从固定官方发布地址下载模型，验证完整 SHA256 与长度后只提取固定模型/词典/许可文件。默认缓存位于 `~/.cache/anydive-voice`，可使用 `ANYDIVE_VOICE_CACHE` 指定构建缓存。最终 Mac 包将模型放在 `Contents/Resources/local-voice`，运行时无需下载或启动本地 HTTP 服务。Git 只保存清单和代码，模型不提交到代码或日志仓库。

`voice:verify` 用真实 TTS 生成固定中文问题，再送回流式识别器，同时识别上游提供的人声 WAV 样本；要求收到多次中间字幕和最终文字。`pack:mac` 还用打包后 Electron 与其原生库执行相同检查，覆盖 ARM64 / Intel 的运行时加载与模型文件。单元测试与浏览器 IPC fixture 验证状态、设置与界面，不证明真实麦克风或主观语音质量。

## 来源与许可

- Runtime: sherpa-onnx-node 2.0.4, Apache-2.0, https://github.com/k2-fsa/sherpa-onnx/tree/v2.0.4
- TTS: Kokoro v1.1-zh INT8, Apache-2.0. Upstream model card: https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh ; converted model: https://huggingface.co/csukuangfj/kokoro-int8-multi-lang-v1_1
- ASR: streaming Zipformer Chinese INT8, 2025-06-30, Apache-2.0. Upstream card: https://huggingface.co/csukuangfj/sherpa-onnx-streaming-zipformer-zh-int8-2025-06-30 . Pinned artifacts and checksums: `scripts/prepare-local-voice.js` and the packaged `local-voice/manifest.json`.
- Runtime notices: `docs/licenses/local-voice`; Kokoro license is also included beside its model. sherpa-onnx 2.x uses the included lexicons here; this package does not copy or use the optional espeak-ng data from the upstream archive.

Only synthetic/public test audio is used in automated checks. Diagnostic reports do not contain task text, questions, answers, audio or screenshots.
