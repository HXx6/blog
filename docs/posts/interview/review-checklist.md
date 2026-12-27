---
title: 回测欠账与弱掌握清单：下一轮先复习什么
date: 2026-12-27
tags: [Java, 面试, 复习, MySQL, Redis]
description: Java 面试八股专题第 7 篇：把看过答案、只答对一半和暂时跳过的题分成三档，附自测问题、答案锚点和 MySQL/Redis 后续目录。
---

# 回测欠账与弱掌握清单：下一轮先复习什么

> 本文是「Java 面试八股」专题的一篇，内容由真实刷题、最小实验和项目代码核对整理。项目案例仅保留通用结构，不公开内网地址、服务器配置和本机路径。

## 7. 集中回测欠账与弱掌握清单（复习优先级最高的一章）

> 这一章里的内容**不等于“没学过”**，而是当时**没独立脱稿、看过答案、只答对一半、或我主动说“先过掉”**的点。面试官随便往深处一问，这些地方最容易卡住。建议按下面三档分批消化：每次复习抽 5 题自己口述，答顺了从清单划掉。

### 7.1 第一优先：⭐ 核心题里还没独立脱稿的点（面试最常考）

| # | 自测问题（先别看提示） | 答案锚点（对照本文位置） | 来源 |
|---|---|---|---|
| 1 | 三级缓存里三级存什么？为什么二级不够、非要三级工厂？ | 三级存 `ObjectFactory` 工厂，延迟决定返回原始对象还是 AOP 代理；工厂+二级缓存保证 B 提前借到的代理与 A 最终在一级缓存里的代理是同一个引用；无 AOP 两级理论够 | Spring 题15（讲解后过，未脱稿） |
| 2 | 事务传播的 REQUIRED 和 REQUIRES_NEW 边界：外层 A 回滚时内层 B 会不会回滚？独立日志表怎么记？ | REQUIRED 共用事务同生共死；REQUIRES_NEW 挂起外层开新连接新事务，B 提交后 A 回滚不影响 B（注意 B 新连接与 A 锁互等死锁风险）；其余 5 档 SUPPORTS/MANDATORY/NEVER/NESTED 顺带扫 | Spring 题29（核心过，曾混代理） |
| 3 | Spring Boot 启动流程里 Tomcat 什么时候启动？`run()` 返回前还是返回后？ | refresh 收尾 `finishRefresh()` 启动内嵌 Tomcat 并监听端口，**在 `run()` 返回前**就已监听 | Spring 题36 |
| 4 | 六个 Spring 设计模式里后三个（模板方法、适配器、观察者）各一句话脱稿复述 | 模板=固定流程骨架留可变步回调（JdbcTemplate/事务模板）；适配器=转接头让 DispatcherServlet 不改（HandlerAdapter）；观察者=进程内事件发布订阅、默认同步不落盘、对比 MQ | Spring 题4（概念过了，脱稿未验） |
| 5 | 代理失效全清单背一遍：为什么 private/static/final 不行？自调用时外层有事务怎么办？ | private 子类不可见、static 不走实例多态、final 禁重写→CGLIB 重写不了；自调用绕过代理，内层注解拦截不发生，但外层若有事务内层 SQL 加入外层事务仍受控 | Spring 题24/27 |
| 6 | HashMap put 完整流程（必须含“同 key 覆盖”和“扩容检查”） | 定位 `hash&(n-1)` → 桶内 hash→==→equals 比对、同 key 覆盖 value、无则尾插/树化 → 放完查 `size > 容量×0.75` 翻倍扩容（`i` 或 `i+oldCap` 迁移） | 集合题11（回测又漏扩容检查） |
| 7 | CHM 的 size() 怎么算的、为什么不用 volatile 的 size 字段、为什么读不加锁？ | 无 size 字段；`baseCount + CounterCell[]` 分账 CAS（减少热点 CAS 失败重试白做功）现加求和是近似值；读无锁靠 `Node.val`/`next` volatile 与稳定链表 | 并发题48/49（按状态过，锁精度欠） |
| 8 | COW 写的完整三步（必须说出“切 volatile 引用”） | 加锁 → 复制新数组写入元素 → 立即替换 volatile `array` 引用；老读者继续读老数组快照所以无锁 | 并发题51（切引用两次漏） |
| 9 | 为什么线程池队列用无界 LinkedBlockingQueue 时 maximumPoolSize 会失效？生产为什么不直接用 Executors？ | 流程是“核心满→先尝试入队→队满才开非核心”；无界队永不“满”→ 非核心永远不开，max 失效且任务可堆积 OOM；Executors 四种都有无界队列或超大 max 隐患，应手写 `ThreadPoolExecutor` | 并发题55/62（题62 原理未脱稿） |

