---
title: Pi Agent 源码：streamSimple 背后，模型调用是怎样接起来的
date: 2026-12-14
tags: [Agent 工程, Pi Agent, TypeScript, 源码阅读, LLM]
description: 对着 Pi 1.8.0 实勘一次 glm-5.4 调用：streamFn 如何注入，ModelRuntime.create() 如何创建 Provider，协议翻译器如何懒加载，以及不同厂商响应为什么能变成同一条事件流。
---

# Pi Agent 源码：streamSimple 背后，模型调用是怎样接起来的

Agent Loop 调模型，看上去只有一行：

```typescript
streamSimple(model, context, { reasoning: "high" });
```

但这句话背后有四个问题：函数从哪里来？Provider 什么时候创建？OpenAI 翻译器什么时候加载？厂商响应又怎么回到 Agent Loop？

这篇用本机 Pi 1.8.0 的源码，把这条链一次讲清楚。示例仍然是我已经跑通的 `zai-coding-cn / glm-5.4 / openai-completions`。

## 视频版

同样的内容做了一条 4 分 18 秒的视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m04-model-call.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留源码入口和容易混淆的版本差异，方便回查。

## 一句话结论

> **streamFn 靠依赖注入逐层传递；Provider 在 ModelRuntime 初始化时创建并注册；具体协议翻译器等第一次调用才动态加载；所有厂商响应最终都翻译成同一个 AssistantMessageEventStream。**

整条主链是：

```text
createAgentSession() 注入 streamFn
→ Agent 保存为 this.streamFunction
→ Agent Loop 调用 streamFunction()
→ ModelRuntime.streamSimple() 找 Provider、补鉴权
→ Provider 按 model.api 分派协议实现
→ lazyApi 首次调用时加载真正的翻译器
→ 厂商 SDK 发请求
→ AssistantMessageEventStream
→ Agent Loop 消费统一事件
```

## streamFn 是怎么找到的？

答案是：**不是通过类型名查出来的，而是创建 Agent 时传进去的。**

`StreamFn` 只是一个 TypeScript 类型，规定输入是 model、context、options，输出是统一事件流。它自己不是运行时的函数实现。

真正的注入点在 `packages/coding-agent/src/core/sdk.ts:403-423`：

```typescript
const agent = new Agent({
  // ...
  streamFn: async (model, context, options) => {
    const requestOptions = buildRequestOptions(options);
    return modelRuntime.streamSimple(model, context, requestOptions);
  },
});
```

接下来，这个函数引用经过四站：

| 站 | 源码 | 做什么 |
|---|---|---|
| 创建 Agent | `sdk.ts:403-423` | 显式传入 `streamFn` |
| 保存函数 | `agent.ts:238-245` | 存进 `this.streamFunction` |
| 运行 prompt | `agent.ts:441-453` | 传给 `runAgentLoop()` |
| 调用模型 | `agent-loop.ts:390-417` | 执行 `streamFunction(model, context, options)` |

所以它不是服务发现，而是普通的参数传递：

```text
streamFn 属性
→ this.streamFunction
→ runAgentLoop 的参数
→ streamAssistantResponse 的参数
→ 真正调用
```

`agent.ts:244` 还有一个兜底：

```typescript
this.streamFunction = runtimeOptions.streamFn ?? getDefaultStreamFn();
```

但标准 `createAgentSession()` 已显式传入函数，右侧不会执行。只调用 `setDefaultStreamFn()`，不能覆盖标准 SDK 的模型调用。想自定义整个流实现，优先直接 `new Agent({ streamFn })`，不要改 Pi 内部的 `sdk.ts`。

## ModelRuntime.create() 为什么先于构造函数？

因为 `create()` 是一个**静态异步工厂方法**，不是 JavaScript 的特殊构造语法。

`packages/coding-agent/src/core/model-runtime.ts:218-268` 的顺序是：

```text
准备 RuntimeCredentials、modelsPath
→ await ModelConfig.load(modelsPath)
→ 准备 modelsStore 和内置 Provider 清单
→ new ModelRuntime(...)       ← 这里才执行构造函数
→ 配置并重建 Provider
→ await runtime.refresh(...)
→ 返回初始化完成的实例
```

构造函数不能声明为 `async`，所以初始化被拆成三段：

- 构造前：异步读配置、准备参数。
- 构造中：同步保存状态、建立索引。
- 构造后：异步刷新运行时状态。

P01 里的这行其实已经创建了对象：

```typescript
const modelRuntime = await ModelRuntime.create();
```

后面的 `modelRuntime.getAvailable()`，以及 `createAgentSession({ modelRuntime })`，都是在复用这个实例。`ModelRuntime` 是类，`modelRuntime` 是实例，两者不要混为一谈。

## Provider 是怎么创建出来的？

`ModelRuntime.create()` 会取得内置 Provider 清单。工厂列表在 `packages/ai/src/providers/all.ts:136-183`，其中包括 `anthropicProvider()`、`zaiCodingCnProvider()` 等。

智谱的定义很短，位于 `packages/ai/src/providers/zai-coding-cn.ts:6-14`：

```typescript
export function zaiCodingCnProvider(): Provider<"openai-completions"> {
  return createProvider({
    id: "zai-coding-cn",
    name: "Z.AI Coding CN",
    baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
    auth: { /* API Key 来源 */ },
    models: Object.values(ZAI_CODING_CN_MODELS),
    api: openAICompletionsApi(),
  });
}
```

这里要分清两个字段：

| 字段 | 例子 | 决定什么 |
|---|---|---|
| `model.provider` | `zai-coding-cn` | 找哪家供应商的完整 Provider |
| `model.api` | `openai-completions` | 找哪种协议翻译器 |

