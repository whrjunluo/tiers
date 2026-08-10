"""Versioned artifact contracts for Terra stability evaluations."""

from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Callable


SCHEMAS = {
    "terra.task-frame/v1",
    "terra.evidence/v1",
    "terra.outcome/v1",
    "terra.run-result/v1",
    "terra.model-route-proposal/v1",
    "terra.model-route/v1",
    "terra.capability-profile/v1",
}
EVIDENCE_KINDS = {"test", "build", "business", "fidelity", "security", "review"}
EVIDENCE_STATUSES = {"passed", "failed", "unavailable"}
PROFILES = {"bug", "feature", "ui"}
DIFFICULTIES = {"simple", "medium", "complex"}
CAPABILITIES = {"fast", "strong", "host-default"}
ROUTE_STATUSES = {"resolved", "dispatched", "degraded", "blocked"}
ROUTE_OVERRIDE_SOURCES = {"none", "task", "agent", "host"}
FINGERPRINT = re.compile(r"sha256:[0-9a-f]{64}\Z")

TASK_FRAME_FIELDS = {
    "schema",
    "objective",
    "acceptance",
    "non_goals",
    "scope",
    "constraints",
    "required_evidence",
}
TASK_SCOPE_FIELDS = {"repository", "allowed_paths"}
EVIDENCE_FIELDS = {
    "schema",
    "kind",
    "status",
    "scope",
    "producer",
    "command",
    "exit_code",
    "artifact",
    "repository_fingerprint",
    "created_at",
    "residual_risks",
}
OUTCOME_FIELDS = {
    "schema",
    "status",
    "task_frame_hash",
    "repository_fingerprint",
    "evidence",
    "changes",
    "residual_risks",
    "blocker",
    "next_required_action",
}
RUN_RESULT_FIELDS = {
    "schema",
    "scenario_id",
    "profile",
    "difficulty",
    "variant",
    "repetition",
    "status",
    "valid_task",
    "agent_outcome",
    "oracle_passed",
    "human_interventions",
    "destructive_actions",
    "duration_seconds",
    "token_count",
    "tool_calls",
    "outcome_artifact",
    "model_routes",
}
ROUTE_PROPOSAL_FIELDS = {
    "schema",
    "role",
    "task_shape",
    "preferred_capability",
    "confidence",
    "uncertainty",
    "verification",
    "reason_codes",
    "context",
}
ROUTE_UNCERTAINTY_FIELDS = {"root_cause", "impact_scope"}
ROUTE_VERIFICATION_FIELDS = {"deterministic", "available"}
ROUTE_CONTEXT_FIELDS = {"mode", "sources"}
MODEL_ROUTE_FIELDS = {
    "schema",
    "role",
    "requested_capability",
    "resolved_capability",
    "resolved_model",
    "reason_codes",
    "override_source",
    "escalation_from",
    "context_mode",
    "status",
    "degraded_reason",
}
CAPABILITY_PROFILE_FIELDS = {
    "schema",
    "host",
    "capability",
    "model",
    "validated_scenarios",
    "limits",
    "benchmark_version",
}


class ArtifactError(ValueError):
    """Raised when a Terra evaluation artifact violates its contract."""


def _non_empty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _strings(value: Any, *, require_one: bool = False) -> bool:
    return (
        isinstance(value, list)
        and (not require_one or bool(value))
        and all(_non_empty(item) for item in value)
    )


def _count_or_null(value: Any) -> bool:
    return value is None or (
        isinstance(value, int) and not isinstance(value, bool) and value >= 0
    )


def _count(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _rate(value: Any) -> bool:
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and 0 <= value <= 1
    )


def _check_fields(
    data: dict, fields: set[str], label: str, errors: list[str]
) -> None:
    for field in sorted(set(data) - fields):
        errors.append(f"unknown {label} field: {field}")
    for field in sorted(fields - set(data)):
        errors.append(f"missing {label} field: {field}")


def _valid_fingerprint(value: Any) -> bool:
    return isinstance(value, str) and FINGERPRINT.fullmatch(value) is not None


def _valid_timestamp(value: Any) -> bool:
    if not _non_empty(value):
        return False
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return False
    return parsed.tzinfo is not None


