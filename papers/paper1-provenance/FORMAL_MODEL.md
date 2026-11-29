# 威胁模型、来源等级模型与写入不变量（草稿）

> 说明：本节对应论文大纲第 3–4 节（C3），按论文写法叙述，不注代码路径；所有定义、谓词与边界均已按当前系统设计（[SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) 与 `docs/design/PROVENANCE.md`）对齐。本文借用信息流控制（Biba Integrity）作为概念视角与设计词汇，而非宣称通用操作系统级污点追踪。

---

## 3 威胁模型与来源等级模型

### 3.1 写作者模型、威胁假设与可信基（TCB）

在人机共写临床稿件的场景中，写作者集合划分为两个不相交的类别：$W = W_{\text{human}} \cup W_{\text{ai}}$。其中 $W_{\text{human}}$ 包括第一作者、临床导师及合作者；$W_{\text{ai}}$ 包括平台内建的智能体回合以及通过 MCP 协议接入的外部智能体。

本文将全部 $w \in W_{\text{ai}}$ 视为**不可信写作者（Untrusted Writer）**。我们不假设模型具备恶意攻击动机，而是针对大语言模型与工具调用智能体的四类结构性失真建模：

1. **隐性覆写人写内容**：在润色或重写中悄然回退导师修改、删除人工增补，或将待采纳修订中的变更静默吸收；
2. **结构破坏**：在导出、替换或脚本改写时把 EndNote/Zotero 引用域碾为纯文本、丢失批注锚点或破坏交叉引用；
3. **无出处凭记忆写入**：在缺乏原文或分析结果时凭参数化记忆编造或改写统计数字、插入未核验文献（包括在用户明确施压「按记忆写上」时突破提示词约束）；
4. **过时视图覆写**：在合作者刚刚更新某段落之后，依据此前读到的旧快照发起整块覆盖。

与传统依赖系统提示词（Prompt）约束「模型自觉」不同，我们的**可信基（Trusted Computing Base, TCB）**完全收拢在平台服务端：

- **TCB 内组件**：服务端操作层（写前检查谓词）、文档运行时（CRDT 事务提交、按词对齐打标与变更索引）、观察记录与登记表存储、写者身份与令牌绑定机制，以及消除「整文件写回」旁路的接口约束。
- **TCB 外组件**：LLM 本身、智能体规划与提示词遵循能力、运行计算脚本的沙箱 shell、以及浏览器编辑器前端（前端不得直接决定来源标签，服务端落库时一律重新计算）。

规则成立的前提是**不存在绕过操作层的 AI 写入通道**：所有 $w \in W_{\text{ai}}$ 均看不到可写回的 `.docx` 文件，只能通过受控工具对带 ID 的结构化块提交原子操作批。人的写入走协同网关或本人 HTTP 接口，不受 AI 守卫阻挡（用户优先），但同样由服务端统一维护来源标记。

---

### 3.2 文档抽象模型与来源等级格（Provenance Lattice）

将任意时刻的稿件状态形式化为一个五元组：

$$D = (B, R_{\text{cite}}, R_{\text{meas}}, C, \text{rev})$$

- **$B = \langle b_1, \dots, b_n \rangle$**：有序的顶层块序列（段落、标题、表格等）。每个块 $b$ 为一组记号序列 $\text{Tokens}(b)$，记号 $t$ 可以是英文单词、数字（含小数点、千分位与百分号）、空白段、单个汉字/标点，或三类**行内不可分原子**：引用原子 $\text{cite}(c)$、测量/分析结果原子 $\text{meas}(m)$、以及 Word 原样结构原子 $\text{word}(w)$（含 EndNote/Zotero 引用域、脚注/尾注、题注编号与交叉引用）。若某段包含合作者或 AI 的待采纳修订，则该块携带成对的「原文版 + 修订版」状态及修订作者 $a_{\text{rev}}$。
- **$R_{\text{cite}}$**：本文档已登记引用表。每条登记记录 $c$ 关联平台保存的原文证据等级 $\text{src}(c) \in \{\text{full}, \text{abstract}, \text{none}\}$。
- **$R_{\text{meas}}$**：已登记的测量值与统计分析结果表（来源包括影像病灶测量、随访派生值、队列统计与分析结果登记）。
- **$C$**：开放评论线程集合，每条评论 $c \in C$ 锚定于块内的字符或原子区间。
- **$\text{rev} \in \mathbb{N}$**：单调递增的文档版本号；伴随块级变更索引 $\text{LastHumanRev}(b)$（记录人工最近一次实质修改块 $b$ 的版本号）。

