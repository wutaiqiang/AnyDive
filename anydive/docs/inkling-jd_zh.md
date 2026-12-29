# Inkling Small · 京东云后端

2026-12-29。原 **Inkling Small · 京东云** 入口现更名为 **自部署接口 · OpenAI 兼容**，位置：设置 → 连接 → 视觉与操作。旧配置和已存 Token 保留；也能填写其他兼容服务。参见 `self-hosted_zh.md`。

- 填写自己的部署根地址；自动补 `/v1`，不要重复拼 `/chat/completions`。
- 模型优先选 `thinkingmachines/Inkling-2-Small`；部署的 models 列表也提供 `Inkling-2-Small`。
- 复用现有 Chat Completions、Inkling 流解析、工具调用及多流请求；不是另一个执行器。默认 none，但服务仍可能返回 reasoning tokens，不能宣称完全不思考。
- Token 沿用应用本地加密账户存储，可以保存、替换、删除。公网/内网/不同部署分别隔离，不自动跨地址携带 Token。测试的是加密存储契约，Mac Keychain 授权体验待同事实测。
- 京东云专用规则仍允许 `inference-jdaip-cn-north-1.jdcloud.com` 的 HTTPS，以及 `inference-jdaip-inner-cn-north-1.jdcloud.com` 的 HTTPS/HTTP。HTTP 明文传输，**仅限可信公司网络**。其他自部署地址使用 HTTPS 或本机 loopback HTTP；这项例外不放宽普通自定义 URL 的规则。
- 本仓库不内置用户部署路径或 Token；也没有把 Token 写入测试机器的应用配置。

## 实际 POST（开发容器，不代表 Mac 网络）

用应用的 `createProxyFetch` 和 `DeepSeekTransport`，每条地址各两次文本、两次合成图工具请求。使用实际 planner prompt；没有用户截图，没有真正执行鼠标键盘。

| 地址       | 文本首内容 ms（两次） | 图工具首参数 ms（两次） | 工具坐标检查                 |
| ---------- | --------------------- | ----------------------- | ---------------------------- |
| 公网 HTTPS | 12204 / 409           | 1281 / 483              | 两次接近合成按钮中心         |
| 内网 HTTP  | 1182 / 875            | 588 / 10173             | 一次明显偏离；另一次接近中心 |

两条都可连接。存在 10–12 秒长尾，样本极少、有连接预热差异；不能将公网第二次快解释为恒定更快，也不能用裸 fetch 的超时断言生产网络栈不通。内网一次生成 `click 480,178`，合成目标中心约为 `750,500`：请求快并不等于动作准。**保持可选，不默认替换主力后端。**

Inkling 与其他 Chat 后端现在统一记录 headers / firstByte / firstToken / total 与 usage。首字节可能只是推理或 SSE 保活；首工具参数也不是已派发或已验证动作。JSON 非流式回复没有可观测流首字，不伪填 0。

## 本轮验证边界

- Linux / Node 22.13.0 全量：2852 项，2850 通过、2 跳过、0 失败。
- 后加的 settings renderer VM 测试与后端定向测试：5/5 通过；覆盖恢复地址、隐藏其他供应商账户、切地址清除未保存 Token、二次确认只删除所选地址。
- 修改文件 Prettier、`git diff --check` 通过。
- 未做 Mac 编译、Keychain 真机、原生 GUI 或音频端到端验收；当前环境未运行 Chromium 页面 fixture。API 工具坐标测试未执行电脑输入。

## 12 月 29 日晚间超时复盘

上传样本（北京时间约 21:12–21:27）中，既有 HTTP 200 后输出不完整，也有约 4500 ms 的视觉请求超时；不能把所有失败统称为网络慢。部分旧日志缺少结束原因，不能逐条认定都是 token 截断。

开发容器的只读小样本提供了可复现证据：240 输出预算的一次请求有 238 个 reasoning tokens、零正文，`finish_reason=length`；设置不思考仍未避免这一现象。保留正文精简要求，仅 Inkling 图像辅助请求把预算下限提高到 2048（不改变调用者的超时，也不提高所有任务预算）。随后 5 次生产 adapter 图像请求中 4 次返回完整 JSON，1 次定位在 4505 ms 超时。因此**输出预算问题已修，长尾尚未根治，不能保证 200 ms**。

本次进一步补全上传诊断：`requestStage=queue/headers/body`，`timeoutMs`，`abortSource=request-deadline/caller/scheduler`，失败请求也记录本地排队和总耗时。HTTP 200 后的正文等待、截止、取消和 `finishReason=length` 分开呈现。`headers` 时长包含连接/传输/服务端处理，不能单独当作网络耗时；旧记录缺失的信息不会反向补造。

不把盲目加长所有超时或超时后重复派发动作当“加速”。能由本地结构化状态确认的媒体操作不额外等待 VLM；其余视觉请求仍受新鲜度限制，未知动作效果走独立核对。

## 可调等待上限

现在可在 **设置 → 连接 → 视觉与操作 → 请求超时** 调整主请求（5–300 秒，默认 90 秒）和视觉辅助请求（自动或 1–60 秒）。视觉值同步更新对应外层期限，而不是仅修改 HTTP 层。详见 `model-timeouts_zh.md`。这不会提高输出 token 上限，也不绕过用户中断或画面失效检查。
