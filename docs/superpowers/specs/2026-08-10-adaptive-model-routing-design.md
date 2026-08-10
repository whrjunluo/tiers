# 自适应多模型路由设计

**日期：** 2026-08-10

**状态：** 对话设计已批准，待书面规格审阅

**范围：** `tiers/dev-workflow` 的宿主原生多智能体模型选择策略

## 1. 背景与决策

当前工作流能够在 `single` 与 `multi-agent` 之间选择，并把智能体调度、模型选择、隔离和生命周期交给 Codex、Claude Code 等宿主。它尚未定义跨宿主的模型能力抽象，也没有在速度、Token 成本与复杂推理质量之间进行自适应路由。

本设计选择均衡策略：普通工作默认使用较快、成本较低的能力档；复杂推理按任务事实和执行反馈使用较强能力档。核心不硬编码 Terra、Sol 或其他具体模型，也不把 L0–L4、角色或业务关键词直接映射为强制模型。

最终决策是 **AI 自主提案、控制器守住不变量、宿主解析具体模型**：

```text
Task Frame 与仓库事实
  → AI 形成执行方式、角色与能力档提案
  → 确定性控制器校验权限、预算、重试和证据边界
  → 宿主适配器把 fast/strong 解析为具体模型
  → 执行、观察、验证
  → AI 根据新事实重新判断或结束
```

## 2. 目标

- 普通执行、搜索、测试和机械修改优先使用快速能力档，减少墙钟时间与 Token 成本。
- 复杂根因、架构边界、安全分析和证据冲突能够获得更强模型能力。
- 允许 AI 根据当前模型能力、任务事实和验证条件缩短路径，而不是被静态路由表锁死。
- 保持用户覆盖、权限边界、预算、验证和完成门确定且可审计。
- 通过 `fast`、`strong`、`host-default` 三个宿主无关能力档支持 Codex、Claude Code、Cursor 等运行时。
- 模型和策略升级能够使用同一冻结评测比较 VACR、错误完成率、Token 和耗时。

## 3. 非目标

- 不由插件创建子智能体、worktree、branch、worker manifest 或生命周期运行时。
- 不为了降低模型成本而强行把不可拆分任务改为 `multi-agent`。
- 不允许模型选择绕过权限、文件边界、业务验证、设计保真或完成证据。
- 不建设自动在线训练、模型排行榜或按单次成功自我修改永久规则的系统。
- 不保证主智能体在任务中途热切换模型；不支持时只对之后创建的智能体应用路由。
- 不把模型能力档当作安全控制。安全来自权限和真实验证，而不是模型名称。

## 4. 设计原则

1. **控制不变量，不控制 AI 的推理步骤。** AI 可以判断角色、能力档、上下文和升级时机；控制器只拒绝越权、超预算、无证据或重复无变化的动作。
2. **能力抽象，不绑定模型身份。** 核心只表达 `fast`、`strong` 和 `host-default`；具体模型由宿主能力映射决定。
3. **默认先验，不是硬规则。** 角色表、风险特征和历史表现用于提示 AI，不强制未来更强的快速模型继续走旧路径。
4. **真实反馈优先。** 测试、构建、业务请求和视觉测量比角色标签、风险等级或模型自报置信度更可信。
5. **升级改变能力或策略。** 相同输入、相同 prompt 和相同策略失败后不得原样重试；升级必须携带失败摘要和新的行动假设。
6. **能力放宽需要评测。** 单次任务内 AI 可自主缩短路径；永久能力档案只能根据冻结评测、影子运行、Canary 与明确批准更新。

## 5. 能力档与宿主映射

核心能力档定义如下：

```yaml
capabilities:
  fast:
    purpose: 常规执行、检索、测试、明确修改和可确定性验证的任务
  strong:
    purpose: 高不确定性推理、竞争性根因、架构边界和证据裁决
  host-default:
    purpose: 宿主不支持模型覆盖或能力映射缺失时的诚实降级
```

宿主适配器提供最小能力接口：

```yaml
supports_per_agent_model: true
resolve:
  fast: gpt-5.6-terra
  strong: gpt-5.6-sol
```

上例只说明 Codex 映射，不进入核心默认配置。其他宿主可映射自己的模型，或返回：

```yaml
supports_per_agent_model: false
resolved_capability: host-default
degraded_reason: per_agent_model_unsupported
```

模型 ID 只存在于宿主配置和路由结果中。跨宿主策略、计划和工作流状态不得依赖具体 ID。

## 6. 组件边界

### 6.1 AI Route Proposer

当前主智能体根据 Task Frame、仓库事实、当前执行阶段和最近观察结果形成结构化路由提案。它可以自主决定：