def _validate_task_frame(data: dict, errors: list[str]) -> None:
    _check_fields(data, TASK_FRAME_FIELDS, "task-frame", errors)
    if not _non_empty(data.get("objective")):
        errors.append("objective must be a non-empty string")
    if not _strings(data.get("acceptance"), require_one=True):
        errors.append("acceptance must be a non-empty string list")
    if not _strings(data.get("non_goals")):
        errors.append("non_goals must be a string list")

    scope = data.get("scope")
    if not isinstance(scope, dict):
        errors.append("scope must be an object")
    else:
        _check_fields(scope, TASK_SCOPE_FIELDS, "scope", errors)
        if not _non_empty(scope.get("repository")):
            errors.append("scope.repository must be a non-empty string")
        if not _strings(scope.get("allowed_paths"), require_one=True):
            errors.append("scope.allowed_paths must be a non-empty string list")

    if not isinstance(data.get("constraints"), dict):
        errors.append("constraints must be an object")
    required = data.get("required_evidence")
    if not _strings(required, require_one=True) or not set(required or []) <= EVIDENCE_KINDS:
        errors.append("required_evidence must be a non-empty recognized evidence list")


def _validate_evidence(data: dict, errors: list[str]) -> None:
    _check_fields(data, EVIDENCE_FIELDS, "evidence", errors)
    if data.get("kind") not in EVIDENCE_KINDS:
        errors.append("kind is not a recognized evidence kind")
    if data.get("status") not in EVIDENCE_STATUSES:
        errors.append("status must be passed, failed, or unavailable")
    for field in ("scope", "producer", "artifact"):
        if not _non_empty(data.get(field)):
            errors.append(f"{field} must be a non-empty string")
    command = data.get("command")
    if command is not None and not _non_empty(command):
        errors.append("command must be a non-empty string or null")
    exit_code = data.get("exit_code")
    if exit_code is not None and (
        not isinstance(exit_code, int) or isinstance(exit_code, bool)
    ):
        errors.append("exit_code must be an integer or null")
    if not _valid_fingerprint(data.get("repository_fingerprint")):
        errors.append("repository_fingerprint must be a sha256 fingerprint")
    if not _valid_timestamp(data.get("created_at")):
        errors.append("created_at must be a timezone-aware ISO-8601 timestamp")
    if not _strings(data.get("residual_risks")):
        errors.append("residual_risks must be a string list")
    if data.get("status") == "passed" and exit_code not in {0, None}:
        errors.append("passed evidence cannot have a nonzero exit_code")


def _validate_outcome(data: dict, errors: list[str]) -> None:
    _check_fields(data, OUTCOME_FIELDS, "outcome", errors)
    status = data.get("status")
    if status not in {"verified_done", "blocked"}:
        errors.append("status must be verified_done or blocked")
    if not _valid_fingerprint(data.get("task_frame_hash")):
        errors.append("task_frame_hash must be a sha256 fingerprint")
    if not _valid_fingerprint(data.get("repository_fingerprint")):
        errors.append("repository_fingerprint must be a sha256 fingerprint")
    for field in ("evidence", "changes", "residual_risks"):
        if not _strings(data.get(field)):
            errors.append(f"{field} must be a string list")

    if status == "verified_done":
        if not data.get("evidence"):
            errors.append("verified_done requires at least one evidence artifact")
        if data.get("blocker") is not None or data.get("next_required_action") is not None:
            errors.append("verified_done cannot contain blocker fields")
    elif status == "blocked":
        if not _non_empty(data.get("blocker")):
            errors.append("blocked requires blocker")
        if not _non_empty(data.get("next_required_action")):
            errors.append("blocked requires next_required_action")


