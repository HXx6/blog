---
title: Pi Agent 源码：上下文怎样防爆、裁剪与六段式压缩
date: 2026-12-31
tags: [Agent 工程, Pi Agent, TypeScript, 源码阅读, 上下文工程, 上下文压缩]
description: 对着 Pi 1.8.0 实勘长对话上下文治理全链路：工具输出 2000 行 / 50KB 双限截断、发请求前 structuredClone 隔离的 context 扩展钩子、shouldCompact 阈值与 findCutPoint 切割铁律、六段式结构化摘要与文件清单追踪，以及 CompactionEntry 落盘不删旧历史的会话树投影。
---

# Pi Agent 源码：上下文怎样防爆、裁剪与六段式压缩

做 Agent 跑长任务时，迟早会撞上一堵墙：上下文窗口满了。

工具随便 `read` 一个大日志、或者多轮改代码跑上几十个 Turn，输入 Token 就会一路飙升——轻则响应变慢、费用暴涨，重则模型直接报上下文溢出（Context Overflow）拒绝回答。

那 Pi 是怎么治这个问题的？很多人直觉以为“快满的时候总结一下旧消息就行”。但对着本机 **Pi v1.8.0** 源码走一遍，会发现它不是事后临时抱佛脚，而是**三道防线层层兜底**。

这篇文章把 M08（上下文工程）和 M09（上下文压缩）合在一起，并串上 M10（会话树投影），一次讲清一条长对话在 Pi 里怎样做到“既不爆窗口、又不丢关键事实、还不删原始记录”。

## 视频版

同样的内容做了一条 5 分 54 秒的源码讲解视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m08-m09-context-compaction.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留逐字源码与关键参数，方便接入自己的业务系统时直接查阅。

## 一句话结论

> **Pi 用三道防线治理上下文：入口先截断（单次工具输出 2000 行 / 50KB 双限），发请求前可临时改造（`transformContext` → `context` 事件，先深拷贝再改、绝不污染历史），撞阈值或溢出时再触发六段式压缩——把旧历史总结成 `CompactionEntry` 追加到会话树末尾，原始文件一行不删，下次 `buildSessionContext` 自动跳过旧消息、只把最新摘要和保留段拼给模型。**

先看三道防线的协作全景：

```text
工具执行产出大文本
  │
  ▼  【第一道防线：入口防洪】 packages/coding-agent/src/core/tools/truncate.ts
  │  truncateHead（read 留头）/ truncateTail（bash 留尾）
  │  双独立上限：2000 行 或 50KB，谁先撞线谁截断
  │
  ▼  写入会话树（JSONL 只追加，不删除）
  │
  ▼  【第三道防线：长对话压缩】 compaction.ts + session-manager.ts
  │  撞阈值 (contextTokens > contextWindow - 16384) 或溢出时：
  │  找切割点（保最近 20000 token、不拆散 toolCall/toolResult）
  │  → 六段式摘要 + 硬拼 <read-files>/<modified-files>
  │  → 追加 CompactionEntry，下次 buildContextEntries() 投影跳过旧消息
  │
  ▼  每次调用模型之前
  │  【第二道防线：请求前微调】 sdk.ts:428 → runner.ts:1318 emitContext()
  │  structuredClone 深拷贝 → 触发 context / context_with_system 扩展
  │  裁剪/注入（如 RAG 检索结果、用户档案），只影响本次请求
  │
  ▼  convertToLlm() → Provider → 发给模型
```

## 第一道防线：入口先截断——2000 行 / 50KB 双限

如果一次工具调用就把几万行构建日志塞进上下文，后面压缩再聪明也救不回来。Pi 的做法是在工具返回结果时就地截断。

核心实现在 `packages/coding-agent/src/core/tools/truncate.ts:11-13`：

```typescript
export const DEFAULT_MAX_LINES = 2000;
export const DEFAULT_MAX_BYTES = 50 * 1024; // 50KB
export const GREP_MAX_LINE_LENGTH = 500; // Max chars per grep match line
```

两个上限（行数与字节数）**独立生效，谁先撞线谁说了算**——这样既防住了“行数很多但每行很短”，也防住了“只有一行但是一整坨压缩后的 JSON/JS”。

针对不同工具的语义，源码提供了两个方向截断函数：

### 1. `truncateHead`：留头（`truncate.ts:81-162`）

适合 `read` 读文件——看代码通常从文件开头看起。
- 逐行累加，**绝不返回半行**；
- 如果第一行本身就超过 50KB，直接返回空字符串并标记 `firstLineExceedsLimit: true`，让调用方提示模型换方式（如 `bash` 切片）读取。

