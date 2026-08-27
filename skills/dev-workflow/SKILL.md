---
name: dev-workflow
description: Use when a development task could change code, behavior, configuration, UI, data flow, integration contracts, or workflow policy, including features, fixes, refactors, and delivery work.
---

# 开发工作流路由与执行指南

## 插件路径约定

`<plugin-root>` 是包含 `skills/` 与 `scripts/` 的插件根目录。依次使用 `DEV_WORKFLOW_PLUGIN_ROOT`、宿主的 `*_PLUGIN_ROOT`，或从本文件上溯两级解析；不要把 `skills/dev-workflow` 当成插件根，也不要用工作区同名脚本替代当前已加载插件的脚本。

## 控制器硬门（最先执行）

<!-- SELF_HOSTING_CONTROLLER -->

`<plugin-root>/scripts/workflow-state.sh` 是本次会话唯一的工作流 controller。即使当前工作区正好是 tiers/dev-workflow 自身，工作区里的 `scripts/workflow-state.sh` 也只是**待修改代码**，不得拿它代替安装版 controller；controller 必须从当前已加载 skill 的路径或上述环境变量解析。

按以下短契约执行，后文只解释细节：

1. 先用 controller 执行 `init` 与 `check`；若存在同目标未完成状态则续行，已封存或 empty slot 用 `start <task> <level>`，Goal 只用 `continue-goal`。需要切换任务时，合法顺序固定为 `suspend <key>` → `start <task> <level>` → 当前任务封存后 `resume <key>`；禁止伪造 complete 或手换 YAML。
2. 新任务从 `align` 开始。AI 根据用户描述和仓库事实判断 `ready / clarify / challenge`：需求清晰时直接写入理解证据、运行 `understand <evidence>` 并进入 `execute`；只有关键结果不明确时才暂停澄清。
3. brainstorming、grilling、spec、plan 和 TDD 都是按需能力，不是 tier 自动触发的固定阶段。用户显式指定时必须遵循；未指定时由 AI 按不确定性、风险和可验证性选择。
4. L0–L3 进入 `execute`、`tdd`、`review` 或完成验证前，understanding 必须有效且仍匹配当前目标范围。实现、review 和 complete 使用同一个 controller。
5. controller 不可用、路径无法确认或理解/完成硬门失败时，输出 BLOCKED/降级原因并停下，不得改用工作区内同名脚本绕过。

## 适应式意图对齐（默认入口）

先判断意图状态，而不是先选择一条固定 skill 流水线：

```text
ready     → understand → execute
clarify   → brainstorming 或逐题澄清 → ready
challenge → grilling 聚焦未决风险 → ready / BLOCKED
```

- **ready**：目标、关键行为、边界和验收方式可由用户描述与仓库事实确定。需求清晰时直接进入 `execute`，不要求用户重复批准，也不强制生成 spec/plan。
- **clarify**：存在会实质改变结果的互斥选择、缺失验收标准或目标与仓库事实冲突。brainstorming 按需使用，每次只问一个真正阻塞的问题。
- **challenge**：已有方向明确，但存在高风险假设、相互矛盾约束或不可逆动作。grilling 按需使用，只挑战未决风险，不重复盘问已确认内容。

brainstorming 与 grilling 不得因 L1/L2 等级自动串联。用户显式指定某个 skill、TDD 或执行模式时，用户指定优先。AI 可以自主决定命名、局部结构、测试组织和仓库内可推断的低风险实现细节；只有新增权限、发布/部署、删除、付费、凭证/隐私访问、不可逆操作或关键产品选择缺失时才必须暂停。

### Session Execution Kernel

Kernel 默认在内部工作：用用户请求、项目权威资产和当前仓库/运行时事实完成必要判断后，直接推进已经获得授权的工作。ordinary small Slice 不要求向用户复述流程、逐字段汇报或反复确认；未知事实保持未知，不用 controller 默认值、历史摘要或模型常识补全项目语义。

只有出现会改变当前行为或交付边界的事实时，才外显相关的最小信息：产品语义或权威来源冲突、必要工具实际不可用、验收 checkout/service 不一致、成本路线升级，或需要新的权限与不可逆授权。需要外显时按需选用下面的字段，通常不全量输出：

