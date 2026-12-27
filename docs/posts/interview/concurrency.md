---
title: Java 并发 73 题：线程、JMM、锁、协作工具与线程池
date: 2026-12-27
tags: [Java, 面试, 并发, 线程池, JMM]
description: Java 面试八股专题第 4 篇：线程状态、ThreadLocal、volatile、AQS、CAS、并发容器和线程池，附项目案例与易错点。
---

# Java 并发 73 题：线程、JMM、锁、协作工具与线程池

> 本文是「Java 面试八股」专题的一篇，内容由真实刷题、最小实验和项目代码核对整理。项目案例仅保留通用结构，不公开内网地址、服务器配置和本机路径。

## 4. 并发编程篇（73 题速记、对比与 MES 锚点）

> 深读长文：`concurrency-basics-deep-dive.md`（题 1~11 总账：实验清单 + 真实输出 + 双时间线 + 挑刺 + 自测题）。
> 画面地图：`design-demos/dir-1.html`（一个线程的一生）。
> 通用心法（针对我的思维习惯）：**凡是“让线程停下来等”的东西，先别默认它是锁**。先归到三类——①互斥（同一时刻只一个干：synchronized/Lock）②同步协作（按顺序配合：Latch/Barrier/wait-notify）③限流（同时最多 N 个：Semaphore）。

### 4.1 硬背数字清单（12-09 三档清单里的第一档）

- **6 种线程状态**（`Thread.State`）：`NEW`（新建未 start）→ `RUNNABLE`（就绪+运行中，JVM 不分可运行和正在跑）→ 三种等待：`BLOCKED`（等 synchronized 监视器锁）、`WAITING`（无超时 `wait()`/`join()`/`park()`，等人叫醒）、`TIMED_WAITING`（有超时 `sleep(ms)`/`wait(ms)`/`join(ms)`，到点自醒）→ `TERMINATED`（执行完）。
  - 精确点：`TIMED_WAITING` 到点回 **`RUNNABLE`**（不是 RUNNING，也不是立刻抢上 CPU）。`t.getState()` 能直接打印。
- **线程池 7 参数**（顺序=core → max → keepAlive → unit → queue → factory → handler）：核心线程数、最大线程数、非核心空闲存活时间、时间单位、任务阻塞队列、线程工厂（造什么名的线程）、拒绝策略。
- **4 种拒绝策略**：`AbortPolicy`（抛 `RejectedExecutionException`，默认）、`CallerRunsPolicy`（交任务的线程自己跑，天然限流）、`DiscardPolicy`（静默丢新任务）、`DiscardOldestPolicy`（丢队头最老任务再提交）。
- **锁升级四阶段**（JDK 8 语境）：无锁 → 偏向锁 → 轻量级锁（自旋）→ 重量级锁（OS 互斥量）。注：**JDK 15 起偏向锁默认禁用，后续版本已废弃**，面试按 JDK 8 答并补这句加分。
- **CAS 三问题**：ABA、自旋开销大（空转费 CPU）、只能保证单个变量的原子操作。
- **死锁四条件**：互斥、持有并等待、不可剥夺（非抢占）、循环等待。
- **线程数经验公式**：CPU 密集型 ≈ **`N` 或 `N+1`**（N=CPU 核数）；IO 密集型 ≈ **`2N` 或 `N / (1 - 阻塞时间占比)`**（具体以压测为准）。

### 4.2 线程基础与状态（题 1~11）

| 考点 | 面试速记与易错点 |
|---|---|
| 并行 vs 并发（题1） | **并发**=同一时间段内任务交替执行（时间片轮转，**单核也能并发**）；**并行**=同一时刻多个任务真正同时执行（**必须多核**）。判断标准=“同一时刻是否有多个任务在执行”。口诀：并发是轮流用，并行是一起用。食堂类比：一个阿姨轮流给多人打饭=并发，一人一个阿姨=并行 |
| 进程 vs 线程（题2，⭐） | **进程=资源分配的最小单位**（内存隔离，一个进程崩通常不拖死别的进程）；**线程=CPU 调度的最小单位**。同一进程内线程**共享堆和方法区**，独有**虚拟机栈（局部变量）、程序计数器**——正因为对象共享在堆、各执各的栈，才有线程安全问题。Java 平台线程 **1:1 映射操作系统线程**（由 OS 调度器调度、可跨核），不等于 Python 协程（协程是用户态协作式切换、同一时刻只一个跑；像协程的是 Java 21 **虚拟线程**，面试聊到可加分） |
| 三种创建方式（题3，⭐） | ①继承 `Thread` 重写 `run()`（类已单继承，扩展性差）②实现 `Runnable` 重写 `run()`（推荐：任务与线程解耦，可提交给线程池）③`Callable<V>` + `FutureTask`（**能返回结果、能抛异常**，`future.get()` 阻塞等结果）。**FutureTask 为什么能跨线程拿结果**：内部 `outcome` 变量存结果，`get()` 时若任务未完成把当前线程挂进等待栈并 park，任务完成后 unpark 唤醒它——本质是“共享内存变量 + LockSupport 阻塞唤醒” |
| start vs run（题4，⭐） | **`start()`** 由 JVM 通知 OS **新建一条执行线程**，新线程准备就绪后去调 `run()`，**异步不等待**，同一 Thread 对象 **start 两次抛 `IllegalThreadStateException`**；**直接 `run()`** 只是在**调用它的当前线程**里同步执行一段普通方法，没有开新线程。实验 `StartRunDemo`/`StartTwiceDemo`：main 常常先打印不是“反了”，而是 start 只让线程就绪，OS 何时排上 CPU 不一定，创建与调度本身有开销 |
| 常用调度方法（题5，我已跳过深抠） | `sleep(ms)`（Thread 静态，当前线程睡，**不释放已持有的锁**）、`yield()`（礼让，只把 CPU 让给同优先级就绪线程，不保证生效）、`join()`（在 t 上 join=当前线程等 t 执行完，底层是 `synchronized(t)` + `wait` 循环）、`interrupt()`。**interrupt 不能强杀线程**（“贴纸条”模型：只是打标记/让阻塞睡抛出 `InterruptedException` 并清标记；礼貌做法=循环里检查 `isInterrupted()` 或捕获 InterruptedException 后自己收尾退出；强行 `stop()` 已废弃因会放锁留烂数据）。实验 `InterruptBasicsDemo` / `InterruptLoopDemo` |
| 六状态与经典 notify 早于 wait（题6，⭐） | 我曾**独立推出**二哥示例 bug：主线程 `sleep(500)`、子线程 `sleep(2000)`，主线程先执行完临界区里的 `notify()`（此时子线程还没进 `wait()`），notify **不存信号（丢信号）**，等子线程 2 秒后执行 `wait()` 就永远等下去，卡在 **WAITING** 不会自醒。修复=把共享条件检查放进 `synchronized` 的 **`while (条件不满足) wait()`**（同时防“虚假唤醒”），且 notify 在持锁块内执行，子线程 `wait` 前必须先抢锁，天然串行化时序。实验 `ThreadStateBug` / `ThreadStateFixed` |
| 上下文切换（题7） | 一个核同一时刻只能跑一个线程；换线程时要**保存当前现场（程序计数器、栈寄存器等）+ 加载下个线程现场（“存档读档”）**，这部分是纯开销、不产业务价值。线程越多→单位时间切换次数越多→有效算活时间越少，所以**线程不是越多越好**。触发切换：时间片用完、sleep/wait/join、等锁 |
| 守护线程（题8） | 后台服务线程（如 GC 线程）vs **用户线程**。**只要还有非守护的用户线程活着，JVM 进程就不退出；所有用户线程退出时，守护线程被直接掐掉（finally 都不保证执行）**。实验 `DaemonDemo`：用户线程版 main 走了程序仍等后台 3 秒跑完；守护版 main 退出进程就退。坑：`setDaemon(true)` **必须在线程 start 之前调用**，活着时改抛 `IllegalThreadStateException`（`SetDaemonLateDemo`） |
| 线程通信（题9） | 三类：①**共享内存变量 + 锁/volatile**（堆里同一个对象传话，配 `join` 确认写完）②`wait/notify/notifyAll` 或 `Condition.await/signal` 做生产者-消费者（发信号）③工具协作：`Exchanger` 两线程换数据、`BlockingQueue` 一手交数据一手传信号（最优雅，把锁藏在队列里） |
| sleep vs wait（题10，⭐） | 四点对比：**①所属** `Thread.sleep()` vs `Object.wait()`；**②放不放锁** `sleep` **抱着锁睡**、别的想抢这把锁的线程照样 BLOCKED，`wait` **释放当前对象的锁**进等待集；**③醒法与状态** `sleep` 到点自醒进 `TIMED_WAITING` vs `wait` 默认进 `WAITING` 需 notify（或带超时 `wait(ms)`）；**④用法** `wait` 必须在 `synchronized` 内持有该对象锁调用否则 IllegalMonitorStateException，`sleep` 随处可调。实验 `SleepVsWaitDemo` |
| sleep 与锁的两个延伸（题10，我曾理解偏） | ①**锁挂的是具体对象**（如 `synchronized(LOCK)`），不是锁“Thread 这个大类的所有代码”：抱着 LOCK 去 sleep 只挡住**同样 `synchronized(LOCK)`** 的线程，别的线程做别的活照样跑（`LockScopeDemo`）；②**挡人的从来不是 sleep，是“抱着锁去 sleep”**——不套 synchronized 直接 sleep，根本不影响任何线程（`SleepNoLockDemo`） |
| 怎么保证线程安全（题11，⭐） | 我的标准三招已过关：**加锁排队 / CAS 硬件一步 / 复制不碰旧数据**。映射到二哥 6 点：synchronized/ReentrantLock/LockSupport 锁、原子类 AtomicXxx(CAS)、并发容器 CHM/BlockingQueue、ThreadLocal 线程隔离（每人一个副本互不共享）、不可变对象（final/String）、volatile（只解决可见性/有序性，单独不解决复合原子性） |

