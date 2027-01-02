---
title: 把 Pi Agent 封装成 Web 服务：会话树恢复、SSE 推流与中途打断
date: 2027-01-02
tags: [Agent 工程, Pi Agent, TypeScript, 会话管理, SSE, Node.js, 服务化]
description: 对着 Pi 1.8.0 的 SessionManager 源码与 158 行原生 HTTP+SSE 服务实测，讲透 JSONL 会话树的结构与路径回溯、SessionManager.open 重启续聊、SSE 的两种结束、浏览器 fetch 流式拆帧、Node 24 断连中止与同会话并发保护。
---

# 把 Pi Agent 封装成 Web 服务：会话树恢复、SSE 推流与中途打断

前面几篇我们把 Pi Agent 的内部零件逐个拆了一遍：双环 `AgentLoop`、模型调用链、工具五步管道、消息三道翻译、事件两条管线，以及上下文的三道防线与六段式压缩。

但之前跑的实验脚本几乎都是同一个模式：**启动 Node 脚本 → `session.prompt()` → 终端打印 → 进程退出**。进程一退，内存和句柄由操作系统兜底全清了。

一旦要把 Agent 变成像 ChatGPT 一样能在浏览器里连续聊天、刷新不丢记忆、生成到一半能点“停止”的 **Web 服务**，马上就会撞上四个工程问题：

1. **会话存在哪、怎么恢复？** 服务重启之后，第二次 HTTP 请求怎么找回第一次的上下文？
2. **字怎么一片片推给浏览器？** 模型还没答完，前端怎样实时渲染，什么才算一次响应真正结束？
3. **用户点“停止”或直接关网页怎么办？** 后端怎么感知连接断开，并让大模型立刻停手不烧 Token？
4. **同一个会话连点两次发送怎么办？** 长驻进程里怎么防并发冲突、怎么把监听器句柄销账干净？

这篇把 **M10（会话管理源码）** 和 **P07（HTTP + SSE 服务封装实战）** 合在一起，对着本机 **Pi v1.8.0** 源码和我们实测跑通的 158 行服务端代码，把 Agent 上线的最后一公里走完。

## 视频版

同样的内容做了一条 6 分 11 秒的源码与实战讲解视频，不想看字可以先看这条：

<video src="/videos/pi-agent/pi-m10-p07-session-service.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文保留完整 JSONL 样本、核心代码与实测踩坑记录，自己写 Agent 后端接口时可以直接对照。

## 一句话结论

> **把 Pi Agent 封装成多轮 Web 服务，本质是把 M10 的会话树和 M07 的事件订阅装进一次 HTTP 请求生命周期：磁盘上靠只追加的 JSONL 会话树存状态（新建用 `SessionManager.create`，续聊必须用 `SessionManager.open`），请求内靠 `session.subscribe` 把 `text_delta` 翻译成 SSE 帧推给浏览器，收尾时守住三条底线——发完 `event: done` 必调 `res.end()`、连接提前关闭必调 `unsubscribe() + session.abort()`、同会话用 `busy` 集合挡住并发请求。**

先看单次脚本与常驻 Web 服务的全链路对比：

```text
浏览器（fetch POST /chat，带 message + sessionId，配 AbortController）
   │
   ▼
Node.js 常驻 HTTP 服务（07b-http-sse.ts）
   ├── 1. 并发锁检查：busy.has(sessionId) → 409 Conflict
   ├── 2. 创建或恢复会话（M10）：
   │      无 sessionId → SessionManager.create(cwd, SESSION_DIR)
   │      有 sessionId → 找 _<sessionId>.jsonl → SessionManager.open(file, SESSION_DIR)
   ├── 3. 打开 SSE 通道：writeHead(200, "text/event-stream") + flushHeaders()
   ├── 4. 挂断连监听：res.once("close", () => { unsubscribe(); session.abort(); })
   ├── 5. 挂事件订阅（M07）：session.subscribe() 拦截 text_delta → res.write("event: delta...")
   ├── 6. 触发本轮循环（M03）：await session.prompt(message)
   ├── 7. 发送业务结束帧：sse(res, "done", { sessionId })
   └── 8. finally 五步销账：res.off("close") → unsubscribe() → busy.delete() → res.end() → session.dispose()
```

## 第一站：M10 会话文件到底长什么样？

先看持久化底座。我们在 `实验/m10-session/10a-save-restore.ts` 里做了一个最小实验：新建会话 → 告诉模型暗号「蓝色灯塔」→ `session.dispose()` → 重新打开文件问“暗号是什么”。

