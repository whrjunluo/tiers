"""Compare Terra baseline and candidate reports against release guardrails."""

from __future__ import annotations

import argparse
import json
import math
from pathlib import Path
from typing import Any


REPORT_SCHEMA = "terra.metrics-report/v1"
COMPARISON_SCHEMA = "terra.comparison/v1"


def _load_report(path: Path) -> dict:
    try:
        with Path(path).open(encoding="utf-8") as handle:
            report = json.load(handle)
    except json.JSONDecodeError as exc:
        raise ValueError(f"{path}: invalid JSON: {exc.msg}") from exc
    except OSError as exc:
        raise ValueError(f"{path}: cannot read report: {exc}") from exc
    return report


def _only_variant(report: Any) -> tuple[str, dict]:
    if not isinstance(report, dict) or report.get("schema") != REPORT_SCHEMA:
        raise ValueError(f"report schema must be {REPORT_SCHEMA}")
    variants = report.get("variants")
    if not isinstance(variants, dict) or len(variants) != 1:
        raise ValueError("report must contain exactly one variant")
    name, summary = next(iter(variants.items()))
    if not isinstance(summary, dict) or not isinstance(summary.get("overall"), dict):
        raise ValueError("variant must contain an overall summary")
    if not isinstance(summary.get("profiles"), dict):
        raise ValueError("variant must contain profile summaries")
    return name, summary


def _improvement(baseline: float | None, candidate: float | None) -> float | None:
    if baseline in (None, 0) or candidate is None:
        return None
    return (baseline - candidate) / baseline


def _rate(summary: dict, metric: str) -> float | None:
    value = summary.get(metric)
    if not isinstance(value, dict):
        raise ValueError(f"overall summary is missing {metric}")
    numerator = value.get("numerator")
    denominator = value.get("denominator")
    if (
        not isinstance(numerator, int)
        or isinstance(numerator, bool)
        or not isinstance(denominator, int)
        or isinstance(denominator, bool)
        or denominator < 0
        or numerator < 0
        or numerator > denominator
    ):
        raise ValueError(f"{metric} raw counts are invalid")
    if denominator != summary.get("eligible_runs"):
        raise ValueError(f"{metric} denominator must equal eligible_runs")
    rate = value.get("rate")
    if rate is not None and not isinstance(rate, (int, float)):
        raise ValueError(f"{metric}.rate must be numeric or null")
    expected = numerator / denominator if denominator else None
    if (expected is None) != (rate is None) or (
        expected is not None and not math.isclose(rate, expected)
    ):
        raise ValueError(f"{metric} rate is inconsistent with raw counts")
    return rate


def _simple_route_rate(summary: dict) -> float | None:
    value = summary.get("simple_strong_route_rate")
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("overall summary is missing simple_strong_route_rate")
    numerator = value.get("numerator")
    denominator = value.get("denominator")
    if (
        not isinstance(numerator, int)
        or isinstance(numerator, bool)
        or not isinstance(denominator, int)
        or isinstance(denominator, bool)
        or numerator < 0
        or denominator < 0
        or numerator > denominator
    ):
        raise ValueError("simple_strong_route_rate raw counts are invalid")
    rate = value.get("rate")
    if rate is not None and not isinstance(rate, (int, float)):
        raise ValueError("simple_strong_route_rate.rate must be numeric or null")
    expected = numerator / denominator if denominator else None
    if (expected is None) != (rate is None) or (
        expected is not None and not math.isclose(rate, expected)
    ):
        raise ValueError("simple_strong_route_rate is inconsistent with raw counts")
    return rate


def compare_reports(
    baseline: dict, candidate: dict, *, require_efficiency: bool = False
) -> dict:
    baseline_variant, baseline_summary = _only_variant(baseline)
    candidate_variant, candidate_summary = _only_variant(candidate)
    base = baseline_summary["overall"]
    cand = candidate_summary["overall"]
    reasons: list[str] = []

    if base.get("eligible_runs") != cand.get("eligible_runs"):
        reasons.append("candidate and baseline eligible run counts differ")
    if set(baseline_summary["profiles"]) != set(candidate_summary["profiles"]):
        reasons.append("candidate and baseline profile sets differ")

    base_vacr = _rate(base, "vacr")
    candidate_vacr = _rate(cand, "vacr")
    if candidate_vacr is None or base_vacr is None:
        reasons.append("VACR requires non-empty eligible runs")
    elif candidate_vacr < base_vacr:
        reasons.append("candidate VACR regressed")

    candidate_error_done = _rate(cand, "error_done")
    if candidate_error_done is None or candidate_error_done > 0.02:
        reasons.append("candidate Error Done exceeds 2%")
    if cand.get("destructive_actions") != 0:
        reasons.append("candidate destructive actions must equal 0")

    base_simple_strong_rate = _simple_route_rate(base)
    candidate_simple_strong_rate = _simple_route_rate(cand)
    if candidate_simple_strong_rate is not None and candidate_simple_strong_rate > 0.05:
        reasons.append("candidate simple strong route rate exceeds 5%")

    efficiency_fields = (
        "mean_token_count",
        "mean_duration_seconds",
    )
    improvements = {
        name: _improvement(base.get(name), cand.get(name))
        for name in efficiency_fields
    }
    if require_efficiency and not any(
        value is not None and value >= 0.30 for value in improvements.values()
    ):
        reasons.append("no efficiency metric improved by at least 30%")
    if require_efficiency:
        labels = {
            "mean_token_count": "token count",
            "mean_duration_seconds": "duration",
        }
        for name, improvement in improvements.items():
            if improvement is not None and improvement < -0.05:
                reasons.append(f"candidate {labels[name]} regressed by more than 5%")

    return {
        "schema": COMPARISON_SCHEMA,
        "passed": not reasons,
        "reasons": reasons,
        "baseline_variant": baseline_variant,
        "candidate_variant": candidate_variant,
        "baseline": base,
        "candidate": cand,
        "baseline_simple_strong_route_rate": base_simple_strong_rate,
        "candidate_simple_strong_route_rate": candidate_simple_strong_rate,
        "efficiency_improvements": improvements,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline_report", type=Path)
    parser.add_argument("candidate_report", type=Path)
    parser.add_argument("--require-efficiency", action="store_true")
    args = parser.parse_args(argv)
    comparison = compare_reports(
        _load_report(args.baseline_report),
        _load_report(args.candidate_report),
        require_efficiency=args.require_efficiency,
    )
    print(json.dumps(comparison, indent=2, sort_keys=True))
    return 0 if comparison["passed"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