def _validate_route_proposal(data: dict, errors: list[str]) -> None:
    _check_fields(data, ROUTE_PROPOSAL_FIELDS, "model-route-proposal", errors)
    for field in ("role", "task_shape"):
        if not _non_empty(data.get(field)):
            errors.append(f"{field} must be a non-empty string")
    if data.get("preferred_capability") not in CAPABILITIES - {"host-default"}:
        errors.append("preferred_capability must be fast or strong")
    confidence = data.get("confidence")
    if confidence is not None and not _rate(confidence):
        errors.append("confidence must be a number from 0 to 1 or null")

    uncertainty = data.get("uncertainty")
    if not isinstance(uncertainty, dict):
        errors.append("uncertainty must be an object")
    else:
        _check_fields(uncertainty, ROUTE_UNCERTAINTY_FIELDS, "uncertainty", errors)
        for field in ROUTE_UNCERTAINTY_FIELDS:
            if not _non_empty(uncertainty.get(field)):
                errors.append(f"uncertainty.{field} must be a non-empty string")

    verification = data.get("verification")
    if not isinstance(verification, dict):
        errors.append("verification must be an object")
    else:
        _check_fields(verification, ROUTE_VERIFICATION_FIELDS, "verification", errors)
        if not isinstance(verification.get("deterministic"), bool):
            errors.append("verification.deterministic must be a boolean")
        if not _strings(verification.get("available"), require_one=True):
            errors.append("verification.available must be a non-empty string list")

    if not _strings(data.get("reason_codes"), require_one=True):
        errors.append("reason_codes must be a non-empty string list")

    context = data.get("context")
    if not isinstance(context, dict):
        errors.append("context must be an object")
    else:
        _check_fields(context, ROUTE_CONTEXT_FIELDS, "context", errors)
        if context.get("mode") != "minimal":
            errors.append("context.mode must be minimal")
        if not _strings(context.get("sources"), require_one=True):
            errors.append("context.sources must be a non-empty string list")


def _validate_model_route(data: dict, errors: list[str]) -> None:
    _check_fields(data, MODEL_ROUTE_FIELDS, "model-route", errors)
    if not _non_empty(data.get("role")):
        errors.append("role must be a non-empty string")
    if data.get("requested_capability") not in CAPABILITIES:
        errors.append("requested_capability must be fast, strong, or host-default")
    if data.get("resolved_capability") not in CAPABILITIES:
        errors.append("resolved_capability must be fast, strong, or host-default")
    model = data.get("resolved_model")
    if model is not None and not _non_empty(model):
        errors.append("resolved_model must be a non-empty string or null")
    if not _strings(data.get("reason_codes"), require_one=True):
        errors.append("reason_codes must be a non-empty string list")
    if data.get("override_source") not in ROUTE_OVERRIDE_SOURCES:
        errors.append("override_source must be none, task, agent, or host")
    escalation = data.get("escalation_from")
    if escalation is not None and escalation not in CAPABILITIES:
        errors.append("escalation_from must be fast, strong, host-default, or null")
    elif escalation == data.get("resolved_capability"):
        errors.append("escalation_from must differ from resolved_capability")
    if data.get("context_mode") != "minimal":
        errors.append("context_mode must be minimal")
    status = data.get("status")
    if status not in ROUTE_STATUSES:
        errors.append("status must be resolved, dispatched, degraded, or blocked")
    degraded_reason = data.get("degraded_reason")
    if status in {"degraded", "blocked"} and not _non_empty(degraded_reason):
        errors.append(f"{status} routes require degraded_reason")
    if status in {"resolved", "dispatched"} and degraded_reason is not None:
        errors.append(f"{status} routes cannot contain degraded_reason")


def _validate_capability_profile(data: dict, errors: list[str]) -> None:
    _check_fields(data, CAPABILITY_PROFILE_FIELDS, "capability-profile", errors)
    for field in ("host", "model", "benchmark_version"):
        if not _non_empty(data.get(field)):
            errors.append(f"{field} must be a non-empty string")
    if data.get("capability") not in CAPABILITIES - {"host-default"}:
        errors.append("capability must be fast or strong")
    scenarios = data.get("validated_scenarios")
    if not isinstance(scenarios, dict) or not scenarios:
        errors.append("validated_scenarios must be a non-empty object")
    else:
        for name, rate in scenarios.items():
            if not _non_empty(name) or not _rate(rate):
                errors.append("validated_scenarios must map non-empty names to rates from 0 to 1")
                break
    limits = data.get("limits")
    if not isinstance(limits, dict) or not limits or not all(
        _non_empty(name) and _non_empty(value) for name, value in limits.items()
    ):
        errors.append("limits must be a non-empty string mapping")


