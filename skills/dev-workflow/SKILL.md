---
name: dev-workflow
description: Use when a development task could change code, behavior, configuration, UI, data flow, integration contracts, or workflow policy, including features, fixes, refactors, and delivery work.
---

# 开发工作流路由与执行指南

<!-- SELF_HOSTING_CONTROLLER -->
## 先定位，再启动

从实际加载的 SKILL.md 解析路径并记录 SHA-256。独立包的安装根是本文件所在目录（同级有 scripts/）；旧插件仍按 DEV_WORKFLOW_PLUGIN_ROOT、宿主插件变量或本文件上溯两级定位。不能唯一确定来源就报告 BLOCKED，不调用目标项目的同名脚本。

以下 ROOT 是已确认的安装根，PROJECT 是用户指定目标项目的绝对路径。每次调用都显式传入两者；不要在安装目录启动任务。

```sh
ws() { DEV_WORKFLOW_PLUGIN_ROOT="$ROOT" bash "$ROOT/scripts/workflow-state.sh" --repo "$PROJECT" "$@"; }
ws init
ws check --summary
```

同目标续行；仅空槽或已封存时 `start <task> <level>`（align）。切换任务走 `suspend <key>` → `start` → 封存后 `resume <key>`。已有 Goal 才可 continue-goal。不要手改 YAML 或绕过 controller。

## Session Execution Kernel

- 需求清晰（ready）直接 understand → execute；clarify 只问阻塞性选择，challenge 只挑战未决风险。分级只决定验证深度；brainstorming、grilling、spec、plan、TDD 按需，用户明确指定则遵循。
- L0–L3 实现前理解证据必须匹配当前目标与范围。重要非显然判断记录 Why / Source / Scope；无可验证来源标记 ASSUMPTION 并暂停依赖它的实现。用户决定产品含义与新授权，续行或沉默不等于用户验收。
- 默认 single，只在独立单元且获授权时并行；一个 Slice 只认一个集成 checkout/service。评审意见不是测试结果；未观察到本目标上的验证命令结束且退出 0，不得报告通过。适用的业务闭环、设计保真与评审门均不得跳过；只有 controller 的 complete 能封存。

## 按需读，不默认加载

- 判级、小修复、执行选择、工具降级、Goal、评审或收尾时，读 [执行细则](references/workflow-policy.md) 对应章节。外部评审默认关闭；明确需要委派才读安装根的 `skills/external-agent/SKILL.md`。
- 业务术语或状态变化：[项目词汇协议](references/ubiquitous-language.md)；权威来源冲突或跨会话传递：[Concept Brief](references/concept-brief.md)。
- 跨消费者修改、错误处理、数据一致性或长期兼容：[设计 lenses](references/design-lenses.md)。仅加载当前风险相关章节；普通小步不额外制造文档或交接。
