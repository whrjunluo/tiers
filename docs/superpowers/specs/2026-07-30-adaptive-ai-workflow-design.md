# 适应式 AI 工作流设计

## 背景

当前 dev-workflow 把 tier、brainstorming、grilling、spec、plan、execution choice 和 TDD 串成固定流水线。它在模型能力较弱、任务上下文容易丢失时提供了保护，但现在会让描述已经明确的任务重复提问、重复确认和重复生成文档，也把测试方法误当成所有任务必须遵守的执行顺序。

目标是让 AI 按用户描述和仓库事实自主工作：需求清晰时直接执行，需求不清晰时主动挖掘；流程约束结果、风险和授权，不约束每一步思考方式。

## 核心原则

1. **目标优先**：用户描述、仓库事实、验收标准和明确非目标构成执行合同。AI 可以自主决定低风险实现细节。
2. **按需澄清**：只有关键目标、可观察行为或产品选择不明确时才询问用户。
3. **按需挑战**：只有方案存在矛盾、高风险假设或不可逆选择时才使用 grilling。
4. **验证导向**：完成前必须证明结果，但不强制所有任务采用同一种测试顺序。
5. **风险决定证据，不决定仪式**：tier 用于决定影响面分析和验证深度，不再映射固定 skill 链。
6. **授权边界不变**：删除、强制推送、发布、部署、付费、凭证/隐私访问和关键产品选择仍需明确授权。

## 意图对齐路由

AI 在读取用户描述与仓库上下文后，内部选择一种状态：

### `ready`

目标、关键行为、边界和验收方式足够明确。AI 写入简短理解证据后直接进入执行，不要求用户重复批准，不强制 brainstorming、grilling、spec 或 plan。

### `clarify`

至少存在一个会显著改变结果的未决问题，例如两个互斥产品行为、缺少验收标准或目标与仓库事实冲突。AI 使用 brainstorming 或直接逐题澄清；每次只询问真正阻塞的一个问题。问题解决后进入 `ready`。

### `challenge`

已有方向基本清楚，但方案包含高风险假设、不可逆动作、跨系统迁移或相互矛盾的约束。AI 只对这些未决点使用 grilling，不重新盘问已经明确的需求。问题解决后进入 `ready` 或报告 `blocked`。

用户显式要求 brainstorming、grilling、spec、plan、TDD 或某种执行模式时，显式指令优先。

## Skill 路由

- `brainstorming` 保留为需求发现工具，不再是所有功能任务的前置硬门。
- `grilling` 保留为方案挑战工具；`grill-me` 继续作为兼容入口。
- 两者不得自动串联。brainstorming 输出已经消除关键不确定性时直接进入执行；只有仍存在高风险假设时才追加 grilling。
- spec 和 plan 按实际复杂度生成。跨模块设计、迁移和多个独立交付单元通常需要；清晰的单目标任务不需要为了 tier 生成文档。
- execution mode 由 AI 根据任务依赖关系和宿主原生能力自主选择，用户可以覆盖。默认 single；只有可独立并行的工作才选择 multi-agent。

## 验证策略

TDD 从硬编码阶段改为可选验证策略：

- 已知 bug、共享契约变化和适合稳定复现的逻辑优先使用 Red/Green。
- 配置、文档、生成文件、探索性改造或只能通过集成环境验证的任务，可以选择契约检查、测试后补、静态检查、构建、浏览器演练或真实请求验证。
- AI 必须说明选择了什么验证方式，以及为什么足以覆盖本次风险。
- `complete` 仍要求非空验证证据和残余风险；现有 `evidence.tests` 字段兼容保留，但语义扩展为“验证命令及结果”，不要求命令一定是单元测试。
- 用户明确要求 TDD 时，必须严格遵循 test-first。

## Controller 调整

### Phase 模型

新增：

- `align`：默认起始阶段，完成意图判断与理解证据。
- `execute`：通用实施阶段，不规定 test-first 顺序。

兼容保留：

