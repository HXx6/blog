---
title: Java 集合 30 题：HashMap、List、并发容器与有序性
date: 2026-12-27
tags: [Java, 面试, 集合, HashMap, ConcurrentHashMap]
description: Java 面试八股专题第 3 篇：ArrayList、fail-fast、HashMap 的 put/扩容/树化、LinkedHashMap LRU、TreeMap 和 HashSet。
---

# Java 集合 30 题：HashMap、List、并发容器与有序性

> 本文是「Java 面试八股」专题的一篇，内容由真实刷题、最小实验和项目代码核对整理。项目案例仅保留通用结构，不公开内网地址、服务器配置和本机路径。

## 3. Java 集合篇（30 题速记与踩坑）

### 3.1 全景与 List（题 1~7）

- **集合家族**（我曾把“集合”只当 Set）：`Collection` 是大家族 ├─ `List`（有序、可重复：ArrayList、LinkedList、Vector）├─ `Set`（去重：HashSet、LinkedHashSet、TreeSet）└─ `Queue`（队列/双端队列：ArrayDeque、BlockingQueue）。另外 **`Map` 是键值对，不属于 Collection**（平行分支）。
- 线程安全选型口诀：**“Map 用 CHM，读多写少用 COW，排队用 BlockingQueue”**；Hashtable、Vector 当反面教材。

| List 考点 | 核心结论 |
|---|---|
| ArrayList vs LinkedList | ArrayList=**动态数组**：按下标 `get` O(1)，扩容整体复制，**实战默认选它**；LinkedList=双向链表：插删改指针本身 O(1)，但**找位置也要 O(n) 遍历**（所以“链表插得快”只在已站在该位置时成立），按下标查 O(n)。尾插两者均摊都是 O(1)（LinkedList 有尾指针） |
| ArrayList 扩容机制 | **懒加载**：默认空数组，第一次 add 才分配 **10**。满了扩为 **1.5 倍**（`oldCapacity + (oldCapacity >> 1)`），`Arrays.copyOf` 整体复制数组。容量 capacity（数组长度）≠ 元素个数 size（实验 `ArrayGrowDemo` 反射看长度：10→15→22）。优化：已知规模提前指定容量避免多次复制 |
| ArrayList 怎么序列化 | 是 **Java 原生序列化**。底层数组 `elementData` 标了 **`transient`**（不走默认序列化），类重写 `writeObject`/`readObject` 只写 **size 范围内的有效元素**——不传后面的空位，省空间 |
| fail-fast 快速失败 | 迭代器遍历集合时若发生外部结构性修改 → 下一次迭代抛 **`ConcurrentModificationException`**（注意**单线程里“用 for-each 遍历时调 list.remove”同样会抛**，它检测的是结构是否被外部改动，不是检测多线程） |
| fail-fast 原理 modCount | `ArrayList` 维护 `modCount`（结构修改计数）；迭代器创建时抄一份进 `expectedModCount`，每次 `next()`/`hasNext()` 前比对：不等就抛异常。`it.remove()` 不报错是因为迭代器**自己改完顺手把 `expectedModCount` 也同步更新了**；外部 `list.remove()` 只改 `modCount`，迭代器不知道就对不上。实验 `ModCountDemo` |
| ArrayList 线程安全化 4 法 | ①`Collections.synchronizedList(list)`（每个方法 synchronized；**坑：迭代时仍需外部手动 synchronized 锁这个包装器**）②`CopyOnWriteArrayList`（读多写少首选）③`Vector`（老古董全方法 synchronized，不推荐）④自己加 ReentrantLock |
| CopyOnWriteArrayList | **读无锁、写加锁复制新数组再替换引用**（JDK 8 用 ReentrantLock；**本机 JDK 21 源码 `CopyOnWriteArrayList.java:461-470` 已改为 `synchronized (lock)`**，提一句显源码功底）。add 三步：拿锁 → 复制新数组加元素 → **立即把 `volatile Object[] array` 引用切到新数组**。读者拿的是**当时的旧数组快照**，永不修改 → 读免锁、不 fail-fast、**本次迭代看不到刚加的元素**。写必须串行，否则两个写线程各复制各的会互相覆盖丢元素。缺点=写时复制大数组开销与内存占用大，只适用**读极多写极少**（监听器、白名单） |

### 3.2 HashMap 深挖（题 8~25）

