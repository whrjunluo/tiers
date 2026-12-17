# tiers v2

本地 Control Plane + 类 `t3-code` Web Workbench：保留 Claude Code / Codex / Cursor / Antigravity 原生编码入口，通过极薄 MCP 工具与本地 Web 工作台接管状态、隐藏 Git Ref Checkpoints、服务端真实验证与跨家族交叉评审。

## 目录结构

- `packages/contracts` — 共享 Zod Schema 与 TS 类型（Domain、Event、MCP、HTTP/WS）
- `packages/core` — 零 I/O 纯函数领域内核（`decide`、`applyEvent`、`getSliceStatusView`）
- `packages/git-checkpoint` — 基于临时 `GIT_INDEX_FILE` + `refs/tiers/checkpoints/*` 的零污染快照与安全回滚
- `packages/providers` — 单一 `ProviderRegistry`、PGID 进程组控制、有界 `stderr` 诊断与并发 Cross-Review 编排
- `apps/server` — SQLite WAL EventSink、HTTP/WebSocket 服务、MCP Server、v1 迁移与宿主安装器
- `apps/web` — React + Vite 三栏 Web Workbench UI
- `skills/tiers/SKILL.md` — 新版极薄宿主 Skill

## 安装与构建

需要 Node 22+（使用内置 `node:sqlite`）与 `pnpm`：

```bash
cd v2
pnpm install
pnpm build
pnpm test
```

## 启动 Web 工作台

```bash
pnpm --filter @tiers/server exec node dist/cli.js serve
# 或在 v2/ 根目录：
pnpm dev:server
```

启动后终端会打印 JSON，直接打开其中的 `workbenchUrl`（已附带 `#token=...` 并在首屏加载后自动清理地址栏）。

## 接入编码宿主（MCP + 薄 Skill）

为 Claude Code / Codex / Cursor / Antigravity 写入本地 MCP 配置并软链 `v2/skills/tiers`（支持 `--dry-run` 先预览）：

```bash
node v2/apps/server/dist/cli.js install-mcp --target all --dry-run
node v2/apps/server/dist/cli.js install-mcp --target all
```

也可单独指定 `--target claude`、`codex`、`cursor` 或 `antigravity`。

## 从 v1 迁移历史数据与清理旧快照

只读导入全局 `~/.dev-workflow/LEARNINGS.md`、`external-agent-health.json`（自动清除历史 `slow` 永久污点）以及指定仓库中未完成的 `.workflow-state.yaml` / `.workflow-suspended/*.yaml`（完全幂等）：

```bash
node v2/apps/server/dist/cli.js migrate-v1 --repo /path/to/your/repo --dry-run
node v2/apps/server/dist/cli.js migrate-v1 --repo /path/to/your/repo
```

清理已完成/已归档 Slice 的过期隐藏 Git Checkpoint Refs（默认保留 30 天）：

```bash
node v2/apps/server/dist/cli.js gc --older-than-days 30 --dry-run
node v2/apps/server/dist/cli.js gc --older-than-days 30
```
