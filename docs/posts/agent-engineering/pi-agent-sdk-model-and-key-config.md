---
title: Pi Agent SDK 第二步：模型和 Key 是怎么配进去的
date: 2026-12-05
tags: [Agent 工程, Pi Agent, TypeScript, SDK, 源码阅读]
description: 接着上一篇，说明 Pi Agent 里一个模型要能用，需要哪两样东西：模型定义从哪里来（models.json），Key 从哪里来（四种方式）。附一个本地实验验证自定义 Provider 的三种给 Key 方式，以及接自部署模型时转换层能做什么、不能做什么。
---

# Pi Agent SDK 第二步：模型和 Key 是怎么配进去的

上一篇讲的是 Session、Agent、Runtime 三者的关系。其中 `ModelRuntime` 那一格当时一笔带过：它管「有哪些模型、能不能用」。这一篇把它展开。

## 一句话结论

> **一个模型要能用，需要两样东西：模型定义和 Key。定义回答「它是谁、在哪、会什么」，Key 回答「你有没有资格用它」。两样缺一个，模型都不会出现在可用列表里。**

## 视频版

同样的内容我做了一条三分多钟的讲解视频：

<video src="/videos/pi-agent/pi-p03-model-and-key-config.mp4" controls preload="metadata" playsinline style="width:100%;border-radius:12px"></video>

下文是文字版，细节比视频多一些。

## 模型定义：三个来源，后者覆盖前者

Pi 找模型定义的顺序是三层：

1. 安装包自带的内置模型清单。
2. `models-store.json`，Pi 联网拉取的清单缓存。
3. 自己手写的 `models.json`，放在配置目录下，可以不存在。

前两层不用管。真正要自己写的场合只有一个：Pi 不认识的模型。比如公司内网自建的大模型平台，或者本机用 Ollama 起的模型。

这是我实验用的 `models.json`，定义了一个叫 `my-llm` 的 Provider：

```json
{
  "providers": {
    "my-llm": {
      "baseUrl": "http://127.0.0.1:9/v1",
      "api": "openai-completions",
      "models": [{ "id": "demo-model" }]
    }
  }
}
```

四个字段各有分工：

| 字段 | 回答的问题 |
|---|---|
| `my-llm`（Provider 名） | 这是谁家的 |
| `baseUrl` | 请求发到哪 |
| `api` | 按什么协议发 |
| `models` | 这家有哪些模型 |

模型只写了 `id` 一个字段，其他的 Pi 会补默认值。源码在 `node_modules/@earendil-works/pi-coding-agent/dist/core/provider-composer.js` 第 100 到 111 行：

```typescript
name: definition.name ?? definition.id,
reasoning: definition.reasoning ?? false,
input: definition.input ?? ["text"],
cost: definition.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
contextWindow: definition.contextWindow ?? 128000,
maxTokens: definition.maxTokens ?? 16384,
```

这里有一个容易吃亏的地方：**默认值是「保守的猜」，不是探测出来的**。没写 `reasoning`，Pi 就当这个模型不会思考；没写 `contextWindow`，就当它是 128000。接一个上下文只有 32K 的本地模型而不声明，Pi 会按 128K 去安排压缩时机，可能到请求被对方拒了才发现。

## Key：四种给法

| 方式 | 写在哪 | 适合 |
|---|---|---|
| `models.json` 的 `apiKey` | Provider 配置里 | 本地 demo |
| 环境变量 | 进程环境 | CI/CD、容器部署 |
| `auth.json` | 配置目录下 | 本地多家 Provider，Key 集中管理 |
| `setRuntimeApiKey()` | 代码里，运行时注入 | 每个用户带自己的 Key |

四者的区别只在两点：Key 存在哪里，什么时候交给 Pi。

最后一种的源码在 `model-runtime.js` 第 424 行，它做的事是把 Key 放进一个内存里的 Map。`runtime-credentials.js` 第 19 行是读取逻辑：

```typescript
async read(providerId, options) {
    const override = this.overrides.get(providerId);
    return override ? { type: "api_key", key: override } : this.store.read(providerId, options);
}
```

先查内存里有没有，有就用它；没有才去读盘上的 `auth.json`。所以运行时注入的 Key 不落盘，进程结束就没了，而且优先级最高。

完整的优先级链是：**运行时注入 > `auth.json` > `models.json` 的 `apiKey` > 环境变量**。前三位的顺序我在 `pi-ai/dist/auth/resolve.js` 里对上了：先看有没有 override，再读存储的凭证，都没有才去看环境。最后两位的先后我没有逐行追到，以教程的说法为准。

## 白名单：环境变量这条路有个坑

上一节说环境变量是标准做法，但它对自定义 Provider 不管用。

Pi 只自动读名字写在源码里的环境变量。这张表在 `node_modules/@earendil-works/pi-ai/dist/env-api-keys.js` 第 78 行开始：

```javascript
const envMap = {
    openai: "OPENAI_API_KEY",
    deepseek: "DEEPSEEK_API_KEY",
    google: "GEMINI_API_KEY",
    zai-coding-cn: "ZAI_CODING_CN_API_KEY",
    kimi-coding: "KIMI_API_KEY",
    ...
};
```

Provider 名是表里的键，Pi 才知道该去读哪个变量。自己起的名字不在表里，`export MY_LLM_API_KEY=...` 之后什么都不会发生。

上一篇的坑在这里有了根因：我机器的环境变量里带着另一家的 Key，Pi 读到了，于是把那一家的模型全算作「可用」，排在了列表前面。