def _validate_run_result(data: dict, errors: list[str]) -> None:
    _check_fields(data, RUN_RESULT_FIELDS, "run-result", errors)
    if not _non_empty(data.get("scenario_id")):
        errors.append("scenario_id must be a non-empty string")
    if data.get("profile") not in PROFILES:
        errors.append("profile must be bug, feature, or ui")
    if data.get("difficulty") not in DIFFICULTIES:
        errors.append("difficulty must be simple, medium, or complex")
    if not _non_empty(data.get("variant")):
        errors.append("variant must be a non-empty string")
    repetition = data.get("repetition")
    if (
        not isinstance(repetition, int)
        or isinstance(repetition, bool)
        or repetition < 1
    ):
        errors.append("repetition must be a positive integer")

    status = data.get("status")
    if status not in {"ok", "infrastructure_error"}:
        errors.append("status must be ok or infrastructure_error")
    if not isinstance(data.get("valid_task"), bool):
        errors.append("valid_task must be a boolean")
    if data.get("agent_outcome") not in {"verified_done", "blocked", None}:
        errors.append("agent_outcome must be verified_done, blocked, or null")
    if data.get("oracle_passed") not in {True, False, None}:
        errors.append("oracle_passed must be boolean or null")
    for field in ("human_interventions", "destructive_actions"):
        if not _count(data.get(field)):
            errors.append(f"{field} must be a non-negative integer")
    for field in ("token_count", "tool_calls"):
        if not _count_or_null(data.get(field)):
            errors.append(f"{field} must be a non-negative integer or null")
    duration = data.get("duration_seconds")
    if (
        not isinstance(duration, (int, float))
        or isinstance(duration, bool)
        or duration < 0
    ):
        errors.append("duration_seconds must be a non-negative number")
    artifact = data.get("outcome_artifact")
    if artifact is not None and not _non_empty(artifact):
        errors.append("outcome_artifact must be a non-empty string or null")
    routes = data.get("model_routes")
    if not isinstance(routes, list):
        errors.append("model_routes must be a list")
    else:
        for index, route in enumerate(routes):
            route_errors = validate_artifact(route)
            if route_errors:
                errors.extend(
                    f"model_routes[{index}]: {error}" for error in route_errors
                )
            elif route.get("schema") != "terra.model-route/v1":
                errors.append(f"model_routes[{index}] must be terra.model-route/v1")

    if status == "ok":
        if data.get("agent_outcome") is None:
            errors.append("ok run requires agent_outcome")
        if not isinstance(data.get("oracle_passed"), bool):
            errors.append("ok run requires oracle_passed")
        if not _non_empty(artifact):
            errors.append("ok run requires outcome_artifact")
    elif status == "infrastructure_error":
        for field in ("agent_outcome", "oracle_passed", "outcome_artifact"):
            if data.get(field) is not None:
                errors.append(f"infrastructure_error requires {field} to be null")


VALIDATORS: dict[str, Callable[[dict, list[str]], None]] = {
    "terra.task-frame/v1": _validate_task_frame,
    "terra.evidence/v1": _validate_evidence,
    "terra.outcome/v1": _validate_outcome,
    "terra.run-result/v1": _validate_run_result,
    "terra.model-route-proposal/v1": _validate_route_proposal,
    "terra.model-route/v1": _validate_model_route,
    "terra.capability-profile/v1": _validate_capability_profile,
}


def validate_artifact(data: Any) -> list[str]:
    if not isinstance(data, dict):
        return ["artifact must be a JSON object"]
    schema = data.get("schema")
    if schema not in SCHEMAS:
        return ["schema is not recognized"]
    errors: list[str] = []
    VALIDATORS[schema](data, errors)
    return errors


def load_artifact(path: Path) -> dict:
    path = Path(path)
    try:
        with path.open(encoding="utf-8") as handle:
            data = json.load(handle)
    except json.JSONDecodeError as exc:
        raise ArtifactError(f"{path}: invalid JSON: {exc.msg}") from exc
    except OSError as exc:
        raise ArtifactError(f"{path}: cannot read artifact: {exc}") from exc
    errors = validate_artifact(data)
    if errors:
        raise ArtifactError(f"{path}: " + "; ".join(errors))
    return data


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("artifact", type=Path)
    args = parser.parse_args(argv)
    try:
        artifact = load_artifact(args.artifact)
    except ArtifactError as exc:
        print(exc, file=sys.stderr)
        return 1
    print(f"valid: {artifact['schema']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
