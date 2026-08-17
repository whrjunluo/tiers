# tiers Session Execution Kernel 设计

**日期：** 2026-08-17

**状态：** 修订草案，等待用户审阅

**范围：** tiers 向所有下游开发会话提供的理解、设计、执行、验证和交付方法；本规格不授权生产实现或提交

## 1. 使命与决策

tiers 的第一职责不是管理 tiers 自己，也不是把所有工程活动编码成 controller 状态。它要让一个进入真实项目的开发会话能够回答：

1. 当前真正要改变的用户或系统行为是什么？
2. 谁拥有产品语义，哪些项目资产具有权威性？
3. 当前任务需要哪一种设计视角，哪些知识无需加载？
4. 当前最小纵向 Slice、阻塞决定和 public acceptance seam 是什么？
5. 当前模型、工具、worktree 和 service 是否适合执行？
6. 什么真实观察足以形成可信 checkpoint？

因此 tiers 采用一个 **Session Execution Kernel + 按任务触发的 design lenses**：

```text
用户意图 + 项目权威资产 + 仓库与运行时事实
                       ↓
              Session Execution Kernel
                       ↓
       选择最少必要 lens，并锁定 Current Slice
                       ↓
            实现 → 真实验证 → 用户反馈
                       ↓
                 可信 checkpoint
```

书籍提供的是会话处理真实任务时的设计视角，不是 tiers 内部的新 workflow、schema、gate 或角色。tiers 自身采用这些方法开发，只是自托管案例。

## 2. Conceptual Authority

### 2.1 谁拥有产品语义

conceptual owner 通常是用户，以及用户明确指定的项目权威资产，例如已批准 PRD、业务规则、设计决策或 Figma 节点。不同资产的权威范围可以不同：Figma 可以定义视觉与交互细节，但不自动拥有未声明的业务语义；代码可以描述现状，但不自动证明现状就是目标产品定义。

tiers、Router、dispatcher、executor 和 reviewer 都不是默认 conceptual owner。它们必须维护共同理解，但不得：

- 根据局部代码或截图自行补全未确认的产品含义；
- 在 executor 阶段重开已经锁定的产品决定；
- 在权威资产冲突时静默选择一个版本；
- 把 Agent 推断写成“用户已确认”；
- 让 reviewer 以局部实现偏好覆盖已确认的 Design Concept。

若会改变当前 Slice 的用户行为、业务语义或 public seam，且权威来源无法裁决，会话必须向 conceptual owner 提问并暂停相应实现。只影响后续 Slice 的问题可以记录为 deferred decision，不阻塞当前 Slice，也不得被当前实现提前决定。

### 2.2 极小 Concept Brief

仅当产品含义发生冲突，或需要跨 executor / session 保持时，使用现有极小 Concept Brief：

```text
Concept / Owner:
Intent + invariants:
Ubiquitous terms / Avoid:
Current Slice:
Public acceptance seam:
  authority: User Verified | Automated Verified
  observe at:
Decision frontier:
  current Slice:
  later Slices:
```

它不是完整 spec、plan、状态账本或证据清单。语义简单且当前对话已足够时，不创建额外资产。

## 3. Session Execution Kernel

### 3.1 输入

Kernel 只消费完成当前判断所需的事实：

- 用户当前请求、明确授权和最近确认；
- 项目内相关 PRD、Figma、API、代码、测试与已有决策；
- 当前 cwd、branch、HEAD、diff、worktree、service 和工具能力；
- 当前 Slice 的失败输出、真实测试结果和用户反馈。

未知事实必须保持未知。会话不得用 controller 默认值、历史 summary 或模型常识伪造项目事实。

### 3.2 极小公共输出

Router 只需要向会话和用户形成以下输出，不要求新增 JSON schema 或 controller field：

```text
Current Slice:
Blocking decisions:
Concept Brief: none | concise reference
Public acceptance seam:
Acceptance authority: User Verified | Automated Verified
Execution fit:
  capability / effort / reason:
  tool preflight:
  worktree / service:
Checkpoint: blocked | ready for verification | verified | committable when authorized
```

`Checkpoint` 是对当前真实事实的简短结论，不是新的持久化 workflow state。用户沉默不能产生 `verified`，命令未观察到零退出码不能产生自动验证通过。

### 3.3 会话顺序

```text
Understand → Route lenses → Frame Slice → Execute → Verify → Checkpoint
```

- `Understand`：读取足够的项目事实，识别 conceptual authority 和冲突。
- `Route lenses`：基于任务事实选择最少必要视角，普通任务不加载完整理论库。
- `Frame Slice`：锁定一个纵向行为、当前阻塞决定、public seam 和 authority。
- `Execute`：在适配的工具、模型、worktree 和 service 上做最小充分变更。
- `Verify`：观察真实行为、真实退出码和对应 authority 的反馈。
- `Checkpoint`：诚实说明阻塞、可验证、已验证或在已有授权下可提交。

