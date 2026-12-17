#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"

[ ! -e "$HERE/../scripts/execution_manifest.py" ] || {
  echo "FAIL: execution manifest runtime must not exist" >&2
  exit 1
}
DEV_WORKFLOW_STATE_LOCK_ROOT="$(mktemp -d)"
export DEV_WORKFLOW_STATE_LOCK_ROOT
trap 'rm -rf "$DEV_WORKFLOW_STATE_LOCK_ROOT"' EXIT
echo "=== 全量测试 ==="
for t in standalone-skill lib dev-workflow-concept learnings workflow-state codegraph-judge external-agent doctor hook init grilling install-codex install-cursor install-trae update managed-install; do
  echo "--- $t ---"
  bash "$HERE/$t.sh"
done
echo "--- managed installer unit ---"
(cd "$HERE/.." && python3 -m unittest tests.test_managed_install -v)
echo "--- python hook unit ---"
python3 "$HERE/test_detect_judging_correction.py"
echo "--- evaluation schema unit ---"
python3 "$HERE/test_eval_schema.py"
echo "--- evaluation grader unit ---"
python3 "$HERE/test_eval_grade.py"
echo "--- evaluation runner unit ---"
python3 "$HERE/test_eval_runner.py"
echo "--- evaluation catalog unit ---"
python3 "$HERE/test_eval_catalog.py"
echo "--- evaluation Policy smoke comparison unit ---"
python3 "$HERE/test_eval_compare.py"
echo "--- project glossary resolver behavior ---"
python3 "$HERE/test_glossary_resolve.py"
echo "--- autonomous confirmation contract unit ---"
python3 "$HERE/test_confirmation_contract.py"
echo "--- platform review fallback contract unit ---"
(cd "$HERE/.." && python3 -m unittest tests.test_platform_review_contract -v)
echo "--- evaluation Codex provider unit ---"
python3 "$HERE/test_eval_codex_provider.py"
echo "--- Terra artifact contract unit ---"
python3 "$HERE/test_terra_contracts.py"
echo "--- Terra model routing unit ---"
python3 "$HERE/test_terra_routing.py"
echo "--- Terra scenario contract unit ---"
python3 "$HERE/test_terra_scenario.py"
echo "--- Terra metric aggregation unit ---"
python3 "$HERE/test_terra_metrics.py"
echo "--- Terra release comparison unit ---"
python3 "$HERE/test_terra_compare.py"
echo "=== 个人/工作区路径扫描 ==="
# 扫描发布文件里的本地泄露：① 绝对 home 路径（/Users/ /home/）；
# ② 非白名单的 ~/ 路径（只允许插件平台/数据目录和 managed CLI 的 ~/.local，挡住 ~/<工作区>/<项目> 这类泄露）。
# 字符类用 [A-Za-z0-9._-]，避免误伤 awk 的 `!~/regex/` 写法。
INC=(--include="*.sh" --include="*.md" --include="*.json" --include="*.py" --include="*.yml")
# 只扫会发布的文件：排除 .git、tests（含示例路径）、docs（内部设计稿，已 gitignore 不发布）
EXC=(--exclude-dir=.git --exclude-dir=tests --exclude-dir=docs --exclude-dir=node_modules --exclude-dir=.superpowers --exclude-dir=dist)
abs=$(grep -rnE '/(Users|home)/[A-Za-z0-9._-]+/' "$HERE/.." "${INC[@]}" "${EXC[@]}" 2>/dev/null || true)
tilde=$(grep -rnE '~/[A-Za-z0-9._-]' "$HERE/.." "${INC[@]}" "${EXC[@]}" 2>/dev/null | grep -vE '~/\.(claude|codex|cursor|trae-cn|traecli|agents|dev-workflow|local)' || true)
leaks=$(printf '%s\n%s\n' "$abs" "$tilde" | grep -v '^$' || true)
if [ -n "$leaks" ]; then
  echo "$leaks"
  echo "FAIL: 存在个人/工作区路径（仅允许 ~/.claude、~/.codex、~/.cursor、~/.trae-cn、~/.traecli、~/.agents、~/.dev-workflow、~/.local）"; exit 1
else
  echo "✓ 无个人/工作区路径"
fi
echo "ALL PASS"