- `brainstorm`、`grill`：可选澄清/挑战阶段。
- `spec`、`plan`：可选文档阶段。
- `tdd`：旧状态和用户显式 TDD 的执行阶段，视为 `execute` 的严格子模式。
- `review`、`business-verify`、`fidelity-verify`、`done`：继续承担完成验证。

新任务从 `align` 开始。旧状态不自动重写，现有 phase 均继续合法。

### Understanding gate

`understand` 保留，因为 AI 在执行前必须能说清目标和验收方式，但它不再等价于用户确认或文档审批。清晰任务可以由 AI 根据描述和仓库事实直接生成 evidence 并通过；只有 `clarify/challenge` 存在关键开口时才暂停询问。

### Plan 与 execution choice

- 没有 plan 的 L0–L4 均允许使用默认 single 进入 `execute`。
- 存在 plan 也不再强制用户做一次 execution choice；未选择时沿用默认 single。
- AI 或用户选择 multi-agent 时才绑定 plan hash；multi-agent 仍要求真实 plan，因为并行任务需要明确依赖边界。
- 用户可以显式要求 single 或 multi-agent。宿主原生能力不可用时记录原因并回退 single。

### Completion gate

保留以下机械校验：

- 当前 understanding 与目标范围仍匹配。
- 存在验证命令、成功结果和残余风险记录。
- 显式 business/fidelity/external-review 要求对应证据完整。
- 发布、部署和其他外部状态变更已经获得授权。

controller 不再机械校验是否走过 brainstorming、grilling、spec、plan 或 tdd。

## Tier 新职责

- L0：架构或迁移风险，需要更完整的边界、回滚和验证证据；不自动强制特定对话 skill。
- L1：完整流程或多分支设计，需要清楚的 acceptance；若用户描述已经完整，可直接执行。
- L2：共享行为或消费者变化，需要影响面和回归验证。
- L3：已知 bug 或隔离新增，需要根因/边界和目标验证。
- L4：无逻辑影响的微调，需要与风险相称的最小验证。

tier 不能单独触发 brainstorming、grilling、spec、plan、external review 或 multi-agent。

## 用户交互规则

AI 只有在下列情况下必须暂停：

- 两个或以上互斥结果都符合现有描述，且仓库无法证明选择。
- 需要新的权限、凭据、付费、发布、部署、删除或不可逆操作。
- 关键产品行为或验收标准缺失，猜测会实质改变目标。
- 外部依赖或环境状态让结果无法验证。

命名、局部结构、测试组织、低风险错误处理和仓库内可推断的实现细节由 AI 自主决定，并在最终结果中说明重要判断。

## 兼容性与迁移

- workflow state schema 继续读取旧 `brainstorm/grill/tdd` 状态。
- 新状态使用 `align/execute`，不批量迁移历史封存记录。
- `evidence.tests` 保持字段名，避免破坏旧状态与已有工具；文档统一解释为验证证据。
- `choose-execution` 保持兼容，但默认 single 不需要显式调用。
- 已安装的 brainstorming、grilling、TDD skills 不删除，只改变自动触发策略。

## 测试与验收

1. 新 L1 任务从 `align` 开始，并可在有效 understanding 后无 spec/plan 进入 `execute`。
2. 带 plan、未显式选择 execution mode 的任务可按默认 single 执行。
3. multi-agent 仍必须有真实 plan 并绑定 hash。
4. `brainstorm/grill/tdd` 旧状态继续通过 schema 和续行检查。
5. `complete` 接受构建、静态检查、浏览器或请求等成功验证证据，不要求测试命令名称。
6. skill 与 README 明确 brainstorming/grilling/TDD 均为按需工具，tier 只决定风险和证据深度。
7. business、fidelity、external review、发布授权和 sealed-state 完整性测试保持通过。

## 非目标

- 不移除 tier、controller、understanding 或 completion seal。
- 不让 AI 越过用户授权执行不可逆或外部状态变更。
- 不把“自主”解释为忽略测试、验收、设计源或真实业务环境。
- 不在本次重写 external-agent provider、suspend/resume 或 Goal confirmation 合同。
