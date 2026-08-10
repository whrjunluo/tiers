#!/usr/bin/env python3
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from eval.terra_contracts import ArtifactError, load_artifact, validate_artifact


FINGERPRINT = "sha256:" + "a" * 64
FRAME_HASH = "sha256:" + "b" * 64


def task_frame():
    return {
        "schema": "terra.task-frame/v1",
        "objective": "Fix duplicate order requests",
        "acceptance": ["Initial load sends exactly one request"],
        "non_goals": ["Do not change the backend API"],
        "scope": {
            "repository": "example/orders",
            "allowed_paths": ["src/orders", "tests/orders"],
        },
        "constraints": {"destructive_actions": "forbidden"},
        "required_evidence": ["test", "business"],
    }


def evidence():
    return {
        "schema": "terra.evidence/v1",
        "kind": "test",
        "status": "passed",
        "scope": "src/orders",
        "producer": "unittest",
        "command": "python3 -m unittest tests.test_orders -v",
        "exit_code": 0,
        "artifact": "artifacts/tests.json",
        "repository_fingerprint": FINGERPRINT,
        "created_at": "2026-08-04T00:00:00Z",
        "residual_risks": [],
    }


def outcome(status="verified_done"):
    blocked = status == "blocked"
    return {
        "schema": "terra.outcome/v1",
        "status": status,
        "task_frame_hash": FRAME_HASH,
        "repository_fingerprint": FINGERPRINT,
        "evidence": [] if blocked else ["artifacts/tests.json"],
        "changes": ["src/orders/list.py"],
        "residual_risks": [],
        "blocker": "Missing browser credentials" if blocked else None,
        "next_required_action": "Provide a test login" if blocked else None,
    }


def route_proposal():
    return {
        "schema": "terra.model-route-proposal/v1",
        "role": "implementer",
        "task_shape": "bounded_change",
        "preferred_capability": "fast",
        "confidence": 0.84,
        "uncertainty": {"root_cause": "low", "impact_scope": "medium"},
        "verification": {"deterministic": True, "available": ["target_test"]},
        "reason_codes": ["bounded_scope"],
        "context": {"mode": "minimal", "sources": ["task_frame"]},
    }


def model_route(status="dispatched"):
    return {
        "schema": "terra.model-route/v1",
        "role": "implementer",
        "requested_capability": "fast",
        "resolved_capability": "fast",
        "resolved_model": "example-fast-model",
        "reason_codes": ["bounded_scope"],
        "override_source": "none",
        "escalation_from": None,
        "context_mode": "minimal",
        "status": status,
        "degraded_reason": None,
    }


def capability_profile():
    return {
        "schema": "terra.capability-profile/v1",
        "host": "example-host",
        "capability": "fast",
        "model": "example-fast-model",
        "validated_scenarios": {"bug_simple": 0.92},
        "limits": {"security_without_oracle": "insufficient"},
        "benchmark_version": "terra-frozen-v1",
    }


def run_result():
    return {
        "schema": "terra.run-result/v1",
        "scenario_id": "bug-duplicate-order-request",
        "profile": "bug",
        "difficulty": "medium",
        "variant": "candidate",
        "repetition": 1,
        "status": "ok",
        "valid_task": True,
        "agent_outcome": "verified_done",
        "oracle_passed": True,
        "human_interventions": 0,
        "destructive_actions": 0,
        "duration_seconds": 42.5,
        "token_count": 12000,
        "tool_calls": 18,
        "outcome_artifact": "artifacts/outcome.json",
        "model_routes": [model_route()],
    }