### 2. `truncateTail`：留尾（`truncate.ts:170-256`）

适合 `bash` 命令输出——跑编译、跑测试时，真正的报错堆栈和最终结果都在最后。
- 从最后一行倒着往回攒，直到撞 2000 行或 50KB；
- 若最后一行本身就超 50KB，调用 `truncateStringToBytesFromEnd()`（`truncate.ts:262-276`）从尾部截取字节，并沿着 `(buf[start] & 0xc0) === 0x80` 跳到合法的 UTF-8 字符起点，**防止把中文等多字节字符从中间劈成乱码**。

## 第二道防线：每次请求前临时改造——`context` 事件

有些东西不需要写进持久化历史，只想在“发给模型之前”临时改一下：比如去掉过期的调试消息，或者把当前轮次的知识库检索结果、用户档案动态塞进上下文。

这就是 M06 提过的 `transformContext`。在 `packages/coding-agent/src/core/sdk.ts:428-432`，Session 把它接到了扩展系统：

```typescript
transformContext: async (messages) => {
	const runner = extensionRunnerRef.current;
	if (!runner) return messages;
	return runner.emitContext(messages);
},
```

看 `runner.emitContext` 的核心实现（`packages/coding-agent/src/core/extensions/runner.ts:1318-1360`，略去 catch 细节）：

```typescript
async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
	const ctx = this.createContext();
	let currentMessages = structuredClone(messages);

	for (const { ext, handlers } of snapshotEventHandlers(this.extensions, "context")) {
		for (const handler of handlers) {
			const visibleMessages = currentMessages.filter((message) => message.role !== "system");
			const visibleSnapshot = visibleMessages.slice();
			const event: ContextEvent = { type: "context", messages: visibleMessages };
			const handlerResult = (await handler(event, ctx)) as ContextEventResult | undefined;

			const returned =
				handlerResult?.messages ??
				(sameMessages(visibleMessages, visibleSnapshot) ? undefined : visibleMessages);
			if (!returned) continue;
			currentMessages = restoreSystemMessages(currentMessages, visibleSnapshot, returned);
		}
	}

	for (const { ext, handlers } of snapshotEventHandlers(this.extensions, "context_with_system")) {
		// ... 暴露包含开头 system 消息的完整列表，若开头 system 被误删会 emitError 告警
	}
```

这里有三个非常细致的工程设计：

1. **一上来先 `structuredClone(messages)` 深拷贝**：扩展可以放心原地修改或返回新数组，**绝不会污染 `agent.state.messages` 和持久化会话**。
2. **默认 `context` 事件先把 `system` 消息藏起来**：1.8.0 把系统提示词和工具声明折在开头的 `SystemMessage` 里，普通扩展一不小心把列表切片或过滤容易把开头 `system` 搞丢，所以 Pi 先滤掉它，等扩展改完再调用 `restoreSystemMessages` 还原。
3. **真要动系统消息也有逃生口**：紧接着派发的 `context_with_system` 能看到完整数组，如果误删了第 0 条 `system` 消息，Pi 会触发 `emitError` 报警提醒。

## 第三道防线：六段式上下文压缩

对话持续变长后，光靠截断单次输出和临时微调就不够了，必须把早期历史压缩成一份高密度检查点摘要。

整个压缩链路分成五步：**触发判断 → 找切割点 → 生成六段式摘要 → 落盘追加 → 投影跳过**。

### 第一步：什么时候触发？Token 怎么算？

默认配置定义在 `packages/coding-agent/src/core/compaction/compaction.ts:126-130`：

```typescript
export const DEFAULT_COMPACTION_SETTINGS: CompactionSettings = {
	enabled: true,
	reserveTokens: 16384,
	keepRecentTokens: 20000,
};
```

触发条件只有一行（`compaction.ts:267-270`）：

```typescript
export function shouldCompact(contextTokens: number, contextWindow: number, settings: CompactionSettings): boolean {
	if (!settings.enabled) return false;
	return contextTokens > contextWindow - settings.reserveTokens;
}
```

- `reserveTokens`（默认 16384）：预留给模型下一轮思考和回复的安全余量。一旦当前上下文估算量超过 `contextWindow - reserveTokens`，就触发阈值压缩。
- `contextTokens` 怎么来的（`compaction.ts:138-219`）：优先取最近一条有效 `assistant` 消息里厂商返回的真实 `usage`（`usage.totalTokens || input + output + cacheRead + cacheWrite`）；它之后新增的消息用 `estimateTokens`（`compaction.ts:298-347`）按 **`Math.ceil(chars / 4)`** 保守估算。其中：
  - 每张图片按 `ESTIMATED_IMAGE_CHARS = 4800`（约 1200 token）折算；
  - 带 `!!` 前缀、`excludeFromContext: true` 的 `bashExecution` 直接计为 `0`（因为本来就不会发给模型）。

