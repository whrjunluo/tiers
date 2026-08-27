# Final Fix Report: glossary fence handling, blocked-exit normalization, and Concept Brief shape checks

Date: 2026-08-27

## Scope

- Fixed the Markdown fence parser in `scripts/glossary-resolve.py` so fenced sections stay hidden unless a matching delimiter character closes with a run at least as long as the opener and with only trailing spaces.
- Normalized decoding and path-resolution failures into stable `BLOCKED` exits using existing public codes only:
  - `glossary-target-unavailable` / exit `4`
  - `glossary-input-invalid` / exit `5`
- Extended `tests/dev-workflow-concept.sh` with fixed-string shape checks for Concept Brief glossary source, definition, avoid, and mapping slots.
- Left unrelated dirty paths unchanged: `LICENSES/grill-me-MIT.txt`, `skills/grill-me/SKILL.md`, `skills/grilling/SKILL.md`, `tests/grilling.sh`, and pre-existing `.superpowers/` contents other than this report.

## Files changed

- `scripts/glossary-resolve.py`
- `tests/test_glossary_resolve.py`
- `tests/dev-workflow-concept.sh`
- `.superpowers/sdd/final-fix-report.md`

## TDD evidence

### RED

Tests were added before implementation in `tests/test_glossary_resolve.py` and `tests/dev-workflow-concept.sh`.

Commands:

```bash
python3 tests/test_glossary_resolve.py
bash tests/dev-workflow-concept.sh
```

Observed RED:

```text
F..FF....F.
======================================================================
FAIL: test_discover_ignores_shorter_backticks_inside_longer_fence
AssertionError: 'HEADING: 2|Real Heading|9' not found in ... 'HEADING: 2|Fake Heading|5' ...

FAIL: test_invalid_utf8_blocks_as_input_invalid
AssertionError: 1 != 5

FAIL: test_load_ignores_indented_fake_heading_until_matching_long_fence_closes
AssertionError: 6 != 0 : BLOCKED glossary-section-missing: Real Heading: found 0 exact headings

FAIL: test_symlink_loop_blocks_as_target_unavailable
AssertionError: 1 != 4
```

Notes:

- The fence test exposed the target bug directly: a shorter triple-backtick line inside a four-backtick fence caused the fake heading to leak into discovery output.
- The invalid UTF-8 and symlink-loop tests showed uncaught exceptions surfacing as process exit `1` instead of stable blocked exits.
- One RED case also exposed a test-design mistake: the requested heading was still inside the fence. The test was corrected to request the first heading after a valid close, preserving the intended coverage.
- `bash tests/dev-workflow-concept.sh` was already green before implementation because the new checks matched the existing Concept Brief template; it served as a structural guard, not proof of runtime behavior.

### GREEN

After the minimal implementation updates, focused regression commands were rerun:

```bash
python3 tests/test_glossary_resolve.py
bash tests/dev-workflow-concept.sh
```

Observed GREEN:

```text
...........
----------------------------------------------------------------------
Ran 11 tests in 0.542s

OK
```

```text
PASS dev-workflow private-reference structure and prohibited public surface
```

## Implementation details

### Fence handling

- Replaced the old fence detector that tracked only delimiter character.
- Added opener-state tracking for:
  - delimiter character
  - opener run length
- Accepted CommonMark-style fence indentation with `0-3` leading spaces.
- Treated a closing fence as valid only when:
  - the delimiter character matches the opener
  - the closing run length is at least the opener length
  - the suffix contains no non-space characters

This prevents shorter or info-string-like lines from closing a longer active fence and exposing fake headings or declarations.

### Blocked-exit normalization

- Added `_resolve_path(...)` to catch `OSError` and `RuntimeError` from `Path.resolve(...)` and map them to the appropriate existing blocked reason/code.
- Refactored `_read_lines(...)` to:
  - map invalid UTF-8 to `BLOCKED glossary-input-invalid` with exit `5`
  - keep unreadable glossary targets on `BLOCKED glossary-target-unavailable` with exit `4`
  - keep unreadable knowledge-entry files on `BLOCKED glossary-input-invalid` with exit `5`
- Applied contextual path resolution to:
  - repo/scope resolution
  - explicit entry resolution
  - declared glossary target resolution
  - load-source resolution

### Concept Brief structure checks

Added fixed-string checks proving `skills/dev-workflow/references/concept-brief.md` exposes:

- `source: <canonical glossary path + selected headings>`
- `definition:`
- `avoid:`
- `maps: <technical field> -> <domain concept>`

These checks validate template shape only.

## Required verification

Commands run after GREEN:

```bash
python3 tests/test_glossary_resolve.py
bash tests/dev-workflow-concept.sh
python3 tests/test_eval_catalog.py
wc -l skills/dev-workflow/SKILL.md
git diff --check
```

Observed results:

