---
title: Pi Agent 源码：自定义工具怎样从 defineTool 跑进 Agent Loop
date: 2026-12-23
tags: [Agent 工程, Pi Agent, TypeScript, 源码阅读, Tool Calling]
description: 对着 Pi 1.8.0 实勘一次 query_data 调用：defineTool 的泛型怎样连到 execute，customTools 怎样注册并包装成 AgentTool，Agent Loop 怎样串起工具五步，以及工具异常怎样回到模型。
---

# Pi Agent 源码：自定义工具怎样从 defineTool 跑进 Agent Loop

在 P05 里，我写了一个查询销售 CSV 的工具，然后只问了一句：

```typescript
await session.prompt("华东地区一共多少销售额？");
```

模型会调用 `query_data`，终端随后打印：

```text
[开始调用工具] query_data

[工具收到的参数] {
  column: '地区',
  operator: '=',
  value: '华东',
  limit: 1000
}
```

最后得到华东地区销售额 `110000`。

这篇沿着这个已经跑通的例子，把中间发生的事拆开：工具怎样定义、怎样交给 Session、怎样变成 `AgentTool`、Agent Loop 怎样执行，以及工具出错后怎么办。

源码以本机 Pi **v1.8.0** 为准。

## 视频版

同样的内容做了一条 4 分 33 秒的源码讲解视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m05-tool-system.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留源码入口和容易混淆的细节，方便回查。

## 一句话结论

> **`defineTool` 负责把类型连起来，`customTools` 负责把工具交给 Session，包装器负责把它变成 `AgentTool`；模型返回 `toolCall` 后，Agent Loop 才执行五步管道，并把 `toolResult` 写回上下文，驱动下一圈模型调用。**

先把整条主链放在眼前：

```text
defineTool({ name, description, parameters, execute })
→ ToolDefinition
→ createAgentSession({ customTools })
→ AgentSession 保存、合并、包装、注册
→ AgentTool
→ 模型返回 toolCall
→ Agent Loop 找到 AgentTool
→ 参数预处理 → 参数校验 → beforeToolCall
→ AgentTool.execute()
→ afterToolCall
→ toolResult 写回上下文
→ 再调一次模型
```

最容易误解的是：**`AgentTool` 不会自己运行，模型也不会执行你的函数。模型只提出 `toolCall`，真正调用 `execute()` 的是 Agent Loop。**

## 第一站：你写的是一个 ToolDefinition

工具定义在 `05a-query-data.ts:55`，保留主干后是：

```typescript
const queryDataTool = defineTool({
  name: "query_data",
  label: "查询销售数据",
  description: "查询销售数据（sales.csv）。需要查销售数据时调用……",

  parameters: Type.Object({
    column: Type.String(),
    operator: Type.Union([
      /* = != > < >= <= contains */
    ]),
    value: Type.String(),
    limit: Type.Optional(Type.Number()),
  }),

  async execute(_toolCallId, params) {
    const text = querySales(
      params.column,
      params.operator,
      params.value,
      params.limit,
    );

    return {
      content: [{ type: "text", text }],
      details: {},
    };
  },
});
```

这里提供了四种信息：

| 字段 | 谁使用 | 作用 |
|---|---|---|
| `name` | 模型、Agent Loop | 模型按名字发起调用，循环按名字找工具 |
| `description` | 模型 | 判断什么时候应该调用它 |
| `parameters` | 模型、参数校验、TypeScript | 描述参数结构，并推导 `execute` 的参数类型 |
| `execute` | Agent Loop | 真正执行你的业务代码 |

`AgentTool` 此时还没有出现，你得到的只是一个 `ToolDefinition`。

## defineTool：运行时原样返回，类型阶段把参数连到 execute

完整源码在：

`packages/coding-agent/src/core/extensions/types.ts:717-721`

```typescript
export function defineTool<
  TParams extends TSchema,
  TDetails = unknown,
  TState = any
>(
  tool: ToolDefinition<TParams, TDetails, TState>,
): ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition {
  return tool as ToolDefinition<TParams, TDetails, TState> & AnyToolDefinition;
}
```

第一次看很容易被三组类型绕晕。先记住：**这些类型在编译成 JavaScript 后都会被擦除，运行时只剩 `return tool`。**

它没有注册工具，没有通知模型，也没有执行 `execute()`。同一个工具对象进，同一个工具对象出。

### 三个类型参数就在尖括号里定义

`TParams`、`TDetails`、`TState` 不是普通变量，也不是从其他文件导入的具体类型。它们是在 `defineTool` 后面的 `<...>` 里声明的类型参数。

