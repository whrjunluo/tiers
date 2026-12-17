# 02. 数据契约、MCP 工具与 Cross-Review 协议

本文档定义 `v2/packages/contracts` 中的核心领域模型、证据可信规则、宿主 MCP 接口、Cross-Review 协议、HTTP/WS API 以及新版极薄 `SKILL.md` 草案。

---

## 1. 核心领域契约（TypeScript + Zod）

所有核心对象由 `packages/contracts` 以 Zod Schema 导出，同时提供运行期校验与静态 TS 类型推导：

```typescript
export type RiskProfile = "quick" | "standard" | "strict";

export type SliceStatus =
  | "framing"      // 正在对齐边界或存在待人类裁决的阻塞决策
  | "executing"    // 编码执行中（可多轮 Checkpoint）
  | "verifying"    // 验证运行中或存在 stale 验证
  | "reviewing"    // Cross-Review 进行中或存在未裁决 Finding
  | "completed"    // 已通过全部门禁并封存
  | "archived";    // 已归档

export type ObservedBy = "server" | "host_hook" | "user";

export interface SliceRecord {
  id: string;                      // UUID / ulid
  projectId: string;
  repoRoot: string;                // canonical path
  branch: string;
  title: string;
  goal: string;
  riskProfile: RiskProfile;
  status: SliceStatus;
  scopePaths: string[];            // 预期改动范围（仅作漂移提醒，不硬锁死）
  nonGoals: string[];
  requireBusinessCheck: boolean;
  requireFidelityCheck: boolean;
  requireCrossReview: boolean;
  latestCheckpointId: string | null;
  userVerifiedAt: string | null;   // 仅由 UI / 显式人工指令写入
  createdAt: string;
  updatedAt: string;
}

export interface CheckpointRecord {
  id: string;
  sliceId: string;
  sequence: number;
  kind: "manual" | "turn" | "pre_delegate" | "post_delegate" | "pre_rollback";
  label: string;
  gitRef: string;                  // refs/tiers/checkpoints/<sliceId>/<seq>
  commitSha: string;
  treeSha: string;
  parentCommitSha: string | null;
  changedFiles: number;
  insertions: number;
  deletions: number;
  createdAt: string;
}

export interface VerificationRecord {
  id: string;
  sliceId: string;
  checkpointId: string;
  treeSha: string;                 // 绑定具体代码快照，tree 变化即标 stale
  kind: "test" | "typecheck" | "lint" | "build" | "request" | "business" | "fidelity";
  command: string;
  exitCode: number | null;
  passed: boolean;
  observedBy: ObservedBy;
  durationMs: number;
  summary: string;
  logTail: string;                 // 有界 stdout/stderr 尾部
  createdAt: string;
}
```

### 1.1 证据可信分级与完成门不变量

| 证据来源 (`observedBy`) | 产生方式 | 允许证明什么 |
|---|---|---|
| `"server"` | `tiers-server` 直接执行命令或内置检测器 | 测试、构建、lint、typecheck、真实 HTTP 请求的退出码与响应摘要 |
| `"host_hook"` | 宿主工具回调（如宿主自带测试钩子） | 辅助参考日志（需附带真实退出码） |
| `"user"` | 人类用户在 UI 点击 **User Verified** 或在宿主中显式确认 | 产品语义、视觉保真主观验收、高危操作授权、接受残余风险 |

**核心不变量（Pure Decider 强制校验）**：
1. **模型无法伪造 `"server"` 或 `"user"` 证据**：MCP 工具不接受模型传入 `passed: true` 作为测试凭证，必须通过 `tiers_verify_run` 由服务端真实运行，或由人类在 UI 触发确认。
2. **Stale 自动失效**：当工作区最新 `treeSha` 与某条 `VerificationRecord.treeSha` 不一致时，该验证在投影层自动显示 `isStale = true`，`strict`/`standard` 档位不允许带 stale 验证完成 Slice。
3. **Blocking Decision 未清空前禁止封存**：存在任何 `status: "pending"` 的阻塞决策或 `status: "open"` 的高危 Review Finding 时，不允许完成。

---

## 2. 极简 MCP Tools 契约（6 个工具）

彻底替代 v1 超过 15 个子命令的 `workflow-state.sh` CLI：

