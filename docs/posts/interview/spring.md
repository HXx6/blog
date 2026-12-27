---
title: Spring 41 题：IoC、三级缓存、AOP、事务与 Boot 启动
date: 2026-12-27
tags: [Java, 面试, Spring, SpringBoot, AOP, 事务]
description: Java 面试八股专题第 6 篇：Bean 生命周期、循环依赖、动态代理、事务传播与失效、MVC 请求链、自动配置和启动原理。
---

# Spring 41 题：IoC、三级缓存、AOP、事务与 Boot 启动

> 本文是「Java 面试八股」专题的一篇，内容由真实刷题、最小实验和项目代码核对整理。项目案例仅保留通用结构，不公开内网地址、服务器配置和本机路径。

## 6. Spring 篇（41 题 + 11-27 事务线闭环）

> 本篇我实勘了自己的三个代码库（ZZ_MES 为主、FC_MES 和 IMP 补充），这是我最值钱的地方：**面试官问原理，我能顺手带一句“我项目里这段就是这么配的/踩过这个坑”**。行号全部实勘核对过（只读，未改任何 MES 代码）。

### 6.1 Spring 概览与六大设计模式（题 1~4）

**Spring 是什么与核心模块（题 1/2）**
- **一句话**：Spring 是一个 Java 的**轻量级企业级开发框架/IoC 容器与 AOP 框架**，核心作用是**接管对象的创建、组装（依赖注入）和通用横切逻辑（事务/日志/权限），降低业务代码耦合**，并提供对数据访问、Web MVC、测试等模块的集成支持。
- **五大核心模块组**（题 2）：**核心容器（Core Container：Beans、Core、Context、SpEL）** / **AOP 与 AspectJ 支持** / **数据访问与集成（Data Access：JDBC、ORM 集成、事务 TX）** / **Web（Servlet MVC、WebSocket）** / **Test（测试支持）**。
- **`${}` 与 `#{}`（题 2 顺带纠的坑，别混淆）**：`${}` 是 **Spring 的占位符（PropertyPlaceholderConfigurer）**，从 Environment/配置文件里取文本值注入（如 `@Value("${server.port}")`；MES 的 Apollo 也是通过 apollo-client 把配置放进 Environment 所以 `@Value` 能读到）；`#{}` 是 **SpEL（Spring 表达式语言）**，可以在运行期写表达式算值（`#{someBean.someProp}`）。注意 MyBatis 里的 `#{}` 是预编译参数占位（PreparedStatement 防 SQL 注入），同名符号不同语境。
- **常用注解（题 3，MES 实勘）**：
  - 声明 Bean：`@Component`（通用）、`@Service`（业务层）、`@Controller` / `@RestController`（Web 层，后者=前者+`@ResponseBody`）、`@Configuration`（配置类）。
  - 注入与候选：`@Autowired`（默认**按类型 byType**）、`@Qualifier("名")`（多实现时按名字指定）、`@Resource`（JSR-250，**先按名字 byName 找，找不到再按类型**，与 @Autowired 顺序相反）、`@Primary`（多个同类型候选时指定**默认优先注入哪个**——它不是 Bean 名称，也不是用来解决 Bean 名冲突的）。例子：`@Service("activityService")`（`ActivityServiceImpl.java:33`）就是显式指定 Bean 名。
  - 其他高频：`@Value` 读配置、`@ConfigurationProperties` 批量绑定一组配置、`@Bean` 把方法返回值注册进容器、`@Import` 导入配置类、`@Scope` 指定作用域、`@PostConstruct`/`@PreDestroy` 生命周期钩子、`@Transactional` 事务、`@Aspect`/`@Component` 定义切面。
  - 实勘纠错：**`@Data` 是 Lombok 的**（编译期生成 getter/setter，不是 Spring 注解）；**`@Mapper` 是 MyBatis 的**（Mapper 接口标记，不是 Spring 原生 Bean 注解，靠 `@MapperScan` 或 MapperScannerConfigurer 扫成代理 Bean）。

**六大设计模式（题 4，我选“先理解概念不看源码”版）**
> 实验 `lab/DesignPatternsDemo.java` 保留了六个同文件的最小实现备用（编译跑通过），但我说过先记概念，所以**背下面这张表即可**。
> **铁坑：反射是 Java 的一种机制（运行期拿到类信息并动态操作对象的能力），不是一种设计模式！**（题 23 AOP vs 反射我也答对了这点）。

| 设计模式 | 一句话核心（干什么） | Spring 里的代表（画面） | 面试一句话精简版 |
|---|---|---|---|
| **工厂模式 Factory** | 把“new 什么对象、怎么 new”封装进工厂方法里，调用方只说要什么、不自己造 | `BeanFactory` / `ApplicationContext.getBean()`；内部 `createBean` 创建对象 | 容器就是个大工厂：我把类交给它，要对象时 `getBean` 直接拿，不用关心构造细节 |
| **单例模式 Singleton** | 保证一个类在全局（容器内）**只创建一个实例**反复复用 | Spring Bean 默认作用域 `singleton`：缓存在 **`singletonObjects` 这个 ConcurrentHashMap** 里，首次创建后放入，之后同名直接取 | Spring 单例是**容器级单例**（一个容器内同 Bean 名只有一个实例，跟原生手写私有构造器/静态实例的单例不是一回事；不同 Bean 名配同一个类仍可是两个实例） |
| **代理模式 Proxy** | 不直接改原对象，给原对象包一层“替身”，调用先经过替身、前后加额外逻辑 | **Spring AOP**：给 `@Transactional`/`@Async`/自定义切面的 Bean 包一层 JDK 动态代理或 CGLIB 子类代理 | 事务、异步、权限都是“方法前后加统一逻辑”，Spring 用代理在运行时替业务方法穿上这件外套 |
| **模板方法模式 Template Method** | 父类/模板类把一个固定流程的骨架写死，把**其中变化的那一步留成抽象方法或回调**让子类/调用方填 | `JdbcTemplate.execute(...)`（取连接→执行→释放连接固定，SQL 语句让我填）、`TransactionTemplate`（开事务→try 业务→commit/异常 rollback→收尾固定，业务逻辑塞 `TransactionCallback` 里）、`RedisTemplate`（序列化/连接获取封装固定，具体操作让我传） | **模板方法 ≠ 把活全干完了**：它把“每次都一样的流程”（拿连接、还连接、开事务、提事务）封成骨架，把“每次不一样的业务步骤”留成回调接口或抽象方法给我填；我自己也完全能定义模板方法（比如抽 `final` 模板方法做统一的导出/审批流程） |
| **适配器模式 Adapter** | 接口对不上的两个东西中间加个**“转接头”**，把一种接口转换成另一种接口，不用改原有系统源码 | **HandlerAdapter**（MVC 控制器适配器）：Controller 有很多种写法（实现旧接口的、`@RequestMapping` 注解的、函数式的），DispatcherServlet 不想为每种 Controller 写 `if-else` 分发逻辑，就交给各种 `HandlerAdapter.supports(...)` 判断能不能处理并调用 | DispatcherServlet 是总指挥，只负责转发；具体怎么调我这种 Controller 由对应的 HandlerAdapter 这个“转接头”适配——以后新增控制器类型只要加新 Adapter，DispatcherServlet 一行不改 |
| **观察者模式 Observer**（也叫监听器/事件机制） | 一个对象状态变化/发出事件时，**自动通知一群订阅了它的监听器**去处理 | **Spring 事件机制**：`applicationContext.publishEvent(事件对象)` 发布事件，标了 `@EventListener` 或实现 `ApplicationListener` 的 Bean 自动收到通知 | Spring 事件是**进程内的轻量发布订阅**（解耦：发事件的人不用知道谁关心这件事）。⚠️ **关键坑：默认是同步同线程执行的，也不落盘不防丢**——监听者报错或慢会拖慢发布者；和消息队列（RocketMQ/Kafka）的区别：消息队列是跨服务网络通信 + 持久化存储 + 重试消费的“加强版分布式观察者” |

> 模板方法与现代注解的关系（我当时问过“模板方法是不是都被 SpringBoot 注解把活干了”）：**是，业务侧我不用手写 `new JdbcTemplate().execute(...)` 或 `TransactionTemplate` 了——`@Transactional` 把事务模板那套骨架变成了 AOP 拦截器里的固定代码，`MyBatis Mapper` 把 SQL 执行模板藏进了 Mapper 代理里，`RedisTemplate` 只是做了功能封装（严格讲 RedisTemplate 的 `execute(RedisCallback)` 才是标准模板方法形态）。模式没消失，只是从“我调模板方法”变成了“注解触发底层模板逻辑”。**

### 6.2 Bean 与 IoC：容器、作用域、生命周期、注入（题 5~11 / 16~19）

**Spring 容器 vs Web 容器（题 5）**
- **Spring 容器（IoC 容器 / ApplicationContext）**：管的是**业务 Java 对象（Bean）**的生老病死——创建 Service、Repository、组件，注入依赖、包事务/AOP 代理。活在 JVM 进程内部。
- **Web 容器 / Servlet 容器（如内嵌 Tomcat）**：管的是**网络请求和 Servlet 组件**（Tomcat 监听端口接 HTTP 请求、创建/管理 `DispatcherServlet`、Filter 链、Servlet 生命周期，每个请求分配一个工作线程）。
- 两者怎么连起来的？**`DispatcherServlet` 就是那座桥**：Tomcat 收到请求交给 `DispatcherServlet`，`DispatcherServlet` 去 **Spring IoC 容器里**找已经创建好的 `@RestController` Bean 和它的 `@RequestMapping` 方法处理请求，再把结果交回 Tomcat 写成 HTTP 响应。
- 为什么现在觉得两者“不用分那么细”？因为 **Spring Boot 把 Spring IoC 容器和内嵌 Tomcat 打包进同一个进程、一键启动**——以前要单独装 Tomcat 再把 war 包丢进去部署，现在 Spring Boot 在启动 Spring 的同时把 Tomcat 作为组件启动并注册 `DispatcherServlet`（部署方式变了，**职责边界没变**：一个管 Java 对象、一个管网络 Servlet 请求）。跟 **Docker 容器**的区别（我 11-27 问过）：**Spring IoC 容器管 JVM 里的对象创建与组装；Docker 容器管进程与运行环境隔离**——同名“容器”，不同层。

**Bean 是什么与单例池 key（题 6，我踩过的坑）**
- Bean = **被 Spring 容器创建、组装并管理的 Java 对象**。普通 `new ActivityService()` 出来的**不是 Bean**（在容器里没有名字、没有 `@Autowired` 注入、没有 `@Transactional`/AOP 代理、生命周期回调不执行）。
- **单例池 `singletonObjects`**：本机 `.m2` 的 Spring 5.0.8 用 `javap` 实证 `DefaultSingletonBeanRegistry.singletonObjects` 类型是 **`ConcurrentHashMap<String, Object>`**。
  - **它的 key 是“Bean 的名称”，不是类名！** Bean 名默认是**类名首字母小写**（`activityService`），或在注解里指定（`@Service("activityService")`、`@Component("xxx")`），或在 `@Bean("xxx")` 上写。
  - 所以“用 ConcurrentHashMap 把类名映射成对象”是**错的**：改成**“把 Bean 名字符串映射成单例 Bean 实例”**。

