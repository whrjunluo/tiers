#!/usr/bin/env python3
import pathlib
import subprocess
import sys
import tempfile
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

    def test_discover_ignores_shorter_backticks_inside_longer_fence(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            (repo / "src" / "README.md").write_text("", encoding="utf-8")
            glossary = root / "GLOSSARY.md"
            glossary.write_text(
                "# Product Terms\n\n"
                "````\n"
                "```md\n"
                "## Fake Heading\n"
                "Ubiquitous Language: ./fake.md\n"
                "```\n"
                "````\n\n"
                "## Real Heading\n"
                "Visible definition.\n",
                encoding="utf-8",
            )
            (repo / "AGENTS.md").write_text(
                f"Ubiquitous Language: {glossary}\n",
                encoding="utf-8",
            )

            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn(f"SOURCE: {glossary.resolve()}", completed.stdout)
        self.assertIn("HEADING: 2|Real Heading|10", completed.stdout)
        self.assertNotIn("Fake Heading", completed.stdout)
        self.assertNotIn("fake.md", completed.stdout)

    def test_load_ignores_indented_fake_heading_until_matching_long_fence_closes(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = pathlib.Path(tmp) / "GLOSSARY.md"
            source.write_text(
                "  ~~~~\n"
                "  ## Fake Heading\n"
                "  ~~~\n"
                "~~~~ extra\n"
                "## Real Heading\n"
                "Visible definition.\n"
                "~~~~\n"
                "## Another Heading\n"
                "Shown after closure.\n",
                encoding="utf-8",
            )

            completed = run_resolver("load", "--source", str(source), "--section", "Another Heading")

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("## Another Heading", completed.stdout)
        self.assertNotIn("Fake Heading", completed.stdout)
        self.assertNotIn("Real Heading", completed.stdout)

    def test_discover_treats_mixed_backtick_tilde_run_as_backtick_info_string(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            glossary = root / "GLOSSARY.md"
            glossary.write_text(
                "# Product Terms\n\n"
                "```~~~\n"
                "## Fake Heading\n"
                "```\n\n"
                "## Real Heading\n"
                "Visible definition.\n",
                encoding="utf-8",
            )
            (repo / "AGENTS.md").write_text(f"Ubiquitous Language: {glossary}\n", encoding="utf-8")

            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("HEADING: 2|Real Heading|7", completed.stdout)
        self.assertNotIn("Fake Heading", completed.stdout)

    def test_discover_treats_mixed_tilde_backtick_run_as_tilde_info_string(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            glossary = root / "GLOSSARY.md"
            glossary.write_text(
                "# Product Terms\n\n"
                "~~~```\n"
                "## Fake Heading\n"
                "~~~\n\n"
                "## Real Heading\n"
                "Visible definition.\n",
                encoding="utf-8",
            )
            (repo / "AGENTS.md").write_text(f"Ubiquitous Language: {glossary}\n", encoding="utf-8")

            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))

        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertIn("HEADING: 2|Real Heading|7", completed.stdout)
        self.assertNotIn("Fake Heading", completed.stdout)

    def test_invalid_utf8_in_load_source_blocks_as_target_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            source = pathlib.Path(tmp) / "bad.md"
            source.write_bytes(b"## Heading\n\xff\n")

            completed = run_resolver("load", "--source", str(source), "--section", "Heading")

        self.assertEqual(completed.returncode, 4)
        self.assertIn("BLOCKED glossary-target-unavailable", completed.stderr)

    def test_invalid_utf8_in_explicit_entry_blocks_as_input_invalid(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            entry = root / "bad-agents.md"
            entry.write_bytes(b"Ubiquitous Language: ./GLOSSARY.md\n\xff\n")

            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"), "--entry", str(entry))

        self.assertEqual(completed.returncode, 5)
        self.assertIn("BLOCKED glossary-input-invalid", completed.stderr)

    def test_invalid_utf8_in_declared_target_blocks_as_target_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            glossary = root / "GLOSSARY.md"
            glossary.write_bytes(b"## Heading\n\xff\n")
            (repo / "AGENTS.md").write_text(f"Ubiquitous Language: {glossary}\n", encoding="utf-8")

            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))

        self.assertEqual(completed.returncode, 4)
        self.assertIn("BLOCKED glossary-target-unavailable", completed.stderr)

    def test_unresolvable_expanduser_blocks_as_target_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            (repo / "AGENTS.md").write_text("Ubiquitous Language: ~missing-user/glossary.md\n", encoding="utf-8")
            completed = run_resolver("discover", "--repo", str(repo), "--scope", str(repo / "src"))

        self.assertEqual(completed.returncode, 4)
        self.assertIn("BLOCKED glossary-target-unavailable", completed.stderr)

    @unittest.skipUnless(hasattr(pathlib.Path, "symlink_to"), "symlinks unsupported on this platform")
    def test_symlink_loop_blocks_as_target_unavailable(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            repo = root / "repo"
            repo.mkdir()
            (repo / "src").mkdir()
            (repo / "src" / "README.md").write_text("", encoding="utf-8")
            loop = root / "loop.md"
            loop.symlink_to(loop)
            (repo / "AGENTS.md").write_text(
                f"Ubiquitous Language: {loop}\n",
                encoding="utf-8",
            )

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
