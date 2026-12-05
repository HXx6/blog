---
title: Pi Agent SDK 第一步：Session = Agent + Runtime
date: 2026-12-05
tags: [Agent 工程, Pi Agent, TypeScript, SDK, 源码阅读]
description: 跑通 Pi Agent SDK 的第一个程序后，对照 1.8.0 源码说明 Session、Agent、Runtime 三者的关系，四个管理器各管什么，以及模型是怎么一步步用上工具的。附一条真实的事件轨迹和两个踩坑记录。
---

# Pi Agent SDK 第一步：Session = Agent + Runtime

最近在学 Pi Agent，一个用 TypeScript 写的开源 Agent 框架。学完实战篇第一、二章，把第一个程序跑通之后，最大的收获是把三个词分清楚了：Session、Agent、Runtime。

这篇文章记录我的理解，所有结论都在本机 Pi 1.8.0 的安装包里对着源码核实过。教程写于 0.83.0，个别地方和新版有出入，文中会单独标出来。

## 先跑起来的程序

```typescript
import { createAgentSession, ModelRuntime } from "@earendil-works/pi-coding-agent";

const modelRuntime = await ModelRuntime.create();
const available = await modelRuntime.getAvailable();
const model = available.find((m) => m.provider === "zai-coding-cn");

const { session } = await createAgentSession({ model, modelRuntime });

try {
  session.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      process.stdout.write(event.assistantMessageEvent.delta);
    }
  });
  await session.prompt("当前文件夹下面有什么东西?");
} finally {
  session.dispose();
}
```

二十来行，就能得到一个会自己读文件、回答问题的 Agent。但它里面发生了什么，这段代码一个字都没提。

## 视频版

同样的内容我做了一条两分多钟的讲解视频，不想看字可以直接看这个：

<video src="/videos/pi-agent/pi-p02-session-agent-runtime.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文是文字版，细节比视频多一些。

## 一句话结论

> **Session = Agent + Runtime。Agent 是只会转圈的循环，Runtime 是开工前配好的后台支持，Session 把两者装在一起，再给你一个对话入口。**

打个比方，把一个 Agent 服务想成打电话求助时接线的客服：

| 概念 | 比喻 | 实际是什么 |
|---|---|---|
| Agent | 客服本人 | `pi-agent-core` 里的 `Agent` 类，一个循环 |
| 模型 | 客服的脑子 | 负责想，不负责做 |
| Runtime | 公司配的后台 | 四个管理器 |
| Tool | 查订单、改单的工具 | 内置的 read、bash、edit、write |
| Session | 你和客服的这通电话 | 一次对话的上下文和入口 |

客服本人不等于他的脑子，这一点最容易混。Agent 自己不会调模型，它只知道「调一下别人交给它的函数，就能拿到模型的回答」。

## Agent：只会转圈的发动机

源码在 `node_modules/@earendil-works/pi-agent-core/dist/agent.js`，整个文件 440 行。教程说 Pi 的内核只有几百行，主要就是指它。

从它对外的方法能看出它会的事情不多：

| 方法 | 作用 |
|---|---|
| `prompt()` | 开始转，直到结束 |
| `subscribe()` | 登记监听器 |
| `abort()` | 中途叫停 |
| `steer()` | 运行中插一句，改变方向 |
| `followUp()` | 这一轮结束后接着再问 |

创建它的时候，模型、消息、工具都要从外面交给它。拿走这些，它自己什么都干不了。

## Runtime：四个管理器

`createAgentSession` 在创建 Session 之前，先准备好四样东西。源码在 `node_modules/@earendil-works/pi-coding-agent/dist/core/sdk.js`，第 69 到 82 行：

```typescript
// 第 75 行：模型信息
const modelRuntime = options.modelRuntime ?? (await ModelRuntime.create({ authPath, modelsPath }));
// 第 76 行：设置
const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
// 第 77 行：会话
const sessionManager = options.sessionManager ?? SessionManager.create(cwd, getDefaultSessionDir(cwd, agentDir));
// 第 79 到 80 行：资源
resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
await resourceLoader.reload();
```

| 管理器 | 管什么 | 读取的位置 |
|---|---|---|
| `ModelRuntime` | 有哪些模型、能不能用 | `auth.json`、`models.json`、安装包自带的模型清单 |
| `SettingsManager` | 重试、压缩策略、默认模型 | `settings.json` |
| `SessionManager` | 对话存哪、怎么恢复 | 配置目录下的 `sessions` |
| `DefaultResourceLoader` | skill、扩展、说明文件 | 配置目录和当前目录下的 `.pi` |

这几行里反复出现 `??`，意思是「你传了就用你的，没传我就创建一个默认的」。四个管理器都可以被替换，这是 Pi 留的口子。

它们创建之后一直活着，循环每转一圈都会用到：对话变长时按设置决定要不要压缩，每产生一条消息就写进会话记录，每次请求模型前都带上系统提示词。

## Session：把两者装在一起

继续往下看 `sdk.js`，中间两百多行是在决定用哪个模型、思考强度是多少、默认打开哪些工具。最后在第 304 行创建 Session，把前面准备好的东西一次性交进去：

```typescript
const session = new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    resourceLoader,
    modelRuntime,
    initialActiveToolNames,
    ...
});
```

