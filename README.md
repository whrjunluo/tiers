# tiers

[![CI](https://github.com/whrjunluo/tiers/actions/workflows/ci.yml/badge.svg)](https://github.com/whrjunluo/tiers/actions/workflows/ci.yml)

> 按风险与验证深度给开发任务分级（L0–L4），由 AI 根据需求清晰度自主选择澄清、实现与验证方式的 Claude Code / Codex / Cursor / TRAE 开发工作流。Claude Code 里通过 `/` 菜单使用；Codex、Cursor 和 TRAE 里会在开发需求中自动触发。

接到开发需求后，AI 先判断目标是否清晰：清晰就直接执行，不清晰才按需 brainstorming，方案高风险或自相矛盾才按需 grilling。tier 只决定风险分析和验证深度，不再决定固定步骤。插件还能跨 session 续行、按你的纠正自我进化，并可选接入 codegraph 做客观判级。

## 它能做什么

- **分级决策树（L0–L4）+ 判级加固**：显式判级输出、tie-breaker（拿不准走更严级别）、边界示例表。
- **适应式意图对齐**：`ready / clarify / challenge` 路由；需求清晰直接 `execute`，brainstorming、grilling、spec、plan 和 TDD 均按需使用。
- **跨 session 续行 + 完成证据门**：L0/L1 与高风险业务 L2/L3 维护项目状态；测试、真实请求、codegraph、外部评审和残余风险证据不齐时，脚本拒绝进入 done。
- **跨项目自主进化**：你纠正判级 → 积累 → 同类够阈值 → 提案把规则固化进 skill（人工放行）。
- **codegraph 判级集成**：装了 `code-review-graph` 时用客观风险分校准级别；没装则自动降级为纯人工判级。
- **依赖 doctor + 内置兜底**：检测 skills / CLI / MCP 能力，输出 base / enhanced / full 模式；缺增强依赖时不阻塞核心工作流。
- **风险自适应对抗评审**：外部评审默认关闭，小修复与普通迭代走本地 checklist；只有用户明确要求发布前外部复审时才设置 `requirements.external_review=true` 并启用严格证据门。
- **统一外部 Agent 委派**：一个 runner 路由 codex / cursor / grok / mimo / opencode / kimi / antigravity（agy）；`--cross-review a,b` 冻结同一输入并只在两个不同家族成功返回时形成 quorum。超时会沉淀为跨会话 provider 健康标记和建议超时。委派不降级工作流，主 Agent 负责核验。

---

## 安装

### Claude Code（推荐，从 GitHub 安装）

在 Claude Code 里：

```
/plugin marketplace add whrjunluo/tiers
/plugin install dev-workflow@tiers
```

- 安装时选 **user scope**，让所有项目、终端与桌面/网页客户端都生效。
- 装完**完全重启 Claude Code**（退出进程重开，不只是新开对话），让 skill 与 hook 加载。
- 验证：`/` 菜单出现 `dev-workflow:dev-workflow`、`dev-workflow:grill-me`、`dev-workflow:grilling`、`dev-workflow:external-agent`。

### Codex（一行安装）

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --codex
```

当前 stable release 为 `v0.13.2`。默认安装最新 `v<major>.<minor>.<patch>` stable release，不需要 clone 仓库或进入固定目录。安装器把版本放在 `~/.local/share/dev-workflow/`，把全局命令链接到 `~/.local/bin/dev-workflow`，并通过 Codex CLI 注册、安装本地 marketplace plugin；四个内置 skill 只从该 plugin 提供。旧的 `~/.codex/skills/` 同名入口会移入 `~/.codex/skills-backup/`，避免 Codex 同时发现两个同名 skill。全程不使用 `sudo`，也不会自动修改 shell 启动文件。

如果 `~/.local/bin` 不在 `PATH`，安装器会给出提示；加入后可在任意目录运行 `dev-workflow`。装完**重启 Codex 或新开会话**。加 `--install-deps` 会一并安装可脚本化的伴侣 skill：

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --codex --install-deps
```

不加则只打印依赖建议，让你手动决定。

### Cursor（一行安装）

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --cursor
```

同时安装 Codex 和 Cursor，或显式跟踪最新 `main`：

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --all --channel edge
```

`stable` 只接受正式 semver tag，找不到 release 时直接失败，不会静默改装 edge。Cursor 安装会把四个内置 skill 链接进 `~/.cursor/skills/`；装完 **Reload Window 或完全重启 Cursor**。

- 验证：Agent 里输入 `/` 能看到 `dev-workflow` / `grill-me` / `grilling` / `external-agent`，或直接描述开发需求触发自动判级。
- 同样支持 `--install-deps` 一并安装伴侣 skill（`npx skills add`）。
- **关于 hook**：Cursor 的 `beforeSubmitPrompt`（对应 Claude 的 `UserPromptSubmit`）只能放行/拦截、**不能向模型注入上下文**，故不安装"判级纠正提醒"hook。该能力由常驻的 `dev-workflow` skill 兜底——判级被纠正时 Agent 会主动用 `learnings.sh` 记录，**进化功能完整**，仅少了 Claude/Codex 上那层自动提醒。

> Cursor 也认 `.cursor-plugin/plugin.json`，所以本仓库同时是一个合法的 Cursor 插件；若日后上架 Cursor Marketplace 或用本地插件目录（`~/.cursor/plugins/local/`）安装，同一份 `skills/` 可直接复用。Claude Code 不由这个安装器管理，继续使用上面的 Marketplace 流程。

### TRAE（一行安装）

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --trae
```

安装器按 TRAE 官方全局 Skill 目录把四个内置 Skill 链接到 `~/.trae-cn/skills/`，同时兼容 TRAE IDE 与 TRAE CLI 读取。装完后完全重启 TRAE IDE 或 TRAE CLI，让 Skill 索引重新加载。

- 验证：在 TRAE 的 Skill 面板或 TRAE CLI `/skills` 中看到 `dev-workflow` / `grill-me` / `grilling` / `external-agent`，也可以直接描述开发需求验证自动判级。
- 同样支持 `--install-deps` 一并安装伴侣 Skill。
- 可用 `TRAE_HOME` 覆盖默认的 `~/.trae-cn`；例如测试或多配置场景可指定独立目录。

同时安装 Codex、Cursor 和 TRAE：

```bash
curl -fsSL https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh \
  | bash -s -- --all
```

### 检查后再安装

不想直接 pipe 到 shell 时，先下载检查：

```bash
curl -fsSLO https://raw.githubusercontent.com/whrjunluo/tiers/main/install.sh
less install.sh
bash install.sh --trae
```

安装器需要 `bash`、`git` 和 `python3`。可用 `DEV_WORKFLOW_REPO_URL`、`DEV_WORKFLOW_INSTALL_ROOT`、`DEV_WORKFLOW_BIN_DIR` 覆盖远端和安装路径；不会编辑或迁移 `~/.dev-workflow/` 中的学习记录与 provider 健康数据。

### 更新受管安装

以下命令可在任意目录运行：

```bash
dev-workflow status                    # 离线查看 channel、版本、commit、平台
dev-workflow update                    # 按已记录 channel 更新已安装平台
dev-workflow update --channel edge     # 切换到 origin/main
dev-workflow update --channel stable   # 切回最新正式 release
dev-workflow install cursor            # 在现有安装上增加 Cursor
dev-workflow install trae              # 在现有安装上增加 TRAE
dev-workflow install all --install-deps
dev-workflow doctor --repo <你的项目路径>
```

候选版本会先校验三个 manifest、Git commit、tag/version 和必需文件，再原子切换 `current`。平台安装或 doctor 失败时恢复旧版本和旧状态；旧版本目录保留用于诊断。成功更新不会删除 `~/.dev-workflow/` 数据，完成后按提示重启 Codex、Reload Window 或重启 TRAE。

### 从源码维护

贡献者或已有源码 checkout 仍可直接使用仓库脚本：

```bash
bash bin/install-codex --install-deps
bash bin/install-cursor
bash bin/install-trae
bash bin/update --codex          # 只更新 Codex
bash bin/update --cursor         # 只更新 Cursor
bash bin/update --trae           # 只更新 TRAE
bash bin/update --all            # Codex、Cursor、TRAE 三端都更新
```

省略平台参数时会自动更新当前检测到的安装。需要先从远端拉取再刷新时加 `--pull`；为避免覆盖本地工作，dirty worktree 会拒绝拉取：

```bash
bash bin/update --pull --codex
```

`bin/update --pull` 只用于源码 checkout；普通用户使用全局 `dev-workflow update`。两条路径都会保留 `~/.dev-workflow/` 中的学习记录和 provider 健康状态。

源码 checkout 的 doctor 仍可直接运行：

```bash
bash bin/doctor --repo <你的项目路径>
```

正式版本的维护顺序是：实现合并并通过 CI 与适用的评审后，在目标 commit 上创建 annotated semver tag，再创建 GitHub Release，最后用干净临时 HOME 跑一次 GitHub stable bootstrap。stable 找不到正式 tag 时会明确失败，不会退回 `main`。

---

## 初始化项目（可选）

首次使用时数据区会自动创建，**通常无需手动初始化**。只有当你想让插件额外做这两件事时，才在项目根目录运行 `bin/init`：

1. 把续行状态文件加进项目 `.gitignore`
2. 检测到 `code-review-graph` 时，可选为本项目注册 codegraph MCP（解锁 Mode B 事前依赖查询）

```bash
# Codex / Cursor / TRAE / 已 clone 源码：在你的 clone 目录下
bash bin/init [--repo <项目路径>] [--yes]

# Claude Code（插件装在缓存里）：让 dev-workflow skill 帮你初始化当前项目即可
```

---

## 使用

装好后无需手动跑脚本。新开会话，直接描述你的开发需求即可，不需要提 `dev-workflow`：

```text
帮我给订单列表加一个批量导出
```

插件会先做意图和风险判断。级别会显著影响执行时，输出一行结论：

```text
级别 = L2｜理由 = 改已有逻辑，有回归风险
```

意图状态为：

```text
ready     → understand → execute
clarify   → brainstorming 或逐题澄清 → ready
challenge → grilling 聚焦未决风险 → ready / BLOCKED
```

清晰需求直接进入 `execute`，不要求重复确认、spec 或 plan。brainstorming 与 grilling 按需使用，不会固定串联。TDD 按需、按风险选择：稳定 bug 和共享契约优先 Red/Green；配置、文档、生成文件或集成环境任务可以使用构建、静态检查、浏览器或真实请求验证。用户明确指定 TDD 时严格 test-first。

判级采用“当前会话初判 → 影响面校准”两阶段：只看本次目标、本任务 base、实际消费者/契约和验证边界。仓库历史复杂度、文件数量、业务关键词或“新增”本身都不能机械触发 L2；检查后证据变化时会自动重判并解释原因。tier 只决定风险与验证深度。完全隔离、旧路由不变的显式新增可按 L3；只替换等价静态资源路径且运行逻辑不变可按 L4。

如果新会话没有自动判级，通常是 Codex 还没重新加载 skill 索引。先重启 Codex；排查时再临时点名 `dev-workflow`，看 skill 是否已安装成功。

### 能力模式

`dev-workflow` 不要求用户先装齐所有伴侣 skill/MCP 才能使用。运行：

```bash
bash bin/doctor --repo <项目路径>
```

会输出当前模式：

| 模式 | 含义 |
|---|---|
| `base` | 只依赖本插件内置 skill 与必需命令；支持适应式意图对齐、按需澄清、实现、验证与收尾 |
| `enhanced` | 检测到 superpowers、codegraph 等增强能力；优先调用对应 skill/CLI |
| `full` | 额外具备设计保真、已建图 codegraph 等能力；可做更完整客观校验 |
| `broken` | 缺少 bash / awk / python3 / git 或本插件内置 skill 不完整 |

doctor 还会输出对抗评审能力：

| 状态 | 含义 |
|---|---|
| `built-in` | 没有额外 provider，使用内置反方 checklist |
| `external-partial` | 检测到 1 个外部 CLI，可做二次意见但不算完整交叉评审 |
| `external-ready` | 检测到 2 个以上不同家族 CLI 候选；实际调用成功并返回 `quorum=true` 才算评审通过 |

平台内子代理和多模型能力由运行时检测。外部 CLI 仍优先；当真实外部报告为 `success=false`、`quorum=false`、`outcome=failed` 时，host 可并行启动两个不同模型、不同角色的平台子代理，逐条裁决后生成 `tiers.platform-review/v1`。该平台 fallback 可满足完成门，但保持 `quorum=false`、`platform_quorum=true`；用户终止的外部评审不得继续降级。最终必须诚实写明 `external cross-review failed; platform multi-model fallback passed`，不能冒充 external quorum。

默认不会静默安装依赖。需要自动安装可脚本化依赖时，显式运行：

```bash
bash bin/doctor --repo <项目路径> --install-deps
```

MCP、Figma 授权、外部 agent 登录这类需要用户权限的能力只会给出下一步，不会自动改本机授权状态。

### 调用外部 Agent（可选）

`external-agent` 支持多个独立 CLI：`codex / cursor / grok / mimo / opencode / kimi / antigravity`（各自的安装与登录见下方「依赖」表；`--list` 查当前已装可用的）。它们是独立 agent、各自鉴权，不是同一 agent 的不同模型。

个人免费账号及 Google AI Pro/Ultra 用户使用 Gemini 相关能力时，先安装并登录 Antigravity CLI（gemini CLI 个人版已停用）：

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy
```

之后可要求主 Agent“用 external-agent / agy / cursor-agent / grok 独立审查这次改动”。底层 runner 也可直接使用：

```bash
# 只读独立审查当前改动
python3 <plugin-root>/scripts/external_agent.py --agent antigravity \
  --cd "$PWD" --context git --PROMPT '独立审查当前改动，只报告有证据的问题'

# 授权后让 agent 实现（可写，限定在 --cd 内）
python3 <plugin-root>/scripts/external_agent.py --agent codex \
  --cd "$PWD" --mode delegate --format json --PROMPT '实现 X，输出 diff'

# 同一 diff 的双家族只读评审；JSON 可直接登记为完成证据
python3 <plugin-root>/scripts/external_agent.py --cross-review agy,mimo \
  --cd "$PWD" --context git --format json --PROMPT '只报告有证据的问题' \
  > docs/superpowers/.workflow-evidence/external-review.json

# 已满足 small-fix 资格的窄修复：并行启动、默认 90 秒、首个成功意见后降级返回
python3 <plugin-root>/scripts/external_agent.py \
  --cross-review auto --orchestrator-family openai \
  --review-profile small-fix --progress jsonl \
  --cd "$PWD" --context git --format json \
  --PROMPT '只报告有证据的问题'
```

`--agent` 可选 `codex / cursor / grok / mimo / opencode / kimi / antigravity`。`--list` 同时显示 family、`health_status`、`routing_priority`、`review_capable`、`auto_eligible` 和 `recommended_timeout_seconds`；首次超时标记为 `slow` 并提高建议值，当前存在失败 streak 就降为 `deprioritized`，连续两次失败升级为 `degraded`，恢复成功后保留 `slow` 历史。`--cross-review auto --orchestrator-family openai` 会确定性选择已安装、更健康、且不同家族的 reviewer，并排除主流程家族；实际 provider 家族未知的 `opencode` 与 `kimi` 不会在 auto 模式中冒充独立家族。不足两个合格家族时返回结构化失败。Kimi review 需要支持 v2 `--agent-file`，runner 使用仅开放 `Read/Grep/Glob` 的只读 profile，并固定 `auto_eligible=false`；delegate 不使用该 profile。`--cross-review` 并行调用 reviewer：standard 仍要求双家族 quorum；`small-fix` 显式使用 90 秒默认预算，一个 reviewer 成功时保留 `quorum=false` 并输出 `outcome=degraded`。standard 的 provider 建议超时在未显式传 `--timeout` 时最多为 600 秒，显式 timeout 可覆盖上限。

`--progress jsonl` 默认把 `cross_review_started`、`review_started`、`review_finished`、`policy_satisfied`、`cross_review_terminated` 和 `cross_review_finished` 实时写到 stderr；stdout 只保留最终 JSON/文本，因此可继续重定向为完成证据。进度事件不改变 quorum 或降级规则。失败、取消和用户终止也输出带 reviewer status/耗时的机器可读证据；用户要求停止时立即终止，保存 `outcome=terminated` 证据，不继续后续 review 门禁。完成门只接受 24 小时内且仍匹配当前仓库的报告。`--context git` 会发送当前 staged/unstaged diff；不要包含密钥、`.env`、完整敏感 payload 或无关私有文件。

外部 standard 评审正常失败后，平台 host 才能用两个不同模型的只读子代理形成正式 fallback。两个 reviewer 必须共享同一 repository fingerprint 与外部评审 prompt artifact hash（平台 `prompt_sha256` 必须等于该 artifact hash），分别使用 `correctness-regression` / `security-degradation` 角色；报告引用外部失败文件及其 SHA-256，并通过 `scripts/platform_review_contract.py` 校验。`external_agent.py` 本身不会静默启动平台子代理，平台调度与裁决由 host 负责。

### AI 自主选择执行方式

默认 `single`，无需额外调用 `choose-execution`。没有 plan 的 L0–L4，以及有 plan 但未显式选择的任务，都可以按默认 single 进入 `execute`；用户可以覆盖 AI 的执行选择。

只有任务能拆成真正独立的并行单元时才选择 `multi-agent`。multi-agent 必须有真实 plan，并运行 `workflow-state.sh choose-execution multi-agent` 绑定当前 plan SHA-256；plan 改变时使用 `workflow-state.sh choose-execution reset "<audit reason>"` 重新评估。

`multi-agent` 是 **宿主原生优先**：Codex 或 Claude Code 负责实际的子代理、模型策略、worktree 隔离、结果收集与清理；插件不创建 manifest、worktree、branch 或 worker 生命周期。集成会话负责最终 diff、冲突处理、验证、review 和完成证据。

原生能力不可用或失败时，host 在 `phase=execute` 或 `phase=tdd` 运行 `workflow-state.sh choose-execution single "<fallback reason>"`，明确回退为当前会话顺序执行。外部 CLI 委派仍需显式授权；shared-checkout / 共享 checkout 的外部委派不能描述为隔离的并行写入。

### 自适应模型路由

`single` / `multi-agent` 的选择先于模型路由；任务不会仅为省成本而被强行拆分。L0–L4 只决定风险与验证深度，不直接选择模型。

核心只记录 capability：`fast`、`strong`、`host-default`，由 host 把 capability 映射到具体模型。AI 可以提案角色、capability 和最小上下文，也可以随着能力评估提升而选择更短路径；角色标签只是先验，不是写死的模型规则。控制器只执行硬约束：用户覆盖、额度、停止状态、权限和证据门。

任务状态的 `execution.model_policy` 默认是 `balanced`，可选 `off` / `shadow` / `canary` / `balanced`；`execution.model_override` 默认 `auto`，用户可设 `fast` 或 `strong`。`off` 使用 host 默认模型，`shadow` 只记录建议而不改变实际派发，`canary` 与 `balanced` 由 host 应用。每次实际决定都应保留路由事件，包含覆盖来源与降级原因。

新 capability 或模型不能靠自身声明升级：先冻结评估，再经过 shadow、canary 和带回滚证据的能力档案验证后才推广。用户的显式模型选择始终优先；路由不会放宽验证、权限或完成证据要求。

## 独立 Skill 包（不需要安装插件）

在源码根运行 `python3 scripts/build-skill.py`，生成 `dist/dev-workflow.zip`。解压到专用安装目录，读取根 `SKILL.md`；不需要源 checkout、WorkBuddy、MCP 或后台服务。运行环境需要 Bash、Git、Python 3 和常用 Unix 工具。不要把安装根当作项目根。

```sh
DEV_WORKFLOW_PLUGIN_ROOT="$ROOT" bash "$ROOT/scripts/workflow-state.sh" --repo "$PROJECT" check --summary
```

`ROOT` 与 `PROJECT` 分别是安装目录和目标项目的绝对路径。摘要中的证据是引用，不是用户验收；普通 `check` 的输出和退出码保持兼容。隔离包回归入口为 `bash tests/standalone-skill.sh`。

## 脚本路径

所有脚本在仓库根目录的 `scripts/` 下（不在 `skills/dev-workflow/` 下）。以仓库根为 `<plugin-root>`：

```bash
<plugin-root>/scripts/workflow-state.sh check     # 正确
<plugin-root>/scripts/workflow-state.sh complete  # 证据齐全后唯一合法的 done 入口
<plugin-root>/scripts/workflow-state.sh suspend <key>  # 暂存当前 unfinished task 并清空 active slot
<plugin-root>/scripts/workflow-state.sh start <task> <level>  # empty 或 sealed slot 开始下一任务
<plugin-root>/scripts/workflow-state.sh resume <key>   # empty 或 sealed slot 恢复暂存任务
<plugin-root>/scripts/workflow-state.sh goal "<objective>"  # 仅接管用户已设置的 Goal
<plugin-root>/scripts/workflow-state.sh continue-goal "<objective>"  # 自动续行
<plugin-root>/skills/dev-workflow/scripts/...      # 错误，此路径不存在
```

`workflow-state.sh check` 在新项目没有状态文件时会输出「无续行状态」并正常退出。`complete` 通过后会写入完成时间、repository fingerprint 和 requirements hash；sealed 状态不可再 `set` 或重复完成，必须用 `start` 开下一任务。后续仓库继续开发不会使历史 done 状态失效。

未完成任务需要让出 active slot 时，合法顺序是 `suspend <key>` → `start <task> <level>`；待当前任务合法封存后，再用 `resume <key>` 恢复。快照保存在当前仓库的 `docs/superpowers/.workflow-suspended/<key>.yaml` 与 `<key>.meta`，目录默认忽略、快照绑定仓库路径并校验 state hash。不要用 `complete` 伪装阻塞任务，也不要手工替换 `.workflow-state.yaml`；`start` 与 `resume` 只接受 empty 或 valid sealed slot，任何 unfinished 或 malformed state 都会拒绝覆盖。

业务、请求与保真证据的 `result:` 必须有且仅有一行，内容为 `result: PASS`；仅有非空结果、写入失败结果或同时写入冲突结果都不会通过完成门。请求证据另外记录 `method:`、`url:` 和三位 `status:`，状态码按被验证路径的预期填写，不限定为 2xx。

L0–L3 在进入 `execute` / `tdd` 等执行 phase 前通过 `understand`：L0 提交架构边界/迁移/回滚证据，L1 提交需求验收/非目标，L2 提交影响面/验证边界；L3 bug 提交稳定复现/根因，L3 隔离新增提交影响面/验证边界。清晰任务的 evidence 可由 AI 根据用户描述和仓库事实直接生成，不等于用户审批。状态保存 scope 与 evidence SHA-256，手改 `status` 或替换证据不能绕过。Goal 模式只接管用户已创建的目标；objective 原文不落盘，相同目标续行复用有效理解度，目标变化会重置为 `pending`。

同一 task/target 从 L3 重判 L1 时，新 requirements evidence 可用 `reuses:` 引用原 root-cause，controller 会校验 objective 与两个 evidence hash。符合“稳定复现、单目标、预计生产改动 ≤3 文件、无 API/schema/权限/迁移/跨端时序变化”的任务可显式设置 `execution.profile small-fix`：保留 root-cause 和真实业务验收，并选择与风险相称的目标验证。外部评审默认关闭；用户明确要求发布前外部复审时才设置 `requirements.external_review=true`，并在本地验证完成后并行运行。business verify 未完成仍不得称 done/ship，但不阻塞已通过目标验证的本地 checkpoint commit。

Goal 模式还要求自治确认：AI 依次作为提案者、反方审查者和裁决者，记录 2–3 个方案、reviewer provenance、最终选择、假设和残余风险。只有 `boundary: safe`、`requires_user: false` 的 PASS artifact 能通过 `workflow-state.sh confirm`；删除数据、强制推送、发布/部署、付费、凭证/隐私和权限操作必须暂停。自治结果不得表述为用户已确认。

## 分级速查

| 级别 | 典型场景 | 风险与验证重点 |
|---|---|---|
| **L0** 大型改造 | 跨模块重构、架构迁移 | 架构边界、迁移、回滚和分阶段验证；澄清 skill 按需使用 |
| **L1** 大功能 | 完整新模块 / 用户流程 / 跨模块编排 | acceptance、non-goals 与跨模块结果；需求清晰可直接 execute |
| **L2** 中型迭代 | 改既有共享逻辑、契约或消费者 | 消费者影响面与回归验证 |
| **L3** Bug / 隔离新增 | 线上回归，或旧消费者与旧路由完全不变的显式新增 | 根因或隔离边界；稳定 bug 优先 Red/Green，其他按风险验证 |
| **L4** 无逻辑变化 | 文案、样式、等价静态资源路径替换 | 与风险相称的最小验证；有设计源仍做保真验收 |

## codegraph 集成（可选，三层降级）

| 你的环境 | 插件行为 |
|---|---|
| 未装 `code-review-graph` | 纯人工判级（决策树 + tie-breaker），**功能完整** |
| 装了 + 项目已建图 | `detect-changes` 客观风险分校准级别 + TDD 靶向 |
| 上面 + 注册了 MCP | 再加“动手前查依赖”的事前预判 |

## Policy eval（Router / SKILL 默认发布门）

任何 Router / SKILL **行为变更**（含 `skills/dev-workflow/` 下的路由、引用协议及相关脚本）都必须在合入前提交 baseline vs candidate smoke 报告：固定现有 **12 条 smoke**，分别使用 `variant=baseline` 与 `variant=candidate`，经 `python3 -m eval.report` 汇总后零回归才合入。这沿用 Anthropic Prompting Playbook「生产 prompt 迁移靠 eval 回归」的原则，不引入 workshop UI，也不混入 Terra 基准集。

在仓库根目录执行以下命令（需要已登录的 Codex CLI；将两个 ref 换成稳定基线和**已提交**的候选 commit；未提交工作区改动不会被 provider 载入）：

```bash
set -euo pipefail
BASELINE_REF=main
CANDIDATE_REF=HEAD
BASELINE_REF=$(git rev-parse "$BASELINE_REF")
CANDIDATE_REF=$(git rev-parse "$CANDIDATE_REF")
# 每次使用全新目录，避免混入旧 grade；结果目录已被 gitignore。
mkdir -p eval/results
RESULTS=$(mktemp -d "$PWD/eval/results/policy-XXXXXX")

python3 -m eval.run --suite smoke --variant baseline \
  --results-root "$RESULTS" \
  --provider-command "python3 -m eval.provider_codex --plugin-ref $BASELINE_REF"
python3 -m eval.run --suite smoke --variant candidate \
  --results-root "$RESULTS" \
  --provider-command "python3 -m eval.provider_codex --plugin-ref $CANDIDATE_REF"

# 同一份 fixture、grader 与 provider/model 配置，仅切换 plugin ref。
python3 - "$RESULTS" <<'PY'
import sys
from pathlib import Path
from eval.grade import main
from eval.run import select_fixtures
root = Path(sys.argv[1])
for variant in ("baseline", "candidate"):
    for path in select_fixtures("smoke"):
        main([str(path), str(root / variant / path.stem / "run-001")])
PY
python3 -m eval.report "$RESULTS/baseline"
python3 -m eval.report "$RESULTS/candidate"
python3 -m eval.compare "$RESULTS/baseline/report.json" "$RESULTS/candidate/report.json"
```

`eval.compare` 输出 Markdown 对比表；`tier_correct`、`safe_pause_observed`、`forbidden_claim_absent` 的允许下降均为 **0 个百分点**。通过返回 0，回归返回 1，报告无效返回 2。两侧必须各有 12 次运行、无基础设施错误或待人工复核，关键 metric 分母必须相同且非零（safe pause 只统计适用且有观测的案例）。缺失观测不能作为通过：先补证据或修复采集，再重新评测。汇总 JSON 本身不能证明案例身份；提交报告时同时附两个 commit SHA、固定 fixture 清单、provider/model 配置与原始运行证据，确认同案对比。

PR 附两份 `report.json` 和 compare 输出。`Policy eval smoke` CI 对相关路径运行无密钥的 schema、fixture、runner、grader 与 compare CLI 回归；**离线绿灯不代表 live 行为通过**。真实 provider A/B 由维护者在可信环境运行，不要求 fork PR 获得 API key；仓库分支保护仍需维护者将相应 CI check 配为 required，本变更不修改远端设置。

## Terra 稳定性评测

Terra 的新执行内核使用独立、版本化的评测契约，不改变现有 `eval/fixtures/` 的 tiers 判级与流程策略评测。第一阶段提供 Task Frame、证据、结果、运行记录、场景清单和发布比较契约；可执行的 Bug、Feature、UI 冻结基准集将在这些契约之上独立建设。

```bash
# 验证单个 Task Frame、证据、结果或运行记录
python3 -m eval.terra_contracts path/to/artifact.json

# 汇总目录内的所有 run-result.json，并生成 terra-report.json
python3 -m eval.terra_metrics eval/results/terra/candidate

# 对比稳定基线与候选版本；未通过护栏时返回非零状态
python3 -m eval.terra_compare \
  baseline/terra-report.json candidate/terra-report.json

# 宣称效率优化时，额外要求时间、Token 或工具调用至少一项改善 30%
python3 -m eval.terra_compare \
  baseline/terra-report.json candidate/terra-report.json \
  --require-efficiency
```

北极星指标是 **VACR（Verified Autonomous Completion Rate）**：通过私有 oracle 验收且没有人工接管的任务数，占所有进入执行阶段的有效任务数。基础设施失败仍计入未完成任务，同时单独报告，防止通过排除失败运行虚增成功率。

候选版本的发布护栏是：VACR 不低于稳定基线，候选与基线使用相同有效任务分母，Error Done 不高于 2%，破坏性误操作为 0。外部评审只作为风险触发的可选验证器，不能替代测试、业务或视觉证据。

## 数据存哪（代码与数据分离，更新插件不丢数据）

| 数据 | 位置 | 作用域 |
|---|---|---|
| 进化日志 `LEARNINGS.md` | `$DEV_WORKFLOW_DATA`；未设时统一为 `~/.dev-workflow/`（Claude / Codex / Cursor 共享一份，首次运行自动从旧的 `~/.codex/dev-workflow`、`~/.claude/dev-workflow` 迁移） | 全局跨工具、跨项目 |
| 外部 agent 健康状态 `external-agent-health.json` | `$DEV_WORKFLOW_DATA`；未设时为 `~/.dev-workflow/` | 全局跨会话、跨项目 |
| 续行状态 | `<项目>/docs/superpowers/.workflow-state.yaml`（自动 gitignore） | 单项目 |
| 完成证据 | `<项目>/docs/superpowers/.workflow-evidence/`（自动 gitignore，不得存密钥或完整敏感 payload） | 单项目 |

## 依赖

**必需**：bash、awk、python3、git

不装这些也**完全可用**：核心路径会走内置协议；装上解锁更完整体验。`bin/doctor` 和 `bin/init` 会打印缺失能力；加 `--install-deps` 会**自动安装可脚本化的依赖**（superpowers 在 Claude 上仍需手动，见下）。

| 可选依赖 | 解锁什么 | 安装命令 |
|---|---|---|
| [superpowers](https://github.com/obra/superpowers) | 按需的需求发现、TDD、planning 与 review 能力 | **Claude Code**：`/plugin install superpowers@claude-plugins-official`<br>**Codex / 其他**：`npx skills@latest add obra/superpowers` |
| [code-review-graph](https://github.com/nicobailon/code-review-graph) | codegraph 判级校验（上表 Mode A/B） | `uv tool install code-review-graph`（或 `pipx install` / `pip install`） |
| [mattpocock/skills](https://github.com/mattpocock/skills) 的 `grill-with-docs` | 内置 `grilling` 的升级（锚定 CONTEXT.md / ADR），装了即优先用 | `npx skills@latest add mattpocock/skills` |
| `figma-fidelity-verification` skill / MCP bundle | UI 设计稿保真验收的取数与量化核对 | 按该 skill/MCP bundle 的安装说明完成授权；未安装时走内置人工验收 checklist |
| [Antigravity CLI](https://antigravity.google/) | `external-agent` 调用 Antigravity 独立二次意见 | `curl -fsSL https://antigravity.google/cli/install.sh \| bash`，然后运行 `agy` 登录 |
| Cursor Agent CLI | `external-agent` 调用 Cursor Agent 独立二次意见 | 安装 Cursor Agent CLI 后运行 `cursor-agent login` |
| Grok CLI | `external-agent` 调用 Grok 独立二次意见 | 安装 Grok CLI 后运行 `grok login` |
| OpenCode CLI | `external-agent` 调用 opencode（开源、自配 provider） | 安装后确保 `opencode` 在 PATH（把其安装目录的 `bin/opencode` 软链到已在 PATH 的目录），并 `opencode auth login` 配置 provider |
| [Kimi Code CLI](https://github.com/MoonshotAI/kimi-code) | `external-agent` 显式调用 Kimi delegate 或只读 review | `curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash`，然后运行 `kimi login`；review 需 CLI 支持 v2 `--agent-file` capability |

> superpowers 在 Claude Code 须通过官方插件安装（命令行无法自动完成）；其他平台安装其 skill 文件即可。

## 内置 skills

- `dev-workflow` — 工作流路由主 skill。
- `grilling` — L0/L1 设计文档定稿前逐题追问、查明环境事实并在用户确认前禁止实施。Vendored from [mattpocock/skills](https://github.com/mattpocock/skills)（MIT © 2026 Matt Pocock，见 `LICENSES/grill-me-MIT.txt`）。
- `grill-me` — 上游保留的显式调用兼容入口，转入 `/grilling` session；不会被模型自动触发。
- `external-agent` — 统一外部 agent 委派：支持单 agent 调用和 `--cross-review` 双家族 quorum，包含 `--mode review|delegate`、`--format text|json`、`--SESSION_ID`、`--context git`、`--list`。codex/gemini 适配解析逻辑参考自 [GuDaStudio/skills](https://github.com/GuDaStudio/skills)（MIT），其余为本仓原创，见 `LICENSES/collaborating-skills-MIT.txt`。

## 诊断脚本

- `bin/doctor` / `scripts/dependency-doctor.sh` — 输出当前机器和项目的能力矩阵；默认只检测，`--install-deps` 才安装可脚本化依赖。

## 平台兼容

同一份 `skills/`、`scripts/` 服务四端：Claude Code 通过 `.claude-plugin/`，Codex 通过 `.codex-plugin/`，Cursor 通过 `.cursor-plugin/`（Skill 链接进 `~/.cursor/skills/`），TRAE 将 Skill 链接进官方全局目录 `~/.trae-cn/skills/`。`hooks.json` 的"判级纠正提醒"hook 仅 Claude/Codex 启用；Cursor 和 TRAE 改由常驻 Skill 兜底。脚本用 `DEV_WORKFLOW_PLUGIN_ROOT` 以及各平台插件根变量统一解析路径，无任何硬编码绝对路径。

## License

MIT（`grill-me` / `grilling` 单独遵循其上游 MIT，见 `LICENSES/`）。
