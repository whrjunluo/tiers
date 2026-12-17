#!/usr/bin/env bash
# Exercise the extracted artifact, not the source controller. Every call is a new process.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
python3 "$root/scripts/build-skill.py"
sandbox=$(mktemp -d "$root/.standalone-test.XXXXXX")
trap 'rm -rf "$sandbox"' EXIT
cd "$sandbox"
install="$PWD/installed skill"; a="$PWD/project A"; b="$PWD/project B"
mkdir -p "$install" "$a" "$b" home tmp
unzip -q "$root/dist/dev-workflow.zip" -d "$install"
clean(){ env -i PATH="$PATH" HOME="$sandbox/home" TMPDIR="$sandbox/tmp" GIT_CONFIG_NOSYSTEM=1 "$@"; }
ws(){ local target=$1; shift; clean env CODEX_PLUGIN_ROOT="$sandbox/nonexistent" DEV_WORKFLOW_PLUGIN_ROOT="$install" bash "$install/scripts/workflow-state.sh" --repo "$target" "$@"; }
# The zip must be usable as-is. Validate limits against actual entries, not the manifest.
python3 - "$root/dist/dev-workflow.zip" <<'PYZIP'
from pathlib import Path
from zipfile import ZipFile
import sys
p = Path(sys.argv[1])
with ZipFile(p) as z:
    names = z.namelist()
    assert z.testzip() is None
    assert len(names) == len(set(names)) <= 200
    assert max(p.stat().st_size, sum(i.file_size for i in z.infolist())) <= 10 * 1024**2
    assert {'SKILL.md', 'LICENSE', 'LICENSES/grill-me-MIT.txt', 'LICENSES/collaborating-skills-MIT.txt'} <= set(names)
PYZIP
grep -q '^Built-in skills: ok' <<< "$(clean bash "$install/bin/doctor" --repo "$a")"
[[ $(ws "$a" check) == "✓ 无续行状态（未初始化）：$a/docs/superpowers/.workflow-state.yaml" ]]
grep -q '无活动任务' <<< "$(ws "$a" check --summary)"
for p in "$a" "$b"; do clean git -C "$p" init -q; ws "$p" init; done
ws "$a" start alpha L4; ws "$b" start beta L3
ws "$a" set next 'run checks'; ws "$a" suspend saved; ws "$a" resume saved
[[ $(ws "$b" get task) == beta && $(ws "$a" get next) == 'run checks' ]]
[[ $(ws "$a" check) == '✓ check 通过（phase=align）' ]]
summary=$(ws "$a" check --summary)
for term in alpha 'run checks' 当前任务 阻塞 下一步 责任 证据 用户 评审 验证; do grep -qF "$term" <<< "$summary"; done
[[ ! -e "$install/docs" ]]
for kv in 'context.target local' 'context.sources fixture' 'context.environment n/a' 'context.delivery local-only' 'requirements.external_review true' 'phase review'; do ws "$a" set ${kv}; done
d=docs/superpowers/.workflow-evidence; mkdir -p "$a/$d"
printf 'risk: none\n' > "$a/$d/risks"
record_test(){ local rc=0; "$1" || rc=$?; printf 'command: %s\nexit_code: %s\n' "$1" "$rc" > "$a/$d/tests"; }
record_test false
ws "$a" set evidence.tests "$d/tests"; ws "$a" set evidence.residual_risks "$d/risks"
fp=$(clean python3 "$install/scripts/external_agent.py" --fingerprint --cd "$a")
# Synthetic reviewer evidence; real controller validation and observed test exit codes.
cat > "$a/$d/review" <<EOF
{"runner":"tiers.external-agent/v1","success":true,"quorum":true,"artifact_sha256":"$fp","repository_fingerprint":"$fp","created_at":"$(date -u '+%FT%TZ')","successful_families":["google","xiaomi"],"reviewers":[{"agent":"gemini","family":"google","success":true,"timeout_seconds":90,"agent_messages":"PASS"},{"agent":"mimo","family":"xiaomi","success":true,"timeout_seconds":90,"agent_messages":"PASS"}]}
EOF
ws "$a" set evidence.external_review "$d/review"
if rejected=$(ws "$a" complete 2>&1); then echo 'unexpected completion' >&2; exit 1; fi
printf '%s\n' "$rejected"; grep -q 'evidence.tests 缺 exit_code: 0' <<< "$rejected"
[[ $(ws "$a" get phase) == review ]]
grep -q 'evidence.tests 缺 exit_code: 0' <<< "$(ws "$a" check --summary)"
record_test true
ws "$a" complete; [[ $(ws "$a" get phase) == done && $(ws "$b" get task) == beta ]]
echo 'PASS isolated standalone skill'
