---
title: Java 基础 56 题：语法、对象、String、泛型与反射
date: 2026-12-27
tags: [Java, 面试, 基础, 泛型, 反射]
description: Java 面试八股专题第 2 篇：JVM/JDK/JRE、值传递、String 不可变、异常、IO、泛型擦除、注解和反射，附踩坑对照表。
---

# Java 基础 56 题：语法、对象、String、泛型与反射

> 本文是「Java 面试八股」专题的一篇，内容由真实刷题、最小实验和项目代码核对整理。项目案例仅保留通用结构，不公开内网地址、服务器配置和本机路径。

## 2. Java 基础篇（56 题速记与踩坑）

### 2.1 概述、跨平台、字节码与执行方式（页 1~6）

| 要点 | 一句话速记 |
|---|---|
| Java 是什么 / 特点 | 面向对象、跨平台、自动内存管理（GC）、强类型、多线程、生态成熟。 |
| JVM / JRE / JDK | `JDK ⊃ JRE ⊃ JVM`：JVM 跑 `.class`；JRE = JVM + 核心类库（只能跑不能编，没 `javac`）；JDK = JRE + 开发工具（`javac`/`javadoc` 等）。 |
| 跨平台原理 | “一次编译，到处运行”靠的是**字节码通用 + 各平台装各自的 JVM**：JVM 屏蔽操作系统和指令集差异。 |
| 字节码 | `.java` 经 `javac` 编译成 `.class`（中间指令，非机器码）；好处=可移植 + 比源码解释快 + 对源码保密稍好。Kotlin/Scala 也能编译成字节码跑在 JVM 上。 |
| 编译与解释并存 | `javac` 把源码编成字节码；JVM 内**解释器**逐条翻译执行（启动快）+ **JIT 即时编译器**把热点代码整段编译成本地机器码缓存复用（运行快，叫“越跑越快”）。解释=逐条翻完就扔，JIT=整段存起来复用。 |

### 2.2 基础语法与数值（页 7~16）

- **8 种基本类型**（之外全是引用类型，含数组和 String）：
  - 整数 `byte(1) / short(2) / int(4) / long(8)`（1→2→4→8 翻倍），`float(4) / double(8)`，`char(2)`，`boolean`（不叫 bool）。
  - 字段成员变量 JVM 自动清零（0 / false / null），**局部变量无默认值，不赋值就编译报错**。
- **类型转换**：
  - 小转大自动（`byte→short→int→long`，赋值或混合运算提升）；大转小强转 `(int)l`，后果=**溢出截断高位不报错** + 丢小数（`(int)9.99=9`，不是四舍五入）。
  - 负数强转用**符号位扩展**（负数补 1 不是补 0）；`257` 强转 byte = `1`（257-256）。
  - `int ↔ float` 是跨家族**重新编码**（float=符号 1 + 指数 8 + 尾数 23 位三段式），同 4 字节格式完全不同。
  - 坑写法：`float f = 3.4;` ❌（字面量默认 double，应 `3.4f`）；`short s1=1; s1+1` ❌（byte/short/char 运算先提升 int）；`s1 += 1;` ✅（复合赋值自带隐式强转，溢出也不报错）。
- **`&` vs `&&`**：`&` 做位运算或**不短路**逻辑与；`&&` 短路（左边 false 右边不算）。实战 `if (user != null && user.getName()...)` 靠短路防 NPE。`|` / `||` 同理。
- **`switch` 支持哪些类型**：`byte / short / char / int`（自动转 int）、`String`（JDK 7+）、枚举。**`long` 不行**。
  - 为什么只收 int 系：字节码 `tableswitch` / `lookupswitch` 跳转表只吃 int。
  - `String` switch 的底层=javac 编译成两遍：先 `hashCode` 粗筛（`hashCode` 的 case 块，`"Aa"` 和 `"BB"` hash 相同则同组）再 `equals` 细判，转成 int 编号走 int switch。
