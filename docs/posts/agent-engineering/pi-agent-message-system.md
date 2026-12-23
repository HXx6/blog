---
title: Pi Agent 源码：一条消息怎样翻给模型，回复又怎样翻回来
date: 2026-12-23
tags: [Agent 工程, Pi Agent, TypeScript, 源码阅读, 消息系统, LLM]
description: 对着 Pi 1.8.0 实勘一次完整的模型往返：功能层怎样用声明合并扩展 AgentMessage，transformContext 和 convertToLlm 各翻什么，StreamFn 背后各家 Provider 怎样把标准消息装箱成请求，以及厂商的流式回复怎样变回 AssistantMessage 写进上下文。
---

# Pi Agent 源码：一条消息怎样翻给模型，回复又怎样翻回来

在 P05 里跑 `query_data` 时，一次问答在上下文里留下的是这四条消息（开头的系统消息先略去）：

```text
UserMessage        华东地区一共多少销售额？
AssistantMessage   content: [{ type: "toolCall", name: "query_data", ... }]
ToolResultMessage  query_data 查到的销售记录
AssistantMessage   content: [{ type: "text", text: "……" }]
```

它们都住在 `context.messages` 里，类型是 `AgentMessage[]`。但模型从来没有见过这个数组：它收到的，是一段 HTTP 请求体里的 JSON。

反过来也一样。模型吐回来的是一串 SSE 数据块，最后却成了上下文里一条规整的 `AssistantMessage`。

M05 讲的是"工具怎样跑进 Agent Loop"，中间这层消息没有拆开。这一篇补上，回答四件事：

1. 功能层怎样把自己的消息类型接到 Agent 内部；
2. `AgentMessage` 怎样翻成 LLM 认识的 `Message`；
3. `StreamFn` 背后，各家 Provider 怎样把消息翻成请求；
4. 模型的结果怎样翻回 `AssistantMessage`。

源码以本机 Pi **v1.8.0** 为准。

## 视频版

同样的内容做了一条 5 分 36 秒的源码讲解视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m06-message-system.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留源码入口和容易混淆的细节，方便回查。

## 一句话结论

> **去程有两道翻译：`convertToLlm` 把业务消息翻成标准 `Message`，各家 Provider 再把标准消息装箱成自家 JSON。回程只有一道：Provider 边收边把厂商的流翻成 `AssistantMessage`，Agent Loop 直接写回 `context.messages`——因为 `AssistantMessage` 本来就是 `AgentMessage` 的一种。**

先把全景放在眼前：

```text
去程（问）
AgentMessage[]   context.messages
  │ agent-loop.ts:398-401       transformContext（可选）  AgentMessage[] → AgentMessage[]
  │ agent-loop.ts:404           convertToLlm（必有）      AgentMessage[] → Message[]
  │                             ↑ 去程上 AgentMessage 最后一次被用到
  │ agent-loop.ts:406           normalizeContext({ messages })  → TranscriptContext
  │ agent-loop.ts:412           streamFunction(model, llmContext, …)
  │ model-runtime.ts:780-781    prepareRequest → provider.streamSimple(…)
  │ openai-completions.ts:736   convertMessages → ChatCompletionMessageParam[]
  ▼
厂商请求 JSON ──HTTP──▶ 模型

回程（答）
厂商 SSE
  │ openai-completions.ts:306         start
  │ openai-completions.ts:389/562/592  *_start / *_delta（边收边改同一个 output 对象）
  │ openai-completions.ts:626         done（出错走 :644 的 error）
  ▼
AssistantMessageEvent 流（每个事件带一个 AssistantMessage）
  │ agent-loop.ts:424-478       for await：push → 更新最后一项 → 用最终消息替换
  ▼
context.messages（AgentMessage[]）多了一条 AssistantMessage
```

一路上出现了三种"语言"：