| 类型参数 | 约束或默认值 | 负责什么 |
|---|---|---|
| `TParams` | `extends TSchema` | 参数 Schema 的类型，必须是一种 TypeBox Schema |
| `TDetails` | 默认 `unknown` | 工具结果里 `details` 的类型 |
| `TState` | 默认 `any` | 自定义渲染时使用的状态类型 |

`extends TSchema` 是类型约束，不是运行时的类继承。`TDetails` 和 `TState` 当前不展开，因为理解工具调用主链只需要抓住 `TParams`。

### ToolDefinition 内部用同一个 TParams 连接 parameters 和 execute

`types.ts:606` 的 `ToolDefinition` 也声明了一套同名类型参数。通过下面这行，`defineTool` 收到的类型被填进接口：

```typescript
tool: ToolDefinition<TParams, TDetails, TState>
```

接口内部最关键的两处是：

```typescript
parameters: TParams;

execute(
  toolCallId: string,
  params: Static<TParams>,
  // ...
): Promise<AgentToolResult<TDetails>>;
```

所以 `TParams` 并不是直接交给 `execute` 的参数值类型，中间还有一次 `Static<TParams>` 转换：

```text
你写的 parameters: Type.Object(...)
        ↓ TypeScript 推断
TParams：参数 Schema 的类型
        ↓ Static<TParams>
execute() 的 params：真正的参数值类型
```

例如：

```typescript
parameters: Type.Object({
  value: Type.String(),
  limit: Type.Optional(Type.Number()),
})
```

对应到 `execute` 中就是：

```typescript
params: {
  value: string;
  limit?: number;
}
```

这就是 `defineTool` 的核心价值：**从 `parameters` 推断 `TParams`，再通过 `Static<TParams>`，让 `execute(params)` 获得准确类型。**

返回类型里的 `& AnyToolDefinition` 是 TypeScript 交叉类型，不是运行时合并两个对象。`as` 也只是类型断言，不会转换或复制对象。

## 第二站：customTools 才是自定义工具的入口

真正把工具交给 Agent 的代码在 `05a-query-data.ts:91`：

```typescript
const { session } = await createAgentSession({
  model,
  modelRuntime,
  customTools: [queryDataTool],
  noTools: "builtin",
  sessionManager: SessionManager.inMemory(),
});
```

这里不是一个特殊的注册协议，只是一个普通的数组参数。

### SDK 转交给 AgentSession

`packages/coding-agent/src/core/sdk.ts:455-468`：

```typescript
const session = new AgentSession({
  agent,
  sessionManager,
  settingsManager,
  cwd,
  resourceLoader,
  customTools: options.customTools,
  // ...
});
```

SDK 在这里只做转交。

### 构造函数先保存，初始化工具时才包装

`packages/coding-agent/src/core/agent-session.ts:544-552`：

```typescript
constructor(config: AgentSessionConfig) {
  this.agent = config.agent;
  this.sessionManager = config.sessionManager;
  this.settingsManager = config.settingsManager;
  // ...
  this._customTools = config.customTools ?? [];
}
```

`?? []` 表示没有传自定义工具时使用空数组。

注意：**不是 `new AgentSession` 的构造函数里立刻完成包装。**构造函数先保存 `_customTools`，后续工具初始化才继续处理。

`agent-session.ts:3727-3734` 合并扩展注册工具和 SDK 自定义工具：

```typescript
const registeredTools = this._extensionRunner.getAllRegisteredTools();

const allCustomTools = [
  ...registeredTools,
  ...this._customTools.map((definition) => ({
    definition,
    sourceInfo: createSyntheticSourceInfo(
      `<sdk:${definition.name}>`,
      { source: "sdk" },
    ),
  })),
];
```

`definition` 仍然是你原来的 `queryDataTool`；`sourceInfo` 只是额外记录它来自 SDK。

随后在 `agent-session.ts:3769-3787` 包装并按名字注册：

```typescript
const wrappedExtensionTools = wrapRegisteredTools(
  allCustomTools,
  runner,
);

const toolRegistry = new Map(
  wrappedBuiltInTools.map((tool) => [tool.name, tool]),
);

for (const tool of wrappedExtensionTools as AgentTool[]) {
  toolRegistry.set(tool.name, tool);
}

this._toolRegistry = toolRegistry;
```

对你的工具来说，结果相当于：

```text
_toolRegistry["query_data"] = 包装后的 AgentTool
```

工具激活时，`agent-session.ts:1738` 还会更新 Agent 当前可执行的工具集：