- `break`（跳出最近一层循环/switch）、`continue`（跳过本轮进下轮）、`return`（结束方法、弹出当前栈帧）。
- `2 * 8` 最快写法：`2 << 3`（左移 n 位=乘 2^n；现代 JVM 自己就会做这个优化，主要考移位）。
- `i++`（先用旧值再自增）vs `++i`（先自增再用新值）：`i=2; j=i++;` 后 `j=2`。
- **浮点精度**：
  - `0.1 + 0.2 = 0.30000000000000004`：0.1 在二进制里是无限循环小数，按 23 位尾数截断产生误差（指数管数量级，尾数管精度）。只有 2 的负幂能精确表示（如 0.5、0.25）。
  - **金额绝不用 Double/float**：用 `BigDecimal`（**必须字符串构造** `new BigDecimal("0.1")`；`new BigDecimal(0.1)` 会把 double 误差原样带进来），或 `long` 存“分”。

### 2.3 面向对象（页 17~32）

| 主题 | 核心面试版 | 细节与坑 |
|---|---|---|
| 封装 / 继承 / 多态 | 封装藏内部状态只暴露受控方法；继承复用父类代码形成 is-a；多态=同一引用调用同一方法表现不同行为 | 多态三前提：继承或实现 + 方法重写 + **父类/接口引用指向子类对象**。多态的价值=消除类型 if-else，新增实现不改主流程 |
| 重载 overload | 同类中方法名相同、参数列表不同；**编译期**按引用声明类型和参数决定调哪个 | 返回值不同不能构成重载；与对象真身无关 |
| 重写 override | 子类重写父类方法，签名一致，**运行期**按对象真身动态分派 | 返回值协变、不能更窄访问权限、不能抛更宽受检异常；`private/static/final` 不能被重写（static 隐藏不具多态） |
| 访问修饰符 | `private`(本类) → 默认(本包) → `protected`(本包+异包子类) → `public`(所有) | 口诀“私→包→子→公”。异包路人连 protected 也不能直接点（除通过子类继承关系访问） |
| `this` / `super` | `this`=当前对象引用（`this.name=name`、本类构造器 `this(...)` 须首行）；`super`=父类部分（`super(...)` 调父构造、`super.xxx` 调父实现） | 构造器里 `this(...)` 和 `super(...)` 不能同时写（都抢第一行） |
| 抽象类 vs 接口 | 抽象类=**模板**，可带普通成员变量、构造器、状态，**单继承**；接口=**能力契约**，多实现，字段默认 `public static final` | Java 8+ 接口有 `default`/`static` 方法，答“接口里不能有方法实现”已过时。抽象类意义=避免多继承状态冲突、沉淀公共模板 |
| 成员 vs 局部变量 | 成员变量随对象在堆里（有默认值），局部变量在栈帧局部变量表里（无默认值） | static 变量不挂在实例上，跟类走一份 |
| `static` | 属于类不属于实例：全类共享一份、静态方法里**不能用 this**（没有当前对象） | 静态方法可调静态，不能直接调非静态实例成员 |
| `final` 三用法 | 变量：值/引用不可再改；方法：禁止重写；类：禁止继承（如 `String`） | **final 引用指向不可改，但指向对象的内容可改**（`final List` 能 add，不能重新赋值） |
| `final` / `finally` / `finalize` | final 修饰符；finally 异常处理块；finalize 是 GC 回收前的 Object 回调 | finally 用于释放资源（关流/连接），**不是“关闭连接池”**；finalize 不保证执行、已废弃，别在业务里用 |
| `==` vs `equals` | 基本类型 `==` 比值；引用类型 `==` 比地址；`equals` 默认（Object）也比地址，重写后（如 String）比内容 | String 比较永远用 equals |
| 为什么重写 equals 必须重写 hashCode | 哈希表先用 `hashCode` 定位桶，再用 `equals` 比内容。若 equals 相等而 hashCode 不同，对象被分到两个桶，`get` 直接返回 null | **桶内比对顺序：`hash → == → equals`**（hash 不同直接跳过，== 快速通过，最后 equals 细比） |
| Java 值传递 | **Java 只有值传递**：传基本类型的值副本，或传引用的**地址副本（纸条副本）** | 对副本**改对象内部属性**（`u.setName(...)`）外面跟着变；给形参**换新对象（换指向）**外面不变。实验 `lab/PassByValueDemo.java` |
| 深拷贝 vs 浅拷贝 | 浅拷贝只造新外壳，内部子对象引用共享；深拷贝连子对象一起整体复制 | 改副本的 `Address` 浅拷贝原对象也变。`String` 不可变所以不怕浅拷贝（换指向只改自己纸条）。`BeanUtils.copyProperties` = **浅拷贝**；`clone()`/反序列化创建对象**不走构造器** |
| 创建对象 4 种方式 | `new`、反射（`Class.newInstance`/`Constructor.newInstance`）、`clone()`、反序列化 | 后两种可绕过构造器（反序列化走无参构造的是 Serializable 常规流程，严格说反序列化不执行该类的构造方法）。BeanUtils 不算独立方式（底层反射拷属性） |

