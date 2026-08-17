# tiers Deep Kernel 设计

**日期：** 2026-08-17

**状态：** 对话方向已批准，待书面规格审阅

**范围：** `tiers/dev-workflow` 的长期简化方向；本规格不授权生产实现

## 1. 决策

tiers 采用 **Deep Kernel** 方向：继续只提供一个公共 `dev-workflow`，把普通变更需要理解的概念收敛到少量稳定接口，把模型路由、工具预检、controller 兼容、证据格式、source identity 和 milestone 审核隐藏为按风险触发的内部能力。

目标不是把 `SKILL.md` 裁到某个行数，而是：

- 维护共同设计概念和业务语义的一致性；
- 缩短从设计决定到真实用户反馈的时间；
- 降低一个 Slice 需要理解的公共概念、状态、文件和工作树数量；
- 让复杂能力具有小接口和大能力，而不是拆成一组 shallow skills；
- 让真实行为与权威事实高于 controller、报告和缓存中的派生状态；
- 让代码在跨 session、跨版本和跨团队演进时仍可理解、兼容和恢复。

本设计明确不选择：

- 为每本参考书增加独立 workflow、skill、schema 或 gate；
- 立即建设事件控制器、controller v3 或 Task Envelope；
- 立即进行 `SKILL.md` 的全量裁剪；
- 把普通 UI 小步升级为 candidate、fresh QA、截图哈希或多 reviewer 流程；
- 用更多流程状态弥补业务语义、工作树或验收环境不一致。

## 2. 理论边界

六组思想不作为六套流程并列存在。每组只回答一种设计问题：

| 思想来源 | 在 tiers 中的唯一职责 |
|---|---|
| Brooks《设计的设计》 | 确定共同设计概念由谁维护，如何保持 conceptual integrity |
| Evans DDD | 确定产品、Figma、API、代码与测试共享的业务语义 |
| Ousterhout | 确定复杂能力如何隐藏在小而稳定的接口之后 |
| Pragmatic Programmer / Kent Beck | 确定下一小步如何通过 TDD 和反馈安全完成 |
| DDIA | 确定权威事实、派生视图、失败恢复、兼容和版本身份 |
| 《Google 软件工程》 | 确定代码和知识如何跨时间、团队和规模持续演进 |

出现表面张力时按问题归属裁决：

- 产品含义由 conceptual owner 和 ubiquitous language 裁决；reviewer 不能重开产品决定。
- 模块接口由 information hiding、认知负担和 change amplification 裁决；文件小不代表模块深。
- 变更顺序由最短高价值反馈回路裁决；小步不等于欠测或切碎业务行为。
- 状态冲突由 authoritative source 裁决；派生记录不能覆盖真实行为。
- 团队规范按长期维护收益和实际风险裁决；Google 规模的机制不默认适用于普通 Slice。

## 3. 五条核心不变量

核心 Router 最终只需表达以下不变量，不需要向普通任务解释其理论出处：

1. **语义有 owner。** 改变用户行为、业务含义或 public seam 的未决问题必须由 conceptual owner 锁定。
2. **验收有唯一事实边界。** 一个 Slice 默认只绑定一个权威实现工作树、一个 service/route 和一种 acceptance authority。
3. **复杂能力隐藏在小接口后。** 内部策略可以复杂，普通任务不得理解 provider、controller schema、证据账本或缓存实现。
4. **真实行为高于流程记录。** 实际观察到的命令退出码、public seam 行为和用户明确确认高于 phase、summary、grader 或二手报告。
5. **机制成本与风险成比例。** 普通 Slice 走最短反馈路径；Milestone、外部审核和额外证据只由具体风险触发。

任何新增公共概念都必须合并、删除或私有化至少一个既有公共概念。该约束用于设计审查，不成为新的 controller gate。

## 4. Authoritative Source 模型

tiers 使用权威事实与派生视图的区分来处理状态，而不是引入新的通用 schema。

| 事实 | Authoritative source | 可重建的派生视图 |
|---|---|---|
| 产品语义 | conceptual owner 的明确决定，以及需要跨 session 保持时的 Concept Brief | 任务摘要、Agent 推断、reviewer 说明 |
| 实现状态 | 当前唯一 worktree 的 HEAD 与 diff | candidate 状态、实现报告 |
| 运行状态 | 用户实际验收的唯一 service/route | 截图、视觉报告、临时 QA 服务 |
| 自动验证 | 当前执行观察到已结束命令的真实 exit code 和行为输出 | final summary、tests evidence 摘要 |
| 用户验证 | 用户对当前 surface 的明确确认 | Agent 推测、沉默、超时 |
| 发布版本 | workspace source commit 与发布动作 | plugin cache 中的同名 skill |

若派生视图与权威事实冲突，当前 Slice 必须以权威事实为准，并使派生视图失效或重建。禁止增加一层 reconciliation 状态掩盖冲突。

