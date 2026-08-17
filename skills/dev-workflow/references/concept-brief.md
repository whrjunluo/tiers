# Concept Brief

只在产品含义需要跨执行者或跨 session 保持时使用；短任务可留在对话中。它不是 spec、plan 或证据账本。

```text
Concept / Owner:
Intent + invariants:
Ubiquitous terms / Avoid:
Current Slice:
Public acceptance seam:
  authority: User Verified | Automated Verified
  observe at: 页面、API、测试或其他 public seam
Decision frontier:
  current Slice:
  later Slices:
```

- 用户可见 UI、文案、产品状态或流程使用 `User Verified`；必须由用户显式确认，沉默不算确认。
- 纯内部且能由自动化完整验收的 Slice 使用 `Automated Verified`；验收命令必须在当前执行中观察到 `exit_code: 0`。
- 已获提交授权时，当前 session 可在对应 authority 满足后提交，无需新增交接角色。
