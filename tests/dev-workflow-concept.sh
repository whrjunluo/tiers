#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")/.." && pwd)"
SKILL="$HERE/skills/dev-workflow/SKILL.md"
BRIEF="$HERE/skills/dev-workflow/references/concept-brief.md"

fail() {
  echo "FAIL: $1" >&2
  exit 1
}

[ -f "$SKILL" ] || fail "dev-workflow skill missing"
[ -f "$BRIEF" ] || fail "private Concept Brief reference missing"

grep -qF 'references/concept-brief.md' "$SKILL" || \
  fail "dev-workflow must route conceptual alignment through the private Concept Brief reference"

for public_skill in pairing-workflow implementation-workflow milestone-review; do
  [ ! -e "$HERE/skills/$public_skill" ] || \
    fail "Phase 0B must not publish $public_skill as a public skill"
done

[ ! -e "$HERE/contracts/workflow" ] || \
  fail "Phase 0B must not add public workflow schemas"

if grep -qE 'completion\.workflow_version:[[:space:]]*3|route\.mode|user_verification' "$SKILL"; then
  fail "Phase 0B must not expose controller v3 fields"
fi

echo "PASS dev-workflow Concept Brief structure (behavior is covered by model eval fixtures)"