跑完两轮问答后，磁盘上生成的 `.jsonl` 文件一共 **8 行**（文件名形如 `2026-12-29T14-19-51-485Z_01a2c22b-....jsonl`），每一行是一个独立 JSON 对象：

```text
第 1 行  {"type":"session","version":3,"id":"01a2c22b-...","cwd":"D:\\AAA_SELF_IDEA\\pi-learning"}
第 2 行  {"type":"model_change","id":"de497dcd","parentId":null,"provider":"zai-coding-cn","modelId":"glm-5.4"}
第 3 行  {"type":"thinking_level_change","id":"e197ca9b","parentId":"de497dcd","thinkingLevel":"high"}
第 4 行  {"type":"message","id":"baa2c9c4","parentId":"e197ca9b","message":{"role":"system", ...}}
第 5 行  {"type":"message","id":"c6a98f15","parentId":"baa2c9c4","message":{"role":"user","content":[{"type":"text","text":"记住这个暗号..."}]}}
第 6 行  {"type":"message","id":"b978817e","parentId":"c6a98f15","message":{"role":"assistant","content":[...,"记住了"],"stopReason":"stop"}}
第 7 行  {"type":"message","id":"46eb8e4b","parentId":"b978817e","message":{"role":"user","content":[{"type":"text","text":"暗号是什么？..."}]}}
第 8 行  {"type":"message","id":"33f09366","parentId":"46eb8e4b","message":{"role":"assistant","content":[...,"蓝色灯塔"],"stopReason":"stop"}}
```

对着这份真实文件，立刻能看清三个设计：

1. **第 1 行是 `SessionHeader`（无 `id`/`parentId`），从第 2 行起全是树节点**：定义在 `packages/coding-agent/src/core/session-manager.ts:43-62`，当前 `CURRENT_SESSION_VERSION = 3`。
2. **文件里存的不只是聊天消息**：模型切换（`model_change`）、思考强度（`thinking_level_change`）、扩展自定义状态（`custom`）、上下文压缩（`compaction`）全都在同一个 JSONL 里按时间顺序往后追加（append-only）。
3. **`session.dispose()` 只销毁内存句柄，不删磁盘文件**：进程重启后重新打开这份文件，模型立刻答出了「蓝色灯塔」。

## 第二站：为什么是“树”而不是数组？发给模型的是哪一段？

看上面的第 2～8 行，每个节点都有 `id` 和 `parentId`，一路串成链。为什么不直接存一个消息数组，非要带 `parentId`？

因为真实对话经常需要 **“回到过去某一步换个问法重聊”**（分支 / Fork）。在只追加的 JSONL 里，Pi 调用 `sessionManager.branch(branchFromId)`（`session-manager.ts:1618`）时，一行旧数据都不用删，只需要把内存里的当前叶子指针挪回 `branchFromId`；下一条新消息写入时，`parentId` 指过去，树上自然就长出了一条新分支。

那恢复会话时，是把整个文件所有行都发给大模型吗？**不是。** 看 `packages/coding-agent/src/core/session-manager.ts:390-416` 的 `buildSessionPath()`：

```typescript
function buildSessionPath(
	entries: SessionEntry[],
	leafId?: string | null,
	byId?: Map<string, SessionEntry>,
): SessionEntry[] {
	const index = buildEntryIndex(entries, byId);
	let leaf: SessionEntry | undefined;
	if (leafId === null) {
		return [];
	}
	if (leafId) {
		leaf = index.get(leafId);
	}
	leaf ??= entries[entries.length - 1];
	if (!leaf) {
		return [];
	}

	const path: SessionEntry[] = [];
	let current: SessionEntry | undefined = leaf;
	while (current) {
		path.push(current);
		current = current.parentId ? index.get(current.parentId) : undefined;
	}
	path.reverse();
	return path;
}
```

这里有三条非常关键的投影规则：

1. **只发“当前叶子到根”的这一条路径**：旁支上的旧尝试不在回溯路径上，模型完全看不见。
2. **元数据节点不会变成模型消息**：`sessionEntryToContextMessages()`（`session-manager.ts:439-468`）只把 `message`、`custom_message`、`branch_summary`、`compaction` 四类节点转成 `AgentMessage`；路径上的 `model_change`、`thinking_level_change`、`custom` 全部返回空数组 `[]`（前两者只用来在 `getSessionContextSettings` 里恢复模型与思考级别配置）。
3. **遇到 `compaction` 自动跳过旧历史**：如上一篇所讲，`buildContextEntries()` 只保留最新 `CompactionEntry` 及其 `firstKeptEntryId` 之后的节点。