**核心变量模型（我打通一切传递/拷贝的根概念）**：`User u = new User()`——`u` 不是对象，是指向堆中对象的一张纸条（存地址）。赋值、传参都是抄纸条。

### 2.4 String、常量池、Integer（页 33~39）

- **String 是引用类型，类被 `final` 修饰不可继承**；不可变指内容一旦创建不能改，每次修改（concat/replace/循环 `+`）产生新 String 对象。
- **String 不可变的好处**（我曾标【弱掌握】的点，记这条因果链）：
  1. **线程安全**：不可变对象天然可被多线程共享无需同步。
  2. **哈希 key 安全**：HashMap/HashSet 用 String 做 key 时，hashCode 不会用着用着变掉导致找不到桶。若可变：①改内容污染所有共享者；②hashCode 变→`get` 返回 null（实验 `MutableStringDemo`）。
  3. **常量池共享省内存** + hashCode 可以缓存。
- **String 三兄弟**：`String` 不可变；`StringBuilder` **可变、快、不保证线程安全**（注意别说成“单线程安全”）；`StringBuffer` 方法加 `synchronized`，安全但慢。
  - 拼接优化只覆盖**单条语句** `a + b`（编译器替我建 StringBuilder）；**循环里 `s += x`** 每轮新建 StringBuilder 再整体复制旧串 → O(n²)。实验 `ConcatDemo`：3 万次 141ms vs 1ms。结论：循环外建 StringBuilder。
- **`"abc"` vs `new String("abc")`**：
  - 字面量 `"abc"` 进**字符串常量池**（**JDK 7 起常量池在堆里**，不在方法区/永久代）；相同字面量复用同一引用。
  - `new String("abc")`：**堆中新建一个对象 + 常量池一个引用（共最多 2 个对象；池里已有则只在堆 new 1 个）**。
  - `intern()`：池里有则返回池里的引用，没有则登记后返回。实验 `StringPoolDemo`。
  - 常量池只认字面量与 `intern`，`new` 一律进堆。
- **Integer 装箱缓存**：`Integer a=127,b=127,c=128,d=128` → `a==b` **true**，`c==d` **false**。自动装箱是 **javac 编译期语法糖**，编成 `Integer.valueOf()`；`-128~127` 在 `valueOf` 里走缓存复用。拆箱=`intValue()`。
  - 坑：`Integer` 为 `null` 时拆箱（赋值给 int、算术运算）→ 对 null 调 `intValue()` → **NullPointerException**。
  - `==` 比 Integer 只在小范围碰巧 true，业务比 Integer 一律用 `equals`（注意先判 null 或用 `Objects.equals`）。
- **`String` 转 `int` 原理**：不是 javac 语法糖，是运行时 `Integer.parseInt()`。逐字符 `'7' - '0'`（ASCII 55-48=7）得数字，累加 `result * 10 + digit`。注意负数处理与越界抛 `NumberFormatException`。`Integer.valueOf(String)` 解析后走缓存，`parseInt` 只返回 int 基本值。

### 2.5 Object 方法与异常体系（页 40~43）

- **Object 常见方法**：`toString`（对象字符串描述，**不是序列化**）、`equals`、`hashCode`、`getClass`、`clone`、`wait/notify/notifyAll`、`finalize`（继承自 Object，方法挂类不挂对象）。
  - 为什么 `wait/notify` 定义在 Object？因为**锁挂在任意 Java 对象上**。必须在 `synchronized` 内持有该对象监视器调用，否则抛 `IllegalMonitorStateException`。
  - `wait` 放锁进入 WAITING，需 `notify` 叫醒；`notify` 后对方**不会立刻跑**，要等当前持有锁的线程退出 `synchronized` 释放锁后，被叫醒线程才能重新抢锁运行。
