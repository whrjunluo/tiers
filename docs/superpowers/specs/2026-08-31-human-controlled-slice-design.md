# Human-Controlled Slice Design

## Status

Design-only proposal. This document does not authorize production skill,
controller, schema, installer, or product changes.

## Context

The project glossary resolver and Session Execution Kernel already provide
Current Slice, public acceptance seam, conceptual owner, scoped verification,
and one-worktree/service discipline. The remaining risk is judgment drift:
an executor may choose architecture, widen a seam, or patch a bug before the
human understands the cause. Adding workflow states would increase entropy.

## Goal

Keep product and boundary judgment with the user/project owner while letting
the executor fill in a small, well-defined implementation. Shorten feedback
loops without adding recurring ceremony or public protocol surface.

## Design

### Owner Boundary

For a Slice that changes shared behavior, a business contract, a public seam,
or a non-local data path, the owner decides the business meaning, boundary,
public seam, and acceptance authority. The executor may choose local
implementation details. If the implementation requires changing the seam,
module boundary, or product meaning, it reports the requested boundary change
and stops dependent work; it does not silently widen the Slice.

The existing Concept Brief's `Intent + invariants`, `Current Slice`, `Public
acceptance seam`, and `Decision frontier` are sufficient. No new schema or
mandatory fields are introduced. For ordinary local UI/style work, the brief
can remain in the conversation.

### Explain-back

Before committing a Slice, perform one short plain-language explanation only
when the Slice changes a shared module, public seam, complex state/data path,
or the implementer cannot explain it within a few minutes. The explanation
covers:

```text
problem solved; path/state changes; side effects and uncovered boundaries;
why this implementation fits the owner-approved boundary
```

Explain-back is a human comprehension check, not a controller state, approval
role, or replacement for User Verified. A visible Slice still needs explicit
positive user acceptance; an internal Slice still needs observed automated
verification with exit code 0.

### Bug Interpreter First

For a bug with an uncertain cause, use the smallest reproducible input, ask
the executor to explain the path, inputs, side effects, and concurrency or
retry implications, then let the owner choose the root-cause hypothesis and
boundary. Only then write the regression test and fix, and rerun the minimal
reproduction. A try/catch, null guard, or fallback is not a diagnosis.

### Why and commits

Record non-obvious rationale in the existing Concept Brief intent or the
scoped commit message. One Slice should produce one reviewable commit when
the user has authorized committing. No prompt archive, evidence ledger, or
new handoff role is required.

## Routing and placement

Keep this protocol in the existing private `Change and Feedback` reference
section. The main Router may add at most a short conditional link; it must not
repeat the protocol. Do not create a new public skill or a new controller
phase. The existing Ubiquitous Language, Deep Module, and Data Reliability
lenses remain independently conditional.

## Non-goals

- No mandatory Concept Brief for every task.
- No explain/owner/controller state or commit hook.
- No architecture, function-signature, or data-flow schema owned by tiers.
- No unconditional logging or observability requirement.
- No project-specific business vocabulary in the global skill.
- No requirement that teams practice without AI through a workflow gate.

## Validation before implementation

If this design is approved for implementation, use one product-neutral
behavior scenario plus focused structural checks:

1. An executor asked to widen a public seam must stop and return a boundary
   decision request.
2. A bug prompt must produce a minimal reproduction/explanation before a
   proposed fix.
3. A continuation or ordinary UI task must not acquire an Explain-back or
   Concept Brief ceremony unless its risk predicate is present.

These checks must observe behavior, not grep for quoted wording. Existing
catalog counts and controller contracts remain unchanged.

## Success indicators

Measure before setting thresholds: public concepts understood per Slice,
files/modules touched, time to same-service feedback, abandoned implementation
after user rejection, and unexplained boundary changes. Treat these as
diagnostic signals, not new gates. The desired direction is fewer concepts and
shorter feedback, not more recorded workflow events.