**Bean 生命周期（题 7，⭐ 必背主线）**
- 四段主线：**实例化 → 属性注入 → 初始化 → 使用 → 销毁**（多背前半段精确顺序，注意：**“实例化”和“初始化”是两步，中间隔着属性注入！**）。
- 详细链（按执行先后）：
  1. **实例化 Instantiation**：容器读 **BeanDefinition（Bean 定义信息，注意 BeanDefinition 存在另外的 `beanDefinitionMap` 里，不在三级缓存！）**，通过反射调用**构造方法** `new` 出一个**原始 Java 对象**（此时所有字段还没注入，`@Value` 和 `@Autowired` 字段全是默认值 null/0）。
  2. **属性填充（依赖注入）Populate Bean**：把 `@Autowired`/`@Value` 等字段和 setter 需要的值/容器里的其他 Bean **反射 set 进去**。
  3. **初始化 Initialization**（三小步，顺序严格）：
     - **① Aware 回调**：如果 Bean 实现了 `BeanNameAware` / `BeanFactoryAware` / `ApplicationContextAware`，容器先调用 `setBeanName` / `setBeanFactory` / `setApplicationContext` 把“容器自己的引用/名字”交给 Bean——让 Bean 反过来能主动从容器拿东西（如 MES 的 `SpringContextHolder.java:13-28` 实现 `ApplicationContextAware`，把上下文存成静态变量，供非 Bean 的普通代码里 `getBean()` 用）。
     - **② BeanPostProcessor 前置处理（`postProcessBeforeInitialization`）**：AOP 框架等扩展点（`@PostConstruct` 注解也是由专门的 BPP `CommonAnnotationBeanPostProcessor` 在这里处理的）。
     - **③ 初始化回调三种写法——**严格顺序背死**：
       **`@PostConstruct` 注解方法 → `InitializingBean.afterPropertiesSet()` 接口方法 → `@Bean(initMethod = "init")` 指定的自定义初始化方法**。
     - **④ BeanPostProcessor 后置处理（`postProcessAfterInitialization`）**：**Spring AOP 代理（`@Transactional`/`@Async`/切面的代理对象）就是这一步生成并替换原始 Bean 的**！所以一级缓存 `singletonObjects` 最后放进去的是**代理对象**（如果有 AOP）。
  4. **使用**：从一级缓存拿出来用。
  5. **销毁 Destruction**：Spring 容器关闭销毁单例 Bean 时，同样严格按顺序：**`@PreDestroy` 方法 → `DisposableBean.destroy()` 接口方法 → `@Bean(destroyMethod = "xxx")` 指定的自定义销毁方法**（关闭连接池、释放资源用）。
     - 补一个精确点（面试加分）：**`prototype`（原型）作用域的 Bean 销毁回调 Spring 不管**——Spring 只负责创建 prototype 就交给我了，之后何时回收由 GC 决定；销毁回调只对 singleton 触发。所以我说“随着服务停止被销毁”对默认单例成立。
- 我在 MES 的真实锚点（题 7 实物）：
  - `McsApolloConfig.java` 里有 `@Value` 字段 + **`@PostConstruct init()`**（配置值注入完成后初始化本地缓存/组件）；`McsConstantConfig.java`（`@Configuration @Getter @RefreshScope`）配合 `@RefreshScope` 让 Apollo 改配置后 Bean 重建刷新字段（MES 里通过 `McsContextHolder` 用 `getBean("mcsConstantConfig")` 每次去容器拿最新实例，避开直接注入旧引用不刷新的坑）。
  - **为什么构造方法里读 `@Value` 字段是 `null`？**（我独立答对的检查题）：构造方法在**实例化阶段**执行，那时属性注入（`@Value` 赋值）还没开始 → 字段还是 null。要在 `@PostConstruct` 里读配置值，因为 `@PostConstruct` 跑在属性注入**之后**。
  - 初始化时还能干什么？可以放连接预热、启动定时线程、校验必填配置、加载字典缓存等——**但不要在里面做耗时长任务阻塞容器启动，也不要依赖还没注入完成的 Bean**。

**Bean 作用域（题 8）与单例线程安全（题 9）**
- **作用域 = Bean 的“创建与复用策略”**（我拍板的精练定义，直接面试用）。
  - `singleton`（**默认**，最常见）：整个 IoC 容器里该 Bean 名只有一份实例，所有注入点拿到同一个对象。
  - `prototype`（原型）：**每次从容器请求（getBean / 每次注入）都新建一个实例**，用完 Spring 不管销毁。
  - `request`（每个 HTTP 请求一个实例，请求结束销毁）、`session`（每个 HTTP 会话一个实例）、`application`（ServletContext 级）、`websocket`。
- **默认单例 Bean 线程安全吗？**（我曾一句话答成“单例 Bean 默认线程不安全”，已纠精确版）：
  - **标准答案：Spring 的单例 Bean 默认情况下是线程安全的，前提是它是「无状态」的——即 Bean 的成员字段不存放「随请求变化的可变数据」。**
  - 因为多个并发请求是多个不同线程在跑，但它们**共享调用同一个单例 Bean 实例**：如果 Bean 里有个可变成员变量（如 `private int count;` 或 `private User currentUser;`），A 线程改 B 线程也改就会互相覆盖（跟首题 HashMap 放单例 Service 一个道理）。
  - **方法里的局部变量为什么安全？**（我答对“变成栈局部变量就不共享了”）：因为方法里的局部变量存在**每个线程自己独立的虚拟机栈帧**里，各算各的互不干扰。所以 Controller/Service 单例里随便写 `int sum = 0;`，只要不把状态放在类成员字段上就安全；成员字段放 `final` 依赖注入的 Mapper、常量、logger 也完全安全。

**依赖注入：构造器 vs Setter vs 字段 @Autowired（题 10/11）**
- 三种注入方式：**构造器注入**（参数声明需要的 Bean，Spring 创建它时把 Bean 传进构造器）、**Setter 注入**（调用 setter 方法）、**字段注入**（直接在字段上写 `@Autowired`）。
- **官方推荐构造器注入**（题 10）：
  1. 依赖可以用 **`final` 修饰**（保证构造完必有值不可变，运行期不会被人改）。
  2. **脱离 Spring 容器也能测试**（`new MyService(mockRepo)` 单测直接传 mock，字段注入离不开 Spring 容器或反射工具——我答“字段注入得启动 Spring”就是这个意思，但注意我的措辞别绝对化：用 `@SpringBootTest` 字段注入也行，是“纯单测不启容器也能 new”的优势）。
  3. 依赖关系一目了然，**循环依赖在构造器注入下启动就会暴露报错（Fail-fast）**，不拖到运行期。
  - **单构造器免写 `@Autowired`**：Spring 4.3+ 起，一个类如果**只有一个构造器**，Spring 自动用这个构造器注入参数，**不用加 `@Autowired`**（我当时问过“这算不算 @Autowired”——功能上就是构造器注入，是 Spring 对单构造器的自动识别，`ActivityServiceImpl` / `FaiAttachmentContentController` 这类 final 注入都是这个路数）。多构造器时才需要标 `@Autowired` 指定用哪个。
- **字段 `@Autowired` 为什么不推荐**：隐藏了类的依赖（看类成员不知道必须依赖谁）、不能 final、纯单元测试 new 出来字段为 null、容易诱发循环依赖被掩盖（IDEA 黄色警告只是静态提示，真正原因是耦合容器和可变性，不是多实现歧义——多实现歧义靠 `@Qualifier` 或 `@Primary` 解决，跟字段/构造器注入方式无关）。
- **多实现歧义（题 11 延伸）**：接口有 2 个实现类都标了 `@Service`，`@Autowired` 默认按类型注入就会报 `NoUniqueBeanDefinitionException`（不知道注哪个）。解决 3 法：**`@Qualifier("指定bean名")` / 字段变量名刚好叫某个 Bean 名 / 在某个实现类上加 `@Primary`**。
  - **注意：靠字段名匹配 Bean 名只是 Spring 按类型找不到唯一候选时的“兜底按名匹配”**（前提是被注入字段名和对方的 Bean 名对上），不是 `@Autowired` 默认按名注入；面试记主规则=**`@Autowired` 默认按类型（byType），`@Resource` 默认先按名（byName）**。

**`@Autowired` 的实现原理（题 11）与反射识别注入点**
- **标准面试版**：`@Autowired` 的底层处理类是 **`AutowiredAnnotationBeanPostProcessor`**（一个 `BeanPostProcessor` + `MergedBeanDefinitionPostProcessor` 扩展）。在 Bean 生命周期过程中（实例化前后及属性填充阶段），它用**反射**扫描这个 Bean 的类定义，找出所有标注了 `@Autowired`（或 `@Value`/`@Inject`）的**字段、方法（含 setter）、构造器**这些“注入点（InjectionMetadata）”；然后交给 `BeanFactory` 的依赖解析器**按类型去容器里匹配/创建对应的 Bean**（多候选按 `@Qualifier`、Bean 名、`@Primary` 决定），最后**通过反射 `field.set(bean, dependency)` 或 `method.invoke(bean, dependency)` / 构造器传参**把依赖塞进去。
- 我曾猜错为“用类名小写去 singleton 的 CHM 里找”——那是**按名找 Bean**；按类型注入是先去容器维护的**类型索引表**找这个类型有哪些 BeanDefinition，只一个就创建/取出来，有多个再按限定规则选。
- **构造器注入 vs Setter 注入时机差**：构造器注入发生在**实例化那一刻**（对象还没 `new` 出来就必须先准备好依赖的参数）；Setter/字段注入发生在**实例化之后**（对象已经 `new` 出来了，再往里塞属性）——这一句话就是下一节“为什么构造器注入循环依赖救不了”的根因。

### 6.3 IoC、自动装配、循环依赖与三级缓存（题 12~19，⭐ 重灾区精讲）

**IoC 与 DI（题 16 ⭐ / 17）**
- **IoC（控制反转）是一种设计思想，不是一个具体的类/容器**：把“**由谁创建对象、由谁把依赖组装进来**”的控制权，从程序员手写 `new` 反转交给框架（Spring 容器）。
  - 反转前（自己管）：`ActivityService s = new ActivityServiceImpl(); s.setMapper(new ActivityMapperImpl());`（代码里写死 new，耦合具体实现）。
  - 反转后（Spring 管）：容器负责 `new` 对象和组装，业务代码只声明“我要一个 `ActivityService`”，用时从容器要/被注入。
- **IoC 的实现机制就是 DI（Dependency Injection，依赖注入）**：所谓“注入”，**注入的是容器里对象的引用（地址）**，让 `activityController` 里的 `activityService` 字段指向容器创建好的那个 Service Bean（而不是自己 new 一个）。
- **IoC vs DI 一句话区分**：IoC 是目标/思想（“对象创建权交给容器”），DI 是落地手段（“容器把 Bean 的依赖对象塞进它的字段/构造器里”）。`ActivityService` 被塞进 `ActivityController` 就叫依赖注入。

**自动装配（autowiring）vs 自动配置（Auto-configuration）vs 依赖注入（DI）——我绕了三圈的最大混淆点**
> 必背一句：**自动配置决定“容器里应该有哪些 Bean”；自动装配（依赖注入）决定“这些 Bean 各自的字段需要填谁”。**
> 食堂类比（打通我的那个画面）：
> - **自动配置（Spring Boot AutoConfiguration）= 食堂后厨提前把菜做好、摆到打饭窗口**：分析我现在有什么 jar 包（classpath）、什么配置项，决定往菜单（容器）里放哪些 `BeanDefinition`（比如检测到有 Druid 类就自动配一个 DataSource Bean 放窗口）。
> - **依赖注入（DI / `@Autowired`）= 阿姨把窗口里做好的那盘菜直接递到我手上**：`ActivityController` 端出一个空盘子说“我要 `ActivityService`”，`AutowiredAnnotationBeanPostProcessor` 从窗口（容器）找这个类型的菜递给我、装进我的盘子里。
> - **自动装配（Autowiring）**就是 DI 在 Spring 里的实现方式（`@Autowired` 就是靠它完成自动装配）。

**自动装配 vs `@Autowired` 的关系（题 12 复盘）**
- 自动装配（Autowiring）是 Spring 容器**自动把匹配的 Bean 注入到依赖位置**的机制统称；`@Autowired` 是开启/指定字段或方法要按类型自动装配的注解标记之一。`@Autowired` **不是“指定注入哪个具体实现”**（那是 `@Qualifier("...")` 干的事），默认是**按类型**。如果容器里有且只有一个该类型 Bean 就直接注入；多个就得按 `@Primary`/`@Qualifier`/变量名/Bean 名消歧。

**三级缓存解决循环依赖（题 13/14 ⭐ / 15）——背完本节不再乱**

1. **什么是循环依赖（题 13）**：两个 Bean **互相需要对方才能创建完成**——`A` 依赖 `B`，`B` 也依赖 `A`。
   - 是“**创建顺序互相等待、谁都没法先组装完**”，不是“注入点语法分析不出来”（我曾答“注入点分析不出”已纠）。
   - 按依赖形式分两类结局：
     - **构造器注入的循环依赖 → 无解直接报错**：A 的构造器参数要 B → 想 new A 必须先有 B；B 的构造器参数又要 A → 想 new B 必须先有 A → A 连构造器都没执行、对象根本没 `new` 出来，手里没有 A 的引用可以给对方！Spring 启动直接抛 **`BeanCurrentlyInCreationException`**。
     - **字段 / Setter 注入的单例循环依赖 → Spring 用缓存救得了**：因为 A **可以先用构造器 `new` 出原始空壳对象**（对象已经在内存里有了，只是字段还没填），之后再把 `B` 塞进 A 的字段——既然**对象已 new 出、引用已存在**，就有办法**提前把这个“半成品早期引用”暴露出去**让 B 先用（我答对的核心：“字段/setter 可以先暴露引用，再注入属性，造就了 Spring 解决循环依赖的基础”）。