### 7.2 第二优先：集合 / Java 基础 / 并发留下的具体回测欠账

- **集合篇（12-08 直接看过答案的 5 题，必须自测一遍才算会）**：
  - HashMap put 流程（已并入 7.1 第 6 条）。
  - CHM 读为什么无锁（`Node.val`/`next` volatile，源码 `get` :934-952）。
  - 三种 Map 各保什么顺序（HashMap 无序 hash 桶序 / LinkedHashMap 插入序或访问序双向链表 / TreeMap key 大小序红黑树）。
  - 怎么用 LinkedHashMap 手写一个 LRU（`accessOrder=true` + 重写 `removeEldestEntry` 判断 `size()>max`）。
  - HashSet 为什么自定义对象要重写 hashCode+equals（定位桶 vs 比内容，只重写 equals 分到两桶去重失败）。
  - 其他标注【待回测】集合点：ArrayList vs LinkedList 未复述版、fail-fast 的 `it.remove()` 为何同步更新 modCount。
- **Java 基础篇挂回测/未独立项**：
  - String 不可变的好处（弱掌握，用“共享污染 + key 的 hashCode 变化找不到桶”两条回答）。
  - 重载选择到底由什么决定（编译期声明类型 + 参数，**与对象真身无关**——我仍把重载归到对象类型过一次）。
  - 权限修饰符表（`protected` vs 默认在不同包子类的差别、private vs 默认在同包差别）。
  - 页53 Lambda（当时跳过，记函数式接口即可）、红黑树旋转细节（双方同意只记变色+旋转、两规则与 2 倍黑高比即可，不追旋转）。
- **并发篇排定但还没做的回测（原计划 12-24 抽 20 分钟那批 + 更早挂账）**：
  - 并发 12-24 计划批次：**题71 COW 切引用（已并入 7.1 第 8 条）、题73 工作窃取（空闲线程从别的线程双端队列队尾偷任务）、题63 Scheduled 三个方法（schedule / scheduleAtFixedRate / scheduleWithFixedDelay 三者的频率与重叠区别）、题65 SHUTDOWN vs STOP（SHUTDOWN 接完存量不接新；STOP 中断在跑任务并丢弃队列存量返回列表）、题56 threadFactory 作用（定制线程创建：起有意义的线程名、守护标志、异常处理器）、题48 锁精度（空桶 CAS、非空 synchronized 桶头）**。
  - 更早并发挂账：**题15 ThreadLocal 泄漏标准面试版完整脱稿**（key 弱引用 value 强引用 × 线程池线程不死 → value 收不掉 → remove() 解决，串号问题）、**题31 AQS 骨架**（volatile state + CLH 等待队列 + CAS，Semaphore 源码印证）、**题40 死锁排查步骤**（jps -l → jstack/jcmd Thread.print 找 Found one Java-level deadlock / BLOCKED）、**题10 两个锁延伸**（锁挂对象只挡同锁线程；挡人的是锁不是 sleep）、**题47 Exchanger 配对唤醒**、题47 后看的 Semaphore CAS 推导。
  - 其他标过“提示后通过/未独立”：题7 上下文切换（提示后过，欠“线程越多切换次数越多”）、题3 三种线程创建方式特点与 FutureTask 跨线程取结果原理（FutureTask 的 outcome 共享变量 + 状态同步等待 unpark）、题4 start/run、sleep/wait、notify 丢信号（见 `concurrency-basics-deep-dive.md` 自测题）。
  - **JVM 篇调优 40~44**：题40 调优方法论（看整体 P99 延迟与 STW 总时长不能只看次数）、题41 CPU 100%（`top` → `top -Hp` 找 TID → `printf "%x"` 转十六进制 → `jstack` 搜 `nid`，GC 线程高转查 GC）、题42 内存飙高分堆/元空间/直接内存（Code Cache 补充）、题43 频繁 Minor GC（Young 本身便宜看晋升；调大新生代注意 STW 变长与总堆不变老年代变小副作用）、题44 频繁 Full GC（先看 O 降不降：不降走泄漏 dump MAT；降了速升走分页分批减临时对象；System.gc 禁用）。**当时按思路通过，约定留回测观察独立掌握度。**
  - JVM 零散回测：题2 GC 归属执行引擎、题3 三个回测点（方法区共享/私有、静态变量 HotSpot 在堆里 Class 对象、`a+b*a` 栈深 3）。

### 7.3 第三优先：按我要求“过掉 / 了解过”的点（面试若被问到能接半句，不用死磕）