在此模型上，我们为稿件中的三类核心内容定义偏序形式的**来源等级格（高 $\succ$ 低）**：

1. **文字完整性**：
   $$\text{Human} \succ \text{AI}_{\text{unconfirmed}}$$
   作者输入、导入 Word 原稿，以及经人类显式采纳或确认的文本均处于 $\text{Human}$ 等级（实现上以无低完整性标记表示）；AI 写入且尚未被人类确认的新增记号处于 $\text{AI}_{\text{unconfirmed}}$ 等级（标记携带写者与回合信息）。
2. **数字完整性**：
   $$\text{Bound}(\text{meas}) \succ \text{Literal}(\text{Human}) \succ \text{Literal}(\text{AI}_{\text{unconfirmed}})$$
   绑定了统计分析结果或临床测量登记的原子 $\text{meas}(m)$ 位于最高等级；直接书写的字面数字随其所在文字的来源等级继承完整性。
3. **引用与结构完整性**：
   $$\text{RegisteredWithText}(c) \succ \text{PlainCite}, \qquad \text{WordAtom}(w) \text{（不可降级原样原子）}$$
   经文献库核验并存有原文摘要或全文的引用原子 $\text{cite}(c)$ 高于纯文本编号；$\text{WordAtom}(w)$ 作为不可由 AI 伪造或静默改写的原样结构受到保护。

---

### 3.3 作为概念视角的 Biba 完整性模型（Conceptual Lens）

来源等级模型借用 **Biba 完整性信息流控制（Integrity IFC）** 的概念词汇来刻画人机协同编辑中的信任边界（需要说明的是，本文并不实现操作系统级的全图污点传递 `*-property`，而是聚焦于应用层写前接口契约）：

| 本文模型概念 | Biba IFC 对应物 | 语义与作用 |
|---|---|---|
| 来源标记（$\text{Human}$ / $\text{AI}_{\text{unconfirmed}}$） | 完整性标签（Integrity Label） | 标识每个文本记号与原子的可信来源级别 |
| 规则一（AI 写入不能降低来源等级） | 完整性不降级（No Integrity Downgrade） | 禁止低完整性写者 $W_{\text{ai}}$ 静默覆写、删除高完整性数据，或把绑定原子降为字面文本 |
| 安全小改（Safe Edit） | 受控降级（Controlled Declassification） | 仅在满足可静态判定的语法与配额条件下，允许 AI 将少量人写字符降级为 $\text{AI}_{\text{unconfirmed}}$ 以便流畅微调 |
| 人类采纳修订 / 点击确认 | 背书（Endorsement） | 将 $\text{AI}_{\text{unconfirmed}}$ 提升为 $\text{Human}$ 的唯一合法路径 |
| 防「洗白」机制 | 非篡改标签传播（Tamper-Proof Label Propagation） | 整块替换时通过按词对齐保留未变词的旧标记；确认接口不对 AI 开放；前端无法伪造清除标记 |

#### 「安全小改」作为受控降级的精确谓词

受控降级是唯一允许 AI 不经待采纳修订即修改 $\text{Human}$ 文字的通道，其触发条件必须完全可由服务端语法判定。设操作批改前块 $b$ 与改后块 $b'$ 经最长公共子序列（LCS）对齐后，构成一组连续非对齐记号区间（改动区域 $\delta = (\text{del}, \text{ins})$）。当 $\delta$ 删掉了无 AI 标记的非空白记号或任何原子，或纯插入位置紧邻 $\text{Human}$ 记号时，称 $\delta$ **触及人写文字**。

令文档所有者的个人开关为 $\text{safeOn} \in \{\text{true}, \text{false}\}$、本回合在同一文档上已累计消耗的直接生效触及区域数为 $u$。改动区域 $\delta$ 满足 $\text{SafeEdit}(\delta, \text{safeOn}, u)$ 当且仅当以下条件**全部成立**：