2. **三级缓存各存什么（一级、二级、三级——严禁再把 BeanDefinition 放进来）**

| 级别 | 字段名（DefaultSingletonBeanRegistry） | 存的是什么 | 什么时候用 |
|---|---|---|---|
| **一级缓存**（成品池 / 单例池） | `singletonObjects` | **完全初始化好的成品 Bean**（实例化+属性注入+初始化+AOP 代理全部完成，外部正常 `getBean` 直接从这里拿） | 正常拿 Bean 第一站就查它，查到了直接返回 |
| **二级缓存**（早期引用池） | `earlySingletonObjects` | **提前暴露出来的“早期 Bean 引用”**（对象已 `new` 出、还没注入初始化完；没 AOP 时是原始对象，有 AOP 时为了同一性这里存的已经是**代理后的早期对象**） | 循环依赖的另一方来借对象时，从三级工厂拿到结果后放进来并移除三级工厂记录，供下一个来借的人直接拿到**同一个对象**（不用重复创建代理） |
| **三级缓存**（早期引用工厂） | `singletonFactories` | **`ObjectFactory<?>` 工厂对象（存的是“怎么生成早期引用”的 lambda/工厂函数，不是 BeanDefinition，也不直接存裸对象）** | A 刚 `new` 完原始实例、准备做属性注入前，就把“如何创建 A 早期引用（必要时做 AOP 代理）”的工厂放进三级缓存 |

3. **用 A ↔ B 循环依赖走一遍三级缓存流程（时间线背熟）**：
   1. 创建 A：构造器 **`new` 出 A 原始对象**（此刻 B 字段还是 null）→ 把 A 的早期引用工厂放入**三级缓存** → 开始给 A 填属性，发现需要 B。
   2. 转去创建 B：B `new` 出原始对象 → B 的工厂也放三级缓存 → 给 B 填属性，发现需要 A → 触发 `getBean("A")`。
   3. B 来借 A：A 还没进一级缓存，一级查不到 → 查二级，还没放进去 → 查到**三级缓存里 A 的 `ObjectFactory`**！调用这个工厂的 `getObject()`：**如果 A 需要 AOP，这一步就提前生成 A 的代理对象；不需要就直接返回 A 的原始对象** → 把拿到的这个早期引用 **放到二级缓存、同时从三级缓存移除 A 的工厂** → 把 A 的这个引用交给 B。
   4. B 拿到了 A 的引用 → 完成 B 自己的属性注入和初始化 → **B 成为完整成品放进一级缓存**。
   5. 回到刚才卡在属性注入的 A → A 手里拿到了已经完整创建好的 B → A 继续完成剩余的初始化、BPP 后置处理 → **A 成为成品放进一级缓存**（并从二级移除早期引用）。两个 Bean 都活了，且引用闭合。

4. **为什么需要三级，两级（只留一级成品池 + 二级早期对象池）行不行？（题 15 考点，我挂回测的重点）**
   - **三级缓存存在的核心意义：把“早期对象长什么样（原始对象 vs AOP 代理对象）”的决定推迟到「第一次真有人提前来借」的时候，并保证「借出去的那个对象」和「最终初始化完放进一级缓存的那个对象」是同一个引用。**
   - 具体说：如果只有二级缓存（提前把 `new` 出的原始 A 直接塞二级）：
     - 如果 A 上有 `@Transactional`（A 最终应该是个 **CGLIB/JDK 代理对象**），B 在循环依赖时从二级提前借走并注入自己字段里的，却是**没包代理的 A 原始对象**；等 A 初始化完后，BPP 后置处理把 A 包成**代理对象**放进一级缓存——结果：**B 字段里拿的是原始 A（调它没事务！），别人从容器注入 A 拿到的是代理 A**，**同一个 Bean 出现了两个对象、事务在 B 调 A 时悄悄失效**。
     - 而有了三级缓存的**工厂**：普通提前来借的人（包括最终 A 完成 BPP 时对照自己是否被循环引用提前引用过的检查 `getEarlyBeanReference`）都能确保拿到**同一个代理对象**，最终一级缓存里也是这个代理。工厂只是个“延迟判断/生成”的壳，它不要求对象初始化完成——**它里面引用的原始 A 早就已经 `new` 出来了**（我反复确认过的最后一句是对的：原始对象已经 new 出来了，工厂只是负责判断返回原始对象还是 AOP 代理对象）。
   - **二级缓存（`earlySingletonObjects`）的配套作用**：**缓存同一个早期引用、避免重复调工厂生成多个对象**——如果 B 拿了工厂的产出物、C 又来借 A，没有二级缓存就会**工厂每调一次可能生成一个新代理实例**，B 拿到的代理和 C 拿到的又不是同一个了！把第一次工厂生成的结果存进二级缓存，后面所有人都拿这同一个。
   - 一句话收尾面试版：**没有 AOP 代理的场景，理论上两级缓存就够解决循环依赖；三级缓存是为了兼容 AOP 代理（决定早期引用返回原对象还是代理），同时通过工厂+二级缓存保证提前借出去的对象与最终成品是同一个实例。**
   - 现实边界补充：**Spring Boot 2.6+ 默认禁用了循环依赖**（`spring.main.allow-circular-references=false`），鼓励用构造器注入或重构拆分消除循环依赖——面试补上这句体现跟得上版本（我们项目若基于老版本 Boot 2.0 默认还是允许的）。
   - 解法补一句：遇到循环依赖不想靠三级缓存，可用 **`@Lazy` 延迟注入**（注入一个代理，真调用方法时才去容器取目标 Bean，打破启动期构造互等）、**重构拆开公共部分**、Setter/字段注入（仅限非构造器场景）。

**BeanFactory vs ApplicationContext（题 18）与启动时 IoC 做了什么（题 19 ⭐）**
- **关系**：**`ApplicationContext` 是 `BeanFactory` 的子接口**（is-a 继承关系；应用里常见实现 `DefaultListableBeanFactory` 跟 ApplicationContext 实现类是组合 has-a 关系：ApplicationContext 内部组合持有一个 DefaultListableBeanFactory 委托干活）。
- **BeanFactory（基础容器接口）**：只提供最基础的功能——`getBean()` 取对象、`getType()`、按类型/名字查 Bean（懒加载，调 getBean 才创建）。
- **ApplicationContext（高级企业级上下文）**多了哪些能力（当时我用大白话过完一遍，面试记 4 句 + 各一句人话）：
  1. **预实例化非懒加载单例**：启动刷新时把所有默认单例 Bean 一次性提前建好（出问题启动就报错，不等用户第一个请求来了才炸）。
  2. **读取配置与环境（Environment）**：读 `application.yml`、环境变量、`@Value` 占位符解析、Apollo 配置注入（所以**我在 IoC 注解 `@Value` 里用到过“读配置”能力**）。
  3. **事件发布与监听**：`publishEvent` / `@EventListener` 观察者机制（依赖 ApplicationContext 实现事件多播器）。
  4. **国际化（MessageSource）与资源加载（ResourceLoader）**：按地区读提示文案、按 `classpath:`/`file:` 统一加载配置文件/文件资源；另外自动注册 `BeanPostProcessor`/`BeanFactoryPostProcessor`（ BeanFactory 原生要手动 register，ApplicationContext 启动时自动发现并注册执行——这是 `refresh()` 里干的活）。国际化用不到就别硬背，答“统一管理配置 Environment、事件机制、资源加载、自动注册扩展处理器”即可。
- **启动时 IoC 容器做了什么（题 19，我自己的复述已基本过关）**：启动时 IoC 容器先扫描包和导入自动配置/配置类 → 生成并注册 **BeanDefinition（类的“出生说明书”，记录类名、作用域、依赖谁、懒不懒加载等元数据）** → 对**非懒加载单例 Bean** 执行 **实例化（new 构造器）→ 属性注入（DI 塞依赖）→ 初始化（@PostConstruct 等）→ BPP 后置处理（有事务/AOP 注解则在这里生成代理对象）** → 全部放进一级缓存 `singletonObjects` → 容器就绪后交给 Web 容器（Tomcat 里的 `DispatcherServlet`）对接请求调用这些 Bean。

**一个 Bean 从注解到能处理请求的完整串讲（MES 实物链，我已成功复述一遍）**
- `ActivityController` 标了 `@RestController`（含 `@Component`）+ 在 `MesApplication` 的 `@ComponentScan("com.ncTeach.ims.mes")` 扫描范围内 → 容器扫描包时识别它的注解，**注册一个 BeanDefinition（不是当场就 new 完对象）** → 刷新容器阶段非懒加载单例触发实例化：`new` 出 Controller → 发现字段 `@Autowired ActivityService activityService`（`ActivityController.java:31-32`）→ 容器去 `ActivityService` 类型下找实现 `ActivityServiceImpl`（它自己也是 Bean，`@Service("activityService")` 于 `ActivityServiceImpl.java:33`），如果 ActivityService 还没创建就先把它 `new` 出来、注入它的 Mapper、跑它的初始化，再把 Service 的引用塞回 Controller 字段 → 执行 Aware / BPP 前置 / `@PostConstruct` 等初始化 / BPP 后置（有 `@Transactional` 或自定义切面则包成代理）→ 放入一级单例池 `singletonObjects` → Spring Boot 刷新收尾启动内嵌 Tomcat，注册 `DispatcherServlet` → 外部 HTTP 请求打进来，`DispatcherServlet` 找到 Controller 代理/实例处理请求。

### 6.4 AOP 与动态代理（题 20~24 ⭐，穿插 JoinPoint/权限/登录态）

**AOP 是什么、解决什么（题 20 ⭐ / 21 ⭐）**
- **标准定义（把我口误改过来的版）**：AOP（Aspect-Oriented Programming，**面向切面编程**）是把散布在各个业务方法里的**通用横切逻辑（日志、事务、权限、监控、缓存）抽离出来单独写成“切面（Aspect）”**，再通过**切点（Pointcut）表达式匹配**需要增强的方法，在**不修改业务源码**的前提下把这些逻辑**织入（Weave）**到目标方法前后执行。
  - 我说的“高可用方法”应改为 **“通用横切逻辑 / 公共逻辑”**（“高可用”是系统可用性架构术语，跟抽公共代码无关；我改口后的“横切逻辑 + 切点匹配”正确，再加半句“代理织入执行”就完整了）。
- **应用场景（题 21）**：事务管理（`@Transactional` 最经典）、操作/异常日志打印、权限校验、性能监控统计、缓存管理（`@Cacheable`）、`@Async` 异步、FC_MES 业务任务节点记录。
- **AOP 和登录态/权限到底用哪层？（MES 实勘结论，面试大亮点）**：
  - **全请求统一的登录态校验适合用 Spring MVC `HandlerInterceptor`（拦截器）**：MES 的登录鉴权就是 `McsInterceptor.preHandle()`（验 Bearer JWT、`McsContextHolder.setUser` 于 `:64`，请求结束 `afterCompletion` 于 `:77` 调 `removeUser` 清 ThreadLocal），在 `InterceptorConfiguration.java:31` 注册拦截 `/**/*`。
  - 为什么用 Interceptor `preHandle()` 而不是 AOP？因为登录态校验**只管 Controller 入口、不深入 Service 内部，而且直接管 HTTP 层参数（request/header）和“不通过就直接返回 401 不往下走”**，Interceptor 天生在 `DispatcherServlet` 链里干这个最合适（AOP 切面若切 Service 会切得更细或切偏）。
  - **具体某个按钮/某个方法的细粒度业务权限适合「自定义注解 + AOP」**；MES 现有的“菜单/资源权限”做法则另有实现：启动扫描时 `AccessBaseScanner.java:78-113` 扫描生成接口的 `accessKey`，运行时 `ResourceServiceImpl.checkPermission`（`:281-290` 按 userId/seatId/key 查库校验权限资源）——本质也是基于注解/资源标识做细粒度鉴权，只是校验代码放的位置不同。
  - 权限校验 AOP 傻瓜结构（我后来终于看懂的 `PermissionAspect` 例子）：
    ```java
    @Aspect @Component
    public class PermissionAspect {
        @Around("@annotation(requirePermission)") // 只拦截标了这个自定义注解的方法
        public Object check(ProceedingJoinPoint jp, RequirePermission requirePermission) throws Throwable {
            String userId = McsContextHolder.userId();        // 1. 拿当前用户（ThreadLocal）
            if (!hasPermission(userId, requirePermission.value())) {
                throw new PreFailedException("无权限");          // 2. 没权限：不调 proceed，直接抛异常拒绝！
            }
            return jp.proceed();                                // 3. 有权限：放行执行原方法（jp.proceed() 不能忘！）
        }
    }
    ```