- 并发篇：**题5 调度方法 interrupt**（当时两轮没消化主动跳过，后面锁/中断处已自然带回核心）、**题65 线程池状态检查问题**、**题69 手写线程池与手写连接池**（只记 4.8 给的两段口述口径即可）、**题73 Fork/Join 工作窃取检查问题**（并入 7.2 第 6 条一句话背过即可）、**红黑树旋转插入全过程**。
- JVM 篇：**题51 破坏双亲委派典型例子**（按“了解过”过掉，背“JDBC SPI 用上下文类加载器加载 MySQL 驱动 + Tomcat 独立加载器”两个例子足够）。
- Spring 篇：红黑树式细节无，主要是 `@SpringBootTest` 冷门注解、五级其余传播档（在 7.1 第 2 条顺带看一眼即可）。

---

## 8. 下一阶段（小林 coding MySQL → Redis）与资料索引

### 8.1 当前已拍板的新主线

- **资源**：小林 coding 图解（`xiaolincoding.com`）。规则默认按我前面几篇的节奏：**先 MySQL 后 Redis、按官网章节顺序、不跳题、长文章拆成 2~3 个小问走“盲答 → 纠偏（+ 实验/MES SQL 实物）→ 我脱稿复述 → 对照小林原文”**；Redis 篇的面试汇总 30 问不提前刷，留作对应章节学完后的回测题库（避免重复）。
- **MySQL 官方目录（已抓取核对，共 7 个正文章节 20 篇）**：
  1. **基础（2 篇）**：一条 SQL 查询语句如何执行（`mysql/base/how_select.html`）、一行数据是怎么存储的（行格式，`base/row_format.html`）。
  2. **索引（7 篇）**：索引面试题汇总（`index/index_interview.html`，可当回测）、InnoDB 数据页结构（`index/page.html`）、为什么索引用 B+ 树（`index/why_index_chose_bpuls_tree.html`）、为什么 MySQL 单表最大两千万（`index/2000w.html`）、索引失效场景（`index/index_lose.html`）、`count(*)` 全解析（`index/count.html`）、`LIMIT` 深分页优化（`index/limit.html`）。
  3. **事务（2 篇）**：事务隔离级别与 MVCC 原理（`transaction/mvcc.html`——正好接 Spring 题 28 我留的 MVCC 尾巴）、幻读与可重复读（`transaction/phantom.html`）。
  4. **锁（6 篇）**：MySQL 锁大全（`lock/mysql_lock.html`）、行锁/间隙锁/临键锁怎么加（`lock/how_to_lock.html`）、加锁加在索引上的规则（`lock/update_index.html`）、锁与幻读实战（`lock/lock_phantom.html`）、死锁案例（`lock/deadlock.html`）、怎么分析 SQL 加了什么锁 `performance_schema` 等（`lock/show_lock.html`）。
  5. **日志（1 篇）**：update 语句执行过程与 redo log / undo log / binlog 两阶段提交（`log/how_update.html`）。
  6. **内存（1 篇）**：Buffer Pool 缓冲池（`buffer_pool/buffer_pool.html`）。
  7. **架构（1 篇）**：MySQL 整体架构与各层组件（`architecture/mysql_architecture.html`）。
- **Redis 官方目录（已核对，6 个正文章节共 14 篇 + 面试汇总页 30 问）**：
  1. 基础（1：`base/wath_is_redis.html`）
  2. 数据类型（2：`data_struct/command.html` 应用场景、`data_struct.html` 底层实现 SDS/压缩列表/跳表/ quicklist 等）
  3. 持久化（3：`storage/aof.html` AOF、`rdb.html` RDB、混合持久化与大 key 恢复 `bigkey_aof_rdb.html`）
  4. 功能（2：过期删除与内存淘汰策略 `module/strategy.html`、SETNX 分布式锁 `module/setnx.html`——**分布式锁是我首题“Redis SET NX EX”学过的点，到时连起来看**）
  5. 高可用（4：主从复制 `cluster/master_slave_replication.html`、哨兵 Sentinel `sentinel.html`、切片集群 Cluster `cluster.html`、Redisson/RedLock 红锁 `redlock.html`）
  6. 缓存（2：缓存穿透/击穿/雪崩 `cluster/cache_problem.html`、MySQL 与 Redis 数据一致性方案（旁路缓存/延迟双删/Canal  binlog 同步）`architecture/mysql_redis_consistency.html`）
  - 汇总页 `base/redis_interview.html`（30 个面试小问）留作每章学完回测。

## 专题导航

- [返回专题导读](./index)
- [第 1 篇：表达骨架与背诵金句](./answer-framework-and-quotes)
- [第 2 篇：Java 基础](./java-basics)
- [第 3 篇：Java 集合](./collections)
- [第 4 篇：Java 并发](./concurrency)
- [第 5 篇：JVM](./jvm)
- [第 6 篇：Spring](./spring)

> 公开版只保留文章内容与可复用的排查方法；本地训练流水账、实验目录和内部项目路径不随博客发布。

---

[返回专题导读](./index)
