---
title: Pi Agent SDK 第三步：系统提示词是怎么拼出来的
date: 2026-12-07
tags: [Agent 工程, Pi Agent, TypeScript, SDK, 源码阅读]
description: Pi Agent 发给模型的第一段话不是你写的那一句，而是五段拼出来的。这篇说明五段各来自哪里、哪些能改、怎么改，附一个不调模型的沙箱实验，逐段验证每个开关的效果，以及一个实测出来的坑：自己传 loader 必须自己 reload。
---

# Pi Agent SDK 第三步：系统提示词是怎么拼出来的

前两篇讲的是 Session 的结构，以及模型和 Key 怎么配进去。模型有了，接下来要回答：第一句话对模型说什么。

这篇的结论都对着本机 Pi 1.8.0 的源码核过，实验部分可以照着跑，全程不调模型，不花钱。

## 视频版

同样的内容我做了一条三分多钟的讲解视频，不想看字可以直接看这个：

<video src="/videos/pi-agent/pi-p04-system-prompt.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文是文字版，细节比视频多一些。

## 一句话结论

> **你写的那句人设只是系统提示词的第一段。Pi 发给模型的，是五段拼起来的一段话：人设、追加规则、项目上下文、技能描述、工作目录。每段的来源不同，能不能改也不一样。**

## 五段是哪五段

| 段 | 内容 | 从哪来 | 能不能改 |
|---|---|---|---|
| ① 基础人设 | 模型「是谁」 | 代码覆盖 > `SYSTEM.md` > SDK 兜底 | 能，`systemPromptOverride` |
| ② 追加规则 | 在人设后面加几条 | `APPEND_SYSTEM.md` | 能，`appendSystemPromptOverride` |
| ③ 项目上下文 | 项目说明 | 从当前目录向上找 `AGENTS.md` / `CLAUDE.md` | 能，`agentsFilesOverride` |
| ④ 技能描述 | 有哪些技能可用 | 技能目录下的 `SKILL.md` | 能，`noSkills: true` |
| ⑤ 工作目录 | 当前目录的路径 | SDK 无条件追加 | 没有开关 |

前三行是教程讲的内容，③ 的开关和 ④ 的开关是 1.8.0 实测出来的。

这些开关都挂在同一个对象上，就是 `DefaultResourceLoader`。P02 里提过它管「skill、扩展、说明文件」，这篇就是展开这一格。

## 先看一个实验

我在 `pi-learning/L04-prompt/sandbox/` 下搭了个沙箱，放了几份假文件，每份里带一个好认的记号：

```
sandbox/
├─ home/                        ← 当作全局配置目录（agentDir）
│   ├─ SYSTEM.md                PERSONA-GLOBAL-FILE
│   ├─ APPEND_SYSTEM.md         APPEND-GLOBAL
│   └─ AGENTS.md                CTX-GLOBAL
└─ work/projects/
    ├─ AGENTS.md                CTX-PARENT
    └─ demo/                    ← 当作项目目录（cwd）
        ├─ AGENTS.md            CTX-PROJECT-AGENTS
        └─ CLAUDE.md            CTX-PROJECT-CLAUDE
```

然后建四次会话，每次只多关一段，看提示词里还剩哪些记号：

| 记号 | A 默认 | B 换 ① | C 再清 ② | D 再清 ③④ |
|---|---|---|---|---|
| ① 文件里的全局人设 | 有 | 无 | 无 | 无 |
| ① 覆盖写的人设 | 无 | 有 | 有 | 有 |
| ② 全局追加规则 | 有 | 有 | 无 | 无 |
| ③ 全局配置目录的上下文 | 有 | 有 | 有 | 无 |
| ③ 上级目录的上下文 | 有 | 有 | 有 | 无 |
| ③ 项目目录的 `AGENTS.md` | 有 | 有 | 有 | 无 |
| ③ 项目目录的 `CLAUDE.md` | 无 | 无 | 无 | 无 |
| ③ 再往上、仓库根目录的 `AGENTS.md` | 有 | 有 | 有 | 无 |
| ⑤ 工作目录 | 有 | 有 | 有 | 有 |
| 提示词长度 | 10274 | 10271 | 10223 | 71 |

