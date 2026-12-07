import tempfile
import unittest
from pathlib import Path

import app


class WebEditorTests(unittest.TestCase):
    def test_resolve_safe_path_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            safe = app.resolve_safe_path("rules/direct.list", root)
            self.assertEqual(safe, root / "rules" / "direct.list")
            # Path normalization clamps leading .. inside root or rejects escape
            clamped = app.resolve_safe_path("../../etc/passwd", root)
            self.assertTrue(root in clamped.parents or clamped == root)

    def test_validate_json_and_rules(self):
        ok_json = app.validate_content("test.json", '{"a": 1}')
        self.assertTrue(ok_json["valid"])

        bad_json = app.validate_content("test.json", '{"a": }')
        self.assertFalse(bad_json["valid"])
        self.assertEqual(bad_json["line"], 1)

        rules_res = app.validate_content(
            "direct.list",
            "# comment\nDOMAIN-SUFFIX,example.com\nDOMAIN-SUFFIX, example.com\n",
        )
        self.assertTrue(rules_res["valid"])
        self.assertTrue(rules_res["warning"])
        self.assertEqual(rules_res["stats"]["duplicate_count"], 1)

    def test_deduplicate_rules(self):
        raw = "# header\nDOMAIN,a.com\nDOMAIN,b.com\nDOMAIN, a.com\n"
        deduped, removed = app.deduplicate_rules(raw, sort_rules=False)
        self.assertEqual(removed, 1)
        self.assertEqual(deduped, "# header\nDOMAIN,a.com\nDOMAIN,b.com\n")

        sorted_dedup, removed2 = app.deduplicate_rules(
            "# header\nDOMAIN,z.com\nDOMAIN,a.com\nDOMAIN,z.com\n",
            sort_rules=True,
        )
        self.assertEqual(removed2, 1)
        self.assertEqual(sorted_dedup, "# header\n\nDOMAIN,a.com\nDOMAIN,z.com\n")

    def test_search_in_workspace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / "a.yaml").write_text("mode: rule\nlog-level: info\n", encoding="utf-8")
            (root / "b.list").write_text("DOMAIN-SUFFIX,apple.com\n", encoding="utf-8")
            hits = app.search_in_workspace(root, "apple.com")
            self.assertEqual(len(hits), 1)
            self.assertEqual(hits[0]["path"], "b.list")
            self.assertEqual(hits[0]["line"], 1)


if __name__ == "__main__":
    unittest.main()