| | 谁在用 | 类型 | 长什么样 |
|---|---|---|---|
| 会话内部 | 功能层、Agent Loop | `AgentMessage[]` | 除了四种标准消息，还有 `bashExecution`、`custom` 这类业务消息 |
| 中间层 | pi-ai | `Message[]` | 只有 `system` / `user` / `assistant` / `toolResult` 四种角色，与厂商无关 |
| 厂商协议 | HTTP 请求体 | JSON | 每家不同：OpenAI 的工具结果是 `role: "tool"`，Anthropic 是 `tool_result` 块 |

## 第一站：功能层怎样接上底层——声明合并

`packages/agent/src/types.ts:365-374`：

```typescript
export interface CustomAgentMessages {
	// Empty by default - apps extend via declaration merging
}

/**
 * AgentMessage: Union of LLM messages + custom messages.
 * This abstraction allows apps to add custom message types while maintaining
 * type safety and compatibility with the base LLM messages.
 */
export type AgentMessage = Message | CustomAgentMessages[keyof CustomAgentMessages];
```

`CustomAgentMessages` 在底层是一个空接口。`CustomAgentMessages[keyof CustomAgentMessages]` 的意思是"这个接口里所有值类型的联合"；接口为空时它是 `never`，所以此时 `AgentMessage` 就等于 `Message`。

功能层在 `packages/coding-agent/src/core/messages.ts:71-79` 往这个接口里登记：

```typescript
// Extend CustomAgentMessages via declaration merging
declare module "@earendil-works/pi-agent-core" {
	interface CustomAgentMessages {
		bashExecution: BashExecutionMessage;
		custom: CustomMessage;
		branchSummary: BranchSummaryMessage;
		compactionSummary: CompactionSummaryMessage;
	}
}
```

`declare module` 加一个同名 `interface`，是 TypeScript 的声明合并：编译器把这四个成员并进底层那个接口。之后在 coding-agent 里，`AgentMessage` 就是 8 种消息的联合：4 种标准 + 4 种自定义。

**为什么要绕这一圈？** 因为底层不能引用上层（M02 的结论）。如果 `pi-agent-core` 直接定义 `bashExecution`，它就得知道"终端里可以敲 Bash 命令"这个产品功能。留一个空接口，底层一行不用改，谁需要自己的消息谁来登记。

可以自己验证：在 `packages/ai/src` 全目录搜 `AgentMessage`，命中 0 次。最底层根本不知道有这个类型。

登记的四种消息都定义在同一个文件：

| role | 用途 | 字段要点 |
|---|---|---|
| `bashExecution` | 用户在终端用 `!` 执行的 Bash 命令 | `command`、`output`、`exitCode`、`excludeFromContext`（`messages.ts:29-42`） |
| `custom` | 扩展或 SDK 自己塞进会话的消息 | `customType`、`content`、`display`（`:48-55`） |
| `branchSummary` | 切回某个分支时带回的摘要 | `summary`、`fromId`（`:57-62`） |
| `compactionSummary` | 上下文压缩后的摘要 | `summary`、`tokensBefore`（`:64-69`） |

以 `bashExecution` 为例，它由 `agent-session.ts:4105-4117` 的 `recordBashResult()` 创建：

```typescript
recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
	const bashMessage: BashExecutionMessage = {
		role: "bashExecution",
		command,
		output: result.output,
		exitCode: result.exitCode,
		cancelled: result.cancelled,
		truncated: result.truncated,
		fullOutputPath: result.fullOutputPath,
		...(result.fullOutputError === undefined ? {} : { fullOutputError: result.fullOutputError }),
		timestamp: Date.now(),
		excludeFromContext: options?.excludeFromContext,
	};
```

函数后面是"模型正在流式输出时先排队"的处理（`agent-session.ts:4119-4127`），这里省略。

命令带 `!!` 前缀时 `excludeFromContext` 为 `true`，参数注释写明：`If true, command output won't be sent to LLM (!! prefix)`（`agent-session.ts:4063`）。注意它的名字是"排除出上下文"，意思却是"不给模型看"：消息照样存进会话。

## 第二站：去程第一道——先整理，再翻译

调模型前，Agent Loop 只做了两步。`packages/agent/src/agent-loop.ts:397-406`：

