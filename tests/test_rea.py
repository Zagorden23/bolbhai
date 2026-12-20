"""REA bridge tests (reads the vendored checkout; runs nothing)."""

from __future__ import annotations

import unittest

from bolbhai import config, rea


class FrontmatterTests(unittest.TestCase):
    def test_parses_name_description_version(self):
        text = "---\nname: demo-skill\ndescription: Does a thing\nmetadata:\n  version: \"3\"\n---\n# Body\n"
        meta = rea._parse_frontmatter(text)
        self.assertEqual(meta["name"], "demo-skill")
        self.assertEqual(meta["description"], "Does a thing")
        self.assertEqual(meta["version"], "3")

    def test_no_frontmatter(self):
        self.assertEqual(rea._parse_frontmatter("# just markdown"), {})


class VendoredReaTests(unittest.TestCase):
    def test_skills_found(self):
        skills = rea.skills()
        names = [s["name"] for s in skills]
        self.assertIn("reverse-engineer-anything", names)
        for s in skills:
            self.assertTrue(s["description"], f"{s['name']} has no description")

    def test_mcp_config_shape(self):
        cfg = rea.mcp_config()
        self.assertIn("rea", cfg["mcpServers"])
        self.assertTrue(cfg["mcpServers"]["rea"]["args"][-1] == "mcp")

    def test_node_pinned(self):
        self.assertEqual(rea.node_exe(), str(config.NODE24_EXE))
        self.assertTrue(config.NODE24_EXE.is_file())


if __name__ == "__main__":
    unittest.main()
