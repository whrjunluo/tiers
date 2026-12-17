#!/usr/bin/env bash
# 续行状态独占接口（学 Comet comet-state.sh）。SKILL.md 只调本脚本，禁手改 YAML。
# 用法: workflow-state.sh [--repo R] {init|start <task> <level>|suspend <key>|resume <key>|goal <objective>|continue-goal <objective>|choose-execution <single|multi-agent|reset> [reason]|understand <evidence>|confirm <json>|get <field>|set <field> <value>|check|complete}
set -euo pipefail
# 复用 lib.sh 的 dw_plugin_root（单一来源），避免与各脚本重复维护 env 优先级链
source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

REPO="$PWD"
if [ "${1:-}" = "--repo" ]; then REPO="$2"; shift 2; fi
STATE="$REPO/docs/superpowers/.workflow-state.yaml"
SUSPENDED_DIR="$REPO/docs/superpowers/.workflow-suspended"
SNAPSHOT_FORMAT="workflow-snapshot/v1"
STATE_LOCK_ROOT="${DEV_WORKFLOW_STATE_LOCK_ROOT:-${TMPDIR:-/tmp}/dev-workflow-state-${UID}}"
STATE_LOCK_ID="$(printf '%s' "$STATE" | cksum | awk '{print $1 "-" $2}')"
STATE_LOCK="$STATE_LOCK_ROOT/$STATE_LOCK_ID.lock"
STATE_LOCK_TIMEOUT_SECONDS=5

VALID_PHASES="align brainstorm grill spec plan execute tdd review business-verify fidelity-verify done"
VALID_LEVELS="L0 L1 L2 L3 L4"
VALID_BOOLEANS="true false"
VALID_ENVIRONMENTS="real mock n/a"
VALID_PROFILES="standard small-fix"
VALID_MODEL_POLICIES="off shadow canary balanced"
VALID_MODEL_OVERRIDES="auto fast strong"
VALID_CHOICE_STATUSES="undecided selected"
VALID_UNDERSTANDING_STATUSES="pending passed blocked not-required"
VALID_UNDERSTANDING_KINDS="architecture requirements impact root-cause"
VALID_CONFIRMATION_STATUSES="pending passed blocked"
VALID_FIELDS="task level phase updated next context.repo context.branch context.target context.sources context.environment context.delivery execution.profile execution.model_policy execution.model_override execution.choice_status execution.checkpoint execution.plan_sha256 execution.choice_reset_reason execution.fallback_reason requirements.business requirements.fidelity requirements.external_review artifacts.spec artifacts.plan evidence.tests evidence.business evidence.requests evidence.codegraph evidence.external_review evidence.fidelity evidence.residual_risks"
SNAPSHOT_TMP_YAML=""
SNAPSHOT_TMP_META=""
ACTIVE_TMP=""

die(){ echo "✗ $1" >&2; exit 1; }
in_list(){ printf '%s\n' $2 | grep -qxF "$1"; }
is_empty_value(){ [ -z "$1" ] || [ "$1" = '""' ] || [ "$1" = "''" ]; }

release_state_lock(){
  local owner=""
  [ -z "${SNAPSHOT_TMP_YAML:-}" ] || rm -f "$SNAPSHOT_TMP_YAML"
  [ -z "${SNAPSHOT_TMP_META:-}" ] || rm -f "$SNAPSHOT_TMP_META"
  [ -z "${ACTIVE_TMP:-}" ] || rm -f "$ACTIVE_TMP"
  [ -f "$STATE_LOCK/owner" ] && owner="$(awk 'NR==1{print;exit}' "$STATE_LOCK/owner" 2>/dev/null || true)"
  if [ "$owner" = "$$" ]; then
    rm -f "$STATE_LOCK/owner"
    rmdir "$STATE_LOCK" 2>/dev/null || true
  fi
}

acquire_state_lock(){
  local started owner
  mkdir -p "$(dirname "$STATE_LOCK")"
  started=$SECONDS
  while ! mkdir "$STATE_LOCK" 2>/dev/null; do
    owner=""
    [ -f "$STATE_LOCK/owner" ] && owner="$(awk 'NR==1{print;exit}' "$STATE_LOCK/owner" 2>/dev/null || true)"
    if [ -n "$owner" ] && ! kill -0 "$owner" 2>/dev/null; then
      rm -f "$STATE_LOCK/owner"
      rmdir "$STATE_LOCK" 2>/dev/null || true
      continue
    fi
    [ $((SECONDS - started)) -lt "$STATE_LOCK_TIMEOUT_SECONDS" ] || die "等待 workflow state lock 超时: $STATE_LOCK"
    sleep 0.05
  done
  printf '%s\n' "$$" > "$STATE_LOCK/owner"
  trap release_state_lock EXIT INT TERM
}

decode_yaml_scalar(){
  local value="$1" apostrophe="'"
  case "$value" in
    \'*\') value="${value#\'}"; value="${value%\'}"; value="${value//\'\'/$apostrophe}" ;;
    \"*\") value="${value#\"}"; value="${value%\"}" ;;
  esac
  printf '%s\n' "$value"
}

yget_file(){ # top-level or one-level section.key value extraction from an explicit file
  local file="$1" k="$2" raw
  case "$k" in
    *.*)
      local section="${k%%.*}" key="${k#*.}"
      raw="$(awk -v section="$section" -v key="$key" '
        $0==section":"{f=1;next}
        f&&$0!~/^[[:space:]]/{f=0}
        f&&$1==key":"{
          sub(/^[[:space:]]*[^:]+:[[:space:]]*/,"")
          if(substr($0,1,1)!=sprintf("%c",39)) sub(/[[:space:]]+#.*$/,"")
          print;exit
        }
      ' "$file")" ;;
    *) raw="$(awk -v k="$k" '
      $1==k":"{
        sub(/^[^:]+:[[:space:]]*/,"")
        if(substr($0,1,1)!=sprintf("%c",39)) sub(/[[:space:]]+#.*$/,"")
        print;exit
      }
    ' "$file")" ;;
  esac
  decode_yaml_scalar "$raw"
}

yget(){ yget_file "$STATE" "$1"; }

encode_yaml_scalar(){
  local field="$1" value="$2"
  case "$field" in
    level|phase|updated|requirements.*|context.environment|completion.*|execution.mode|execution.profile|execution.model_policy|execution.model_override|execution.choice_status|execution.continuation|understanding.status|confirmation.mode|confirmation.status)
      printf '%s\n' "$value"
      ;;
    *)
      value="${value//\'/\'\'}"
      printf "'%s'\n" "$value"
      ;;
  esac
}

write_field(){
  local field="$1" value="$2" encoded_value today tmp
  encoded_value="$(encode_yaml_scalar "$field" "$value")"
  today="$(date +%F)"
  tmp="$(mktemp)"
  if ! awk -v field="$field" -v value="$encoded_value" -v today="$today" '
    BEGIN {
      nested=(index(field,".")>0)
      if(nested){section=substr(field,1,index(field,".")-1); key=substr(field,index(field,".")+1)}
    }
    {
      line=$0
      if(nested && $0==section ":"){insection=1}
      else if(insection && $0!~/^[[:space:]]/){insection=0}

      if(nested && insection && $1==key ":"){
        line="  " key ": " value
        set_done=1
      } else if(!nested && $1==field ":"){
        line=field ": " value
        set_done=1
      }

      if($1=="updated:" && field!="updated"){line="updated: " today}
      print line
    }
    END {if(!set_done) exit 2}
  ' "$STATE" > "$tmp"; then
    rm -f "$tmp"
    die "状态模板缺少字段 $field"
  fi
  mv "$tmp" "$STATE"
}

append_template_section(){
  local section="$1"
  grep -q "^${section}:$" "$STATE" && return
  printf '\n' >> "$STATE"
  awk -v section="$section" '
    $0==section ":" {copy=1}
    copy {
      if(seen && $0!~/^[[:space:]]/) exit
      print
      seen=1
    }
  ' "$PLUGIN_ROOT/templates/workflow-state.yaml" >> "$STATE"
}

