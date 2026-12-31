---
title: Pi Agent 源码：事件订阅与挂载，两条管线怎样接上 Agent Loop
date: 2026-12-31
tags: [Agent 工程, Pi Agent, TypeScript, 源码阅读, 事件驱动, 扩展机制]
description: 对着 Pi 1.8.0 实勘事件系统全链路：AgentLoop 的 emit 与 beforeToolCall 两个插口怎样接出 session.subscribe 与 pi.on 两条管线，实跑验证被拦截调用的事件顺序、改参数/改结果与五种抛错边界，并串起 P07 的 SSE 推流与中断。
---

# Pi Agent 源码：事件订阅与挂载，两条管线怎样接上 Agent Loop

做 Pi 二次开发时，很快就会遇到两个长得很像的注册入口：

- `session.subscribe((event) => { ... })`：在 P07 封装 HTTP/SSE 服务时，拿它监听 `text_delta` 往浏览器推字；
- `pi.on("tool_call", (event) => { ... })`：在 P06 做查询限流安全门时，拿它拦住 `limit = 9999` 的越界调用。

都叫“监听事件”，为什么 Pi 要拆成两套 API？它们在底层是怎么挂到 `AgentLoop` 上的？如果一个工具调用被安全门拦下，`tool_execution_start` 和 `tool_execution_end` 还会发吗？回调里抛了异常，进程会挂还是循环会停？

这篇文章对着本机 **Pi v1.8.0** 源码，加上 `07a`～`07e` 五组实跑探针的真实输出，把事件订阅与挂载一次拆透。

## 视频版

同样的内容做了一条 6 分 00 秒的源码讲解视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m07-event-system.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留逐字源码、实跑记录和容易踩坑的边界，方便二次开发时回查。

## 一句话结论

> **`AgentLoop` 既不认识 `session.subscribe`，也不认识 `pi.on`。它只留了两个插口：出事件的 `emit` 参数，和进决策的 `config.beforeToolCall` / `afterToolCall`。外层 `AgentSession` 把它们分流成两条管线——扩展（`pi.on`）会被 `await` 等完、且能改变行为；订阅（`session.subscribe`）同步派发、不等待也不读返回值，只适合观察与推流。**

先看全景：

```text
                       ┌────────────────────────────┐
                       │    runAgentLoop (纯循环)    │
                       │  packages/agent/agent-loop │
                       └──────┬──────────────┬──────┘
                    出事件 emit│              │进决策 config.beforeToolCall
                     (第4参数)│              │      / afterToolCall
                              ▼              ▲
                       ┌──────┴──────────────┴──────┐
                       │       Agent (状态层)        │
                       │  processEvents() / LoopCfg │
                       └──────┬──────────────▲──────┘
               await listener │              │ _installAgentToolHooks()
                              ▼              │
                       ┌──────┴──────────────┴──────┐
                       │   AgentSession (产品层)     │
                       │     _handleAgentEvent()    │
                       └──────┬──────────────┬──────┘
                              │              │
              ① 先 await 等完  │              │ ② 再同步派发，不等
                              ▼              ▼
                     pi.on (扩展管线)   session.subscribe (订阅管线)
                  extension.handlers Map   _eventListeners 数组
                    能拦、能改、能取消        只读观察、SSE 推流
```

选哪条管线，其实只问一句话：**你要不要改变 Agent 的行为？**

| 维度 | `session.subscribe`（订阅管线） | `pi.on`（扩展管线） |
|---|---|---|
| 存放容器 | `this._eventListeners` 数组（`agent-session.ts:1479`） | `extension.handlers` Map（`loader.ts:285`） |
| 循环等不等它 | **不等**（同步调用，忽略返回值和 Promise） | **等完**（`await` 逐个执行） |
| 能不能拦/改行为 | 不能 | **能**（`tool_call`、`tool_result`、`context`、`session_before_compact` 等） |
| 同一事件谁先收到 | 后收到 | **先收到** |
| 典型用途 | SSE 推流、前端渲染、埋点日志 | 权限拦截、参数护栏、动态改上下文、自定义压缩 |

## 第一站：两个容器——代码先登记在哪

