# AnyDive 多路信息流解释页

代码快照：`5bebdec8c978f4314a36f8a519e5e2ea5551dddf`（2026-12-26）。

这是**静态、只读、可播放的架构解释**，不是客户端监控或真实日志回放。
页面不采集媒体、不调用模型、不读取配置 / 凭据，所有演示时序均为合成。
代码依据链接固定到上述提交，避免将未来更新误读为本页已经核验的实现。

## 看什么

- 每个模型工作有独立请求与生命周期；共享 HTTP scheduler 不合并 POST。
- 主决策单轮拼装指令、Goal、上下文与相关帧，而不是无条件收齐所有传感器。
- 8 个场景：默认点击、多裁剪点击、播报打断、画面裁判、纯文字、视频圈注、
  屏幕绘制、系统音翻译。播放 / 暂停 / 单步 / 进度拖动 / 速度均可操作。
- 首屏是**真正改变画面内容的合成 Case**，不只是连线动画：鼠标移动、候选收敛、
  页面切换、音量降低 / 停止、相机手势变化、短时圈注、逐笔树与字母。
  输入、画面、请求任务和架构共用一个时钟，拖动或暂停不会互相跑偏。
- 可注入一次导航偏点、模拟主人插话、仅改变画面开始下一局、清除绘图；
  默认循环播放，减弱动态效果时默认暂停。没有调用真实模型或桌面工具。
- 点节点查看真实输入、输出、边界和代码位置。
- “未接通”视图单独标出远程 WebRTC / 媒体网关、通用纠错和全局调度的缺口。

## 本地查看

直接打开 `index.html`，或运行：

```sh
python3 docs/information-flow/serve.py --port 8951
```

默认服务只监听 loopback，且只允许读取解释页的五个网页文件；不会公开仓库、日志或目录列表。
现有 8921 看板的 subapp proxy 可挂载该服务。挂载时合并本机
`~/.mopd_dashboard/subapps.json` 的 `apps`，不得覆盖其他子应用；
入口使用带尾斜杠的 `/anydive-flow/`，以支持相对资源与端口转发前缀。
不需要修改或重启看板，不改变当前空间 / 模式。

## 浏览器验证

从 `anydive/` 运行：

```sh
ANYDIVE_LAYOUT_BROWSER=/path/to/chromium \
ANYDIVE_FLOW_URL=http://127.0.0.1:8921/anydive-flow/ \
node scripts/verify-information-flow.js
```

不指定 URL 时用本地 `file://` 页面。验证桌面 / 手机布局、八个场景、单步 / 暂停 /
拖动 / 自动结束、节点详情、Tab 键盘行为、减弱动态效果和资源请求边界。
同时验证鼠标位移与点击结果、模拟偏点修正、duck / cancel、纯画面换局、
圈注快照固定与消退、逐笔绘图 / 清除、纯文字与翻译、双进度条一致和循环播放。
该测试**不证明 Mac 真机动作、语音准确率或延迟**。

## 私有真实日志复盘（与合成 Case 分开）

### Figure 2 对照入口（2026-12-28）