### 4.3 ThreadLocal（题 12~19）

- **是什么（题 12，⭐）**：给**每个线程发一个独立变量副本**的工具类，线程之间读写互不影响，实现**线程隔离**（不是同步！它解决的是“各用各的”而不是“共享着排队用”）。
- **一句话锚点（帮我听懂的关键画面）**：口袋长在**线程身上**；`ThreadLocal` 对象只是一个**全场共用的标签 key**。`USER.set("张三")` 实际是：找到**当前线程**身上那张小表 `threadLocals`，以 **USER 这个 ThreadLocal 对象为 key** 存下 `"张三"`。
- **MES 实物锚点（自己项目天天在跑）**：`McsContextHolder`（`ims-mcs` 模块 `holder/McsContextHolder.java:22`）里就是 `ThreadLocal<LoginUser>`。请求进来时 `McsInterceptor`（`preHandle` 验请求头里的 JWT，本地解析 token 即可认出用户，**不用查 Redis**）在 `McsInterceptor.java:64` `setUser` 放进 ThreadLocal；业务层随时 `McsContextHolder.userId()` 拿到“当前登录人”而不用层层传参；请求结束时 `afterCompletion`（`McsInterceptor.java:77`）调 `removeUser` 清掉。**为什么认人走 JWT 本地解析而不是每次查 Redis**：JWT 自带签名与用户信息，服务端验签即可信，省一次网络往返；Session 才需要服务端存储。
- **实现原理（题 14，⭐，我已独立复述两层查找）**：
  - 每个 `Thread` 对象内部有一个字段 `threadLocals`，类型是 `ThreadLocal.ThreadLocalMap`（ThreadLocal 的静态内部类，默认初始容量 **16**，阈值 `len * 2/3` 约 10）。
  - `get()` 源码路径（`ThreadLocal.java`）：先拿**当前线程 `Thread.currentThread()`** → 取它的 `threadLocals` 这张表 → 用 **`this`（当前 ThreadLocal 对象）当 key** 找 Entry，返回 `entry.value`。我自己复述的原话：“JVM 先找 Thread 对象的 threadLocals 这张小表，再用 USER 去找小表中的值”——就是对的。
  - 三层对象关系一句话记：**表挂在线程上、值跟着表走（生命周期跟线程一样长）、ThreadLocal 本身通常 `static final` 挂类上只当钥匙**。
  - Hash 冲突（题 17）：Entry 数组里用**开放定址法之线性探测**——算出的位置被别的 key 占了就**往右一格一格找空位**（到尾绕回 0），不挂链表；`get` 也沿同方向找，**遇到 null 空格说明不存在**。对比 HashMap 链地址法。
  - 扩容（题 18）：初始 16，装到约 **2/3（`len * 2/3`）** 阈值触发扩容，扩为 **2 倍（16→32→64）**，扩后**按新长度重新散列位置**，不是原样搬格子。
- **内存泄漏与为什么必须 remove（题 15，⭐）**：
  - ThreadLocalMap 的 Entry 对 key 是**弱引用（WeakReference）**、对 value 是**强引用**（`new WeakReference<>(k)`，`entry.value` 普通强引用）。
  - 当代码里的 `ThreadLocal` 强引用没了，GC 回收掉 key（弱引用保命失败）→ **key 变成 null**；但**value 仍被 Entry 强引用拽着**，而 **Tomcat / 线程池里的工作线程一直不死、反复复用**，Entry 数组一直挂在线程身上 → 这条无主的 `value` 永远访问不到也回收不掉 = **内存泄漏**。下次 set/get/remove 时 ThreadLocalMap 会顺手清理 key=null 的 Entry（清理机会主义、不可靠兜底）。
  - 面试讲清两个条件相乘：**泄漏 = `value` 被强引用 × `线程长期不死（池化复用）`**。如果每次现 `new Thread` 用完就销毁，表随线程一起没了，value 强引用也无所谓。
  - **MES 里比泄漏更要命的是“串号”**：上一个人请求完没 remove，下一个请求复用这条 Tomcat 线程 → `get` 直接读到**上一个用户的 LoginUser**（数据越权/张冠李戴）！所以 `finally` 里 `remove()` 是铁律。
- **四种引用的精确区分（题 15 延伸，也直通 JVM 题 11）**：强/弱说的是**引用（Reference 包装类）**，不是对象本身（同一个对象可以同时被变量强引用、被 Entry.key 弱引用指着）。弱引用对象在 GC 前**依然可达**（能通过 `weakRef.get()` 取出来），区别在**这条引用链保不保命**：GC 只认强引用链决定生死，弱引用指向的东西在 GC 时就回收并把 `get()` 变 null。
- **InheritableThreadLocal（题 19）**：父线程 `new` 出子线程时，会把 InheritableThreadLocal 的项**复制一份快照**到子线程的 `inheritableThreadLocals`（实验 `InheritableThreadLocalDemo`：普通 ThreadLocal 子线程拿到 null，ITL 拿到“张三”）。两个坑：①只在**创建新线程那一刻复制一次**，之后父改子不自动同步；②**线程池里线程是复用的、不会每次创建新线程**，所以 ITL 在线程池里失效（异步透传上下文需用阿里 `TransmittableThreadLocal` 配合装饰器/ForkJoin 包装，了解名字即可）。

### 4.4 JMM 与 volatile（题 20~25）

- **JMM（Java 内存模型）是什么**：屏蔽底层硬件和 OS 内存差异的一套规范，规定多线程下“一个线程写共享变量，另一个线程什么时候能看到”。底层对应：每个线程有自己的工作内存（CPU 缓存/寄存器抽象），共享变量在主内存——所以会有缓存不可见。
- **并发三特性**：
  - **原子性**：一个操作要么全做完要么不做，中间不被其他线程插一脚（`count++` = 读、加 1、写回三步，**不是原子的**）。
  - **可见性**：一个线程改了共享变量，其他线程**能立刻看到最新值**。
  - **有序性**：代码按预期顺序执行（允许**无数据依赖**的重排序，但禁止破坏依赖/同步语义的重排；不是“任何代码都死按书写顺序逐行执行”）。