```typescript
this.agent.state.tools = declared;
```

模型收到的是工具声明：`name`、`description`、`parameters` 等。**你的 `execute()` 函数不会发送给模型。**

## 第三站：wrapToolDefinition 创建新的 AgentTool

`AgentTool` 是一个 TypeScript 接口，不是类，所以包装过程没有 `new AgentTool()`。

入口在 `packages/coding-agent/src/core/extensions/wrapper.ts:17-29`：

```typescript
export function wrapRegisteredTool(
  registeredTool: RegisteredTool,
  runner: ExtensionRunner,
): AgentTool {
  return wrapToolDefinition(
    registeredTool.definition,
    (toolCallId, signal) =>
      runner.createToolContext(toolCallId, signal),
  );
}

export function wrapRegisteredTools(
  registeredTools: RegisteredTool[],
  runner: ExtensionRunner,
): AgentTool[] {
  return registeredTools.map((tool) =>
    wrapRegisteredTool(tool, runner),
  );
}
```

外层函数只是逐个处理，真正创建新对象的是：

`packages/coding-agent/src/core/tools/tool-definition-wrapper.ts:27-48`

省略泛型标注后，主干是：

```typescript
export function wrapToolDefinition(definition, ctxFactory) {
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    parameters: definition.parameters,
    outputSchema: definition.outputSchema,
    constrainedSampling: definition.constrainedSampling,
    prepareArguments: definition.prepareArguments,
    executionMode: definition.executionMode,

    execute: (toolCallId, params, signal, onUpdate, ctx) =>
      definition.execute(
        toolCallId,
        params,
        signal,
        onUpdate,
        ctx ?? ctxFactory?.(toolCallId, signal),
      ),
  };
}
```

它做了两类事情：

1. 普通字段直接复制，所以工具名仍然是 `query_data`。
2. `execute` 换成一个新的闭包，内部再调用你原来的 `definition.execute()`。

第五个参数 `ctx` 的处理是：

```text
已经传入 ctx → 直接使用
没有传入 ctx → 调用 ctxFactory(toolCallId, signal) 创建
```

包装前后，对象关系是：

```text
你的 queryDataTool（ToolDefinition）
        │ 原对象不修改
        ▼
新的 AgentTool
  name = query_data
  parameters = 原来的参数 Schema
  execute = 包装后的闭包
        │ 调用时补 ctx
        ▼
queryDataTool.execute(..., ctx)
```

所以包装器没有改写你的查询逻辑。它新建了一个符合 `AgentTool` 接口的对象，并在调用你的函数前补齐框架上下文。

## 第四站：模型返回 toolCall，Agent Loop 找到工具

执行 `session.prompt()` 后，模型可能生成：

```typescript
{
  type: "toolCall",
  name: "query_data",
  arguments: {
    column: "地区",
    operator: "=",
    value: "华东",
    limit: 1000,
  },
}
```

注意，模型生成的是**调用请求**，不是你的 `AgentTool`，也没有执行 CSV 查询。

`packages/agent/src/agent-loop.ts:725` 先按名字查找：

```typescript
const tool = tools.find((t) => t.name === toolCall.name);
```

找到的就是前面注册的包装后 `AgentTool`。找不到时返回：

```typescript
result: createErrorToolResult(
  `Tool ${toolCall.name} not found`,
),
isError: true,
```

找到以后，才进入下面的五步。

## 第五站：单个工具调用的五步管道

五步不是五个彼此独立的任务，而是三个函数依次处理同一个 `toolCall`：

| 步骤 | 做什么 | 源码位置 |
|---|---|---|
| 1. 参数预处理 | 可选的 `prepareArguments()` 修正原始参数 | `agent-loop.ts:694-706`、调用点 `735` |
| 2. 参数校验 | 检查参数是否符合 Schema | `agent-loop.ts:736` |
| 3. 前置钩子 | `beforeToolCall()` 执行前检查；扩展的 `tool_call` 事件可拦截或修改入参 | `agent-loop.ts:737-765` |
| 4. 执行工具 | 调用 `AgentTool.execute()` | `agent-loop.ts:824-860` |
| 5. 后置钩子 | `afterToolCall()` 可以修改结果 | `agent-loop.ts:862-913` |

前三步都在 `prepareToolCall()` 里，通过后返回：

```typescript
{
  kind: "prepared",
  toolCall,
  tool,
  args: validatedArgs,
}
```

真正执行的是 `agent-loop.ts:835`：

