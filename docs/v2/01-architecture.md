# 01. 系统架构设计（System Architecture）

本文档定义 `tiers v2` 的总体架构、Monorepo 组织方式与核心子系统设计。设计原则是：**吸收 `t3-code` 的 Server-Execution Boundary、Event Sourcing、隐藏 Git Refs 与 Provider Adapter 隔离，同时保持零重型桌面壳、零 Effect-TS 心智税，以 MCP + 本地 Web Workbench 作为一期主力形态。**

---

## 1. 总体拓扑与边界

```mermaid
flowchart LR
  subgraph Host["宿主编码入口（用户不改主力习惯）"]
    CC["Claude Code"]
    CX["Codex"]
    CR["Cursor"]
    AG["Antigravity / 其他 MCP 宿主"]
  end

  subgraph Server["tiers-server（127.0.0.1 本地 Control Plane）"]
    MCP["MCP Server（6 个精简 Tools）"]
    HTTP["HTTP REST + WebSocket"]
    DEC["Pure Decider + SQLite EventSink"]
    GIT["Git Checkpoint Engine (refs/tiers/checkpoints/*)"]
    RUN["Verification Runner (真实进程观测)"]
    PROV["Provider Adapter Layer (并发 Cross-Review)"]
  end

  subgraph UI["tiers-ui（React + Vite Web Workbench）"]
    NAV["Projects & Active Slices"]
    DIFF["Checkpoint Timeline & Diff"]
    VER["Verification & Cross-Review 裁决台"]
  end

  CC & CX & CR & AG -->|极薄 Skill + MCP / Hook| MCP
  MCP --> DEC
  HTTP --> DEC
  DEC --> GIT
  DEC --> RUN
  DEC --> PROV
  HTTP <-->|WebSocket 增量事件| UI
```

### 核心边界原则

1. **Control Plane 拥有事实，模型只负责思考与提议**：所有 Slice 状态、命令退出码、Git Checkpoint SHA、Cross-Review 原始输出和用户确认记录均由 `tiers-server` 落库，宿主模型不得手改状态文件或自造文本证据。
2. **UI 是纯状态视图 + 人类决策台**：浏览器端不直接读写本地文件或调用 Git/CLI，所有操作通过带本地鉴权 token 的 HTTP/WebSocket 发往 `tiers-server`。
3. **宿主原生优先（路线 C 起步）**：日常交互与代码编辑仍在用户选择的 Claude Code / Codex / Cursor / Antigravity 中完成；`tiers-server` 通过 MCP 暴露 6 个高层动作，并通过 Web UI 提供可视化控制台。
4. **为路线 A 预留演进通道**：由于所有状态与事件都已在 `tiers-server` 中事件溯源化，且 `ProviderAdapter` 已具备统一流式执行能力，二期只需在 UI 增加一个 Thread/Chat 面板即可直接在工作台内发起和续行对话。

---

## 2. Monorepo 目录结构

> **仓库约束说明**：现有 v1 门禁检查（`tests/dev-workflow-concept.sh`）禁止在仓库根目录创建 `contracts/workflow`。因此 v2 统一隔离在 `v2/` 工作区下（由独立 `pnpm-workspace.yaml` 管理），在演进完成前与 v1 脚本及 `eval/` 互不冲突。

```text
v2/
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── packages/
│   ├── contracts/          # 唯一真相源：Zod Schema、Event/Command、MCP Input/Output、HTTP DTO
│   ├── core/               # Pure Decider、Projection 规约、Risk 校验、Learning 聚合逻辑（无 I/O）
│   ├── git-checkpoint/     # 临时 Index + write-tree + refs/tiers/checkpoints/* 管理
│   └── providers/          # ProviderRegistry、ProviderAdapter 协议、各 CLI 适配与健康度状态机
├── apps/
│   ├── server/             # 本地守护进程：SQLite EventSink、MCP Server、HTTP/WS API、Runner
│   └── web/                # React + Vite + Tailwind 三栏 Web Workbench UI
└── skills/
    └── tiers/
        └── SKILL.md        # 新版极薄 Skill（<= 30 行，取代旧版多层 references + bash 仪式）
```