- **volatile（题 25，⭐）**：我的已过关复述——**“保证可见性和有序性（禁止特定指令重排），不保证原子性；适合状态标志位，不适合复合原子更新。”**
  - 实验锚点：`JmmVisibilityDemo`（工作线程普通 `boolean alive` 循环，main 改 false 等 1 秒 worker 还在跑；改 volatile 后立刻看见退出；注意工作线程设守护防卡死终端）。`JmmAtomicityDemo`：volatile int count 两线程各 ++10 万，不加 CyclicBarrier 同步起跑有时碰巧全 20 万（**别把“跑对了”当“没问题”**），加屏障让两线程同起后立刻出现 18 万/17 万等丢更新。`VolatileCountDemo`：固定交错 A 读 5 → B 读 5 → A 写 6 → B 写 6，两次 +1 只得 6。
  - 为什么能保证有序性：**插入内存屏障（LoadStore/StoreStore 等），禁止特定指令重排**。
  - 为什么保证不了原子性：count++ 三步中 volatile 只保证“每次读到主存最新值、写后立刻刷主存”，两个线程仍可能同时读到同一个 5。
- **指令重排、happens-before、as-if-serial（题 22~24）**：
  - 重排：编译器/JIT/CPU 为提效调整指令执行顺序；**有数据依赖不能乱**（`a=1; b=2; c=a+b` 里 c 依赖 a/b 不能提前算，a/b 之间顺序可变）。
  - **`happens-before` 核心规则（记常用 4 条+传递性即可）**：①单线程程序次序规则 ②**锁规则**：解锁 happens-before 后续对同一把锁的加锁（解锁前改的变量，下个拿同锁的人必看到）③**volatile 规则**：对某 volatile 变量的写 happens-before 后续对它的读（所以 `data=42; volatileReady=true` 另一边读到 true 后读 data 必为 42——实验/问答我答 42 通过）④线程 start / join 规则 ⑤传递性（A hb B，B hb C → A hb C）。
    - ⚠️ **happens-before 不是“现实时钟上先发生”**，而是**“前一个操作的结果对后一个可见”的保证关系**。
  - **as-if-serial（题 24）**：**无论怎么重排序，单线程内的执行结果必须与严格顺序执行一致**；它只保单线程语义，**不保证多线程下结果正确**。

### 4.5 锁：synchronized、ReentrantLock、AQS、CAS、死锁（题 26~42）

**synchronized（题 26~29）**
- **锁挂在“对象”上，不锁“代码”本身**：锁的本质是一把钥匙挂在某个具体 Java 对象身上；线程要执行同步块必须先拿到这把钥匙。
  - 三种用法的锁对象（题 26，我独立答对）：实例同步方法锁 **当前对象 `this`**；**静态**同步方法锁 **类的 `Class` 对象**（全 JVM 一把，因为类对象只有一个）；同步代码块锁**括号里指定的那个对象**。
  - 推论：**a、b 两个引用指向同一个对象 → 一把锁互斥；指向不同对象 → 两把锁不互斥**（`synchronized(objA)` 挡不住 `synchronized(objB)`）。不加锁的普通方法随便进，可能读到改到一半的中间状态。
  - 集群为什么失效？synchronized 是 **JVM 进程内**的锁，两台服务器两个 JVM 各锁各的 → 跨实例互斥要用 **Redis `SET key val NX EX 秒` 分布式锁**（`NX`=不存在才写成功即占锁，`EX` 防持锁者崩溃后死锁）或 Zookeeper/etcd 锁。
- **字节码原理（题 27）**：`javap` 可见 `monitorenter` 和**两个 `monitorexit`**（正常路径一个、异常表 Exception table 覆盖同步区一个专门兜异常）。**为什么有两个 monitorexit**：保证抛异常也会释放锁，否则持锁者异常死了、锁永远没人放，别的线程一直阻塞（我说“可能导致死锁”方向对，精修：造成其他线程永久阻塞，未必是循环互等那种严格死锁）。
- **可见性（题 28）**：synchronized 不仅管互斥原子性，还管**可见性**——`unlock` happens-before 后续对同一把锁的 `lock`；**不同锁对象之间不保证可见性**（我答对）。
- **锁升级（题 29，⭐）**：无锁 → 偏向锁（一个线程反复进，对象头 Mark Word 记线程 ID 零成本进出）→ 轻量级锁（有竞争，线程在栈帧建锁记录用 **CAS 抢对象头 Mark Word**，抢不到短暂自旋）→ 重量级锁（自旋也拿不到，膨胀为 OS 级互斥量 Monitor，失败线程挂起阻塞，涉及用户态/内核态切换代价大）。JDK 8 口径按此答，补新版偏向锁禁用。

**synchronized vs ReentrantLock（题 30，⭐）与 AQS（题 31/32）**
- 对比表（已过关点 + 面试必带）：

| 维度 | `synchronized` | `ReentrantLock` |
|---|---|---|
| 锁释放 | **JVM 自动释放**（正常/异常都释放，靠双 monitorexit） | **必须手动在 `finally` 里 `unlock()`**（否则抛异常时永久锁死——我专门答对这点） |
| 获取锁行为 | 一直阻塞硬等 | 可 `tryLock()` 立即返回、可 **`tryLock(3, SECONDS)` 超时放弃**（防死锁利器）、`lockInterruptibly()` 可响应中断 |
| 公平性 | 非公平 | 可选公平/非公平：`new ReentrantLock(true)` |
| 条件队列 | 一把锁一个等待队列（`wait/notify/notifyAll`） | **可挂多个 `Condition`**（`newCondition()`，如 BlockingQueue 的 notFull 和 notEmpty 分开管） |
| 底层 | JVM 监视器 monitor 实现 | Java 类实现，内部基于 **AQS** |

- **AQS（AbstractQueuedSynchronizer，题 31）——我的定位已通过，记到“骨架”这一层就够**：
  - 一句话定位：**ReentrantLock、Semaphore、CountDownLatch 背后共用的“排队管理骨架”**。
  - 三件套：**一个 `volatile int state` 状态字段**（语义由各工具自定义：ReentrantLock 里=锁持有次数，Semaphore 里=剩余名额，CountDownLatch 里=剩余计数）+ **一条双向等待队列（CLH 变体 FIFO）**（没抢到 state 的线程封装成 Node 挂队尾 park 阻塞）+ **CAS 改 state 保证状态修改原子性**。模板方法 `acquire()`（抢不到→入队→阻塞→前驱释放后唤醒再抢）/ `release()`（改 state→唤醒后继）。
  - **我自己看过的 Semaphore 源码实证**（本机 JDK 21 `Semaphore.java`）：内部 `Sync extends AQS`（:172）；构造器 `setState(permits)` 把名额存进 state（:176）；`acquire` 走 CAS 减 1，名额不够得到负数交给 AQS 排队（:183-191）；`release` 做 CAS 加 1（:193-202）；公平版只多一个 `hasQueuedPredecessors()`（先看队里有没有人排队，有就先排，:249-252）。**这就是把“抽象 AQS”跟我已学的 CAS、volatile 串起来的锚点**。
- **ReentrantLock 可重入（题 32，⭐）**：`state`（重入次数）+ `owner`（当前持有线程）+ AQS 等待队列。同一线程已持锁再次 `lock()` → 不阻塞，`state+1`；**必须配对 `unlock()` 同样次数把 state 减回 0 才真正释放**（重入 2 次只 unlock 1 次，state=1 锁还没放，别的线程照样进不来——我独立答对）。好处：同类/父子方法间互相调用 `lock` 方法不会自己把自己锁死。
- **公平锁 vs 非公平锁（题 33）**：`new ReentrantLock(true)` 公平锁：新线程 D 来时**先查等待队列 `hasQueuedPredecessors()`**，B/C 在排队就让 D 去队尾，按 FIFO 依次放行。非公平锁：D 直接抢 CAS，抢到了先跑（吞吐更高、避免频繁唤醒切换，代价是可能“插队”让 B/C 饥饿）。