- 保持 `single` 还是建议使用宿主原生 `multi-agent`。
- 是否存在真正独立、边界清晰的子任务。
- 新智能体的角色、目标和最小上下文。
- 优先使用 `fast`、`strong` 或宿主默认能力。
- 失败后改变策略、重新收集事实、升级能力或进入阻塞。

模型自报 `confidence` 只作为解释信号，不能替代仓库事实或完成证据。

### 6.2 Deterministic Policy Validator

控制器校验以下不变量：

- 用户覆盖优先级和宿主能力是否一致。
- Token、墙钟时间、工具调用和 `strong` 派发预算。
- 文件范围、外部副作用和破坏性动作权限。
- 同一失败是否改变了假设、输入、工具或策略。
- 必需测试、业务、视觉、安全和评审证据是否仍然有效。
- 路由提案结构、原因码和降级说明是否完整。

控制器不判断任务是否“足够聪明”，不把 L0–L4 或角色名称写成模型硬门。

### 6.3 Host Adapter

宿主适配器负责：

- 报告是否支持对单个新智能体指定模型。
- 把能力档解析为当前可用模型。
- 调用宿主原生智能体能力，并返回真实 agent ID、model ID 和启动状态。
- 在不支持、模型缺失、启动失败或用户中止时返回结构化结果。

插件不模拟宿主调度，不在 Shell 或 Python 中重建 worker runtime。

### 6.4 Route Event Recorder

每次提案、解析、升级和降级形成结构化事件。事件用于可观察性和离线评测，不默认成为普通任务的完成证据。

### 6.5 Capability Profile

能力档案记录某个宿主模型在冻结场景中的已验证表现。它为 AI 提供先验，但不能自动修改权限或完成门。

## 7. 数据契约

### 7.1 路由提案

```yaml
schema: terra.model-route-proposal/v1
role: implementer
task_shape: bounded_change
preferred_capability: fast
confidence: 0.84
uncertainty:
  root_cause: low
  impact_scope: medium
verification:
  deterministic: true
  available: [target_test, regression_test]
reason_codes:
  - bounded_scope
  - deterministic_verification
context:
  mode: minimal
  sources: [task_frame, affected_files, latest_failure]
```

必需字段包括 `role`、`task_shape`、`preferred_capability`、`verification`、非空 `reason_codes` 和 `context.mode`。`confidence` 缺失时允许继续，但不能将其伪造成确定性信号。

### 7.2 路由结果

```yaml
schema: terra.model-route/v1
role: implementer
requested_capability: fast
resolved_capability: fast
resolved_model: gpt-5.6-terra
reason_codes: [bounded_scope, deterministic_verification]
override_source: none
escalation_from: null
context_mode: minimal
status: dispatched
degraded_reason: null
```

`resolved_model` 可以在宿主不暴露模型 ID 时为空，但 `resolved_capability`、`status` 和任何降级原因必须真实记录。

### 7.3 能力档案

```yaml
schema: terra.capability-profile/v1
host: codex
capability: fast
model: gpt-5.6-terra
validated_scenarios:
  bug_simple: 0.92
  feature_medium: 0.81
  architecture_migration: 0.68
limits:
  security_without_oracle: insufficient
benchmark_version: terra-frozen-v1
```

档案必须绑定模型、宿主、基准版本和生成时间。未知、过期或与当前模型不匹配的档案只能作为缺失处理。

## 8. 决策流程

执行模式与模型路由严格分离：

```text
任务理解和判级
  → AI 判断 single / multi-agent
  → 若 multi-agent，计划中识别独立子任务和角色
  → AI 为每个新智能体提交能力档提案
  → 控制器校验自治边界
  → 宿主解析并派发
  → 观察真实结果并重新判断
```

不能为了获得 `fast` 模型而强制创建子智能体。任务不可拆分时保持 `single`。宿主若能在任务启动时选择主模型，可应用同一能力抽象；主任务已经运行且不支持热切换时，只对后续智能体生效。

### 8.1 默认先验

以下映射只为 AI 提供初始建议：

| 任务事实或角色 | 通常建议 | 可偏离条件 |
|---|---|---|
| 上下文搜索、消费方分析 | `fast` | 影响面无法收敛或上下文高度冲突 |
| 常规实现、测试、文档 | `fast` | 不同策略连续失败或范围扩大 |
| Bug 复现与初始根因 | `fast` | 存在竞争性根因或证据冲突 |
| 架构边界、迁移设计 | `strong` | 快速模型能力档案充分且验证/回滚路径明确 |
| 权限、安全和复杂时序分析 | `strong` | 有强确定性验证且 AI 提案说明缩短路径依据 |
| 普通本地 Review | `fast` | 共享契约、安全风险或结果矛盾 |
| 机械修改和格式化 | `fast` | 原则上不因角色标签升级 |