---

## 3. 子系统详细设计

### 3.1 Event-Sourced Slice Engine（`packages/core` + `apps/server`）

借鉴 `t3-code` 的事件溯源模型，消除 v1 `workflow-state.sh` 的并发锁竞争、非原子多字段写入与只读副作用：

1. **Command → Pure Decider**：
   - 每个写入动作（如创建/更新 Slice、打 Checkpoint、记录验证结果、提交 Cross-Review 裁决、完成 Slice）封装为强类型 `OrchestrationCommand`。
   - `Decider(currentState, command, now)` 是**纯函数**，零文件/网络 I/O：校验不变量并输出一组不可变 `OrchestrationEvent`。
   - 所有状态流转规则可在 `packages/core` 中用毫秒级纯单元测试覆盖，无需起进程或临时 Git 目录。
2. **Atomic `EventSink`（SQLite WAL）**：
   - 使用 SQLite（WAL 模式，`busy_timeout = 5000`）单事务完成三件事：
     1. 校验 `command_id` 幂等收据（防止网络/MCP 重试重复执行）；
     2. 追加写入 `events` 表（分配全局递增 `sequence`）；
     3. 同步更新物化投影表（`slices`、`checkpoints`、`verifications`、`reviews`、`findings`、`decisions`、`learnings`）。
   - **只读零副作用**：所有 `GET` / `tiers_slice_status` 直接读取投影表，不取写锁、不触发 schema 迁移或文件修改。
3. **增量同步（Catch-up Protocol）**：
   - WebSocket 推送携带 `sequence`；UI 断线重连后发送 `replayEvents(fromSequenceExclusive)`，服务端按顺序补发增量事件，无需全量刷新即可保持多标签页状态一致。

### 3.2 Git Checkpoint Engine（`packages/git-checkpoint`）

借鉴 `t3-code` 的隐藏 Git Refs 机制，解决 v1 `repository_fingerprint()` 字符串拼接慢、且 `suspend` 不保存代码状态的问题：

1. **零污染 Tree 快照**：
   - 通过临时 `GIT_INDEX_FILE`（位于系统临时目录或 `.git/tiers-tmp-index-*`）执行：
     - 从当前 `HEAD` 读取基准树（若为 unborn repo 则空树）；
     - 将工作区变更（含 untracked 文件，自动排除 `.gitignore` 与 `docs/superpowers/.workflow-*`）加入临时索引；
     - 调用 `git write-tree` 生成确定性 `treeSha`。
   - **完全不触碰用户的 `.git/index`、当前分支或 `git stash`**。
2. **隐藏 Ref 持久化**：
   - 使用 `git commit-tree` + `git update-ref refs/tiers/checkpoints/<sliceId>/<seq>` 写入不可变快照节点（父节点指向前一个 Checkpoint 或当前 `HEAD`）。
   - 该 `treeSha` 同时作为：
     - 验证证据与 Cross-Review 的绑定指纹（取代 v1 手工遍历文件算 SHA-256）；
     - UI 时间轴任意两个节点 `git diff <refA> <refB>` 的数据源；
     - 一键安全回滚的目标树（回滚前先为当前工作区自动打一个 `pre-rollback` 安全快照，防止误操作丢代码）。
3. **Delegate 安全网 & GC**：
   - 任何写权限外部委派（`--mode delegate`）执行前自动创建 `pre-delegate` Checkpoint，结束后创建 `post-delegate` Checkpoint，人类可在 UI 直接审阅净增量。
   - Slice 完成或归档超过保留策略（例如 30 天或超过 N 个已归档 Slice）后，支持通过 `tiers gc` 清理过期 `refs/tiers/checkpoints/*` 并交由 Git 回收悬空对象。

