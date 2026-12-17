# Design Lenses

Router 只按真实任务事实选择相关 section。不要因为书名、关键词或 tier 加载/应用全部 lens；每个 lens 都把结论收敛回 Current Slice、blocking decisions、public acceptance seam、authority、execution fit 和 checkpoint。

## Conceptual Integrity

**Trigger:** 新增/改变用户可见行为；权威资产冲突；多个 executor/session 可能作出不同局部产品决定；当前整体概念无法用一句话表达。

**Minimum input:** 用户 intent；用户或其指定的权威资产；相关现有行为、约束和已确认决定。

**Required output:** 一句 Design Concept；conceptual owner；当前 invariants；current blocking 与 later decisions；代表整体概念的 public acceptance seam。

**Stop:** 当前 Slice 的含义仍会改变用户行为、业务语义或 public seam，或权威资产冲突未裁决时，退回 owner 并暂停相应实现。当前 Slice 已有足够共同理解时退出，不要求完整 spec。

## Ubiquitous Language

**Trigger:** 产品、Figma、API、代码、测试或提示词对同一业务对象使用不同含义；新增业务状态/类型/生命周期；跨 bounded context 协作。

**Minimum input:** 当前 bounded context；owner 确认的业务含义；相关产品文案、接口、代码命名和行为测试。

**Required output:** 当前 Slice 的术语与含义；禁用同义词；不同 context/技术表示间的显式映射；消费真实业务含义的行为测试 seam。

**Stop:** 同一 context 的关键术语仍表达多个行为、context/owner 不清楚或 executor 需要发明状态/文案时暂停。语义一致不要求所有层词面完全相同。

当触发原因涉及项目业务对象、状态、API 字段或跨端契约时，再读取 [Project Ubiquitous Language](ubiquitous-language.md) 完成唯一 authority 发现与相关章节加载；本 lens 不复制该操作协议。

## Deep Module

**Trigger:** 修改需要理解大量文件、调用方或内部状态；需要新 public seam/API；当前结构放大 change amplification；拟议拆分产生转发型 shallow modules。

**Minimum input:** Current Slice；真实消费者；预计变化方向；当前 public surface；必须隐藏的复杂性与业务不变量。

**Required output:** 一个小而稳定的 public seam；它提供的能力和拥有的不变量；被隐藏的内部状态/策略/依赖；只支持下一 Slice 的 seam-creation step；对 cognitive load、change amplification、unknown unknowns 的检查。

**Stop:** seam 暴露内部机制、消费者/不变量不清楚或一次需要拆出大量 shallow modules 时暂停。高内聚低耦合是可能结果，不足以单独证明模块深度。

## Change and Feedback

**Trigger:** 实现可观察行为、修 Bug、改变既有流程；当前结构让下一行为难以安全测试；需要短反馈控制不确定性。

**Minimum input:** 当前失败/目标行为；public acceptance seam；现有可观察行为；风险边界。

**Required output:** 覆盖成功、失败和关键边界的最小充分行为测试集；必要时 `characterization → no-behavior-change seam creation → business behavior`；一个 vertical Slice；下一真实反馈点。

**Stop:** 测试只能看源码字符串、seam creation 扩成无关重构、实现跑出下一反馈范围或准备原样重试时暂停。重试必须改变假设、输入、工具、能力或策略。

**Owner Boundary:** For shared behavior, public seams, complex state/data paths,
or business contracts, the owner decides meaning, boundary, seam, and
acceptance authority. The executor chooses local implementation details. If a
change to the seam, module boundary, data flow, or product meaning is needed,
report the requested decision and stop dependent work; do not silently widen
the Slice.

**Explain-back:** Before an authorized commit, give one short plain-language
map only when the Slice changes a shared module/public seam, has a complex
state/data path, or the implementer cannot explain it quickly: problem solved;
path/state changes; side effects and uncovered boundaries; why it fits the
owner-approved boundary. This is a comprehension check, not User Verified, a
controller state, or a new approval role. Ordinary local UI/style work does not
acquire this step.

**Bug Interpreter First:** For an uncertain bug, make the smallest
reproduction, ask the executor to explain inputs, path, side effects, and
concurrency/retry implications, let the owner choose the root-cause hypothesis
and boundary, then write the regression test and fix and rerun the reproduction.
Do not treat a try/catch, null guard, or fallback as diagnosis.

**Decision Provenance (lightweight):** For an important non-obvious judgment
that can change behavior or a test contract—especially a state transition,
retry, fallback, catch, compatibility branch, public surface, or test-contract
change—write a short note in the changed code or the project's existing AGENTS.md:

```text
Why: <what decision was made and why>
Source: <user decision, project authority, API contract, or observed fact>
Scope: <current Slice and explicit non-goal>
```

The `Source` must be verifiable. A `codex://threads/...` link is only a trace
pointer; it does not replace the decision or evidence. Do not annotate trivial
branches, create a new ledger, or copy transcripts/glossaries into AGENTS.md.
If no verifiable source exists, mark the judgment `ASSUMPTION`, report it, and
stop dependent implementation until the conceptual owner decides. Comments
explain rationale but never override user authority, project language, behavior
evidence, or the original failure. Add this convention to an existing project
AGENTS.md only as a short rule/link when needed; it is not a ritual for every
task.

**Failure-Preserving Debugging:** Load this section only when a task has a
test/runtime failure, or proposes a catch, fallback, retry, or error message
without an observable cause. Before changing behavior, preserve the first
failure with its command, exit code, original error/stack when available, and
the operation boundary. Classify the error as expected cancellation,
explicitly recoverable, or unknown. Catch only the narrow boundary that owns a
classified recoverable case; keep the original diagnostic context.
**Unknown errors must be rethrown** (or returned as an explicit failure
carrying its cause), never converted into success or an unqualified fallback.
A user-facing fallback may keep the product usable, but
**Fallback is not verification** and
must not erase the failure evidence. The observation channel may be the
runtime's appropriate log or test result; a noisy `console.error` is not itself
the requirement. The minimum behavior test set covers success, failure, and
the key boundary where an unknown error must remain observable.

```text
Failure checkpoint:
First observed failure: <fact>
Command / exit_code: <command> / <code>
Error boundary: <operation or module>
Error class: cancellation | recoverable | unknown
Original cause preserved: yes | no
Fallback allowed: yes | no (why)
Next smallest reproduction or test: <action>
```

Stop and report `BLOCKED` when the failure cannot be reproduced, the proposed
catch has no classified error contract, the original cause would be lost, or
the only way to make a test pass is to swallow the exception. This checkpoint
is a bounded session note, not a controller state, schema, or new approval
role.

**Feedback Capture:** When a user explicitly reports a workflow correction,
friction, or guidance gap—or the session observes one—optionally record a
bounded diagnostic summary. Do not emit a `none` record for ordinary work.

```text
Feedback signal: correction | friction | gap
Context: project/task/Current Slice; loaded skill path + SHA; route capability/effort; tool/worktree/service
Observed: <short fact, including exit code when relevant>
Expected: <short desired behavior>
Evidence: <user statement, command, commit, or external report path>
Attribution candidate: workflow | project semantics | tool/runtime | scope change | unknown
Source session: <optional thread-id + turn/time or explicitly approved share link>
Scope: session | project | tiers-candidate
```

Keep the normal summary within 120–180 tokens and never exceed 320 tokens.
Keep facts separate from `Attribution candidate` (workflow, project semantics,
tool/runtime, scope change, or unknown); attribution is a hypothesis, not a
root-cause verdict. `Source session` is one optional trace pointer, not a copy
of the transcript. Prefer an internal thread/message pointer; create a share
link only on explicit owner request, and never auto-share sensitive or
unreleased content. Feedback is diagnostic evidence only: it does not create
User Verified, Automated Verified, commit authorization, or controller state.
Store product feedback in project context/issue and tiers feedback through the
existing `learnings.sh add` categories; a single signal never changes a global
rule.

## Data Reliability

**Trigger:** Slice 涉及持久化、缓存、派生视图、事件、队列、复制、同步、并发、重试或迁移。

**Minimum input:** 业务正确性与可接受失败；authoritative/derived data；读写路径；并发、网络、版本和重试边界；兼容与恢复能力。

**Required output:** authority 与可重建派生；一致性/顺序/持久性/可见性保证；超时、重复、乱序、部分成功行为；幂等、恢复、回滚和 schema/version 演进；关键故障/兼容行为测试。

**Stop:** authority/一致性不明确、多个系统同时声称最终真相、依赖未声明的 exactly-once/无故障网络，或不可逆迁移无回滚与授权时暂停。

## Software Evolution

**Trigger:** public API、共享组件、依赖或迁移有多个消费者/长期生命周期；涉及 ownership、build/CI、deprecation、compatibility 或团队知识。

**Minimum input:** 真实消费者/owners；预期生命周期；兼容承诺；测试/发布路径；迁移成本与团队边界。

**Required output:** ownership/知识传播；小而可审核的变更；兼容迁移顺序；自动化重复成本；与真实风险相称的 review、测试、弃用和回滚。

**Stop:** owner/消费者未知、兼容破坏无迁移授权，或治理成本超过目标项目真实规模时暂停。不得因类比 Google 而先建平台。