## 第三站：续聊第一坑——`SessionManager.create({ id })` 不会恢复会话！

开始写 Web 服务的 `POST /chat` 时，最容易踩的第一个坑就在 `SessionManager` 的工厂方法上。

看到类型签名 `SessionManager.create(cwd, sessionDir, options?: NewSessionOptions)` 里的 `options` 支持传 `{ id }`，很多人会下意识写成：前端传了 `sessionId`，我就调 `SessionManager.create(cwd, dir, { id: sessionId })`。

翻开 `packages/coding-agent/src/core/session-manager.ts:1794-1827` 一看就会发现大错特错：

```typescript
static create(cwd: string, sessionDir?: string, options?: NewSessionOptions): SessionManager {
	return new SessionManager(cwd, sessionDir, undefined, true, options);
}

static open(path: string, sessionDir?: string, cwdOverride?: string): SessionManager {
	const resolvedPath = resolvePath(path);
	// ... 读取已有文件 Header 与全部历史节点
	return new SessionManager(cwd, sessionDir, resolvedPath, true, undefined, preloadedFileEntries);
}
```

- **`create()` 的第 3 个参数 `sessionFile` 传的是 `undefined`**——哪怕你给它传了已有的 `id`，它也只会用这个 `id` **新建一个空会话**，之前聊过的暗号全没了！
- **恢复已有会话必须用 `SessionManager.open(filePath, SESSION_DIR)`**。

所以在我们的服务端 `实验/p07-service/07b-http-sse.ts:115-119` 里，正确的分支写法是：

```typescript
const file = sessionId && files().find(name => name.endsWith(`_${sessionId}.jsonl`));
if (sessionId && !file) return fail(404, "会话不存在，请新建对话");
const manager = file
	? SessionManager.open(join(SESSION_DIR, file), SESSION_DIR)
	: SessionManager.create(process.cwd(), SESSION_DIR);
id = manager.getSessionId();
```

- 没带 `sessionId` → `create()` 新建文件，并在回答结束的 `done` 事件里把新 `id` 告诉前端；
- 带了 `sessionId` → 在服务端目录里定位 `_${sessionId}.jsonl` 并用 `open()` 加载历史；如果文件不存在，明确返回 `404`，绝不悄悄建空会话骗过调用方。

> **工程补充：如果想把会话存进 MySQL / PostgreSQL 怎么办？**
> 1.8.0 的 `SessionManager` **没有**预留自定义数据库 Adapter 接口。自己做多用户平台时有两条干净路线：
> 1. **内存装填路线**：利用 `SessionManager.inMemory(cwd, options, entries)`（`session-manager.ts:1841`），请求进来时从数据库读出该会话的 `FileEntry[]` 数组喂给内存管理器，本轮结束后把新增的 `getEntries()` 落库；
> 2. **本地文件缓存路线**：热会话保留在容器卷 JSONL 里用 `open()` 直接读写，同时异步同步到数据库做归档与跨实例迁移。

## 第四站：SSE 推流与极易漏掉的“两种结束”

有了 `SessionManager`，下一步是把模型吐出的字实时推给浏览器。这里不需要上双工的 WebSocket——聊天生成是典型的 **“客户端发一次问题，服务端单向持续推字”**，用基于普通 HTTP 的 **SSE（Server-Sent Events）** 最简单稳妥。

在 `07b-http-sse.ts:67-69, 124-145` 里，核心推流代码不到 25 行：

```typescript
function sse(res: ServerResponse, event: string, data: unknown) {
	if (!res.destroyed && !res.writableEnded) {
		res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
	}
}

// 打开 SSE 响应头并立即刷新给客户端
res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
res.flushHeaders();

let failure = "";
unsubscribe = session.subscribe(event => {
	if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
		sse(res, "delta", { text: event.assistantMessageEvent.delta });
	} else if (event.type === "message_end" && event.message.role === "assistant") {
		const { stopReason, errorMessage } = event.message;
		failure = stopReason === "error" || stopReason === "aborted" ? errorMessage || stopReason : "";
	} else if (event.type === "tool_execution_start") {
		sse(res, "tool_start", { toolName: event.toolName });
	} else if (event.type === "tool_execution_end") {
		sse(res, "tool_end", { toolName: event.toolName, isError: event.isError });
	}
});

await session.prompt(message);
if (failure) sse(res, "error", { message: failure });
else sse(res, "done", { sessionId: id });
```

