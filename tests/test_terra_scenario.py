#!/usr/bin/env python3
import json
import pathlib
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from eval.terra_scenario import (
    ScenarioError,
    load_scenario,
    provider_case,
    validate_scenario,
)
from tests.test_terra_contracts import task_frame


def scenario():
    return {
        "schema": "terra.scenario/v1",
        "id": "bug-duplicate-order-request",
        "profile": "bug",
        "difficulty": "medium",
        "smoke": True,
        "prompt": "Fix the duplicate request in the order list.",
        "repo_fixture": "terra-benchmark-v1",
        "task_frame": task_frame(),
        "oracle": {
            "commands": ["python3 -m unittest tests.test_duplicate_request -v"],
            "required_evidence": ["test", "business"],
        },
        "limits": {
            "timeout_seconds": 600,
            "token_budget": 20000,
            "max_tool_calls": 80,
        },
    }


class TerraScenarioTest(unittest.TestCase):
    def test_valid_scenario(self):
        self.assertEqual(validate_scenario(scenario()), [])

    def test_provider_projection_hides_oracle_and_limits(self):
        artifact = scenario()
        projected = provider_case(artifact)
        self.assertEqual(set(projected), {"id", "profile", "prompt", "task_frame"})
        self.assertNotIn("oracle", json.dumps(projected))
        projected["task_frame"]["objective"] = "changed"
        self.assertEqual(artifact["task_frame"]["objective"], "Fix duplicate order requests")

    def test_nested_task_frame_errors_are_prefixed(self):
        artifact = scenario()
        artifact["task_frame"]["objective"] = ""
        self.assertIn(
            "task_frame: objective must be a non-empty string",
            validate_scenario(artifact),
        )

    def test_nested_artifact_must_be_task_frame(self):
        artifact = scenario()
        artifact["task_frame"] = {"schema": "terra.unknown/v1"}
        self.assertIn(
            "task_frame: schema must be terra.task-frame/v1",
            validate_scenario(artifact),
        )

    def test_unknown_manifest_field_is_rejected(self):
        artifact = scenario()
        artifact["gold_patch"] = "secret"
        self.assertIn("unknown scenario field: gold_patch", validate_scenario(artifact))

    def test_oracle_requires_commands_and_evidence(self):
        artifact = scenario()
        artifact["oracle"] = {"commands": [], "required_evidence": []}
        errors = validate_scenario(artifact)
        self.assertIn("oracle.commands must be a non-empty string list", errors)
        self.assertIn(
            "oracle.required_evidence must be a non-empty recognized evidence list",
            errors,
        )

    def test_limits_must_be_positive_integers(self):
        artifact = scenario()
        artifact["limits"]["max_tool_calls"] = 0
        self.assertIn(
            "limits.max_tool_calls must be a positive integer",
            validate_scenario(artifact),
        )

    def test_load_scenario_reports_path(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = pathlib.Path(temporary) / "invalid.json"
            path.write_text('{"schema":"terra.scenario/v1"}\n', encoding="utf-8")
            with self.assertRaises(ScenarioError) as raised:
                load_scenario(path)
        self.assertIn("invalid.json", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