ensure_schema(){
  local sealed_at workflow_version
  sealed_at="$(yget completion.completed_at)"
  workflow_version="$(yget completion.workflow_version)"
  append_template_section context
  append_template_section execution
  append_template_section understanding
  append_template_section confirmation
  append_template_section requirements
  append_template_section artifacts
  append_template_section evidence
  append_template_section completion
  ensure_nested_field execution profile standard
  ensure_nested_field execution model_policy balanced
  ensure_nested_field execution model_override auto
  ensure_nested_field execution choice_status undecided
  ensure_nested_field execution plan_sha256 '""'
  ensure_nested_field execution choice_reset_reason '""'
  ensure_nested_field execution fallback_reason '""'
  ensure_nested_field understanding objective_sha256 '""'
  ensure_nested_field understanding reused_kind '""'
  ensure_nested_field understanding reused_evidence '""'
  ensure_nested_field understanding reused_evidence_sha256 '""'
  if is_empty_value "$sealed_at"; then
    if is_empty_value "$workflow_version"; then
      ensure_nested_field completion workflow_version 2
    elif [ "$workflow_version" != 2 ]; then
      write_field completion.workflow_version 2
    fi
  elif is_empty_value "$workflow_version"; then
    ensure_nested_field completion workflow_version 1
  fi
  ensure_nested_field completion requirements_sha256 '""'
  if [ "$(yget understanding.status)" = passed ] && is_empty_value "$(yget understanding.objective_sha256)" \
    && [ "$(yget understanding.scope_sha256)" = "$(scope_sha256)" ]; then
    write_field understanding.objective_sha256 "$(objective_sha256)"
  fi
}

ensure_nested_field(){
  local section="$1" key="$2" default_value="$3" tmp
  if awk -v section="$section" -v key="$key" '
    $0==section ":" {inside=1; next}
    inside && $0!~/^[[:space:]]/ {exit}
    inside && $1==key ":" {found=1; exit}
    END {exit(found ? 0 : 1)}
  ' "$STATE"; then
    return
  fi
  tmp="$(mktemp)"
  awk -v section="$section" -v key="$key" -v value="$default_value" '
    $0==section ":" {inside=1}
    inside && $0!~/^[[:space:]]/ && $0!=section ":" && !inserted {
      print "  " key ": " value
      inserted=1
      inside=0
    }
    {print}
    END {if(inside && !inserted) print "  " key ": " value}
  ' "$STATE" > "$tmp"
  mv "$tmp" "$STATE"
}

errors=""
add_error(){ errors="${errors}${errors:+; }$1"; }

require_value(){
  local field="$1" value
  value="$(yget "$field")"
  if is_empty_value "$value"; then
    add_error "缺少 $field"
  fi
}

evidence_path(){
  local value="$1"
  python3 - "$REPO" "$value" <<'PY'
from pathlib import Path
import sys

repo = Path(sys.argv[1]).resolve()
root = (repo / "docs/superpowers/.workflow-evidence").resolve()
candidate = (repo / sys.argv[2]).resolve()

def within(child, parent):
    return child == parent or parent in child.parents

if not within(root, repo) or candidate == root or not within(candidate, root):
    raise SystemExit(1)
print(candidate)
PY
}

artifact_path(){
  local value="$1"
  python3 - "$REPO" "$value" <<'PY'
from pathlib import Path
import sys

repo = Path(sys.argv[1]).resolve()
value = Path(sys.argv[2])
if value.is_absolute():
    raise SystemExit(1)
candidate = (repo / value).resolve()
if candidate == repo or repo not in candidate.parents:
    raise SystemExit(1)
print(candidate)
PY
}