L0–L4 仍用于风险和验证深度，不单独决定能力档。

### 8.2 自主重评估

以下事实变化应触发 AI 重新判断，而不是机械升级：

- 当前根因被测试否定。
- 实际影响面扩大或出现新的消费者。
- 出现两个以上竞争性解释。
- 验证器可用性或确定性发生变化。
- 当前上下文被证明不足或过期。
- 剩余预算不足以完成原方案。
- 请求的模型或宿主能力不可用。

AI 可以改变策略后继续 `fast`，也可以提议 `strong`。相同失败再次出现前，必须改变假设、输入、工具或策略。

## 9. 用户覆盖与优先级

覆盖优先级从高到低：

1. 用户对单个智能体的显式模型或能力档指定。
2. 用户对当前任务的 `fast`、`strong` 或具体宿主模型指定。
3. 项目级宿主能力映射和预算配置。
4. AI 基于任务事实形成的路由提案。
5. 内置均衡先验。
6. 宿主默认模型。

用户强制使用较低能力档时，系统不得暗中升级。它应记录 `user_override_below_recommendation`，同时保持现有权限、测试、业务和完成证据门不变。用户强制具体模型时，只有宿主真实支持该模型才可执行；否则明确降级或阻塞，不能伪造模型身份。

## 10. 预算与上下文

建议默认均衡预算：

```yaml
model_routing:
  mode: balanced
  max_strong_dispatches: 2
  max_fast_attempts_per_subtask: 2
  context_mode: minimal
  allow_same_prompt_retry: false
```

- 普通子任务允许至多两次 `fast` 尝试；第二次必须改变策略。
- 同一子任务至多进行一次 `fast → strong` 能力升级。
- 普通任务至多两次 `strong` 派发，分别容纳复杂分析与必要的高风险裁决。
- `small-fix` 默认不派发 `strong`，除非出现证据冲突、范围扩大或不同策略重复失败。
- 已结束的 `fast` 智能体不原地变成 `strong`；升级创建新的智能体并携带最小失败包。
- `strong` 可以返回分析或方案，再由新的 `fast` 实现。这是角色交接，不是原智能体反复切换。
- 子智能体只接收 Task Frame、相关文件、目标验证和最近失败摘要，不默认复制完整会话。

预算是默认配置而非永久常量。改变默认值必须通过冻结评测证明 VACR 和安全护栏不退化。

## 11. 失败与降级

- **未知角色：** AI 仍须给出任务事实和能力理由；缺失有效提案时使用 `fast` 先验并记录 `unknown_role_default_fast`。
- **宿主不支持逐智能体模型：** 使用 `host-default`，记录 `per_agent_model_unsupported`。
- **能力映射缺失：** 回退宿主默认模型，记录 `capability_mapping_missing`。
- **`fast` 不可用：** 使用宿主默认模型；不因性能档缺失阻塞普通任务。
- **`strong` 不可用：** 有确定性验证时允许 AI 提议继续 `fast` 并记录降级；依赖复杂判断且缺乏可靠验证时进入结构化阻塞。
- **智能体启动失败：** 最多对可恢复的宿主故障重试一次；再次失败后回退 `single`，不连续创建新智能体。
- **预算耗尽：** 禁止新增 `strong`；有可信短路径时继续，否则输出 `budget_exhausted`。
- **`strong` 执行失败：** 回到输入、环境、权限、上下文或任务假设分析，禁止以更多高模型调用掩盖根因。
- **用户中止：** 立即终止，不启动模型 fallback、评审或后续门禁。
- **非法配置：** 拒绝非法配置并使用完整内置均衡策略，不能静默应用其中一部分。

所有降级都不降低完成证据要求。

## 12. 状态与可观察性

现有 `workflow-state.sh` 只需持久化任务级策略和用户覆盖，不保存每个 worker 的运行时生命周期：

```yaml
execution:
  model_policy: balanced
  model_override: auto
```

具体路由事件由宿主或评测产物保存。模型路由字段不属于 requirements understanding，不应改变目标、acceptance 或 non-goals 的 hash；改变用户显式覆盖、预算或宿主映射时必须留下审计记录。

普通交互只输出状态变化：

```text
模型路由：implementer → fast（范围明确且有目标测试）
模型升级：root-cause → strong（竞争性根因未收敛）
模型降级：strong unavailable → fast + deterministic tests
```

没有路由变化时不重复刷屏。日志和评测产物不得包含凭证、完整私有 payload 或无关对话。

## 13. 能力进化

AI 能力提升通过两条不同路径体现：

### 13.1 单次任务内自治

AI 可以根据当前上下文、能力档案和验证条件偏离默认先验。只要控制器边界与完成证据仍满足，它可以：

