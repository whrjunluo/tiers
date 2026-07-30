# 适应式 AI 工作流 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `test-driven-development` for controller behavior changes. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the fixed brainstorm/spec/plan/TDD pipeline with an adaptive align/execute path while retaining old-state compatibility and evidence-based completion.

**Architecture:** Add `align` and `execute` as first-class controller phases. Make single-session execution the implicit default regardless of tier or plan presence; require a plan hash only for explicit multi-agent execution. Update the workflow skill and README so brainstorming, grilling, planning, and TDD are selected by ambiguity and risk instead of tier alone.

**Tech Stack:** Bash controller and integration tests; Markdown skill and README contracts.

## Global Constraints

- Preserve understanding scope/hash validation and completion seals.
- Preserve business, fidelity, external-review, Goal confirmation, suspend/resume, and destructive-action authorization gates.
- Preserve compatibility with existing `brainstorm`, `grill`, `spec`, `plan`, and `tdd` states.
- Do not remove the brainstorming, grilling, grill-me, or test-driven-development skills.
- Explicit user instructions override automatic routing.

---

### Task 1: Add adaptive controller phases

**Files:**
- Modify: `tests/workflow-state.sh`
- Modify: `scripts/workflow-state.sh`

**Interfaces:**
- Consumes: `start <task> <level>`, `set phase <phase>`, existing understanding gate.
- Produces: new tasks start in `align`; `execute` is a gated execution phase; legacy phases remain legal.

- [ ] **Step 1: Write failing phase tests**

Change start assertions from `brainstorm` to `align`. Add a clear L2 fixture with valid impact evidence, no spec and no plan; assert it can enter `execute`. Add legacy fixtures asserting `brainstorm`, `grill`, and `tdd` still pass schema/check. L1-without-plan is isolated in Task 2 because it changes the execution-choice policy rather than phase validity.

```bash
ADAPTIVE_L2="$(new_repo adaptive-l2)"
setf "$ADAPTIVE_L2" task clear-iteration
setf "$ADAPTIVE_L2" level L2
setf "$ADAPTIVE_L2" context.target src/clear-iteration
setf "$ADAPTIVE_L2" context.sources user-description-and-repo
adaptive_evidence="$(evidence "$ADAPTIVE_L2" impact.txt $'result: PASS\nkind: impact\naffected: one existing consumer\ntests: focused contract verification')"
bash "$WS" --repo "$ADAPTIVE_L2" understand "$adaptive_evidence" >/dev/null
setf "$ADAPTIVE_L2" phase execute
[ "$(getf "$ADAPTIVE_L2" execution.mode)" = single ] || fail "clear L2 should default single"
```

- [ ] **Step 2: Run the controller suite to verify RED**

Run: `bash tests/workflow-state.sh`

Expected: FAIL because `align` and `execute` are not valid phases and start still writes `brainstorm`.

- [ ] **Step 3: Implement the phase model**

Update the phase constants, execution-phase predicate, fresh-state initializer, and start output.

```bash
VALID_PHASES="align brainstorm grill spec plan execute tdd review business-verify fidelity-verify done"

is_execution_phase(){
  case "$1" in
    execute|tdd|review|business-verify|fidelity-verify) return 0 ;;
    *) return 1 ;;
  esac
}

write_field phase align
```

- [ ] **Step 4: Run the controller suite to verify the phase behavior is GREEN**

Run: `bash tests/workflow-state.sh`

Expected: PASS, including new `align/execute` behavior and legacy phase compatibility.

- [ ] **Step 5: Commit**

```bash
git add scripts/workflow-state.sh tests/workflow-state.sh
git commit -m "feat: add adaptive workflow phases"
```

### Task 2: Make planning and execution choice optional

**Files:**
- Modify: `tests/workflow-state.sh`
- Modify: `scripts/workflow-state.sh`

**Interfaces:**
- Consumes: `execution.mode`, `execution.choice_status`, optional `artifacts.plan`, `choose-execution multi-agent`.
- Produces: implicit single works for every tier with or without a plan; explicit multi-agent still requires and binds a plan.

- [ ] **Step 1: Write failing execution-choice tests**

Replace the test that rejects a planned-but-undecided task. Add an unplanned L1 task and assert it can enter `execute`. Assert a planned L1 task can also enter `execute` with `mode=single`, `choice_status=undecided`, and empty `plan_sha256`. Modify the plan and assert `check` still passes because implicit single does not bind the plan. Retain explicit multi-agent tests and move their execution phase from `tdd` to `execute`.

```bash
setf "$PLAN_GATE" artifacts.plan docs/superpowers/plan.md
setf "$PLAN_GATE" phase execute
[ "$(getf "$PLAN_GATE" execution.mode)" = single ] || fail "planned task should default single"
[ "$(getf "$PLAN_GATE" execution.choice_status)" = undecided ] || fail "implicit single should not fake a choice"
[ "$(getf "$PLAN_GATE" execution.plan_sha256)" = "" ] || fail "implicit single should not bind plan"
printf '%s\n' '# refinement' >> "$PLAN_GATE/docs/superpowers/plan.md"
bash "$WS" --repo "$PLAN_GATE" check >/dev/null || fail "implicit single should tolerate plan refinement"
```