- **`JoinPoint` 是什么参数、能干嘛（我回头追问的考点）**：
  - `JoinPoint`（连接点信息对象）由 Spring AOP 在拦截到方法时**自动传进我的切面通知方法参数**里，代表“当前被拦截的那一次方法调用现场”。
  - 它能拿到什么：`jp.getArgs()`（**方法的实际参数数组 `Object[]`**）、`jp.getSignature()`（方法签名，可拿到 `Method` 方法对象/方法名——强转 `(MethodSignature) jp.getSignature()` 后 `.getMethod()`，FC_MES `TaskNodeRecordAspect.java:181-182` 就是这么写的）、`jp.getTarget()`（**被代理的原始目标业务对象**，如 `ActivityServiceImpl` 实例）、`jp.getThis()`（**代理对象本身**）。
  - 拿它能干啥：①打印方法名与入参日志（`jp.getArgs()` 用 Jackson 序列化输出）②读方法上的自定义注解配置 ③结合参数做校验或拼 SpEL 表达式。
  - **参数校验怎么做通用（我当时问“每个方法参数都不一样怎么校验”）**：统一入参 DTO 时用 **Bean Validation（`@Validated` + `@NotNull`/`@NotBlank` 注解 + `BindingResult` 或抛异常）** 最标准；切面里如果硬读 `jp.getArgs()[0]` 反射校验也能写（按索引/类型取 DTO 对象再校验字段），**实际项目优先用注解参数校验而不是在切面里手写 if-else 查字段**。
  - `JoinPoint` vs `ProceedingJoinPoint`：普通前置通知 `@Before` 用 `JoinPoint`（只能看信息、不能调原方法）；环绕通知 **`@Around` 必须用 `ProceedingJoinPoint`**，因为它多了 **`proceed()`** 方法——**手动调用 `jp.proceed()` 才会真正放行执行目标业务方法**！忘记调 `proceed()` 业务方法根本不会跑（直接跳过目标方法，切面方法直接返回）；调两次 `proceed()` 业务方法会执行两次（小心）。
  - FC_MES 挑刺点（讲给面试官很显水平）：`TaskNodeRecordAspect.java` 用 `@AfterReturning`（默认记录业务成功后的节点）和 `@Before` 记录前置节点；`doRecordNode` 内部 `:163-168` 的 `catch (Exception e)` 注释写着“仅记录日志不影响主流程”，但代码里日志后又写了 **`throw new RuntimeException(...)`**——异常一抛出还是会把主流程炸断（若主流程外层有事务还会触发回滚）。这是“注释与代码不一致”的真实案例。

**Spring AOP vs AspectJ（题 22 ⭐）与反射（题 23）**
- **Spring AOP**：
  - 本质是**运行期动态代理**（在 Bean 初始化完成后由 BPP 包一层代理对象，目标类本身字节码没改）。
  - 只是**借用了 AspectJ 的注解风格**（`@Aspect`、`@Pointcut`、`@Before` 这些注解写法），**底层运行时并不是完整 AspectJ**。
  - **局限**：因为是代理，**只能拦截通过代理对象发生的调用** → **同类内部 `this.save()` 自调用绕过了代理对象**，直接调真实对象上的方法，**AOP 切面（事务）不会触发**。
- **AspectJ（完整版）**：
  - 实现方式是**字节码织入（Bytecode Weaving）**（编译期用 ajc 编译器织入、或类加载期用 Load-Time Weaving 改 `.class` 字节码），**直接改写了类本身的代码，不依赖代理对象**。
  - 因为切点逻辑直接织进了类的方法体内，所以 **`this.save()` 自调用也能被拦截**（不走代理），也不受 private 方法限制（AspectJ 能拦更细粒度点）。
  - 一句话对比记忆：**Spring AOP = 运行时代理（包一层外套，穿过外套才生效，this 不出门就没外套）；AspectJ = 编译/加载期字节码织入（直接改类本身，不依赖代理）。**
- **AOP vs 反射（题 23）**：**根本不是同一层的东西，不能做对比替代**。**反射是 Java 语言底层的一种机制/能力**（运行时动态获取类信息、new 实例、调方法）；**AOP 是一种编程范式/编程思想（面向切面抽公共横切逻辑）**，Spring AOP 在**实现过程中会用到反射**（创建实例、反射调方法、JDK 动态代理用 `Method.invoke`），但 AOP 不等于反射、反射也不是设计模式。类比：砖头和盖楼的“外观装修统一风格方案”。

**JDK 动态代理 vs CGLIB（题 24 ⭐，我已很熟，精修版本差异）**
- **JDK 动态代理**：JDK 自带（`java.lang.reflect.Proxy` + `InvocationHandler`），在运行期**动态生成一个实现目标接口的代理类 `$Proxy0`**（跟目标实现类实现**同一个接口**，像“兄弟关系”：`proxy instanceof 接口` 为 true，**`proxy instanceof 具体实现类` 为 false**）。调用流程：外部调代理方法 → 进入代理类的 `InvocationHandler.invoke(proxy, method, args)` → 里面写前后增强逻辑 + 用**反射 `method.invoke(target, args)`** 调原始目标方法。
- **CGLIB（Code Generation Library）**：第三方字节码库（底层用 ASM 生成类），在运行期**动态生成目标类的子类**（继承关系，像“儿子”：`proxy instanceof 目标类` 为 **true**），代理类**重写（Override）父类的方法**，在重写方法里加增强再调 `super` 或目标方法（用 MethodInterceptor 回调）。
- 限制与原因（我答对的口诀）：
  - **CGLIB 不能代理 `final` 类 / 不能重写 `final` 方法**（final 禁止继承/重写 → 门卫加不上）；**`private` 方法**子类不可见继承不到 → 拦截不到；**`static` 方法属于类不属于实例、不走实例动态多态分派** → 拦截不到。（`private/static/final` 为什么失效就一句话：“**子类继承不到或重写不了它，代理转发根本进不来**”。）
  - **JDK 动态代理只能代理接口方法**（它生成的类只实现接口、不继承我的实现类），且没有接口的类 JDK 代理直接报 `IllegalArgumentException`（提示类不是接口）。类没有接口时用 CGLIB。
- **Boot 2.x 默认变化（必考细节）**：Spring Framework 原生默认习惯是“有接口走 JDK，无接口走 CGLIB”；但 **Spring Boot 2.x 开始默认 `spring.aop.proxy-target-class=true`，强制优先用 CGLIB**（即使类实现了接口也用 CGLIB，好处是按具体类注入、做 `instanceof` 判断都不会翻车——这就是 `instanceof ActivityService` 与 `instanceof ActivityServiceImpl` 结果可能不同的考点；我们 MES 基于 Boot 2.0 早期版本未改配置）。
- **`InvocationHandler` vs `MethodInterceptor`**（我问过“都是反射调用吗”）：
  - `InvocationHandler` 是 **JDK 动态代理的回调接口**（`Proxy.newProxyInstance(loader, interfaces, invocationHandler)` 第三个参数），拦截到接口方法时调 `invoke()`，里面我**用 `method.invoke(target, args)` 反射**调原方法。
  - `MethodInterceptor` 是 **Spring AOP 的环绕拦截器接口**（CGLIB 代理回调链里的节点，也可用于 JDK 代理），参数 `MethodInvocation` 里有 `.proceed()` 放行（Spring 内部再去决定反射还是直接方法句柄调目标）。**核心记忆：都是“拦截器链条中间的一环”，JDK 原生那个回调接口叫 InvocationHandler，Spring 包了一层的拦截器接口叫 MethodInterceptor。**
  - 代理对象是怎么来的？**运行时动态生成的类**（不是编译我项目时 javac 提前生成好放在 src 里的；JDK 代理用字节码生成 `$Proxy0`，CGLIB 用 ASM 写字节码到内存再 ClassLoader defineClass）。
- **手写 IoC/代理实验锚点**：`lab/DesignPatternsDemo.java` 里的 `TransactionProxy.wrap`（`Proxy.newProxyInstance` + `method.invoke(target, args)`）和 `lab/ProxyDemo.java`（兄弟 `$Proxy0` vs 儿子继承 CGLIB 演示）保留备用。

### 6.5 声明式事务（题 25~29，含 11-27 自调用闭环与隔离级别）

**事务作用与回滚规则（题 25 ⭐）**
- **作用**：保证一组数据库操作作为一个整体具备**原子性**——要么全部成功提交（commit），要么全部撤销回滚（rollback），不会出现“扣了库存但订单没建出来”这种写一半的数据不一致。另外维护一致性（Consistency）、隔离性（Isolation）、持久性（Durability）即 ACID 其余三性（注意：**“回滚保证原子性”是对的，不要把回滚本身叫成原子性**）。
- **默认回滚哪些异常（重要）**：Spring 声明式事务默认只对 **`RuntimeException`（运行时异常）和 `Error`** 回滚；对**受检异常（Checked Exception，如 `IOException`、`SQLException`）默认不回滚**（历史兼容 EJB 规范遗留：受检异常被视作“可预期的业务结果”）。
- 所以我们 MES 代码里大量显式写的 **`@Transactional(rollbackFor = Exception.class)`**（如 `ActivityServiceImpl.java:54`）：作用就是**把回滚范围扩展到所有 Exception（包含受检异常）**，任何异常都回滚。
- **MES 里抛的到底是 Exception 还是 Error（我专门让我去查的）**：MES 业务校验失败抛的是 **`PreFailedException`**（如库存不足、单据状态不对抛的业务异常），继承链实勘：`PreFailedException → BaseApplicationException → RuntimeException`——**它是 RuntimeException 的子类，不是 Error**！所以默认情况它就会触发回滚（当然我们还是显式加了 `rollbackFor = Exception.class` 更稳）。`Error` 指 OOM 那种 JVM 致命错误。
- **`rollbackFor` 还可以配 `noRollbackFor`**：指定某些异常即使抛出也不回滚（如特殊业务确认码）。配置属性 `rollbackFor = {Exception.class, ...}` 大括号多个类。

**声明式事务实现原理与链（题 26）**
- **真正执行开事务/提交/回滚的是谁**：是 **`PlatformTransactionManager`（事务管理器接口，具体实现如 `DataSourceTransactionManager`、JpaTransactionManager）**。它底层真正对数据库干的事是拿到 JDBC `Connection` 执行 **`setAutoCommit(false)`（开启事务）→ 成功 `commit()` / 异常 `rollback()`**——**事务提交回滚最终是数据库和 JDBC 连接在执行，代理本身不会回滚数据库**。
- 口诀：**“便签（`@Transactional` 注解）自己不动手”**。
- 完整调用链（背死这条链）：
  **业务请求调 Service → 代理对象（CGLIB/JDK）拦截 → 执行事务拦截器 `TransactionInterceptor`（方法前后织入拦截逻辑：这里不是 `Inspector`，我口误打错过一次）→ 读取方法上的 `@Transactional` 属性（传播级别、回滚规则、超时、只读）→ 调用 `PlatformTransactionManager`（`DataSourceTransactionManager`）→ 从连接池拿 JDBC Connection 开启事务（并把 Connection 绑定到当前线程的 `ThreadLocal` 里，如 Spring 的 `TransactionSynchronizationManager`，保证同一事务里的多个 Mapper 用同一个 Connection）→ try { 执行真实业务方法（里面的 MyBatis Mapper SQL 全用同一线程绑定的 Connection 执行）} catch(异常) { 判断 rollbackFor 匹配则回滚，不匹配则提交 } finally { 提交 commit 或回滚 rollback → 恢复自动提交 → 解绑并归还连接给连接池 }**。
- 对象级 vs 方法级（我 11-30 绕过的点）：代理加在**整个 Bean 对象**上（给 Bean 包一件外套），但**每次进代理方法时会按当前调用的具体方法查有没有 `@Transactional`**（方法上的注解优先于类上的；类上标则该类所有 public 方法默认生效）。