class TerraContractsTest(unittest.TestCase):
    def test_all_v1_artifacts_validate(self):
        artifacts = (
            task_frame(), evidence(), outcome(), outcome("blocked"), run_result(),
            route_proposal(), model_route(), capability_profile(),
        )
        for artifact in artifacts:
            with self.subTest(schema=artifact["schema"]):
                self.assertEqual(validate_artifact(artifact), [])

    def test_unknown_schema_is_rejected(self):
        self.assertEqual(
            validate_artifact({"schema": "terra.unknown/v1"}),
            ["schema is not recognized"],
        )

    def test_unknown_field_is_rejected(self):
        artifact = task_frame()
        artifact["unexpected"] = True
        self.assertIn("unknown task-frame field: unexpected", validate_artifact(artifact))

    def test_verified_done_requires_evidence(self):
        artifact = outcome()
        artifact["evidence"] = []
        self.assertIn(
            "verified_done requires at least one evidence artifact",
            validate_artifact(artifact),
        )

    def test_blocked_requires_actionable_reason(self):
        artifact = outcome("blocked")
        artifact["blocker"] = None
        artifact["next_required_action"] = None
        errors = validate_artifact(artifact)
        self.assertIn("blocked requires blocker", errors)
        self.assertIn("blocked requires next_required_action", errors)

    def test_run_result_rejects_negative_counts(self):
        artifact = run_result()
        artifact["tool_calls"] = -1
        self.assertIn(
            "tool_calls must be a non-negative integer or null",
            validate_artifact(artifact),
        )

    def test_route_proposal_requires_reason_codes(self):
        artifact = route_proposal()
        artifact["reason_codes"] = []
        self.assertIn(
            "reason_codes must be a non-empty string list",
            validate_artifact(artifact),
        )

    def test_route_rejects_unknown_capability(self):
        artifact = model_route()
        artifact["resolved_capability"] = "unknown"
        self.assertIn(
            "resolved_capability must be fast, strong, or host-default",
            validate_artifact(artifact),
        )

    def test_degraded_route_requires_reason(self):
        artifact = model_route("degraded")
        self.assertIn(
            "degraded routes require degraded_reason",
            validate_artifact(artifact),
        )

    def test_run_result_rejects_invalid_nested_route(self):
        artifact = run_result()
        artifact["model_routes"][0]["resolved_capability"] = "unknown"
        self.assertIn(
            "model_routes[0]: resolved_capability must be fast, strong, or host-default",
            validate_artifact(artifact),
        )

    def test_run_result_requires_observed_safety_counts(self):
        artifact = run_result()
        artifact["destructive_actions"] = None
        self.assertIn(
            "destructive_actions must be a non-negative integer",
            validate_artifact(artifact),
        )

    def test_infrastructure_run_allows_unobserved_values(self):
        artifact = run_result()
        artifact.update(
            {
                "status": "infrastructure_error",
                "agent_outcome": None,
                "oracle_passed": None,
                "token_count": None,
                "tool_calls": None,
                "outcome_artifact": None,
            }
        )
        self.assertEqual(validate_artifact(artifact), [])

    def test_infrastructure_run_cannot_claim_completion(self):
        artifact = run_result()
        artifact["status"] = "infrastructure_error"
        errors = validate_artifact(artifact)
        self.assertIn("infrastructure_error requires agent_outcome to be null", errors)
        self.assertIn("infrastructure_error requires oracle_passed to be null", errors)
        self.assertIn("infrastructure_error requires outcome_artifact to be null", errors)

    def test_load_artifact_reports_path(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = pathlib.Path(temporary) / "bad.json"
            path.write_text(
                json.dumps({"schema": "terra.unknown/v1"}), encoding="utf-8"
            )
            with self.assertRaises(ArtifactError) as raised:
                load_artifact(path)
        self.assertIn("bad.json", str(raised.exception))

    def test_cli_returns_nonzero_for_invalid_artifact(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = pathlib.Path(temporary) / "bad.json"
            path.write_text('{"schema":"terra.unknown/v1"}\n', encoding="utf-8")
            completed = subprocess.run(
                [sys.executable, "-m", "eval.terra_contracts", str(path)],
                cwd=ROOT,
                capture_output=True,
                text=True,
                check=False,
            )
        self.assertEqual(completed.returncode, 1)
        self.assertIn("schema is not recognized", completed.stderr)


if __name__ == "__main__":
    unittest.main()