在循环还没启动之前，两个 API 做的事非常简单，只是把回调函数塞进不同的容器，并返回一个“退订函数”。

### 1. `session.subscribe` 写进数组

`packages/coding-agent/src/core/agent-session.ts:1479-1489`：

```typescript
subscribe(listener: AgentSessionEventListener): () => void {
	this._eventListeners.push(listener);

	// Return unsubscribe function for this specific listener
	return () => {
		const index = this._eventListeners.indexOf(listener);
		if (index !== -1) {
			this._eventListeners.splice(index, 1);
		}
	};
}
```

它不按事件类型分类——所有监听器都在同一个 `_eventListeners` 数组里，每来一个事件人人有份，自己在回调里 `switch (event.type)`。

### 2. `pi.on` 写进按事件名分桶的 Map

`packages/coding-agent/src/core/extensions/loader.ts:285-300`：

```typescript
on(event: string, handler: HandlerFn): () => void {
	assertActive();
	const registeredHandler: HandlerFn = (...args) => handler(...args);
	const list = extension.handlers.get(event) ?? [];
	list.push(registeredHandler);
	extension.handlers.set(event, list);

	return () => {
		const handlers = extension.handlers.get(event);
		if (!handlers) return;
		const handlerIndex = handlers.indexOf(registeredHandler);
		if (handlerIndex === -1) return;
		handlers.splice(handlerIndex, 1);
		if (handlers.length === 0) extension.handlers.delete(event);
	};
}
```

每个扩展对象自己维护一张 `handlers` Map（key 是事件名，value 是处理函数数组）。运行时框架只按事件名精准取出对应的处理器，不会把所有事件一股脑灌给扩展。

## 第二站：Agent Loop 的两个插口

回到最内层的 `runAgentLoop`（`packages/agent/src/agent-loop.ts:111-127`）：

```typescript
export async function runAgentLoop(
	prompts: AgentMessage[],
	context: AgentContext,
	config: AgentLoopConfig,
	emit: AgentEventSink,
	signal: AbortSignal | undefined,
	streamFn: StreamFn,
): Promise<AgentMessage[]> {
	// ...（初始化消息与上下文略）
	await emit({ type: "agent_start" });
	await emit({ type: "turn_start" });
```

注意两点（和旧版 0.83.0 教程对照）：

1. **`emit` 不是 `config` 的字段，而是 `runAgentLoop` 的第 4 个独立参数**；循环每推进到一个里程碑（`agent_start`、`turn_start`、`message_update`、`tool_execution_start` 等），就调一次 `await emit(...)`。
2. **需要决策的地方不走 `emit`，而走 `config` 上的钩子函数**，例如工具执行前的 `config.beforeToolCall`（`agent-loop.ts:737-764`）和执行后的 `config.afterToolCall`（`agent-loop.ts:873-903`）。

也就是说，`pi-agent-core` 的循环完全不知道“扩展”和“会话订阅”的存在——它只管往 `emit` 吐通知，在关键岔路口调 `config` 里的钩子拿结果。

## 第三站：出事件链——内核其实会等，产品层才分叉

那 `emit` 是怎么一路接到 `pi.on` 和 `session.subscribe` 上的？一共三跳：

1. **`Agent` 接住 `emit`**：`packages/agent/src/agent.ts:446-453` 调 `runAgentLoop` 时，第 4 个参数传的是 `(event) => this.processEvents(event)`。
2. **`processEvents` 先更新状态，再 `await` 内核监听器**：`packages/agent/src/agent.ts:575-622` 里，先更新 `streamingMessage`、`messages`、`pendingToolCalls` 等内部状态，最后：

```typescript
for (const listener of this.listeners) {
	await listener(event, signal);
}
```

> **1.8.0 源码细节**：很多人以为所有 `subscribe` 都不等。实际上**内核层 `agent.subscribe` 的监听器是被 `await` 等完的**（`agent.ts:619-621`），否则 Session 里的异步扩展和持久化根本来不及完成。真正“不等”发生在下一跳的产品层 `session.subscribe`。

3. **`AgentSession` 在构造时挂上 `_handleAgentEvent`，并在里面分叉**：