- [ ] **Step 2: Run the controller suite to verify RED**

Run: `bash tests/workflow-state.sh`

Expected: FAIL with the current message requiring execution choice for every task that has a plan, or requiring a plan for L1.

- [ ] **Step 3: Relax only the implicit-single gate**

Refactor `validate_execution_choice_gate` so default single is valid for all tiers. Validate plan existence/hash only when `choice_status=selected`; require a selected, bound plan for `mode=multi-agent`.

```bash
if [ "$mode" = multi-agent ]; then
  is_empty_value "$plan_value" && { add_error "multi-agent 需要 artifacts.plan"; return; }
  [ "$choice" = selected ] || add_error "multi-agent 必须显式选择 execution mode"
fi

if [ "$choice" = undecided ]; then
  [ "$mode" = single ] || add_error "未选择 execution mode 时只能使用默认 single"
  return
fi
```

Keep existing file-safety and SHA-256 checks for selected modes.

- [ ] **Step 4: Run the controller suite to verify GREEN**

Run: `bash tests/workflow-state.sh`

Expected: implicit single, explicit single compatibility, multi-agent binding, fallback, plan reset, sealed state, and migration tests all pass.

- [ ] **Step 5: Commit**

```bash
git add scripts/workflow-state.sh tests/workflow-state.sh
git commit -m "feat: default workflow execution to single"
```

### Task 3: Replace fixed skill routing with adaptive routing

**Files:**
- Modify: `tests/workflow-state.sh`
- Modify: `skills/dev-workflow/SKILL.md`
- Modify: `README.md`

**Interfaces:**
- Consumes: `align/execute` controller behavior from Tasks 1–2.
- Produces: documented `ready/clarify/challenge` intent routing and risk-adaptive verification policy.

- [ ] **Step 1: Write failing documentation contracts**

Add contract assertions requiring the new routing terms and forbidding fixed-chain language.

```bash
grep -q 'ready.*clarify.*challenge' "$SKILL" || fail "adaptive intent routing missing"
grep -q '需求清晰.*直接.*execute' "$SKILL" || fail "clear-task fast path missing"
grep -q 'TDD.*按需\|按风险.*TDD' "$SKILL" || fail "adaptive verification policy missing"
grep -q 'tier.*验证深度' "$SKILL" || fail "tier responsibility missing"
if grep -q 'brainstorming.*必须.*grilling' "$SKILL"; then fail "fixed clarification chain remains"; fi
```

Add equivalent public-contract assertions for `README.md`.

- [ ] **Step 2: Run the controller/document suite to verify RED**

Run: `bash tests/workflow-state.sh`

Expected: FAIL because the current skill still mandates fixed brainstorming/grilling/spec/plan/TDD sequences.

- [ ] **Step 3: Rewrite the workflow routing sections**

Update the hard-gate summary, task startup, understanding, L0–L4 routes, execution choice, TDD guidance, and continuation examples. State explicitly:

```text
意图状态 = ready | clarify | challenge
ready → understand → execute
clarify → brainstorming/逐题澄清 → ready
challenge → grilling 未决风险 → ready/BLOCKED
```

Describe tier as risk/evidence depth. Explain that TDD is preferred for reproducible bugs and contracts, optional for configuration/docs/integration-only work, and mandatory when the user explicitly requests it.

- [ ] **Step 4: Update README**

Document the clear-task fast path, adaptive skills, implicit single execution, legacy phase compatibility, and verification-evidence semantics.

- [ ] **Step 5: Run focused tests to verify GREEN**

Run: `bash tests/workflow-state.sh`

Expected: PASS with both controller behavior and documentation contracts aligned.

- [ ] **Step 6: Commit**

```bash
git add skills/dev-workflow/SKILL.md README.md tests/workflow-state.sh
git commit -m "docs: make workflow routing AI-adaptive"
```

### Task 4: Verify compatibility and complete

**Files:**
- No new production files.

- [ ] **Step 1: Run task-scoped codegraph**

Run: `scripts/codegraph-judge.sh --repo "$PWD" --base 92bec0b assess`

Expected: report changed controller functions and any affected tests; use the result to recheck the L1 scope.

- [ ] **Step 2: Run the full suite**

Run: `bash tests/all.sh`

Expected: `ALL PASS`, including old-state migration, suspend/resume, business/fidelity/external-review gates, execution fallback, installers, and documentation contracts.

- [ ] **Step 3: Run local adversarial review**

Verify that clear L1 tasks can execute without spec/plan, ambiguous tasks still have optional clarification phases, explicit multi-agent still binds a plan, old states remain valid, and completion cannot bypass understanding or result evidence.

- [ ] **Step 4: Record evidence and complete the controller task**

Save the full-suite command and exit code in `docs/superpowers/.workflow-evidence/adaptive-ai-workflow-tests.txt`, codegraph output in `adaptive-ai-workflow-codegraph.txt`, and residual risk in `adaptive-ai-workflow-risks.txt`. Set phase `review`, attach evidence, and run the installed `workflow-state.sh complete`.
