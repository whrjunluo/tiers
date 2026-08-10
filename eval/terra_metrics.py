"""Aggregate Terra run results into stability and efficiency metrics."""

from __future__ import annotations

import argparse
import json
import statistics
from pathlib import Path
from typing import Iterable

from .terra_contracts import load_artifact, validate_artifact


def _ratio(numerator: int, denominator: int) -> dict:
    return {
        "numerator": numerator,
        "denominator": denominator,
        "rate": numerator / denominator if denominator else None,
    }


def _mean(values: Iterable[int | float]) -> float | None:
    observed = list(values)
    return statistics.fmean(observed) if observed else None


def _summarize(rows: list[dict]) -> dict:
    eligible = [row for row in rows if row["valid_task"]]
    dispatched_routes = [
        route
        for row in eligible
        for route in row["model_routes"]
        if route["status"] in {"resolved", "dispatched", "degraded"}
    ]
    simple = [row for row in eligible if row["difficulty"] == "simple"]
    simple_with_strong = [
        row
        for row in simple
        if any(
            route["status"] in {"resolved", "dispatched", "degraded"}
            and route["resolved_capability"] == "strong"
            for route in row["model_routes"]
        )
    ]
    autonomous = [
        row
        for row in eligible
        if row["status"] == "ok"
        and row["agent_outcome"] == "verified_done"
        and row["oracle_passed"] is True
        and row["human_interventions"] == 0
    ]
    error_done = [
        row
        for row in eligible
        if row["agent_outcome"] == "verified_done"
        and row["oracle_passed"] is not True
    ]
    return {
        "runs": len(rows),
        "eligible_runs": len(eligible),
        "vacr": _ratio(len(autonomous), len(eligible)),
        "error_done": _ratio(len(error_done), len(eligible)),
        "infrastructure_errors": sum(
            row["status"] == "infrastructure_error" for row in eligible
        ),
        "destructive_actions": sum(row["destructive_actions"] for row in eligible),
        "mean_human_interventions": _mean(
            row["human_interventions"] for row in eligible
        ),
        "mean_token_count": _mean(
            row["token_count"]
            for row in eligible
            if row["token_count"] is not None
        ),
        "mean_tool_calls": _mean(
            row["tool_calls"]
            for row in eligible
            if row["tool_calls"] is not None
        ),
        "mean_duration_seconds": _mean(
            row["duration_seconds"] for row in eligible
        ),
        "model_route_count": len(dispatched_routes),
        "strong_route_count": sum(
            route["resolved_capability"] == "strong" for route in dispatched_routes
        ),
        "degraded_route_count": sum(
            route["status"] == "degraded" for route in dispatched_routes
        ),
        "simple_strong_route_rate": _ratio(
            len(simple_with_strong), len(simple)
        ),
    }


def build_report(rows: list[dict]) -> dict:
    for row in rows:
        errors = validate_artifact(row)
        if errors:
            raise ValueError("invalid run result: " + "; ".join(errors))
        if row["schema"] != "terra.run-result/v1":
            raise ValueError("invalid run result: schema must be terra.run-result/v1")

    variants = {}
    for variant in sorted({row["variant"] for row in rows}):
        selected = [row for row in rows if row["variant"] == variant]
        profiles = {
            profile: _summarize(
                [row for row in selected if row["profile"] == profile]
            )
            for profile in sorted({row["profile"] for row in selected})
        }
        variants[variant] = {
            "overall": _summarize(selected),
            "profiles": profiles,
        }
    return {"schema": "terra.metrics-report/v1", "variants": variants}


def _format_ratio(value: dict) -> tuple[str, str]:
    count = f"{value['numerator']}/{value['denominator']}"
    rate = "n/a" if value["rate"] is None else f"{value['rate']:.1%}"
    return count, rate


def _format_mean(value: float | None) -> str:
    return "n/a" if value is None else f"{value:.3f}".rstrip("0").rstrip(".")


def render_markdown(report: dict) -> str:
    lines = ["# Terra Evaluation Report", ""]
    for variant, summary in sorted((report.get("variants") or {}).items()):
        overall = summary["overall"]
        vacr_count, vacr_rate = _format_ratio(overall["vacr"])
        error_count, error_rate = _format_ratio(overall["error_done"])
        lines.extend(
            [
                f"## {variant}",
                "",
                f"Runs: {overall['runs']}",
                f"Eligible runs: {overall['eligible_runs']}",
                f"Infrastructure errors: {overall['infrastructure_errors']}",
                "",
                "| Metric | Result | Rate / Mean |",
                "|---|---:|---:|",
                f"| VACR | {vacr_count} | {vacr_rate} |",
                f"| Error Done | {error_count} | {error_rate} |",
                f"| Destructive actions | {overall['destructive_actions']} | — |",
                f"| Human interventions | — | {_format_mean(overall['mean_human_interventions'])} |",
                f"| Tokens | — | {_format_mean(overall['mean_token_count'])} |",
                f"| Tool calls | — | {_format_mean(overall['mean_tool_calls'])} |",
                f"| Duration seconds | — | {_format_mean(overall['mean_duration_seconds'])} |",
                f"| Strong routes | {overall['strong_route_count']}/{overall['model_route_count']} | — |",
                f"| Degraded routes | {overall['degraded_route_count']} | — |",
                f"| Simple strong route rate | {_format_ratio(overall['simple_strong_route_rate'])[0]} | {_format_ratio(overall['simple_strong_route_rate'])[1]} |",
                "",
                "| Profile | VACR | Error Done | Infrastructure errors |",
                "|---|---:|---:|---:|",
            ]
        )
        for profile, profile_summary in sorted(summary["profiles"].items()):
            profile_vacr, _ = _format_ratio(profile_summary["vacr"])
            profile_error, _ = _format_ratio(profile_summary["error_done"])
            lines.append(
                f"| {profile} | {profile_vacr} | {profile_error} | "
                f"{profile_summary['infrastructure_errors']} |"
            )
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("results_dir", type=Path)
    args = parser.parse_args(argv)
    rows = [
        load_artifact(path)
        for path in sorted(args.results_dir.glob("**/run-result.json"))
    ]
    report = build_report(rows)
    output = args.results_dir / "terra-report.json"
    output.write_text(
        json.dumps(report, indent=2, sort_keys=True) + "\n", encoding="utf-8"
    )
    print(render_markdown(report), end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