这张表能读出四件事，下面逐个说。

## ① 基础人设：三级，高的挡住低的

A 组里出现的是文件里的人设，B 组换成代码里写的。源码在 `resource-loader.js` 第 503 行：

```javascript
this.systemPrompt = this.systemPromptOverride ? this.systemPromptOverride(baseSystemPrompt) : baseSystemPrompt;
```

- 代码里传了 `systemPromptOverride`，就用它的返回值，文件不看了。
- 没传，去找 `SYSTEM.md`：先看项目目录下的 `.pi/SYSTEM.md`，再看配置目录下的。
- 都没有，用 SDK 里写死的编程助手人设。

这就是为什么平时直接运行 `pi`，得到的是一个编程助手：前两级都没给，落到了第三级。做垂直智能体要换掉的就是它。

## ② 追加规则：想保留编程助手，只加几条规矩

`APPEND_SYSTEM.md` 的内容会接在人设后面。它和 ① 是分开的，所以可以人设不动、只追加。

C 组把它清成空数组，记号就没了：

```typescript
appendSystemPromptOverride: () => [],
```

## ③ 项目上下文：会一路找到盘符根

表里 ③ 有四行是「有」，这四份文件分布在四个不同的目录。源码在 `resource-loader.js` 第 178 到 210 行，核心是一个循环：

```javascript
let currentDir = resolvedCwd;
while (true) {
    const contextFile = loadContextFileFromDir(currentDir);
    ...
    const parentDir = dirname(currentDir);
    if (parentDir === currentDir)   // 父目录等于自己：到根了
        break;
    currentDir = parentDir;
}
```

停止条件只有一个：到了盘符根目录。**它不看 git 仓库的边界。** 我的沙箱在 `pi-learning/L04-prompt/sandbox/work/projects/demo`，结果连仓库根目录 `D:\AAA_SELF_IDEA\AGENTS.md` 也收了进来，隔着五层目录。

另外两点：

- **每个目录最多收一份。** 顺序是 `AGENTS.override.md` > `AGENTS.md` > `CLAUDE.md`，所以表里项目目录的 `CLAUDE.md` 是「无」，被同目录的 `AGENTS.md` 挡住了。
- **全部拼接，不是只取最近的一份。** 外层的排前面，内层的排后面。

所以「项目上下文」这个名字有点窄，它的实际范围是「当前目录往上的所有目录」。在盘符根目录放一份，会影响这块盘上的所有项目。

教程提到项目级文件「需要项目信任」。我的实验里，SDK 会话直接把项目目录的 `AGENTS.md` 收了进来，没有看到信任检查拦住它。这一条我只观察到现象，没有去追信任检查在哪个入口生效。

## ④ 技能描述：只放摘要，正文要模型自己读

Pi 扫技能目录下的 `SKILL.md`，把每个技能的名字和描述放进提示词，正文不放。模型觉得用得上，再用 `read` 工具去读。这就是教程说「前提是有 read 工具」的原因。

技能的位置分全局和项目两类：项目目录下的 `.pi/skills`，和全局的技能目录。我顺带查清了自己机器上的一个现象：之前跑脚本时，提示词里出现了 `zzmes-expert` 这个技能，而我的配置目录下并没有 `skills` 文件夹。对照实验的结果是：

| cwd | 配置目录 | 收到的技能 |
|---|---|---|
| 真实目录 | 沙箱里的 | 全局那 20 个，含 `zzmes-expert` |
| 沙箱里的 | 真实的 | 全局那 20 个，含 `zzmes-expert` |

两组都收到了，说明它和 cwd 无关，是跟着配置目录走的。它们实际存放在用户主目录的 `.agents/skills` 下，这是各家 Agent 通用的技能目录，Pi 1.8.0 也会读。配置目录怎么推算出主目录，这一点我没有追到源码。

这个现象值得留意：全局技能会进每一个会话的提示词，包括带公司业务规则的那一个。自己做实验时，指定一个空的配置目录，提示词才是干净的。