```typescript
// Apply context transform if configured (AgentMessage[] → AgentMessage[])
let messages = context.messages;
if (config.transformContext) {
	messages = await config.transformContext(messages, signal);
}

// Convert to LLM-compatible messages (AgentMessage[] → Message[])
const llmMessages = await config.convertToLlm(messages);

const llmContext = normalizeContext({ messages: llmMessages });
```

两个函数的类型在 `packages/agent/src/types.ts`：

```typescript
// types.ts:222
convertToLlm: (messages: AgentMessage[]) => Message[] | Promise<Message[]>;

// types.ts:244
transformContext?: (messages: AgentMessage[], signal?: AbortSignal) => Promise<AgentMessage[]>;
```

| | `transformContext` | `convertToLlm` |
|---|---|---|
| 是否必有 | 可选（类型带 `?`） | 必有 |
| 进和出 | 进出都是 `AgentMessage[]` | 进 `AgentMessage[]`，出 `Message[]` |
| 适合做什么 | 裁剪旧消息、从外部注入内容 | 把消息翻成模型认识的四种 |
| 对会话的影响 | 不写回 `context.messages`，只给这一次调用用 | 同样不写回 |

第 398 行是 `let messages = context.messages`，之后改的一直是局部变量 `messages`，`context.messages` 没有被重新赋值。

**为什么分两步？** 裁剪和注入需要"认得"业务消息。比如按 `excludeFromContext` 决定留哪条、把 `compactionSummary` 当成一等公民处理，都得在还认得这些类型的时候做。等到 `convertToLlm` 之后，所有东西都成了标准消息，业务信息已经没了。

### 这两个函数是谁给的

`Agent` 自己只存不用。构造时，`packages/agent/src/agent.ts:242-243`：

```typescript
this.convertToLlm = runtimeOptions.convertToLlm ?? defaultConvertToLlm;
this.transformContext = runtimeOptions.transformContext;
```

不配置时的默认值在 `agent.ts:39-47`：

```typescript
function defaultConvertToLlm(messages: AgentMessage[]): Message[] {
	return messages.filter(
		(message) =>
			message.role === "system" ||
			message.role === "user" ||
			message.role === "assistant" ||
			message.role === "toolResult",
	);
}
```

只保留四种标准角色，其余全部丢掉。

功能层在 `packages/coding-agent/src/core/sdk.ts:403-438` 创建 `Agent` 时给了自己的版本。下面省略了 `initialState`、缓存预热、各种事件回调：

```typescript
const agent = new Agent({
  // ……
  convertToLlm: convertToLlmWithBlockImages,
  streamFn: async (model, context, options) => {
    const requestOptions = buildRequestOptions(options);
    // ……
    return modelRuntime.streamSimple(model, context, requestOptions);
  },
  // ……
  transformContext: async (messages) => {
    const runner = extensionRunnerRef.current;
    if (!runner) return messages;
    return runner.emitContext(messages);
  },
  // ……
});
```

- `convertToLlm` 用的是 `sdk.ts:297` 的 `convertToLlmWithBlockImages`：先调用 `messages.ts` 的 `convertToLlm`，如果设置里开了"屏蔽图片"，再把翻译结果里的图片换成一句 `Image reading is disabled.`。
- `transformContext` 接到了扩展的 `context` 事件上（`runner.ts:1318`）：扩展可以在每次调模型前改掉模型将看到的消息。

`AgentSession` 建好后，还会给 `transformContext` 再包两层。`agent-session.ts:1887-1890`：

```typescript
private _installHiddenDeclarationsProjection(): void {
	const previousTransformContext = this.agent.transformContext;
	this.agent.transformContext = async (messages, signal) => {
		const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
```

每一层都先调用上一层，再做自己那点事：这一层把被隐藏的工具声明从系统消息里滤掉，下一层（`:1907` 起）在需要强制系统提示词时，把所有系统消息收成开头的一条。

`convertToLlm` 没有这样叠加。coding-agent 里没有任何地方重新赋值 `agent.convertToLlm`，它始终是 `sdk.ts:297` 那一个。

最后在 `agent.ts:503-504`，两者被装进循环配置：