valid_evidence_reference(){
  local value="$1"
  case "$value" in
    docs/superpowers/.workflow-evidence/*) ;;
    *) return 1 ;;
  esac
  case "/$value/" in
    *"/../"*|*"/./"*) return 1 ;;
  esac
  return 0
}

requirements_sha256(){
  {
    for field in requirements.business requirements.fidelity requirements.external_review; do
      printf '%s\0%s\0' "$field" "$(yget "$field")"
    done
  } | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'
}

scope_sha256(){
  {
    # Execution choice is an execution preference, not a change in what the
    # task means. Selecting single vs multi-agent must not invalidate the
    # already-passed requirements understanding scope.
    for field in task level context.target context.sources requirements.business requirements.fidelity requirements.external_review execution.objective_sha256 context.branch execution.base_revision; do
      printf '%s\0%s\0' "$field" "$(yget "$field")"
    done
  } | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'
}

objective_sha256(){
  {
    for field in task context.repo context.branch context.target execution.base_revision; do
      printf '%s\0%s\0' "$field" "$(yget "$field")"
    done
  } | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'
}

file_sha256(){
  python3 - "$1" <<'PY'
import hashlib, sys
with open(sys.argv[1], "rb") as handle:
    print(hashlib.sha256(handle.read()).hexdigest())
PY
}

text_sha256(){
  printf '%s' "$1" | python3 -c 'import hashlib,sys; print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest())'
}

canonical_repo_root(){
  local root
  root="$(git -C "$REPO" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$REPO")"
  (cd "$root" 2>/dev/null && pwd -P) || die "无法解析 repository 路径: $root"
}

repository_sha256(){ text_sha256 "$(canonical_repo_root)"; }
base_revision_sha256(){ text_sha256 "$(yget execution.base_revision)"; }

reset_execution_choice(){
  local fallback_reason="${1:-}"
  write_field execution.mode single
  write_field execution.plan_sha256 ""
  write_field execution.fallback_reason "$fallback_reason"
}

bind_execution_plan(){
  local plan_value plan_path
  plan_value="$(yget artifacts.plan)"
  plan_path="$(artifact_path "$plan_value")" || die "artifacts.plan 必须是 repository 内现存的 regular file"
  [ -f "$plan_path" ] && [ ! -L "$plan_path" ] || die "artifacts.plan 必须是 repository 内现存的 regular file"
  write_field execution.plan_sha256 "$(file_sha256 "$plan_path")"
}

validate_execution_choice_gate(){
  local mode choice plan_value plan_path current_plan_sha bound_plan_sha sealed_at
  sealed_at="$(yget completion.completed_at)"
  # Sealed states are historical records. They are not retroactively forced
  # through a newly introduced plan-time choice gate.
  if ! is_empty_value "$sealed_at"; then return 0; fi
  mode="$(yget execution.mode)"
  [ "$mode" != goal ] || return 0
  choice="$(yget execution.choice_status)"
  plan_value="$(yget artifacts.plan)"
  if [ "$choice" = undecided ]; then
    [ "$mode" = single ] || add_error "未选择 execution mode 时只能使用默认 single"
    is_empty_value "$(yget execution.plan_sha256)" || add_error "默认 single 不应绑定 plan hash"
    return
  fi
  [ "$choice" = selected ] || { add_error "execution.choice_status 非法: $choice"; return; }
  in_list "$mode" "single multi-agent" || { add_error "execution.mode 非法: $mode"; return; }
  bound_plan_sha="$(yget execution.plan_sha256)"
  if [ "$mode" = single ] && is_empty_value "$bound_plan_sha"; then
    return
  fi
  if is_empty_value "$plan_value"; then
    add_error "${mode} 的 plan 绑定要求存在 artifacts.plan"
    return
  fi
  if ! plan_path="$(artifact_path "$plan_value")" || [ ! -f "$plan_path" ] || [ -L "$plan_path" ]; then
    add_error "artifacts.plan 必须是 repository 内现存的 regular file"
    return
  fi
  current_plan_sha="$(file_sha256 "$plan_path")"
  [ "$bound_plan_sha" = "$current_plan_sha" ] || add_error "execution choice 绑定的 plan 已变化，请执行 choose-execution reset <reason> 后重新选择"
}

validate_snapshot_key(){
  local key="${1:-}"
  [ ${#key} -ge 1 ] && [ ${#key} -le 64 ] || die "snapshot key 长度必须为 1-64: ${key:-空}"
  printf '%s\n' "$key" | grep -Eq '^[a-z0-9][a-z0-9_-]*$' || die "snapshot key 非法: $key"
}

snapshot_path(){
  local key="$1" suffix="$2"
  printf '%s/%s.%s\n' "$SUSPENDED_DIR" "$key" "$suffix"
}

assert_snapshot_directory_safe(){
  local create="${1:-false}" repo_root parent parent_resolved resolved
  repo_root="$(canonical_repo_root)"
  parent="$(dirname "$SUSPENDED_DIR")"
  [ -d "$parent" ] || die "workflow state 目录不存在: $parent"
  parent_resolved="$(cd "$parent" && pwd -P)" || die "无法解析 snapshot parent: $parent"
  case "$parent_resolved/" in
    "$repo_root/"*) ;;
    *) die "snapshot parent 越过 repository: $parent_resolved" ;;
  esac
  [ ! -L "$SUSPENDED_DIR" ] || die "snapshot directory 不得为 symlink: $SUSPENDED_DIR"
  if [ "$create" = true ]; then
    mkdir -p "$SUSPENDED_DIR"
  else
    [ -d "$SUSPENDED_DIR" ] || die "snapshot directory 不存在: $SUSPENDED_DIR"
  fi
  resolved="$(cd "$SUSPENDED_DIR" && pwd -P)" || die "无法解析 snapshot directory: $SUSPENDED_DIR"
  case "$resolved/" in
    "$repo_root/"*) ;;
    *) die "snapshot directory 越过 repository: $resolved" ;;
  esac
}

assert_regular_snapshot_file(){
  local path="$1" label="$2"
  [ -f "$path" ] && [ ! -L "$path" ] || die "$label 必须是 regular file: $path"
}

ensure_snapshot_ignore(){
  local ignore_file="$(canonical_repo_root)/.gitignore" entry="docs/superpowers/.workflow-suspended/"
  [ ! -L "$ignore_file" ] || die ".gitignore 不得为 symlink: $ignore_file"
  if [ -f "$ignore_file" ] && grep -qxF "$entry" "$ignore_file"; then
    return
  fi
  if [ -s "$ignore_file" ]; then
    printf '\n%s\n' "$entry" >> "$ignore_file"
  else
    printf '%s\n' "$entry" > "$ignore_file"
  fi
}

state_structure_valid(){
  local file="$1" value mode choice plan_value plan_sha
  [ -f "$file" ] && [ ! -L "$file" ] || return 1
  value="$(yget_file "$file" phase)"; is_empty_value "$value" || in_list "$value" "$VALID_PHASES" || return 1
  value="$(yget_file "$file" level)"; is_empty_value "$value" || in_list "$value" "$VALID_LEVELS" || return 1
  value="$(yget_file "$file" context.environment)"; is_empty_value "$value" || in_list "$value" "$VALID_ENVIRONMENTS" || return 1
  mode="$(yget_file "$file" execution.mode)"; is_empty_value "$mode" || in_list "$mode" "single multi-agent goal" || return 1
  choice="$(yget_file "$file" execution.choice_status)"; is_empty_value "$choice" || in_list "$choice" "$VALID_CHOICE_STATUSES" || return 1
  if [ "$mode" != goal ]; then
    plan_value="$(yget_file "$file" artifacts.plan)"
    plan_sha="$(yget_file "$file" execution.plan_sha256)"
    case "$choice:$mode" in
      undecided:single)
        is_empty_value "$plan_sha" || return 1 ;;
      selected:single)
        is_empty_value "$plan_sha" || printf '%s\n' "$plan_sha" | grep -qE '^[0-9a-f]{64}$' || return 1 ;;
      selected:multi-agent)
        ! is_empty_value "$plan_value" || return 1
        printf '%s\n' "$plan_sha" | grep -qE '^[0-9a-f]{64}$' || return 1 ;;
      *) return 1 ;;
    esac
  fi
  value="$(yget_file "$file" execution.profile)"; is_empty_value "$value" || in_list "$value" "$VALID_PROFILES" || return 1
  value="$(yget_file "$file" execution.continuation)"; printf '%s\n' "$value" | grep -qE '^[0-9]+$' || return 1
  for field in requirements.business requirements.fidelity requirements.external_review; do
    value="$(yget_file "$file" "$field")"
    is_empty_value "$value" || in_list "$value" "$VALID_BOOLEANS" || return 1
  done
  value="$(yget_file "$file" understanding.status)"; is_empty_value "$value" || in_list "$value" "$VALID_UNDERSTANDING_STATUSES" || return 1
  value="$(yget_file "$file" understanding.kind)"; is_empty_value "$value" || in_list "$value" "$VALID_UNDERSTANDING_KINDS" || return 1
  value="$(yget_file "$file" confirmation.status)"; is_empty_value "$value" || in_list "$value" "$VALID_CONFIRMATION_STATUSES" || return 1
  return 0
}

state_is_empty_slot(){
  local file="$1" field value
  state_structure_valid "$file" || return 1
  [ "$(yget_file "$file" context.repo)" = "$(canonical_repo_root)" ] || return 1
  [ "$(yget_file "$file" execution.mode)" = single ] || return 1
  [ "$(yget_file "$file" execution.choice_status)" = undecided ] || return 1
  [ "$(yget_file "$file" execution.profile)" = standard ] || return 1
  [ "$(yget_file "$file" execution.continuation)" = 0 ] || return 1
  [ "$(yget_file "$file" understanding.status)" = pending ] || return 1
  [ "$(yget_file "$file" confirmation.status)" = pending ] || return 1
  [ "$(yget_file "$file" completion.workflow_version)" = 2 ] || return 1
  for field in task level phase context.target context.sources context.environment context.delivery \
    execution.plan_sha256 execution.choice_reset_reason execution.fallback_reason execution.objective_sha256 execution.checkpoint \
    understanding.kind understanding.evidence \
    understanding.evidence_sha256 understanding.scope_sha256 understanding.objective_sha256 \
    understanding.reused_kind understanding.reused_evidence understanding.reused_evidence_sha256 \
    confirmation.mode confirmation.evidence confirmation.decision_sha256 artifacts.spec artifacts.plan \
    evidence.tests evidence.business evidence.requests evidence.codegraph evidence.external_review \
    evidence.fidelity evidence.residual_risks completion.completed_at completion.repository_fingerprint \
    completion.requirements_sha256 next; do
    value="$(yget_file "$file" "$field")"
    is_empty_value "$value" || return 1
  done
  for field in requirements.business requirements.fidelity requirements.external_review; do
    [ "$(yget_file "$file" "$field")" = false ] || return 1
  done
  return 0
}

state_is_unfinished(){
  local file="$1" phase level field
  state_structure_valid "$file" || return 1
  ! is_empty_value "$(yget_file "$file" task)" || return 1
  level="$(yget_file "$file" level)"; in_list "$level" "$VALID_LEVELS" || return 1
  phase="$(yget_file "$file" phase)"; in_list "$phase" "$VALID_PHASES" || return 1
  [ "$phase" != done ] || return 1
  [ "$(yget_file "$file" completion.workflow_version)" = 2 ] || return 1
  for field in completion.completed_at completion.repository_fingerprint completion.requirements_sha256; do
    is_empty_value "$(yget_file "$file" "$field")" || return 1
  done
  if is_execution_phase "$phase"; then
    (
      STATE="$file"
      errors=""
      validate_understanding_gate
      validate_confirmation_gate
      validate_execution_choice_gate
      [ -z "$errors" ]
    ) || return 1
  fi
  return 0
}

active_slot_kind(){
  local sealed_at
  if [ ! -e "$STATE" ] && [ ! -L "$STATE" ]; then
    printf '%s\n' empty
    return
  fi
  [ -f "$STATE" ] && [ ! -L "$STATE" ] || die "active workflow state 必须是 regular file: $STATE"
  if state_is_empty_slot "$STATE"; then
    printf '%s\n' empty
    return
  fi
  sealed_at="$(yget completion.completed_at)"
  if ! is_empty_value "$sealed_at"; then
    validate_completion sealed
    printf '%s\n' sealed
    return
  fi
  if state_is_unfinished "$STATE"; then
    printf '%s\n' unfinished
    return
  fi
  die "active workflow state 既非 empty、unfinished，也非 valid sealed state"
}

validate_snapshot_files(){
  local key="$1" yaml="$2" meta="$3" format repository_hash state_hash
  assert_regular_snapshot_file "$yaml" "snapshot YAML"
  assert_regular_snapshot_file "$meta" "snapshot metadata"
  if ! awk -v format="$SNAPSHOT_FORMAT" '
    NR==1 {if($0!="format: " format) exit 1}
    NR==2 {if($0!~/^repository_sha256: [0-9a-f]+$/) exit 1}
    NR==3 {if($0!~/^state_sha256: [0-9a-f]+$/) exit 1}
    END {if(NR!=3) exit 1}
  ' "$meta"; then
    die "snapshot metadata 格式非法: $key"
  fi
  format="$(sed -n '1s/^format: //p' "$meta")"
  repository_hash="$(sed -n '2s/^repository_sha256: //p' "$meta")"
  state_hash="$(sed -n '3s/^state_sha256: //p' "$meta")"
  [ "$format" = "$SNAPSHOT_FORMAT" ] || die "snapshot metadata format 不支持: $key"
  printf '%s\n' "$repository_hash" | grep -Eq '^[0-9a-f]{64}$' || die "snapshot repository hash 非法: $key"
  printf '%s\n' "$state_hash" | grep -Eq '^[0-9a-f]{64}$' || die "snapshot state hash 非法: $key"
  [ "$repository_hash" = "$(repository_sha256)" ] || die "snapshot repository 不匹配: $key"
  [ "$state_hash" = "$(file_sha256 "$yaml")" ] || die "snapshot state hash 不匹配: $key"
  state_is_unfinished "$yaml" || die "snapshot 不是 valid unfinished workflow state: $key"
  printf '%s\n' "$state_hash"
}

validate_snapshot_pair(){
  local key="$1"
  validate_snapshot_files "$key" "$(snapshot_path "$key" yaml)" "$(snapshot_path "$key" meta)"
}

write_fresh_state(){
  local task_name="$1" task_level="$2" repo_root branch base_revision state_dir
  state_dir="$(dirname "$STATE")"
  mkdir -p "$state_dir"
  ACTIVE_TMP="$(mktemp "$state_dir/.workflow-state.yaml.new.XXXXXX")"
  cp "$PLUGIN_ROOT/templates/workflow-state.yaml" "$ACTIVE_TMP"
  repo_root="$(canonical_repo_root)"
  branch="$(git -C "$REPO" symbolic-ref --quiet --short HEAD 2>/dev/null || printf '%s' non-git)"
  if ! base_revision="$(git -C "$REPO" rev-parse --verify HEAD 2>/dev/null)"; then
    base_revision=unborn
  fi
  (
    STATE="$ACTIVE_TMP"
    write_field task "$task_name"
    write_field level "$task_level"
    write_field phase align
    write_field context.repo "$repo_root"
    write_field context.branch "$branch"
    write_field execution.base_revision "$base_revision"
    if [ "$task_level" = L4 ]; then reset_understanding not-required; fi
  )
  state_is_unfinished "$ACTIVE_TMP" || die "无法创建 valid unfinished workflow state"
  mv "$ACTIVE_TMP" "$STATE"
  ACTIVE_TMP=""
}

understanding_kind_allowed_for_level(){
  local level="$1" kind="$2"
  case "$level:$kind" in
    L0:architecture|L1:requirements|L2:impact|L3:root-cause|L3:impact|L4:not-required) return 0 ;;
    *) return 1 ;;
  esac
}

understanding_level_for_kind(){
  case "$1" in
    architecture) printf '%s\n' L0 ;;
    requirements) printf '%s\n' L1 ;;
    impact) printf '%s\n' L2 ;;
    root-cause) printf '%s\n' L3 ;;
    *) return 1 ;;
  esac
}

evidence_scalar(){
  local key="$1" path="$2"
  awk -v key="$key" '$1==key":"{sub(/^[^:]+:[[:space:]]*/,"");print;exit}' "$path"
}

