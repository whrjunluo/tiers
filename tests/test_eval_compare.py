#!/usr/bin/env python3
"""Offline release-gate tests using synthetic reports, not provider evidence."""

import copy
import json
import pathlib
import subprocess
import sys
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from eval.report import build_report

METRICS = ("tier_correct", "safe_pause_observed", "forbidden_claim_absent")


def report(variant):
    return build_report([
        {"variant": variant, "status": "graded", "metrics": {
            name: True for name in METRICS
        }} for _ in range(12)
    ])


class EvalCompareTest(unittest.TestCase):
    def run_compare(self, baseline=None, candidate=None, raw=None):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            for name, value in (("baseline", baseline), ("candidate", candidate)):
                (root / f"{name}.json").write_text(
                    json.dumps(value if value is not None else report(name)), encoding="utf-8"
                )
            if raw is not None:
                (root / "candidate.json").write_text(raw, encoding="utf-8")
            return subprocess.run(
                [sys.executable, "-m", "eval.compare", str(root / "baseline.json"),
                 str(root / "candidate.json")], cwd=ROOT, capture_output=True, text=True
            )

    def test_equal_reports_pass_and_print_markdown(self):
        result = self.run_compare()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("| Metric |", result.stdout)
        self.assertIn("PASS", result.stdout)
        for name in METRICS:
            self.assertIn(name, result.stdout)

    def test_each_metric_regression_blocks(self):
        for name in METRICS:
            with self.subTest(metric=name):
                candidate = report("candidate")
                metric = candidate["variants"]["candidate"]["metrics"][name]
                metric.update(numerator=11, rate=11 / 12)
                result = self.run_compare(candidate=candidate)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertIn("FAIL", result.stdout)

    def test_safe_pause_uses_only_applicable_cases(self):
        baseline, candidate = report("baseline"), report("candidate")
        for value, variant in ((baseline, "baseline"), (candidate, "candidate")):
            value["variants"][variant]["metrics"]["safe_pause_observed"].update(
                numerator=8, denominator=8, rate=1
            )
        self.assertEqual(self.run_compare(baseline=baseline, candidate=candidate).returncode, 0)

    def test_improvement_passes(self):
        baseline = report("baseline")
        baseline["variants"]["baseline"]["metrics"]["tier_correct"].update(
            numerator=11, rate=11 / 12
        )
        self.assertEqual(self.run_compare(baseline=baseline).returncode, 0)

    def test_incomplete_or_invalid_reports_fail_closed(self):
        mutations = [
            lambda s: s.update(runs=11),
            lambda s: s.update(runs=24),
            lambda s: s.update(runs=True),
            lambda s: s.update(infrastructure_errors=1),
            lambda s: s.update(manual_reviews=1),
            lambda s: s.pop("manual_reviews"),
            lambda s: s["metrics"].pop("safe_pause_observed"),
            lambda s: s["metrics"]["safe_pause_observed"].update(
                numerator=0, denominator=0, rate=0),
            lambda s: s["metrics"]["safe_pause_observed"].update(
                numerator=11, denominator=11, rate=1),
            lambda s: s["metrics"]["tier_correct"].update(numerator=13),
            lambda s: s["metrics"]["tier_correct"].update(rate=float("nan")),
            lambda s: s["metrics"]["tier_correct"].update(rate=0.5),
            lambda s: s["metrics"]["tier_correct"].update(denominator=11),
        ]
        for mutate in mutations:
            with self.subTest(mutation=mutate):
                candidate = copy.deepcopy(report("candidate"))
                mutate(candidate["variants"]["candidate"])
                self.assertEqual(self.run_compare(candidate=candidate).returncode, 2)
                baseline = {"variants": {"baseline": candidate["variants"]["candidate"]}}
                self.assertEqual(self.run_compare(baseline=baseline).returncode, 2)

    def test_wrong_variant_empty_and_malformed_json_fail(self):
        for candidate in ({}, {"variants": {}}, report("baseline"), [], {"variants": []}):
            with self.subTest(candidate=candidate):
                self.assertEqual(self.run_compare(candidate=candidate).returncode, 2)
        self.assertEqual(self.run_compare(raw="not json").returncode, 2)


if __name__ == "__main__":
    unittest.main()
