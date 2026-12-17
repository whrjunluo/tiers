# 03. 类 `t3-code` Web 工作台 UI/UX 规格

`tiers-ui` 定位为**多模型开发工作台的治理与审阅驾驶舱**（借鉴 `t3-code` 的高信息密度三栏布局、键盘优先交互与清晰状态指示，但一期聚焦 Slice 态势、Checkpoint Diff、可观测验证矩阵与 Cross-Review 裁决，不复刻通用聊天输入框）。

---

## 1. 整体三栏布局线框

```text
┌──────────────────────┬──────────────────────────────────────────┬─────────────────────────────────┐
│  [tiers v2]  ● Live  │  Slice: 订单导出批量接口 (#SL-104)          │  Gate & Review Workbench        │
│                      │  [Standard] [executing]  branch: feat/.. │                                 │
│  + 注册项目           │  目标：新增异步导出任务并校验权限边界        │  [■ 验证矩阵]  [⚖ 交叉评审]     │
│                      ├──────────────────────────────────────────┤                                 │
│  ▼ tiers-backend     │  [Diff]  [Checkpoints]  [Decisions]      │  ── Verification Matrix ──      │
│    ● 订单导出 (Std)   │                                          │  ● test: pnpm test              │
│    ⚠ 登录重构 (Str)   │  对比：cp#2 (edit) ──▶ Working Tree      │    exit 0 · 2.4s · cp#3 (最新)   │
│    ✓ 文案修正 (Qck)   │  +3 files  +142 / -18                    │    [查看日志] [重跑]             │
│                      │                                          │  ○ typecheck: tsc --noEmit      │
│  ▼ admin-console     │  ├─ src/orders/export.ts       (+98/-12) │    ⚠ Stale (cp#2 后代码已变更)   │
│    ● 列表筛选 (Qck)   │  │  @@ -41,6 +41,24 @@                  │    [立即重跑]                    │
│                      │  │  + export async function ...          │                                 │
│  ──────────────────  │  ├─ src/orders/export.test.ts  (+44/-6)  │  ── Cross-Review (cp#3) ──      │
│  Providers 状态       │                                          │  [claude + codex] ● Quorum PASS │
│  ● codex     healthy │  ── Checkpoint 时间轴 ──────────────────  │  [+ 发起评审]                   │
│  ● agy       healthy │  (HEAD) ─●─ cp#1 初始 ─●─ cp#2 ─●─ cp#3   │                                 │
│  ◐ mimo      slow    │                    [对比] [回滚到此快照]   │  [High] export.ts:58            │
│  ○ kimi      unauth  │                                          │  未校验租户隔离边界 (codex,agy)  │
│                      │                                          │  [交主Agent修] [忽略] [接受风险]  │
│  [规则沉淀 (2待处理)] │  [⚠ 1个阻塞决策待确认]  [✓ User Verified]  │                                 │
└──────────────────────┴──────────────────────────────────────────┴─────────────────────────────────┘
```

---

## 2. 核心页面区域与交互闭环

### 2.1 左栏：Projects、Active Slices 与 Provider 体检条
- **跨项目 Slice 树**：按项目折叠展示所有活动与近期完成的 Slice，徽章标明 Risk Profile（`Qck` / `Std` / `Str`）和健康状态（正常绿点、阻塞/过期黄标、失败红标、已封存灰勾）。
- **彻底告别 `suspend`/`resume`**：用户同时在 3 个仓库开着 4 个会话时，左栏直接全部可见，点击即切换视角。
- **Provider 实时健康条**：底部常驻显示各外部 CLI 安装状态、家族标签、健康灯（`healthy` / `slow` / `degraded` / `unauth`）和建议超时；鼠标悬停显示最近失败原因（来自保留的 `stderr`）。