```typescript
convertToLlm: this.convertToLlm,
transformContext: this.transformContext,
```

### convertToLlm 的实物

`packages/coding-agent/src/core/messages.ts:157-205`，完整函数：

```typescript
export function convertToLlm(messages: AgentMessage[]): Message[] {
	return messages
		.map((m): Message | undefined => {
			switch (m.role) {
				case "bashExecution":
					// Skip messages excluded from context (!! prefix)
					if (m.excludeFromContext) {
						return undefined;
					}
					return {
						role: "user",
						content: [{ type: "text", text: bashExecutionToText(m) }],
						timestamp: m.timestamp,
					};
				case "custom": {
					const content = typeof m.content === "string" ? [{ type: "text" as const, text: m.content }] : m.content;
					return {
						role: "user",
						content,
						timestamp: m.timestamp,
					};
				}
				case "branchSummary":
					return {
						role: "user",
						content: [{ type: "text" as const, text: BRANCH_SUMMARY_PREFIX + m.summary + BRANCH_SUMMARY_SUFFIX }],
						timestamp: m.timestamp,
					};
				case "compactionSummary":
					return {
						role: "user",
						content: [
							{ type: "text" as const, text: COMPACTION_SUMMARY_PREFIX + m.summary + COMPACTION_SUMMARY_SUFFIX },
						],
						timestamp: m.timestamp,
					};
				case "system":
				case "user":
				case "assistant":
				case "toolResult":
					return m;
				default:
					// biome-ignore lint/correctness/noSwitchDeclarations: fine
					const _exhaustiveCheck: never = m;
					return undefined;
			}
		})
		.filter((m) => m !== undefined);
}
```

四类结果：

| 输入 | 输出 | 说明 |
|---|---|---|
| `bashExecution` | `user` 消息 | 正文由 `bashExecutionToText()` 拼成"Ran 命令 + 输出"（`messages.ts:84-100`）；带 `!!` 前缀的直接丢弃 |
| `custom` | `user` 消息 | 内容原样搬过去 |
| `branchSummary`、`compactionSummary` | `user` 消息 | 摘要前后各套一句说明，例如压缩摘要是 `The conversation history before this point was compacted into the following summary:`（`messages.ts:11-24`） |
| 四种标准消息 | 原样返回 | `return m` |

`default` 分支值得看一眼。`const _exhaustiveCheck: never = m` 是穷尽检查：如果有人往 `CustomAgentMessages` 登记了新消息，却忘了在这里加分支，`m` 到这个位置就不再是 `never`，TypeScript 会报错。那行 `biome-ignore` 与逻辑无关，只是让 linter 放过 default 里声明变量。

这个函数不只服务于主循环。`compaction.ts:723`、`:1078` 和 `branch-summarization.ts:339` 也调用它：压缩和生成分支摘要，同样要先把消息翻成标准格式。

**为什么都翻成 `user`？** 我的理解：厂商 API 只接受它自己定义的角色。"用户执行了一条命令，输出如下"没有对应的角色；它发生在用户一侧，既不是模型说的，也不是工具调用的结果，放进 `user` 最接近。摘要消息同理，是一段替用户补上的背景说明。

## 第三站：交界处——StreamFn 只认 Message

第 404 行之后，去程上不再有 `AgentMessage`。`packages/agent/src/types.ts:33-37`：

```typescript
export type StreamFn = (
	model: Model<Api>,
	context: TranscriptContext,
	options?: SimpleStreamOptions,
) => AssistantMessageEventStream | Promise<AssistantMessageEventStream>;
```

第二个参数 `TranscriptContext` 定义在 pi-ai 层，`packages/ai/src/types.ts:821-838`：

```typescript
export interface Context {
	systemPrompt?: string;
	messages: Message[];
	tools?: Tool[];
}

declare const transcriptContextBrand: unique symbol;

/**
 * Normalized request context passed to providers and API implementations. The
 * prompt and tool declarations are carried by the transcript's system messages.
 * Only `normalizeContext()` produces this type, so a raw `Context` cannot reach
 * provider code by accident.
 */
export type TranscriptContext = {
	messages: Message[];
	readonly [transcriptContextBrand]: true;
};
```