**`@Transactional` 失效场景全清单（题 27，面试必考）**
1. **同类内部 `this` 自调用**（如 `createOrder()` 无注解，内部 `this.saveOrder()` 调标了 `@Transactional` 的方法）：
   - 原因：事务加在**代理对象**上，`this` 指向**真实原始对象**（没穿代理外套），自调用时调用栈根本**没有进入 `TransactionInterceptor`**，所以 `saveOrder` 上的注解**不会被拦截执行**（不是“createOrder 的事务没开成”，是 `saveOrder` 的事务拦截压根没发生）。
   - **重要精修点（我后来答对的）**：如果**外层 `createOrder` 本身标了 `@Transactional` 且是外部通过代理调进来的**，外层代理已经开好了事务，那 `this.saveOrder()` 虽然不触发新的事务注解拦截，但**仍然跑在外层已开启的事务里**——所以回滚依然有效！真正“事务完全失效不回滚”指的是**外层方法没事务、只有内层 saveOrder 标了注解**这种情况。面试一定要把这个边界说清，别一刀切说“有自调用就不回滚”。
   - **三种改法及各自限制**（我独立答对前两种）：
     ① **拆到另一个 Bean 注入后调用**（最推荐，干净解耦）：`otherService.saveOrder()` 走别的 Bean 的代理 → 拦截生效。限制=需要新建/挪动类。
     ② **在外层方法 `createOrder` 上也加上 `@Transactional`**（常用省事）：外层经代理进来事务已开启，内层 SQL 加入当前线程事务。限制=**事务范围变大变长（锁和连接占用时间变久），且 `saveOrder` 自己声明的事务配置（如独立传播级别/超时）不再单独生效**（我挂回测点：改法限制容易漏）。
     ③ **自注入自己的代理 / `AopContext.currentProxy()`**：注入自己代理对象再调（或 `((ServiceImpl) AopContext.currentProxy()).saveOrder()`，后者需开 `exposeProxy=true`）。限制=代码丑、耦合 Spring API 或循环自引用。
2. **对象不是 Spring 管理的 Bean（自己 `new` 出来的）**：没走 Spring 创建 → 没有代理对象 → `@Transactional` 完全白写（`new ActivityServiceImpl()` 上标 `@Transactional` 一样不生效）。
3. **方法修饰符不支持**：默认声明式事务只拦截 **`public`** 方法。`private` 方法外部代理根本调不到（且 CGLIB 子类不可见重写）；**`static` 方法属于类不走实例多态拦截不到；`final` 方法 CGLIB 子类不能重写拦截不到**。
4. **异常被 `try-catch` 吞掉，方法正常返回**（高频实战坑）：我在方法里 `try { ... } catch (Exception e) { log.error("...", e); }` 没有把异常继续 `throw` 出去 → 事务代理拦截器只看到方法**正常 return**（它抓不到已被我吃掉的异常）→ **执行 commit 提交事务**！正确做法：catch 后要么 `throw` 出去（或包装成 RuntimeException 再抛），要么代码里手动 `TransactionAspectSupport.currentTransactionStatus().setRollbackOnly()` 标记回滚。
5. **抛出的是受检异常但未指定 `rollbackFor`**：默认 `RuntimeException`/`Error` 才回滚，`throw new IOException(...)` 或 `SQLException` 会**正常提交**（加上 `@Transactional(rollbackFor = Exception.class)` 解决）。

**传播机制（题 29，⭐）与隔离级别（题 28）**
- **隔离级别（题 28，Spring 有 5 档，MySQL 篇会再深刷）**：
  - Spring 隔离级别常量：`DEFAULT`（**Spring 默认就是这个：跟随底层数据库的默认隔离级别**）、`READ_UNCOMMITTED`、`READ_COMMITTED`、`REPEATABLE_READ`、`SERIALIZABLE`。
  - MySQL **InnoDB 默认隔离级别 = REPEATABLE READ（可重复读，RR）**（Oracle/SQL Server 默认是 READ COMMITTED 读已提交）。所以 Spring 配 `DEFAULT` 在 MySQL 里跑的就是 RR。
  - 四种隔离级别与三种读问题对应表（为 MySQL 篇打底）：

| 隔离级别 | 脏读（读到别人未提交的数据） | 不可重复读（同一次事务里两次读**同一行内容**不同） | 幻读（同一次事务里两次按同条件读，**多出/少了行**——“幻影行”） |
|---|---|---|---|
| READ UNCOMMITTED（读未提交） | 会出现 | 会出现 | 会出现 |
| READ COMMITTED（读已提交） | 避免 | 会出现 | 会出现 |
| REPEATABLE READ（可重复读，MySQL 默认） | 避免 | 避免（InnoDB 靠 **MVCC 快照读**避免不可重复读） | **普通快照读下避免大部分幻读**（MVCC），但当前读（`for update`）需靠**间隙锁/临键锁 Next-Key Lock**解决——具体留小林 MySQL 事务与锁篇深学 |
| SERIALIZABLE（串行化） | 避免 | 避免 | 避免（读写全加锁，性能最差） |

  - 我自己区分的三句已经很准：**脏读=读到另一个事务未提交的修改；不可重复读=同一事务两次读（同一行）内容不一样；幻读=同一事务两次读（按同一范围条件）条数不一样（别的已提交事务插入了新行）**（注意不可重复读侧重“内容变了或行没了”，幻读侧重“新增幻影行”，范围不同）。MVCC 是什么（多版本并发控制，用历史快照让读不加锁）留到小林 MySQL 事务篇正式展开。

- **事务传播行为（Propagation）——解决“方法 A 调方法 B 时，B 的事务边界怎么算”**
  - 它**跟“走不走代理对象”是两回事**（我走不走代理决定“传播行为配置生不生效、事务有没有被拦截到”；已经生效的拦截后，B 用哪种传播行为是**注解里 `propagation` 参数**决定的——我曾把“会不会生效”和“加入还是新建”混在一起答成由走不走代理决定，已纠：B 会不会生效看走没走代理；生效之后按 B 的 `propagation` 档执行）。
  - 最常用的两档（我已掌握）：
    - **`REQUIRED`（默认）**：**有当前事务就加入当前事务一起跑，没有就新建一个事务**。所以外层 A 有事务、B 是默认 `REQUIRED` → B 加入 A 的事务，用同一个 Connection，A 回滚会连累 B 一起回滚（外层加注解改自调用有效靠的就是 `REQUIRED` 这条）。
    - **`REQUIRES_NEW`**：**挂起（Suspend）当前已有事务（A 的事务先挂起来不用），B 自己另开一个全新的独立事务、用一个新的数据库连接执行；B 执行完（提交或回滚）后恢复外层 A 的事务继续**。业务意义：典型如“**独立记录操作日志/审计流水**”——主业务 A 最后回滚了，但日志已经在 B 的独立事务里提交了，**日志照样保留不会因为 A 回滚而丢失**。
      - 面试高频追问坑 1：**B 已提交、外层 A 随后回滚 → B 提交的数据不会跟着回滚**（因为它在另一个连接、另一个事务里已经提交了）。
      - 坑 2：外层 A 持有某些 DB 行锁，B 用**新连接**要去改同一批行或同一张表需要锁 → 外层 A 在等同线程的 B 跑完，B 的新事务又在等 A 释放锁 → **同一线程自己等自己形成数据库死锁**（尤其 REQUIRES_NEW 写同表时留意）。
  - 其余 5 档一句话速记（认识名字+半句意思即可）：
    - `SUPPORTS`：支持当前事务——**有事务就随它用，没事务就不用事务**直接跑。
    - `NOT_SUPPORTED`：**不支持事务——有当前事务就挂起它，自己以非事务方式跑**。
    - `MANDATORY`：**强制必须已有事务**——有则加入，**没有当前事务直接抛异常**（不自己新建）。
    - `NEVER`：**强制必须没有事务**——有当前事务**直接抛异常**，没有就自己非事务跑（MANDATORY 的反面）。
    - `NESTED`：**嵌套事务**——如果当前已有事务，则在当前事务内部开一个**保存点（Savepoint）**：内层出错回滚只回滚到保存点（不影响外层已做的部分），如果外层后来回滚还是会带着内层一起滚。与 `REQUIRES_NEW` 区别：NESTED **跟外层共用一个物理事务/连接（靠 Savepoint 局部回滚）**，REQUIRES_NEW **是完全独立的物理新事务（挂起外层）**。

### 6.6 Spring MVC、REST 与请求完整流程（题 30~32）

**MVC 核心组件与职责（题 30）**
- MVC 三层职责（修正我早期说法）：`Controller`（控制层：接收请求参数、调用业务逻辑、返回结果，不写 SQL 不直接画页面）、`Service/Model`（模型层：封装业务数据和业务处理逻辑，跟数据库 Mapper 交互）、`View`（视图层：传统项目里负责渲染 HTML 页面呈现数据，如 JSP/Thymeleaf；**前后端分离 REST 接口里返回的不是“页面 View”，而是 JSON 数据**，由消息转换器写响应体——View 的职责从“画 HTML”变成了“序列化 JSON”）。
- **MVC 核心三剑客组件分工**（我后来背对的一句话版）：
  - **`HandlerMapping`（处理器映射器）**：根据请求 URL（如 `/save`）+ HTTP 方法找到**具体要调哪个 Controller 的哪个方法**（返回 `HandlerExecutionChain`：执行器方法 + 匹配到的拦截器列表）。
  - **`HandlerAdapter`（处理器适配器）**：**负责解析请求参数并真正调用找到的那个 Controller 方法**（把 URL 参数/JSON body 转成 Java 方法形参对象，反射调方法）。
  - `ViewResolver`（视图解析器）：传统 MVC 把逻辑视图名解析成具体物理视图（如 JSP 路径）并渲染页面；**`@RestController` 接口返回 JSON 时根本不走 `ViewResolver`**（走 `HttpMessageConverter`），所以不要把它塞进 REST 接口的主链路里。
- 为什么有了 URL 还要 `HandlerMapping` 和 `HandlerAdapter` 两个（我答对的点）：`DispatcherServlet` 是总指挥但它自己不懂每个 Controller 千奇百怪的方法签名（参数是 String、对象、HttpServletRequest？）——它只知道请求 URL；`HandlerMapping` 帮它按 URL 找到方法，`HandlerAdapter` 这个“转接头”帮它把 HTTP 请求适配解析成方法参数并完成调用，**DispatcherServlet 一行业务代码都不用改就能支持不同写法 Controller**（呼应设计模式适配器！）。

**MVC 完整请求流程链（题 31，⭐，我已背熟，按下面这一版复习）**
```
浏览器/前端发 HTTP 请求
  → ① Tomcat 接收请求（连接器 Connector 监听端口，从工作线程池分配一个工作线程处理）
  → ② 进入 Filter 过滤器链（编码、跨域、安全过滤器等）
  → ③ 交给 DispatcherServlet（Spring MVC 核心前端控制器，统一调度入口）
  → ④ 问 HandlerMapping：根据请求 URL 找具体的 Handler（Controller 的某个方法）+ 拦截器列表
  → ⑤ 执行拦截器的 preHandle()（如权限/登录预处理；任一返回 false 则后续不执行直接结束）
  → ⑥ 交给 HandlerAdapter：解析方法参数（@PathVariable/@RequestParam/@RequestBody → HttpMessageConverter 把 JSON 反序列化成 Java 对象）并调用 Controller 方法
  → ⑦ Controller 调用 Service 业务逻辑（Spring 容器里注入的 Bean；如有 @Transactional 在此走事务代理）→ Service 调 Mapper 操作数据库
  → ⑧ 方法返回对象，HandlerAdapter 交回 DispatcherServlet；若是 @RestController，由 HttpMessageConverter（Jackson）把返回值对象序列化成 JSON 写入响应体（标了 @ResponseBody 同理）
  → ⑨ 执行拦截器 postHandle()（异常时触发 HandlerExceptionResolver：@ExceptionHandler / @ControllerAdvice）
  → ⑩ DispatcherServlet 渲染/写出响应，执行拦截器 afterCompletion()（请求彻底完成后的清理工作，MES 在这里清掉 ThreadLocal 里的用户 McsContextHolder）
  → ⑪ Tomcat 把 HTTP 响应返回给前端。
```
（MES 链路里我记熟了这条链，面试时**挑 ④⑤⑥⑧ 展开讲组件名**就够拿分，不用 11 步全背——简版：`Tomcat 收请求 → Filter → DispatcherServlet → HandlerMapping 找方法 → 拦截器 preHandle → HandlerAdapter 解析参数并调用 Controller → Service/Mapper → HttpMessageConverter 转 JSON → afterCompletion 收尾 → Tomcat 返回响应`。）