### 2.2 中栏：Checkpoint 时间轴、代码 Diff 与安全回滚
- **Slice Header 条**：显示名称、目标、Non-Goals 折叠标签、当前 `RiskProfile`（支持人类点击直接调整档位，并弹出是否沉淀为规则的轻量提示）。
- **Checkpoint 时间轴**：
  - 按 `seq` 展示每次 `turn`、`manual`、`pre_delegate`、`post_delegate` 快照；
  - 鼠标选择任意两个节点（或任意节点 vs. 当前工作区 `Working Tree`），主视图立即渲染语法高亮 Unified / Split Diff（可复用轻量 diff 组件如 `@pierre/diffs` 或 `diff2html`）。
- **安全回滚（One-Click Safe Rollback）**：
  - 点击「回滚到此快照」时，弹窗明确列出受影响的脏文件数；
  - 确认后服务端**先为当前工作区自动打一个 `pre_rollback` 隐藏 Ref**，再恢复目标树，确保任何回滚本身都可逆。
- **阻塞决策条（Blocking Decisions）**：
  - 当宿主模型通过 `tiers_slice_upsert` 提交了阻塞问题，或系统拦截了 `strict` 级高危操作时，中栏底部高亮弹出结构化决策卡（选项按钮 + 补充说明输入框），用户点选后直接解除宿主阻塞状态。

### 2.3 右栏：Verification Matrix & Cross-Review 裁决台
右栏采用上下分区或 Tab 切换，承接 `tiers` 最核心的工程护城河：

1. **Verification Matrix（可观测验证矩阵）**：
   - 每类检查（`test`、`typecheck`、`lint`、`build`、`request`、`fidelity`）独立一行，显示命令、真实退出码、耗时、绑定的 `checkpointRef`。
   - **Stale 自动高亮**：一旦工作区产生新改动，`treeSha` 失配的验证行自动变橙提示 `Stale`，点击「重跑」直接由服务端在当前工作区执行并实时流式输出日志。
   - **User Verified 按钮**：明确区分自动化通过与人类验收，只有人类在 UI（或显式确认动作）点击后才写入 `userVerifiedAt`。

2. **Cross-Review 裁决台**：
   - **发起面板**：默认自动选中健康且与主模型不同家族的 2 个 Reviewer（如主模型用 Claude Code，则自动推荐 `codex` + `agy`），同时允许手动勾选或切换 `standard`（双家族 Quorum）/ `quick`（首个成功即停）；
   - **并发进度条**：每个 Reviewer 实时显示 `queued → running (已耗时) → success / timeout / failed`；
   - **结构化 Finding 卡片列表**：
     - 自动按文件与主题聚合来自不同模型的相似意见（标注 `codex + agy` 双重命中）；
     - 每条卡片提供 3 个明确动作：
       1. **采纳修复 (`accepted_fix`)**：标记待修，并生成一段可直接复制/推送给主 Agent 的结构化修复任务包（含文件路径、行号与精确上下文）；
       2. **忽略 (`dismissed`)**：附简短原因，不计入完成门阻塞；
       3. **接受风险 (`accepted_risk`)**：记入 Slice 残余风险清单。

### 2.4 一键规则沉淀（取代正则猜纠正）
- 旧版依靠 `detect-judging-correction.py` 猜用户是否在纠正判级。
- 新版中，每当你在 UI **手动调整 `RiskProfile`**（如 `Quick → Strict`）或**在评审台批量驳回某类误报**时，UI 在右上角弹出一条非阻塞 Toast：**「记录为项目/全局偏好？」**——点击确认即可直接写入结构化 Learning，积累到阈值后生成规则更新建议。

---

## 3. 二期向「路线 A（完整工作台）」平滑演进的扩展槽位

本 UI 在信息架构上已为未来的路线 A 留好接口，无需推翻重画：

- **中栏顶部 Tabs 预留 `[Thread]` 槽位**：一期仅有 `[Diff] [Checkpoints] [Decisions]`；二期在 `tiers-server` 接入交互式主 Agent 会话后，只需在中栏新增 `Thread` 标签页即可在同屏发送 Prompt、审批工具调用、并自动联动打 Checkpoint。
- **左栏 Slice 卡片预留 Worktree 徽章**：一期展示项目和分支名；二期若由服务端代管并行 Worktree，只需在卡片副标题增加 `worktree: wt-104` 标签与清理按钮。