**CAS 与原子类（题 34~38）**
- 定义背我指定版（第 1 章）：无锁原子比较并交换 `(V, E, N)`：内存地址 V 处的值等于预期 E 才换成新值 N，否则失败重试。**依赖 CPU 的 `cmpxchg` 指令（多核下有锁缓存行/总线锁机制保证硬件原子性），没有 Java 层锁和上下文切换挂起**。
- CAS 自旋重试 vs 锁：**无锁≠无争用、≠绝对快**。激烈争用下 CAS 失败会反复重试空转烧 CPU（实验 `CasContentionDemo`：在这台机器比耗时看不出差别，改数 CAS 失败重试次数才明显——单格热点重试上千万次）。低并发冲突少时比加锁挂起线程便宜得多。
- **CAS 三问题（题 35，⭐）与解法**：
  1. **ABA**（实验 `CasAbaDemo`：值 10→20→10，B 做 CAS(10, 11) 仍成功，但中间被人换过）：解决=**加版本号**，用 `AtomicStampedReference`（值+stamp 一起比，每次 stamp 递增）或版本字段。注意业务上若只关心最终数值很多场景 ABA 无所谓（如单纯计数）；涉及链表引用结构变化才有害。
  2. **自旋开销大**：抢不到一直循环 CPU 空转 → 控制重试上限/退避，或冲突剧烈直接上锁。
  3. **只能保证单个变量原子**：多个变量整体一致性 → 打包成不可变对象用 `AtomicReference` CAS 整体换，或者直接加锁。
- **怎么保证原子性方法（题 36）**：加锁（synchronized/ReentrantLock）或 CAS 原子类。volatile **单独保证不了 `count++`**。
- **AtomicInteger（题 37/38）**：底层 = **`volatile int value`**（保证可见性，本机 JDK 21 `AtomicInteger.java:66`）+ **CAS 自旋更新**（`compareAndSet` :135-137，`getAndIncrement` :182-184，`incrementAndGet` :217-219）。**`getAndIncrement()` 返回旧值（像 `i++`），`incrementAndGet()` 返回新值（像 `++i`）**（我答对）。兄弟类：`AtomicLong`、`AtomicBoolean`、`AtomicReference`、`LongAdder`（高并发统计计数把竞争分散到多个 Cell，比 AtomicInteger 更猛，但不能当精确同步计数锁用）。

**死锁、互斥同步与悲观乐观（题 39~42）**
- **死锁实验与条件（题 39）**：实验 `DeadlockDemo`（CountDownLatch 保证 A 先拿锁 1、B 先拿锁 2，再交叉去抢对方的锁，500ms 后两个线程全 BLOCKED）。四条件：互斥、持有并等待、不可剥夺、循环等待。破坏**任意一个**即可预防；最常用工程做法=**破坏循环等待：固定顺序加锁**（所有线程统一按“先锁 1 再锁 2”顺序拿锁；别一个叫“固定加锁顺序”说歪了——规范术语就是**固定顺序加锁**，或 `tryLock` 超时主动放弃重试）。
- **死锁排查 SOP（题 40，⭐）**：`jps -l`（或 `jcmd`）找 Java 进程 PID → `jstack <pid>`（或 `jcmd <pid> Thread.print`）抓线程栈 → 搜关键字 **`Found one Java-level deadlock`**、**`BLOCKED`**、**`waiting to lock ... which is held by ...`** 定位是谁拿着哪把锁在等哪把锁。注意三区分（面试亮点）：①真 Java 死锁（BLOCKED 互等 monitor）②**线程池耗尽或长任务持锁**（线程都在 RUNNABLE/WAITING 干等业务慢/外部接口超时，看着像挂死但没死锁环）③**MySQL 行锁等待**（Java 栈都在正常 JDBC 调用，要查数据库 `information_schema.innodb_trx` 或 `SHOW ENGINE INNODB STATUS`，不是 jstack 的锅）。原则：**先抓现场再处置**。
- **同步与互斥（题 41）**：我的原话过关——**“互斥解决线程竞争（抢同一资源），同步解决线程按顺序协作（谁先谁后）”**。互斥是同步的一种特例手段，但 CountDownLatch 这种协作不需要互斥锁。
- **悲观锁 vs 乐观锁（题 42，⭐）**：背我指定原文（第 1 章）。例子对应：`synchronized`/`ReentrantLock`/`SELECT ... FOR UPDATE` 是悲观；数据库 `UPDATE stock SET num=num-1, version=version+1 WHERE id=? AND version=?` 或 CAS 是乐观。工程提醒：高并发抢库存乐观锁失败率飙升 → 大量重试打爆 DB CPU 或大量失败请求，此时应排队/限流/ Redis 预扣 而不是无限 CAS 硬刚。

### 4.6 同步协作工具四件套（题 43~47）

> 先背“不是锁”的归位：这一组全是**线程协作工具**（或限流器），只有 Semaphore 名额=1 时才看起来像互斥锁。

| 工具 | 一句话锚点与画面 | 核心用法与规则 | 独特考点 / 我实测过的结论 |
|---|---|---|---|
| **CountDownLatch**（题 43） | **倒计时牌 / 发射倒计时器**：牌子上写着“还差 N 个任务完成” | `new CountDownLatch(N)`；干活的人做完调 `countDown()`（牌面减 1），**等结果的人**调 `await()`（牌面 >0 就一直阻塞）；减到 **0** 门彻底打开，所有 await 的人一起放行 | **一次性，不能重置回 N**（归零后门永远开着）。谁都可以 countDown，**等的人可以不 countDown**。坑修正：它不是“给 main 加锁”（没人持锁，属协作不是互斥）。**先全部 countDown 完再调 await 不会阻塞**（因为计数已经是 0 了，我答对） |
| **CyclicBarrier**（题 44） | **集合点牌子**：组织春游，人到齐 N 个才发车，每个到达的人**自己举手报到** | `new CyclicBarrier(N)`；每个参与者到达集合点调 **`await()`**——这个 API **既是“我到了”（报到）又是“在这等”（等待）**；第 N 个人调 await 时，屏障打开，这一批人一起继续往下走 | **能否只等不报到？不行**（我答对 → 只有 await 一个入口，没有只减计数的外部报到口） |
| **两者核心区别（题 45，三条脱稿版）** | ①谁等谁报到 ②能否循环 ③有无回调 | **①本质区别：等的人和报到的人是不是同一批人**。CountDownLatch 等结果的人（如 main）可以不干活不 countDown，让干活的工人 countDown（所以我也说过“主等子”只是常见场景而非本质）；CyclicBarrier 只有一批 await 的人，报到即等。**②可重用**：CyclicBarrier 放行后自动重置回 N 能循环过下一关（实验 `BarrierReuseDemo`：同一个 barrier 过两个集合点，两次各在约 920ms/1232ms 一起出发）；CountDownLatch 减到 0 后永久保持开。**③barrierAction 回调**：`new CyclicBarrier(N, runnable)` 第二个参数，执行时机卡在 **“最后一个人到达集合点之后” 与 “所有线程重新出发之前”**（由最后一个到达的线程顺便执行这段逻辑，跑完大家才走） | 记法三关键词：**报到主体不同 / 屏障自动重置可循环 / 可选 barrierAction（人齐后出发前执行）**。Anchor：CyclicBarrier 里的 “Cyclic” 就是循环的意思 |
| **Semaphore**（题 46） | **停车场车位牌**：停车场只有 2 个车位，最多同时停 2 辆车（**限流器**，不是“一个一个进”的锁） | `new Semaphore(2)`；进来前 `acquire()` 领一张名额牌（没牌就在门口等），离开后 **`release()` 还牌**（释放名额）。适用于限制同时访问资源的并发量，如连接池/限流 | `permits=1` 时像一把锁（同一时刻最多 1 个在里面），但语义不同：锁有“持有者归属”概念，Semaphore 的 **release 不检查是不是当前线程 acquire 的**（A 领牌 B 还牌合法）。**应用（我提过的项目实物）：Druid 数据库连接池本质就是靠 Semaphore 卡 `maxActive` 最大连接数**（`ims-mes-service/pom.xml:86-89` 引入 druid）。铁律：**`release()` 必须放 `finally`**——拿到名额后中途抛异常不还牌，名额漏光后所有人**永久干等**（我答对） |
| **Exchanger**（题 47，非⭐了解即可） | **两个人各拿一张纸条到碰头点互换**：A 带着纸条 A 来换 B 的纸条，手里纸条换出去、换回对方的 | `e.exchange(myData)`：先把 myData 交出去，自己阻塞等另一个线程也来调 `exchange`，双方互换数据后一起返回 | 谁先来谁先阻塞等（`ExchangerDemo`：只有 A 一个人调，main 看到 A 一直 WAITING；A、B 都到后 214ms 各收到对方数据）。配对条件=同一 Exchanger 实例、两边各调一次。应用场景：遗传算法交换个体、双缓冲交换、录入校对。FC_MES 全库未用过，不用背 |