工作流不是数据库，不需要为了采用 DDIA 思想而复制数据库基础设施。本模型只吸收事实边界、失败恢复和版本演进原则。

## 5. 公共 Deep Kernel

### 5.1 普通调用方需要理解的概念

普通 Pairing Slice 最多需要理解：

1. `Current Slice`：本次完成的一个纵向用户或系统行为；
2. `Decision Frontier`：哪些决定阻塞当前 Slice，哪些留给以后；
3. `Public Acceptance Seam`：从哪里观察行为；
4. `Acceptance Authority`：`User Verified` 或 `Automated Verified`；
5. `Checkpoint`：满足验收后是否已有提交授权。

Concept Brief 仍是私有、可选的语义交接 reference。产品含义简单且只存在于当前对话时，不创建额外资产。

### 5.2 唯一公共行为

```text
Frame → Change → Verify → Checkpoint
```

- `Frame`：锁定一个 Slice、owner、public seam、authority 和当前阻塞决定。
- `Change`：必要时先做支持该 Slice 的 seam-creation step，再实现业务行为。
- `Verify`：运行最小充分行为测试集，并在同一 public seam 完成对应 authority 的验收。
- `Checkpoint`：已有授权且验收满足时提交；否则停在明确、可继续的位置。

这四个词描述交互，不要求新增命令、controller phase 或 state field。

### 5.3 必须隐藏的内部能力

以下能力不得成为普通任务常驻概念：

- provider 与模型选择算法；
- Figma/MCP/tool capability preflight 的具体实现；
- controller 的 phase、schema 和历史兼容字段；
- evidence 文件格式、目录和 grader oracle；
- workspace 与 plugin cache 的解析和发布细节；
- milestone reviewer 的选择与 provenance；
- 特定业务、保真、安全和发布检查的完整规则。

Router 只根据当前风险调用相关内部能力，并向用户暴露必要结论。例如模型路由只显示 capability、effort、选择理由和升级理由，不暴露 provider 算法。

## 6. 三类内部路径

Pairing、Implementation 和 Milestone 是逻辑上的内部 deep workflow，不新增为公共 skill。

### 6.1 Pairing

入口是一个可在短反馈周期内验收的 Current Slice。输出是同一环境中得到的明确反馈和可提交 checkpoint。

Pairing 拥有以下不变量：

- 当前 Slice 的产品语义不被 executor 擅自改变；
- visible Slice 必须得到用户显式确认，沉默不算；
- 当前 session 在已有授权且验收满足后可直接提交；
- 默认不创建额外 worktree、service、candidate 或 fresh QA 链。

### 6.2 Implementation

入口是已锁定当前行为和 public seam 的 Slice。输出是经过最小充分行为测试集验证的纵向实现。

Implementation 内允许 Kent Beck 的 seam-creation step：

```text
characterization tests
  → 无可见行为变化的最小结构整理
  → 支持下一 Slice 的 public seam
  → 业务行为 Slice
```

一次只抽取支持下一 Slice 的 seam。禁止借机把大文件一次拆成大量 shallow modules。无可见行为变化且自动化可完整验收时使用 Automated Verified；改变可见 surface 后必须回到 User Verified。

### 6.3 Milestone

Milestone 只在跨业务边界、数据迁移、兼容窗口、安全/支付/隐私、不可逆操作、大规模依赖变化或真实版本发布时触发。

Milestone 隐藏 reviewer 选择、交叉检查和发布证据细节。普通 Slice 不需要理解这些机制，也不因“未来可能发布”提前支付其成本。

## 7. 一致性、失败与演进

### 7.1 单一验收边界

一个 ordinary visible Slice 默认使用一个 local worktree 和一个 service/route。用户看到的服务必须对应当前将要 checkpoint 的实现。多 worktree 或多服务仅在任务确实独立且集成责任明确时使用，不作为 QA 分层手段。

### 7.2 证据诚实

- 只有当前执行观察到命令结束且 `exit_code: 0`，才能声明相应自动验证通过。
- model eval 观察行为结果，不以源码字符串或 legacy phase 登记代替真实行为。
- User Verified 只来自用户明确确认；不得由 Agent、reviewer 或超时推导。
- controller history 与真实行为冲突时，记录兼容差异，但不能反转行为结论。

### 7.3 兼容演进

- 生产修改前先用 characterization tests 锁定现有关键路径。
- 第一批不新增 controller/schema；继续接受现有 state 的缺失或历史形式。
- 迁出内部复杂能力时先保持现有调用兼容，再逐步减少 Router 的无条件加载。
- public seam 的删除必须先识别真实消费方，并提供可验证的迁移路径。
- 重试必须改变输入、假设、能力或策略；不重复制造相同 worktree、service 或状态记录。

### 7.4 Source Identity

workspace 是 authoritative source，plugin cache 是可重建派生副本。发布关系最终应能显示：

- source repository identity；
- source commit；
- plugin version；
- publish/build identity。