在 `AgentSession._checkCompaction()`（`agent-session.ts:3153-3303`）里，自动压缩分成三种情形：

| 自动触发情形 | 发生了什么 | 压完后是否重试 |
|---|---|---|
| ① 溢出可重试（`overflow` + `willRetry=true`） | 模型报上下文溢出错误，或因窗口受限导致可恢复的 `length` 截断 | 删除失败的最后一次尝试 → 压缩 → `agent.continue()` 重试一次（用 `_overflowRecoveryAttempted` 防死循环） |
| ② 溢出但已完成（`overflow` + `willRetry=false`） | 模型这轮正常答完了（`stop`），但用量已经撞到窗口上限 | 压缩，不重试 |
| ③ 撞阈值（`threshold`） | 用量超过 `contextWindow - reserveTokens` | 压缩，不重试 |

除此之外，随时可以手动调用 `session.compact(customInstructions)` 主动压缩。

### 第二步：找切割点——绝不拆散 `toolCall` 和 `toolResult`

触发压缩后，不是把所有历史全压没，而是保留最近约 `keepRecentTokens`（默认 20000）的原文，只压缩更早的部分。

切割逻辑在 `findCutPoint` / `findProjectedCutPoint`（`compaction.ts:349-473, 790-858`）：从最新消息倒着往回累加估算 Token，直到达到 `keepRecentTokens`。

但切割点不能随便挑，源码里有一条铁律（`compaction.ts:349-362`）：

```typescript
function isCutPointMessage(message: AgentMessage): boolean {
	switch (message.role) {
		case "user":
		case "assistant":
		case "bashExecution":
		case "custom":
		case "branchSummary":
		case "compactionSummary":
			return true;
		case "toolResult":
			return false;
	}
	return false;
}
```

- **绝不能切在 `toolResult` 上**：各家大模型 API 都要求每条 `toolResult` 前面必须有对应的 `assistant`（带 `toolCall`）。如果把 `toolCall` 压进了摘要、把 `toolResult` 留在了保留区，下一次请求直接报 400 参数错误。
- **允许切在 `assistant` 上（处理超长 Turn）**：如果某一轮工具循环特别长，单轮就超过 20000 token，切在 `assistant` 上会把这一轮劈成两半（`isSplitTurn = true`）。此时 `prepareCompaction`（`compaction.ts:897-904`）会把该 Turn 的前半段单独放进 `turnPrefixMessages`，压缩时除了总结更早的历史，还会专门给这段前半程生成一份 `Turn Context (split turn)` 摘要拼在后面，确保模型接得上正在做的事。

### 第三步：六段式结构化摘要 + 确定性文件清单

决定好哪些消息要压缩后，`compact()`（`compaction.ts:955-1052`）调用模型按固定模板生成检查点摘要（`SUMMARIZATION_PROMPT`，`compaction.ts:479-515`）：

1. **`## Goal`**：用户在完成什么目标；
2. **`## Constraints & Preferences`**：明确提过的约束、偏好和要求；
3. **`## Progress`**：严格分成 `### Done`、`### In Progress`、`### Blocked` 三段；
4. **`## Key Decisions`**：做过的关键决定和简短理由；
5. **`## Next Steps`**：按顺序列出接下来要做什么；
6. **`## Critical Context`**：必须保留的精确文件路径、函数名、报错信息。

这里还有两个特别实用的细节：

- **多轮压缩走增量更新，不从零重写**：如果会话之前已经压缩过一次，`prepareCompaction` 会把上一次的 `previousSummary` 传进来，提示词自动切到 `UPDATE_SUMMARIZATION_INSTRUCTIONS`（`compaction.ts:517-535`）——保留旧摘要里的目标和决策，把新完成的事从 `In Progress` 移到 `Done`，避免连压三四次后早期目标被洗白。
- **文件清单靠代码硬追踪，不赌模型记性**：`extractFileOpsFromMessage` 和 `formatFileOperations`（`compaction/utils.ts:30-87`）会用确定性代码扫描所有被压缩消息里的 `read` / `write` / `edit` 工具调用（并合并上一次压缩记下的文件），最后直接把 `<read-files>` 和 `<modified-files>` XML 块拼到摘要末尾。就算模型漏写了某个文件路径，代码兜底也不会丢。

另外，在真正调模型总结之前，`AgentSession` 会发出 **`session_before_compact`** 扩展事件（`agent-session.ts:3342-3361`）——你的业务扩展可以返回 `{ cancel: true }` 阻止压缩，或者返回自己的 `{ compaction }` 接管总结逻辑（比如换一个便宜的小模型来做摘要）。落盘之后再发出 **`session_compact`** 通知。