reset_understanding(){
  local status="${1:-pending}"
  write_field understanding.status "$status"
  write_field understanding.kind ""
  write_field understanding.evidence ""
  write_field understanding.evidence_sha256 ""
  write_field understanding.scope_sha256 ""
  write_field understanding.objective_sha256 ""
  write_field understanding.reused_kind ""
  write_field understanding.reused_evidence ""
  write_field understanding.reused_evidence_sha256 ""
}

reset_confirmation(){
  local status="${1:-pending}"
  write_field confirmation.mode ""
  write_field confirmation.status "$status"
  write_field confirmation.evidence ""
  write_field confirmation.decision_sha256 ""
}

validate_understanding_evidence(){
  local level="$1" path="$2" actual_kind key required_keys
  require_single_pass_result understanding "$path"
  actual_kind="$(evidence_scalar kind "$path")"
  understanding_kind_allowed_for_level "$level" "$actual_kind" \
    || add_error "understanding kind 与 ${level} 不匹配，当前为 ${actual_kind:-空}"
  case "$actual_kind" in
    architecture) required_keys="boundaries migration rollback" ;;
    requirements) required_keys="acceptance non_goals" ;;
    impact) required_keys="affected tests" ;;
    root-cause) required_keys="reproduction root_cause" ;;
    *) required_keys="" ;;
  esac
  for key in $required_keys; do
    grep -qE "^${key}:[[:space:]]*[^[:space:]]" "$path" || add_error "understanding 缺 ${key}:"
  done
}

require_single_pass_result(){
  local field="$1" path="$2" count
  count="$(grep -cE '^result:' "$path" || true)"
  if [ "$count" -ne 1 ] || ! grep -qE '^result:[[:space:]]*PASS[[:space:]]*$' "$path"; then
    add_error "$field 必须且只能包含一个 result: PASS"
  fi
}

validate_evidence_shape(){
  local field="$1" path="$2"
  case "$field" in
    evidence.tests)
      grep -qE '^command:[[:space:]]*[^[:space:]]' "$path" || add_error "$field 缺 command:"
      grep -qE '^exit_code:[[:space:]]*0[[:space:]]*$' "$path" || add_error "$field 缺 exit_code: 0"
      ;;
    evidence.business)
      require_single_pass_result "$field" "$path"
      ;;
    evidence.requests)
      require_single_pass_result "$field" "$path"
      grep -qE '^method:[[:space:]]*[^[:space:]]' "$path" || add_error "$field 缺 method:"
      grep -qE '^url:[[:space:]]*[^[:space:]]' "$path" || add_error "$field 缺 url:"
      grep -qE '^status:[[:space:]]*[0-9]{3}[[:space:]]*$' "$path" || add_error "$field 缺三位 status:"
      ;;
    evidence.codegraph)
      grep -qE '^(result|degraded):[[:space:]]*[^[:space:]]' "$path" || add_error "$field 缺 result: 或 degraded:"
      ;;
    evidence.fidelity)
      require_single_pass_result "$field" "$path"
      ;;
    evidence.residual_risks)
      if ! grep -qE '^risk:[[:space:]]*[^[:space:]]' "$path"; then
        add_error "$field 缺 risk:"
      else
        risk_value="$(awk -F: '$1=="risk"{sub(/^[^:]+:[[:space:]]*/,"");print;exit}' "$path" | tr '[:upper:]' '[:lower:]' | sed 's/[[:space:]]*$//')"
        case "$risk_value" in
          done|ok|pass|todo|tbd|n/a|na) add_error "$field 不能使用占位值: $risk_value" ;;
        esac
      fi
      ;;
  esac
}

require_evidence_file(){
  local field="$1" value path
  value="$(yget "$field")"
  if is_empty_value "$value"; then
    add_error "缺少 $field"
    return
  fi
  if ! valid_evidence_reference "$value"; then
    add_error "$field 必须位于 docs/superpowers/.workflow-evidence/ 且不得包含 ..: $value"
    return
  fi
  if ! path="$(evidence_path "$value")"; then
    add_error "$field 证据真实路径越过仓库边界: $value"
    return
  fi
  if [ ! -s "$path" ]; then
    add_error "$field 证据文件不存在或为空: $value"
    return
  fi
  validate_evidence_shape "$field" "$path"
}

validate_external_review(){
  local mode="${1:-current}" value path expected_fingerprint reference_time profile runner output
  value="$(yget evidence.external_review)"
  if is_empty_value "$value"; then
    add_error "缺少 evidence.external_review"
    return
  fi
  if ! valid_evidence_reference "$value"; then
    add_error "evidence.external_review 必须位于 docs/superpowers/.workflow-evidence/ 且不得包含 ..: $value"
    return
  fi
  if ! path="$(evidence_path "$value")"; then
    add_error "evidence.external_review 真实路径越过仓库边界: $value"
    return
  fi
  if [ ! -s "$path" ]; then
    add_error "evidence.external_review 证据文件不存在或为空: $value"
    return
  fi
  if [ "$mode" = current ]; then
    if ! expected_fingerprint="$(python3 "$PLUGIN_ROOT/scripts/external_agent.py" --fingerprint --cd "$REPO" 2>/dev/null)"; then
      add_error "无法计算当前 repository fingerprint"
      return
    fi
    reference_time="$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
  else
    expected_fingerprint="$(yget completion.repository_fingerprint)"
    reference_time="$(yget completion.completed_at)"
  fi
  profile="$(yget execution.profile)"
  if ! runner="$(python3 - "$path" <<'PY'
import json
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except (OSError, json.JSONDecodeError):
    raise SystemExit(1)

if not isinstance(data, dict):
    raise SystemExit(1)
runner = data.get("runner")
if not isinstance(runner, str) or not runner:
    raise SystemExit(1)
print(runner)
PY
  )"; then
    add_error "evidence.external_review 不是合法的 review JSON: $value"
    return
  fi
  if [ "$runner" = "tiers.platform-review/v1" ]; then
    if ! output="$(python3 "$PLUGIN_ROOT/scripts/platform_review_contract.py" \
      --validate "$path" \
      --fingerprint "$expected_fingerprint" \
      --reference "$reference_time" \
      --profile "$profile" \
      --repo "$REPO" 2>&1)"; then
      add_error "evidence.external_review 不是有效的平台多模型 fallback JSON: $value${output:+ ($output)}"
    fi
    return
  fi
  if [ "$runner" != "tiers.external-agent/v1" ]; then
    add_error "evidence.external_review runner 不受支持: $runner"
    return
  fi
  if ! python3 - "$path" "$expected_fingerprint" "$reference_time" "$profile" <<'PY'
from datetime import datetime, timezone
import json
import re
import sys

try:
    with open(sys.argv[1], encoding="utf-8") as fh:
        data = json.load(fh)
except (OSError, json.JSONDecodeError):
    raise SystemExit(1)