`createProvider()` 创建的是完整供应商对象；`openAICompletionsApi()` 创建的是协议实现的懒加载包装器。**Provider 工厂不是翻译器本身。**

构造函数里的多个 `new Map()` 也只是建立不同用途的索引，Map 里保存的是同一个 Provider 引用，不是复制了好几份 Provider。

真正调用时，`ModelRuntime.prepareRequest()`（`model-runtime.ts:672-718`）才按 `model.provider` 取出当前生效的 Provider，并补齐鉴权、baseUrl、headers 和 env。

## 翻译器是怎么懒加载的？

看 `packages/ai/src/api/openai-completions.lazy.ts:4`：

```typescript
export const openAICompletionsApi = (): ProviderStreams =>
  lazyApi(() => import("./openai-completions.ts"));
```

启动时只保存“需要时怎么加载”，并没有执行目标模块。

第一次真正调用 `streamSimple()`，`packages/ai/src/api/lazy.ts:105-115` 才执行 `load()`，动态 import 对应实现。运行时的模块缓存会去重，不是每次 prompt 都重新加载。

这里还有一层 `lazyStream`（`lazy.ts:60-93`）：它先同步返回一个外层事件流，再在后台完成鉴权、动态 import 等准备，然后把内部流的事件转发出来。准备失败就推送统一的 `error` 事件并关流，避免调用方拿到一个永远不结束的流。

因此有三个不同时间点：

| 时间点 | 实际发生什么 |
|---|---|
| 启动 | 创建 Provider 和懒加载包装器 |
| 第一次模型调用 | 动态 import 协议翻译器 |
| 翻译器的 `stream()` 执行 | 创建具体 SDK 客户端并发送请求 |

启动时创建 Provider，不等于启动时已经加载所有翻译器，更不等于已经创建所有厂商客户端。

## 翻译器内部先抓五步

以 `packages/ai/src/api/openai-completions.ts` 为例，不用从第一行硬读一千多行，先抓这五步：

| 步骤 | 源码位置 | 作用 |
|---|---|---|
| 创建客户端 | `269-278`、`673-717` | `new OpenAI({ apiKey, baseURL, ... })` |
| 构建请求参数 | `279-286`、`719` 起 | 消息、工具等转成 OpenAI 请求格式 |
| 发送请求 | `296-304` | `client.chat.completions.create()` |
| 处理响应流 | `462` 起 | 逐 chunk 翻译成统一事件 |
| 发送终止事件 | `626-645` | 成功发 `done`，失败发 `error` |

`streamSimple()`（`652-671`）不是另一套网络实现。它负责补全通用参数、处理思考级别，然后复用 `stream()`。

## Layer 2：生肉和半成品，最后做成同一道菜

Layer 2 不是一个叫 `layer2.ts` 的文件，而是：

- `packages/ai/src/types.ts:856-872` 的 `AssistantMessageEvent`：统一事件类型。
- `packages/ai/src/utils/event-stream.ts:97-130` 的 `AssistantMessageEventStream`：统一事件管道。

OpenAI 路径里，SDK 已经把底层响应解析成结构化 Chunk：

```text
choice.delta.content
→ Pi text_delta
```

Anthropic 路径里，Pi 通过 `.asResponse()` 主动拿到原始 Response，自己读取字节、解析 SSE 和 JSON：

```text
content_block_delta + delta.text
→ Pi text_delta
```

所以并不是 Anthropic 没有 SDK，而是 SDK 负责客户端和请求，Pi 选择自己控制响应解析。OpenAI 底层也可能使用 SSE，只是这部分由 SDK 藏起来了。

无论拿到的是原始字节还是解析好的对象，最后都输出同一套事件，Agent Loop 不需要关心中间差异。

## 接新模型，不一定需要写翻译器

| 需求 | 推荐方式 |
|---|---|
| 新服务已经兼容 OpenAI / Anthropic 等现有协议 | `models.json`，复用现成翻译器 |
| 需要动态发现模型、特殊鉴权或运行时注册 | 扩展里的 `pi.registerProvider()` |
| 现有协议都表达不了这个服务 | 自己实现 `stream` / `streamSimple` |

Provider 扩展是在**每个 Pi 进程启动时注册一次**，不是每次 prompt 都注册。放进自动发现目录后，也不需要每次手动执行。

这就是三层设计的价值：换一个兼容供应商通常只改配置；增加一种全新协议才写翻译器；Agent Loop、会话管理和工具循环都不用跟着改。

## 旧教程和 1.8.0 的几个差别

| 教程里的印象 | 本地 1.8.0 的实际情况 |
|---|---|
| 标准入口就是裸调 `pi-ai/compat` | Coding Agent 主链先经过 `ModelRuntime`，它才接完整鉴权和配置 |
| Provider 表和 API 表是一张表 | 是两种查找：`model.provider` 找供应商，`model.api` 找协议实现 |
| Anthropic 没有 SDK，所以自己解析 | 使用了 Anthropic SDK，但通过 `.asResponse()` 拿原始响应自行解析 |
| 错误事件发出后 Agent Loop 永远不停 | `agent-loop.ts:254-265` 对最终 `error/aborted` 会停止本轮循环 |
| ThinkingLevel 是图里的那几档 | 1.8.0 有 `off/minimal/low/medium/high/xhigh/max` 七档 |

## 小结

- `streamFn` 是创建 Agent 时注入、之后逐层传递的函数引用。
- `ModelRuntime.create()` 是异步工厂：先准备，再构造实例，最后刷新。
- Provider 启动时创建并注册；协议翻译器首次调用才动态 import。
- 翻译器的主干只有五步，核心工作量在请求翻译和响应翻译。
- 所有厂商响应最终都汇入统一事件流，复杂度因此被封存在翻译器里。

下一站是 P05，定义工具。
