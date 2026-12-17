#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
SKILL="$HERE/skills/dev-workflow/SKILL.md"
BRIEF="$HERE/skills/dev-workflow/references/concept-brief.md"
LENSES="$HERE/skills/dev-workflow/references/design-lenses.md"
LANGUAGE="$HERE/skills/dev-workflow/references/ubiquitous-language.md"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

[ -f "$SKILL" ] || fail "dev-workflow skill missing"
[ -f "$BRIEF" ] || fail "private Concept Brief reference missing"

grep -qF 'references/concept-brief.md' "$SKILL" || \
  fail "dev-workflow must route conceptual alignment through the private Concept Brief reference"

grep -qF 'source: <canonical glossary path + selected headings>' "$BRIEF" || \
  fail "Concept Brief must expose a glossary source slot"

grep -qF 'definition:' "$BRIEF" || \
  fail "Concept Brief must expose term definition slots"

grep -qF 'avoid:' "$BRIEF" || \
  fail "Concept Brief must expose avoid-language slots"

grep -qF 'maps: <technical field> -> <domain concept>' "$BRIEF" || \
  fail "Concept Brief must expose technical-to-domain mapping slots"

grep -qF 'Session Execution Kernel' "$SKILL" || \
  fail "dev-workflow must expose the minimal Session Execution Kernel"

[ -f "$LENSES" ] || fail "private design-lenses reference missing"
grep -qF 'Owner Boundary' "$LENSES" || \
  fail "Change and Feedback must state owner boundary"
grep -qF 'Explain-back' "$LENSES" || \
  fail "Change and Feedback must state conditional explain-back"
grep -qF 'Bug Interpreter First' "$LENSES" || \
  fail "Change and Feedback must state interpreter-first debugging"
grep -qF 'Failure-Preserving Debugging' "$LENSES" || \
  fail "Change and Feedback must route error handling through failure-preserving debugging"
grep -qF 'Unknown errors must be rethrown' "$LENSES" || \
  fail "Failure-preserving debugging must keep unknown errors observable"
grep -qF 'Fallback is not verification' "$LENSES" || \
  fail "Failure-preserving debugging must not treat fallback as test success"
grep -qF 'Failure checkpoint' "$LENSES" || \
  fail "Failure-preserving debugging must require an observable failure checkpoint"
grep -qF 'Feedback signal' "$LENSES" || \
  fail "Change and Feedback must define an optional feedback signal"
grep -qF 'correction | friction | gap' "$LENSES" || \
  fail "Feedback signal must expose correction/friction/gap kinds"
grep -qF 'Source session' "$LENSES" || \
  fail "Feedback signal must expose an optional source session pointer"
grep -qF 'Decision Provenance' "$LENSES" || \
  fail "Change and Feedback must define lightweight decision provenance"
for provenance_field in 'Why:' 'Source:' 'Scope:'; do
  grep -qF "$provenance_field" "$LENSES" || \
    fail "Decision provenance must record $provenance_field"
done
grep -qF 'ASSUMPTION' "$LENSES" || \
  fail "Unverifiable decisions must be marked as assumptions"
grep -qF 'existing AGENTS.md' "$LENSES" || \
  fail "Decision provenance must use the existing project AGENTS.md when available"
grep -qF 'references/design-lenses.md' "$SKILL" || \
  fail "Router must link the private design-lenses reference"
grep -qF '重要非显然判断' "$SKILL" || \
  fail "Router must route important non-obvious decisions to provenance notes"

[ -f "$LANGUAGE" ] || fail "private ubiquitous-language reference missing"
grep -qF 'references/ubiquitous-language.md' "$SKILL" || \
  fail "Router must conditionally route project glossary discovery"

for public_skill in \
  pairing-workflow implementation-workflow milestone-review \
  design-lenses concept-language-lens ubiquitous-language deep-module-lens change-feedback-lens \
  data-reliability-lens software-evolution-lens; do
  [ ! -e "$HERE/skills/$public_skill" ] || \
    fail "Session Execution Kernel must not publish $public_skill as a public skill"
done

[ ! -e "$HERE/contracts/workflow" ] || \
  fail "Phase 0B must not add public workflow schemas"

if grep -qE 'completion\.workflow_version:[[:space:]]*3|route\.mode|user_verification' "$SKILL"; then
  fail "Phase 0B must not expose controller v3 fields"
fi

echo "PASS dev-workflow private-reference structure and prohibited public surface"