```typescript
const result = await prepared.tool.execute(
  prepared.toolCall.id,
  prepared.args as never,
  signal,
  (partialResult) => {
    // 转发工具执行中的进度
  },
);
```

调用关系因此是：

```text
agent-loop.ts:835
prepared.tool.execute(...)
        ↓
tool-definition-wrapper.ts:40
包装后的 execute(...)
        ↓
definition.execute(..., ctx)
        ↓
05a-query-data.ts:73
queryDataTool.execute(...)
        ↓
querySales() 查询 CSV
```

终端里的“工具收到的参数”，就是整条调用链抵达你业务代码的证据。

### 串行与并行的边界

多个工具调用时，`executeToolCalls()` 会根据配置和工具的 `executionMode` 选择串行或并行，见 `agent-loop.ts:518-533`。

单个工具调用内部仍然依次等待五步。并行分支里，准备阶段也先逐个 `await prepareToolCall()`；之后 `executePreparedToolCall()` 和 `finalizeExecutedToolCall()` 都在 `Promise.all` 的任务中执行，最终结果消息仍按原调用顺序生成，见 `agent-loop.ts:602-654`。

## 第六站：Agent Loop 怎样把工具结果变成下一圈模型调用

主循环在 `agent-loop.ts:172-329` 的 `runLoop()`。先折叠 steering、followUp 等分支，只看工具闭环。

每一圈先调用模型：

```typescript
const message = await streamAssistantResponse(
  currentContext,
  config,
  signal,
  emit,
  streamFunction,
);
```

然后检查有没有工具调用，`agent-loop.ts:267-286`：

```typescript
const toolCalls = message.content.filter(
  (c) => c.type === "toolCall",
);

const toolResults: ToolResultMessage[] = [];
hasMoreToolCalls = false;

if (toolCalls.length > 0) {
  const executedToolBatch = await executeToolCalls(
    currentContext,
    message,
    config,
    signal,
    emit,
  );

  toolResults.push(...executedToolBatch.messages);
  hasMoreToolCalls = !executedToolBatch.terminate;

  for (const result of toolResults) {
    currentContext.messages.push(result);
    newMessages.push(result);
  }
}
```

在串行分支里，`executeToolCallsSequential()` 就是把五步串起来的调度器，`agent-loop.ts:559-580`：

```typescript
const preparation = await prepareToolCall(
  currentContext,
  assistantMessage,
  toolCall,
  config,
  signal,
);

let finalized: FinalizedToolCallOutcome;

if (preparation.kind === "immediate") {
  finalized = {
    toolCall,
    result: preparation.result,
    isError: preparation.isError,
  };
} else {
  const executed = await executePreparedToolCall(
    preparation,
    signal,
    emitToolExecutionUpdate(toolCall, emit),
  );

  finalized = await finalizeExecutedToolCall(
    currentContext,
    assistantMessage,
    preparation,
    executed,
    config,
    signal,
  );
}

await emitToolExecutionEnd(finalized, emit);

const toolResultMessage = createToolResultMessage(finalized);
messages.push(toolResultMessage);
```

这段对应关系是：

```text
prepareToolCall()          第 1～3 步
executePreparedToolCall()  第 4 步
finalizeExecutedToolCall() 第 5 步
createToolResultMessage()  变成可放回上下文的消息
```

### 用 query_data 跑两圈

第一圈：

```text
模型返回 query_data 的 toolCall
→ 五步执行 queryDataTool
→ 查到华东 4 行销售记录
→ toolResult 写进 currentContext.messages
→ hasMoreToolCalls = true
→ 内层 while 再跑一圈
```

第二圈：

```text
模型看到用户问题、工具调用和工具结果
→ 根据记录算出 110000
→ 这次只返回文字，没有 toolCall
→ hasMoreToolCalls 保持 false
→ 没有待处理消息，循环结束
```

所以 Agent Loop 不是抽象地“不停循环”，而是：

> **模型生成工具调用 → 五步生成工具结果 → 结果写回上下文 → `hasMoreToolCalls` 触发下一圈 → 直到模型不再调用工具，或循环被其他规则终止。**

## 第七站：工具错误怎样回到模型

Pi 对普通工具错误的核心策略是：

> **尽量不直接让 Agent Loop 因一个工具异常崩掉，而是生成 `isError: true` 的工具结果，让模型看到错误并决定下一步。**

