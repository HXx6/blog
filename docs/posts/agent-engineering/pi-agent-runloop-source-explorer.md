---
title: Pi Agent 源码：一张可点击的 Agent Loop 双环图
date: 2026-12-10
tags: [Agent 工程, Pi Agent, TypeScript, Agent Loop, 源码阅读]
description: 对照 Pi Agent 1.8.0 的 agent-loop.ts，把 runLoop 画成一张可点击的双环拓扑图。20 个节点都能查看真实源码、参数作用、执行效果和分支去向，并讲清工具闭环、steering、followUp 与四条停止路径。
---

# Pi Agent 源码：一张可点击的 Agent Loop 双环图

Agent Loop 最容易被理解成“问一次模型，再执行一次工具”。但真实的循环还要处理工具结果回写、连续工具调用、运行中插话、排队消息，以及几种不同的停止路径。

我对照本机 **Pi Agent 1.8.0** 的 `packages/agent/src/agent-loop.ts`，把 `runLoop` 第 172–330 行画成了一张交互图。图里的源码不是凭印象重写的，而是从本机源码按行号提取的。

## 先看交互图

<a href="/blog/animations/pi-agent-runloop.html"><strong>打开 Agent Loop 交互源码图（完整页面）</strong></a>

建议用完整页面查看。图里有 20 个可点击节点：

- 点击节点，看这一步做了什么、用了哪些参数，以及参数各自负责什么。
- 查看执行后的效果和下一步去向，再对照对应的真实源码。
- 点击“入口与配置”，查看 `runAgentLoop` 的六个入参和 `AgentLoopConfig` 的配置项。
- 支持缩放、复制代码；键盘 Tab 选中节点后，按 Enter 打开，按 Esc 关闭。

## 一句话结论

> **把上下文交给模型；模型要求工具，就执行工具并把结果接回上下文，再问一次模型；模型不再要求工具，并且没有插队、排队或外部续跑要求，任务才结束。**

所以，停止不是模型说一句“我做完了”，而是循环检查了一堆条件之后，发现没有下一件事可做。

## 为什么图里有两个环

`runLoop` 不是一层简单的 `while`，而是内外两层。

### 内环：当前工作还没处理完

内层条件是：

```typescript
while (hasMoreToolCalls || pendingMessages.length > 0)
```

它主要处理两件事：

1. **工具闭环**：模型返回 `toolCalls`，程序执行工具，将工具结果放进上下文，再次调用模型。
2. **插队消息**：本轮结束后有 steering，就把消息放进上下文，再让模型看到。

`hasMoreToolCalls = true` 的准确含义不是“还有工具没执行”，而是“工具结果已经产生，还要再请求一次模型”。

### 外环：当前工作停了，任务是否还要重启

内环完全退出后，才检查 `followUp`。有排队消息，就在同一次 Agent 任务里重新开始内环。

`finishTurn` 返回 `continue` 时，也会通过 `explicitContinuation` 重启外环。否则走到 `break`，发出 `agent_end` 并返回新增消息。

## steering 和 followUp 怎么区分

| 类型 | 什么时候被看到 | 适合什么 |
|---|---|---|
| steering | 当前 Turn 结束后，下一次模型请求前 | 运行中插一句，改变接下来的方向 |
| followUp | 内层循环完全退出后 | 当前工作结束后，再追加一项工作 |

steering 是插队，但不是打断。它不能让正在生成的模型响应立刻停下，也不能中断正在执行的工具。

followUp 更靠后：只要还有工具闭环或 steering 要处理，就轮不到它。

## `decision` 不是模型返回的

图里有一个容易误会的判断：

```typescript
const decision = await config.finishTurn?.(lastCompletedTurn, signal);
const explicitContinuation = decision?.action === "continue";
```

`decision` 是外部配置 `finishTurn` 钩子的返回值，不是模型输出里的字段。

这个钩子可以在每轮结束后决定：

- `end`：发出 `turn_end` 后直接结束整个 Agent 任务。
- `continue`：设置显式续跑，稍后重启外层循环。
- 不返回：按工具调用和消息队列的正常规则继续。

因此，限制最大轮数不需要修改 `runLoop`，在外部钩子里计数并返回 `end` 就可以。

## 四条停止路径

| 路径 | 触发条件 | 结果 |
|---|---|---|
| 自然结束 | 没有工具调用、插队、排队或显式续跑 | 发出 `agent_end` 后返回 |
| 硬停止 | `stopReason` 为 `error` 或 `aborted` | 直接返回，不再检查后续消息 |
| 外部钩子停止 | `finishTurn` 返回 `end` | 当前 Turn 收尾后结束 |
| 工具批次终止 | 批内所有工具结果都为 `terminate: true` | 不再因为工具结果请求下一轮模型 |

工具批次用的是 `every`，不是 `some`：只有一个工具要求终止，而同批其他工具没有要求时，整批不会终止。

另外，`stopReason === "length"` 表示模型**输出**被截断，不是输入上下文超限。此时工具参数可能不完整，所以 Pi 不执行这些工具，而是生成失败结果，让模型知道这次调用没有成功。

## 常用配置在哪里生效

| 需求 | 配置入口 |
|---|---|
| 发给模型前裁剪、改写历史消息 | `transformContext` |
| 转成 Provider 能接收的消息格式 | `convertToLlm` |
| 某次请求临时换模型、思考强度或上下文 | `prepareRequest` |
| 每轮开始前压缩上下文、改提示词或工具 | `prepareNextTurn` |
| 限制轮数、强制停止或要求续跑 | `finishTurn` |
| 运行中插话 / 当前工作结束后追问 | `getSteeringMessages` / `getFollowUpMessages` |
| 调整工具并行、串行及执行前后逻辑 | `toolExecution`、`beforeToolCall`、`afterToolCall` |

读源码时，先掌握这些接缝就够处理大多数使用问题。流式事件、半成品消息替换、工具并发编排等细节，可以遇到具体需求时再深入。

## 怎么验证这张图

这次没有只靠“看着像”来确认行为：

- 用 FakeModel 替换可注入的 `streamFn`，不联网、不花 API，跑通直接回答、工具闭环、异常硬停止和工具期间 steering 插队。
- 将 `runLoop` 翻成保留源码变量名和事件名的 Python 对照版，再用 29 个场景比较事件顺序、模型每次看到的消息和最终上下文，结果全部一致。
- 交互图的 20 个节点在桌面和手机尺寸下逐一检查；32 段渲染源码与本机 1.8.0 对应行逐字一致。

## 小结

记住这条主干即可：

**模型回答进上下文 → 有工具就执行 → 工具结果也进上下文 → 再问模型 → 没有工具且没有后续消息才结束。**

两个环负责不同层次：内环处理“当前工作没完”，外环处理“整个任务还要不要继续”。剩下的配置项，都是在这条主干上留出的接缝。
