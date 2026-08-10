#!/usr/bin/env python3
import contextlib
import io
import json
import pathlib
import sys
import tempfile
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from eval.terra_metrics import build_report, main, render_markdown
from tests.test_terra_contracts import model_route, run_result


def rows():
    success = run_result()
    success["difficulty"] = "simple"
    error_done = {
        **run_result(),
        "repetition": 2,
        "oracle_passed": False,
        "duration_seconds": 25.0,
    }
    blocked = {
        **run_result(),
        "scenario_id": "feature-export-orders",
        "profile": "feature",
        "agent_outcome": "blocked",
        "oracle_passed": False,
        "human_interventions": 1,
        "token_count": 6000,
        "tool_calls": 9,
        "duration_seconds": 20.0,
    }
    infrastructure = {
        **run_result(),
        "scenario_id": "ui-price-card",
        "profile": "ui",
        "status": "infrastructure_error",
        "agent_outcome": None,
        "oracle_passed": None,
        "token_count": None,
        "tool_calls": None,
        "duration_seconds": 5.0,
        "outcome_artifact": None,
    }
    return [success, error_done, blocked, infrastructure]


class TerraMetricsTest(unittest.TestCase):
    def test_vacr_counts_all_valid_entered_tasks(self):
        total = build_report(rows())["variants"]["candidate"]["overall"]
        self.assertEqual(
            total["vacr"],
            {"numerator": 1, "denominator": 4, "rate": 0.25},
        )
        self.assertEqual(
            total["error_done"],
            {"numerator": 1, "denominator": 4, "rate": 0.25},
        )
        self.assertEqual(total["infrastructure_errors"], 1)

    def test_invalid_task_is_excluded(self):
        invalid = {**run_result(), "valid_task": False}
        total = build_report([invalid])["variants"]["candidate"]["overall"]
        self.assertEqual(total["vacr"]["denominator"], 0)
        self.assertIsNone(total["vacr"]["rate"])

    def test_efficiency_uses_observed_values_only(self):
        total = build_report(rows())["variants"]["candidate"]["overall"]
        self.assertEqual(total["mean_token_count"], 10000.0)
        self.assertEqual(total["mean_tool_calls"], 15.0)
        self.assertEqual(total["mean_duration_seconds"], 23.125)
        self.assertEqual(total["mean_human_interventions"], 0.25)

    def test_route_metrics_record_strong_and_degraded_usage(self):
        total = build_report(rows())["variants"]["candidate"]["overall"]
        self.assertEqual(total["model_route_count"], 4)
        self.assertEqual(total["strong_route_count"], 0)
        self.assertEqual(total["degraded_route_count"], 0)
        self.assertEqual(
            total["simple_strong_route_rate"],
            {"numerator": 0, "denominator": 1, "rate": 0.0},
        )

        strong = model_route()
        strong["resolved_capability"] = "strong"
        strong["resolved_model"] = "example-strong-model"
        simple = {**run_result(), "difficulty": "simple", "model_routes": [strong]}
        self.assertEqual(
            build_report([simple])["variants"]["candidate"]["overall"]["simple_strong_route_rate"]["numerator"],
            1,
        )

    def test_profile_breakdown_is_present(self):
        summary = build_report(rows())["variants"]["candidate"]
        self.assertEqual(set(summary["profiles"]), {"bug", "feature", "ui"})
        self.assertEqual(summary["profiles"]["bug"]["vacr"]["denominator"], 2)

    def test_markdown_exposes_raw_counts(self):
        markdown = render_markdown(build_report(rows()))
        self.assertIn("1/4", markdown)
        self.assertIn("Error Done", markdown)
        self.assertIn("Infrastructure errors: 1", markdown)
        self.assertIn("Strong routes", markdown)
        self.assertIn("Simple strong route rate", markdown)

    def test_invalid_row_is_rejected_before_aggregation(self):
        invalid = {**run_result(), "tool_calls": -1}
        with self.assertRaisesRegex(ValueError, "tool_calls"):
            build_report([invalid])

    def test_cli_writes_json_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            for index, row in enumerate(rows(), start=1):
                run_dir = root / f"run-{index:03d}"
                run_dir.mkdir()
                (run_dir / "run-result.json").write_text(
                    json.dumps(row), encoding="utf-8"
                )
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main([str(root)]), 0)
            report = json.loads((root / "terra-report.json").read_text(encoding="utf-8"))
        self.assertEqual(report["schema"], "terra.metrics-report/v1")
        self.assertEqual(report["variants"]["candidate"]["overall"]["vacr"]["numerator"], 1)


if __name__ == "__main__":
    unittest.main()
