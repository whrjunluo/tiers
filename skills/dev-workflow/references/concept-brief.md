# Concept Brief

只在产品含义需要跨执行者或跨 session 保持时使用；短任务可留在对话中。它不是 spec、plan 或证据账本。

```text
Concept / Owner:
Intent + invariants:
Ubiquitous language:
  source: <canonical glossary path + selected headings>
  terms:
    - term:
      definition:
      avoid:
      maps: <technical field> -> <domain concept>
Current Slice:
Public acceptance seam:
  authority: User Verified | Automated Verified
  observe at: 页面、API、测试或其他 public seam
Decision frontier:
  current Slice:
  later Slices:
```

- 用户可见 UI、文案、产品状态或流程使用 `User Verified`；不要求固定口令，但必须有语义明确的正向接受，沉默或模糊继续都不算确认。
- acceptance 与 continuation 分开判断：`继续调整下一个细节` 只授权继续工作，上一项仍未 `User Verified`；`这个效果可以，继续下一个` 同时明确接受上一项并授权继续。继续工作不得反向补写上一项已验收。
- 纯内部且能由自动化完整验收的 Slice 使用 `Automated Verified`；验收命令必须在当前执行中观察到 `exit_code: 0`。
- 已获提交授权时，当前 session 可在对应 authority 满足后提交，无需新增交接角色。
- conceptual owner 通常是用户及用户明确指定的权威项目资产；Figma 可拥有视觉/交互细节，但不自动拥有未声明的业务语义，代码现状也不自动等于目标定义。
- tiers、Router、executor 和 reviewer 不得自行补全或重开产品语义；权威资产冲突且会改变当前 Slice 时，退回 owner 并暂停相应实现。
- `Decision frontier.current Slice` 只记录会改变当前 Slice 用户行为、业务语义或 public seam 的阻塞决定；`later Slices` 可以保留，但当前实现不得提前决定。
- 只有 Current Slice 依赖领域语义时才携带 `Ubiquitous language`；按 [Project Ubiquitous Language](ubiquitous-language.md) 解析唯一项目 glossary，并只写入当前 Slice 需要的定义、禁用表达和技术映射。声明缺失、多份 authority 或含义冲突时停止依赖该语义的实现，不从代码现状补全。