### 4.7 并发容器（题 48~52 + 题 71）

**ConcurrentHashMap（题 48 ⭐ / 49 / 50）——我盲答三条纠偏后的标准四块骨架**

1. **写入（非空桶加锁、空桶 CAS）**：
   - 定位桶为空：直接 **`casTabAt`（CAS）插入第一个节点，不加锁**（本机 JDK 21 源码 :1018-1020）。
   - 定位桶非空：**只 `synchronized` 锁住这个桶的头节点 `f`**（:1031），同桶内其他线程写才串行；不同桶的写**并行互不干扰**（锁粒度=桶，比 Hashtable 整表一把锁细得多）。
   - 链表 ≥8 且数组 ≥64 同样树化成红黑树；并发扩容支持**多线程协助搬桶**（发现其他线程在扩容，自己也领一段桶帮忙搬再插新值）。
2. **读取（完全无锁）**：`get` 源码 :934-952 全程不加锁、不 CAS，顺着桶链表找；靠 **`Node.val` 和 `Node.next` 声明为 `volatile`**（:628-629）保证**可见性**（写线程替换/新加的节点，读线程立刻看到；实验 `ChmReadDemo`：main 325ms put 20，读线程 325ms 立刻 get 到 20）。同时扩容搬运不改变旧链表已指向的顺序语义，读旧链也能读到一致快照。
3. **可见性为什么靠 volatile（题 49）**：我答“用 volatile 保证可见性”方向对，但要带出**哪两个字段**——`Node` 的 **`value`（val）和 `next` 指针**用 volatile 修饰，使得对节点的修改对后续读立即可见。
4. **size() 为什么不是单纯 volatile / 分账机制（我踩坑最久的一块）**：
   - **CHM 里根本没有一个 `size` 字段让我加 volatile**！`size()` 是**调用时现场累加出来的估算值**。
   - 设计：一个主底账 `long baseCount`（`volatile`）+ 一组分散小账本 `CounterCell[] cells`（条纹分账）。线程先尝试对 `baseCount` 做 **CAS +1**；抢的人多 CAS 失败时，按线程哈希挑一个 `CounterCell` 小格子各自 CAS 累加（互不抢同一个格子）。`size()` 返回 `sumCount() = baseCount + 所有 cells 之和`（:2570-2578）。
   - **为什么搞分账（这道题的本质）**：分账不是为了“算得对不对”（CAS 重试本身就能保证加法原子不丢更新），而是为了**减少 CAS 失败后空转重试白做的无用功**——1 万人抢一个柜台 vs 分流到 8 个柜台同时结账。佐证：实验 `StripedCounter` 4 格各 20 万汇总精确 80 万；`CasContentionDemo` 数重试次数：1 格热点重试 1351 万次、4 格 177 万次、8 格趋近 0 次，三轮总数都对。
   - 为什么 `size()` 是近似值：累加过程中别的线程还在不停地 put/remove、改 cells，我刚加完这一格它已经被改了 → **并发进行中读到的 size() 是某一瞬间附近的估计值，不是精确快照**（若要严格原子批量操作去锁桶或用 `compute`）。
- **CHM 为什么比 Hashtable 快（题 50）**：Hashtable 的 `get`/`put` 全方法 `synchronized` 锁整个 Hashtable 对象——8 个线程并发读写只能串行一个一个来（我答对“1 个和 8 个”）；CHM 读无锁、空桶 CAS、非空只锁当前桶头，**8 个线程操作不同桶可同时并行**。另外 Hashtable 不支持 null key/value，CHM 也不支持；Hashtable 迭代 fail-fast 锁整个表，CHM 迭代器不抛异常弱一致。
- **CHM 复合操作陷阱**：`put` 本身原子，但 `if (!map.containsKey(k)) map.put(k, v)` 是**两步**，中间有空档别人也插进来了。解决=`putIfAbsent`（只初始化一次）/`computeIfAbsent`（把“算值+放入”锁在桶内原子执行）。

**CopyOnWriteArrayList（题 51）与并发容器选型（题 71）**
- COW 四要点（我已半独立掌握，“复制+加副本+读老快照”稳，**“切 volatile 引用 setArray”经常漏**——这里专门标星）：
  1. 底层也是 `volatile Object[] array` 数组（**是 volatile 数组引用，不是整个 List 对象锁**）。
  2. 写：加锁（JDK8 ReentrantLock / JDK21 synchronized）→ **复制内部数组元素**成新数组 → **把 volatile 引用切到新数组（setArray）** → 解锁。
  3. 读：直接拿当前 `array` 引用遍历，**完全无锁**；切引用后**新读者看新数组、已拿旧数组的老读者继续读旧快照**（互不干扰、永不抛 ConcurrentModificationException）。
  4. 写多复制代价大，适合**读多写少**。
- 并发容器全景（题 71）：我漏了 COW，记三类代表——**并发 Map**：`ConcurrentHashMap`、`ConcurrentSkipListMap`（跳表实现的有序并发 Map，对应 TreeMap）；**并发队列**：`ConcurrentLinkedQueue`（无界非阻塞 CAS 队列）、`BlockingQueue` 家族；**并发 List/Set**：`CopyOnWriteArrayList`、`CopyOnWriteArraySet`。FC_MES 实物挑刺（训练里实勘过的三个点，面试可当“我见过真实代码里的并发误用”讲故事）：
  - `ThreadPoolUtils` 用**无界队列**配 max=10 → 任务先无限进队列，线程数永远停在 core，**max=10 形同虚设**，且任务无限积压有 OOM 风险。
  - `WebSocketServer` 五步复合操作非原子（check-then-act 拼接）→ 单步线程安全容器也救不了多步组合。
  - `StreamUtils.distinctByKey` 在**串行流**里用 CHM 做去重 → 用不上 CHM 的并发价值，纯属杀鸡用牛刀。
  - 收官综合实物 `FcAssemblyTaskSyncServiceImplTest.java:312-352`：一个测试里同时用了 CountDownLatch、COW、volatile、synchronizedList、AtomicInteger、CHM（各自管不同事，别混着套）。

**BlockingQueue 与 Condition（题 52）**
- **阻塞队列**：**满时 `put` 阻塞**生产者等空位、**空时 `take` 阻塞**消费者等元素；核心接口还有非阻塞 `offer/poll`、超时 `offer(e, time, unit)`/`poll(time, unit)`。
- **底层怎么实现（经典面试连环问）**：`ArrayBlockingQueue` 内部一把 **`ReentrantLock`** + **两个 `Condition` 队列：`notFull`（满了排这里）和 `notEmpty`（空了排这里）**。
  - 入队流程：抢锁 → while 队列满 `notFull.await()`（**await 会释放这把锁并把自己挂进 notFull 条件队列**）→ 有位置后入队 → 调 **`notEmpty.signal()` 叫醒在 notEmpty 里等着的消费者**。
  - **Condition 与对象监视器的关系**：Condition 不是“另加一把锁”，它**依附于同一把 ReentrantLock**（ConditionObject 是 AQS 的内部实现），只是维护一个独立的条件等待队列，让“等满”和“等空”的线程分开排队互不瞎叫醒。
  - **`signal` 后对方为什么没立刻执行**：`signal` 只是把被叫醒线程**从条件队列转移到 AQS 同步锁队列**（从“等条件”变成“等锁”）；因为 `signal` 的执行者**手里还握着锁**，必须等它执行完 unlock，被叫醒线程**重新抢到这把锁**才能从 `await` 返回继续跑（这条我未独立脱稿过，留意）。