每条 SSE 帧格式固定为 `event: 名字\ndata: JSON字符串\n\n`（以**双换行 `\n\n`** 作为帧分隔符）。

### 实测踩坑：为什么收到了 `event: done`，`curl` 和前端却还在死等？

第一次写完跑 `curl` 时，终端明明已经打印出了 `event: done`，但命令就是不退出，一直卡在那里。

原因在于 **服务化里有“两种结束”**：

1. **业务层结束（`event: done`）**：这只是我们和前端约定的一段普通文本，用来把 `sessionId` 捎给浏览器；Node 的 HTTP 响应流对它毫无感知，连接依然敞开着。
2. **传输层结束（`res.end()`）**：服务端必须在 `finally` 里显式调用 **`res.end()`**，向底层 TCP/HTTP 流写入结束块，客户端的 `reader.read()` 才会读到 `{ done: true }` 并退出循环。

少写 `res.end()`，每一个聊天请求都会变成永不关闭的僵尸连接。

## 第五站：前端 20 行代码接住 POST + SSE 流

为什么前端不用浏览器自带的 `new EventSource('/chat')`？因为标准 `EventSource` **只支持 `GET` 请求**，没法优雅地发 JSON 请求体、带自定义鉴权头，也没法直接绑 `AbortController`。

现代前端接 Agent 流式接口的标准写法，是用 `fetch` 发 `POST`，再把 `res.body` 接进 `TextDecoderStream` 按双换行拆帧（摘自 `实验/p07-service/index.html:58-76`）：

```javascript
const res = await fetch('/chat', {
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify({ message, sessionId: id }),
	signal: controller.signal,
});
const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
let buffer = '';
while (true) {
	const part = await reader.read();
	if (part.done) break;
	buffer += part.value;
	const frames = buffer.split('\n\n');
	buffer = frames.pop(); // 最后一段可能还没收齐双换行，留到下次拼
	for (const frame of frames) {
		const [event, data] = frame.split('\n');
		const payload = JSON.parse(data.slice(6)); // 去掉 "data: "
		if (event === 'event: delta') reply.appendData(payload.text);
		if (event === 'event: done') { id = payload.sessionId; localStorage.setItem(storageKey, id); }
	}
}
```

注意两处细节：
- **`TextDecoderStream` 流式解码 UTF-8**：一个中文字符占 3 个字节，TCP 分包可能刚好把 3 个字节劈在两个 chunk 里，流式解码器会自动缓存半个字符，不会出现乱码问号。
- **`buffer = frames.pop()` 粘包/半包处理**：一次 `read()` 可能只收到半条 SSE 帧，也可能一口气收到三条帧；按 `\n\n` 切开后，数组最后一项一定是空串（刚好收齐）或未收完的半截帧，放回 `buffer` 等下一片拼上即可。

## 第六站：中途停止与 Node 24 的 `close` 事件陷阱

用户在前端点击「停止 ■」按钮时，前端执行 `controller.abort()` 主动掐断 HTTP 连接。后端怎样第一时间停掉大模型？

很多 Express 老教程（包括早期教材示例）会写成：

```typescript
// ❌ 在 Node 16+ / Node 24 下这是错的！
req.on("close", () => { unsubscribe(); session.abort(); });
```

在 **Node.js 16 之后（我们本机是 Node 24）**，`IncomingMessage`（`req`）的 `"close"` 事件语义改成了 **“请求体已被读完并销毁”**——也就是说，前端刚把 `{"message":"你好"}` 这个几十字节的 POST JSON 发完，后端还没开始调大模型，`req` 的 `close` 就可能触发，把刚启动的 Agent 误杀掉！

真正代表“服务端往客户端推流的这条响应通道提前断了”的，是响应对象 **`res`** 上的 `close`。而且在正常发完 `done`、准备调 `res.end()` 之前，还要先把监听器摘掉，避免正常结束也被当成用户取消：

```typescript
const onClose = () => {
	unsubscribe?.();
	void session?.abort().catch(console.error);
};

res.once("close", onClose); // 挂在 res 上！

// ... await session.prompt(message) 正常跑完后，进入 finally：
finally {
	res.off("close", onClose); // ① 先摘掉断连监听，防止后面 res.end() 误触发 abort
	unsubscribe?.();           // ② 退订事件监听
	if (id) busy.delete(id);   // ③ 释放会话并发锁
	if (!res.destroyed && !res.writableEnded) res.end(); // ④ 关闭 HTTP 响应流
	session?.dispose();        // ⑤ 销毁本次内存 Session 实例
}
```

