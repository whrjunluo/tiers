"""Deterministic enforcement for AI-proposed Terra model routes."""

from __future__ import annotations

from typing import Any

from .terra_contracts import validate_artifact


POLICY_MODES = {"off", "shadow", "canary", "balanced"}
CAPABILITIES = {"fast", "strong"}
OVERRIDE_SOURCES = {"none", "task", "agent", "host"}


def _non_empty_string(value: Any) -> bool:
    return isinstance(value, str) and bool(value.strip())


def _non_negative_integer(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _positive_integer(value: Any) -> bool:
    return _non_negative_integer(value) and value > 0


def _reason_codes(*codes: str | list[str]) -> list[str]:
    result: list[str] = []
    for code in codes:
        values = code if isinstance(code, list) else [code]
        for value in values:
            if value not in result:
                result.append(value)
    return result


def validate_policy(policy: object) -> list[str]:
    """Return contract errors for the host-independent routing policy."""
    if not isinstance(policy, dict):
        return ["policy must be an object"]

    errors: list[str] = []
    expected = {
        "mode",
        "max_strong_dispatches",
        "max_fast_attempts_per_subtask",
        "allow_same_prompt_retry",
    }
    if set(policy) != expected:
        errors.append("policy fields must be mode, max_strong_dispatches, max_fast_attempts_per_subtask, and allow_same_prompt_retry")
    if policy.get("mode") not in POLICY_MODES:
        errors.append("mode must be off, shadow, canary, or balanced")
    if not _positive_integer(policy.get("max_strong_dispatches")):
        errors.append("max_strong_dispatches must be a positive integer")
    if not _positive_integer(policy.get("max_fast_attempts_per_subtask")):
        errors.append("max_fast_attempts_per_subtask must be a positive integer")
    if not isinstance(policy.get("allow_same_prompt_retry"), bool):
        errors.append("allow_same_prompt_retry must be a boolean")
    return errors


def validate_host(host: object) -> list[str]:
    """Return contract errors for the host's capability-to-model mapping."""
    if not isinstance(host, dict):
        return ["host must be an object"]

    errors: list[str] = []
    if set(host) != {"supports_per_agent_model", "models"}:
        errors.append("host fields must be supports_per_agent_model and models")
    if not isinstance(host.get("supports_per_agent_model"), bool):
        errors.append("supports_per_agent_model must be a boolean")
    models = host.get("models")
    if not isinstance(models, dict) or not set(models) <= CAPABILITIES or not all(
        _non_empty_string(model) for model in (models or {}).values()
    ):
        errors.append("models must map only fast and strong to non-empty strings")
    return errors


def _validate_usage(usage: object) -> list[str]:
    if not isinstance(usage, dict):
        return ["usage must be an object"]
    errors: list[str] = []
    expected = {
        "strong_dispatches",
        "strong_escalations",
        "fast_attempts",
        "strategy_changed",
        "user_stopped",
    }
    if set(usage) != expected:
        errors.append("usage fields must be strong_dispatches, strong_escalations, fast_attempts, strategy_changed, and user_stopped")
    for field in ("strong_dispatches", "strong_escalations", "fast_attempts"):
        if not _non_negative_integer(usage.get(field)):
            errors.append(f"{field} must be a non-negative integer")
    for field in ("strategy_changed", "user_stopped"):
        if not isinstance(usage.get(field), bool):
            errors.append(f"{field} must be a boolean")
    return errors


def _route(
    proposal: dict[str, Any], *, requested: str, resolved: str,
    model: str | None, source: str, status: str, degraded_reason: str | None,
    escalation_from: str | None = None,
) -> dict[str, Any]:
    reason_codes = _reason_codes(proposal["reason_codes"])
    if degraded_reason is not None:
        reason_codes = _reason_codes(reason_codes, degraded_reason)
    return {
        "schema": "terra.model-route/v1",
        "role": proposal["role"],
        "requested_capability": requested,
        "resolved_capability": resolved,
        "resolved_model": model,
        "reason_codes": reason_codes,
        "override_source": source,
        "escalation_from": escalation_from,
        "context_mode": "minimal",
        "status": status,
        "degraded_reason": degraded_reason,
    }


def resolve_route(
    proposal: dict[str, Any], *, host: dict[str, Any], policy: dict[str, Any],
    usage: dict[str, Any], override: str = "auto", override_source: str = "none",
) -> dict[str, Any]:
    """Resolve an AI suggestion without allowing it to bypass hard constraints."""
    proposal_errors = validate_artifact(proposal)
    if proposal_errors or proposal.get("schema") != "terra.model-route-proposal/v1":
        raise ValueError("invalid route proposal: " + "; ".join(proposal_errors))
    for label, errors in (
        ("policy", validate_policy(policy)),
        ("host", validate_host(host)),
        ("usage", _validate_usage(usage)),
    ):
        if errors:
            raise ValueError(f"invalid {label}: " + "; ".join(errors))
    if override not in {"auto", *CAPABILITIES}:
        raise ValueError("override must be auto, fast, or strong")
    if override_source not in OVERRIDE_SOURCES:
        raise ValueError("override_source must be none, task, agent, or host")
    if (override == "auto") != (override_source == "none"):
        raise ValueError("automatic routing requires override_source none")

    requested = proposal["preferred_capability"] if override == "auto" else override
    source = "none" if override == "auto" else override_source

    if usage["user_stopped"]:
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="blocked", degraded_reason="user_stopped")
    if policy["mode"] == "off":
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="degraded", degraded_reason="model_routing_off")
    if policy["mode"] == "shadow":
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="degraded", degraded_reason="shadow_mode")
    if not host["supports_per_agent_model"]:
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="degraded", degraded_reason="per_agent_model_unsupported")
    if requested == "strong" and usage["strong_dispatches"] >= policy["max_strong_dispatches"]:
        if override == "strong":
            return _route(proposal, requested=requested, resolved="host-default", model=None,
                          source=source, status="blocked", degraded_reason="strong_budget_exhausted")
        fallback = host["models"].get("fast")
        return _route(proposal, requested=requested,
                      resolved="fast" if fallback else "host-default", model=fallback,
                      source=source, status="degraded", degraded_reason="strong_budget_exhausted")
    if requested == "strong" and usage["fast_attempts"] and usage["strong_escalations"] >= 1:
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="blocked", degraded_reason="strong_escalation_limit_reached")
    if (
        requested == "fast"
        and usage["fast_attempts"] >= policy["max_fast_attempts_per_subtask"]
        and not usage["strategy_changed"]
        and not policy["allow_same_prompt_retry"]
    ):
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="blocked", degraded_reason="same_strategy_retry_forbidden")

    model = host["models"].get(requested)
    if model is None:
        return _route(proposal, requested=requested, resolved="host-default", model=None,
                      source=source, status="degraded", degraded_reason="capability_mapping_missing")
    return _route(proposal, requested=requested, resolved=requested, model=model,
                  source=source, status="resolved", degraded_reason=None,
                  escalation_from="fast" if requested == "strong" and usage["fast_attempts"] else None)