- **业务应用（MES 批量导入削峰）**：生产者快速塞任务、消费者按能力慢慢处理（削峰填谷 + **有界队列提供反压背压**：队列满了就把生产者堵住，不让它无节制往下灌）。
- **坑（我独立答对方向）**：无界内存队列一旦消费者慢下来，任务对象越来越多 → 任务被队列强引用 GC 收不掉 → **内存涨满 OOM**；并且内存队列里的任务**服务重启/断电就丢**——真正可靠的跨系统消息要用持久化消息队列（RocketMQ/Kafka/RabbitMQ）或数据库发件箱，不能只靠内存 BlockingQueue。实验 `BlockingQueueDemo`（容量 1，消费者 600ms 后取，生产者 29ms 备好第二件，直到 624ms 才真正 put 成功）。

### 4.8 线程池（题 53~70）

**为什么用线程池（题 53，⭐）**：两个核心缺一不可——①**减少反复创建/销毁线程的开销，复用线程**（我盲答的主线）；②**控制线程数量/并发度**，任务来多了进队列排队，避免无限开线程把 CPU 切爆、内存吃光（上下文切换纯开销）。

**项目里用过吗（题 54）——FC_MES 真实案例 + 血泪挑刺（这是我的故事素材，背熟）**
- 场景：设计变更归档后发邮件通知（`P1MstDesignChangesServiceImpl.java:876-883`），注解 `@Async("emailTaskThreadPool")` 标在 `sendArchiveEmailAsync` 上；池配置在 `ThreadPoolConfig.java:20-22`（`@EnableAsync`）和 `:70-82`（`@Bean("emailTaskThreadPool")`：`ThreadPoolTaskExecutor` 核心 2 / 最大 4 / 队列 50 / keepAlive 60s / `AbortPolicy`）。
- 底层调用链（**不是手动 `new Thread`，也不是手动拿 Thread**）：方法被 Spring **AOP 代理**包住 → 代理拦截调用，把“执行这个方法的调用（参数都封好）”包装成 `Runnable` **任务** → 提交给按名字 `emailTaskThreadPool` 找到的 `Executor` 的 `execute()` → 池里的工作线程执行邮件发送（邮件本体是 `:914-918` 用 `RestTemplate` POST `emailApiUrl`，异常只记日志）。
- **实勘发现的关键坑（面试官超爱）**：`P1MstDesignChangesServiceImpl.java:872` 在**同一个类内部用 `this.sendArchiveEmailAsync` 调用**——`this` 是原始目标对象**没穿代理外套** → **@Async 被绕过，这条邮件实际上是同步执行的，不会进邮件池**！（我在训练中当场意识到“MES this 调用像同步实验第 1 轮”）。改法=拆到独立的 `ArchiveEmailService` Bean，由别的 Bean 注入它去调（走代理），跟 `@Transactional` 自调用失效完全同一个病。
- **实验对照（`AsyncVsSyncDemo`）**：同步直接调用 main 1239ms 结束（卡等邮件）；`executor.execute(...)` 提交后 main 254ms 就返回，邮件线程到 1304ms 才发完——**证明“把调用变成任务交给别的线程跑”真的切了线程**。业务拿自定义 Executor 的规范姿势= `@Qualifier("emailTaskThreadPool")` 构造器注入 `Executor` Bean，然后 `executor.execute(runnable)`。
- **线程池 ≠ 数据库连接池（我曾经绕晕的地方，一句话分清）**：
  - 连接池（Druid：`DatabaseConfig.java:91-112` 建 `DruidDataSource`，`MysqlSqlConfig` 注册 Bean）：池子里放的是**连接资源**，线程要用时 **`getConnection()` 借一个，用完 `close()` 归还**，大家轮流借，**人（线程）还是原来的线程**。Druid 底层就是靠 `Semaphore` 名额和阻塞队列控制最大连接数。
  - 线程池：池子里放的是**工人线程**，我是**提交一个任务（Runnable）进去**，不“借走 Thread 用完 close 归还”；MyBatis 帮我代借代还数据库连接，而 `@Async` 代理帮我代提交任务。

**工作流程与七大参数（题 55 ⭐ / 56 ⭐）**
- **执行四步流程（核心必背）**——提交一个任务来：
  1. 当前工作线程数 **< 核心线程数（corePoolSize）** → **直接新建核心线程执行**（哪怕有线程闲着也先扩核心）。
  2. 核心满了 → 尝试**把任务放入工作队列（workQueue）**。
  3. **队列满了**且当前线程数 **< 最大线程数（maximumPoolSize）** → **新建非核心（临时工）线程执行**。
  4. 队列满且线程数已达 max → 触发**拒绝策略（RejectedExecutionHandler）**。
  - 记忆口诀：**“先核心 → 再入队 → 后非核心 → 满了拒收”**。最容易答错的一点：**队列没满之前不会扩非核心线程**（所以用无界队列 `LinkedBlockingQueue` 时，max 参数永远用不上，线程数封顶在 core）。
  - 实验 `ThreadPoolFlowDemo`（core=1, max=2, queue=1 + 闸门卡住任务）：任务 1 核心跑、任务 2 入队、任务 3 开非核心、任务 4 被拒绝。
- **七大参数逐个含义**：
  - `corePoolSize` 核心线程数：常驻干活的工人数，默认即使闲也不回收。
  - `maximumPoolSize` 最大线程数：核心+非核心最多能有多少个。
  - `keepAliveTime` + `TimeUnit unit`：**非核心线程**空闲多久后被销毁（注意是 keepAlive 单位配对；默认只回收非核心，调了 `allowCoreThreadTimeOut(true)` 核心也能超时回收——我题 56 独立答对的就是这条）。
  - `workQueue` 工作队列：缓存来不及执行的任务（容量设计见题 58）。
  - `threadFactory` 线程工厂：定制创建的线程（比如**统一改有意义的线程名字前缀**方便 jstack 排查、设是否守护、设 UncaughtExceptionHandler）。**这是我题 56 留的独立复述欠账，单记这一句就够**。
  - `RejectedExecutionHandler handler`：拒收策略。

**拒绝策略、队列、execute/submit、关闭、配置（题 57~63）**
- **4 种拒绝策略（题 57，⭐）**：
  - `AbortPolicy`：**抛 `RejectedExecutionException` 异常，直接拒单**（默认策略；优点是调用方立刻知道失败了可处理，不能丢的任务必须用它+兜底）。
  - `CallerRunsPolicy`：**交给提交任务的那个线程（调用者）自己去执行**——生产者被拖慢跑任务，自然来不及继续提交，形成**天然反压/限流**，不轻易丢任务（前提调用方能容忍变慢）。
  - `DiscardPolicy`：**悄悄丢弃新提交的任务**，不抛异常（不推荐重要业务用， silently 丢单最难排查）。
  - `DiscardOldestPolicy`：**丢掉队列头部排最久最老的任务**，腾出位置再尝试提交当前新任务。
- **常用阻塞队列（题 58）**：`ArrayBlockingQueue`（**有界**数组队列，生产推荐，可控内存上限）、`LinkedBlockingQueue`（链表队列，**不指定容量默认无界 `Integer.MAX_VALUE`**，Executors 默认用它→ OOM 隐患）、`SynchronousQueue`（**不存元素的直接交接队列**，容量 0：来一个任务必须立刻有线程接走，否则入队失败转去开非核心线程——`newCachedThreadPool` 用的就是它）、`PriorityBlockingQueue`（按优先级排序的无界队列，实验 `PriorityBlockingQueueDemo`）。
- **execute vs submit（题 59）**：
  - `execute(Runnable)`：提交无返回值任务，**任务抛异常会直接抛在 worker 线程上**，导致当前 worker 线程退出，线程池再补一个新线程（池子还能用，见题 64），异常由 `UncaughtExceptionHandler` 打栈或打印出来能看到。
  - `submit(Callable/Runnable)`：返回 **`Future`**，内部把任务包进 `FutureTask` 执行；**任务抛的异常会被 catch 住存进 Future 里，如果调用方从不调 `future.get()`，异常就悄无声息地被吞掉了**！（强烈面试坑点）。`Future.get()` 会阻塞拿结果或拿到包装后的 `ExecutionException`。