- `python3 tests/test_glossary_resolve.py` -> `Ran 11 tests ... OK`
- `bash tests/dev-workflow-concept.sh` -> `PASS dev-workflow private-reference structure and prohibited public surface`
- `python3 tests/test_eval_catalog.py` -> `Ran 4 tests ... OK`
- `wc -l skills/dev-workflow/SKILL.md` -> `184 skills/dev-workflow/SKILL.md`
- `git diff --check` -> exit `0`

Out of scope / not claimed:

- Full suite pass is not claimed.
- Known baseline `tests/workflow-state.sh` assertion remains out of scope, per brief.

## Commit scope

The intended commit scope is limited to:

- `scripts/glossary-resolve.py`
- `tests/test_glossary_resolve.py`
- `tests/dev-workflow-concept.sh`
- `.superpowers/sdd/final-fix-report.md`

## Concerns

- No functional concern from the required checks.
- The symlink-loop regression test is guarded with `skipUnless(hasattr(pathlib.Path, "symlink_to"))`; it ran on this platform.

## Second wave correction (2026-08-27)

### Scope

- Tightened fence recognition so openers must be homogeneous runs of backticks or tildes.
- Corrected contextual `UnicodeDecodeError` mapping in `_read_lines(...)` so callers keep their own blocked reason and exit code.
- Guarded `Path(declared).expanduser()` failures and map them to `BLOCKED glossary-target-unavailable` with exit `4`.
- Kept changes limited to:
  - `scripts/glossary-resolve.py`
  - `tests/test_glossary_resolve.py`
  - `.superpowers/sdd/final-fix-report.md`

### RED

Tests were added first for:

- mixed delimiter info strings: `````~~~`` and `~~~```` should open fences, not mixed-length markers
- invalid UTF-8 in an explicit knowledge entry -> `glossary-input-invalid` / `5`
- invalid UTF-8 in a declared glossary target or `load --source` -> `glossary-target-unavailable` / `4`
- unresolvable `~user` expansion -> `glossary-target-unavailable` / `4`

Initial RED command:

```bash
python3 tests/test_glossary_resolve.py
```

Observed RED:

```text
.FF...F........F
======================================================================
FAIL: test_discover_treats_mixed_backtick_tilde_run_as_backtick_info_string
AssertionError: 'HEADING: 2|Real Heading|6' not found ...

FAIL: test_discover_treats_mixed_tilde_backtick_run_as_tilde_info_string
AssertionError: 'HEADING: 2|Real Heading|6' not found ...

FAIL: test_invalid_utf8_in_declared_target_blocks_as_target_unavailable
AssertionError: 5 != 4

FAIL: test_unresolvable_expanduser_blocks_as_target_unavailable
AssertionError: 1 != 4
```

Notes:

- The mixed-fence failures showed the resolver treated mixed runs like `````~~~`` / `~~~```` as longer markers and never exposed the post-fence heading.
- The declared-target UTF-8 failure showed `_read_lines(...)` still hard-coded `input-invalid/5`.
- The `expanduser()` failure surfaced as uncaught process exit `1`.
- One test harness issue was corrected during RED: mocking `Path.expanduser` in the parent test process does not affect the subprocess running the resolver, so the final regression uses a real `~missing-user/...` path that deterministically raises `RuntimeError` on this platform.

### GREEN

Minimal implementation:

- `FENCE` now matches only homogeneous openers/closers: `` ` {3,} `` or `~{3,}`.
- `_read_lines(...)` now uses the supplied `reason`, `detail`, and `exit_code` for `UnicodeDecodeError`.
- `_expand_declared_path(...)` wraps `Path(declared).expanduser()` and converts `RuntimeError` into `glossary-target-unavailable/4`.

Focused GREEN command:

```bash
python3 tests/test_glossary_resolve.py
```

Observed focused GREEN:

```text
................
----------------------------------------------------------------------
Ran 16 tests in 0.504s

OK
```

### Required verification after GREEN

Commands:

```bash
python3 tests/test_glossary_resolve.py
bash tests/dev-workflow-concept.sh
python3 tests/test_eval_catalog.py
wc -l skills/dev-workflow/SKILL.md
git diff --check
```

Observed results:

- `python3 tests/test_glossary_resolve.py` -> `Ran 16 tests ... OK`
- `bash tests/dev-workflow-concept.sh` -> `PASS dev-workflow private-reference structure and prohibited public surface`
- `python3 tests/test_eval_catalog.py` -> `Ran 4 tests ... OK`
- `wc -l skills/dev-workflow/SKILL.md` -> `184 skills/dev-workflow/SKILL.md`
- `git diff --check` -> exit `0`

Out of scope / not claimed:

- Full suite pass is not claimed.
- `tests/workflow-state.sh` remains the known baseline out-of-scope failure.

### Concerns

- No additional functional concerns from the second-wave verification.
