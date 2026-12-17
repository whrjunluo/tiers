# tiers v2 架构方案与实施文档

> 从「Prompt 驱动的 Bash/YAML 状态机」升级为「**本地 Control Plane + 类 `t3-code` Web Workbench**」：保留原生编码入口（Claude Code / Codex / Cursor / Antigravity），用确定性服务端、隐藏 Git Ref Checkpoints、可观测验证矩阵和跨家族交叉评审工作台接管治理与审阅闭环。

---

## 1. 为什么要重构为 tiers v2

`tiers` v1 在没有独立运行时控制面的前提下，为了防止模型跳过理解、伪造测试结果或丢失上下文，演化出了一套严密但沉重的脚本与提示词体系。随着基础模型推理与工具调用能力提升，v1 的架构瓶颈已经非常明确：

| 痛点维度 | v1 现状与具体问题 | v2 解决方式 |
|---|---|---|
| **状态机实现** | `scripts/workflow-state.sh`（1,464 行 Bash/awk）+ 十余处内联 `python3`，每次调用大量 fork 子进程；手写 awk YAML 序列化无法安全处理多行字符串。 | TypeScript 核心状态引擎：`Command → Pure Decider → Atomic EventSink`（SQLite WAL 单事务提交）。 |
| **读写原子性与锁** | `get`/`check` 等只读命令仍会抢文件锁并调用 `ensure_schema` 改写磁盘；`complete`/`understand`/`goal` 连续多次 `write_field`，中途异常会导致状态撕裂。 | 严格读写分离（查询零写锁、零副作用）；所有状态变更与事件追加在单一 SQLite 事务内原子提交。 |
| **证据可信度** | 依赖模型把测试结果、请求响应、业务闭环抄进 `.workflow-evidence/*.txt`，再靠 `grep 'result: PASS'` 校验。 | 服务端直接执行并观测命令退出码、stdout/stderr、HTTP/构建日志与 Git 快照，写入 `observedBy: "server"` 不可伪造证据。 |
| **任务切换与审计** | 单槽位 `.workflow-state.yaml`，切换任务依赖手工 `suspend`/`resume` 搬运文件，且丢失历史判级/路由轨迹。 | 原生支持多项目、多 Slice 并发追踪 + `events` 追加日志，可回放每次判级调整、验证与裁决过程。 |
| **Provider 治理** | Provider 家族与元数据在 `external_agent.py`、`workflow-state.sh`、`platform_review_contract.py`、`dependency-doctor.sh` 四处重复定义；`_stream()` 丢弃 `stderr`；大 diff 走 `argv` 存在 `ARG_MAX` 风险；超时一次即永久 `slow`。 | 单一 `ProviderRegistry` + 统一 `ProviderAdapter` 协议；保留有界 `stderr` 环形缓冲区；大上下文走 `stdin`/临时文件；滑动窗口自动恢复健康度。 |
| **多模型交叉评审** | 终端跑长命令输出大段 JSON，人类需要手动合并、对比不同模型的意见并跟踪修复状态。 | UI 裁决台并发展示多家族结构化 Finding，一键点选「采纳修复 / 忽略 / 接受风险」，自动关联到当前 Checkpoint。 |

---

## 2. 参考 `t3-code`：借鉴什么 vs. 刻意不做

| 架构决策 | `t3-code` 的实践 | `tiers` v2 策略 | 原因说明 |
|---|---|---|---|
| **Server 即执行边界** | 所有文件系统、Git、进程与持久状态由本地 Server 拥有，UI 仅是纯视图。 | **借鉴** | 彻底把状态记账、命令验证和评审调度从 Prompt 中剥离，杜绝模型“自证清白”。 |
| **事件溯源 + 投影** | `Command → Pure Decider → EventSink → Projections` + sequence 增量同步。 | **借鉴（轻量化）** | 用 TypeScript 纯函数 + SQLite 事务实现，不引入 Effect-TS，保持低认知负载与高可测性。 |
| **隐藏 Git Ref Checkpoints** | 临时索引 + `write-tree` + 隐藏 ref，不污染分支与 `stash`。 | **借鉴** | 每个 Turn/步骤可安全快照、精确对比任意两节点 diff，并支持 delegate 前后一键回滚。 |
| **Provider Adapter 抽象** | 统一适配器隔离各 CLI 协议与怪癖，向上游暴露规范化事件流。 | **借鉴** | 复刻并升级 v1 在多家 CLI 上积累的实战适配经验，统一取消、超时与健康统计。 |
| **共享契约包** | 独立 `contracts` 包作为前后端与工具唯一真相源。 | **借鉴** | 通过 `v2/packages/contracts` 统一 Zod Schema 与 TS 类型，前后端及 MCP 零漂移。 |
| **Electron 桌面壳 / 重型聊天 UI** | 自研 Electron + 完整多端聊天框 + PTY 终端模拟。 | **刻意不做（一期）** | 一期采用 **路线 C 起步 + 路线 A 底座**：继续在 Claude Code / Codex / Cursor / Antigravity 原生入口编码，通过极薄 Skill + MCP 接入；同时底层按 WebSocket + Event Store 构建，未来可平滑加装 Thread/Chat 标签升级为路线 A。 |
| **强接管原生 Subagent** | Server 统一接管所有子代理与 worktree 生命周期。 | **克制借鉴** | 保持宿主原生优先，仅在 `tiers` 主动发起的外部 `--mode delegate` 或可选并行任务中提供 worktree 隔离与前后快照。 |