发现同名 skill 版本不一致时必须显示实际来源，不静默猜测或反向覆盖 workspace。具体格式与发布实现留在内部 adapter，第一阶段不新增公共 schema。

## 8. 测试策略

测试用于保护可观察行为和安全演进，不用于证明文档中出现了正确词句。

### 8.1 Characterization

第一阶段优先锁定：

- 普通 visible UI Slice 不需要 candidate/fresh QA/hash 链；
- current blocking decision 会暂停实现，later decision 不阻塞当前 Slice；
- 自动验证必须来自 observed exit 0；
- visible Slice 在 User Verified 前不能宣称完成；
- Automated Verified 不要求用户承担纯内部验收；
- 同一 Slice 保持唯一 worktree/service；
- controller phase 缺失不能否定已经发生的真实行为测试。

### 8.2 行为测试

每个 Slice 使用当前风险所需的最小行为测试集，覆盖成功、失败和关键边界。源码 `grep` 只用于结构和禁止项检查，不能冒充 workflow behavior PASS。

### 8.3 Canary

选择一个真实但范围清晰的新页面作为 canary，观察：

- Concept Brief 是否只在语义需要时出现且保持极小；
- 是否完成一个纵向 Slice，而非多套局部实现；
- 是否保持一个工作树和一个验收服务；
- 是否展示模型能力/成本等级和理由；
- 是否在同一环境得到用户反馈；
- 是否在 User Verified 前停止提交和下一可见 Slice。

Canary 结果用于发现设计缺陷，不自动变成新的永久 gate。

## 9. 复杂度与反馈指标

先记录 baseline，再讨论阈值。指标用于诊断，不成为可刷分的新完成门：

- 一个 ordinary Slice 需要理解的公共概念数；
- 一次变更触及的模块、文件和 public exports 数；
- 从用户提出可见改动到同一服务可验收的时间；
- 用户拒绝后产生的废弃实现量；
- 同一业务术语在产品、API、代码和测试中的语义一致率；
- public schema、state field、command 和 export 的增长率；
- ordinary Slice 的治理/证据耗时占实现时间比例；
- 派生状态与权威事实发生冲突的频率；
- source workspace 与已加载 plugin cache 的身份歧义次数。

`SKILL.md` 行数、额外 worktree 数和 strong route 比例是辅助信号，不是目标本身。

## 10. 渐进实施边界

### 阶段 1：锁定公共行为

- 仅添加或调整 characterization fixtures 和现有结构测试；
- 量化普通路径当前无条件加载的概念和规则；
- 不修改 controller、schema、installer、manifest 或发布协议；
- 不以测试 oracle 的 legacy phase 要求倒逼生产流程增加状态。

### 阶段 2：一次隐藏一个内部能力

- 每次选择一个高成本、低频能力迁出普通加载路径；
- 保持一个公共 `dev-workflow`，不新增 Pairing/Implementation/Milestone skills；
- 每次迁出前后验证公共行为等价，并测量认知与反馈成本是否下降；
- 新增引用必须具有明确触发条件，不能只是横向拆分同一流程。

### 阶段 3：根据真实失败决定是否演进控制器

只有在 Deep Kernel 后仍反复出现并发状态恢复、幂等、审计或跨 session 一致性故障时，才评估事件模型或 controller 演进。必须先证明私有 adapter 和现有 state 无法解决，再设计新的公共协议。

## 11. 熵控制与删除规则

任何后续提案必须回答：

1. 它替代或隐藏了哪条现有规则？
2. 它减少了普通 Slice 需要理解的什么？
3. 它是否可以只在具体风险出现时加载？
4. 删除它会失去哪个真实用户或系统保证？
5. 它是否增加了 public schema、state、command、role 或 export？若增加，为什么私有实现不够？

答不出第 4 项的机制不进入核心。只增加文档行数、状态记录或证据文件而不降低真实失败风险的机制应删除或推迟。

## 12. 日常 Pairing 协议

1. 用一句话确定当前可见结果。
2. 仅在产品语义冲突或需要跨 session 保持时补极小 Concept Brief。
3. 明确 current blocking decisions；later decisions 不提前实现。
4. 执行前显示 capability、effort 和理由，普通 executor 不静默继承 strong/xhigh。
5. 在当前唯一 worktree 完成一个纵向 Slice。
6. 运行最小充分行为测试集，只报告真实观察结果。
7. 在同一 service/route 交给对应 authority 验收。
8. 用户可见行为得到明确 User Verified 后，已有提交授权则当前 session 直接提交。
9. 当前 Slice 未验收前，不开始下一可见 Slice。

## 13. 书面规格审阅门

本文件只确认设计方向，不授权实现。用户书面审阅通过后，下一步才是编写分阶段实施计划。实施计划必须保持现有 unrelated dirty 文件原样，并为每个批次给出精确允许文件范围、RED/GREEN checkpoint、回滚方式和 scoped commit 边界。