现有 `/anydive-flow/review/#loop-comparison` 增加论文与 AnyDive 的机制对照，
不替换下方原始请求查看器、历史播放或导出。比较依据是
[JoyAI-VL-Interaction v2，Figure 2 与 §4.1–4.4](https://arxiv.org/html/2606.14777v2#S4)
和 AnyDive `10bbb96` 代码快照。

- `joyvl-figure2.png` 为论文官方 HTML 的
  [原始图](https://arxiv.org/html/2606.14777v2/fig_joyvl-system-architecture.png)，
  1505×664，保留原图及来源；不是重绘，也不是未完整下载的 PDF 截图。
- `review-comparison.js / .css` 提供两个**机制示意**：只换手势、桌面动作微循环。
  默认暂停，可播放 / 单步 / 重置，支持减弱动态效果；示意时长不代表实测延迟，
  也不把这两个场景冒充论文实验。没有采集媒体或调用模型。
- 对照训练出的主动交互模型、后台委派、有界摘要、记忆与传输边界；明确
  WebRTC 之后仍须抽帧拼装多模态请求，不代表原生全双工或 API KV 命中。
- 真实裁判案例只引用私有 bundle 的 `rps-subscription-gap` id；源码没有私有正文。
  副本缺失时按钮禁用，不补造 POST 或因果。旧日志与当前修复 / 真机未验收分开。
- 新图片、脚本、样式仅在原有 review 允许列表提供；图片 CSP 只对私有页增加
  `'self'`，不允许外部 CDN。公开解释页不读取这些私有资源 / 数据。

验证沿用下方 Python / Chromium 命令。浏览器检查包括原图加载、两种示意的
单步 / 暂停 / 自动停止、真实案例跳转、375 / 768 / 1440 宽度，以及所有旧案例
的原始请求保真、并发区间与资源边界。不代表客户端真机验收。

`review.html / review.js / review.css` 是通用只读查看器，**不含真实测试数据**。
`review-streams.js` 从留存事件生成历史游标，区分麦克风、系统音、桌面眼、相机眼、
定位/复核、前台规划、动作、合成/播放与总线。游标只读取截至该时刻的回执；
没有记录显示未知，不能据此宣称停止运行。独立请求的开始/结束保留 session + traceId，
时间重叠不是因果关系。manifest 可另外提供 `streams` 人工分析及明确 traceId /
recordSequence 证据按钮；分析与原始 POST 副本分开展示。
声纹拒绝、空 ASR 等未到达大脑的案例可显式设 `eventOnly: true`，必须有真实事件，
不为了展示页面而补造模型输入。上下文摘要和图片/文本截断标记原样保留。

通路归类按真实职责：`voiceprint` 属于麦克风身份门控，`web` 属于网页预读，
`summary` 请求属于记忆整理；系统 ASR / 字幕翻译与主人麦克风分开。未知行仅表示
分类证据不足，不是额外运行的 Agent。「哪些流真正生效」提供全片段的系统音空段统计、
同一上下文的桌面观测次数及未知事件列表；这些是复盘统计，不是实时运行状态。
分段开始不等于进程重启，有文字结果不等于识别准确，同一上下文不等于同一画面。
该展示改动不调整 ASR 阈值、不关闭系统音、不修改后台眼的运行频率或历史日志。

复盘支持播放 / 暂停与 1× / 4× / 8× 逐事件动画；长空档最多展示 2 秒，明确标注时间压缩。
各路独立显示请求与回执，不画未经证实的跨路因果。游标之前才显示对应响应正文；
后台观察请求另外解释 inputs / history / goals / frame 与输出 Token 上限。
每个尚未结束的请求独立保留标识，其他流来了新事件也不会把它抹掉；可以同时看到
多个蓝色在途标识。「跳到并发片段」按同一 session 的已配对正时长请求计算跨路峰值，
并标出重叠时间；缺失 / 冲突结束记录用虚线单列，不计作并发证据。暂停和减弱动态
效果同样适用于这些标识。此视图证明的是客户端请求区间重叠，不是供应商内部推理
并行度；后台观测是否进入规划、复核是否取消旧规划仍须查看下方采用关系与原始证据。

「导出本案例视频」在浏览器本地通过 Canvas + MediaRecorder 生成 **1920×1080、
30 fps 目标帧率**的静音动画；不调用模型、不上传、不申请屏幕或麦克风权限。
优先选择浏览器支持的 MP4，否则 WebM；不假装已经转换为某种不支持的容器。
按当前 1× / 4× / 8× 倍速导出完整案例，复用同一事件游标、并发区间和未来响应边界，
显示请求 / 回执的节选（完整原文仍在网页）。输出不是用户 Mac 的原始录屏 / 摄像头录像，
也不包含未留存的声音。点击后有进度、取消和下载链接；请保持页面前台，切到后台
会取消以避免静默掉帧。单次最多 3 分钟 / 128 MB，取消、错误或页面关闭均释放采集轨道。
导出含私有日志摘要，请仅在受控范围使用，不公开上传。点击保存只发起浏览器下载，
下载被拦截时可再次点击保留的「保存刚生成的视频」链接。
默认不启用，公共解释页没有私有数据入口。可选挂载须同时提供仓库外、权限
`0600` 的 JSON 数据和高熵访问密钥文件：

```sh
python3 docs/information-flow/build-review.py \
  --manifest /private/review-manifest.json --output /private/review.json
python3 docs/information-flow/serve.py --port 8951 \
  --review-data /private/review.json --review-key-file /private/review.key
```

密钥文件需包含 `secrets.token_hex(32)` 生成的 64 位十六进制随机串。
查看路径为 `/review/<密钥>/`，数据与资源同样受该路径保护。8921 子应用代理挂载后
路径是 `/anydive-flow/review/<密钥>/`。也可用 `/anydive-flow/r/<短密钥>/`：
`serve.py` 的 `short_capability()` 从主密钥派生 128 位、22 字符的 URL-safe 密钥，
仍然保护页面和数据；不是公开的可猜测别名，随主密钥一起撤销。
**持有链接即可读取，不是用户账号认证**；
只在 loopback / 受控端口转发使用，不公开转发 8921。不要把密钥、链接、私有正文、
manifest、数据或截图提交到 Git，也不要写进公共解释页。子服务不记录请求 URL，
响应使用 `no-store / no-referrer / noindex`；上游代理和浏览器历史仍可能留下访问链接，
应按敏感信息处理。删除密钥或停止该子服务即可撤销；换密钥需重启子服务加载。

### 在受控本地看板放一个首页入口

用户希望直接从首页进入时，可显式增加 `--review-entry`。首页显示「真实日志复盘」，
指向固定的 `/anydive-flow/review/`，无需输入或记住密钥；仓库里不会写入密钥或私有数据。
经 8921 代理部署时同时设置 `--mount-path /anydive-flow`，保证首页地址有没有末尾 `/`
都能加载资源、正确跳转；`/anydive-flow/review` 会自动补上 `/`，不会再返回 404。
**此模式下，所有能够访问这个本地看板的人都能读取案例**，不再依赖秘密 URL 授权。
仅用于受控 loopback / 用户自己的端口转发，不能将 8921 无认证公开到互联网。
默认关闭；关闭该参数并重启子服务即可移除入口和固定数据地址。密钥路由仍可使用，
但启用首页入口期间，不能把换密钥当成撤销看板访问权限。

manifest 结构（下列仅为字段示意，不是历史日志）：

```json
{
  "description": "历史构建及复盘范围",
  "boundary": "证据缺口与关联规则",
  "reports": [
    {
      "id": "report-a",
      "path": "/private/report.json",
      "provenance": {
        "repository": "private repo",
        "commit": "commit",
        "blob": "blob",
        "path": "report path"
      }
    }
  ],
  "cases": [
    {
      "id": "case-a",
      "title": "案例标题",
      "summary": "摘要",
      "session": "exact-session",
      "traceIds": [1],
      "focusTrace": 1,
      "interactionIds": [2],
      "frameIds": [],
      "facts": [],
      "hypotheses": [],
      "gaps": []
    }
  ]
}
```

- 精确按 `session + traceId` 配对 POST 与结束记录；不补写缺失响应，取消单独展示。
- Harness 记录按 `session + interactionId` 归组，可用 `recordSequences` 显式补充
  不带 interaction 的 renderer 回执；不凭时间邻近伪造请求级因果。
- 重复快照按完整记录去重，保留每条记录的来源报告；冲突请求拒绝自动选一个。
- 展示 system / user / 工具定义、模型参数、原始响应、工具参数、时间轨道与执行事件；
  分开“已证实 / 待验证 / 缺口”。分析不是日志原文。
- 截断只说明诊断副本不完整，不能据此断言实际 POST 丢了上下文；媒体省略不可还原。
  独立截图缩略图仅作旁证，frame 编号可复用，不冒充模型实际收到的图片。
- 所有日志与分析用 `textContent`，不执行 HTML / Markdown / 日志内指令。

验证（只用合成单测；浏览器查看自己的授权数据）：

```sh
python3 scripts/test-information-flow-review.py
ANYDIVE_LAYOUT_BROWSER=/path/to/chromium \
ANYDIVE_REVIEW_URL='http://127.0.0.1:8951/review/<密钥>/' \
node scripts/verify-information-flow-review.js
```

给浏览器验证命令加 `ANYDIVE_REVIEW_EXPORT=1` 会实际导出一个有并发证据的案例，
测试取消 / 资源释放 / 本地下载，并用本机 `ffprobe` 检查视频容器与 1920×1080 尺寸；
临时视频和浏览器配置随测试清理，不进入 Git。