三点：

1. `messages` 的类型是 `Message[]`，不是 `AgentMessage[]`。
2. 没有 `systemPrompt` 和 `tools` 字段。系统提示词和工具声明折在开头的 `SystemMessage` 里（`content`、`toolsAdded` / `toolsRemoved`，`ai/src/types.ts:589-605`）。
3. 品牌标记 `[transcriptContextBrand]` 只有 `normalizeContext()` 能产生，原始数组进不了 Provider。

`normalizeContext` 在 `packages/ai/src/utils/transcript.ts:30-34`：

```typescript
export function normalizeContext(context: Context): TranscriptContext {
	const initialMessage = createInitialSystemMessage(context.systemPrompt, context.tools);
	const messages = initialMessage ? [initialMessage, ...context.messages] : context.messages;
	return { messages } as TranscriptContext;
}
```

Agent Loop 传进去的只有 `{ messages: llmMessages }`，没有 `systemPrompt` 和 `tools`，所以这里不会造出新的系统消息，只是把数组包一层、打上标记。

Provider 一侧要满足的形状是 `ai/src/types.ts:420-424` 的 `StreamFunction`，和 `StreamFn` 是同一个签名，只是多了泛型：

```typescript
export type StreamFunction<TApi extends Api = Api, TOptions extends StreamOptions = StreamOptions> = (
	model: Model<TApi>,
	context: TranscriptContext,
	options?: TOptions,
) => AssistantMessageEventStream;
```

**为什么交界处要卡这么死？** 过了这条线，代码要服务所有厂商。如果 `AgentMessage` 漏进来，每家翻译器都得认识 `bashExecution`，新增一种业务消息就要改所有翻译器。线卡在 `Message[]`，翻译器只需要面对四种标准消息。

## 第四站：去程第二道——streamFunction 怎样变成请求

从 `agent-loop.ts:412` 到 HTTP 请求，中间是这几站：

```text
agent-loop.ts:412                streamFunction(config.model, llmContext, …)
→ sdk.ts:412-423                 streamFn：转给 modelRuntime.streamSimple(model, context, requestOptions)
→ model-runtime.ts:749-750       streamSimple：normalizeContext（已经是 TranscriptContext，等于原样）
→ model-runtime.ts:780-781       prepareRequest：找到 provider、解析鉴权 → provider.streamSimple(…)
→ ai/src/models.ts:1208-1209     按 model.api 找到这一家的翻译器
→ openai-completions.ts:652-671  streamSimple → stream
→ openai-completions.ts:719      buildParams
→ openai-completions.ts:736      convertMessages → 厂商 JSON
```

`model-runtime.ts:776-785`：

```typescript
return lazyStream(
	model,
	async () => {
		assertChatModel(model);
		const prepared = await this.prepareRequest(model, options);
		return prepared.provider.streamSimple(prepared.model, transcript, prepared.options as SimpleStreamOptions);
	},
	undefined,
	options?.signal,
);
```

Provider 内部按 `model.api` 分发，`ai/src/models.ts:1208-1209`：

```typescript
streamSimple: (model, context, options) =>
	dispatch(model, (streams) => streams.streamSimple(model, context, options), options?.signal),
```

`model.api` 是 `"openai-completions"` 就落到 `openai-completions.ts`，是 `"anthropic-messages"` 就落到 `anthropic-messages.ts`。（Provider 的创建和翻译器的懒加载，M04 的博客展开过。）

### OpenAI：convertMessages 怎样装箱

`openai-completions.ts:1111` 起，逐条把标准消息变成 `ChatCompletionMessageParam`：

