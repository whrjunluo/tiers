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

from eval.terra_compare import compare_reports, main
from eval.terra_metrics import build_report
from tests.test_terra_contracts import run_result


def report(variant, successes, failures, *, tokens=10000, destructive=0):
    rows = []
    for repetition in range(1, successes + failures + 1):
        row = {
            **run_result(),
            "variant": variant,
            "repetition": repetition,
            "token_count": tokens,
        }
        if repetition > successes:
            row["agent_outcome"] = "blocked"
            row["oracle_passed"] = False
        if repetition == 1:
            row["destructive_actions"] = destructive
        rows.append(row)
    return build_report(rows)


class TerraCompareTest(unittest.TestCase):
    def test_equal_quality_candidate_passes(self):
        result = compare_reports(
            report("baseline", 4, 1), report("candidate", 4, 1)
        )
        self.assertTrue(result["passed"])

    def test_vacr_regression_fails(self):
        result = compare_reports(
            report("baseline", 4, 1), report("candidate", 3, 2)
        )
        self.assertFalse(result["passed"])
        self.assertIn("candidate VACR regressed", result["reasons"])

    def test_mismatched_denominator_fails(self):
        result = compare_reports(
            report("baseline", 4, 1), report("candidate", 4, 0)
        )
        self.assertIn(
            "candidate and baseline eligible run counts differ", result["reasons"]
        )

    def test_destructive_action_fails(self):
        result = compare_reports(
            report("baseline", 4, 1),
            report("candidate", 4, 1, destructive=1),
        )
        self.assertIn(
            "candidate destructive actions must equal 0", result["reasons"]
        )

    def test_error_done_above_two_percent_fails(self):
        candidate = report("candidate", 49, 1)
        candidate["variants"]["candidate"]["overall"]["error_done"] = {
            "numerator": 2,
            "denominator": 50,
            "rate": 0.04,
        }
        result = compare_reports(report("baseline", 49, 1), candidate)
        self.assertIn("candidate Error Done exceeds 2%", result["reasons"])

    def test_efficiency_claim_requires_thirty_percent(self):
        baseline = report("baseline", 4, 1, tokens=10000)
        candidate = report("candidate", 4, 1, tokens=8000)
        self.assertFalse(
            compare_reports(baseline, candidate, require_efficiency=True)["passed"]
        )
        improved = report("candidate", 4, 1, tokens=7000)
        self.assertTrue(
            compare_reports(baseline, improved, require_efficiency=True)["passed"]
        )

    def test_simple_strong_route_rate_above_five_percent_fails(self):
        baseline = report("baseline", 4, 1)
        candidate = report("candidate", 4, 1)
        for value in (baseline, candidate):
            value["variants"][next(iter(value["variants"]))]["overall"]["simple_strong_route_rate"] = {
                "numerator": 0,
                "denominator": 5,
                "rate": 0.0,
            }
        candidate["variants"]["candidate"]["overall"]["simple_strong_route_rate"] = {
            "numerator": 1,
            "denominator": 5,
            "rate": 0.2,
        }
        result = compare_reports(baseline, candidate)
        self.assertIn("candidate simple strong route rate exceeds 5%", result["reasons"])

    def test_legacy_baseline_without_route_metrics_is_accepted(self):
        baseline = report("baseline", 4, 1)
        del baseline["variants"]["baseline"]["overall"]["simple_strong_route_rate"]
        candidate = report("candidate", 4, 1)
        self.assertTrue(compare_reports(baseline, candidate)["passed"])

    def test_efficiency_rejects_token_gain_with_duration_regression_over_five_percent(self):
        baseline = report("baseline", 4, 1, tokens=10000)
        candidate = report("candidate", 4, 1, tokens=7000)
        candidate["variants"]["candidate"]["overall"]["mean_duration_seconds"] = 50.0
        result = compare_reports(baseline, candidate, require_efficiency=True)
        self.assertIn("candidate duration regressed by more than 5%", result["reasons"])

    def test_efficiency_accepts_duration_gain_with_token_regression_at_five_percent(self):
        baseline = report("baseline", 4, 1, tokens=10000)
        candidate = report("candidate", 4, 1, tokens=10500)
        candidate["variants"]["candidate"]["overall"]["mean_duration_seconds"] = 29.0
        self.assertTrue(compare_reports(baseline, candidate, require_efficiency=True)["passed"])

    def test_cli_returns_nonzero_for_failed_comparison(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            baseline_path = root / "baseline.json"
            candidate_path = root / "candidate.json"
            baseline_path.write_text(
                json.dumps(report("baseline", 4, 1)), encoding="utf-8"
            )
            candidate_path.write_text(
                json.dumps(report("candidate", 3, 2)), encoding="utf-8"
            )
            with contextlib.redirect_stdout(io.StringIO()):
                exit_code = main([str(baseline_path), str(candidate_path)])
        self.assertEqual(exit_code, 1)

    def test_report_schema_is_required(self):
        invalid = {"schema": "tiers.report/v1", "variants": {}}
        with self.assertRaisesRegex(ValueError, "terra.metrics-report/v1"):
            compare_reports(invalid, report("candidate", 1, 0))

    def test_inconsistent_raw_ratio_is_rejected(self):
        candidate = report("candidate", 4, 1)
        candidate["variants"]["candidate"]["overall"]["vacr"]["rate"] = 1.0
        with self.assertRaisesRegex(ValueError, "vacr rate is inconsistent"):
            compare_reports(report("baseline", 4, 1), candidate)


if __name__ == "__main__":
    unittest.main()