`packages/coding-agent/src/core/agent-session.ts:572`：

```typescript
this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
```

进入 `_handleAgentEvent` 后，关键分叉就在 `agent-session.ts:1233-1235`：

```typescript
// Emit to extensions first, then notify public listeners.
await this._emitExtensionEvent(event);
this._emit(event.type === "agent_end" ? { ...event, willRetry: this._willRetryAfterAgentEnd(event) } : event);
```

而 `_emit` 的实现只有 5 行（`agent-session.ts:1126-1130`）：

```typescript
/** Emit an event to all listeners */
private _emit(event: AgentSessionEvent): void {
	for (const l of this._eventListeners) {
		l(event);
	}
}
```

这两段合在一起，解释了两条核心规律：

- **同一事件永远先扩展、后订阅**：`_emitExtensionEvent` 被 `await` 等完，才会走到 `_emit`。
- **`session.subscribe` 不会等异步回调**：`_emit` 是同步 `for` 循环，直接调用 `l(event)`，哪怕你传了一个 `async (event) => { ... }`，它也不会 `await` 返回的 Promise。

## 第四站：决策钩子怎么挂上去

看完了出事件，再看能拦住工具调用的“进决策链”。以 `pi.on("tool_call")` 为例，一共四跳：

1. **`AgentSession` 构造时安装钩子**（`agent-session.ts:573, 739-742`）：

```typescript
private _installAgentToolHooks(): void {
	this.agent.beforeToolCall = (context) => this._beforeToolCall(context);
	this.agent.afterToolCall = (context) => this._afterToolCall(context);
}
```

2. **`Agent.createLoopConfig()` 把钩子装进循环配置**（`agent.ts:490-491`）：

```typescript
beforeToolCall: this.beforeToolCall,
afterToolCall: this.afterToolCall,
```

3. **循环在 `prepareToolCall` 中等待钩子返回**（`agent-loop.ts:737-764`，略去 abort 检查）：

```typescript
if (config.beforeToolCall) {
	const beforeResult = await config.beforeToolCall(
		{
			assistantMessage,
			toolCall,
			args: validatedArgs,
			context: currentContext,
		},
		signal,
	);
	if (beforeResult?.block) {
		const result = createErrorToolResult(beforeResult.reason || "Tool execution was blocked");
		if (beforeResult.terminate === true) {
			result.terminate = true;
		}
		return {
			kind: "immediate",
			result,
			isError: true,
		};
	}
}
```

4. **`_beforeToolCall` 转发给 `ExtensionRunner.emitToolCall`**（`runner.ts:1262-1280`）：

```typescript
async emitToolCall(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
	const ctx = this.createContext();
	let result: ToolCallEventResult | undefined;

	for (const { handlers } of snapshotEventHandlers(this.extensions, "tool_call")) {
		for (const handler of handlers) {
			const handlerResult = await handler(event, ctx);

			if (handlerResult) {
				result = handlerResult as ToolCallEventResult;
				if (result.block) {
					return result;
				}
			}
		}
	}

	return result;
}
```

留意 `emitToolCall` 的两个刻意设计：
- **短路返回**：多个扩展都监听 `tool_call` 时，只要前面某一个返回 `{ block: true }`，立刻返回，后面的扩展不再执行。
- **故意不加 `try / catch`**：和普通事件 `runner.emit()`（`runner.ts:1124-1133`）吞错上报不同，`emitToolCall` 让异常原样抛回 `_beforeToolCall` 和 `prepareToolCall`——于是扩展代码一旦崩溃，默认按“安全兜底拦截”处理，不会放行危险工具。

## 第五站：实跑颠覆直觉——被拦截调用的真实顺序

旧版教程里有一句很符合直觉的说法：“被 `tool_call` 拦掉的调用，根本不会触发 `tool_execution_*`。”

但在 **Pi 1.8.0** 源码里（`agent-loop.ts:552-559` 串行分支与 `:604-610` 并行分支），顺序恰恰相反：

```typescript
for (const toolCall of toolCalls) {
	await emit({
		type: "tool_execution_start",
		toolCallId: toolCall.id,
		toolName: toolCall.name,
		args: toolCall.arguments,
	});

	const preparation = await prepareToolCall(currentContext, assistantMessage, toolCall, config, signal);
```