| 标准 `Message` | OpenAI 请求里 | 源码 |
|---|---|---|
| `system` | `{ role: "system", content }`；推理模型且厂商支持时，`role` 写成 `developer`（`:1153`）。带 `toolsAdded` 时，前面先多推一条带 `tools` 的系统消息 | `:1169-1182` |
| `user`（字符串） | `{ role: "user", content }` | `:1183-1188` |
| `user`（内容块） | 文字变 `{ type: "text" }`，图片变 `{ type: "image_url", image_url: { url: "data:…;base64,…" } }` | `:1190-1211` |
| `assistant` | `{ role: "assistant", … }`；内容块里的 `toolCall` 变成 `tool_calls` | `:1213-1218`、`:1274-1295` |
| `toolResult` | `{ role: "tool", content, tool_call_id }` | `:1322-1348` |

工具调用那一段，`:1287-1294`：

```typescript
return {
	id: tc.id,
	type: "function",
	function: {
		name: tc.name,
		arguments: JSON.stringify(tc.arguments),
	},
};
```

`arguments` 在 `AssistantMessage` 里是对象，进请求体时被 `JSON.stringify` 成字符串。

工具结果那一段，`:1340-1344`：

```typescript
const toolResultMsg: ChatCompletionToolMessageParam = {
	role: "tool",
	content: sanitizeSurrogates(toolResultText),
	tool_call_id: toolMsg.toolCallId,
};
```

`toolCallId` 在这里改名叫 `tool_call_id`。模型靠它知道这条结果对应哪一次调用。

工具声明不在消息里，而是放进请求体顶层的 `tools` 字段，`:780`：

```typescript
params.tools = convertTools(transcriptTools.requestTools, compat);
```

来源是开头 `SystemMessage` 的 `toolsAdded`。

### Anthropic：同样的消息，另一种装箱

对照 `anthropic-messages.ts`，就能看出第二道翻译为什么必须按厂商各写一份：

| 标准 `Message` | Anthropic 请求里 | 源码 |
|---|---|---|
| 开头的 `system` | 不进 `messages`，放进顶层 `params.system` | `:1319-1320`、`:1391-1399` |
| `assistant` 里的 `toolCall` | `assistant` 消息 `content` 里的 `{ type: "tool_use", id, name, input }` | `:1629-1636` |
| `toolResult` | 一条 `role: "user"` 消息，`content` 里是 `{ type: "tool_result", tool_use_id, content, is_error }` | `:1490-1497`、`:1653-1676` |

`:1629-1636`：

```typescript
} else if (block.type === "toolCall") {
	blocks.push({
		type: "tool_use",
		id: block.id,
		name: isOAuthToken ? toClaudeCodeName(block.name) : block.name,
		input: block.arguments ?? {},
	});
}
```

`:1490-1497`：

```typescript
function convertToolResult(msg: ToolResultMessage, content = msg.content): ContentBlockParam {
	return {
		type: "tool_result",
		tool_use_id: msg.toolCallId,
		content: convertContentBlocks(content),
		is_error: msg.isError,
	};
}
```

同一条 `ToolResultMessage`，在 OpenAI 是一条独立的 `tool` 消息，在 Anthropic 是 `user` 消息里的一个 `tool_result` 块。如果 `convertToLlm` 直接产出某一家的格式，换厂商就得重写它。

## 第五站：回程——厂商的流怎样变成 AssistantMessage

以 OpenAI 为例。`openai-completions.ts:222-238`，`stream` 函数（`:213` 起）一上来先造一个空的 `AssistantMessage`：

```typescript
const output: AssistantMessage = {
	role: "assistant",
	content: [],
	api: model.api,
	provider: model.provider,
	model: model.id,
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "pending",
	timestamp: Date.now(),
};
```

接下来发生的事：

| 时刻 | 做什么 | 源码 |
|---|---|---|
| 收到响应头 | 推 `start` 事件 | `:306` |
| 第一次出现文字 | 在 `output.content` 里新建一个 text 块，推 `text_start` | `:385-392` |
| 每来一段文字 | `block.text += delta`，推 `text_delta` | `:555-567` |
| 工具调用参数逐段到达 | 累加参数 JSON，推 `toolcall_delta` | `:592-597` |
| 结束 | 推 `done` | `:626` |
| 出错或被中止 | 推 `error` | `:644` |

`:555-567`：