所以调用 `session.prompt()` 的时候，是 Session 先做准备工作，再把活交给里面的 Agent 去转。

对外的三个动作可以这样记：

| 动作 | 比喻 | 要注意的地方 |
|---|---|---|
| `subscribe()` | 戴上耳机 | 只是登记回调，不阻塞；要在发问之前做 |
| `prompt()` | 说话 | 程序停在这一行，等回答结束 |
| `dispose()` | 挂电话 | 无论如何要执行一次，所以放在 `finally` 里 |

`subscribe` 的实现只有三行，在 `agent.js` 第 160 行：把回调放进一个集合，返回一个把它移除的函数。

```typescript
subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
}
```

## 模型是怎么用上工具的

这是我这章最想搞清楚的问题。把所有事件都打印出来之后，答案就在轨迹里。我问了一句「当前文件夹下面有什么东西」，事件是这样的（重复的行已折叠）：

```
agent_start
├─ turn_start                       第 1 圈
│    message_start / message_end        系统提示词
│    message_start / message_end        我的问题
│    message_start
│      message_update × 27              模型在想、在写工具参数
│    message_end
│    tool_execution_start               开始执行工具
│    tool_execution_update × 3
│    tool_execution_end                 执行完了
│    message_start / message_end        工具结果作为一条新消息加进来
│  turn_end
├─ turn_start                       第 2 圈
│    thinking_delta …                 又想了，又用了工具
│    tool_execution_* …
│  turn_end
├─ turn_start                       第 3 圈
│    text_start / text_delta … / text_end     这次才是回答文字
│  turn_end
agent_end
```

拆开看是五步，循环往复：

1. **Pi 把工具告诉模型。** 每次请求都带上工具的名单和参数格式。打开会话文件能看到，系统提示词里有一段 `<tools>`，另外每条系统消息还带着完整的工具定义（名称、说明、参数格式）。
2. **模型决定要用工具。** 它输出的是「我要调用 read，参数是某个路径」。这是模型自己判断的，你不能命令它，只能靠工具的说明写得好不好来引导。
3. **Agent 执行工具。** 这一步和模型无关，是程序在跑。这一圈里会发出 `tool_execution_start`、`tool_execution_update`、`tool_execution_end` 三种事件。
4. **结果交回模型。** 工具的输出变成一条新消息加进对话。
5. **再问一遍模型。** 因为多了新信息，Agent 开始下一圈。模型如果又要求用工具，就重复第 2 到 5 步；如果直接给出回答，循环结束。

几个和直觉不一样的地方：

- **一轮对话不等于一次请求。** 我这个问题发了三次请求，转了三圈。圈数由模型决定。
- **思考内容和回答文字是同一条消息的两部分。** 会话文件里，回答那条消息的 `content` 是一个数组，前面是 `thinking`，后面是 `text`。所以第 1、2 圈有几十个 `message_update` 却没有一句话，那是模型在想、在写工具参数。
- **多个工具默认并行执行。** `agent.js` 第 147 行，`toolExecution` 的默认值是 `parallel`。我第 2 圈里两个 `tool_execution_start` 是连着出现的。
- **文字是一段一段到的。** 每一段是一个 `text_delta` 事件，回调把它打印出来，拼成完整的回答。一次到多少，由模型服务商决定。

## 两个踩坑

### 不要用 `available[0]` 选模型

教程的示例是取可用模型列表的第一个。在我机器上，这会选到一个连不上的模型：等了 68 秒，退出码是 0，一个字的回答都没有。

原因是 Pi 判断「可用」的标准是「能找到这一家的凭据」。我的环境变量里带着另一家的令牌，于是那一家的 16 个模型全排在前面。改成按供应商名明确指定就好了。

拿不到想要的模型时，宁可让它报错，也不要用 `?? available[0]` 兜底。

### 先订阅，再发问

`subscribe` 只是登记，事件发生在 `prompt` 里。顺序反了，回答已经结束才登记，什么都收不到。

同一个回调订阅两次，每段文字会打印两遍，因为每个监听器都会被每个事件调用一次。

## 和教程不一致的地方

我装的是 1.8.0，教程写于 0.83.0。这一章遇到的差异有三处：

| 教程的说法 | 1.8.0 的实际情况 |
|---|---|
| 核心包 4 个 | 本地装了 8 个，多出来的几个是从前三层里拆出来的零件 |
| 内置供应商的模型定义合并进来 | 多了一个 `models-store.json`，是 Pi 联网拉取的模型清单缓存；`models.json` 是另一回事，那是自己手写的，可以不存在 |
| 五步创建 Session | 骨架没变，中间多了选模型、定思考强度、配重试等两百多行 |

配置目录默认在用户主目录下的 `.pi/agent`，这个默认值写在 `config.js` 第 517 行的 `getAgentDir` 里，可以用环境变量 `PI_CODING_AGENT_DIR` 改。

## 小结

- Agent 是循环，模型是它借来的脑子，两者分开。
- Runtime 是四个管理器，创建后一直参与，不是只在启动时用一次。
- Session 把 Agent 和 Runtime 装在一起，对外给三个动作：订阅、发问、释放。
- 模型用工具是一个「告诉它有什么、它来选、程序去执行、结果再交回去」的循环，圈数由模型决定。