- **关闭线程池（题 60）**：
  - `shutdown()`：**温和关闭**——不再接收新任务（再提交抛 RejectedExecutionException），但**已提交进队列的任务全部执行完**后才终止。
  - `shutdownNow()`：**粗暴关闭**——不再接新任务，**尝试向正在运行的线程发 `interrupt()` 中断**，并**把队列里还没执行的任务清出来作为 List 返回**（任务能不能真停取决于任务代码怎么响应中断）。
  - 之后常用 `awaitTermination(timeout, unit)` 等待池子真正停完。实验 `ShutdownDemo`。
- **线程数怎么配（题 61）**：CPU 密集 `N` 或 `N+1`（保持核满载，多 1 个防偶发缺页停顿）；IO 密集 `2N` 或 `N/(1-阻塞系数)`（大量时间在等网络/DB，多开线程提高 CPU 利用率）；**以上只是起点，最终以压测 + 下游承载能力为准**（比如连接池只有 20 个连接，线程池开 200 个照样在连接池门口排队，没意义）。
- **Executors 四种常见线程池与为什么生产不用（题 62/63，⭐ 高频）**：

| 工厂方法 | 核心/最大/队列配置 | 用途定位 | **生产不推荐的原因** |
|---|---|---|---|
| `newFixedThreadPool(n)` | core=n，max=**n**（固定 n 个线程，我题 68 已纠），**无界 `LinkedBlockingQueue`** | 固定并发度的稳定负载 | 队列**无界**，任务生产快于消费 → 任务无限堆积 → **OOM**（max 也被队列废掉） |
| `newSingleThreadExecutor()` | core=1，max=1，**无界队列**（用单线程工厂串行执行） | 单线程串行消费任务 | **同样无界队列 OOM**；且只有一个线程，它不执行完第 2 个永远等（别再把它跟 Fixed(n) 混） |
| `newCachedThreadPool()` | core=0，**max=`Integer.MAX_VALUE`**，`SynchronousQueue`（直接交接不存队列），空闲 60s 回收 | 大量短生命周期、偶发突发任务 | 任务突发时**几乎无限创建非核心线程** → 线程数爆炸吃光内存（unable to create new native thread）或上下文切换打爆 CPU |
| `newScheduledThreadPool(n)` | core=n，max=`Integer.MAX_VALUE`，**`DelayedWorkQueue`**（按执行时间排序的延迟队列） | 定时/周期任务 | 无界延迟队列堆积 + max 巨大隐患（但它是定时任务的正经底层实现，了解其队列特殊性） |

  - **统一面试版结论**：**生产不用 `Executors` 工厂直接建池，而是手动 `new ThreadPoolExecutor(...)` 明确指定核心、最大、有界队列、线程名工厂和拒绝策略**，把并发参数暴露出来可控可调（阿里 Java 规约强制要求）。
  - 题 63 四种原理一句话：Fixed/Single 用“固定线程数 + 无界队列”；Cached 用“0 核心 + 直接交接队列（SynchronousQueue）+ 超大上限 + 60s 回收”；Scheduled 用“DelayedWorkQueue 按时间延迟取任务”。
  - `ScheduledExecutorService` 三个方法（我留的回测点）：`schedule(runnable, delay, unit)`（延迟执行一次）/ `scheduleAtFixedRate`（**固定频率**：以初始时间为锚按固定周期跑，上次没跑完下次排队等、不并发重叠执行）/ `scheduleWithFixedDelay`（**固定间隔**：上次执行结束后再等 delay 间隔再跑下一次）。
- **线程池异常处理（题 64）**：面试问“任务里抛异常，线程池会挂掉吗？”——答**整个线程池不会挂**，分三种情况：①`execute` 提交：异常跑出 run() → worker 线程退出死亡 → **线程池发现少了工人会新建替补**，异常走默认未捕获异常处理；②`submit` 提交：异常被 `FutureTask` 兜住存进 Future，**不调 `get()` 永远没人知道**；③业务最稳做法：**在 `Runnable` 内部业务代码自己 `try-catch` 打日志/落库重试**（也可以用重写 `afterExecute` 钩子统一处理——我自己归纳的金句：“异常处理包的是任务，不是线程”）。实验 `ThreadPoolExceptionDemo`。
- **线程池五种状态（题 65，按我要求过掉、未独立答）**：`RUNNING`（正常接活干活）→ `SHUTDOWN`（`shutdown()`：不接新任务，把队列里剩余的干完）→ `STOP`（`shutdownNow()`：不接新任务，也不处理队列里的任务，中断正在干的工人）→ `TIDYING`（所有任务和线程都清完了，正在整理、准备调 `terminated()` 钩子）→ `TERMINATED`（彻底终结）。记法：**SHUTDOWN 善后干完存量，STOP 当场停工清场**。实验 `ThreadPoolStateDemo`。
- **动态调参（题 66）**：`ThreadPoolExecutor` 运行中可用 **`setCorePoolSize(int)`** 和 **`setMaximumPoolSize(int)`** 动态改参数（常用于结合配置中心 Apollo `@ApolloConfigChangeListener` 收到推送后实时调线程池大小做动态调优，实验 `CorePoolResizeDemo`）。注意改 max 后已存在的超出线程不会立刻杀，等空闲超时自然回收。
- **线程池调优（题 67 ⭐）**：核心思路=**让“任务到达速率”和“消费能力”匹配并受控**。看什么指标：活跃线程数、队列堆积长度（queueSize）、完成任务速率、拒绝次数（可给池子写监控定期上报，实验 `PoolMetricsDemo`）；堆积且 CPU 不高（IO 等待多）→ 适当加线程或调大队列（有界内）；CPU 已满载 → 加线程无用，优化业务代码/加机器/限流入口；拒绝率上升 → 结合业务优先级扩池或削峰；队列积压 OOM 风险 → 改**有界队列 + 合理拒绝策略 + 监控告警**。
- **注意事项（题 68）**：①**别用 `Executors` 默认工厂**（OOM 风险）②任务里**避免死循环与死锁**、长耗时任务与短耗时任务分开池（别互相拖死）③**线程池复用线程会保留 ThreadLocal 上下文**，跨任务污染（再次呼应 remove() 铁律）④优雅停机（配合 `shutdown` + 优雅停机钩子让正在跑的任务收尾，避免中断丢数据）⑤有状态任务/非线程安全对象（如 SimpleDateFormat）别共享给 worker（用 `ThreadLocal` 或换 `DateTimeFormatter`）。
- **手写线程池（题 69，⭐，我问“有必要看吗”后按口径只留一句）**：面试口述核心一句就够——**“工人线程内部是个循环：从阻塞队列里 take 任务、执行、干完放回循环接着取下一个；核心线程没人管就常驻，非核心空闲超时没被分到活就退出；提交方负责按四步招人/派活/拒单。”**（手写连接池另三句话：池子初始化预建 N 个 Connection → `getConnection` 池空且未满就 new 否则阻塞等 → 代理 Connection 的 `close()` 方法不真关物理连接而是放回流里并唤醒等待者。实验 `MiniPoolDemo` 备用；教材原样实现 `TextbookPool69.java` 在拒绝处理传了 null pool 有 NPE 瑕疵，学思路别看那一行。）
- **断电怎么处理任务 / 可靠性（题 70，⭐）**：我的核心因果链——
  - **问题**：任务只放在内存队列/内存线程里，服务器一断电或进程被杀 → **任务直接丢失**，业务断链。
  - **解法 = 持久化（先落表）**：收到任务**先写数据库任务表/发件箱表（outbox）再执行业务**，业务操作与写发件箱放**同一个本地事务**提交；服务重启后定时任务（XXL-Job 扫表）把未完成/失败的任务捞出来重新投递执行（实物：FC_MES 发件箱 `FcSyncOutboxServiceImpl.java:56-133` + 定时触发 `ErpJob.java:77-87`）。实验 `PowerCutDemo`（父进程起子 JVM 模拟断电后重启恢复）。
  - **配套必带的一句话**：持久化 + **重试重投** 必然带来**“同一任务被执行多次”的可能（重复发送/重复扣库存）**——因为可能业务已干完、只是回执或状态更新前断了，重试就会再来一遍。所以**必须配幂等设计**（业务唯一流水号 + 数据库唯一索引，或状态机 `WHERE status='待处理'` 乐观更新抢占，SET NX 占位）。“我担心的重复是重试带来的副作用，幂等就是专门治它的”——这是我的因果逻辑亮点。另外“内存队列任务不保证持久送达，若上游已给用户返回成功会丢承诺”也连回了我提的验证码发送问题（验证码发送可交线程池异步提速，但要权衡“接口返回成功仅代表已提交发送而非平台已送达”，重要通知不适合裸内存队列异步）。