**结构与 hash 设计（题 8~19）**
- **JDK 8 底层 = 数组（桶 table）+ 链表 + 红黑树**：`hash(key)` 定位桶；桶空直接放；不空沿链表/树找相同 key，找到覆盖 value（保留原 key），找不到挂尾端；**链表节点数 ≥ 8 且数组容量 ≥ 64** 转红黑树（容量 <64 时链表到 8 优先**扩容拆散链表**，因为桶太挤）；**树节点数 ≤ 6 退化回链表**（6 到 8 之间留缓冲防来回树化抖动）。树化是防极端冲突退化成 O(n) 的**兜底**。
- **红黑树（我放弃旋转细节后的口径——面试够用）**：自平衡二叉搜索树；两条核心规则——**红不相连 + 任意路径黑高相同 → 最长路径 ≤ 最短路径 2 倍**（近似平衡）；新节点默认红，修复手段=**变色 + 旋转（左旋/右旋）**（叔叔红只变色，叔叔黑旋转+变色）；比 AVL 平衡约束松一点、插入删除旋转更少，所以拿来做哈希桶兜底。能脱稿说出这 4 句即可。
- **hash 函数设计 `h ^ (h >>> 16)`（题 13/14）**：高 16 位无符号右移 16 位折下来跟低 16 位做**异或 `^`**，让高位参与低位运算。为什么用异或：`&` 会清零、`|` 会填满，只有 `^` 保留信息。效果：小数组（长 16 只用低 4 位 `& 15`）时，裸 hashCode 低位大量相同会挤同一桶（如 17/81/145 全落 1 号桶），扰动后散开，减少哈希冲突。
- **容量为什么是 2 的幂（题 15/16）**：
  1. `n - 1` 二进制全 1，`hash & (n - 1)` 等价 `hash % n`，但**位运算更快**。
  2. **分布均匀**：低位每位都能自由参与运算。若容量非 2 的幂（如 17，`17-1=16` 二进制只有一位 `10000`），`&` 后只能落在 **0 或 16 两个桶**，其余全空。
  3. **扩容只需判断留原下标还是 +老容量**，不重算 hash、不重取模。
  - 传 17 构造：`tableSizeFor` **向上取整到最近的 2 的幂（32）**（最大容量上限 `2^30`）；构造方法只记录值，**首次 put 才创建数组**。
- **哈希构造方法（题 17，记名）**：除留余数法、直接定址法、平方取中法、折叠法、伪随机数法（HashMap 是位运算取余的特化版）。
- **冲突解决（题 18）**：①**链地址法**（HashMap：冲突串链表/挂树）②**开放定址法**（冲突往数组后面找空位：线性探测步长 1、二次探测平方步长、双重散列换哈希步长；**ThreadLocalMap 用开放定址的线性探测**，它没有链表）③再哈希法 ④公共溢出区法。

**put 流程、查找与扩容（题 11/12/20/21/22）**
- **put 三步骨架（“定位 → 存入 → 善后”）**：
  1. **定位**：`(n-1) & hash(key)` 算桶下标（首次 put 初始化 table 默认 16）；桶空直接放。
  2. **存入**：桶内按 **`hash → == → equals`** 从便宜到贵比对——**同 key 覆盖 value（返回旧 value）**；无同 key 则尾插到链表（满足 ≥8 且容量≥64 树化）。尾插也是 JDK 8 改动（防 JDK 7 头插并发扩容成环，也保持桶内相对顺序）。
  3. **善后**：检查 `size > threshold`（**threshold = capacity × 0.75**，看全局 size，不是看某个桶多长）→ **翻倍扩容（2 倍）**，桶内链表按 `hash & oldCap` 拆成两串（0 留原下标 `i`，非 0 移到 `i + oldCap`）。
  - 树化与扩容**各自看各自的指标、不是每次都一起发生**：树化看**单桶长度**（≥8 且容量≥64），扩容看**全局元素数**（> 容量×0.75）。
- **负载因子 0.75**：时间与空间的折中（提前在 75% 扩，是为了让桶保持稀疏减少冲突）；删除元素**不缩容**，容量只增不减。
- **JDK 8 对 HashMap 的四大优化（题 22）**：①链表够长且容量够时树化成红黑树防退化 O(n)；②头插改**尾插**；③**扩容不重算 hash**，只按原下标或原下标+oldCap 迁移；④**hash 扰动函数简化**（只一次移位异或，JDK 7 有多次移位）。