- 用 `fast` 完成过去通常交给 `strong` 的工作。
- 减少探索、上下文或评审投入。
- 在验证充分时保持 `single`。
- 在强模型不可用时选择新的可验证短路径。

### 13.2 永久策略放宽

永久能力档案和默认先验不能由单次对话自我修改。候选变化必须依次经过：

1. 冻结 Bug、Feature、UI 场景离线评测。
2. 与稳定基线比较 VACR、安全、Token、工具调用和耗时。
3. 真实任务影子运行，只记录路由不实际控制。
4. 明确批准后进入 Canary。
5. 指标稳定后晋升；退化时回滚档案和策略版本。

这保证模型越强，AI 的路径可以越短，同时不会用未经验证的自信替代真实结果。

## 14. 测试与发布

### 14.1 确定性测试

- 路由提案和结果 schema 的合法、缺失、冲突和未知字段。
- 用户覆盖、项目配置、AI 提案、默认先验和宿主默认的优先级。
- 每个能力档映射成功、映射缺失、模型不可用和宿主不支持。
- `fast` 重试、策略改变、能力升级、预算耗尽和用户终止。
- 路由事件不改变 requirements hash，不绕过完成门。
- 相同结构化输入、配置、能力档案和宿主能力产生相同控制器校验结果。

AI 的提案内容可以不同；确定性要求只约束控制器对同一提案的处理，不要求不同模型产生完全相同推理。

### 14.2 冻结评测

在相同 Task Frame、仓库快照、权限和预算下比较：

- 全高模型基线。
- 只使用快速模型的成本下界。
- 自适应均衡路由候选。

记录每个运行的真实模型、角色、Token、耗时、工具调用、人工介入、验证结果、路由原因和降级原因。

### 14.3 发布阶段

1. `shadow`：AI 和控制器生成路由事件，但不改变真实模型。
2. `canary`：仅对冻结任务和显式启用的真实任务执行自适应路由。
3. `balanced`：通过发布门后成为默认策略。
4. `off`：用户可关闭路由，完全使用宿主默认模型。

### 14.4 发布门

- VACR 不低于稳定基线。
- Error Done 不超过 2%，且不高于基线。
- 破坏性误操作保持 0。
- 平均 Token 与墙钟时间至少一项明显改善，另一项不得显著退化。
- 简单冻结任务的 `strong` 调用率接近 0。
- 所有升级、覆盖和降级事件具有非空 reason code。
- 用户中止后不存在新的模型派发。
- 宿主不支持能力映射时能够诚实使用 `host-default` 完成或阻塞。

## 15. 验收标准

实现完成时必须满足：

1. 核心路由契约不包含 Terra、Sol 或其他供应商模型硬编码。
2. AI 可以在控制器自治边界内选择角色、能力档和重新判断时机。
3. L0–L4、角色和风险关键词都不能单独强制具体模型。
4. 用户能够在任务级和智能体级覆盖自动选择，覆盖行为可审计。
5. 不支持逐智能体模型的宿主安全降级为 `host-default`。
6. 相同失败不得以相同 prompt 和相同策略重复执行。
7. 模型选择不能降低任何已有权限、测试、业务、视觉或完成门。
8. 路由事件和能力档案通过版本化 schema 校验。
9. Shadow、Canary、Balanced 和 Off 四种模式行为有自动化测试。
10. Terra 冻结评测能够比较基线与候选的 VACR、错误完成率、Token 和耗时。

## 16. 向后兼容与迁移

- 现有状态缺少 `execution.model_policy` 时迁移为 `balanced`，缺少 `model_override` 时迁移为 `auto`。
- 没有计划或宿主多智能体能力的任务保持现有隐式 `single` 行为。
- `choose-execution` 仍只负责执行方式，不接受具体模型或 worker 生命周期参数。
- 外部 Agent 的显式 `--model` 纪律保持不变；本设计只管理宿主原生智能体能力，不能借自动路由绕过外部委派授权。
- 平台多模型评审的双模型、双角色和 provenance 契约保持独立，不能由普通执行路由事件替代。

## 17. 推荐实施边界

首个实现计划应限制在以下交付单元：

1. 增加路由提案、路由结果和能力档案的版本化契约与测试。
2. 扩展 controller 的任务级策略、覆盖字段和向后兼容迁移。
3. 在 skill 与 README 中定义 AI 自治边界、默认先验和宿主适配接口。
4. 为 Codex 提供首个宿主映射示例，但不在 Core 中硬编码模型。
5. 扩展 Terra run-result 与比较报告以统计路由、Token 和墙钟结果。
6. 先交付 Shadow 模式；Canary 和默认 Balanced 必须在冻结评测通过后独立启用。

首个计划不实现新的通用 worker runtime，不修改外部 Agent runner，也不自动推广未经评测的能力档案。
