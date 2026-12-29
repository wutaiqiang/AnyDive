# 提前压缩历史与决策时间（2026-12-29）

这一轮借鉴 FlashCUA 的 **Ahead of Time Compaction** 调度思想：在独立的空闲间隙准备短历史候选，下一轮直接取用；不让前台等待后台压缩。这里是普通 API 客户端实现，**没有服务端 KV 的导入或切换能力**，也没有证明 200 ms 或真机提速。

## 实际执行路径

```text
耳/文字新输入 ──────────────────────────────→ 前台请求（不等压缩）
                      ↑ 取消在途低优先级工作
当前历史 A ─→ 空闲单槽/P3 ─→ 冻结旧记录 ─→ 准备候选 B
                                                │ 不立即改 A
下一轮读取上下文 ─→ 校验 session/来源/保护记录 ────┤
                    合格：B + 未覆盖增量          │
                    失败：继续原文 A             ┘
```

- 原有 references 和 summary 共用一个后台槽，不新建一个常驻 LLM；没有空闲不强求压缩。维持耳/眼/嘴原本的独立工作，不把所有环节人为跑满。
- 在 18 条历史或估算超过 10,000 tokens 时尝试，一次只处理 3–6 条旧的 answered 对话；每个 speaker + scope 留最近 6 条**人类对话**。来宾、摄像头和桌面的历史不能互相挤掉。
- clarification、paused、cancelled、preview、uncertain、renderer receipt 和 references 指向的原文不进入候选。Goal、权限、未决效果、任务义务和输出进度不经摘要改写。
- references 后至少留 300 ms 间隔；压缩重试相隔至少 10 s；仍使用原有可抢占请求和超时。前台一旦进入即取消在途任务；不合作的 adapter 迟到也不能发布。
- 校验每个源 ID 恰好一个 note：漏项、重复、未知 ID 或非法响应，整批保留原文。准备完成仅保存候选，消费者读取时同步采用。
- 最多 24 条 note，按既有加密/保留时限设置保存。候选本身不跨重启恢复。缺口仍走原 overflow summary，而非额外堆积后台请求。

**不是单一时间截止水位**：`throughId` 只是本批最后源 ID，`sourceIds` 才是覆盖集合。受保护的旧记录、后来的纠正和 renderer 回执继续保留，不因其 ID 小就被删除。

## 时间如何进入模型

| 内容                           | 携带时间                                                                         | 含义                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 决策请求（桌面、通话、纯文字） | `timeContext.wallTimeMs / monotonicMs / clockSession`                            | 当前检查点的系统时间与进程时钟配对，不是截图采集时间                              |
| ASR                            | `speechStartAt / speechEndAt / firstCaptionAt / recognitionFinalAt / reportedAt` | 只带真实已测事件；partial 没有最终识别事件就不填，不把 `finalMs=0` 当识别完成     |
| 眼的观测                       | 原 `capturedAt / analyzedAt / wallTime`，加时钟会话                              | 画面采集与模型分析结束分开；admitted input 的 `at` 是收到输入的时间，不是讲话开始 |
| 动作微循环                     | `timing.preparedAt / dispatchedAt`                                               | 准备与实际派发边界分开，派发不是成功                                              |
| 微循环核验                     | `reviewTiming.capturedAt / reviewedAt`                                           | AFTER 帧采集和核验完成分开；慢回复不能刷新旧画面                                  |
| 慢环监督                       | `snapshot.stateAt / stateWallTimeMs` 与原帧时间                                  | 状态投影时刻和原图保持独立，同时继承该检查点的 ASR 时间                           |
| 历史/指代/摘要                 | 源 `time`（Unix ms）                                                             | 保留原始对话记录时间；摘要的 requested/prepared/adoptedAt 单独标 Unix ms          |

Unix 毫秒与 `performance.now()` 不相减；进程单调时钟只在同一个 `clockSession` 内比较。系统时钟调整不改变输入租约、截图新鲜度或超时；重启后的单调时刻不得和上次进程比较。缺失时间不补成“刚刚”。

时间帮助决策，但**不替代 source、frame、显示器、Goal revision、实际派发边界和授权检查**。也没有因为新增时间戳就延长或缩短 ASR 停顿窗口。

## 与预热/投机的一致性

- 请求动态尾部才放 `timeContext`。不把每毫秒变化的时间加入稳定前缀或 prefill key。
- prefill key 增加对话 session 和 contextRevision；准备好的候选先采用，再构建预热检查点。
- 模型返回后复查版本：哪怕原文条数相同，只要 references/notes 发布了新版本，旧 warm 不能标记匹配。
- 投机决策固定自己真正读到的检查点与记忆版本；后续记忆变更时丢弃草稿，不执行旧动作。它仍需原有的说话人、最终文本、Goal、显示器和帧校验。

## 验证与剩余边界

自动化覆盖候选准备/采用、加密恢复、真实源时间、原文增量、多人保护、未知效果、候选失效、超时、取消、不合作的迟到 adapter、同条数记忆变更、预热与投机版本一致性，以及系统时钟回拨。

这些测试验证的是编排与来源边界，不验证模型摘要质量、服务器 cache 命中率或 Mac 体感。API cache 命中只看 provider usage；实际收益要对比输入 tokens、首有效输出和端到端 p50/p95，不能用“已准备候选”或 spinner 代替有效响应。Mac 编译和真机测试仍由同事进行。

## 本轮回归记录

2026-12-29，Linux / Node 22.13.0：

- 最终全量 `node --test --test-concurrency=4`：2876 项，2874 通过、2 跳过、0 失败。
- 变更文件 Prettier 与 `git diff --check` 通过。
- 默认高并发的一轮触发了既有 `speaker-gate` 真实时钟测试的 `<60 ms` 断言（当轮约 78 ms）。没有放宽断言或改声纹逻辑；定向复测通过，随后限并发全量通过。

这里只验收代码层面的异步、版本和时间来源契约，不验收 Mac 真机体验或 200 ms 延迟。