```typescript
if (
	choice.delta.content !== null &&
	choice.delta.content !== undefined &&
	choice.delta.content.length > 0
) {
	const block = ensureTextBlock();
	block.text += choice.delta.content;
	stream.push({
		type: "text_delta",
		contentIndex: getContentIndex(block),
		delta: choice.delta.content,
		partial: output,
	});
```

这些事件的类型是 `ai/src/types.ts:856-872` 的 `AssistantMessageEvent`：

```typescript
export type AssistantMessageEvent =
	| { type: "start"; partial: AssistantMessage }
	| { type: "text_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "text_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "text_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "thinking_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "thinking_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "thinking_end"; contentIndex: number; content: string; partial: AssistantMessage }
	| { type: "toolcall_start"; contentIndex: number; partial: AssistantMessage }
	| { type: "toolcall_delta"; contentIndex: number; delta: string; partial: AssistantMessage }
	| { type: "toolcall_end"; contentIndex: number; toolCall: ToolCall; partial: AssistantMessage }
	| {
			type: "done";
			reason: Extract<StopReason, "stop" | "length" | "toolUse" | "deferred">;
			message: AssistantMessage;
	  }
	| { type: "error"; reason: Extract<StopReason, "aborted" | "error">; error: AssistantMessage };
```

每个事件都带一个 `AssistantMessage`：中间事件里叫 `partial`，`done` 里叫 `message`，`error` 里叫 `error`。所以回程同样是 Provider 翻译器在翻，只是边收边翻，翻出来的对象本来就是标准消息。

Anthropic 的翻译器结构相同，只是它翻译的是另一套厂商事件：`content_block_start` 对应 `text_start`（`:874`）、`thinking_start`（`:882`）、`toolcall_start`（`:905`）；`content_block_delta` 对应 `text_delta`（`:912`）、`thinking_delta`（`:922`）、`toolcall_delta`（`:932`）；最后同样是 `done`（`:1053`）。

### partial 不是快照

注意 `partial: output`：从头到尾传的都是同一个对象。源码注释直接写了这句话（`ai/src/types.ts:849-850`，只引第一句，去掉了行首的注释符）：

> `partial` is the shared live response-so-far helper, not an event-time snapshot.

如果你在 `message_update` 回调里把 `event.message` 存进数组，指望它保留"那一刻的样子"，会失望：`Agent` 向外发的 `message` 是 `{ ...partialMessage }` 的浅拷贝，`content` 数组仍然是同一个，会跟着继续变长。要留快照得自己深拷贝。

## 第六站：写回 context.messages

`AgentContext` 的定义在 `packages/agent/src/types.ts:513-518`：

```typescript
/** Context snapshot passed into the low-level agent loop. */
export interface AgentContext {
	/** Transcript visible to the model. */
	messages: AgentMessage[];
	/** Tools available for execution in this run. */
	tools?: AgentTool<any>[];
```

`agent-loop.ts:421-479`，Agent Loop 消费这条事件流：

```typescript
let partialMessage: AssistantMessage | null = null;
let addedPartial = false;

for await (const event of response) {
	switch (event.type) {
		case "start":
			partialMessage = event.partial;
			context.messages.push(partialMessage);
			addedPartial = true;
			await emit({ type: "message_start", message: { ...partialMessage } });
			break;

		case "text_start":
		case "text_delta":
		case "text_end":
		case "thinking_start":
		case "thinking_delta":
		case "thinking_end":
		case "toolcall_start":
		case "toolcall_delta":
		case "toolcall_end":
			if (partialMessage) {
				partialMessage = event.partial;
				context.messages[context.messages.length - 1] = partialMessage;
				await emit({
					type: "message_update",
					assistantMessageEvent: event,
					message: { ...partialMessage },
				});
			}
			break;

		case "done":
		case "error": {
			const finalMessage = await result();
			if (addedPartial) {
				context.messages[context.messages.length - 1] = finalMessage;
			} else {
				context.messages.push(finalMessage);
			}
			if (!addedPartial) {
				await emit({ type: "message_start", message: { ...finalMessage } });
			}
			await emit({ type: "message_end", message: finalMessage });
			return finalMessage;
		}
	}
}

const finalMessage = await result();
if (addedPartial) {
	context.messages[context.messages.length - 1] = finalMessage;
} else {
	context.messages.push(finalMessage);
	await emit({ type: "message_start", message: { ...finalMessage } });
}
await emit({ type: "message_end", message: finalMessage });
return finalMessage;
```