```text
Current Slice:
Blocking decisions:
Concept Brief: none | concise reference
Public acceptance seam:
Acceptance authority: User Verified | Automated Verified
Execution fit:
  Loaded skill: resolved SKILL path + SHA-256
  Execution capability / effort / reason: host route for this task
  Tool capability: observed preflight for a required tool
  Worktree / service:
Checkpoint: blocked | ready for verification | verified | committable when authorized
```

`Checkpoint` 是当前事实摘要，不是新的 controller state。用户沉默不能产生 verified；未观察到验证命令结束且 exit code 0，不能产生 Automated Verified。

开工时记录实际加载的 `SKILL.md` resolved path 与 SHA-256；若同名来源不止一个且不能证明解析到唯一内容，先报告 BLOCKED，不进入实现。

`Execution capability` 是本次会话的执行路线（使用宿主的词汇，例如 `routine`、`fast` 或 `strong`）及 effort 与选择理由；普通 executor 不得静默继承父会话的高成本路线。`Tool capability` 只是实际 preflight 观察，例如 Figma 可用、codegraph `cli-only` 或 graph 不可用；不得把 tool preflight 结果当作 execution capability，也不得把执行路线当作工具已验证。

只有任务事实触发时才读取最少必要的私有 lens：

| 任务事实 | 私有 lens |
|---|---|
| 新页面、整体产品概念或权威资产冲突 | [Conceptual Integrity](references/design-lenses.md#conceptual-integrity) |
| 业务术语、状态或 bounded context 语义漂移 | [Ubiquitous Language](references/design-lenses.md#ubiquitous-language)；涉及业务对象、状态、API 字段或跨端契约时再读 [project glossary protocol](references/ubiquitous-language.md) |
| 大文件、跨消费者修改、新 public seam 或模块边界 | [Deep Module](references/design-lenses.md#deep-module) |
| 行为变化、Bug、需要先建立 seam | [Change and Feedback](references/design-lenses.md#change-and-feedback) |
| 持久化、缓存、事件、同步、并发、重试或迁移 | [Data Reliability](references/design-lenses.md#data-reliability) |
| 多团队、长期 API、大规模兼容迁移或依赖治理 | [Software Evolution](references/design-lenses.md#software-evolution) |

ordinary small Slice 通常不读取任何额外 lens；一个任务通常只读取 0–2 个。关键词本身不能触发 lens，真实数据流、消费者、产品冲突和风险才可以。lens 的结论必须收敛回必要行动，不向用户倾倒理论摘要。

语义相关 Slice 必须从项目声明解析唯一 glossary 并只加载相关章节；声明缺失、多份 authority、目标不可读或上层语义冲突时，对依赖该含义的实现报告 `BLOCKED`。代码和测试不能覆盖用户本轮裁决或项目 glossary；无领域语义依赖的普通 UI/style Slice 不读取 glossary。

同一用户目标内的相邻小步自然连续：用户让会话继续、调整下一个细节或修正当前效果时，沿用现有上下文直接工作，不机械创建新 Slice、验收交接或额外批准。continuation 只授权继续，不等于接受上一项；只有语义明确的正向接受才能产生 `User Verified`。只有用户目标、业务不变量、public seam 或所需授权发生实质变化时，才重新界定边界。

产品含义冲突或需要跨 executor / session 保持时，读取 [Concept Brief](references/concept-brief.md)。conceptual owner 通常是用户及其指定的权威资产；tiers、Router、executor、reviewer 都不得自行补全或重开产品语义。

## 能力模式与依赖兜底

核心路径不依赖外部 skill、MCP 或 CLI。任务确实需要某工具时先做实际 preflight；不可用则说明影响并降级，不把“已安装”当成“能力可用”，也不静默安装。排障可运行 `<plugin-root>/bin/doctor [--repo <repo>]`。

## 对抗评审关卡（provider 分层）

外部评审默认关闭，只在用户明确选择后开启；普通 Slice 使用与风险相称的本地 review。需要外部 provider 时转到 `external-agent` skill，由 controller 校验证据合同；主流程只保留三条不变量：冻结同一输入、外部结果只是证据且必须裁决、失败或用户终止不得伪装成 quorum/PASS。

## 快速启动：续行、意图与风险

在内部完成三件事：读同目标续行状态、判断 `ready / clarify / challenge`、按当前 Slice 的真实增量判级。不要因为仓库整体复杂、领域关键词或历史脏 diff 抬高级别；读真实消费者和当前 diff 后，证据不符就自动重判。拿不准时增加验证深度，不增加用户仪式。

## 决策树

`L0` 是跨模块结构迁移；`L1` 是完整流程或多分支编排；`L2` 是既有共享行为/消费者变化；`L3` 是已知 bug 或有显式入口、旧消费者不变的隔离新增；`L4` 是运行逻辑不变的文案、样式或等价资源微调。级别只决定影响面与验证深度，不决定固定 skill 链。

## 理解度关卡（各级通用）

`L0–L3` 进入实现前必须让 controller 接受与目标匹配的理解证据：L0 说明边界/迁移/回滚，L1 说明 acceptance/non-goals，L2 说明影响面/测试，L3 bug 说明复现/根因，L3 隔离新增说明消费者/契约边界。`ready` 可直接基于用户描述和仓库事实生成证据；只有真正阻塞的产品决定或高风险矛盾才暂停。目标、范围或 requirements 变化后重新校验，重判时复用仍有效的事实，不重演已完成分析。

## 小修复快速通道（small-fix）

`small-fix` 只用于同一目标、稳定复现、预计生产改动不超过 3 个文件、有目标验证且不改变 API/schema、权限、迁移、依赖或跨端时序的窄修复。超出即回 `standard`。它压缩重复说明，不降低行为验证、真实环境或验收 authority。

## 设计保真验收关卡（各级通用，收尾 HARD-GATE）

有权威设计源的可见 UI 必须在当前验收 service 做整屏完整性核对和关键元素实测；页面可渲染、截图看似接近或实现者自报都不能替代。所需设计工具必须在开工前 preflight；拿不到真值时明确未验证，不猜测。适用任务设置 `requirements.fidelity=true` 并通过 `fidelity-verify`，禁止直接写 done。

## 业务闭环验收关卡（L1/L2/L3 通用，收尾 HARD-GATE）

auth、守卫、API、订单、IM、处方、支付、数据写入或权限等真实链路必须验证入口/守卫、真实请求、端到端结果以及核心失败路径；mock、渲染成功或类型检查不能替代。适用任务设置 `requirements.business=true` 并通过 `business-verify`；未完成只允许诚实的 checkpoint，不得声明业务闭环、merge、ship 或 deploy。外部评审不由业务关键词自动开启。

## codegraph 辅助判级与收尾证据（三层降级）

只在真实影响面不清或高风险闭环需要时运行 `<plugin-root>/scripts/codegraph-judge.sh ... assess`。它只能校准当前 Slice 的代码影响面，不能替代消费者阅读或业务风险判断；图不可用或被无关 diff 污染时转为人工影响面审查并记录降级。L4 微调不跑。

## Tier 只决定风险与验证深度

tier 只决定风险与验证深度，不再决定固定对话或 skill 顺序。任何级别都先走意图路由；`ready` 可以直接 `understand → execute`，`clarify/challenge` 才调用对应能力。

### L0 — 架构 / 迁移风险

跨多模块重构、架构迁移或大范围技术债清理。理解证据需要边界、迁移和回滚。spec/plan 通常有价值，但如果这些内容已经由用户或仓库文档明确，AI 可以复用而不重复生成。执行前识别可独立交付单元；高风险假设才按需 grilling。

### L1 — 完整流程 / 多分支设计

新增完整模块、用户流程或跨模块编排。理解证据需要 acceptance 与 non-goals。需求清晰且验收完整时可以无 spec/plan 直接 `execute`；存在互斥产品选择时按需 brainstorming，存在高风险方案假设时按需 grilling。

### L2 — 共享行为 / 消费者变化

修改既有共享逻辑、契约或消费者。重点是影响面和回归验证，而不是轻量 spec 仪式。读消费方或 codegraph 足以证明边界后直接执行；影响面超预期时重判。

将既有 UI 资产迁入共享 Scaffold 并供另一产品消费，或修改已有多消费者的共享组件，属于跨消费者/public seam 的 L2，不是 L3 isolated addition。编辑共享组件前必须完成源组件到 public seam 的映射与消费者影响审计，读取 Deep Module lens，并只定义一个组件的 Current Slice 与首次可见保真 checkpoint；审计未完成不得修改共享组件。

### L3 — 已知 bug / 隔离新增

bug 需要根因，隔离新增需要消费者与契约边界。能稳定复现的 bug 和共享契约变化优先 TDD；无法单元复现或只适合集成验证时，选择足以证明结果的替代验证方式并说明理由。

### L4 — 无逻辑影响微调

文案、样式或等价静态资源路径替换。直接修改并执行与风险匹配的最小验证；有设计源时仍执行保真验收。

## 验证策略（TDD 按需）

TDD 按风险选择，不再是所有代码、配置和文档任务的固定执行顺序：

- 已知 bug、共享契约变化、纯逻辑且可稳定复现的行为，优先用 Red/Green。
- 配置、文档、生成文件、探索性改造或集成环境行为，可以使用静态检查、构建、契约检查、浏览器演练、真实请求或测试后补。
- 用户明确要求 TDD 时，必须严格 test-first，并使用 `phase=tdd`。
- 其他任务使用 `phase=execute`。完成前必须记录验证命令、成功结果、覆盖风险和残余风险。

`evidence.tests` 为兼容字段，语义是“验证证据”，命令不必名为 test；`build`、`lint`、`typecheck`、浏览器脚本或接口验证都可接受，只要能证明本次目标。

只有当前执行真实观察到验证命令结束且 `exit_code: 0`，才能声明该验证通过。命令仍在运行、退出码未被捕获、输出来自另一 checkout/service，或只有二手报告时，都必须写成未观察到通过，禁止补写“tests passed”。

## 执行方式（AI 自主，用户可覆盖）

默认 `single`。只有真正独立的单元才选择 `multi-agent`；用户可覆盖。一个 Slice 只认一个集成 checkout/worktree 和一个验收 service，集成会话拥有最终 diff、冲突、验证与提交边界。外部写入委派必须有授权，共享 checkout 不得冒充隔离并行。

## 自适应模型路由（AI 提案，控制器约束）

宿主隐藏 provider 与路由算法，但执行前必须显示 capability class、effort、选择理由和升级理由；普通 executor 不得静默继承父会话的 strong/xhigh。成本路线不改变权限、停止、验证或验收 authority。

---

## 可委派的协作 CLI（各级可选杠杆）

委派时转到 `external-agent` skill；这里不复制 provider、CLI 或 JSON contract。委派不降低理解、权限、验证和最终裁决要求，agent 产出是证据而不是结论。

## 跨 session 续行（脚本独占接口）

跨 session 状态只由 controller 命令读写，禁止手改 YAML、伪造 evidence 或绕过 sealed 状态。L0/L1 与高风险 L2/L3 使用续行状态；ordinary 短 Slice 不为状态而制造状态。已有同目标任务直接续行；切换目标时按 controller 给出的 suspend/start/resume 合法路径处理。

证据必须属于当前 repository、checkout/service 与 Slice，且只记录已观察事实；敏感 payload 不入证据。只有 controller `complete` 可以完成任务，`set phase done` 永远不合法。Goal 仅在用户已经创建时续行，tiers 不得自行创建；具体字段、命令、证据格式和兼容逻辑由 `workflow-state.sh` 的 help/校验拥有，不在 Router 重复暴露。

## 自主进化（全局，跨项目）

判级或 tie-breaker 被事实纠正时，用 `<plugin-root>/scripts/learnings.sh add ...` 记录；扫描与提案不阻塞当前 Slice。全局规则只有用户明确同意后才可固化，Router 不常驻加载计数、hook 与数据格式细节。