**有序性（题 26~29）**
- **HashMap 无序**：遍历按**数组下标从小到大**扫桶，再沿桶内链表/树走。落在哪个桶由 **key 的 hash** 决定，跟插入先后、key 大小无关；扩容后桶变了顺序也变。
- **LinkedHashMap**：在节点上多加 **`before`/`after` 指针**，把所有节点额外串成**一条双向链表**（独立于桶链表），遍历只沿这条双向链表走。`accessOrder` 默认 `false`=插入序；设 `true`=**访问序**（每次 get 命中都把该节点挪到双向链表尾部）。
  - **LRU 缓存**：`new LinkedHashMap<>(16, 0.75f, true)` + 重写 `protected boolean removeEldestEntry(Map.Entry<K,V> eldest)` 返回 `size() > maxSize`（每次插入后 LinkedHashMap 自动调它，把双向链表**头部最久未访问**的那个淘汰掉）。
- **TreeMap**：底层**红黑树**，按 **key 实现 Comparable 或构造传入 Comparator** 排大小；都没提供则首次 put 抛 `ClassCastException`；**key 不能 null**。增删查 **O(log n)**。适用：要按 key 排序或范围取（`subMap`/`headMap`/`tailMap`），否则用 HashMap。
- **TreeMap vs HashMap（我独立答对的三条）**：结构（纯红黑树 vs 数组+链表+红黑树）、定位依据（key 比较大小 vs key 的 hash 定位桶）、复杂度（**O(log n)** vs 均摊 **O(1)**）。注意每条说清类名，别说“一个…一个…”。

**线程安全与集合去重（题 24/25/30）**
- **HashMap 为什么线程不安全**：并发 put 是“读桶/读尾 → 判断/链接 → 写回”多步非原子，两线程同时读到同一个尾节点各自挂新节点，**后写覆盖先写** → 节点失去引用指向被丢（`get` 返回 null），同时 `size++` 非原子少计。实验 `HashMapRace`/`HashMapDataLoss`：8 线程丢 37%~60% 数据；`size()` 报 101972，实际 `get` 到 149796，**真丢 10204 个 key**（size 计数和桶内节点是两本独立的账）。老版本头插扩容还会成环死循环。
- **解决路线**：`Hashtable` / `Collections.synchronizedMap`（**锁整表一把锁，读也排队**）→ **`ConcurrentHashMap`（锁桶）**：选 CHM 的理由是**并发度高**，不是“省内存”。
- **CHM 速记（并发篇 48~50 联动，详见第 4 章）**：JDK 7 分段锁 `Segment`（继承 ReentrantLock，默认 16 段）→ JDK 8 取消分段锁，**空桶 CAS、非空桶 `synchronized` 锁桶头节点、读完全无锁（val/next volatile）**；计数用 `baseCount + CounterCell[]` 分账 CAS。CHM **key 和 value 都不能为 null**（并发下 null 没法区分“key 不存在”和“存了 null”）。复合判断 `get` 后 `put` 不原子 → 用 `putIfAbsent` / `computeIfAbsent`。
- **HashSet 底层**：就是 **HashMap**，我的元素当 `key`，value 统一放常量占位 `PRESENT`。`add(e)` = `map.put(e, PRESENT)`，`contains` = `containsKey`。同 key 覆盖所以不可重复。自定义对象去重**必须同时重写 hashCode 和 equals**：不重写 hashCode 时两个 equals 相等的对象分到不同桶，Set 就放进两个“重复”元素。HashSet 无序，对应 LinkedHashSet（插入序）/TreeSet（大小序）。

### 3.3 集合篇——我踩过的坑与回测点

| 我的卡点 / 错误 | 正确版 |
|---|---|
| put 流程漏“同 key 覆盖”和“扩容检查”，回测又漏扩容 | 死背三步：**定位（hash & (n-1)）→ 存入（hash→==→equals，同 key 覆盖）→ 善后（size>容量×0.75 扩 2 倍）** |
| 扩容说成“重算 hash” | 不重算，按 `hash & oldCap` 分流到 `i` 或 `i+oldCap` |
| 三种 Map 顺序、LRU、CHM 读无锁、HashSet hashCode（12-08 直接看过答案） | **都不算独立掌握，挂第 7 章回测**。速记：HashMap 无序（hash 桶序）/ LinkedHashMap 插入或访问序（before/after 双向链）/ TreeMap key 大小序；LRU=accessOrder=true+removeEldestEntry；CHM 读无锁靠 val/next volatile；HashSet 定位靠 hashCode 判等靠 equals |
| fail-fast 两次听不懂 modCount | 先记事实：for-each 遍历时外部 `list.remove` 抛 ConcurrentModificationException；原因一句 `modCount != expectedModCount`，`it.remove()` 同步更新计数所以没事 |
| HashMap 并发丢数据只归因“size 算错” | key 也会**真丢**（被覆盖节点无引用指向），size 只是另外算错的一本账 |


---

---

[返回专题导读](./index)