### 3.3 Provider Adapter Layer（`packages/providers`）

针对审查中发现的 `scripts/external_agent.py`（1,227 行）与 4 处重复注册表问题，重构为分层架构：

1. **单一注册表（Single Source of Truth）**：
   - `ProviderRegistry` 集中声明所有 Provider 的 `id`、`aliases`、`binary`、`family`、`capabilities`（`supportsReview`、`supportsDelegate`、`supportsResume`、`supportsStdinPrompt`、`autoEligible`）及 `probeCapabilities()`。
   - 服务端、MCP Tool、UI 下拉框、Doctor 检查全部消费同一份元数据。
2. **统一 `ProviderAdapter` 协议与执行管道**：
   - 每个 CLI（`codex`、`claude`、`cursor-agent`、`agy`、`opencode`、`grok`、`mimo`、`kimi`）实现精简 Adapter：`buildArgs()` + `parseLine()` / `parseFinal()` + `classifyError()`。
   - 公共 Runner 层统一负责：
     - **进程组隔离**：`spawn(..., { detached: true })`，超时或用户取消时向整个进程组 `-pid` 发送 `SIGTERM` → 宽限期后 `SIGKILL`，杜绝孤儿孙进程；
     - **Failure-Preserving 日志**：不再 `DEVNULL` 丢弃 `stderr`，保留有界环形缓冲区（例如最后 64KB）随结构化错误一并返回；
     - **大上下文安全传递**：当组合后的上下文超过安全阈值（如 64KB）或 Adapter 支持 `stdin` 时，优先通过 `stdin` 或只读临时文件传递，彻底规避 `ARG_MAX` 崩溃；
     - **归一化事件流**：输出统一 `CanonicalProviderEvent`（`started | progress | message_delta | completed | failed | cancelled`），实时推送给 WebSocket 和 UI 进度条。
3. **可恢复的健康状态机**：
   - 取代 v1 中“一旦超时一次即永久 `slow`”的逻辑：维护最近 N 次（如最近 5 次）滑动窗口 + 指数退避建议超时；连续成功 3 次自动从 `slow`/`deprioritized` 恢复为 `healthy`。
   - 数据存储于全局 SQLite（或带原子写/加锁的全局配置库），不再使用脆弱的 `mkdir owner.pid` 手工目录锁。

### 3.4 Verification Runner（`apps/server`）

- 服务端内建受控命令执行器，接收目标工作区路径、命令（或预置 profile 如 `test`、`typecheck`、`lint`、`build`）与超时设置。
- 实时捕获精确 `exitCode`、耗时、截断保护的 `stdout`/`stderr`，并绑定当前工作区 `checkpointRef` / `treeSha`。
- **强约束**：如果执行命令后工作区又发生了代码修改（`currentTreeSha !== verifiedTreeSha`），UI 与完成门自动将该验证标记为 **`stale`（已过期）**，提示重新验证。

---

## 4. 安全与运行边界

1. **仅本地监听与鉴权**：`tiers-server` 默认绑定 `127.0.0.1` 随机或配置端口（如 `48100`），启动时生成本地 session token（写入用户数据目录权限 `0600` 文件）；HTTP/WS 请求必须校验 Origin 与 Bearer Token。
2. **工作区边界校验**：所有路径入参先 `realpath` 规范化并校验位于已注册项目根目录内，拒绝符号链接逃逸和路径穿越。
3. **高危操作显式确认**：
   - `strict` 档位下不可逆动作（数据库破坏性迁移、发布部署、强制推送、权限变更）或 Checkpoint 回滚前，必须创建 `BlockingDecision` 并在 UI/宿主显式确认；
   - 外部 Agent `--mode delegate` 默认禁用，仅当用户显式授权且生成 `pre-delegate` 快照后才可执行。
4. **敏感信息脱敏**：命令日志与 Cross-Review 上下文发送前执行基础密钥/Token 模式扫描告警，避免 `.env` 或私钥误传至外部 CLI。