- **异常体系树**：`Throwable`（顶层，不是 ExceptionBase）├─ `Error`（JVM 级严重问题：OOM、StackOverflow，程序一般抓不住也不该抓）└─ `Exception`（`RuntimeException` 运行时非受检：NPE、越界、除零；**受检异常 Checked**：`IOException`、`SQLException` 等）。
  - **“受检”检的是我写没写处理方案，不是异常何时发生**：不写 catch/throws 编译直接拒绝；编译通过后依然**运行时**才抛（实验 `CheckedDemo`：FileNotFoundException 依赖外部环境，代码本身避免不了，所以强制我兜底）。`RuntimeException` 多因代码逻辑 bug，编译器不强制。
- **处理方式与关键字**：`throw`（动作，实际扔出一个异常对象）/ `throws`（声明甩锅给上层调用者，责任转移，**不是把异常丢掉**）。
- **finally 三道经典题**（实验 `FinallyDemo`）：
  1. `try { return 1; } finally { 干活 }` → finally 一定执行（除非 JVM 退出/System.exit）。
  2. `finally { return 2; }` → 覆盖 try 的返回值，返回 2（**生产守则：finally 只释放资源，绝不 return、绝不改返回值**）。
  3. `int x=1; try{return x;} finally{x=2;}` → 返回 **1**（return 值已暂存到栈帧局部变量，改 x 不影响暂存值）。


### 2.6 IO、序列化、Socket、泛型、注解、反射、JDK 8（页 44~56）

**IO 流（页 44~45）**
- 本质=数据管道。两个正交维度：**字节流 vs 字符流 × 输入 vs 输出**，四大基类：`InputStream` / `OutputStream` / `Reader` / `Writer`。命名铁律：`XxxInputStream` 是字节流，`XxxReader` 是字符流。
- 为什么有字节流还要字符流？字节流通吃一切（图片、视频、压缩包），但中文 UTF-8 一个汉字占 **3 字节**，直接按单字节读会切烂花屏；**字符流 = 字节流 + 编码表**，帮我按编码拼好字符。
- 节点流（直连数据源，如 `FileInputStream`）vs 处理流（包装别的流加能力，如 `BufferedInputStream`、`ObjectInputStream`）：套娃 `Object → Buffered → File` = 对象打包 → 攒缓冲减少磁盘 IO → 写盘。close 关最外层即可（会级联关闭内层）。`InputStreamReader` 是字节到字符的桥。
- 装饰模式体现：不改变原流类，动态叠加缓冲/序列化等能力。

**BIO / NIO / AIO（页 46，⭐）**
- 先把两个维度说清：**阻塞/非阻塞**=线程要不要干等结果；**同步/异步**=活干完后谁通知（同步=自己去查/等，异步=回调/通知我）。
- 餐馆类比：**BIO**=服务员一人守一桌，客人不动服务员就干站着（一连接一线程，并发一高线程数爆炸）；**NIO**=一个服务员巡视全场，哪桌好了端哪桌（**Channel + Buffer + Selector 多路复用**，一个线程管成千上万个连接，Tomcat 8+/Netty 主流）；**AIO**=菜端上桌才叫客人（异步回调，但 Linux 底层支持不完善，生产少用）。

**序列化（页 47~48）**
- 序列化=对象变字节序列（离开内存：存磁盘/走网络），反序列化=字节还原对象。
- **先分“格式”和“通道”两个维度**：JSON 是文本格式，既可字符流也可 `getBytes(UTF-8)` 走字节流；HTTP 底层永远走字节流。
- 格式选型：**对外 HTTP 用 JSON**（Jackson/fastjson/Gson，跨语言）；**对内追求小和快用二进制**（Protobuf 最小最快、配 gRPC；Hessian 配 Dubbo）；**Java 原生序列化能不用就不用**（体积大、慢、仅限 Java，且有反序列化安全漏洞）。
- `serialVersionUID`：版本核对号，类改动后若与序列化数据不一致抛 `InvalidClassException`；显式声明可保持兼容（忽略不影响布局的变化）。

**Socket（页 49）**：网络通信两端各一个 Socket，服务端 ServerSocket 监听端口 accept 建连，底层基于 TCP 字节流（可套 IO 流读写），NIO 下用 Selector 管理多路连接。

