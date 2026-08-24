#!/usr/bin/env bash
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"
SBOX="$(mktemp -d)"
export HOME="$SBOX/home"
export CODEX_HOME="$HOME/.codex"
mkdir -p "$CODEX_HOME/skills/dev-workflow"
printf 'old skill\n' > "$CODEX_HOME/skills/dev-workflow/SKILL.md"

bash "$HERE/bin/install-codex" --codex-home "$CODEX_HOME" --yes >/dev/null

version="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "$HERE/.codex-plugin/plugin.json")"
[ "$version" = "0.13.2" ] || { echo "FAIL: expected release version 0.13.2, got $version"; exit 1; }
for installer in "$HERE/bin/install-codex" "$HERE/bin/install-cursor" "$HERE/bin/install-trae"; do
  if grep -q 'L1 完整 skill 链' "$installer"; then
    echo "FAIL: stale fixed-chain companion wording remains in $installer"
    exit 1
  fi
  grep -q 'superpowers（按需需求发现 / TDD / planning / review）' "$installer" || {
    echo "FAIL: adaptive companion wording missing in $installer"
    exit 1
  }
done

for skill in dev-workflow grill-me grilling external-agent; do
  [ ! -e "$CODEX_HOME/skills/$skill" ] && [ ! -L "$CODEX_HOME/skills/$skill" ] || {
    echo "FAIL: plugin skill must not also remain discoverable as user skill: $skill"
    exit 1
  }
done
[ -f "$HOME/.dev-workflow/LEARNINGS.md" ] || { echo "FAIL: LEARNINGS not initialized in unified data dir"; exit 1; }
[ -f "$CODEX_HOME/plugins/local-marketplace/.agents/plugins/marketplace.json" ] || { echo "FAIL: marketplace missing"; exit 1; }
grep -q '\[plugins."dev-workflow@local"\]' "$CODEX_HOME/config.toml" || { echo "FAIL: plugin config missing"; exit 1; }
grep -q 'enabled = true' "$CODEX_HOME/config.toml" || { echo "FAIL: plugin not enabled"; exit 1; }
ls "$CODEX_HOME/skills-backup"/dev-workflow.* >/dev/null || { echo "FAIL: old skill not backed up"; exit 1; }
[ -f "$CODEX_HOME/plugins/cache/local/dev-workflow/$version/skills/dev-workflow/SKILL.md" ] || { echo "FAIL: installed plugin snapshot missing"; exit 1; }
[ "$(shasum -a 256 "$CODEX_HOME/plugins/cache/local/dev-workflow/$version/skills/dev-workflow/SKILL.md" | awk '{print $1}')" = "$(shasum -a 256 "$HERE/skills/dev-workflow/SKILL.md" | awk '{print $1}')" ] || { echo "FAIL: installed plugin snapshot differs from source"; exit 1; }
[ "$(readlink "$CODEX_HOME/plugins/local-marketplace/plugins/dev-workflow")" = "$HERE" ] || { echo "FAIL: marketplace plugin should point at current checkout"; exit 1; }

plugin_list="$(codex plugin list --marketplace local --json)"
python3 - "$plugin_list" <<'PY'
import json
import sys

installed = json.loads(sys.argv[1])["installed"]
matches = [entry for entry in installed if entry["pluginId"] == "dev-workflow@local"]
if len(matches) != 1 or not matches[0]["installed"] or not matches[0]["enabled"]:
    raise SystemExit("FAIL: installer must register one installed, enabled dev-workflow@local plugin")
PY

echo "PASS tests/install-codex.sh"