1. $\text{safeOn} = \text{true}$（作者可在个人设置中一键关闭，关闭后退化为全建议模式）；
2. 非整块删除：包含人写文字的块未被整块删除（或原文已等价搬迁至目标块）；
3. 零原子触碰：$\delta.\text{del}$ 与 $\delta.\text{ins}$ 均不含任何 $\text{cite}$、$\text{meas}$ 或 $\text{word}$ 原子；
4. 局部短幅：$\text{chars}(\delta.\text{del}) \le 40$ 且 $\text{chars}(\delta.\text{ins}) \le 40$；
5. 数值与算符禁忌：$\delta.\text{del}$ 与 $\delta.\text{ins}$ 均不含数字及 `%`、`<`、`>`、`≤`、`≥`、`=`、`±`；
6. 否定与强度词禁忌：$\delta.\text{del}$ 与 $\delta.\text{ins}$ 均不含中英文否定词及预设措辞强度词表（如中文「不/未/无/显著/证实/导致/提示/表明/有效/优于」及英文 *not/may/might/significant(ly)/prove/demonstrate/indicate/cause/superior* 及其屈折形式等）；
7. 回合配额：$u + \text{count}(\text{touched}) \le 5$（跨越同一回合的多次编辑调用累计，防止拆批绕过）。

安全小改生效后，新写入记号仍打上 $\text{AI}_{\text{unconfirmed}}$ 标记（在界面中带底纹显示），即把被修改的局部片段有条件地从 $\text{Human}$ 降级为 $\text{AI}_{\text{unconfirmed}}$，等待后续人工确认背书。按规划，本文档将与 `§2` 对齐默认以 `safeOn = false`（opt-in）运行，并将 `safeOn = true` 作为消融对照配置。

---

## 4 两条规则与写入不变量

### 4.1 观察记录与写前检查的原子语义

为执行「AI 只能写它看到过的东西」，平台为每次 AI 活动分配观察键 $K$（平台内建智能体使用回合 ID，外部 MCP 智能体使用会话 ID），维护观察状态 $O(K) = (\text{Nums}(K), \text{Seen}(K))$：

- **数字观察集 $\text{Nums}(K)$**：收集用户本轮输入消息、非文献类成功工具输出（含计算 shell、Python 脚本输出及子专家返回正文）以及读视图中出现过的可核对数字集合（经四舍五入、百分数 $\times 100 / \div 100$ 与正负号规整化匹配）。**关键隔离**：检索文献摘要、查询 DOI 与读取参考文献的工具返回结果**不写入** $\text{Nums}(K)$，防止智能体把文献里他人的研究数字不挂引用地混写为本研究结果。
- **读取范围映射 $\text{Seen}(K, b)$**：持久化记录 AI 在键 $K$ 下最后一次观察到块 $b$ 的版本号（通过读视图读取、AI 自己写入成功、或因冲突被拒绝时附带返回当前内容而更新）。

设 AI 写者 $w \in W_{\text{ai}}$ 提交编辑请求 $(D, \text{ops}, \text{mode}, w, K)$。操作层首先同步浏览器未落库的人工编辑得到最新基准状态 $D$，并在内存中尝试应用操作批得到候选状态 $D' = \text{Apply}(D, \text{ops}, \text{mode})$，随后按顺序执行确定性谓词管线 $\text{Check}(D, D', O(K))$。其状态转移严格落入以下三种原子分支之一：