**泛型（页 50）——擦除与 PECS（我曾两轮“不太懂”，这里给拆细版）**
- 作用：把类型变成参数——定义者一份代码通吃所有类型，使用者拿到编译期类型检查和免强转（对比 C++ 模板每种类型实例化一份代码导致膨胀）。
- **类型擦除 = javac 语法糖**：编译后只剩一份 class 文件（`List<String>` 和 `List<Integer>` 运行时 `getClass()` 相同），字节码里把 T 擦成边界类型并自动插入 `checkcast` 强转。
- **擦除规则**：
  - 无界 `<T>` → 擦成 `Object`；`<T extends X>` → 擦成第一个边界 `X`；多边界 `<T extends A & B>` → 擦成 `A`；参数化类型 `List<String>` → `List`。
  - **`<? extends X>` / `<? super X>` 通配符整体消失**，连边界都不留在字节码类型里（所以通配符变量不能直接 set 元素——除了 null，或 get 受限）。
- 上界/下界方位：`<T extends Son>`（上界天花板：Son 或子类）/ `<? super Son>`（下界地板：Son 或父类）。extends 既约束传入类型又决定擦除后的边界（能直接调 X 的方法）；super 只活在通配符里。
- **PECS 口诀**：**P**roducer **E**xtends（生产数据给我读：只 get 不 add，除了 null）、**C**onsumer **S**uper（消费我给的数据：往里写 T 类型，读出来只能当 Object）。经典例：`Collections.copy` 可推广为 `dest` 用 `List<? super T>`、`src` 用 `List<? extends T>`。
- **泛型 vs 反射（一对方向相反的东西）**：泛型=编译期语法糖，擦除后运行时无痕；反射=运行期能力。**正因为擦除，反射才能把 String 塞进 `List<Integer>`（绕过泛型检查）**；但类/方法/字段声明处的泛型签名保留在 class 文件的 `Signature` 属性里——`getGenericSuperclass()` 能读到，**Jackson 的 `new TypeReference<List<Order>>() {}` 匿名子类**就是靠这个把泛型真身还原出来的。
- 坑：`class Foo<T> implements Bar<String>` 里的 T 属于 Foo 自己，跟 Bar 的 String 无关（尖括号写在哪个声明上就归谁）。泛型方法 `<E>` 写在返回值类型**前面**。泛型参数不能用基本类型（擦除成 Object），故用包装类 `Integer`。

**注解（页 51）**
- 本质=`@interface` 声明的**元数据标签**，只有属性、没有逻辑；**注解本身不是代理对象，也不做事**。
- 生效链条：**贴标签 → 框架反射扫描（`getAnnotation`）识别 → 符合条件的 Bean 被动态代理包一层 → 拦截器在方法前后执行逻辑**。
- `@Retention` 决定标签活到哪一步：`SOURCE`（编译即丢，如 `@Override`）、`CLASS`（留在 class 文件但 JVM 不加载，默认）、**`RUNTIME`（框架注解全用这个，否则运行时反射读不到）**；`@Target` 限定贴哪（类/方法/字段/参数）。

**反射（页 52，⭐）**
- 定义：运行时**在不知道具体类名的情况下**拿到类的元信息（Class 对象），进而动态创建实例、调用方法、读写属性（含 private）。
- 三种拿 Class 方式：`Class.forName("全限定名")`（**触发类初始化**，JDBC 加载驱动用它）、`User.class`（编译期已知、不触发初始化）、`obj.getClass()`。
- 原理：类加载时在元空间生成类的元信息，并在堆里建一个 `java.lang.Class` 对象当“入口”，反射就是经它取构造器/Method/Field。
- 与正常 `new` 的区别：正常 new 编译期写死类名、直接调构造器（快、有类型检查）；反射在运行期按名字找构造器并调用（慢——难内联优化；破坏封装——`setAccessible(true)` 能改 private；绕编译期检查）。性能敏感处可缓存 Constructor/Method 对象。
- 与多态分工：多态管“已知接口类型下选哪种实现”（方法分派），反射管“运行期发现和创建哪个类”（类的发现与创建）；日常业务优先多态，反射留给框架和插件。
- 应用：Spring IoC 造 Bean、`@Autowired` 字段注入、MyBatis 映射结果到 Entity（private 字段 `setAccessible`）、**JDK 动态代理 `InvocationHandler` 里的 `method.invoke(target, args)`**、JDBC 驱动加载。
- 精确点：CGLIB 不是反射调业务方法，它用 ASM 直接生成**子类字节码**，代理重写父类方法调 `super` 前后加逻辑；JDK 动态代理则是生成实现接口的 `$Proxy0` 类 + `Method.invoke` 反射调目标方法。两者共同点=运行时才决定调哪个目标方法。