### 一个实验

我定义了两个自定义 Provider，都不指向真实服务（地址是 `127.0.0.1:9`），只看 Key 的来向能不能让模型出现在可用列表里：

| 做法 | `getAvailable()` 的结果 |
|---|---|
| 自定义 Provider，只配了环境变量 | `[]` |
| `models.json` 里写 `"apiKey": "$MY_LLM_API_KEY"` | `[ 'demo-model' ]` |
| 调 `setRuntimeApiKey("my-llm", ...)` | `[ 'demo-model' ]` |
| 再调 `removeRuntimeApiKey` | `[]` |

第一行就是白名单的效果。第二行是 1.8.0 多出来的写法：`apiKey` 这个字段除了写死 Key，还支持 `$环境变量名` 和 `!命令`。schema 里的原文在 `model-config.js` 第 69 行：

> Literal key, "$NAME" environment interpolation, or "!command" output.

所以自定义 Provider 想用环境变量，有两条路：在 `models.json` 里写 `"$MY_LLM_API_KEY"`，或者代码里自己读出来再 `setRuntimeApiKey`。前者简单，后者适合多用户。

## 两个容易混的方法

- `getAvailable()` 会按鉴权过滤。没 Key 的 Provider，返回的列表里没有它。源码在 `pi-ai/dist/models.js` 第 318 行。
- `getModel()` 不检查 Key，是个同步方法，直接把模型对象给你。

这解释了上一篇的另一个现象：`getModel()` 拿到一个模型，不代表能用。拿到定义和有资格调用，是两回事。

## 接自部署的模型

公司自己部署 Qwen，用 OpenAI 兼容接口，要动的地方就是上面 `models.json` 里的三样：Provider 名、`baseUrl`、`api`。

请求按 OpenAI 格式组装的代码在 `pi-ai/dist/api/openai-completions.js` 第 520 行起：

```javascript
const params = {
    model: model.id,
    messages,
    stream: true,
    ...
};
if (compat.supportsUsageInStreaming !== false) {
    params.stream_options = { include_usage: true };
}
```

注意 `stream: true` 是写死的，每次请求都带。另外还有一些字段是看 `compat` 配置决定发不发的，比如 `supportsUsageInStreaming`、`supportsStore`、`supportsLongCacheRetention`。自建网关如果不认其中某个字段，就在 `models.json` 的 `compat` 里把它关掉。

### 一条必须想清楚的边界

**转换层解决「协议形态」问题，解决不了「能力缺失」。**

- 网关不认 `stream_options` 字段：这是形态问题，`compat` 里关掉就行。
- 网关或模型本身不支持流式、不支持工具调用：这是能力缺失，Pi 这边怎么配都变不出来。

对 Agent 来说后者是致命的。模型不会调工具，上一篇讲的那个循环就转不起来，只剩下一问一答的聊天。

所以接自建模型之前，先问清楚三个问题，再写配置：支持流式吗？支持工具调用吗？上下文窗口多大？

## 自定义能到多深

Pi 留了三个层次的口子，按需选，能用浅的就不用深的：

| 层次 | 手段 | 什么时候用 |
|---|---|---|
| 字段 | `models.json` 的 `baseUrl`、`api`、`compat` | 协议兼容，个别字段要调 |
| API 级 | `registerApiProvider()` | 一种全新的协议，请求怎么组装、响应怎么解析都要自己写 |
| Provider 级 | Provider 自带流式函数 | 整个请求流程都要接管，比 API 级更重 |

`registerApiProvider` 在 `pi-ai/dist/compat.js` 第 66 行，注册的是「某个 api 名字对应的 stream 函数」。注册之后，所有写了这个 `api` 的模型都走它。

另外还有一个和模型无关但常一起用的：`session.setActiveToolsByName([])` 会清空工具，让请求里不带 `tools` 参数。接的模型不支持工具调用、又不想让它看到工具定义时可以用。1.8.0 在 `agent-session.js` 第 1195 行。

## 和教程不一致的地方

| 教程的说法 | 1.8.0 的实际情况 |
|---|---|
| 源码路径 `packages/ai/src/…`、`model-runtime.ts:400-417` 等 | 安装包里只有编译后的 `dist/*.js`，行号都变了：`setRuntimeApiKey` 在 `model-runtime.js:424`，`registerApiProvider` 在 `compat.js:66`，默认值在 `provider-composer.js:100-111` |
| 环境变量白名单「自定义 Provider 名没有自动查找」 | 成立；但 `apiKey` 字段支持 `"$环境变量名"`，等于给自定义 Provider 开了后门 |
| 只有 `setRuntimeApiKey` | 还多了 `removeRuntimeApiKey`，实验里用来验证「注入可以撤销」 |

教程列的结论我逐条对过，没有发现和 1.8.0 矛盾的地方，差异集中在路径和行号。

## 小结

- 模型要能用，需要定义和 Key 两样东西，缺一个就不在可用列表里。
- 模型定义分三层，自己只在 Pi 不认识这个模型时才写 `models.json`。没写的字段会取默认值，默认值是保守的猜。
- Key 有四种给法，优先级是运行时注入 > `auth.json` > `models.json` > 环境变量。
- 环境变量只对白名单里的 Provider 名生效。自定义 Provider 想用，写 `"$变量名"` 或者自己调 `setRuntimeApiKey`。
- 转换层解决协议形态，解决不了能力缺失。接自建模型前先问：流式、工具调用、上下文多大。

下一篇是 P04，系统提示词。