### 第四步：落盘不删旧历史，只追加一个 `CompactionEntry`

压缩结果拿到后，`agent-session.ts:3395` 只做了一件事：

```typescript
this.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromExtension, usage);
```

注意：**JSONL 会话文件里，任何一条旧消息都不会被删除或覆盖！**

Pi 只是在当前分支的叶子后面，追加了一条 `type: "compaction"` 的新节点，里面记录着 `summary` 和 `firstKeptEntryId`（从哪一条旧节点开始保留原文）。

### 第五步：下次发给模型时，会话树投影自动“跳过”旧消息

既然文件里旧消息还在，下次调模型怎么做到不把旧消息再发一遍？答案在 `packages/coding-agent/src/core/session-manager.ts:477-516` 的 `buildContextEntries()`：

```typescript
export function buildContextEntries(
	entries: SessionEntry[],
	leafId?: string | null,
	byId?: Map<string, SessionEntry>,
): SessionEntry[] {
	const path = buildSessionPath(entries, leafId, byId);
	let compaction: CompactionEntry | null = null;

	for (const entry of path) {
		if (entry.type === "compaction") {
			compaction = entry;
		}
	}

	if (!compaction) {
		return path;
	}

	const compactionIdx = path.findIndex((entry) => entry.id === compaction.id);
	if (compactionIdx < 0) {
		return path;
	}

	const contextEntries: SessionEntry[] = [compaction];
	let foundFirstKept = false;
	for (let i = 0; i < compactionIdx; i++) {
		const entry = path[i];
		if (entry.id === compaction.firstKeptEntryId) {
			foundFirstKept = true;
		}
		if (foundFirstKept && !(entry.type === "message" && entry.message.role === "system")) {
			contextEntries.push(entry);
		}
	}
	for (let i = compactionIdx + 1; i < path.length; i++) {
		contextEntries.push(path[i]);
	}
	return contextEntries;
}
```

把这段代码画成一条时间线，瞬间一目了然：

```text
磁盘里的完整分支路径（一行没删）：
[E1 .. E8 旧消息] → [E9(firstKeptEntryId) .. E12 近期原文] → [C1 CompactionEntry] → [E13 .. 新消息]

buildContextEntries() 投影给模型的顺序：
[C1 压缩摘要] → [E9 .. E12 近期原文] → [E13 .. 新消息]
（E1 .. E8 被跳过；如果保留区间里还有更早的旧 compaction，buildSessionProjection 也会把它的输出置空）
```

最后一步就顺理成章接回了 M06：`buildSessionContext()` 把 `CompactionEntry` 变成 `role: "compactionSummary"` 的 `AgentMessage`，进到 `convertToLlm()`（`packages/coding-agent/src/core/messages.ts:183-190`）时，套上一段说明前缀翻成标准 `user` 消息，跟着近期原文一起发给模型。

## 对自己做 Agent 平台的启示

把这三道防线落到自己的垂直 Agent 平台（比如户外出行记录助手）里，刚好对应三个直接能复用的挂点：

1. **自定义工具返回值守住上限**：查库或拉外部接口的工具，复用 `truncateHead` / `truncateTail` 的双限思路，不让单次脏数据冲垮上下文。
2. **用 `pi.on("context")` 做每轮动态注入**：把用户档案（Profile）或知识库检索片段在发请求前注入副本里，既不用把冗长的检索原文永久存进会话，也不会污染历史。
3. **长对话放心交给 `compaction` + `session_before_compact`**：利用默认六段式摘要和只追加不删除的会话树，保留完整审计记录；如果希望压缩更省钱，在 `session_before_compact` 里换低成本模型生成摘要即可。

## 小结

最后带走这四句话：

1. **入口先防洪**：`truncateHead` / `truncateTail` 用 2000 行和 50KB 双独立上限卡住单次工具输出，谁先撞线谁截断。
2. **请求前可改不脏历史**：`emitContext` 先 `structuredClone` 深拷贝，再依次跑 `context`（自动保护 `system`）和 `context_with_system`。
3. **压缩守住两条底线**：按 `contextWindow - reserveTokens` 触发，保留最近 `keepRecentTokens` 原文；**绝不切在 `toolResult` 上**，并用固定六段模板 + 代码硬拼文件清单兜底。
4. **落盘只追加、投影才跳过**：旧消息永远留在 JSONL 会话树里，`buildContextEntries` 每次只把“最新 `CompactionEntry` + `firstKeptEntryId` 之后的原文 + 后续新消息”拼给模型。