| Tool 名称 | 职责 | 核心输入 | 核心输出 / 副作用 |
|---|---|---|---|
| `tiers_slice_upsert` | 创建或更新当前 Slice 目标与风险档位 | `{ repoRoot, sliceId?, title, goal, riskProfile, nonGoals?, blockingQuestion? }` | 返回 `sliceId`、当前状态；若传 `blockingQuestion`，同步挂起阻塞决策卡供 UI/用户确认 |
| `tiers_checkpoint_create` | 为当前工作区打隐藏 Git Ref 快照 | `{ sliceId, label, kind? }` | 执行 `write-tree` + 写入 `refs/tiers/checkpoints/...`，返回 `checkpointId`、`treeSha` 与 diff 摘要 |
| `tiers_verify_run` | 在服务端受控执行验证命令并落库 | `{ sliceId, kind, command, timeoutMs? }` | 先自动对齐/生成当前 Checkpoint，真实跑命令并记录 `exitCode`、`passed`、`logTail` |
| `tiers_review_request` | 针对冻结 Checkpoint 发起多模型 Cross-Review | `{ sliceId, checkpointId?, agents?, profile?, prompt }` | 若未传 `agents` 则按健康度自动选 2 个不同家族；异步返回 `reviewSessionId` 并通过 WS 推流 |
| `tiers_slice_status` | 只读查询当前 Slice 门禁态势与阻塞项 | `{ sliceId }` 或 `{ repoRoot }` | 返回 `status`、缺失门禁列表、待裁决 Finding 数量、阻塞决策状态（**零写锁、零副作用**） |
| `tiers_slice_complete` | 尝试封存当前 Slice | `{ sliceId, residualRisks? }` | 校验所有门禁（最新 Checkpoint、非 stale server 验证、Cross-Review 裁决、`strict` 人工验收）通过后封存 |

> **关键设计**：宿主模型不需要记任何 YAML 字段名，也不需要手工生成 `.workflow-evidence/` 文件。对于普通 `quick` 改色/改文案任务，甚至只需在收尾前调用一次 `tiers_verify_run` + `tiers_slice_complete`（或完全由用户从 UI 审阅结束）。

---

## 3. Cross-Review 协议与 Finding 裁决机

### 3.1 Review Session 与 Finding 契约

```typescript
export type ReviewOutcome =
  | "running"
  | "quorum"       // >= 2 个不同家族成功返回
  | "degraded"     // 仅 quick 模式允许：1 个家族成功返回且显式标明降级
  | "failed"       // 未达到策略要求
  | "terminated";  // 用户主动中止（禁止继续 fallback）

export type FindingSeverity = "blocker" | "high" | "medium" | "low" | "nit";
export type FindingDisposition = "open" | "accepted_fix" | "dismissed" | "accepted_risk";

export interface ReviewSession {
  id: string;
  sliceId: string;
  checkpointId: string;
  treeSha: string;                 // 冻结的同一代码快照
  orchestratorFamily: string;      // 主模型所属家族（auto 模式自动排除）
  policy: "standard" | "quick";
  outcome: ReviewOutcome;
  reviewers: Array<{
    agent: string;
    family: string;
    status: "queued" | "running" | "success" | "failed" | "timeout" | "cancelled";
    durationMs: number;
    errorCategory?: "auth" | "rate_limit" | "timeout" | "cancelled" | "protocol" | "unknown";
    errorDetail?: string;
    rawOutput?: string;
  }>;
  createdAt: string;
  finishedAt: string | null;
}

export interface ReviewFinding {
  id: string;
  reviewSessionId: string;
  sourceAgents: string[];          // 去重合并后标明哪些模型共同指出
  severity: FindingSeverity;
  filePath: string;
  lineRange?: [number, number];
  title: string;
  rationale: string;
  suggestedFix?: string;
  disposition: FindingDisposition;
  dispositionNote?: string;
}
```

### 3.2 协议核心规则