`tool_execution_start` 发在 `prepareToolCall` **之前**！也就是说，循环先广播“我开始受理这笔工具调用了”，然后才做参数校验和 `tool_call` 安全门检查；哪怕被拦下，最后依然会发 `tool_execution_end`。

我们写了探针脚本 `实验/m07-events/07a-order-probe.ts`（扩展回调故意 `sleep(30ms)`、订阅回调里的 async 故意 `sleep(80ms)`），实跑 3 次拦截 + 4 次放行，先后顺序每次完全一致。下面是第 3 次拦截的原始时间戳：

```text
模型：zai-coding-cn/glm-5.4
问：调用 query_data，limit 固定为 9999。
+   0.0 ms  [扩展] 收到 tool_execution_start：query_data
+  42.6 ms  [扩展] tool_execution_start 处理完，返回
+  43.2 ms  [订阅] 收到 tool_execution_start：query_data
+  51.7 ms  [扩展] 收到 tool_call：limit=9999 → 要拦
+  89.9 ms  [扩展] 收到 tool_execution_end：isError=true
+  90.2 ms  [订阅] 收到 tool_execution_end：isError=true
+ 134.8 ms  [订阅] 回调里的 async 部分睡醒了（过了 80 ms，循环没等）
+4409.4 ms  [订阅] 收到 agent_end（这一轮结束）
```

这张实跑时间表一次性证明了四件事：

1. **先扩展、后订阅**：扩展在 `+0.0ms` 收到 `start` 并睡完 `+42.6ms`，订阅才在 `+43.2ms` 收到。
2. **先 `tool_execution_start`，后 `tool_call`**：`+51.7ms` 才进安全门拦截逻辑。
3. **被拦后照样发 `tool_execution_end`**：`+89.9ms` 触发且 `isError=true`，所以**千万不要把 `tool_execution_start / end` 当成“业务 `execute()` 真的跑过了”**。在 `07c` 实跑里还能看到，被拦下时 `durationMs` 是 `undefined`，真跑过 `execute()` 才会有耗时数字。
4. **循环不等 `session.subscribe` 里的 async**：订阅回调里的 80ms 定时任务在 `+134.8ms` 才醒来，此时 `tool_execution_end` 早就发完了。

## 第六站：安全门的三种改写玩法（`07c` / `07d` / `07e`）

既然 `pi.on` 能改变行为，围绕工具调用可以组合出三种工程模式，我们也分别实跑验证过：

### 1. 直接拦截（`07c-block-result.ts`）

返回 `{ block: true, reason: "单次最多返回 1000 行..." }`。

- `prepareToolCall` 返回 `kind: "immediate"`，**跳过 `execute()`，也不跑 `tool_result` 扩展**；
- `reason` 被 `createErrorToolResult()` 原封不动塞进 `toolResult` 消息（`isError: true`）回给模型；
- 模型下一轮看到报错文字，能自己解释原因或调整参数重试。

### 2. 不拦截，原地改参数（`07d-mutate-input.ts`）

不返回 `block`，而是直接 `event.input.limit = 1000`。

- 实跑确认：`execute()` 收到的参数确实是 `{"limit": 1000}`；
- **但有一个隐藏坑**：会话记录里 `assistant` 消息保存的仍是模型最初发的 `{"limit": 9999}`，`toolResult` 里也没有 args 字段。没人告诉模型参数被悄悄改过，模型只能从返回值里猜“工具内部可能有 1000 行上限”。

### 3. 改参数 + `tool_result` 补注释（`07e-annotate-result.ts`）

如果既想静默兜底截断参数、又不想让模型产生幻觉，可以两步联动：
- `tool_call` 里改 `event.input.limit = 1000`，同时按 `event.toolCallId` 记下原始值 `9999`；
- `tool_result` 里取回原始值，返回 `{ content: [...event.content, { type: "text", text: "（系统提示：limit=9999 已被安全门改为 1000）" }] }`。

`finalizeExecutedToolCall`（`agent-loop.ts:887-897`）会用返回的新 `content` 替换结果写进会话，模型就能准确知道发生了降级。