### 4.9 并发容器收尾、并发关键字与 Fork/Join（题 71~73）

- **并发关键字辨析（题 72）**：我被精修过术语——Java 并发三大规范术语是**原子性、可见性、有序性**（别笼统说“一致性”）。
  - **`synchronized`：三个特性全保证**（锁互斥保证原子性、unlock/lock 锁规则保证可见性、锁内临界区排他执行配合 JMM 保证有序性）。
  - **`volatile`：只保证可见性 + 有序性（防指令重排），不保证原子性**。`volatile int count` 多线程 `count++` 照样丢更新（我答“不一定加得上”结论对，但理由别说成“不保证顺序性”，正确理由是**复合读改写不具备原子性**）。
- **Fork/Join 与工作窃取（题 73，按我要求过掉，记一句话即可）**：
  - Fork/Join = **分治框架**：大任务拆（fork）成小任务并行算，再合并（join）结果（适合递归型 CPU 计算，如超大数组求和）。实验 `ForkJoinDemo`：1~3 亿求和单线程 168ms vs ForkJoin 24ms vs `parallelStream` 13ms（16 段分给 4 个工人对比）。
  - **工作窃取（work-stealing）算法**：每个工作线程有一个双端队列（Deque）存自己的子任务，自己从**队头**拿活干；**干完了闲着没事干的线程，去别的线程队列的“队尾”偷任务干**（一偷一堆、从尾部拿避免跟原主人抢队头，降低冲突），让所有 CPU 核都不闲着。
  - 项目联系：**`parallelStream()` 底层用的就是公共 ForkJoinPool（`commonPool`）**。FC_MES 里有 6 处 `parallelStream`（如 `P1MstOutServiceImpl.java:160/:484` 等）只做内存 `filter/map/distinct`（纯 CPU 计算放公共池没问题；注意**别把慢 IO/阻塞任务扔 parallelStream**，它默认并行度=核数-1，会拖垮全局公共池）。
- **XXL-Job 岔问结论（我曾经问过，面试分布式任务可用）**：FC_MES 用 XXL-Job 2.1.2。执行器启动时扫描 `@XxlJob` 注解方法登记进**内存 Map**，并每 **30 秒**向调度中心发送心跳报到；调度中心到点按任务名找到在线执行器发起远程调用派发。**调度中心负责“准时派谁去干”，业务方法内部仍须保证幂等**（防重试重复扣减）。和 `@Scheduled` 对比： `@Scheduled` 是单机 Spring 本地定时（集群多实例各跑各的、默认单线程池排队执行），XXL-Job 是调度中心集中派发 + 分片广播 + 失败重试 + 可视化管理台。

### 4.10 并发篇——我最容易栽的坑速查表（错 → 对）

| 我的错误 / 卡点 | 一句话正确结论 |
|---|---|
| 线程=“操作系统分配资源的最小单位” | **进程**管资源分配，**线程**管 CPU 调度；同进程线程共享堆，私有栈和 PC |
| 把 CountDownLatch 答成“相当于给 main 加了一把锁” | **没人持有锁**；它是计数牌归零开门，属**同步协作**不是互斥（CyclicBarrier 我也曾差点套锁，后改口协作） |
| CountDownLatch 和 CyclicBarrier 本质区别只说“主子 vs 同级” | 非本质（DeadlockDemo 里 Latch 也是同级用）。本质是**等的人和报到的人是否同一批**；CyclicBarrier 不能“只等不报到” |
| Semaphore(1) 的理由说成“大家都在请求同一个资源所以是锁” | 本质是 **permits=1 → 同一时刻最多 1 个名额 → acquire/release 等效 lock/unlock**；且 release 一定要放 finally，否则名额漏光干等 |
| CHM 的 size 加 volatile / 分账理由说“乐观锁会失败” | **CHM 没有 size 字段**；分账是为了分散热点减少 CAS 失败重试白做功；size()=baseCount+各 cell 求和，是近似值 |
| CHM 读无锁只说 volatile 没带字段名 | `Node.val` 和 `Node.next` 是 volatile，桶头/链表节点稳定，读不阻塞写 |
| COW 复述漏“切 volatile 引用” | 写流程记死：**拿锁 → 复制新数组加元素 → 切 volatile array 引用（setArray）**；老读者继续读旧数组快照 |
| 协作唤醒以为 signal 后对方立刻跑 | Condition `signal` 只是把线程从条件队列挪到锁等待队列，**signal 方还握着锁**，必须 unlock 后对方重新抢到锁才继续 |
| `volatile` 和 `synchronized` 特性说“一致性”或 volatile 不保证顺序性 | 规范三性=**原子性/可见性/有序性**；synchronized 三个都保证，volatile 保可见+有序、不保原子（count++ 错在原子性） |
| volatile 用在多线程 `count++` | 可见性保证读到最新 5，但 A/B 同时读 5 各写 6，两次 +1 只得 6 |
| 线程安全误用 `ConcurrentHashMap` 做复合 put 判断 / 流里 distinctByKey | 单步 get 原子、多步 check-then-act 仍不原子（要 `putIfAbsent`）；FC_MES 无界队列配 max=10 让 max 失效（队列满才开非核心） |
| `newFixedThreadPool` 说成“只有一个线程” | Fixed 是固定 **n** 个线程 + 无界队列；只有 1 个线程的是 `newSingleThreadExecutor`；共同死穴都是无界队列 OOM |
| 线程池与连接池混用“借/还 Thread”或“通篇连接” | 线程池是**提交任务不借线程**；连接池才是**借连接用完 close 归还**。Druid 上限靠 Semaphore 名额控制 |
| `@Async` 标在方法上就一定能异步 | 必须**经过 Spring 代理调用**；FC_MES 同类内 `this.sendArchiveEmailAsync`（:872）绕过代理 → **同步执行、没进 email 池** |
| 内存队列断电丢数据只答“重启恢复” / 重复只当缺点 | **先落数据库发件箱表（同事务）+ 定时重投**；重投必然可能重复，所以**必须配幂等**（唯一键/状态抢占） |
| 本地 `HashMap` 放单例 Service 存请求数据（首题基线） | 四坑连环：put 非原子丢数据 → 复合 get-put 有空档（用 putIfAbsent）→ 只进不出泄漏 OOM → 多实例/重启状态丢 → **改无状态 Service + Redis + TTL**（本地 Caffeine 仅单机兜底） |
| Redis 单命令原子说成“因为不会出现 Hash 同槽” | 两码事：Redis 单命令原子来自**单线程逐条执行命令**；哈希冲突不等于线程不安全。`GET`+`SET` 两次调用合起来仍有空档，要用 `SET k v NX EX 秒`（≈ 跨实例版 putIfAbsent） |

---

---

[返回专题导读](./index)
