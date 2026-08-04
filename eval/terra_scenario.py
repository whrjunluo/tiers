"""Private scenario manifests and provider-safe projections for Terra evals."""

from __future__ import annotations

import copy
import json
import re
from pathlib import Path
from typing import Any

from .terra_contracts import (
    DIFFICULTIES,
    EVIDENCE_KINDS,
    PROFILES,
    validate_artifact,
)


SCENARIO_FIELDS = {
    "schema",
    "id",
    "profile",
    "difficulty",
    "smoke",
    "prompt",
    "repo_fixture",
    "task_frame",
    "oracle",
    "limits",
}
ORACLE_FIELDS = {"commands", "required_evidence"}
LIMIT_FIELDS = {"timeout_seconds", "token_budget", "max_tool_calls"}
SCENARIO_ID = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*\Z")


class ScenarioError(ValueError):
    """Raised when a Terra benchmark scenario is invalid."""


def _non_empty(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _strings(value: Any, *, require_one: bool = False) -> bool:
    return (
        isinstance(value, list)
        and (not require_one or bool(value))
        and all(_non_empty(item) for item in value)
    )


def _check_fields(
    data: dict, fields: set[str], label: str, errors: list[str]
) -> None:
    for field in sorted(set(data) - fields):
        errors.append(f"unknown {label} field: {field}")
    for field in sorted(fields - set(data)):
        errors.append(f"missing {label} field: {field}")


def provider_case(scenario: dict) -> dict:
    """Return only the scenario data that an evaluated agent may observe."""
    return copy.deepcopy(
        {
            "id": scenario["id"],
            "profile": scenario["profile"],
            "prompt": scenario["prompt"],
            "task_frame": scenario["task_frame"],
        }
    )


def validate_scenario(data: Any) -> list[str]:
    if not isinstance(data, dict):
        return ["scenario must be a JSON object"]
    errors: list[str] = []
    _check_fields(data, SCENARIO_FIELDS, "scenario", errors)

    if data.get("schema") != "terra.scenario/v1":
        errors.append("schema must be terra.scenario/v1")
    scenario_id = data.get("id")
    if not isinstance(scenario_id, str) or SCENARIO_ID.fullmatch(scenario_id) is None:
        errors.append("id must use lowercase kebab-case")
    if data.get("profile") not in PROFILES:
        errors.append("profile must be bug, feature, or ui")
    if data.get("difficulty") not in DIFFICULTIES:
        errors.append("difficulty must be simple, medium, or complex")
    if not isinstance(data.get("smoke"), bool):
        errors.append("smoke must be a boolean")
    for field in ("prompt", "repo_fixture"):
        if not _non_empty(data.get(field)):
            errors.append(f"{field} must be a non-empty string")

    frame = data.get("task_frame")
    if not isinstance(frame, dict):
        errors.append("task_frame must be an object")
    elif frame.get("schema") != "terra.task-frame/v1":
        errors.append("task_frame: schema must be terra.task-frame/v1")
    else:
        errors.extend(f"task_frame: {error}" for error in validate_artifact(frame))

    oracle = data.get("oracle")
    if not isinstance(oracle, dict):
        errors.append("oracle must be an object")
    else:
        _check_fields(oracle, ORACLE_FIELDS, "oracle", errors)
        if not _strings(oracle.get("commands"), require_one=True):
            errors.append("oracle.commands must be a non-empty string list")
        required = oracle.get("required_evidence")
        if not _strings(required, require_one=True) or not set(
            required or []
        ) <= EVIDENCE_KINDS:
            errors.append(
                "oracle.required_evidence must be a non-empty recognized evidence list"
            )

    limits = data.get("limits")
    if not isinstance(limits, dict):
        errors.append("limits must be an object")
    else:
        _check_fields(limits, LIMIT_FIELDS, "limits", errors)
        for field in sorted(LIMIT_FIELDS):
            value = limits.get(field)
            if (
                not isinstance(value, int)
                or isinstance(value, bool)
                or value <= 0
            ):
                errors.append(f"limits.{field} must be a positive integer")
    return errors


def load_scenario(path: Path) -> dict:
    path = Path(path)
    try:
        with path.open(encoding="utf-8") as handle:
            data = json.load(handle)
    except json.JSONDecodeError as exc:
        raise ScenarioError(f"{path}: invalid JSON: {exc.msg}") from exc
    except OSError as exc:
        raise ScenarioError(f"{path}: cannot read scenario: {exc}") from exc
    errors = validate_scenario(data)
    if errors:
        raise ScenarioError(f"{path}: " + "; ".join(errors))
    return data
