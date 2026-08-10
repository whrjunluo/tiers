#!/usr/bin/env python3
import pathlib
import sys
import unittest


ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from eval.terra_routing import resolve_route, validate_host, validate_policy
from tests.test_terra_contracts import route_proposal


HOST = {
    "supports_per_agent_model": True,
    "models": {"fast": "example-fast", "strong": "example-strong"},
}
POLICY = {
    "mode": "balanced",
    "max_strong_dispatches": 2,
    "max_fast_attempts_per_subtask": 2,
    "allow_same_prompt_retry": False,
}
USAGE = {
    "strong_dispatches": 0,
    "strong_escalations": 0,
    "fast_attempts": 1,
    "strategy_changed": True,
    "user_stopped": False,
}


class TerraRoutingTest(unittest.TestCase):
    def test_normal_fast_proposal_resolves_host_model(self):
        route = resolve_route(route_proposal(), host=HOST, policy=POLICY, usage=USAGE)
        self.assertEqual(route["status"], "resolved")
        self.assertEqual(route["resolved_capability"], "fast")
        self.assertEqual(route["resolved_model"], "example-fast")
        self.assertEqual(route["override_source"], "none")

    def test_task_fast_override_is_audited(self):
        proposal = route_proposal()
        proposal["preferred_capability"] = "strong"
        route = resolve_route(
            proposal,
            host=HOST,
            policy=POLICY,
            usage=USAGE,
            override="fast",
            override_source="task",
        )
        self.assertEqual(route["requested_capability"], "fast")
        self.assertEqual(route["override_source"], "task")

    def test_automatic_strong_over_budget_degrades_to_fast(self):
        proposal = route_proposal()
        proposal["preferred_capability"] = "strong"
        route = resolve_route(
            proposal,
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "strong_dispatches": 2},
        )
        self.assertEqual(route["status"], "degraded")
        self.assertEqual(route["resolved_capability"], "fast")
        self.assertEqual(route["degraded_reason"], "strong_budget_exhausted")

    def test_explicit_strong_over_budget_is_blocked(self):
        route = resolve_route(
            route_proposal(),
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "strong_dispatches": 2},
            override="strong",
            override_source="agent",
        )
        self.assertEqual(route["status"], "blocked")
        self.assertEqual(route["degraded_reason"], "strong_budget_exhausted")

    def test_host_without_per_agent_models_degrades_to_default(self):
        route = resolve_route(
            route_proposal(),
            host={"supports_per_agent_model": False, "models": {}},
            policy=POLICY,
            usage=USAGE,
        )
        self.assertEqual(route["status"], "degraded")
        self.assertEqual(route["resolved_capability"], "host-default")
        self.assertEqual(route["degraded_reason"], "per_agent_model_unsupported")

    def test_user_stop_blocks_without_fallback(self):
        route = resolve_route(
            route_proposal(),
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "user_stopped": True},
        )
        self.assertEqual(route["status"], "blocked")
        self.assertEqual(route["degraded_reason"], "user_stopped")

    def test_unchanged_second_fast_attempt_is_blocked(self):
        route = resolve_route(
            route_proposal(),
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "fast_attempts": 2, "strategy_changed": False},
        )
        self.assertEqual(route["status"], "blocked")
        self.assertEqual(route["degraded_reason"], "same_strategy_retry_forbidden")

    def test_direct_strong_is_not_an_escalation_and_second_escalation_blocks(self):
        direct = resolve_route(
            route_proposal(),
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "fast_attempts": 0},
            override="strong",
            override_source="task",
        )
        self.assertIsNone(direct["escalation_from"])

        proposal = route_proposal()
        proposal["preferred_capability"] = "strong"
        repeated = resolve_route(
            proposal,
            host=HOST,
            policy=POLICY,
            usage={**USAGE, "strong_escalations": 1},
        )
        self.assertEqual(repeated["status"], "blocked")
        self.assertEqual(repeated["degraded_reason"], "strong_escalation_limit_reached")

    def test_policy_and_host_reject_invalid_contracts(self):
        self.assertIn("mode must be off, shadow, canary, or balanced", validate_policy({}))
        self.assertIn(
            "models must map only fast and strong to non-empty strings",
            validate_host({"supports_per_agent_model": True, "models": {"fast": ""}}),
        )


if __name__ == "__main__":
    unittest.main()