**JDK 1.8 新特性（页 53~56）**
- 四大核心：**Lambda + 函数式接口**（只有一个抽象方法的接口，Lambda 是语法糖）/ **Stream** / **Optional** / 接口 `default` 与 `static` 方法。
- 高频补充：`java.time`（LocalDateTime 等，不可变、线程安全，替代易错的 Date/SimpleDateFormat/Calendar）、方法引用 `::`、Metaspace 替代永久代、HashMap 红黑树、`CompletableFuture`。
- **Optional**：把“可能为 null”显式写进返回值类型。常用 `of`（非 null）/`ofNullable`（可 null）/`orElse`/`orElseThrow`/`map`/`ifPresent`。
  - **三禁忌**：不当实体字段、不当方法参数、不用 `isPresent()+get()` 把 Optional 退化成手动判空（直接 `orElse`/`map` 链式）。
- **Stream**：三特性——不存储数据、不修改数据源、**惰性求值**（没有终止操作 `collect/forEach/count` 中间操作 `filter/map/sorted` 一个都不执行；多步中间操作可合并成一次遍历）。
  - 三坑：①一个流**只能用一次**（再跑抛 `IllegalStateException`）②`parallelStream()` 不是银弹（有共享可变状态会错、小集合反而慢、底层用公共 ForkJoinPool）③`Collectors.toMap` 遇到**重复 key 抛 IllegalStateException**（需传第三个合并函数 `(oldV, newV) -> newV`）。
  - 常用：`Collectors.groupingBy`（按字段分组，业务报表高频）。

### 2.7 Java 基础篇——我踩过的坑速查（错 → 对）

| 我的原判断 / 卡点 | 正确结论 |
|---|---|
| `switch` 只有 String 行 | byte/short/char/int + String(JDK7+)，**long 不行**；String 底层=hashCode 粗筛+equals 细判再转 int |
| 金额用 Double 算 / `new BigDecimal(0.1)` | 0.1 二进制截断误差；用 `new BigDecimal("0.1")` 或 long 存分 |
| StringBuilder “单线程安全” | 它**不保证线程安全**，只是无 synchronized 所以在单线程下快；Buffer 才安全 |
| `new String("abc")` 只有 1 个对象 | 池里没有时=**2 个**（池 1 + 堆 1）；池已有则堆 1 个 |
| Integer 127==127 缓存记混 | 装箱走 `valueOf`，**-128~127** 缓存命中 `==` 为 true，之外为 false |
| 装箱转换以为是“JRE 类库在转换” | 是 **javac 编译期**插的语法糖（valueOf / intValue），javap 可验证 |
| `String→Integer` 猜是 javac 编译期转 | 运行时 `Integer.parseInt()`（`'0'` 差值 + 乘 10 累加），非语法糖 |
| `toString` 误判成“序列化” / `finalize` 被 `finally` 替代 | toString=字符串描述；finalize=GC 前回调且已废弃，跟 finally 无关 |
| 受检异常=“编译时发生的异常” | 受检检的是**有没有写 catch/throws**，实际仍是运行期抛出 |
| `throws` = “把异常丢掉” | throws=声明把责任甩给上层调用者；throw 才是扔出动作 |
| 值传递答成“引用的内容不会变” | 传的是引用地址副本：改对象内容外面变，换引用指向外面不变 |
| 深浅拷贝答串 / 泛型两轮不懂 | 浅=外壳新内部引用共享（BeanUtils 就是浅拷贝）；String 因不可变不怕浅拷贝；泛型根子就一句“擦除=语法糖，运行时只有一份 class” |
| 无状态理解成“类里不能有任何私有字段” | 无状态=不放**随请求变化的可变成员状态**，final 依赖、常量、logger 随便放 |
| 重载选择归到“对象真身” | 重载编译期看**引用声明类型与参数**，跟对象真身无关（挂回测点） |
| 注解理解成“反向代理出来的对象” | 注解只是元数据标签；逻辑在扫描它的反射代码 + AOP 拦截器里 |
| `String` 不可变的好处抽象 | 不就两条根：①共享时别人改内容会连累我 ②当哈希 key 时 hashCode 变了就找不到桶——不可变从根上消灭这两类 bug |

---

---

[返回专题导读](./index)
