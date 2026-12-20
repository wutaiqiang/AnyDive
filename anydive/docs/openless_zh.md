# OpenLess 适配说明

本实现通过本机 OpenLess 的远程输入协议复用其已配置的识别引擎，不启动自己的识别服务器。AnyDive 负责麦克风采集、本地断句和执行指令；OpenLess 负责识别及可选润色。

## 已核对的上游

- 项目：[Open-Less/openless](https://github.com/Open-Less/openless)。
- 已发布版本：`v2.0.4-tauri`，提交 `6b7871a75ebdfa65a76c4d81b5d1c0a1cf5d893f`；协议测试依据此版本。
- 另检查 `2.0.5-Beta.2` 源码 `2e3f7ab2791b89f88b2e1cab17378dda4a5368e2`。不要求用户安装 beta。
- [远程输入使用说明](https://github.com/Open-Less/openless/blob/6b7871a75ebdfa65a76c4d81b5d1c0a1cf5d893f/docs/guides/remote-input.md)。
- [WebSocket 协议入口](https://github.com/Open-Less/openless/blob/6b7871a75ebdfa65a76c4d81b5d1c0a1cf5d893f/openless-all/app/src-tauri/src/remote_server/mod.rs)。
- [二进制音频封装](https://github.com/Open-Less/openless/blob/6b7871a75ebdfa65a76c4d81b5d1c0a1cf5d893f/openless-all/app/crates/openless-core/src/remote_input_service.rs)。

这是上游现有功能的客户端适配，不是上游对第三方 SDK 稳定性的承诺。升级 OpenLess 后需要回归。OpenLess 当前 2.x 使用 AGPL-3.0-only，历史 1.x 保留原 MIT 许可；AnyDive 没有复制、静态链接或打包其源码/二进制。后续若修改或分发 OpenLess，应针对对应版本履行许可证义务。

## 一次性设置

1. 在本机安装并打开 OpenLess，先单独确认选中的引擎能识别中文。希望离线使用时选本地引擎并完成模型下载。云端引擎仍需要在 OpenLess 内配置相应服务。
2. 在 OpenLess 中开启「远程输入」。
3. AnyDive 设置 → 语音输入 → **OpenLess 流式语音**，输入它显示的六位配对码并保存。默认自动检测 `https://127.0.0.1:8443`；如果 OpenLess 改过端口，再展开高级连接设置修改地址。
4. 可以先点「试说」检查收音与字幕，不需要模型 Key，不会执行指令。正常使用时点指令栏麦克风，开口显示字幕，停顿后收到最终结果再执行，任务中继续监听，按停止结束。全局启动快捷键单独放在「通用」。

检测只读取本机公开证书，不发送配对码或音频。首次自动接受本机证书属于首次使用信任，不证明对端软件的发布者身份；可在高级设置核对 SHA-256。保存时通过该证书校验 TLS 并实际验证配对码，尚不录音。已保存的证书变化会拒绝自动替换，需要明确忘记旧配对后重新配对。

配对码加密保存在系统安全存储中，界面不回显；留空保留，勾选删除后保存可移除。更换地址或指纹时旧配对码失效。证书仅在此连接中信任，不安装系统根证书。当前仅支持回环地址，手机与电脑之间的网络桥接不在此版本内。

如果希望执行原话，在 OpenLess 中选 Raw/关闭润色。中间 ASR 字幕与最终润色结果可能不同；AnyDive 只执行后者。引擎若仅提供整句识别，则等待最终结果期间不会伪造实时字幕。

## 会话行为

- 麦克风通过原有音频管道输出 24 kHz PCM；适配器转换为 OpenLess 要求的 16 kHz PCM。
- 通过 `hello` 请求 `partials`；认证后先发送 `set_insert:false`，避免结果同时输入当前前台应用。
- 每个识别片段单独建立认证连接。只有收到 `started` 和本轮 UUID 才发送带序号的 `OL20` 音频帧。迟到连接的结果不会混入新一轮。
- `partial.offset` 按 Unicode 码点处理，支持中文改词和 emoji。ASR 的 `final` 标志仍只更新字幕；只有 `result` 才完成整段。
- 本地 VAD 确认停顿后发送 `stop`。后处理超时、断线、配对失败或非法消息会停止听写，不执行临时文本。主动停止先取消本轮。
- 需要 AnyDive 麦克风权限，不需要模拟输入快捷键或读取 OpenLess 私有窗口。任务执行时监听可持续；开口暂停任务的行为沿用 AnyDive 原生流式语音。

音频交给 OpenLess 后是否联网、是否保存历史/录音由其配置决定。AnyDive 不承诺第三方的存储或隐私行为；本地识别与云端识别请在 OpenLess 内自行选择。识别后的指令和任务截图仍会使用 AnyDive 所选模型连接。

## 其他输入工具

微信、搜狗、讯飞、百度使用 AnyDive 自己指令框中的标准组合输入事件：预选文字只显示，正式上屏稳定 1.2 秒才提交。每家分别保存快捷键和确认模式；粘贴、模拟键入及手动编辑转为确认后发送。支持只有 InputEvent 组合标志的输入方式，并保护候选确认 Enter 的不同事件顺序。首次收到文字之前允许短暂离开指令框操作输入法菜单，等待期间失焦超过 15 秒取消。已有文字后失焦立即暂停。

Mac 使用公开 Text Input Source API 自动选择已启用的目标输入法，可关闭自动切换。该接口只切换键盘，不启动厂商录音；语音仍由用户配置的快捷键或手动入口启动。Windows 提供 Win+H 语音键入预设，商业输入法由用户在系统中选择。没有通用的系统接口可以保证启动任何输入法的语音、确认其候选词、继续下一轮。

Typeless / OpenLess「文字输入」选项用于接收工具正常写入或粘贴的结果。剪贴板插入无法证明来源，故只显示字幕和草稿，由用户按发送；不会读取系统剪贴板历史。此模式不具备 OpenLess 独立流式适配的后台监听能力。

Android 原生客户端通过自己的 EditText / InputConnection 接收当前输入法的组合文字和提交事件，支持同一思路的字幕与延时提交；没有第三方录音启动 API，因此仍需在键盘上点一次语音。任务执行时结束本轮，不宣称闭源输入法后台常驻听写。iOS 暂无 AnyDive 客户端实现。

## 测试边界

单元测试覆盖本地 HTTPS/WSS、证书指纹不匹配、凭据绑定、音频封装/转换、字幕修订、两轮连续听写、迟到结果隔离、取消、断线和超时。

2026-12-20 已补充并通过 **官方 OpenLess 2.0.4 应用联调**。使用上游发布的原始安装包，下载后校验固定 SHA-256；没有重编译或修改 OpenLess。结果见 [CI 记录](https://github.com/wutaiqiang/AnyDive/actions/runs/50581972577)，测试提交 `982186f6acaf4e5b907b3fe3831b9512c269c081`。

| 环境 | 官方程序 | 结果 |
| --- | --- | --- |
| GitHub `macos-15`，Apple 芯片 | `OpenLess_aarch64.app.tar.gz` | 通过 |
| GitHub `macos-15-intel`，Intel | `OpenLess_x86_64.app.tar.gz` | 通过 |
| GitHub `windows-2025`，Windows Server 2025 x64 | `OpenLess_2.0.4_x64_en-US.msi` 中的程序 | 通过 |

联调检查：真实程序配对及证书验证、逐帧 PCM 到达识别端且内容/长度一致、中文和 emoji 字幕修订、连续两句各提交一次、并发录音被拒绝且原会话继续、等待最终结果时取消、丢弃旧结果并接收下一句、剪贴板保持不变，以及关闭 OpenLess 后停止听写且不提交半句话。

可复现入口：[工作流](../../.github/workflows/openless-integration.yml) 和 [脚本](../scripts/verify-openless-app.js)。脚本只允许在全新 GitHub 托管桌面运行器执行，发现已有 OpenLess 数据即拒绝；临时配置仅包含本机测试服务地址和虚拟密钥，不读取真实用户凭据。工作流只做验证，不生成或发布 AnyDive 安装包。

**识别端仍是本地固定响应的测试服务，音频是合成测试信号，断句决策由脚本控制。** 这证明 AnyDive → 官方 OpenLess → 识别端 → 字幕/最终结果的应用流程可运行，不是实际语音准确率或端到端延迟评测。完整 AnyDive 窗口、真实麦克风与 VAD、TCC、各引擎/OEM 输入法差异、Windows 10/11 用户桌面仍需实机验证。Android 当前通过构建与组合输入逻辑测试，未验证真实第三方键盘。