| 失败位置 | 源码处理 | 后续路线 |
|---|---|---|
| 找不到工具 | `agent-loop.ts:725` 返回 immediate 错误 | 不执行工具，不进入后置钩子 |
| 预处理、校验、前置钩子抛异常 | `prepareToolCall()` 的 `catch`，`772-778` | 转成 immediate 错误，不执行工具 |
| `beforeToolCall` 返回 `block: true` | `agent-loop.ts:754-764` | 使用 `reason` 生成错误结果，不执行工具 |
| `tool.execute()` 抛异常 | `executePreparedToolCall()` 的 `catch`，`848-856` | 转成错误结果，仍进入 `afterToolCall` |
| `afterToolCall()` 抛异常 | `finalizeExecutedToolCall()` 的 `catch`，`901-904` | 替换原结果，置 `isError: true` |

错误结果的构造函数很简单，`agent-loop.ts:915`：

```typescript
function createErrorToolResult(message: string): AgentToolResult<any> {
  return {
    content: [{ type: "text", text: message }],
    details: {},
  };
}
```

`isError` 由调用处另行设置。假设你的工具抛出：

```typescript
throw new Error("sales.csv 不存在");
```

Agent Loop 最终得到的内容就是：

```typescript
{
  role: "toolResult",
  toolCallId: finalized.toolCall.id,
  toolName: finalized.toolCall.name,
  content: [{
    type: "text",
    text: "sales.csv 不存在",
  }],
  isError: true,
}
```

它同样会被写回上下文，所以模型有机会理解错误、修正参数或换一种回答方式。

这里有个容易漏掉的区别：

```text
准备阶段失败 → immediate，不执行工具，也不跑 afterToolCall
执行阶段失败 → 生成错误结果，但仍跑 afterToolCall
后置钩子失败 → 用错误结果替换原结果
```

## 用 P06 的限额安全门对照

P06 在 `tool_call` 扩展事件里检查 `limit`。AgentSession 把这个事件接到 `beforeToolCall`，所以它发生在第三步：

```typescript
pi.on("tool_call", async (event) => {
  if (event.toolName !== "query_data") return;

  const limit = event.input?.limit;
  if (typeof limit === "number" && limit > 100) {
    return {
      block: true,
      reason: "单次最多返回 100 行，请加更精确的过滤条件后重试。",
    };
  }

  return undefined;
});
```

实测 `limit=9999` 时：

```text
出现 tool_execution_start
→ beforeToolCall 返回 block
→ immediate 错误结果
→ 没有 [execute] 工具业务代码开始执行
→ 模型收到拦截 reason
```

为什么仍然有 `tool_execution_start`？

因为串行调度在 `agent-loop.ts:552-557` 先发这个事件，之后才在 `559` 调用 `prepareToolCall()`；并行分支也是同样顺序，见 `602-610`。

所以：

> **`tool_execution_start` 表示进入工具执行流程，不保证你的业务 `execute()` 已经开始。**

## 教程印象和 1.8.0 的几个差别

| 容易形成的印象 | 本地 1.8.0 的实际情况 |
|---|---|
| `defineTool()` 会注册工具 | 运行时只是 `return tool`；注册入口是 `customTools` 或扩展的 `registerTool()` |
| `ToolDefinition` 继承 `AgentTool` | 它是独立接口，由 `wrapToolDefinition()` 显式转换 |
| `new AgentSession()` 立刻包装全部自定义工具 | 构造函数先保存 `_customTools`，后续工具初始化才包装、注册 |
| 包装器只会创建 `ctx` | 已有 `ctx` 时直接使用，没有才调用 `ctxFactory` |
| 并行时只有 `tool.execute()` 并发 | 执行和后置处理都在并发任务里；准备阶段仍逐个等待 |
| 看到 `tool_execution_start` 就说明业务函数已执行 | 该事件在工具准备之前发出，被拦截时也可能出现 |
| 工具异常会直接中断整个循环 | 普通异常会转成 `isError: true` 的 `toolResult` 回到上下文 |

## 小结

- `defineTool()` 运行时原样返回；类型阶段通过 `TParams → Static<TParams>` 连接 `parameters` 和 `execute`。
- `customTools` 是 SDK 自定义工具入口；Session 后续完成合并、包装和按名注册。
- `AgentTool` 是接口，包装器创建新对象，并用闭包给原 `execute()` 补上 `ExtensionToolContext`。
- 模型返回 `toolCall`，Agent Loop 才执行五步：预处理、校验、前置钩子、执行、后置钩子。
- 五步结果变成 `toolResult` 写回上下文，`hasMoreToolCalls` 驱动下一圈模型调用。
- 普通工具异常不会必然中断循环，而是带着 `isError: true` 回到模型。

下一站是 M06，消息系统。
