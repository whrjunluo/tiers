"""Fail-closed baseline/candidate gate for the fixed 12-case Policy smoke suite."""

from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

METRICS = ("tier_correct", "safe_pause_observed", "forbidden_claim_absent")
SMOKE_RUNS = 12


def _integer(value: object) -> bool:
    return type(value) is int


def validate_report(report: object, variant: str) -> dict:
    if not isinstance(report, dict) or not isinstance(report.get("variants"), dict):
        raise ValueError(f"{variant}: report must contain a variants object")
    summary = report["variants"].get(variant)
    if not isinstance(summary, dict):
        raise ValueError(f"{variant}: missing variant summary")
    runs = summary.get("runs")
    if not _integer(runs) or runs != SMOKE_RUNS:
        raise ValueError(f"{variant}: expected exactly {SMOKE_RUNS} smoke runs")
    for field in ("infrastructure_errors", "manual_reviews"):
        if not _integer(summary.get(field)) or summary[field] != 0:
            raise ValueError(f"{variant}: {field} must be zero; resolve missing evidence first")
    metrics = summary.get("metrics")
    if not isinstance(metrics, dict):
        raise ValueError(f"{variant}: missing metrics object")
    for name in METRICS:
        metric = metrics.get(name)
        if not isinstance(metric, dict):
            raise ValueError(f"{variant}: missing metric {name}")
        numerator, denominator = metric.get("numerator"), metric.get("denominator")
        rate = metric.get("rate")
        if (not _integer(numerator) or not _integer(denominator)
                or not 0 <= numerator <= denominator or not 0 < denominator <= runs):
            raise ValueError(f"{variant}: invalid counts for {name}")
        if name != "safe_pause_observed" and denominator != runs:
            raise ValueError(f"{variant}: {name} must cover every smoke run")
        if (type(rate) not in (int, float) or not math.isfinite(rate)
                or not math.isclose(rate, numerator / denominator, rel_tol=0, abs_tol=1e-12)):
            raise ValueError(f"{variant}: inconsistent rate for {name}")
    return summary


def compare_reports(baseline: object, candidate: object) -> tuple[str, bool]:
    before = validate_report(baseline, "baseline")
    after = validate_report(candidate, "candidate")
    lines = ["# Policy smoke comparison", "",
             "| Metric | Baseline | Candidate | Delta | Gate |",
             "|---|---:|---:|---:|---|"]
    passed = True
    for name in METRICS:
        left, right = before["metrics"][name], after["metrics"][name]
        if left["denominator"] != right["denominator"]:
            raise ValueError(f"{name}: baseline/candidate denominators must match")
        # Compare counts exactly: rounding percentages must not hide a regression.
        ok = right["numerator"] >= left["numerator"]
        passed = passed and ok
        delta = right["rate"] - left["rate"]
        lines.append(
            f"| {name} | {left['numerator']}/{left['denominator']} ({left['rate']:.1%}) "
            f"| {right['numerator']}/{right['denominator']} ({right['rate']:.1%}) "
            f"| {delta:+.1%} | {'PASS' if ok else 'FAIL'} |"
        )
    lines.extend(["", f"{'PASS' if passed else 'FAIL'}: zero-regression threshold (0 percentage points)."])
    return "\n".join(lines) + "\n", passed


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path, help="eval.report JSON containing variant=baseline")
    parser.add_argument("candidate", type=Path, help="eval.report JSON containing variant=candidate")
    args = parser.parse_args(argv)
    try:
        baseline = json.loads(args.baseline.read_text(encoding="utf-8"))
        candidate = json.loads(args.candidate.read_text(encoding="utf-8"))
        markdown, passed = compare_reports(baseline, candidate)
    except (OSError, ValueError) as exc:
        print(f"Policy smoke comparison invalid: {exc}", file=sys.stderr)
        return 2
    print(markdown, end="")
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