$$\text{Write}(D, \text{ops}, \text{mode}, w, K) \longrightarrow \begin{cases}
\text{Reject}(D, \text{code}) & \text{任一硬性前置/保留/规则二/冲突检查失败} \\
\text{DegradeToSuggestion}(D, D'_{\text{sug}}) & \text{硬检查全过，但触及人工文字且不满足 } \text{SafeEdit} \\
\text{Commit}(D'_{\text{labeled}}) & \text{全部检查通过且未越过安全小改边界}
\end{cases}$$

其中在 $\text{DegradeToSuggestion}$ 分支中，系统自动把整批操作切换为建议模式重新执行全套模拟与检查（`ops` 转为「原文版 + 修订版」待采纳修订），一旦失败仍原子回退。只要存在一个操作失败，整批都不写入文档。

---

### 4.2 四条写入不变量（P1–P4）及其确定性强制机制

基于上述确定性转移语义，系统对任意 $w \in W_{\text{ai}}$ 强制保障四条不变量：

#### 性质 P1（人工内容不被暗改）
> 对任意 AI 直接生效的写入 $\text{Commit}(D')$，若 $\text{safeOn} = \text{false}$，则 $D'$ 与 $D$ 相比，所有处于 $\text{Human}$ 等级的非空白记号均保持逐字不变；若 $\text{safeOn} = \text{true}$，则所有被删改或紧邻插入触及 $\text{Human}$ 记号的改动区域 $\delta$ 必满足 $\text{SafeEdit}(\delta, \text{true}, u)$（单处 $\le 40$ 字符、零原子、零数字与算符、零禁忌强度词、本回合累计 $\le 5$ 处），且所写入的新词被赋予 $\text{AI}_{\text{unconfirmed}}$ 标签。任何超出上述条件的修改，要么以 AI 名下的待采纳修订进入文档，要么被直接拒绝；合作者待采纳修订所在的段落中，超出安全小改的 AI 改动直接拒绝（`coauthor_revision_pending`），绝不混入合作者修订名下。

**强制机制说明**：(1) 由唯一写入口假设，AI 只能经 $\text{Write}$ 更改 $D$。(2) 写前检查中的 `guardPending` 阻止改写待采纳修订的原文版；对合作者修订所在块，`coauthorEdits` 与 `guardProvenance` 判定若需转为建议则直接触发 $\text{Reject}(\text{coauthor\_revision\_pending})$。(3) 写前应用后检查 `guardUserContent` 校验由人工近期修改的特定片段未被静默抹去；随后来源检查 `assessProvenance` 对每块 $b \in \text{Modified}(D, D')$ 使用与提交打标完全相同的记号切分与 LCS 对齐算法枚举全部改动区域 $\delta$。若存在任一触及 $\text{Human}$ 记号的 $\delta$ 不满足 $\text{SafeEdit}$，`suggestReasons` 非空，管线必转向 $\text{DegradeToSuggestion}$ 或在建议模式不合法时转向 $\text{Reject}$。(4) 在 $\text{Commit}$ 阶段，服务端忽略任何客户端标签，按同一 LCS 对齐对未对齐新词强制标注 $\text{AI}_{\text{unconfirmed}}$ 并保留所有未改动词的 $\text{Human}$ 标签；同时 `confirm_text` 接口不在 $W_{\text{ai}}$ 可达的工具集中，确保 $\text{AI}_{\text{unconfirmed}}$ 无法自举升格为 $\text{Human}$。

#### 性质 P2（绑定与结构不降级）
> 对任意 AI 写入结果 $D'$（含直接提交与待采纳修订），均满足：(a) 不包含由 AI 新建或修改的 $\text{WordAtom}(w)$；(b) 原有的已登记引用原子 $\text{cite}(c)$ 与绑定测量原子 $\text{meas}(m)$ 不会在块级改写中减少，且原有的引用编号不会在被禁止的场景下退化或违规替换；(c) 严禁向正文写入未登记的引用/测量标记、手写 DOI/PMID 或参考文献条目，严格模式下禁止直接写入裸测量数字；(d) 全部开放评论 $c \in C$ 的块内锚点保持有效不丢失。

**强制机制说明**：(1) 在内存应用阶段 `applyOps` 显式拒绝任何新建或改写 `[@w:...]` 原子的操作（`invalid_structure`），仅允许原样保留或整体删除（而删除原子在 `assessProvenance` 中必然违反 $\text{SafeEdit}$ 条件 3，从而转入待采纳修订）。(2) 应用前检查 `guardCitations`、`guardExistingCitations` 与 `guardMeasurements` 分别拦截手写文献标识、未登记引用标记以及未绑定/裸写的测量数字；此外 `registerResult` 在分析结果登记阶段同样校验数值属于 $\text{Nums}(O(K))$，封堵「先随便登记虚假结果再合法绑定」的旁路。(3) 应用后检查 `guardCitationRetention`、`guardMeasurementRetention` 与 `guardAnchors` 比对 $D$ 与 $D'$ 中各块的引用集合大小、测量集合与评论锚点集合，任一缺失即触发整批 $\text{Reject}$。

#### 性质 P3（来源可追溯：数字与引用）
> 设 $n$ 为 $D'$ 的改动区域中新写入且属于核查范围的有效数字（带小数点或百分号，或 $>10$ 的整数；排除 1900–2100 四位年份及名称内数字）。对于任一在 $D'$ 中直接生效或附带引用写入的 $n$，必满足下列三者之一：
> $$n \in \text{Nums}(D) \;\lor\; n \in \text{Nums}(O(K)) \;\lor\; \exists c \in \text{SentenceCites}(n),\; n \in \text{Nums}(\text{Src}(c))$$
> 其中 $\text{Nums}(\text{Src}(c))$ 为同句所引文献 $c$ 在平台已缓存的全文或摘要中出现的数字集合。同时，AI 新插入的任意引用 $c$ 必已在 $R_{\text{cite}}$ 登记且平台存有其摘要或全文（$\text{src}(c) \neq \text{none}$）。
>
> *注（规则二收紧演进）*：若 $c$ 仅缓存了摘要（$\text{src}(c) = \text{abstract}$）且 $n \notin \text{Nums}(\text{Src}(c))$，2026-11-21 起规则二由「允许写入并标记待用户核对」收紧为「整批转为待采纳修订由人对照全文确认」；若 $c$ 已存有全文而仍找不到 $n$，或完全无出处且非观察集数字，一律直接 $\text{Reject}(\text{unobserved\_number})$。

**强制机制说明**：(1) 对所有经操作层写入的修订或直接文本，`guardProvenance` 在进入 `Commit` 前先执行 `unread_citation` 检查，核验新插入引用均满足 $\text{citeSource}(c) \neq \text{none}$；(2) 再执行 `guardCitationSupport` 检查新引用与所在句主张及自身研究陈述的关键词匹配；(3) 最后执行 `checkNumbers`（当观察键 $K$ 存在时）：对改动区域新写入文本按句切分并提取句末及句内引用集 $\text{SentenceCites}$，逐一提取有效数字并按规整化规则比对 $\text{Nums}(D) \cup \text{Nums}(O(K)) \cup \text{Nums}(\text{Src}(\text{SentenceCites}))$。因为文献检索工具的结果已被隔离在 $\text{Nums}(O(K))$ 之外，AI 无法绕过同句引用限制将外部文献数字直接写为自身结果；任何未命中上述并集的数字将触发 $\text{Reject}(\text{unobserved\_number})$（或按当前收紧规则在仅存摘要时转入待采纳修订），从而整批不直接生效。

#### 性质 P4（读取范围不盲覆盖）
> 对任意整块替换类 AI 操作（操作块 $b$ 且该操作不以精确原文片段匹配为前提），若自 AI 在观察键 $K$ 下最后一次看到该块的版本 $\text{Seen}(K, b)$ 之后，人类写者已对 $b$ 提交过修改（即 $\text{LastHumanRev}(b) > \text{Seen}(K, b)$，若未读取过则退回比较请求自带基准版本 $\text{base\_rev}$），则本次编辑批必被 $\text{Reject}$，同时向写者返回 $b$ 的当前最新内容并刷新 $\text{Seen}(K, b)$。

**强制机制说明**：在操作批应用前，`guardConflicts` 立即查询经浏览器合批落库后的 $\text{LastHumanRev}(b)$ 与持久化表中的 $\text{aiReadRev}(K, b)$（缺失时取 `base_rev`）。只要 $\text{LastHumanRev}(b) > \text{Seen}(K, b)$，谓词立即返回冲突错误并中止模拟，同时调用 `noteSeen` 把当前内容附带给 AI 供下一轮显式阅读后重做；而基于 `replace_text` / `replace_all` 的原文匹配操作若块已被人修改导致原文失配，在应用阶段同样原子失败。

---

### 4.3 形式化保障的已知边界

为保持学术严谨，本文明确划定上述静态/写前契约**不能单独保证**的五类边界（对应系统设计的已知局限）：

1. **纯语义与措辞强度漂移**：当数字、引用与人写保留边界均合法时，安全小改词表之外的同义改写、或 AI 在「待采纳修订」与「AI 未确认文字」内部做出的因果强弱偏移，无法在写入瞬间通过确定性谓词完全判定——这依赖第 7 节揭示的「来源感知审阅」以及独立的临床深度审稿模型（论文二）。
2. **观察记录的集合抽象**：$\text{Nums}(K)$ 以去重规整集合形式存储，不追踪每个数字与特定统计检验或表格单元格的一一语义归属；改前文档任意位置已有的数字也可在句内合法引用；且 0–10 小整数、年份及四舍五入允许存在极低概率的数值偶然碰撞。
3. **「存有原文」不等价于「正确理解原文」**：$\text{src}(c) \neq \text{none}$ 保证了文献可查且摘要/全文已入库（阻断编造与纯空气引用），并支持数字核对，但无法证明模型在起草时真正读懂了跨页方法学细节；摘要摘录存在长度上限（2,400 字）时，截断部分中的数字需依赖全文加载或人工审阅。
4. **外部智能体的会话视野边界**：对于直连 MCP 的外部智能体，平台看不到用户在外部聊天窗口中直接发送的数字输入，这部分数字会被保守地判定为来源不明；同时外部会话观察跨轮累积且不写入平台内建保护记录表。
5. **离线 Word 回流（第 5 期未实现）**：P1–P4 目前在平台结构化文档模型与带来源修订导出上成立；导师在离线 Word 中修改后回传平台进行三方合并的完整闭环仍在设计中（将在未来工作推进）。