## ⑤ 工作目录：没有开关

D 组把 ①②③④ 都处理掉了，提示词只剩 71 个字符，但 ⑤ 还在。它是 SDK 无条件追加的，我在 `DefaultResourceLoader` 的选项里没找到能关掉它的。

对多数智能体来说，让模型知道当前目录无害。如果确实不想让模型看到真实路径（比如多用户的服务，不想暴露服务器目录结构），有一个后门：扩展的 `before_agent_start` 钩子。五段拼好之后、发出去之前会经过它，处理函数返回 `{ systemPrompt }` 就替换掉本轮的内容。

有一点要注意：这样改的只是「模型看到的字」，工具实际在哪个目录执行不受影响，那是 SDK 按 `cwd` 配置决定的。

钩子属于扩展，要等讲到扩展的那一章再细说。

## 一个坑：自己传 loader 必须自己 reload

这是这篇最想记下来的一条，教程的代码片段里没有。

上面所有的开关，都是在 `loader.reload()` 里生效的。看第 503 行就知道：`Override` 是 reload 跑到那一行时才被调用的。而 `createAgentSession` 只会 reload 它**自己创建**的那个 loader（`sdk.js` 第 80 行），你传进去的它不管。

于是有了这个现象：

```typescript
const loader = new DefaultResourceLoader({ ..., systemPromptOverride: () => PERSONA });
const { session } = await createAgentSession({ model, modelRuntime, resourceLoader: loader });  // 漏了 reload
```

不报错，不警告，人设还是默认的编程助手。我第一版脚本就是这样，两组提示词一模一样，查了源码才发现原因。

正确写法固定是三步：

```typescript
const loader = new DefaultResourceLoader({ ... });        // 1. 创建
await loader.reload();                                     // 2. 读文件、应用覆盖
const { session } = await createAgentSession({ model, modelRuntime, resourceLoader: loader });  // 3. 建会话
```

P02 的例子里不用自己写第 2 步，因为那是「不带 loader」的写法，`createAgentSession` 替你做了。

想让提示词干净，第 1 步这样写（就是 D 组）：

```typescript
const loader = new DefaultResourceLoader({
  cwd: process.cwd(),
  agentDir: getAgentDir(),
  systemPromptOverride: () => "你是一个企业数据分析助手……",
  appendSystemPromptOverride: () => [],
  agentsFilesOverride: () => ({ agentsFiles: [] }),
  noSkills: true,
});
await loader.reload();
```

## 和教程不一致的地方

| 教程的说法 | 1.8.0 的实际情况 |
|---|---|
| 兜底人设是 `You are an expert coding assistant...` | 是 `You are a coding assistant running inside pi, a coding agent harness...`，人设下面还有一段列出内置工具 |
| 末尾追加 `Current working directory: /xxx` | 放在 `<cwd>` 标签里 |
| ③④ 没有提到开关 | 有：`agentsFilesOverride` 和 `noSkills` |
| 自己创建 loader 后直接传进 `createAgentSession` | 必须先 `await loader.reload()`，否则覆盖不生效 |

第二行有个连带后果：教程后面用钩子删工作目录的例子，正则匹配的是 `Current working directory:` 那一行。在 1.8.0 上这一行已经不存在，正则匹配不到，`replace` 什么也不做，也不报错。要在 1.8.0 上达到同样效果，正则得改成匹配 `<cwd>…</cwd>` 整块。

## 小结

- 系统提示词是五段拼出来的：人设、追加规则、项目上下文、技能描述、工作目录。
- 前四段都有开关，都挂在 `DefaultResourceLoader` 上；第五段没有。
- 人设分三级：代码覆盖 > `SYSTEM.md` > SDK 兜底。
- 项目上下文从当前目录一路找到盘符根，不看仓库边界，每个目录取一份，全部拼接。
- 自己传 loader 进 `createAgentSession`，必须先 `await loader.reload()`，否则所有覆盖都不生效。

下一篇是 M02，三层架构。