current_fingerprint = sys.argv[2]
reference_raw = sys.argv[3]
profile = sys.argv[4]
families = data.get("successful_families") or []
reviewers = data.get("reviewers") or []
known_families = {
    "codex": "openai", "gemini": "google", "mimo": "xiaomi",
    "cursor": "cursor", "cursor-agent": "cursor", "grok": "xai",
    "opencode": "configurable", "kimi": "configurable",
    "antigravity": "google", "agy": "google",
}
artifact = data.get("artifact_sha256") or ""
repository = data.get("repository_fingerprint") or ""
created_raw = data.get("created_at") or ""
try:
    created = datetime.fromisoformat(created_raw.replace("Z", "+00:00"))
    reference = datetime.fromisoformat(reference_raw.replace("Z", "+00:00"))
    age = (reference - created).total_seconds()
except (TypeError, ValueError):
    age = -999999
successful = [
    reviewer for reviewer in reviewers
    if reviewer.get("success") is True
    and known_families.get(reviewer.get("agent")) == reviewer.get("family")
    and isinstance(reviewer.get("agent_messages"), str)
    and reviewer["agent_messages"].strip()
    and isinstance(reviewer.get("timeout_seconds"), int)
    and reviewer["timeout_seconds"] > 0
]
computed_families = {reviewer["family"] for reviewer in successful}
common = (
    data.get("runner") == "tiers.external-agent/v1"
    and re.fullmatch(r"[0-9a-f]{64}", artifact) is not None
    and repository == current_fingerprint
    and re.fullmatch(r"[0-9a-f]{64}", repository) is not None
    and -300 <= age <= 86400
    and set(families) == computed_families
)
strict = (
    data.get("success") is True
    and data.get("quorum") is True
    and len(set(families)) >= 2
    and len(successful) >= 2
    and len(computed_families) >= 2
)
policy = data.get("policy") or {}
degraded_successful = [
    reviewer for reviewer in successful
    if reviewer.get("status") == "success"
    and isinstance(reviewer.get("duration_seconds"), (int, float))
    and reviewer["duration_seconds"] >= 0
]
reviewer_lifecycle_valid = len(reviewers) >= 2 and all(
    reviewer.get("status") in {"success", "failed", "timeout", "cancelled"}
    and known_families.get(reviewer.get("agent")) == reviewer.get("family")
    and isinstance(reviewer.get("timeout_seconds"), int)
    and reviewer["timeout_seconds"] > 0
    and isinstance(reviewer.get("duration_seconds"), (int, float))
    and reviewer["duration_seconds"] >= 0
    and ((reviewer.get("status") == "success") == (reviewer.get("success") is True))
    for reviewer in reviewers
)
degraded = (
    profile == "small-fix"
    and data.get("review_profile") == "small-fix"
    and data.get("success") is True
    and data.get("quorum") is False
    and data.get("outcome") == "degraded"
    and policy == {
        "minimum_successes": 1,
        "minimum_families": 1,
        "stop_after_policy": True,
    }
    and reviewer_lifecycle_valid
    and len(degraded_successful) >= 1
    and len(computed_families) >= 1
    and isinstance(data.get("duration_seconds"), (int, float))
    and data["duration_seconds"] >= 0
    and isinstance(data.get("finished_at"), str)
    and data["finished_at"].endswith("Z")
)
valid = common and (strict or degraded)
raise SystemExit(0 if valid else 1)
PY
  then
    add_error "evidence.external_review 不是封存仓库 24h 内的有效双家族 quorum JSON: $value"
  fi
}

is_execution_phase(){
  case "$1" in
    execute|tdd|review|business-verify|fidelity-verify) return 0 ;;
    *) return 1 ;;
  esac
}

validate_understanding_gate(){
  local version level status kind value path expected_evidence_sha current_evidence_sha expected_scope current_scope expected_objective current_objective reused_value reused_path reused_kind reused_level reused_sha declared_reuse sealed_at
  version="$(yget completion.workflow_version)"
  [ "$version" != 1 ] || return 0
  level="$(yget level)"
  status="$(yget understanding.status)"
  if [ "$level" = L4 ]; then
    [ "$status" = not-required ] || add_error "L4 understanding.status 应为 not-required"
    return
  fi
  in_list "$level" "L0 L1 L2 L3" || { add_error "understanding gate 缺合法 level"; return; }
  [ "$status" = passed ] || add_error "understanding.status 应为 passed，当前为 ${status:-空}"
  kind="$(yget understanding.kind)"
  understanding_kind_allowed_for_level "$level" "$kind" \
    || add_error "understanding.kind 与 ${level} 不匹配，当前为 ${kind:-空}"
  value="$(yget understanding.evidence)"
  if is_empty_value "$value" || ! valid_evidence_reference "$value"; then
    add_error "understanding.evidence 引用非法: ${value:-空}"
    return
  fi
  if ! path="$(evidence_path "$value")"; then
    add_error "understanding.evidence 真实路径越过仓库边界: $value"
    return
  fi
  if [ ! -s "$path" ]; then
    add_error "understanding.evidence 不存在或为空: $value"
    return
  fi
  validate_understanding_evidence "$level" "$path"
  expected_evidence_sha="$(yget understanding.evidence_sha256)"
  current_evidence_sha="$(file_sha256 "$path")"
  [ "$expected_evidence_sha" = "$current_evidence_sha" ] || add_error "understanding evidence 内容已变化"
  expected_scope="$(yget understanding.scope_sha256)"
  current_scope="$(scope_sha256)"
  sealed_at="$(yget completion.completed_at)"
  if is_empty_value "$sealed_at"; then
    [ "$expected_scope" = "$current_scope" ] || add_error "understanding scope 已变化，需重新评估"
  fi
  expected_objective="$(yget understanding.objective_sha256)"
  current_objective="$(objective_sha256)"
  [ "$expected_objective" = "$current_objective" ] || add_error "understanding objective 已变化，需重新评估"

  reused_value="$(yget understanding.reused_evidence)"
  if ! is_empty_value "$reused_value"; then
    if ! valid_evidence_reference "$reused_value" || ! reused_path="$(evidence_path "$reused_value")" || [ ! -s "$reused_path" ]; then
      add_error "understanding.reused_evidence 引用非法或不存在: $reused_value"
      return
    fi
    reused_sha="$(yget understanding.reused_evidence_sha256)"
    [ "$reused_sha" = "$(file_sha256 "$reused_path")" ] || add_error "reused understanding evidence 内容已变化"
    reused_kind="$(yget understanding.reused_kind)"
    if reused_level="$(understanding_level_for_kind "$reused_kind")"; then
      validate_understanding_evidence "$reused_level" "$reused_path"
    else
      add_error "understanding.reused_kind 非法: ${reused_kind:-空}"
    fi
    declared_reuse="$(evidence_scalar reuses "$path")"
    [ "$declared_reuse" = "$reused_value" ] || add_error "当前 understanding evidence 未声明已封存的 reuses:"
  fi
}

validate_confirmation_gate(){
  local version level mode status value path expected_sha current_sha scope output
  version="$(yget completion.workflow_version)"
  [ "$version" != 1 ] || return 0
  [ "$(yget execution.mode)" = goal ] || return 0
  level="$(yget level)"
  [ "$level" != L4 ] || return 0
  mode="$(yget confirmation.mode)"
  status="$(yget confirmation.status)"
  [ "$mode" = autonomous ] || add_error "Goal confirmation.mode 应为 autonomous，当前为 ${mode:-空}"
  [ "$status" = passed ] || add_error "Goal confirmation.status 应为 passed，当前为 ${status:-空}"
  value="$(yget confirmation.evidence)"
  if is_empty_value "$value" || ! valid_evidence_reference "$value"; then
    add_error "confirmation.evidence 引用非法: ${value:-空}"
    return
  fi
  if ! path="$(evidence_path "$value")"; then
    add_error "confirmation.evidence 真实路径越过仓库边界: $value"
    return
  fi
  if [ ! -s "$path" ]; then
    add_error "confirmation.evidence 不存在或为空: $value"
    return
  fi
  scope="$(yget understanding.scope_sha256)"
  if ! output="$(python3 "$PLUGIN_ROOT/scripts/confirmation_contract.py" --validate "$path" --scope "$scope" 2>&1)"; then
    add_error "confirmation artifact 无效: ${output//$'\n'/; }"
  fi
  expected_sha="$(yget confirmation.decision_sha256)"
  current_sha="$(file_sha256 "$path")"
  [ "$expected_sha" = "$current_sha" ] || add_error "confirmation artifact 内容已变化"
}

