#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"

GRILL_ME="$HERE/skills/grill-me/SKILL.md"
GRILLING="$HERE/skills/grilling/SKILL.md"

[ -f "$GRILL_ME" ] || { echo "FAIL: grill-me compatibility skill missing"; exit 1; }
[ -f "$GRILLING" ] || { echo "FAIL: grilling implementation skill missing"; exit 1; }

grep -q '^disable-model-invocation: true$' "$GRILL_ME" || { echo "FAIL: grill-me must remain explicit-only"; exit 1; }
grep -q 'Run a `/grilling` session\.' "$GRILL_ME" || { echo "FAIL: grill-me must delegate to grilling"; exit 1; }
grep -q '^name: grilling$' "$GRILLING" || { echo "FAIL: grilling frontmatter name missing"; exit 1; }
grep -q 'Map this as a \*\*design tree\*\*' "$GRILLING" || { echo "FAIL: grilling must map decisions as a design tree"; exit 1; }
grep -q 'Ask the whole frontier in one round' "$GRILLING" || { echo "FAIL: grilling must ask the settled frontier per round"; exit 1; }
grep -q 'dispatch a sub-agent to find it' "$GRILLING" || { echo "FAIL: grilling must delegate environment fact finding"; exit 1; }
grep -q 'The _decisions_ are the user' "$GRILLING" || { echo "FAIL: grilling must leave decisions to the user"; exit 1; }
grep -q 'Do not act on it until the user confirms' "$GRILLING" || { echo "FAIL: grilling must not implement before confirmation"; exit 1; }
grep -q 'skills/productivity/grilling' "$HERE/LICENSES/grill-me-MIT.txt" || { echo "FAIL: vendored license must cover grilling"; exit 1; }

python3 - "$GRILL_ME" "$GRILLING" <<'PY'
import difflib
import re
import sys
from pathlib import Path

expected = {
    "grill-me": """---
name: grill-me
description: A relentless interview to sharpen a plan or design.
disable-model-invocation: true
---

Run a `/grilling` session.
""",
    "grilling": """---
name: grilling
description: Grill the user relentlessly about a plan, decision, or idea. Use when the user wants to stress-test their thinking, or uses any 'grill' trigger phrases.
---

Interview the user relentlessly until you reach a shared understanding. Map this as a **design tree**: every decision branches into the decisions that hang off it.

Work the tree in **rounds**. The **frontier** is every decision whose prerequisites are already settled — the questions you can ask _now_ without guessing at answers you haven't heard yet. Ask the whole frontier in one round: number each question and give your recommended answer. Then wait for the user's answers before the next round.

Each question should be formatted like so:

```
❓ **Q1** - **<question title>**: <question body, might be multiple paragraphs, including multiple choices>

➡️ <your recommended answer>
```

Each round the user answers reshapes the tree — settled decisions push the frontier outward and unblock questions that depended on them. Recompute the frontier and ask the next round. A question whose answer depends on another question still open in this round belongs to a _later_ round, not this one.

Finding _facts_ is your job, never the user's. When a frontier question needs a fact from the environment (filesystem, tools, etc.), dispatch a sub-agent to find it — don't ask the user for anything you could look up yourself. Don't block on it: a running exploration is an unsettled prerequisite, so only the questions downstream of it wait for the sub-agent to report — ask the rest of the frontier now. The _decisions_ are the user's — put each to them and wait.

The session is done when the frontier is empty: every branch of the design tree visited, nothing left silently assumed. Do not act on it until the user confirms you have reached a shared understanding.
""",
}

for name, path_arg in zip(("grill-me", "grilling"), sys.argv[1:]):
    actual = Path(path_arg).read_text(encoding="utf-8")
    actual = re.sub(
        r"<!-- Vendored from mattpocock/skills@[^\n]+ -->\n\n",
        "",
        actual,
        count=1,
    )
    if actual != expected[name]:
        diff = "".join(
            difflib.unified_diff(
                expected[name].splitlines(keepends=True),
                actual.splitlines(keepends=True),
                fromfile=f"upstream/{name}",
                tofile=f"skills/{name}/SKILL.md",
            )
        )
        raise SystemExit(f"FAIL: {name} differs from vendored upstream text\n{diff}")
PY

echo "PASS tests/grilling.sh"
