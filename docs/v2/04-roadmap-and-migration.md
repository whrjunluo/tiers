# 04. 分阶段实施路线图、验收标准与 v1 迁移方案

本文档规划 `tiers v2` 从零搭建到取代 v1 主力流程的分阶段路线、每阶段的客观完成标准（DoD），以及现有 v1 资产的复用与迁移方案。

---

## 1. 分阶段实施路线图

### Phase 0：Monorepo 脚手架与共享契约底座
- **目标**：建立独立的 TypeScript Monorepo 骨架，保证类型系统、测试框架与构建流程就绪，且不影响现有 v1 测试全绿。
- **涉及路径**：
  - `v2/package.json`、`v2/pnpm-workspace.yaml`、`v2/tsconfig.base.json`
  - `v2/packages/contracts/`（Zod Schema + TS 类型）
  - `v2/packages/core/`（Pure Decider + Projection 规约逻辑）
- **交付物**：
  - `RiskProfile`、`SliceRecord`、`CheckpointRecord`、`VerificationRecord`、`ReviewSession`、`ReviewFinding`、`OrchestrationEvent` 全套契约；
  - 纯函数 `Decider`（覆盖 Framing、Verify Stale 判定、Blocking Decision、Quorum 完成门校验）；
  - 完整 Vitest 单元测试套件。
- **验收标准（DoD）**：
  - `pnpm -C v2 typecheck` 与 `pnpm -C v2 test` 退出码 `0`；
  - 仓库根 `bash tests/all.sh` 继续保持完全通过。

### Phase 1：Control Plane 内核 + 隐藏 Git Checkpoint + 极薄 MCP 闭环
- **目标**：跑通无 UI 的本地控制面，实现 Claude Code / Codex / Cursor / Antigravity 通过 6 个 MCP Tools 即可完成端到端开发记账与真实命令验证。
- **涉及路径**：
  - `v2/packages/git-checkpoint/`（临时 Index + `write-tree` + `refs/tiers/checkpoints/*` + 安全回滚）
  - `v2/apps/server/`（SQLite WAL EventSink、Verification Runner、HTTP REST + WS、MCP Server）
  - `v2/skills/tiers/SKILL.md`
- **交付物**：
  - CLI 启动器（例如 `tiers serve` / `tiers mcp`）与本地 Bearer Token 鉴权；
  - 6 个 MCP Tools 完整接入 `@modelcontextprotocol/sdk`；
  - 实测在 Claude Code 与 Codex 中挂载 `tiers` MCP + 新版 `SKILL.md` 完成一次真实修复闭环。
- **验收标准（DoD）**：
  - 连续写入与并发请求下 SQLite 无锁冲突、状态变更单事务原子生效；
  - 创建/对比/回滚 Checkpoint 不污染用户 `git status`、`git log` 或 `git stash`；
  - 修改代码后旧验证在查询中自动标记 `isStale: true`，`tiers_slice_complete` 正确拒绝未重测的完成请求。

### Phase 2：Provider Adapter 重构与并发 Cross-Review 引擎
- **目标**：把 v1 `scripts/external_agent.py` 的跨工具实战经验升级为强类型 `ProviderAdapter` 体系，并实现流式进度、stderr 保留与结构化 Finding 抽取。
- **涉及路径**：
  - `v2/packages/providers/`（`ProviderRegistry` + `codex` / `claude` / `cursor-agent` / `agy` / `opencode` / `grok` / `mimo` / `kimi` Adapter）
- **交付物**：
  - 进程组取消（`SIGTERM` → `SIGKILL`）、有界 `stderr` 环形缓冲区、`stdin`/临时文件大上下文传递；
  - 滑动窗口健康度状态机（支持连续成功恢复，告别永久 `slow`）；
  - Cross-Review 并发调度器、结构化 Finding 解析与同文件聚合。
- **验收标准（DoD）**：
  - 通过 Mock CLI 进程组测试验证超时清理不留僵尸子进程、`stderr` 错误完整保留、超过 128KB 的 diff 上下文不触发 `ARG_MAX`；
  - 使用本地已安装 CLI（如 `codex` + `agy` / `cursor-agent`）实测跑通一次真实 `quorum` 并发评审并推流至 WebSocket。

### Phase 3：类 `t3-code` Web Workbench UI MVP
- **目标**：交付可日常打开使用的三栏本地 Web 工作台，打通多 Slice 看板、Checkpoint Diff/回滚、验证矩阵与 Cross-Review 裁决台。
- **涉及路径**：
  - `v2/apps/web/`（React + Vite + Tailwind）