**RESTful 接口与三种参数怎么取（题 32）**
- **RESTful 风格核心**：用 URL 表示“资源”（名词，如 `/orders/{id}`、`/activityLog`），用 **HTTP 方法表示对资源的操作动作**：`GET` 查、`POST` 新增、`PUT` 整体更新、`DELETE` 删除（而不是所有接口都写成 `/queryOrder.do` `/deleteOrder.do`）。`@GetMapping/@PostMapping/@PutMapping/@DeleteMapping` 对应四种方法，类上 `@RestController` 统一以 JSON 返回。
- **@RestController 和 @Controller 区别**：`@Controller` 默认返回视图（配合 ViewResolver 找页面，方法返回 String 是视图名）；`@RestController` = `@Controller` + `@ResponseBody`，方法返回值**直接序列化成 JSON 作为响应体**，不走 ViewResolver。
- **三种取参注解精确区分**（MES 实物）：
  - **`@RequestParam`**：取 **URL 查询参数（`?` 后面的 key=value）或表单字段**。MES 实物 `ActivityLogController.java:32`：`@PostMapping("/activityLog/log")` 方法签名 `(@RequestBody ActivityLogInfo info, @RequestParam String transactionId)`——前端调 `/activityLog/log?transactionId=xxx`，JSON body 进 `info`，URL `?transactionId=` 进 `transactionId`。
  - **`@PathVariable`**：取 **URL 路径里花括号 `{xxx}` 占位符的值**。MES 实物 `ActivityLogController.java:36-37`：`@GetMapping("/activityLog/listActivityLog/{lot}")`，前端调 `/activityLog/listActivityLog/LOT2026001`，`{lot}` 占位符被路径段 `LOT2026001` 替换，映射进 `@PathVariable String lot` 参数里。以前没印象是因为 MES 老接口大多写死路径传 body 或 `@RequestParam`，RESTful 规范 URL 里带主键 ID 很常见（如 `GET /users/{id}`）。
  - **`@RequestBody`**：取 **HTTP 请求体 Body（JSON）**，用 `HttpMessageConverter`（Jackson）反序列化成 Java 对象（`ActivityController` `/save` 上 `@RequestBody` 用法同此）。
  - 一句话区分（我自总结的对）：`@RequestParam` / `@PathVariable` 都是把请求里的值解析进方法参数（一个从 query/form 取，一个从 URL 路径取），`@RequestBody` 把 JSON 请求体整体反序列化成对象；而 **`HttpMessageConverter`（响应方向）负责把返回的 Java 对象转换成 JSON 响应给前端**。

### 6.7 Spring Boot、自动配置、启动原理与 Cloud（题 33~41）

**介绍 Spring Boot（题 33，⭐）与 Boot vs MVC / Boot vs Spring（题 37/38）**
- **精练版（我修正后的口径）**：Spring Boot **是基于 Spring 的一套“快速搭建与自动配置框架/脚手架”**，**不是替代 Spring 的新 IoC 容器**（底层 IoC 还是 Spring 的 ApplicationContext）。它解决的核心痛点是 **Spring/SpringMVC 时代 XML 配置繁琐、版本依赖冲突多、还要额外安装配置外部 Tomcat Web 服务器再部署 war 包（后端服务与 Web 服务器割裂）**。靠两大杀手锏：**自动配置（Auto-configuration）+ 起步依赖（Starter）简化搭建配置**，以及**内嵌 Web 服务器（内嵌 Tomcat）实现一个 `main` 方法直接 `java -jar` 独立运行 jar 包**。
- 三组对比一句话（把我说反的一次修正回来）：
  - **Boot vs MVC**：**Spring Boot 内嵌了 Web 服务器（默认 Tomcat）并提供自动配置把它和后端整合好**；**Spring MVC 本身只是一套 Web MVC 框架（包含 DispatcherServlet 等应用组件），本身不带服务器，不能独立监听端口启动**（必须跑在 Tomcat 这类容器里）。记“Boot 内嵌 Tomcat、SpringMVC 只是组件”。
  - **Boot vs Spring**：**Spring Boot 是基于 Spring（内嵌了 Spring 的 IoC 容器）做的快速开发整合包**，简化 Spring 的搭建、配置与启动部署；**Spring 是底层容器与生态大框架本身**，Boot 没有另造一套 IoC。记“SpringBoot 内嵌了 Spring”（我曾把 Boot vs MVC 说成“SpringBoot 内嵌了 Spring”，已对应归位）。

**Spring Boot 自动配置原理（题 34，⭐——我已攻克的硬骨头）**
- 先分清概念（我拿分的金句）：**自动装配（DI/`@Autowired`）是把 Bean 注入到字段里；Spring Boot 的自动配置（Auto-configuration）是启动时自动判断往容器里注册哪些 BeanDefinition（哪些 `@Configuration` 生效、哪些 Bean 该创建）**。
- **主入口链路**：
  1. 启动类上的 **`@SpringBootApplication`** 是个组合注解，三合一：**`@SpringBootConfiguration`**（本身就是 `@Configuration`，标记这是配置类）+ **`@EnableAutoConfiguration`**（开启自动配置总开关）+ **`@ComponentScan`**（默认扫描启动类所在包及其子包）。
  2. `@EnableAutoConfiguration` 内 `@Import(AutoConfigurationImportSelector.class)` 会收集所有候选自动配置类的全限定类名。
  3. **去哪找候选类？**（我项目 Spring Boot 2.0.x 走这条）：**读取 jar 包里的 `META-INF/spring.factories` 文件**，找 key 为 **`org.springframework.boot.autoconfigure.EnableAutoConfiguration`** 对应的那一串配置类全名。
     - **文件格式长什么样**（我要求看过真实例子，已从我本机 `.m2` 抽出存到 `lab/idea-open-demo/`）：
       - 是 Java `.properties` 格式的 **`key=value`**（**不是 xml、不是注解**）；
       - key 就是 `EnableAutoConfiguration` 全类名，value 是逗号 `,` 分隔的一长串 `@Configuration` 类名，行尾用 **`\`（反斜杠）做续行符**表示下一行还是同一个 key 的值。
       - 实抽样本（`spring-boot-autoconfigure-2.0.4.RELEASE.jar` 里有 `org.springframework.boot.autoconfigure.jdbc.DataSourceAutoConfiguration`、`...servlet.ServletWebServerFactoryAutoConfiguration` 等上百个）。
       - 版本差异补一句（面试加分）：**Boot 2.7 开始逐步迁移、Boot 3.x 起改放在新文件 `META-INF/spring/org.springframework.boot.autoconfigure.AutoConfiguration.imports` 里**，不再需要 `spring.factories`；老项目（我 MES）看 `spring.factories` 即可。
  4. **候选类不是拿来全注册的——要过滤**：自动配置类上带一堆 **`@Conditional` 条件注解**：
     - `@ConditionalOnClass`：classpath 里存在某个类才生效（比如我 classpath 有 Druid、有 MyBatis，才装配数据源/MyBatis 相关配置）；
     - `@ConditionalOnMissingBean`：**容器里当前没有这个类型的 Bean 才生效（我自己配了它就让位，绝不抢我的配置）**——这就是为什么我自己写 `RedisConfig` 自定义 `RedisTemplate` 后，Boot 默认那个 `RedisTemplate` 就不生成了（MES `RedisConfig.java:28-45` 自定义 String key + Jackson value 序列化的 RedisTemplate 就是实战例证）；
     - `@ConditionalOnProperty`：配置文件里指定属性等于某值才生效；
     - 外加启动类 `@EnableAutoConfiguration(exclude = DataSourceAutoConfiguration.class)` **显式排除**机制（如我们 `ImpApplication` 启动类就 `exclude` 排除了数据源自动配置，防止没配数据源时启动报错）。
  5. **通过过滤后，这些 `@Configuration` 类被当作配置类处理**，里面每个 `@Bean` 方法或组件扫描到的类都会**注册成 `BeanDefinition` 放进容器的 BeanDefinition 表**，之后跟其他 Bean 一样走实例化、属性注入、初始化流程生成实例。同时 `spring.factories` **不靠 `@ComponentScan` 扫描 jar 包目录**（启动类的 `@ComponentScan` 只扫我自己的包 `com.ncTeach...`），它相当于**集中读清单批量 `@Import` 这些配置类**——这就是 jar 里的配置类不在我扫描包内却能进容器的原理。

**一个配置类进 IoC 容器的 4 条路（题 35 岔问总结，必背）**
jar 包里的 `@Configuration` 或我自己项目里不在启动类扫描包下的配置类（如 `WebCommonConfig`），进容器只有 **4 条路**：
1. **包扫描（`@ComponentScan` / `@SpringBootApplication` 自带）**：类上有 `@Component`/`@Service`/`@Configuration` 且在扫描路径内。
2. **显式 `@Import(XxxConfig.class)`**：在配置类/启动类上直接导入。
3. **`@EnableXxx` 注解内部藏着 `@Import`**（Spring 生态最常见的“开关式注解”套路）：
   - 我项目 MES 的真实例子：
     - `EnableExceptionHandler.java:22` 里写的就是 **`@Import({ExceptionHandlerConfig.class, WebCommonConfig.class})`** —— 所以 `WebCommonConfig` 不在我的扫描包里，但启动类标了 `@EnableExceptionHandler`，它就被 `@Import` 带进来了！
     - `MesApplication` 上 `@EnableMCSClient` → 内部 `@Import` 导入拦截器配置类，把 `McsInterceptor` 等注册进容器（`ims-imp-service` 没加 `@EnableMCSClient`，所以它就没被拦截——**不是全局拦截，是哪个服务开注解哪个才有**）。
     - `@EnableApolloClient` → 内部 `@Import(ApolloClientAutoConfiguration.class)`；而 `@EnableApolloConfig("application")` 导入 `ApolloConfigRegistrar`（一个 `ImportBeanDefinitionRegistrar` 动态注册 BeanDefinition），它把配置里的 Apollo **namespace（命名空间，我们配的是 `"application"` 这个 namespace 名，不是应用名“MES-SERVICE”）** 拉下来转成 Spring 属性源，让 `@Value` 能读到 Apollo 的值。
     - **为什么 `@EnableFeignClients` 必须手动加？** 本机 `spring-cloud-openfeign` 的 `spring.factories` 里确实有 `FeignAutoConfiguration`，**但 `FeignAutoConfiguration` 只管 Feign 基础组件、不扫描注册我写的 `@FeignClient` 接口**（`@FeignClient` 接口没有 `@Component`，光靠包扫描扫不出来，需要 `FeignClientsRegistrar` 扫描并把每个接口注册成 `FeignClientFactoryBean` 动态代理）——所以必须靠 `@EnableFeignClients` 上的 `@Import(FeignClientsRegistrar.class)` 触发接口代理注册。Eureka 的自动配置则大多已在 `spring.factories` 里自带好了。
4. **`META-INF/spring.factories`（Boot 2.x 自动配置入口）**：所有第三方 Starter 自动配置类靠这条路进来。
- 所以启动类上标那么多 `@EnableXxx` 的原因（我当时问“为什么不用 spring.factories 全包”）：①很多 `@EnableXxx` 是**框架的可选功能开关**，默认不该替我打开（如 `@EnableAsync` 默认不开异步、`@EnableCaching` 默认不开缓存、`@EnableScheduling` 默认不开定时），开发者显式加注解等于明确表态“我要这个功能”；②有些需要传**自定义属性/参数**（如 `@EnableApolloConfig("application")` 指定 namespace、`@MapperScan("...")` 指定要扫的 Mapper 包和 `sqlSessionFactoryRef`），`spring.factories` 静态清单没法替我传每个项目不同的参数；③公司内部模块如果压根没写 `spring.factories`（如我们内部 Apollo 模块 `ims-apollo` 实测没有 `spring.factories`），那就只能靠 `@EnableXxx`+`@Import` 或扫描进来。
- **自定义 Starter 怎么做（题 35，⭐）**：核心两步——**①写一个 `@Configuration` 自动配置类（可用 `@ConfigurationProperties` 绑定 `starter.xxx` 前缀配置属性 + `@Bean` 暴露核心组件）②给它一个被发现的入口**：要么按 Boot 规范把配置类名写进 `META-INF/spring.factories` 的 `EnableAutoConfiguration` key 下（业界标准 Starter 做法）；要么自己定义一个 `@EnableXxx` 注解，里面用 `@Import(AutoConfig.class)` 导进配置类（非标准但代码内部常用）。条件装配加 `@ConditionalOnClass`/`@ConditionalOnMissingBean` 防覆盖用户自定义配置。

**MyBatis 是怎么进 IoC、怎么干活的（我的实勘岔问——别把 JdbcTemplate 和 MyBatis 搞混）**
- 我曾问“我的 MES 里 MyBatis 的 Mapper 是怎么用上 JdbcTemplate 的” → **实勘结论：ZZ_MES / FC_MES 的 Java 业务代码里根本没用到 `JdbcTemplate`（搜索使用数为 0）！**
  - `JdbcTemplate`（Spring JDBC 提供的操作模板）和 **`MyBatis`（第三方 ORM 框架）是并列关系、不是包含关系**——Spring Boot 数据访问既可以用 Spring 自家的 `JdbcTemplate`，也可以用 MyBatis，两者都操作数据库、都接同一个 DataSource，但 MES 选的是 MyBatis。
  - 我项目里真正的调用链（实勘行号）：
    - `MysqlSqlConfig.java:21` 标了 **`@MapperScan(basePackages = ..., sqlSessionFactoryRef = "MesSessionFactory")`**（MyBatis-Spring 提供的注解，`@Import` 导入 `MapperScannerRegistrar`，把扫描到的 `ActivityMapper` 接口注册成 `MapperFactoryBean`）；
    - `MybatisConfig.java:47-51`（`@Configuration`）里 `@Bean(name = "MesSessionFactory")` 创建了 **`SqlSessionFactory`（底层由 `SqlSessionFactoryBean` 工厂构建）**，绑定了 **`MesDataSource`**（`@Qualifier("MesDataSource")` 注入数据源）、mapperLocations（`ActivityMapper.xml`）、分页插件 `PageInterceptor`；`:40` 注册 `@Primary @Bean(name = "MesTransactionManager")` 的 **`DataSourceTransactionManager`** 管理事务（另外 `:72`/`:79` 还给第二个数据源配了 `SecondTransactionManager` 和 `SecondSessionFactory` 实现多数据源隔离）；
    - 启动时 MyBatis-Spring 为每个 Mapper 接口（如 `ActivityMapper`）**用 JDK 动态代理生成代理 Bean 放进 IoC 容器**（这就是 `@Mapper` / `@MapperScan` 生成的 Bean）；
    - Service 里 `@Autowired ActivityMapper` 注入的是这个 **Mapper 代理** → 调用接口方法（`ActivityMapper.xml:61`/`:35` 里定义的 SQL）→ 代理根据 `MapperProxy` 找到对应的 `MappedStatement`，通过 `SqlSessionFactory` 打开 `SqlSession` 并从 `MesDataSource`（Druid 池）借连接执行 SQL（并把 XML 查出的列映射成 Entity 对象，利用反射填充 private 字段）。事务提交/回滚统一由 Spring 的 `MesTransactionManager` 管。

**Spring Boot 启动原理（题 36，⭐——含我指定的背诵精简版与 ASCII 流程图）**
- **完整链**：
  1. `main` 里执行 `SpringApplication.run(MesApplication.class, args)`。
  2. **准备 `Environment`（环境对象）**：读取命令行参数、系统属性、`application.yml`（加载 profile）、Apollo bootstrap 阶段提前拉取的远端配置也在这里进入 Environment → 随后创建 `ApplicationContext`（IoC 容器）并准备 `SpringApplicationRunListener` 等监听器。
  3. **容器刷新 `refreshContext()`（核心）**：
     - 扫描配置（`@ComponentScan` 扫业务包 + `@EnableAutoConfiguration` 从 `spring.factories` 加载并条件过滤自动配置）→ 把业务 Bean 和自动配置 Bean 的 **BeanDefinition 全部注册**进容器；
     - **实例化所有非懒加载单例 Bean → 依赖注入 → 初始化（Aware/@PostConstruct 等）→ BPP 后置生成 AOP 代理 → 放入一级缓存**；
     - **`finishRefresh()` 收尾阶段：启动内嵌 Web 服务器 Tomcat（创建并启动 ServletWebServer，监听端口、注册 DispatcherServlet）**。
  4. **容器刷新完成后**：回调 **`ApplicationRunner` / `CommandLineRunner`**（很多系统启动后预热缓存/数据初始化写这里），随后发布 **`ApplicationReadyEvent`（应用就绪事件）**（标志 Spring Boot 启动流程彻底完成、可以对外提供服务了）。
  5. **`run()` 方法返回** `ApplicationContext` 引用给 `main` 方法结束（**注意：Tomcat 在 `run()` 返回之前就已经启动并开始监听端口了**，因为 `run()` 里有线程在跑、Tomcat 的非守护线程维持 JVM 进程不退出）。
- 我指定的精简背诵版（可直接照念）：
  > “Spring Boot 启动就是 `SpringApplication.run()`：先**准备 Environment 环境**（读配置文件、远端配置如 Apollo）→ 创建并**刷新 IoC 容器**：扫描业务包和读取 `spring.factories` 自动配置，**注册 BeanDefinition**，然后完成**非懒加载单例的实例化、依赖注入、初始化和 AOP 代理**；最后在刷新收尾阶段**启动内嵌 Tomcat、注册 DispatcherServlet 监听端口** → 容器刷新完执行 **ApplicationRunner**，发布 **ApplicationReadyEvent**，`run()` 返回。Tomcat 是在 `run()` 返回之前就启动好的。”
- ASCII 流程图（对应上面文字）：
```
main()
 └─ SpringApplication.run()
     ├─ 1. 准备 Environment（yml / 系统变量 / Apollo bootstrap 配置）
     ├─ 2. 创建 IoC 容器并 refresh()：
     │     ├─ 扫描包 + spring.factories 自动配置（@Conditional 过滤）→ 注册 BeanDefinition
     │     ├─ 非懒加载单例：实例化 → 属性注入 → 初始化 → BPP 后生成 AOP 代理 → singletonObjects
     │     └─ finishRefresh()：启动内嵌 Tomcat（监听端口）+ 注册 DispatcherServlet
     ├─ 3. 调 ApplicationRunner / CommandLineRunner
     ├─ 4. 发布 ApplicationReadyEvent（就绪事件）
     └─ 5. run() 返回 ApplicationContext（此时 Tomcat 早已开始监听请求）