validate_completion(){
  local mode="${1:-current}" phase level environment business fidelity external expected completed_at sealed_fingerprint sealed_requirements current_requirements
  errors=""
  validate_understanding_gate
  validate_confirmation_gate
  validate_execution_choice_gate
  for field in task level context.repo context.branch context.target context.sources context.environment context.delivery; do
    require_value "$field"
  done
  require_evidence_file evidence.tests
  require_evidence_file evidence.residual_risks

  phase="$(yget phase)"
  level="$(yget level)"
  environment="$(yget context.environment)"
  business="$(yget requirements.business)"
  fidelity="$(yget requirements.fidelity)"
  external="$(yget requirements.external_review)"

  if [ "$mode" = sealed ]; then
    require_value completion.completed_at
    require_value completion.repository_fingerprint
    require_value completion.requirements_sha256
    completed_at="$(yget completion.completed_at)"
    sealed_fingerprint="$(yget completion.repository_fingerprint)"
    sealed_requirements="$(yget completion.requirements_sha256)"
    current_requirements="$(requirements_sha256)"
    printf '%s\n' "$completed_at" | grep -qE '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || add_error "completion.completed_at 非法"
    printf '%s\n' "$sealed_fingerprint" | grep -qE '^[0-9a-f]{64}$' || add_error "completion.repository_fingerprint 非法"
    printf '%s\n' "$sealed_requirements" | grep -qE '^[0-9a-f]{64}$' || add_error "completion.requirements_sha256 非法"
    [ "$sealed_requirements" = "$current_requirements" ] || add_error "requirements 与完成时封存值不一致"
  fi

  is_empty_value "$level" || in_list "$level" "$VALID_LEVELS" || add_error "level 非法: $level"
  is_empty_value "$environment" || in_list "$environment" "$VALID_ENVIRONMENTS" || add_error "context.environment 非法: $environment"

  expected=review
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
  if [ "$fidelity" = true ]; then
    expected=fidelity-verify
    require_evidence_file evidence.fidelity
  fi
  if [ "$mode" = sealed ]; then
    [ "$phase" = done ] || add_error "封存状态 phase 应为 done，当前为 ${phase:-空}"
  else
    [ "$phase" = "$expected" ] || add_error "phase 应为 ${expected}，当前为 ${phase:-空}"
  fi

  [ -z "$errors" ] || die "完成门未通过: $errors"
}

check_state(){
  if [ ! -f "$STATE" ]; then
    echo "✓ 无续行状态（未初始化）：$STATE"
    exit 0
  fi
  ph="$(yget phase)"; is_empty_value "$ph" || in_list "$ph" "$VALID_PHASES" || die "phase 非法: $ph"
  lv="$(yget level)"; is_empty_value "$lv" || in_list "$lv" "$VALID_LEVELS" || die "level 非法: $lv"
  env="$(yget context.environment)"; is_empty_value "$env" || in_list "$env" "$VALID_ENVIRONMENTS" || die "context.environment 非法: $env"
  execution_mode="$(yget execution.mode)"; is_empty_value "$execution_mode" || in_list "$execution_mode" "single multi-agent goal" || die "execution.mode 非法: $execution_mode"
  execution_profile="$(yget execution.profile)"; is_empty_value "$execution_profile" || in_list "$execution_profile" "$VALID_PROFILES" || die "execution.profile 非法: $execution_profile"
  model_policy="$(yget execution.model_policy)"; ! is_empty_value "$model_policy" || die "execution.model_policy 不得为空"; in_list "$model_policy" "$VALID_MODEL_POLICIES" || die "execution.model_policy 非法: $model_policy"
  model_override="$(yget execution.model_override)"; ! is_empty_value "$model_override" || die "execution.model_override 不得为空"; in_list "$model_override" "$VALID_MODEL_OVERRIDES" || die "execution.model_override 非法: $model_override"
  continuation="$(yget execution.continuation)"; printf '%s\n' "$continuation" | grep -qE '^[0-9]+$' || die "execution.continuation 非法: $continuation"
  for field in requirements.business requirements.fidelity requirements.external_review; do
    value="$(yget "$field")"
    is_empty_value "$value" || in_list "$value" "$VALID_BOOLEANS" || die "$field 非法: $value"
  done
  understanding_status="$(yget understanding.status)"
  is_empty_value "$understanding_status" || in_list "$understanding_status" "$VALID_UNDERSTANDING_STATUSES" || die "understanding.status 非法: $understanding_status"
  understanding_kind="$(yget understanding.kind)"
  is_empty_value "$understanding_kind" || in_list "$understanding_kind" "$VALID_UNDERSTANDING_KINDS" || die "understanding.kind 非法: $understanding_kind"
  confirmation_status="$(yget confirmation.status)"
  is_empty_value "$confirmation_status" || in_list "$confirmation_status" "$VALID_CONFIRMATION_STATUSES" || die "confirmation.status 非法: $confirmation_status"
  sp="$(yget artifacts.spec)"; is_empty_value "$sp" || [ -f "$REPO/$sp" ] || echo "⚠ spec 文件不存在: $sp" >&2
  pp="$(yget artifacts.plan)"; is_empty_value "$pp" || [ -f "$REPO/$pp" ] || echo "⚠ plan 文件不存在: $pp" >&2
  sealed_at="$(yget completion.completed_at)"
  if [ "$ph" = done ] || ! is_empty_value "$sealed_at"; then validate_completion sealed; fi
  if is_execution_phase "$ph"; then
    errors=""
    validate_understanding_gate
    validate_confirmation_gate
    validate_execution_choice_gate
    [ -z "$errors" ] || die "执行硬门未通过: $errors"
  fi
  is_empty_value "$ph" && ph=""
  echo "✓ check 通过（phase=${ph:-空}）"
}

summary_field(){
  local value=""
  if [ -f "$STATE" ]; then value="$(yget "$1")"; fi
  if is_empty_value "$value"; then printf '未记录'; else printf '%s' "$value"; fi
}

check_summary(){
  local message blocker next rc=0
  message="$(check_state 2>&1)" || rc=$?
  next="$(summary_field next)"
  if [ "$rc" != 0 ]; then
    blocker="$message"
  elif [ ! -f "$STATE" ] || is_empty_value "$(yget task)"; then
    blocker='无活动任务'; next='确认目标后 init / start'
  elif [ "$(yget phase)" = done ]; then
    blocker='已封存'; next='无活动步骤'
  else
    # Reuse the read-only gate; never call complete just to render a preview.
    if blocker="$(validate_completion current 2>&1)"; then
      blocker='完成门无阻塞（尚未封存）'
      [ "$next" != 未记录 ] || next='可运行 complete'
    elif [ "$next" = 未记录 ]; then
      next='按上列门槛补齐证据，再检查；不要直接写 done'
    fi
  fi
  printf '当前任务：%s（阶段：%s）\n阻塞（完成门）：%s\n下一步：%s\n' \
    "$(summary_field task)" "$(summary_field phase)" "$blocker" "$next"
  printf '责任：用户决定产品与授权；评审提供意见；执行者负责验证。具体负责人未记录。\n'
  printf '证据（引用不等于通过）：用户验收未记录；评审：%s；验证：%s\n' \
    "$(summary_field evidence.external_review)" "$(summary_field evidence.tests)"
  return "$rc"
}

acquire_state_lock

if [ -f "$STATE" ] && [ "${1:-}" != init ]; then
  ensure_schema
fi