- **交付物**：
  - WebSocket 断线重连 + `replayEvents` 增量状态同步；
  - 左侧跨项目 Slice 树 + Provider 健康面板；
  - 中间 Checkpoint 时间轴、Unified/Split Diff 查看器、一键安全回滚与阻塞决策弹窗；
  - 右侧验证矩阵（含 Stale 提示与 `User Verified` 按钮）+ Cross-Review Finding 裁决卡片 + 规则沉淀 Toast。
- **验收标准（DoD）**：
  - 在真实开发任务中全程不手工敲 `workflow-state.sh`，仅靠宿主 MCP + `tiers-ui` 完成一次完整迭代、双模型评审裁决、回滚演练与验收封存；
  - 浏览器端核心状态流转有端到端集成测试或组件交互测试覆盖。

### Phase 4：v1 资产迁移、共存过渡与清理
- **目标**：平滑过渡老用户的历史数据与配置，确定 v1 的退场边界。
- **交付物**：
  - 一次性导入工具 `tiers migrate-v1`：
    1. 读取全局 `~/.dev-workflow/LEARNINGS.md` 中的历史规则沉淀，导入 v2 `learnings` 表；
    2. 读取 `~/.dev-workflow/external-agent-health.json`，作为 v2 初始健康基线（不继承永久 `slow` 污点）；
    3. 扫描项目内未完成的 `.workflow-state.yaml` 与 `.workflow-suspended/*.yaml`，转为 v2 初始 Slice 记录；
  - 为 Claude Code / Codex / Cursor / Antigravity 提供一键安装脚本（`tiers install-mcp`），自动注册本地 MCP Server 与极薄 `SKILL.md`。
- **与 v1 资产的定位划分**：
  - **`scripts/external_agent.py`**：保留协议调试经验作参考；待 Phase 2 稳定后，v1 的独立 Bash/Python runner 停止新增功能，仅做 bugfix 维护。
  - **`eval/` 与 `eval/terra_*`**：`eval/terra_*` 的版本化契约理念（`TaskFrame`、`Outcome`、`ModelRoute`）在 Phase 0 已被吸收进 `v2/packages/contracts`；原有 `eval/fixtures/` 可扩展用于评测新版极薄 `SKILL.md` + MCP 工具调用准确率。

### Phase 5（可选扩展）：向完整路线 A（UI 内置主 Agent 会话）演进
- 当需要彻底脱离终端多标签页时，利用已有的 `ProviderAdapter` 流式底座与中栏 `[Thread]` 预留槽位，增加直接从 UI 发起主 Agent Turn、工具审批与并行 Worktree 调度的能力；前期 Phase 0–4 代码全部复用，无需重写。

---

## 2. 关键工程风险与缓解策略

| 风险项 | 影响 | 缓解策略 |
|---|---|---|
| **外部 CLI 升级导致输出格式或参数变化** | Cross-Review 解析失败或无法拉起 | `ProviderAdapter` 严格隔离单个 CLI 细节，每个 Adapter 配契约样本快照测试；输出解析采用「结构化 JSON 优先 + 纯文本卡片兜底」，确保不丢意见；保留完整 `stderr` 便于秒级定位升级变更。 |
| **超大型仓库 `git write-tree` 耗时过长** | 频繁打 Checkpoint 卡顿 | 仅在用户主动触发或 Turn/Delegate 边界打 Checkpoint；`git add -A` 严格遵守 `.gitignore` 并排除构建产物；设置单次快照超时保护与耗时指标监控，超过阈值（如 >2s）在 UI 给出友好提示。 |
| **多宿主并发调用同一个 Slice 的 SQLite 写锁** | 工具调用偶发超时或状态错乱 | 开启 SQLite WAL 模式 + `busy_timeout`；所有写入统一收口到单进程 `tiers-server`（各宿主通过 HTTP/MCP 连接同一 daemon，而不是各自直连 SQLite 文件），彻底避免跨进程锁竞争。 |
| **部分宿主对 MCP / Hook 支持深度不一** | 某款编辑器只能用 MCP、另一款支持 Hook 自动打点 | 核心闭环（6 个 MCP Tools + Web UI）只依赖标准 MCP 与本地 HTTP/WS；宿主特定 Hook（如 Claude Code Turn 结束自动快照）作为**可选增强器**，缺失时不阻塞主流程。 |
| **模型忽略 MCP 工具直接口头声称测试通过** | 绕过控制面导致无真实证据 | 在 `v2/skills/tiers/SKILL.md` 保留铁律，同时通过 Web UI 右栏「红灯/缺失证据」一目了然地暴露未验证状态——人机协同界面天然比纯聊天框更难蒙混过关。 |