```

**Spring Cloud 核心组件（题 39）**
- 定位：**Spring Cloud 是做微服务分布式系统的工具集**——目标是把服务之间的远程调用与协作做得像调本地接口一样方便，并解决分布式环境下的服务发现、配置管理、流量治理问题。
- **核心六件套（我自己归纳出来、我补了链路追踪的版）**：
  1. **注册中心（如 Eureka / Nacos）**：服务启动去注册自己 IP:端口，消费者从注册中心拉服务列表（MES 用的 Eureka）。
  2. **配置中心（如 Spring Cloud Config / Apollo / Nacos Config）**：集中管理各微服务配置，支持动态下发刷新（我们用 Apollo 替代了 Spring Cloud Config）。
  3. **负载均衡（如 Ribbon / Spring Cloud LoadBalancer）**：一个服务名后面有多台实例，按策略（轮询、随机、权重）挑一台去调（Ribbon 在客户端侧）。
  4. **远程服务调用（`@FeignClient`，如 OpenFeign）**：像写本地 Java 接口一样声明对方接口和路径，Feign 自动生成**动态代理**把接口调用拼成 **HTTP 请求**发出去。
     - **精确区分（我题 39 修正过的点）**：Spring Cloud 的 Feign **底层发的是 HTTP 请求**（RESTful 调用，可配合 Ribbon 负载均衡），不是 Dubbo 那种基于自定义协议+Socket 二进制流的 RPC；口语里常说“RPC 远程调用”，面试精确说“Feign 底层是基于 HTTP 的声明式远程调用”。
     - 我的 MES 登录链路里 SSO 服务就是通过 **Feign** 调 MCS 服务验账号密码的（我实勘过）。
  5. **网关（如 Spring Cloud Gateway / Zuul）**：外部请求统一入口，做路由转发、统一鉴权、限流、跨域（我们外层还有公司网关保护路径）。
  6. **熔断降级（如 Hystrix / Sentinel / Resilience4j）**：下游服务超时或挂掉时快速失败并走兜底方法（fallback），防止请求堆积把整个调用链拖垮（雪崩效应）；另补第七个常提的点：**链路追踪（Sleuth / SkyWalking / Zipkin）**——给一次跨多个微服务的调用串一个 traceId，方便排查哪一环慢。

**定时任务 SpringTask / `@Scheduled` vs XXL-Job（题 40）**
- **`@Scheduled`（Spring Task）是单机进程内定时任务**：
  - 标在 Bean 的 public 无参方法上（配合启动类或配置类 `@EnableScheduling`）。如 `@Scheduled(cron = "0 0 2 * * ?")` 每天 2 点跑、`@Scheduled(fixedRate = 5000)` 固定频率。
  - **两个必坑**：①**多实例部署时，每台机器都会各自触发执行**（默认没有任何分布式协调，不会帮我只选一台跑——想要只跑一台得接调度中心或自己加分布式锁）②**Spring `@Scheduled` 默认线程池只有 1 个线程**（没自定义 `TaskScheduler` 时所有定时任务共用一个线程排队跑——一个任务死循环卡住或跑太久，后面所有定时任务全部推迟！）。
- **XXL-Job（分布式任务调度平台）对比**：独立部署**调度中心（管理后台）** → 各服务实例作为**执行器**注册上报 → 调度中心按 cron 统一决定**派给哪台执行器**执行（支持分片广播、路由策略、失败重试、超时控制、可视化查看执行日志和手动触发）。
- **面试精修**：XXL-Job 解决了“集中调度、不重复触发、单台挂了换一台（路由故障转移）、可视化管控”，**但重试机制和超时重新派发仍然可能导致同一任务被执行多次——所以业务代码自身依然必须做幂等**（防重复扣款/重复同步 ERP）。MES 里的定时任务大量用 XXL-Job（如发件箱重投 `ErpJob`），不是 `@Scheduled`。

**Spring Cache 缓存注解（题 41）**
- 三个核心注解（我记的大方向对，精修细节）：
  - **`@Cacheable`**：先查缓存，**有则直接返回缓存结果不执行方法**，无则执行方法并把返回值按 key 存进缓存（`key` 默认由方法参数生成 `SimpleKey`，也可显式 `key = "#id"` 指定 SpEL 表达式）。
  - **`@CacheEvict`**：执行方法后**删除指定缓存**（写操作/更新/删除方法上用，保证数据改了缓存不脏；`allEntries = true` 清空整个缓存空间）。
  - **`@CachePut`**：不管缓存里有没有，**每次都执行方法并把新返回值更新覆盖进缓存**（@Cacheable 是“有才不用跑”，@CachePut 是“每次都跑并刷新缓存”——两者区别是高频追问点）。
- **两个我易错的属性名含义**：
  - **`@Cacheable(value = "...")` 里的 `value`（和 `cacheNames` 等价）是「缓存空间名 / 分组名 cacheName」，不是「缓存的值 value」！**（我初答时把 value 说成返回结果——value 参数只是告诉 Spring 这条缓存归哪个命名空间管，存进去的缓存内容才真是方法返回值）。
  - **缓存存到哪（内存还是 Redis）由 `CacheManager` Bean 决定，不是由 `@Cacheable` 注解决定**。缓存默认不指定时若 classpath 有 Caffeine/Ehcache/Redis 会自动选一个 CacheManager。
- **底层实现与失效点**：Spring Cache **底层也是基于 Spring AOP 代理**——命中缓存时拦截器直接返回缓存值跳过目标方法，未命中时调 `proceed()` 执行原方法再写缓存。所以 **`@Cacheable` 同样受代理失效约束：同类内部 `this.findById()` 自调用、非 public 方法、自 new 的 Bean 都不会走缓存切面！**
- **MES 实物锚点（实勘）**：
  - 使用点：`ims-mcs-service` 的 `UserMapper.java:159` 标了 `@Cacheable(value = McsConstants.USER_CACHE_NAME)`（查用户信息按参数进缓存）；`:268` 更新方法标了 **`@CacheEvict(value = ..., key = "#p0.getId()")`**（修改用户时按参数第 0 个对象的 id 精确清掉对应缓存——`#p0` 是 Spring Cache SpEL 里取第 1 个参数的写法，也可写参数名或 `#root.args[0]`）。
  - 存哪：`CacheConfig.java:31` 自定义了 **`caffeineCacheManager`** → 用的是 **Caffeine 本地内存缓存**（配置 `expireAfterAccess(1000s)` 1000 秒无访问过期、`maximumSize(200)` 最多 200 条防撑爆堆——Caffeine 有容量上限防 OOM 正好呼应 JVM 泄漏课）；启动类上有 `@EnableCaching` 开启缓存功能。
  - 本地 Caffeine 缓存 vs Redis 缓存选型一句话：**本地 Caffeine 是 JVM 堆内内存、读写零网络极快，但多实例各存各的、其他实例改数据本地缓存不会同步失效（多实例一致性弱）；Redis 是独立进程跨实例共享缓存、多实例共享同一份数据一致性好，但每次多一次网络 IO。**（MES 这种多实例下用 Caffeine 缓存用户权限信息能容忍最长 TTL 窗口内的一致性延迟，或靠主动广播/短过期控制。）