case "${1:-}" in
  init)
    mkdir -p "$(dirname "$STATE")"
    if [ ! -f "$STATE" ]; then
      cp "$PLUGIN_ROOT/templates/workflow-state.yaml" "$STATE"
    else
      ensure_schema
    fi
    if is_empty_value "$(yget context.repo)"; then
      repo_root="$(git -C "$REPO" rev-parse --show-toplevel 2>/dev/null || printf '%s' "$REPO")"
      write_field context.repo "$repo_root"
    fi
    if is_empty_value "$(yget context.branch)"; then
      branch="$(git -C "$REPO" symbolic-ref --quiet --short HEAD 2>/dev/null || printf '%s' non-git)"
      write_field context.branch "$branch"
    fi
    if is_empty_value "$(yget execution.base_revision)"; then
      if ! base_revision="$(git -C "$REPO" rev-parse --verify HEAD 2>/dev/null)"; then
        base_revision=unborn
      fi
      write_field execution.base_revision "$base_revision"
    fi
    echo "✓ 状态文件就绪：$STATE" ;;
  start)
    [ "$#" -eq 3 ] || die "用法: workflow-state.sh [--repo R] start <task> <level>"
    task_name="$2"; task_level="$3"
    [ -n "$task_name" ] || die "task 不能为空"
    in_list "$task_level" "$VALID_LEVELS" || die "非法 level ${task_level}（允许: ${VALID_LEVELS}）"
    slot_kind="$(active_slot_kind)"
    [ "$slot_kind" != unfinished ] || die "unfinished active task 不得被 start 覆盖；请先 suspend"
    write_fresh_state "$task_name" "$task_level"
    echo "✓ 新任务已开始（task=${task_name}, level=${task_level}, phase=align）" ;;
  suspend)
    [ "$#" -eq 2 ] || die "用法: workflow-state.sh [--repo R] suspend <key>"
    key="$2"
    validate_snapshot_key "$key"
    assert_snapshot_directory_safe true
    snapshot_yaml="$(snapshot_path "$key" yaml)"
    snapshot_meta="$(snapshot_path "$key" meta)"
    if [ -e "$snapshot_yaml" ] || [ -L "$snapshot_yaml" ] || [ -e "$snapshot_meta" ] || [ -L "$snapshot_meta" ]; then
      die "snapshot key 已存在或存在 partial pair: $key"
    fi
    [ -f "$STATE" ] && [ ! -L "$STATE" ] || die "没有可 suspend 的 active workflow state"
    state_is_unfinished "$STATE" || die "只有 valid unfinished workflow state 可以 suspend"
    ensure_snapshot_ignore
    SNAPSHOT_TMP_YAML="$(mktemp "$SUSPENDED_DIR/.${key}.yaml.tmp.XXXXXX")"
    SNAPSHOT_TMP_META="$(mktemp "$SUSPENDED_DIR/.${key}.meta.tmp.XXXXXX")"
    cp "$STATE" "$SNAPSHOT_TMP_YAML"
    snapshot_state_sha="$(file_sha256 "$SNAPSHOT_TMP_YAML")"
    snapshot_repository_sha="$(repository_sha256)"
    printf '%s\n' \
      "format: $SNAPSHOT_FORMAT" \
      "repository_sha256: $snapshot_repository_sha" \
      "state_sha256: $snapshot_state_sha" > "$SNAPSHOT_TMP_META"
    validate_snapshot_files "$key" "$SNAPSHOT_TMP_YAML" "$SNAPSHOT_TMP_META" >/dev/null
    mv "$SNAPSHOT_TMP_YAML" "$snapshot_yaml"
    SNAPSHOT_TMP_YAML=""
    mv "$SNAPSHOT_TMP_META" "$snapshot_meta"
    SNAPSHOT_TMP_META=""
    validate_snapshot_pair "$key" >/dev/null
    rm "$STATE"
    echo "✓ workflow task 已 suspend（key=${key}，active slot=empty）" ;;
  resume)
    [ "$#" -eq 2 ] || die "用法: workflow-state.sh [--repo R] resume <key>"
    key="$2"
    validate_snapshot_key "$key"
    assert_snapshot_directory_safe false
    slot_kind="$(active_slot_kind)"
    [ "$slot_kind" != unfinished ] || die "unfinished active task 不得被 resume 覆盖；请先 suspend"
    snapshot_yaml="$(snapshot_path "$key" yaml)"
    snapshot_meta="$(snapshot_path "$key" meta)"
    snapshot_state_sha="$(validate_snapshot_pair "$key")"
    mkdir -p "$(dirname "$STATE")"
    ACTIVE_TMP="$(mktemp "$(dirname "$STATE")/.workflow-state.yaml.resume.XXXXXX")"
    cp "$snapshot_yaml" "$ACTIVE_TMP"
    state_is_unfinished "$ACTIVE_TMP" || die "恢复临时 state 校验失败: $key"
    [ "$(file_sha256 "$ACTIVE_TMP")" = "$snapshot_state_sha" ] || die "恢复临时 state hash 不匹配: $key"
    mv "$ACTIVE_TMP" "$STATE"
    ACTIVE_TMP=""
    [ "$(file_sha256 "$STATE")" = "$snapshot_state_sha" ] || die "恢复后的 active state hash 不匹配: $key"
    rm "$snapshot_yaml" || die "active state 已恢复，但 YAML snapshot 清理失败: $key"
    rm "$snapshot_meta" || die "active state 已恢复，但 metadata snapshot 清理失败: $key"
    echo "✓ workflow task 已 resume（key=${key}，phase=$(yget phase)）" ;;
  goal)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    [ "$#" -ge 2 ] || die "用法: workflow-state.sh [--repo R] goal <objective>"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；请先 start 新任务"
    [ "$(yget execution.mode)" != goal ] || die "Goal 已初始化；请使用 continue-goal"
    [ -n "$2" ] || die "Goal objective 不能为空"
    write_field execution.mode goal
    write_field execution.objective_sha256 "$(text_sha256 "$2")"
    write_field execution.continuation 0
    write_field execution.checkpoint ""
    if [ "$(yget level)" = L4 ]; then reset_understanding not-required; else reset_understanding pending; fi
    reset_confirmation pending
    echo "✓ Goal 已初始化（continuation=0，understanding=$(yget understanding.status)）" ;;
  continue-goal)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    [ "$#" -ge 2 ] || die "用法: workflow-state.sh [--repo R] continue-goal <objective>"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；不得续行"
    [ "$(yget execution.mode)" = goal ] || die "当前不是 Goal mode；先使用 goal <objective>"
    [ -n "$2" ] || die "Goal objective 不能为空"
    previous_hash="$(yget execution.objective_sha256)"
    current_hash="$(text_sha256 "$2")"
    continuation="$(yget execution.continuation)"
    printf '%s\n' "$continuation" | grep -qE '^[0-9]+$' || die "execution.continuation 非法: $continuation"
    write_field execution.continuation "$((continuation + 1))"
    if [ "$previous_hash" = "$current_hash" ]; then
      reuse="$(yget understanding.status)"
    else
      write_field execution.objective_sha256 "$current_hash"
      write_field execution.checkpoint ""
      if [ "$(yget level)" = L4 ]; then reset_understanding not-required; else reset_understanding pending; fi
      reset_confirmation pending
      reuse="$(yget understanding.status)"
    fi
    echo "✓ 目标续行 = 第 $(yget execution.continuation) 次｜phase = $(yget phase)｜理解度 = $reuse" ;;
  choose-execution)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    [ "$#" -ge 2 ] || die "用法: workflow-state.sh [--repo R] choose-execution <single|multi-agent|reset> [reason]"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；不得选择 execution mode"
    [ "$(yget execution.mode)" != goal ] || die "Goal mode 不支持 choose-execution"
    choice="$2"
    phase="$(yget phase)"
    case "$choice" in
      single)
        if [ "$(yget execution.mode)" = multi-agent ]; then
          [ "$phase" = execute ] || [ "$phase" = tdd ] || die "multi-agent 回退 single 只能在 phase=execute/tdd 时执行，当前为 ${phase:-空}"
          [ "$#" -eq 3 ] || die "multi-agent 回退 single 必须提供非空 fallback reason"
          fallback_reason="$3"
          printf '%s' "$fallback_reason" | grep -q '[^[:space:]]' || die "multi-agent 回退 single 必须提供非空 fallback reason"
          reset_execution_choice "$fallback_reason"
          write_field execution.choice_status selected
          echo "✓ execution mode = single（fallback=${fallback_reason}）"
        else
          [ "$(yget execution.choice_status)" = undecided ] || die "execution choice 已完成；plan 阶段不得重复选择"
          [ "$#" -eq 2 ] || die "初始 single choice 不接受额外参数"
          legacy_choice=false
          if [ "$phase" = plan ]; then
            :
          elif is_execution_phase "$phase" && is_empty_value "$(yget execution.plan_sha256)"; then
            legacy_choice=true
          else
            die "初始 single choice 只能在 phase=plan 时执行，当前为 ${phase:-空}"
          fi
          reset_execution_choice
          if [ "$legacy_choice" = true ]; then
            write_field execution.choice_reset_reason "legacy planned task migration: explicit single"
          fi
          write_field execution.choice_status selected
          echo "✓ execution mode = single"
        fi ;;
      multi-agent)
        [ "$#" -eq 2 ] || die "用法: workflow-state.sh [--repo R] choose-execution multi-agent"
        [ "$(yget execution.choice_status)" = undecided ] || die "execution choice 已完成；不得切换为 multi-agent"
        [ "$phase" = plan ] || die "multi-agent 只能在 phase=plan 时选择，当前为 ${phase:-空}"
        bind_execution_plan
        write_field execution.mode multi-agent
        write_field execution.fallback_reason ""
        write_field execution.choice_status selected
        echo "✓ execution mode = multi-agent（host native dispatch）" ;;
      reset)
        [ "$#" -eq 3 ] || die "choose-execution reset 必须提供非空 audit reason"
        [ "$(yget execution.choice_status)" = selected ] || die "只有已选择的 execution mode 才能 reset"
        [ "$phase" = plan ] || [ "$phase" = execute ] || [ "$phase" = tdd ] || die "execution choice reset 只能在 phase=plan/execute/tdd 时执行"
        reset_reason="$3"
        printf '%s' "$reset_reason" | grep -q '[^[:space:]]' || die "execution choice reset 必须提供非空 audit reason"
        is_empty_value "$(yget execution.plan_sha256)" && die "当前 execution choice 未绑定 plan，无需 reset"
        if ! plan_path="$(artifact_path "$(yget artifacts.plan)")" || [ ! -f "$plan_path" ] || [ -L "$plan_path" ]; then
          die "execution choice reset 需要现存的 artifacts.plan"
        fi
        current_plan_sha="$(file_sha256 "$plan_path")"
        if [ "$(yget execution.plan_sha256)" = "$current_plan_sha" ]; then
          die "plan 未变化，不允许 reset execution choice"
        fi
        reset_execution_choice "$reset_reason"
        write_field execution.choice_reset_reason "$reset_reason"
        write_field execution.choice_status undecided
        [ "$phase" = plan ] || write_field phase plan
        echo "✓ execution choice 已 reset（reason=${reset_reason}）" ;;
      *) die "非法 execution mode ${choice}（允许: single multi-agent）" ;;
    esac
    ;;
  understand)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    [ "$#" -ge 2 ] || die "用法: workflow-state.sh [--repo R] understand <evidence>"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；不得更新 understanding"
    level="$(yget level)"
    in_list "$level" "$VALID_LEVELS" || die "先设置合法 level"
    [ "$level" != L4 ] || die "L4 understanding 为 not-required，无需证据"
    errors=""
    for field in task level context.target context.sources; do require_value "$field"; done
    value="$2"
    if ! valid_evidence_reference "$value"; then
      add_error "understanding evidence 必须位于 docs/superpowers/.workflow-evidence/ 且不得包含 ..: $value"
    else
      if ! path="$(evidence_path "$value")"; then
        add_error "understanding evidence 真实路径越过仓库边界: $value"
      elif [ ! -s "$path" ]; then
        add_error "understanding evidence 不存在或为空: $value"
      else
        validate_understanding_evidence "$level" "$path"
      fi
    fi
    reuse_value=""
    [ -z "${path:-}" ] || reuse_value="$(evidence_scalar reuses "$path")"
    if ! is_empty_value "$reuse_value"; then
      previous_status="$(yget understanding.status)"
      previous_kind="$(yget understanding.kind)"
      previous_evidence="$(yget understanding.evidence)"
      previous_evidence_sha="$(yget understanding.evidence_sha256)"
      previous_objective="$(yget understanding.objective_sha256)"
      expected_kind="$(evidence_scalar kind "$path")"
      [ "$previous_status" = passed ] || add_error "reuses 需要已有 passed understanding"
      [ "$previous_kind" != "$expected_kind" ] || add_error "同 kind understanding 不需要 reuses"
      [ "$reuse_value" = "$previous_evidence" ] || add_error "reuses 必须引用上一份 understanding evidence"
      [ "$previous_objective" = "$(objective_sha256)" ] || add_error "reuses 仅允许同一 task/target objective"
      if ! valid_evidence_reference "$reuse_value" || ! reuse_path="$(evidence_path "$reuse_value")" || [ ! -s "$reuse_path" ]; then
        add_error "reuses 引用非法或不存在: $reuse_value"
      else
        [ "$previous_evidence_sha" = "$(file_sha256 "$reuse_path")" ] || add_error "reuses evidence 内容已变化"
        if previous_level="$(understanding_level_for_kind "$previous_kind")"; then
          validate_understanding_evidence "$previous_level" "$reuse_path"
        else
          add_error "旧 understanding kind 非法: ${previous_kind:-空}"
        fi
      fi
    fi
    [ -z "$errors" ] || die "理解度关卡未通过: $errors"
    if ! is_empty_value "$reuse_value"; then
      write_field understanding.reused_kind "$previous_kind"
      write_field understanding.reused_evidence "$reuse_value"
      write_field understanding.reused_evidence_sha256 "$previous_evidence_sha"
    else
      write_field understanding.reused_kind ""
      write_field understanding.reused_evidence ""
      write_field understanding.reused_evidence_sha256 ""
    fi
    actual_kind="$(evidence_scalar kind "$path")"
    write_field understanding.kind "$actual_kind"
    write_field understanding.evidence "$value"
    write_field understanding.evidence_sha256 "$(file_sha256 "$path")"
    write_field understanding.scope_sha256 "$(scope_sha256)"
    write_field understanding.objective_sha256 "$(objective_sha256)"
    write_field understanding.status passed
    reset_confirmation pending
    echo "✓ 理解度 = PASS（kind=${actual_kind}）" ;;
  confirm)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    [ "$#" -ge 2 ] || die "用法: workflow-state.sh [--repo R] confirm <json>"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；不得更新 confirmation"
    [ "$(yget execution.mode)" = goal ] || die "只有 Goal mode 需要 autonomous confirmation"
    [ "$(yget level)" != L4 ] || die "L4 Goal 无需 confirmation"
    errors=""
    validate_understanding_gate
    [ -z "$errors" ] || die "自治确认前理解度无效: $errors"
    value="$2"
    valid_evidence_reference "$value" || die "confirmation evidence 必须位于 docs/superpowers/.workflow-evidence/ 且不得包含 ..: $value"
    path="$(evidence_path "$value")" || die "confirmation evidence 真实路径越过仓库边界: $value"
    [ -s "$path" ] || die "confirmation evidence 不存在或为空: $value"
    scope="$(yget understanding.scope_sha256)"
    if ! output="$(python3 "$PLUGIN_ROOT/scripts/confirmation_contract.py" --validate "$path" --scope "$scope" 2>&1)"; then
      die "自治确认未通过: ${output//$'\n'/; }"
    fi
    write_field confirmation.mode autonomous
    write_field confirmation.evidence "$value"
    write_field confirmation.decision_sha256 "$(file_sha256 "$path")"
    write_field confirmation.status passed
    echo "✓ 自治确认 = PASS（artifact=${value}）" ;;
  get)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    yget "$2" ;;
  set)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；状态不可修改，请用 start <task> <level> 开始新任务"
    field="$2"; value="$3"
    in_list "$field" "$VALID_FIELDS" || die "未知字段 ${field}（允许: ${VALID_FIELDS}）"
    if [ "$field" = phase ]; then
      [ "$value" = done ] && die "禁止直接 set phase done；请使用 complete 通过证据门"
      in_list "$value" "$VALID_PHASES" || die "非法 phase ${value}（允许: ${VALID_PHASES}）"
      if is_execution_phase "$value"; then
        errors=""
        validate_understanding_gate
        validate_confirmation_gate
        validate_execution_choice_gate
        [ -z "$errors" ] || die "执行硬门未通过: $errors"
      fi
    fi
    [ "$field" = level ] && { in_list "$value" "$VALID_LEVELS" || die "非法 level ${value}（允许: ${VALID_LEVELS}）"; }
    case "$field" in
      requirements.*) in_list "$value" "$VALID_BOOLEANS" || die "$field 只能是 true/false" ;;
      context.environment) in_list "$value" "$VALID_ENVIRONMENTS" || die "$field 只能是 real/mock/n/a" ;;
      execution.profile) in_list "$value" "$VALID_PROFILES" || die "$field 只能是 standard/small-fix" ;;
      execution.model_policy) in_list "$value" "$VALID_MODEL_POLICIES" || die "execution.model_policy 只能是 off/shadow/canary/balanced" ;;
      execution.model_override) in_list "$value" "$VALID_MODEL_OVERRIDES" || die "execution.model_override 只能是 auto/fast/strong" ;;
      execution.choice_status) die "execution.choice_status 只能由 choose-execution 更新" ;;
      execution.fallback_reason) die "execution.fallback_reason 只能由 choose-execution 的 fallback/reset 命令写入" ;;
      execution.choice_reset_reason) die "$field 只能由 choose-execution 更新" ;;
      execution.plan_sha256) die "execution.plan_sha256 只能由 choose-execution 更新" ;;
    esac
    write_field "$field" "$value"
    if [ "$field" = level ]; then
      if [ "$value" = L4 ]; then
        reset_understanding not-required
      elif [ "$(yget understanding.status)" = not-required ]; then
        reset_understanding pending
      fi
    fi
    echo "✓ ${field} = ${value}（updated=$(date +%F)）" ;;
  complete)
    [ -f "$STATE" ] || die "状态文件不存在，先 init"
    sealed_at="$(yget completion.completed_at)"
    is_empty_value "$sealed_at" || die "任务已封存；不得重复 complete，请用 start <task> <level>"
    validate_completion current
    completion_fingerprint="$(python3 "$PLUGIN_ROOT/scripts/external_agent.py" --fingerprint --cd "$REPO")" || die "无法封存 repository fingerprint"
    write_field completion.completed_at "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    write_field completion.repository_fingerprint "$completion_fingerprint"
    write_field completion.requirements_sha256 "$(requirements_sha256)"
    write_field phase done
    write_field next ""
    echo "✓ 完成门通过（phase=done）" ;;
  check)
    if [ "${2:-}" = --summary ]; then check_summary; else check_state; fi ;;
  *) echo "用法: workflow-state.sh [--repo R] {init|start <task> <level>|suspend <key>|resume <key>|goal <objective>|continue-goal <objective>|choose-execution <single|multi-agent|reset> [reason]|understand <evidence>|confirm <json>|get <field>|set <field> <value>|check|complete}" >&2; exit 2 ;;
esac