1. **统一冻结输入**：所有并行 Reviewer 严格消费同一份 `treeSha` 对应的 Git Diff 与上下文摘要，保证同案对比。
2. **结构化输出优先 + 文本兜底**：Prompt 要求外部 Reviewer 输出约定 JSON 区块（含 `severity`、`filePath`、`title`、`rationale`）；若某个 CLI 返回纯文本，服务端 Parser 自动封装为单条待审摘要卡片，不因格式微瑕丢失有效意见。
3. **跨家族 Quorum 不降级**：
   - `standard` / `strict` 必须至少 2 个不同 `family` 成功返回才计为 `quorum`；
   - `quick` 允许首家成功返回后停止其余等待并标为 `degraded`（绝不伪称为 `quorum`）；
   - 用户主动终止（`terminated`）必须保留中止证据，禁止触发任何自动 fallback。
4. **人类/主 Agent 逐条裁决**：
   - 点 **采纳修复 (`accepted_fix`)** → 可一键生成结构化修复上下文给主 Agent（MCP 轮询或复制到宿主继续修复）；修复后再打新 Checkpoint 并复核；
   - 点 **忽略 (`dismissed`)** / **接受风险 (`accepted_risk`)** → 写入审计事件，若需记录经验可一键写入 Learning。

---

## 4. HTTP REST API 与 WebSocket 增量协议

### 4.1 HTTP Endpoints（`/api/v1`）

| 方法与路径 | 说明 |
|---|---|
| `GET /health` | 服务健康状态、版本与已安装 Provider 能力矩阵 |
| `GET /projects` / `POST /projects` | 注册或列出已纳管的 Git 仓库 |
| `GET /slices?projectId=...&status=...` | 查询 Slice 列表与统计 |
| `GET /slices/:id` | 获取单个 Slice 完整投影（含 Checkpoints、Verifications、Reviews、Decisions） |
| `POST /slices/:id/checkpoints` | 手动打快照 |
| `GET /slices/:id/diff?from=<ref>&to=<ref>` | 获取两个 Checkpoint（或与当前工作区）之间的结构化 Diff |
| `POST /slices/:id/rollback` | 回滚工作区到指定 Checkpoint（服务端自动先打 `pre_rollback` 快照） |
| `POST /slices/:id/verify` | 触发服务端命令验证 |
| `POST /slices/:id/reviews` | 发起 Cross-Review |
| `PATCH /findings/:id` | 提交 Finding 裁决（`accepted_fix | dismissed | accepted_risk`） |
| `POST /decisions/:id/resolve` | 解决阻塞决策卡 |
| `POST /slices/:id/user-verify` | 人类点击 `User Verified` 验收通过 |
| `POST /learnings` / `GET /learnings` | 记录与查看项目/全局进化规则 |

### 4.2 WebSocket 同步协议（`/ws`）

- 连接校验：Query 或 Header 携带本地 session token；
- 客户端首帧发送 `{ type: "subscribe", lastSequence: number }`；
- 服务端先从 SQLite `events` 表回放 `sequence > lastSequence` 的历史事件（`replayEvents`），随后实时推送新产生的 `OrchestrationEvent` 及 Provider 流式进度事件（`review.progress`、`verify.log_chunk`）。

---

## 5. 新版极薄 `SKILL.md` 草案（v2/skills/tiers/SKILL.md）

在 Control Plane 接管状态与证据后，宿主侧的 Skill 可以压缩到 25 行左右，零 YAML 仪式、零繁琐手工命令：

```markdown
---
name: tiers
description: Use for development tasks to frame the slice, record real checkpoints, run server-observed verification, and trigger cross-provider review when needed.
---

# tiers v2

You have `tiers` MCP tools backed by a local control plane. Keep state in the server—never hand-edit state files or claim test passes without server-observed output.

1. **Frame**: Call `tiers_slice_upsert` once at task start with goal and `riskProfile` (`quick` | `standard` | `strict`). If a genuine product or irreversible boundary is ambiguous, pass `blockingQuestion` and pause until resolved.
2. **Checkpoint**: Before and after substantial edits (or risky refactors), call `tiers_checkpoint_create` so the workspace has clean Git ref snapshots.
3. **Verify**: Run checks via `tiers_verify_run` (not raw claim). Never report passing unless `passed: true` on the latest code tree.
4. **Review & Complete**: For `strict` changes or when requested, run `tiers_review_request` and resolve open findings before calling `tiers_slice_complete`.
```