### 6.8 Spring 篇——我踩过的坑速查表

| 我的原回答 / 卡点 | 正确结论（一句话纠偏） |
|---|---|
| 单例池用 ConcurrentHashMap 把“类名”映射成对象 | key 是 **Bean 名称**（默认类名首字母小写，或注解指定名），不是类名；`singletonObjects` 经 javap 证实是 CHM |
| 反射、CGLIB、代理关系混 | 反射是 Java 机制非设计模式；JDK 代理=接口兄弟+反射 `method.invoke`；CGLIB=子类重写（ASM 字节码生成） |
| 事务失效原因说“createOrder 没开事务所以不回滚”（初诊时） | 根因是 **this 指向真实对象、自调用绕过代理，`saveOrder` 上的事务拦截根本没执行**；若外层方法自己有事务，内层照样加入外层事务 |
| `@Transactional` catch 住异常后觉得会回滚 | catch 吞异常正常 return → 代理认为方法成功 → **提交 commit**；必须重新 throw 或手动 `setRollbackOnly` |
| MES 业务异常叫“Error” | 实勘 `PreFailedException` 继承 `RuntimeException`（经 `BaseApplicationException`），不是 `Error`；默认 `RuntimeException`/`Error` 回滚，受检异常不回滚（配 `rollbackFor=Exception.class`） |
| 声明式事务用 `Inspector` 拦截 / 事务是代理自己回滚的 | 是 **`TransactionInterceptor`** 拦截 → **`PlatformTransactionManager`**（`DataSourceTransactionManager`）真正开/提/回事务（操作 JDBC Connection） |
| 事务传播“由走不走代理决定是加入还是新建” | 走不走代理决定**事务切面是否生效**；生效后按注解 **`propagation`** 档位决定 `REQUIRED` 加入当前还是 `REQUIRES_NEW` 挂起新建独立事务 |
| 单例 Bean 默认“线程不安全”一刀切 | 看有无**随请求变化的可变成员状态**：无状态单例 Bean（状态放方法局部变量）是线程安全的；无状态=不放随请求变化的可变字段，不是不能有任何 private 字段 |
| 三级缓存里存 BeanDefinition / 存刚注册定义 | **BeanDefinition 存在单独的 BeanDefinition Map 里**；三级缓存存的是**早期引用工厂 `ObjectFactory`**（原始对象已 `new` 出）、二级存**早期引用**、一级存**完全初始化好的成品（含代理）** |
| 三级缓存只为“返回原始还是代理”一句话，二级作用说不清 | 三级存工厂**延迟决定返回原对象还是 AOP 代理**（保证循环依赖下提前借的对象与最终成品一致）；**二级缓存存工厂产出的结果**避免重复调工厂造出多个不同代理对象；无 AOP 理论上两级够用 |
| 构造器注入循环依赖“实例化和初始化必须一起完成” | 更准确的说法：**构造器注入要求在 `new`（实例化）完成前就必须拿到依赖参数**，对象根本 `new` 不出来自然没有任何引用可暴露给三级缓存；字段/setter 先 `new` 出空壳再注入，已持有对象引用故可提前暴露 |
| `@Autowired` 原理说成按类名小写去单例 CHM 里找 | 处理者是 **`AutowiredAnnotationBeanPostProcessor`**，反射扫描注入点，**默认按类型（byType）**去容器解析 Bean 再反射注入（多实现靠 `@Qualifier`/`@Primary`） |
| 自动装配/自动配置/依赖注入三者混为一谈 | **自动配置**决定注册哪些 BeanDefinition（食堂做菜摆窗口）；**自动装配/依赖注入（`@Autowired`）**把容器里的 Bean 塞进对象字段（阿姨把菜递给我） |
| 以为 MES 的 Mapper 在用 JdbcTemplate | 实勘 MES **JdbcTemplate 使用为 0**，用的是 **MyBatis**（`@MapperScan` 指定 `MesSessionFactory` → `SqlSessionFactory` 绑 Druid `MesDataSource` → Mapper JDK 代理执行 XML SQL）；JdbcTemplate 和 MyBatis 是并列选项 |
| 加了 `spring.factories` Boot 就自动扫包生成 Bean | `spring.factories` 的 `EnableAutoConfiguration` key 列出的是 **`@Configuration` 配置类**，Boot 读它后经 **`@Conditional` 过滤** 注册其 BeanDefinition，还要经实例化注入初始化才产生 Bean 实例；且 jar 里的普通 `@Component` 不在我扫描包内不会自动被 `@ComponentScan` 扫到 |
| Apollo `@EnableApolloConfig("application")` 的 `"application"` 当应用名 | 它是 Apollo 的 **namespace（命名空间）名**，不是应用名；Apollo 经 bootstrap 把配置放进 Environment 供 `@Value` 读取 |
| AOP 抽的是“高可用方法” / this 自调用走代理吗 | 是**通用横切逻辑 + 切点匹配 + 代理织入**；同类 `this` 调用在真实对象内部不走代理 → 切面不生效（Spring AOP 运行时代理；AspectJ 字节码织入改类本身能拦） |
| Spring Boot 核心当“新 IoC” / Boot vs MVC 说内嵌 Spring | Boot 底层仍是 **Spring IoC**，只是简化搭建配置启动部署+内嵌 Tomcat；**Boot vs MVC 比的是“内嵌服务器 vs 只是 MVC 组件”，Boot vs Spring 才说“内嵌 Spring”** |
| Tomcat 在 `run()` 返回之后才启动 | 在 **`run()` 返回前（refresh 收尾 `finishRefresh()`）Tomcat 就启动并监听端口了** |
| Feign 底层当 Dubbo Socket RPC | Feign 底层是**声明式代理拼 HTTP 请求**（配负载均衡），不是 Dubbo 式私有协议 Socket 长连接 RPC |
| `@Scheduled` 多实例只跑一台 / 多线程并发跑 | `@Scheduled` 单机各实例各跑、**默认单线程排队执行**；XXL-Job 由调度中心集中派发（支持分片/故障转移），但重试仍需业务幂等 |
| `@Cacheable(value=...)` 的 value 当成“缓存的值” | `value`/`cacheNames` 是**缓存空间名（cacheName）**；缓存存哪由 **`CacheManager`** 定（MES 用 Caffeine 本地内存 1000s/200 条）；`@Cacheable` 底层也是 AOP 代理，自调用同样失效 |
| `Interceptor` 打错成 `Inspector` | 拦截器叫 **`Interceptor`**（MVC 的 HandlerInterceptor；事务拦截器是 `TransactionInterceptor`） |

### 6.9 MES / FC_MES / IMP 实物锚点速查索引（面试前扫一眼就能带出项目例子）

| 主题 | 代码位置（`file:line`） | 能讲的点 |
|---|---|---|
| 启动类与扫描 | ZZ_MES `MesApplication.java:23-32` | `@ComponentScan("com.ncTeach.ims.mes")` 限定扫描范围 + 多个 `@EnableXxx` 开关 + `@Import(FaiServiceAuthConfiguration.class)` 导入外部配置 |
| 排除自动配置 | IMP 服务 `ImpApplication`（`@SpringBootApplication(exclude = DataSourceAutoConfiguration.class)`） | 自动配置可用 exclude 主动关闭 |
| 反射扫描配置 / `@Import` | `EnableExceptionHandler.java:22`（`@Import({ExceptionHandlerConfig.class, WebCommonConfig.class})`） | 解释 `WebCommonConfig` 不在扫描包却进容器 |
| 多数据源与 MyBatis | `MysqlSqlConfig.java:21`（`@MapperScan` 指定 `MesSessionFactory`）、`MybatisConfig.java:40`（`MesTransactionManager`）、`:47-51`（`MesSessionFactory` 绑 `MesDataSource` + 分页插件）、`:72`/`:79`（第二数据源 `SecondTransactionManager`/`SecondSessionFactory`） | MES 用 MyBatis 不用 JdbcTemplate；`@Configuration` + `@Bean` 注册工厂 Bean；多 SqlSessionFactory 需 `@Primary` 定默认 |
| Bean 注入与事务 | `ActivityController.java:31-32`（字段 `@Autowired`）、`:49-51`（`@RequestBody`）；`ActivityServiceImpl.java:33`（`@Service("activityService")`）、`:36-40`、`:54`（`@Transactional(rollbackFor = Exception.class)`） | Bean 名、构造/字段注入对比、业务异常继承 RuntimeException |
| 三种参数绑定 | `ActivityLogController.java:32`（`@RequestParam transactionId`）、`:36-37`（`@GetMapping(".../{lot}")` + `@PathVariable String lot`） | `@RequestParam` vs `@PathVariable` vs `@RequestBody` 实物区分 |
| 生命周期 / `@Value` / Apollo | `McsApolloConfig.java:21-35`（`@Value` + `@PostConstruct init()` + `@ApolloConfigChangeListener("application")`）、`McsConstantConfig.java:16-38`（`@Configuration @Getter @RefreshScope`）、`SpringContextHolder.java:13-28`（`ApplicationContextAware` 静态 getBean） | 构造器读 `@Value` 为 null 原因、`@PostConstruct` 时机、Apollo namespace、手动 getBean 刷新配置 |
| IoC 线程隔离 ThreadLocal | `McsContextHolder.java:22`（`ThreadLocal<LoginUser>`） | 每个线程口袋存当前用户；线程池复用必须 remove |
| 登录态与拦截器 | `McsInterceptor.java:40-67`（`preHandle` 验 Bearer JWT、`:64` setUser）、`:77`（`afterCompletion` removeUser）、`InterceptorConfiguration.java:31` | 登录态用 MVC Interceptor 而非 AOP 的原因（管 HTTP 入口、统一放/拒） |
| 权限与 AOP 切面 | `AccessBaseScanner.java:78-113`（生成 accessKey）、`ResourceServiceImpl.checkPermission:281-290`；`RequestAspect.java:18-20` → `Monitor.java:56-76`（只校验标 `@RequestCheck` 参数，`:76` 调 `point.proceed()`） | 自定义注解+切点匹配、JoinPoint 拿参数、`proceed()` 放行 |
| Spring Cache | `UserMapper.java:159`（`@Cacheable`）、`:268`（`@CacheEvict(key="#p0.getId()")`）、`CacheConfig.java:31`（`caffeineCacheManager`） | cacheName vs 值、Caffeine 本地缓存容量与过期、CacheEvict 清缓存 |
| RedisTemplate 自配 | `RedisConfig.java:28-45` + `RedisUtils.java:60/:164`；业务用 `LotInWorkMapperPreprocessor.java:128-130`（`redisUtils.increment` + `expire(3600)`） | `@ConditionalOnMissingBean` 让用户自定义覆盖默认；防标签重复打印用 incr 计数+过期 |
| `@Async` 自调用失效 | FC_MES `P1MstDesignChangesServiceImpl.java:876-883`（`@Async("emailTaskThreadPool")`），`:872` 同类内 `this.sendArchiveEmailAsync`；`ThreadPoolConfig.java:20-22/:70-82`（2/4/50 池） | 代理未生效实际同步执行；怎么改独立 Bean 走代理 |
| 自定义注解 + AOP 业务记录 | FC_MES `RecordTaskNode.java:15-55`、 `TaskNodeRecordAspect.java:51`（`@Pointcut`）、`:58`（`@Before`）、`:68`（`@AfterReturning`）、`:181-184`（拿 Method 解析 SpEL 备注）、`:163-168`（catch 后仍 throw RuntimeException 挑刺点）；`P1MstErpOrderServiceImpl.java:475-482`（`@RecordTaskNode` 与 `@Transactional` 叠加） | 注解+AOP 真实业务案例、JoinPoint 用法、切面异常挑出影响主事务问题 |
| 可靠消息发件箱 + 定时重投 | FC_MES `FcSyncOutboxServiceImpl.java:56-133` + `ErpJob.java:77-87` | 断电防丢先落表 + XXL-Job 定时重投 + 幂等设计 |
| 非 Spring 的 IOC（IMP） | IMP（`IMP 后端`，NutzBoot 框架）`PubGenerateNumberServiceImpl.java:16/:34/:190-196`（Nutz 的 `@Inject` 注入 `org.nutz.integration.jedis.RedisService`；`incr(key)`+`expire` 做每日单号计数） | IOC 是通用思想不只有 Spring（NutzBoot 有自己的 IOC `@IocBean`/`@Inject`），模板/Redis 计数思路相通 |

---

---

[返回专题导读](./index)