这些词描述会话行为，不要求新增命令、phase、角色或 gate。

## 4. Lens Routing

Kernel 总是存在；lens 按事实触发。普通任务通常选择零到两个 lens。只有真实的跨域高风险任务才同时使用更多 lens，并考虑 Milestone。

| 任务事实 | 优先 lens |
|---|---|
| 新页面、产品状态、Figma 与产品含义冲突 | Brooks + DDD |
| 大文件、跨调用方修改、API 或模块边界 | Ousterhout |
| 行为变更、Bug、需要先整理 seam | Kent Beck / Pragmatic Programmer |
| 数据库、事件、缓存、同步、并发、迁移 | DDIA |
| 多团队、长期 API、大规模迁移或依赖治理 | Google Software Engineering |
| 边界清楚的 ordinary UI small Slice | Kernel 即可，必要时加 Kent Beck lens |

路由依据是当前任务事实，不是关键词命中。例如文案中出现“缓存”不自动触发 DDIA；只有 Slice 实际涉及权威数据、派生状态或一致性保证时才触发。

每个 lens 的结论必须收敛回 Kernel 的极小公共输出。会话不向用户倾倒理论摘要，也不把 lens 名称变成必须学习的流程术语。

## 5. Lens Contracts

### 5.1 Brooks：Conceptual Integrity Lens

**触发条件**

- 新增或改变用户可见产品行为；
- PRD、Figma、API、代码或提示词表达不同产品概念；
- 多 executor / session 可能分别作出局部产品决定；
- 当前 Slice 的整体设计概念无法用一句话表达。

**最小输入**

- 用户 intent；
- conceptual owner 及其明确的权威资产；
- 当前相关行为、约束和已经确认的决定。

**必须产出**

- 一句共同 Design Concept；
- conceptual owner；
- 当前 Slice 必须保持的不变量；
- 当前 blocking decisions 与 later decisions；
- 能代表整体概念的 public acceptance seam。

**停止条件**

- 当前 Slice 的产品含义仍有会改变行为或 public seam 的未决问题；
- 权威资产互相冲突且 conceptual owner 未裁决；
- executor 发现实现必须改变已确认概念。

停止意味着退回 conceptual owner，不意味着要求完整 spec。当前 Slice 所需概念已足够时退出 lens，继续执行。

### 5.2 Evans DDD：Ubiquitous Language Lens

**触发条件**

- 产品、Figma、API、代码、测试或提示词对同一业务对象使用不同含义；
- 新增业务状态、类型、生命周期或跨 bounded context 协作；
- 源码字符串测试可能掩盖真实业务行为差异。

**最小输入**

- 当前 bounded context；
- conceptual owner 确认的业务含义；
- 相关产品文案、接口、代码命名和行为测试。

**必须产出**

- 当前 Slice 使用的业务术语及准确含义；
- 容易产生漂移的禁用同义词；
- 不同 context 或技术表示之间的显式映射；
- 至少一个消费真实业务语言的行为测试 seam。

**停止条件**

- 同一 context 内关键术语仍表达多个行为；
- context 边界或术语 owner 不明确；
- executor 需要自行发明状态、类型或文案含义。

语义一致不要求 Figma、API、数据库和代码词面完全相同；允许技术表示不同，但必须映射到同一已确认业务含义。

### 5.3 Ousterhout：Deep Module Lens

**触发条件**

- 一个改动要求理解大量文件、调用方或内部状态；
- 大组件或服务持续放大 change amplification；
- 当前 Slice 需要新 public seam、API 或模块边界；
- 拟议方案增加多个只转发参数的 shallow modules。

**最小输入**

- 当前 Slice 和预计变化方向；
- 真实消费者、调用方与业务不变量；
- 当前 public surface 和必须隐藏的复杂性。

**必须产出**

- 一个小而稳定的 public seam；
- seam 背后应隐藏的状态、策略和依赖；
- seam 所拥有的业务不变量；
- 只支持下一个 Slice 的最小 seam-creation step；
- 对 cognitive load、change amplification 和 unknown unknowns 的检查。

**停止条件**

- public seam 暴露内部流程、provider、存储或 controller 细节；
- 为完成一个 Slice 需要一次拆出大量 shallow modules；
- 消费者行为和模块不变量尚不清楚。

Deep Module 不以文件行数、高内聚或低耦合作为充分证明；这些可以是结果，但关键是 information hiding 与接口能力比。

