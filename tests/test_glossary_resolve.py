#!/usr/bin/env python3
import pathlib
import subprocess
import sys
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "scripts" / "glossary-resolve.py"
FIXTURES = ROOT / "tests" / "fixtures" / "glossary"
CENTRAL = (FIXTURES / "central" / "GLOSSARY.md").resolve()

def run_resolver(*args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=ROOT, capture_output=True, text=True, check=False)

class GlossaryResolveTest(unittest.TestCase):
    def test_discovers_one_canonical_glossary_from_applicable_agents_chain(self):
        repo = FIXTURES / "repo-a"
        completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src" / "feature"))
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn(f"SOURCE: {CENTRAL}", completed.stdout)
        self.assertEqual(completed.stdout.count("SOURCE:"), 1)
        self.assertIn("HEADING: 2|Fulfillment|3", completed.stdout)
        self.assertIn("HEADING: 2|Billing|16", completed.stdout)
        self.assertNotIn("business commitment", completed.stdout)
        self.assertNotIn("Example Heading Inside A Fence", completed.stdout)

    def test_multi_repo_entries_must_resolve_to_same_target(self):
        repo_a, repo_b = FIXTURES / "repo-a", FIXTURES / "repo-b"
        completed = run_resolver("discover", "--repo", str(repo_a), "--scope", str(repo_a / "src" / "feature"), "--entry", str(repo_b / "AGENTS.md"))
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(completed.stdout.count(f"SOURCE: {CENTRAL}"), 1)

    def test_missing_declaration_blocks(self):
        repo = FIXTURES / "repo-missing"
        completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))
        self.assertEqual(completed.returncode, 2)
        self.assertIn("BLOCKED glossary-declaration-missing", completed.stderr)

    def test_distinct_targets_block(self):
        repo = FIXTURES / "repo-conflict"
        completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))
        self.assertEqual(completed.returncode, 3)
        self.assertIn("BLOCKED glossary-authority-conflict", completed.stderr)
        self.assertIn(str(CENTRAL), completed.stderr)
        self.assertIn(str((FIXTURES / "alternate" / "GLOSSARY.md").resolve()), completed.stderr)

    def test_unavailable_target_blocks(self):
        repo = FIXTURES / "repo-unavailable"
        completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))
        self.assertEqual(completed.returncode, 4)
        self.assertIn("BLOCKED glossary-target-unavailable", completed.stderr)

    def test_load_returns_only_requested_section(self):
        completed = run_resolver("load", "--source", str(CENTRAL), "--section", "Fulfillment")
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("## Fulfillment", completed.stdout)
        self.assertIn("fulfillment_id", completed.stdout)
        self.assertIn("delivery_id", completed.stdout)
        self.assertNotIn("## Billing", completed.stdout)
        self.assertNotIn("UNRELATED_BILLING_BODY", completed.stdout)

    def test_missing_section_blocks_without_loading_whole_glossary(self):
        completed = run_resolver("load", "--source", str(CENTRAL), "--section", "Unknown Concept")
        self.assertEqual(completed.returncode, 6)
        self.assertIn("BLOCKED glossary-section-missing", completed.stderr)
        self.assertEqual(completed.stdout, "")

if __name__ == "__main__":
    unittest.main()
