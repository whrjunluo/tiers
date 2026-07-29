# 风险自适应外部评审 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `test-driven-development` task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Remove the implicit external-review completion gate while retaining strict validation when a user explicitly enables that gate.

**Architecture:** Keep `requirements.external_review` as the only controller switch that validates external evidence. Decouple it from `requirements.business`; business tasks retain real-environment, local business/request/codegraph evidence. Update the workflow and public documentation so the explicit switch is used only for user-requested release review.

**Tech Stack:** Bash controller and regression tests; Markdown skill and README documentation.

## Global Constraints

- Do not change the external runner, provider health policy, quorum format, or platform fallback contract.
- Do not weaken required local evidence for `requirements.business=true`.
- Do not represent the built-in checklist as external quorum.
- Preserve strict external evidence validation whenever `requirements.external_review=true`.

---

### Task 1: Decouple the controller completion gate

**Files:**
- Modify: `tests/workflow-state.sh`
- Modify: `scripts/workflow-state.sh`

**Interfaces:**
- Consumes: state fields `requirements.business` and `requirements.external_review`.
- Produces: `complete` accepts a business task with valid local evidence and `external_review=false`; it still rejects invalid or absent external evidence when the field is explicitly `true`.

- [ ] **Step 1: Write failing controller regressions**

Add a completed-business fixture that sets `requirements.business=true`, `requirements.external_review=false`, `context.environment=real`, and valid tests/business/requests/codegraph evidence. Assert `complete` succeeds. Keep a second fixture with `external_review=true` and no review artifact; assert `complete` fails with the external-evidence error.

```bash
setf "$BUSINESS" requirements.business true
setf "$BUSINESS" requirements.external_review false
bash "$WS" --repo "$BUSINESS" complete >/dev/null || fail "business task without opted-in external review should complete"

setf "$EXPLICIT_REVIEW" requirements.external_review true
if bash "$WS" --repo "$EXPLICIT_REVIEW" complete >/dev/null 2>"$SBOX/err"; then
  fail "explicit external review should still require evidence"
fi
grep -q '缺少 evidence.external_review' "$SBOX/err" || fail "missing explicit-review diagnostic"
```

- [ ] **Step 2: Run the focused test to verify RED**

Run: `bash tests/workflow-state.sh`

Expected: FAIL because `validate_completion` currently requires `requirements.external_review=true` whenever `business=true`.

- [ ] **Step 3: Make the minimal controller change**

In `validate_completion`, remove only the business-to-external-review assertion. Retain the existing independent `if [ "$external" = true ]; then validate_external_review ...` branch.

```bash
if [ "$business" = true ]; then
  expected=business-verify
  [ "$environment" = real ] || add_error "业务闭环只能在 context.environment=real 时完成"
  require_evidence_file evidence.business
  require_evidence_file evidence.requests
  require_evidence_file evidence.codegraph
fi
if [ "$external" = true ]; then
  validate_external_review "$mode"
fi
```

- [ ] **Step 4: Run focused tests to verify GREEN**

Run: `bash tests/workflow-state.sh`

Expected: PASS, including the new business-without-external case and existing explicit external-review checks.

- [ ] **Step 5: Commit**

```bash
git add scripts/workflow-state.sh tests/workflow-state.sh
git commit -m "fix: make external review opt-in"
```

### Task 2: Align workflow and user-facing policy

**Files:**
- Modify: `skills/dev-workflow/SKILL.md`
- Modify: `README.md`
- Modify: `skills/external-agent/SKILL.md`
- Test: `tests/workflow-state.sh`
- Test: `tests/external-agent.sh`

**Interfaces:**
- Consumes: controller behavior from Task 1 and the unchanged `external_agent.py --cross-review` command contract.
- Produces: instructions that make local review the default and external review an explicit, parallel, user-selected completion gate.

- [ ] **Step 1: Write failing policy-contract tests**

Extend existing grep-based contract checks to require language stating that business does not automatically imply `external_review=true`, small fixes and ordinary L2 default to local review, and explicit external review remains strict. Preserve existing tests asserting runner parallelism, `small-fix`, fallback, and termination evidence.

```bash
grep -q '不再自动.*external_review' "$SKILL" || fail "business/external decoupling policy missing"
grep -q '默认.*本地' "$SKILL" || fail "local-first review policy missing"
grep -q '显式.*external_review=true' "$SKILL" || fail "explicit external gate policy missing"
```

- [ ] **Step 2: Run focused tests to verify RED**

Run: `bash tests/external-agent.sh && bash tests/workflow-state.sh`

Expected: FAIL only on the new wording-contract assertions before documentation changes.

- [ ] **Step 3: Update policy documentation minimally**

In `skills/dev-workflow/SKILL.md`, change trigger rules so external review is opt-in after user request or acceptance of a risk recommendation; make the built-in checklist the default adversarial review. Remove statements that force `requirements.external_review=true` solely for business. In `README.md`, describe optional post-test parallel external review and preserved strictness once enabled. In `skills/external-agent/SKILL.md`, clarify that the runner is an explicit tool and does not create a workflow completion requirement.

- [ ] **Step 4: Run focused tests to verify GREEN**

Run: `bash tests/external-agent.sh && bash tests/workflow-state.sh`

Expected: PASS with runner behavior unchanged and new policy wording present.

- [ ] **Step 5: Commit**

```bash
git add skills/dev-workflow/SKILL.md skills/external-agent/SKILL.md README.md tests/workflow-state.sh tests/external-agent.sh
git commit -m "docs: make external review risk-adaptive"
```

### Task 3: Verify the release candidate

**Files:**
- No production changes.

- [ ] **Step 1: Run complete verification**

Run: `bash tests/all.sh && git diff --check`

Expected: all test suites PASS and no whitespace errors.

- [ ] **Step 2: Record completion evidence**

Save the command and exit code in `docs/superpowers/.workflow-evidence/external-review-policy-tests.txt`; set it as `evidence.tests`. Save remaining risk as: external review is now intentionally optional unless a user enables it.

- [ ] **Step 3: Perform local adversarial review**

Check that no controller path automatically sets `requirements.external_review=true`, that `business=true` retains its local evidence checks, and that explicit external review still calls `validate_external_review`.

- [ ] **Step 4: Complete the controller task**

Set phase `review`, attach evidence, run `workflow-state.sh complete`, and report the exact policy change and test results.