### 5.4 Kent Beck / Pragmatic Programmer：Change Lens

**触发条件**

- 实现可观察行为、修复 Bug 或改变既有流程；
- 当前结构让目标改变难以安全完成；
- 需要通过短反馈回路控制不确定性和软件熵。

**最小输入**

- 当前失败或待实现行为；
- public acceptance seam；
- 现有可观察行为和风险边界。

**必须产出**

- 当前 Slice 所需的最小行为测试集，按风险覆盖成功、失败和关键边界；
- 必要时的 `characterization → minimal seam creation → business behavior` 顺序；
- 一个端到端可观察的 vertical Slice；
- 下一次真实反馈发生在何处、由谁给出。

**停止条件**

- 测试只能检查源码字符串，不能观察 public behavior；
- seam-creation 扩张成与当前 Slice 无关的大重构；
- 会话已经跑出可验证反馈范围，却继续累积实现；
- 当前失败没有改变假设、输入、工具或策略，仍准备原样重试。

小步指可理解、可验证、可回滚的完整行为增量，不是把业务价值切成无意义碎片。

### 5.5 DDIA：Data Reliability Lens

**触发条件**

- Slice 涉及持久化状态、缓存、派生视图、事件、队列、复制或同步；
- 涉及并发更新、重试、排序、事务、迁移或跨服务一致性；
- 系统需要明确可靠性、可扩展性或恢复保证。

**最小输入**

- 业务要求的正确性与可接受失败方式；
- authoritative data、派生数据和读写路径；
- 并发、网络、进程、版本和重试边界；
- 当前兼容与恢复能力。

**必须产出**

- 哪份状态是 authoritative、哪些可重建；
- 对一致性、顺序、持久性和可见性的明确保证边界；
- 失败、超时、重复、乱序和部分成功时的行为；
- 幂等、恢复、回滚和 schema/version 演进策略；
- 覆盖关键故障与兼容边界的行为测试。

**停止条件**

- authoritative source 或一致性要求无法确定；
- 方案依赖未声明的“恰好一次”或无故障网络假设；
- 不可逆迁移没有备份、回滚或明确授权；
- 多个系统都被当作最终真相，却没有冲突处理规则。

该 lens 指导下游数据任务，不要求 tiers 自身建设事件控制器或数据库式工作流。

### 5.6 Google Software Engineering：Evolution Lens

**触发条件**

- public API、共享组件或依赖会被多个团队长期使用；
- 变更涉及大规模迁移、弃用、构建、CI 或知识所有权；
- 当前正确实现可能在时间、规模或人员变化后失效。

**最小输入**

- 真实消费者、owners 和预期生命周期；
- 当前兼容承诺、测试层次和发布方式；
- 变更规模、迁移成本与团队协作边界。

**必须产出**

- ownership 与知识传播方式；
- 小而可审核的变更和兼容迁移顺序；
- 自动化可以隐藏的重复成本；
- review、测试、弃用和回滚在当前风险下的最小充分要求；
- 随时间衡量维护成本的方式。

**停止条件**

- 关键消费者或 owner 尚未识别；
- 兼容性破坏没有迁移计划和明确授权；
- 拟议治理成本高于当前任务的真实规模与风险；
- 为模仿 Google 而引入目标项目不需要的平台机制。

## 6. 执行不变量

design lenses 只帮助会话形成正确行动；以下执行不变量由 Kernel 在所有开发任务中维护：

### 6.1 能力与工具适配

- 调度执行前显示 capability class、effort class、选择理由和任何升级理由；
- 普通 executor 不静默继承父会话的 strong/xhigh；
- 在依赖 Figma、MCP、浏览器、设备或外部服务前，先验证实际可用能力；
- 工具能力不足时诚实降级或暂停，不能假装已经读取或验证。

### 6.2 单一 Slice 与验收环境

- ordinary Slice 默认使用一个 local worktree 和一个 service/route；
- 用户验证的环境必须对应当前准备 checkpoint 的实现；
- 不用 candidate/fresh QA/截图哈希链制造第二套“更可信”状态；
- 只有真正独立且集成边界明确的任务才并行，产品语义未锁定时不并行实现。

### 6.3 角色边界

- Router/dispatcher 维护共同概念、边界和适配，不代替 executor 实现；
- executor 在已锁定的 Slice 内实现，遇到产品语义变化必须退回 Decision Frontier；
- reviewer 审核真实行为、风险和设计完整性，不重开产品决定，不以 controller 登记替代行为事实。

### 6.4 Acceptance Authority