## 第七站：五种抛错边界（实跑表）

写二次开发代码，最怕线上某个监听器抛错把整个服务打挂。我们用 `实验/m07-events/07b-subscribe-throw.ts` 把五种抛错情况逐一实跑了一遍（Node v24.11.1，Pi 1.8.0）：

| 场景 | 谁抛错 | Agent Loop | 工具 `execute` | 进程 / 调用方结果 |
|---|---|---|---|---|
| `sync` | `session.subscribe` 同步 `throw` | **本轮当场结束**：补一条 `stopReason=error` 的 assistant 消息，发 `turn_end` / `agent_end` | 未执行 | `session.prompt()` 正常返回；退出码 0 |
| `async` | `session.subscribe` 的 `async` 回调抛错 | 不受影响，照常跑完 | 正常执行 | 没人处理这个 rejected Promise → **Node 进程异常退出（退出码 1）** |
| `async-handled` | 同上，但进程登记了 `unhandledRejection` | 不受影响 | 正常执行 | 被进程处理器接住；退出码 0 |
| `ext-start-throw` | `pi.on("tool_execution_start")` 抛错 | 不受影响（`runner.emit` 的 `try/catch` 接住转 `emitError`） | 正常执行 | 静默记录错误；退出码 0 |
| `ext-call-throw` | `pi.on("tool_call")` 抛错 | 不受影响 | **未执行**（按拦截处理，报错文字回给模型，模型可能重试） | `session.prompt()` 正常返回；退出码 0 |

> **最容易踩的生产坑**：旧教程里说“async 订阅回调里的错误会被悄悄吞掉”。在 Node 24 下实跑恰恰相反——**它不会悄悄消失，而是变成未处理的 Promise Rejection，直接让你的 Node 服务进程崩溃退出**！所以给 `session.subscribe` 挂回调时，务必自己包一层 `try / catch`，尤其是异步回调。

## 第八站：落回 P07——Web 服务里的订阅与取消

把这些原理放回我们 P07 写的 HTTP + SSE 服务（`实验/p07-service/07b-http-sse.ts`），每一行代码就都有了交代：

```typescript
const unsubscribe = session.subscribe((event) => {
	if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
		sse(res, "delta", { text: event.assistantMessageEvent.delta });
	}
});

const onClose = () => {
	unsubscribe();
	void session.abort().catch(console.error);
};
res.once("close", onClose);
```

这里有三个实战细节：

1. **订阅做推流**：推 SSE 不改变 Agent 行为，走 `session.subscribe` 最合适；拿到返回的 `unsubscribe` 句柄一定要存好，在 `finally` 里释放，否则同一个长寿命 Session 上监听器会越挂越多，每次回答重复吐字。
2. **`off()` 和 `session.abort()` 是两件事**：`unsubscribe()` 只负责“不再把事件转给浏览器”，大模型仍会继续生成消耗 Token；必须同时调 `session.abort()` 才会真正中止本轮循环。
3. **Node 16+ 监听 `res.once("close")` 而非 `req.on("close")`**：POST 请求体读完就会触发 `req` 的 `close`，判断浏览器中途断开 SSE 要监听响应对象 `res`，并在正常发完 `done` 之前 `res.off("close", onClose)`，避免正常结束时误触发取消。

## 小结

最后带走这四句话：

1. **选管线只问一句**：要不要改变 Agent 行为——要改走 `pi.on`，只观察/推流走 `session.subscribe`。
2. **循环只留两个插口**：出事件走第 4 参数 `emit`，进决策走 `config.beforeToolCall` / `afterToolCall`；产品层 `_handleAgentEvent` 才把出事件分成“先等扩展、后同步通知订阅”。
3. **别误读事件和异常**：`tool_execution_start` 在 `tool_call` 拦截之前就会发；被拦后 `tool_execution_end` 照发（`isError=true`）；`session.subscribe` 里未捕获的 `async` 抛错会直接打挂 Node 进程。
4. **服务化收尾要成对**：用完 `subscribe` 必退订，客户端断开时“退订 + `session.abort()`”必须一起做。