也别忘了我们在 M07 验证过的结论：**`unsubscribe()` 和 `session.abort()` 缺一不可**。`unsubscribe()` 只是不往 `res` 写数据了；`session.abort()`（`agent-session.ts:2664-2675`）才会一路调掉重试、自动压缩和底层 `this.agent.abort()`，并把已生成的半截回复以 `stopReason: "aborted"` 写进 JSONL 文件后安静停机。

## 第七站：同会话并发保护与完整实测闭环

最后一个容易在服务端炸雷的地方是并发。

翻看 `packages/agent/src/agent.ts:517-519` 的 `runWithLifecycle`：

```typescript
if (this.activeRun) {
	throw new Error("Agent is already processing.");
}
```

同一个会话如果上一轮还没生成完，用户又发来一个请求（或者同时打开了两个浏览器标签页操作同一个 `sessionId`），不仅底层不允许并发，两个进程/实例同时往同一个 `.jsonl` 文件追加节点还会把父子指针链写叉。

所以在 `07b-http-sse.ts` 里，我们维护了一个内存集合 `const busy = new Set<string>()`：

- 请求进来先查 `if (busy.has(sessionId)) return fail(409, "当前会话正在生成，请稍后重试")`；
- 拿到 `id` 后立刻 `busy.add(id)`；
- 无论正常完成、模型报错还是用户断连，都在 `finally` 里确保 `busy.delete(id)`。

用 DeepSeek V4.1 Flash 在本机 `3077` 端口实测六项核心指标全部一次性通过：

| 验证项 | 操作方式 | 实测结果 |
|---|---|---|
| 流式输出 | 发送问题观察右侧 SSE 面板 | 26 字回复拆成 14～16 条 `delta` 逐片抵达，末帧 `done` 后连接正常关闭 |
| 同会话多轮记忆 | 先点「记住暗号（绿色灯塔）」，再点「问暗号」 | 准确答出「绿色灯塔」 |
| 跨会话隔离 | 点「＋ 新会话」清空 ID，再点「问暗号」 | 生成新 JSONL 文件，回答「不知道」 |
| 服务重启恢复 | 杀掉 Node 进程重启服务，刷新网页继续点「问暗号」 | `SessionManager.open` 恢复历史，准确答出「绿色灯塔」 |
| 中途打断取消 | 点「试试长回复」，生成中途点「停止 ■」 | 事件流立即停止，`busy.size` 回到 `0`，JSONL 末尾记录 `stopReason: "aborted"` |
| 同会话并发保护 | 同一 `sessionId` 在生成期间并发发起第二次 `POST /chat` | 立即返回 `409 Conflict`，不污染正在生成的流 |

## 从单机 Demo 走向多用户平台还差哪三步？

我们的 `07b-http-sse.ts` 只有 158 行，已经是一台五脏俱全的单机 Agent 服务雏形。要把它升级成正式的多用户垂直 Agent 平台，只需要在它外面再包三层业务外壳：

1. **会话归属鉴权**：现在的 `sessionId` 只用于找文件，谁拿到 UUID 都能续聊。上多用户时必须在网关/鉴权中间件校验登录态，查库确认 `session.userId === currentUser.id`，防止越权读他人历史。
2. **历史记录回显接口**：刷新网页后，虽然服务端 `SessionManager.open` 记得上下文，但前端画面是空的；需要补一个 `GET /sessions/:id/messages` 接口，把 `session.messages` 过滤掉内部块后回传给前端重画气泡。
3. **存储与连接池**：单实例直接落盘 JSONL + 数据库归档即可；多实例无状态部署时，用数据库存节点列表，每次请求用 `SessionManager.inMemory(cwd, { id }, entries)` 在内存还原，结束时把新增节点写回数据库。

## 小结

最后带走这四句话：

1. **会话是树不是数组**：JSONL 只追加不删除，`buildSessionPath` 只取当前叶子到根的一条路径，元数据节点不发给模型。
2. **新建用 `create`，续聊必用 `open`**：`SessionManager.create({ id })` 只会建空会话，恢复历史必须定位原文件调 `SessionManager.open()`。
3. **分清两种结束与正确断连对象**：发完 `event: done` 还要在 `finally` 调 `res.end()`；Node 16+ 监听客户端断开要挂 `res.once("close")` 而非 `req.on("close")`，且正常结束前先 `res.off`。
4. **收尾五步一处不落**：摘 `close` 监听 → `unsubscribe()` 退订 → `busy.delete()` 解锁 → `res.end()` 关流 → `session.dispose()` 销账。
