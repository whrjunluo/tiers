# Optional Workflow Feedback Signal

## Problem

真实会话中的纠正、摩擦和规则缺口容易留在对话里，无法与产品验收区分，也无法沉淀为后续的 tiers 改进依据。现有 `User Verified`、`Automated Verified` 和 `learnings.sh` 已分别覆盖任务验收与跨任务学习，但缺少一个轻量连接点。

## Goal

让会话在确实观察到 workflow feedback 时留下可搜索、可追溯的短记录，同时保持普通 Slice 无额外仪式，不引入新的 controller state、schema、角色或自动改规则机制。

## Design

在现有 private workflow reference 中定义一个可选的 `Feedback signal`，只有反馈存在时才输出：

```text
Feedback signal: correction | friction | gap
Observed: <实际发生的事实>
Expected: <期望行为>
Evidence: <任务、命令、commit 或明确用户反馈>
Source session: <optional thread-id + turn/time or explicitly approved share link>
Scope: session | project | tiers-candidate
```

- `correction` 表示用户纠正了判级、术语、边界或行为理解。
- `friction` 表示恢复失败、等待过长、重复工作或不必要的仪式。
- `gap` 表示现有 skill 没有引导出所需动作。
- 不输出 `none`，不要求普通任务评分；用户可以用自然语言明确要求记录反馈。
- `Source session` 是可选追溯指针：默认记录内部 thread-id 与 turn/time；只有 owner 明确要求跨人或跨设备查看时才生成 immutable share link。
- 一条反馈最多保留一个来源指针；指针指向原会话，不复制原始 prompt、代码、日志或完整 transcript。
- 含敏感业务数据、凭证或未发布信息的会话不得自动生成 share link；必要时只记录内部 thread-id 或本地 evidence 路径。
- Feedback signal 不是 `User Verified`、`Automated Verified`、commit 授权或 controller checkpoint。

## Storage and review

- 产品语义或产品体验反馈写入项目自己的 `CONTEXT.md`、`CURRENT.md` 或 issue。
- tiers 路由、判级或流程反馈复用现有 `scripts/learnings.sh add` 和已有 category；不因单条反馈新增 category。
- `count` / `ready` 只用于发现重复信号；达到阈值后由 owner 审核是否创建新的小规格或 patch。
- 任何全局规则变化都需要 owner 明确批准；反馈记录本身不会改变当前会话路径。

## Non-goals

- 不建立反馈状态机、数据库、评分系统或强制 post-task 问卷。
- 不自动挖掘全部 transcript，不把反馈数量变成质量门禁。
- 不用反馈替代产品验收、测试退出码或 owner 的语义裁决。

## Validation

结构检查只确认 private reference 保留三类信号、可选来源指针和验收隔离约束；真实会话观察应验证有反馈时能记录、无反馈的普通 UI Slice 不会增加输出。验证结果作为诊断证据，不作为新的完成门。
