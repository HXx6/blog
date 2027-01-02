import { defineConfig } from 'vitepress'

export default defineConfig({
  lang: 'zh-CN',
  base: '/blog/',
  title: 'links 的技术博客',
  description: 'MES 开发者的技术学习笔记：系统设计 / LangChain / LangGraph / Agent 工程 / 并发与异步',
  cleanUrls: true,
  ignoreDeadLinks: [/\/files\//],
  lastUpdated: true,

  themeConfig: {
    nav: [
      { text: '首页', link: '/' },
      { text: '面试八股', link: '/posts/interview/' },
      { text: '文章', link: '/posts/system-design/redis-distributed-lock-deep-dive' },
    ],

    sidebar: [
      {
        text: 'Java 面试八股',
        items: [
          { text: '专题导读：从会用到能讲清原理', link: '/posts/interview/' },
          { text: '01 表达骨架、三段背诵版与六句金句', link: '/posts/interview/answer-framework-and-quotes' },
          { text: '02 Java 基础：语法、对象、泛型与反射', link: '/posts/interview/java-basics' },
          { text: '03 Java 集合：HashMap、List 与有序性', link: '/posts/interview/collections' },
          { text: '04 Java 并发：JMM、锁、协作工具与线程池', link: '/posts/interview/concurrency' },
          { text: '05 JVM：内存、GC、调优与类加载', link: '/posts/interview/jvm' },
          { text: '06 Spring：IoC、AOP、事务与 Boot 启动', link: '/posts/interview/spring' },
          { text: '07 回测欠账与弱掌握清单', link: '/posts/interview/review-checklist' },
        ],
      },
      {
        text: 'Agent 开发',
        items: [
          { text: '专题总览：生产级 Agent 完整骨架与二开清单', link: '/posts/agent-engineering/pi-agent-architecture-and-extension-guide' },
          { text: 'Pi Agent SDK 第一步：Session = Agent + Runtime', link: '/posts/agent-engineering/pi-agent-sdk-session-agent-runtime' },
          { text: 'Pi Agent SDK 第二步：模型和 Key 是怎么配进去的', link: '/posts/agent-engineering/pi-agent-sdk-model-and-key-config' },
          { text: 'Pi Agent SDK 第三步：系统提示词是怎么拼出来的', link: '/posts/agent-engineering/pi-agent-sdk-system-prompt' },
          { text: 'Pi Agent 源码：Agent Loop 双环交互图', link: '/posts/agent-engineering/pi-agent-runloop-source-explorer' },
          { text: 'Pi Agent 源码：streamSimple 背后的模型调用链', link: '/posts/agent-engineering/pi-agent-model-call-streamfn' },
          { text: 'Pi Agent 源码：自定义工具怎样跑进 Agent Loop', link: '/posts/agent-engineering/pi-agent-tool-system' },
          { text: 'Pi Agent 源码：消息系统的三道翻译', link: '/posts/agent-engineering/pi-agent-message-system' },
          { text: 'Pi Agent 源码：事件订阅与挂载的两条管线', link: '/posts/agent-engineering/pi-agent-event-system' },
          { text: 'Pi Agent 源码：上下文管理与六段式压缩', link: '/posts/agent-engineering/pi-agent-context-and-compaction' },
          { text: 'Pi Agent 实战与源码：会话树恢复与 SSE 服务化', link: '/posts/agent-engineering/pi-agent-session-and-web-service' },
        ],
      },
      {
        text: 'Agent 工程实战',
        items: [
          { text: 'MES 问数 Agent 面试讲解：一句话怎么变成一个数（视频 + 口播稿）', link: '/posts/agent-engineering/mes-agent-interview-video-script' },
          { text: '多轮问数系统的状态管理：LangGraph、SSE 与三种存储', link: '/posts/agent-engineering/langgraph-multiturn-state-storage' },
        ],
      },
      {
        text: '系统设计学习',
        items: [
          { text: '《大型网站技术架构》读了一半', link: '/posts/system-design/large-website-architecture-stage-review' },
          { text: '拆、复制、加速：九大架构模式与性能四把尺（MES 实勘对照）', link: '/posts/system-design/nine-architecture-patterns-performance' },
          { text: '一颗 Redis 养活微服务集群：分布式锁三段 Lua + 限流/缓存/发号器（含交互动画）', link: '/posts/system-design/redis-distributed-lock-deep-dive' },
          { text: 'Nginx 实勘、负载均衡与调优实战（含交互动画）', link: '/posts/system-design/nginx-production-lb-deep-dive' },
          { text: '同步/异步/并发/并行 + 进程/线程/协程', link: '/posts/system-design/sync-async-concurrency-parallel' },
        ],
      },
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/HXx6' },
    ],

    search: {
      provider: 'local',
      options: {
        translations: {
          button: { buttonText: '搜索文章', buttonAriaLabel: '搜索文章' },
          modal: {
            noResultsText: '没有找到相关结果',
            resetButtonTitle: '清除查询',
            footer: { selectText: '选择', navigateText: '切换', closeText: '关闭' },
          },
        },
      },
    },

    outline: { level: [2, 3], label: '本页目录' },
    docFooter: { prev: '上一篇', next: '下一篇' },
    lastUpdatedText: '最后更新',
    returnToTopLabel: '回到顶部',
    darkModeSwitchLabel: '深色模式',
  },
})