三种情况：

| 事件 | 对 `context.messages` 做什么 | 对外发什么 |
|---|---|---|
| `start` | `push` 这条还没写完的消息 | `message_start` |
| 各种 `*_start` / `*_delta` / `*_end` | 更新最后一项 | `message_update` |
| `done` / `error` | 用 `result()` 的最终消息替换最后一项，然后 `return` | `message_end` |

流里没有 `done` 就自然结束时，第 470-478 行做同样的收尾。

`result()` 在 `agent-loop.ts:419` 定义：

```typescript
const result = async () => Object.assign(await response.result(), { thinkingLevel: config.reasoning ?? "off" });
```

它取流自己的最终结果，再补一个 `thinkingLevel` 字段。

**为什么回程不用 `convertToLlm`？** 回来的东西已经是 `AssistantMessage`。而 `AgentMessage = Message | CustomAgentMessages[...]`，`Message` 里本来就包含 `AssistantMessage`。它不需要翻译，直接就是合法的 `AgentMessage`。

## 去程和回程对照

| | 去程 | 回程 |
|---|---|---|
| 翻译次数 | 两道 | 一道 |
| 谁在翻 | `convertToLlm`（功能层）+ 各家 Provider 翻译器（pi-ai 层） | 各家 Provider 翻译器（pi-ai 层） |
| 输入 | `AgentMessage[]` | 厂商的 SSE |
| 输出 | 厂商请求 JSON | `AssistantMessage` |
| 什么时候翻 | 每次调模型前，把整段上下文一次性翻完 | 边收边翻 |
| 翻完写回会话吗 | 不写回，原数组不动 | 写回，`context.messages` 多一条 |

最后一行也解释了 `bashExecution` 为什么可以一直留在会话里：每次调模型都重新翻一遍，会话里始终保留信息最全的原始记录。

## 教程印象和 1.8.0 的几个差别

| 教程印象 | 本地 1.8.0 的实际情况 |
|---|---|
| LLM 认识的消息只有三种（user / assistant / toolResult） | 四种，多了 `SystemMessage`；系统提示词和工具声明折在开头的系统消息里（`ai/src/types.ts:589-605`） |
| `AgentMessage` 是 7 种（3 标准 + 4 自定义） | 8 种（4 标准 + 4 自定义），四种自定义消息没变 |
| `streamFunction(model, llmContext, ...)` 之后就是"LLM 收到 `llmContext.messages`" | `llmContext` 是交给 Provider 翻译器的；真正发给模型的是 `convertMessages` 产出的厂商 JSON |
| LLM 回复"产生新的 AssistantMessage" | 是一条 `AssistantMessageEvent` 流，Agent Loop 从 `start` 起就把它放进上下文，边收边更新 |
| 「在调用 LLM 的边界上做一次翻译」，翻译器就是 `convertToLlm` | 它只翻消息类型；厂商协议另有一道，在 pi-ai 层 |

## 小结

- 功能层靠声明合并把自己的消息登记进 `CustomAgentMessages`，底层不用改。
- `transformContext` 可选，进出都是 `AgentMessage`；`convertToLlm` 必有，把业务消息翻成四种标准 `Message`。两者都不写回会话。
- `StreamFn` 的入参是 `TranscriptContext`，里面只有标准 `Message[]`。
- 各家 Provider 的翻译器把标准消息装箱成自家 JSON；同一个工具结果，OpenAI 和 Anthropic 的写法不同。
- 回程是翻译器边收边翻，产出 `AssistantMessageEvent` 流；`partial` 是同一个对象，不是快照。
- Agent Loop 把流里的 `AssistantMessage` 直接写回 `context.messages`，不需要再翻译。

下一站是 M07，事件驱动。