---

## 3. 心智模型收敛：从 v1 到 v2

v2 面向当前强模型能力做了大幅瘦身，将原本 `L0–L4 × 11 phases` 收敛为 **3 档 Risk Profile × 4 步核心闭环**：

### 3.1 风险档位映射

| v2 Risk Profile | 对应 v1 级别 | 适用场景 | 核心门禁要求 |
|---|---|---|---|
| `quick` | L4 及简单 L3 局部微调 | 文案、样式、等价静态资源、单文件低风险小修 | 无需前置框架确认；仅需最小观察验证（如 lint/typecheck/单测）；Cross-Review 可选且支持单成功降级 (`degraded`) |
| `standard` | L2 常规迭代 / 常规 L3 Bug & 隔离新增 | 常规功能开发、可复现 Bug 修复、局部共享逻辑变更 | 明确 Slice 目标与影响边界；必须有 `observedBy: "server"` 的核心验证退出码 0；按需开启 Cross-Review |
| `strict` | L0 架构迁移 / L1 跨模块主流程 / 高风险 L2 | 跨模块架构重构、共享契约变更、核心业务链路（鉴权/订单/支付/数据迁移） | 强制影响面审计与关键决策记录；强制真实链路/端到端验证与 UI 保真验收（如适用）；默认推荐双家族 Cross-Review Quorum |

### 3.2 核心四步闭环

```text
1. Frame Slice ──▶ 2. Execute ──▶ 3. Verify ──▶ 4. Review & Ship
   定边界与风险      原生编码+快照     服务端真实跑测     跨家族裁决+人工验收
```

- **不再强制**：`brainstorming`、`grilling`、`spec`、`plan`、严格 `Red/Green TDD` 不再作为固定串联步骤，均由模型/用户按需触发；只有出现影响语义或不可逆授权的真歧义时才弹出阻塞决策卡。
- **当前环境就绪度说明**：本架构采用通用跨平台（macOS / Linux）设计，核心运行时要求 Node 22+、`pnpm` 与内嵌/系统 SQLite 支持；当前本地工作环境已具备 Node v22+、`pnpm`、`sqlite3` 及主流编码 CLI（`codex`、`claude`、`cursor-agent`、`agy`、`opencode`、`grok`、`mimo`、`kimi`），可直接支撑全链路开发与联调。

---

## 4. 文档导航

1. [01-architecture.md](01-architecture.md) — **系统架构设计**：三层边界、Monorepo 目录布局、Event-Sourced Slice Engine、Git Checkpoint Engine、Provider Adapter 治理与安全边界。
2. [02-protocols-and-contracts.md](02-protocols-and-contracts.md) — **数据契约与接口协议**：Zod 共享模型、证据可信等级、6 个极简 MCP Tools 契约、Cross-Review Quorum 与裁决协议、HTTP/WebSocket API 及新版 `SKILL.md` 草案。
3. [03-ui-workbench-spec.md](03-ui-workbench-spec.md) — **Web 工作台 UI/UX 规格**：类 `t3-code` 三栏界面布局、Slice 态势看板、Checkpoint Diff 与回滚、验证证据矩阵、Cross-Review 裁决台及路线 A 演进槽位。
4. [04-roadmap-and-migration.md](04-roadmap-and-migration.md) — **实施路线图与迁移方案**：Phase 0–5 分阶段交付物与 DoD 验收标准、v1 资产复用/迁移策略及关键工程风险缓解。