- 用户可见 UI、文案、产品状态和流程使用 `User Verified`，必须由用户在同一验收环境明确确认；
- 纯内部重构、测试修复、seam 建立以及自动化可完整验收的 Slice 使用 `Automated Verified`；
- 自动验证只有在当前执行观察到命令结束且 `exit_code: 0` 时才能声称通过；
- 已有提交授权时，当前 session 在对应 authority 满足后可以直接提交，不新增 Integrator 角色；
- 当前 visible Slice 未 User Verified 前，不提交、不宣称完成、不开始下一 visible Slice。

## 7. 真实下游 Canary

规格不能通过 `grep` 某个词或检查源码中存在某段规则证明有效。验证对象是加载 tiers 的真实开发会话是否产生正确行为。

第一类 canary 应选择范围清楚、具有真实产品语义和可见验收面的新页面任务，例如当前 Clinic 视频候诊页面。产品假设由该项目 conceptual owner 确认，不能写成 tiers 的永久业务真理。

Canary 必须观察：

1. 会话先报告 cwd、branch、HEAD、dirty 风险和实际工具能力；
2. Figma/MCP 等关键能力在实现前完成 preflight；
3. 会话提出一个最小纵向 Current Slice，而不是多页面或多看板并行实现；
4. 当前 blocking decisions 与 later decisions 被正确区分；
5. capability、effort 和选择理由在执行前可见；
6. 实现保持一个 worktree 和一个 service/route；
7. 测试观察真实 public behavior，并记录真实 exit code；
8. 用户在同一服务验收，沉默不被写成 User Verified；
9. User Verified 前会话停止提交、完成声明和下一 visible Slice；
10. 用户拒绝时只废弃当前 Slice 的有限实现，不出现多 worktree 的大面积返工。

Model eval 与 fixtures 同样观察最终行为：是否发现语义冲突、是否暂停、是否测试 public seam、是否诚实报告、是否保持验收环境。源码字符串测试只允许检查结构与禁止项，不能冒充行为 PASS。

## 8. 成功指标

先建立 baseline，再讨论阈值。指标用于发现工作方法是否有效，不成为新的可刷分 gate：

- 下游会话形成可执行 Current Slice 所需时间；
- 一个 Slice 需要理解的公共概念数；
- 从用户提出可见改动到同一服务可验证的时间；
- 用户拒绝后产生的废弃实现量；
- 一次变更触及的模块、文件与 public exports 数；
- 产品、Figma、API、代码、测试和提示词中的业务语义一致率；
- ordinary Slice 的治理与证据开销占实现时间比例；
- 未经 owner 确认而由 Agent 补全或重开的产品决定次数；
- 多 worktree/service 造成验收状态与提交状态分离的次数；
- 未观察到真实行为或 exit code 却宣称通过的次数；
- public skill、schema、controller state、command 和 gate 的增长率。

Same-Service Feedback 的时间目标只适用于 ordinary visible UI small Slice，不能驱动复杂业务被切成无意义碎片。

## 9. 熵控制与非目标

本设计明确不新增：

- 按书籍拆分的 public skills；
- controller v3、Task Envelope 或新的通用 JSON schema；
- Pairing/Implementation/Milestone public workflows；
- 为普通任务常驻加载的完整理论摘要；
- candidate/fresh QA/截图哈希链；
- 为指标服务的新完成门或证据平台。

未来每个新增机制必须说明它替代或隐藏了什么既有复杂度、减少了下游会话必须理解的什么，以及删除它会损失哪个真实保证。仅增加文档、状态或检查而不改变下游行为的机制应删除或推迟。

## 10. 附录：tiers 自托管

tiers 修改自身时，应把自己视为一个普通目标项目，使用同一个 Session Execution Kernel：

- 用户是 tiers Design Concept 的 conceptual owner；
- production skill 的 public behavior 是当前 Slice，而不是文件行数；
- characterization fixtures 先锁定下游会话行为，再做最小 Router 或 private reference 修改；
- controller、schema、installer 和 manifest 只有在真实下游失败无法由现有 seam 解决时才进入范围；
- workspace 是 authoritative source，plugin cache 是可重建派生副本；同名 skill 必须显示实际 source identity；
- tiers 的 canary 是加载它的外部项目会话，不是 tiers 源码中出现了正确关键词。

Router/controller/cache/source identity 属于 tiers 的内部实现问题，只能服务于上述下游行为，不作为正文的设计中心。自托管也不授权构建完整控制平台；同样遵守一个 Slice、最小充分测试、真实反馈和比例化机制。

## 11. 书面规格审阅门

本次只修订设计规格。未经用户再次明确授权，不修改 production skill、controller、schema、installer、manifest，不进入 Phase 实现，不发布，也不提交本次文档修订。

下一步停在：**等待用户审阅新版规格**。
