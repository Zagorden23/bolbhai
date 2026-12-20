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

    def test_parse_doctor_json_and_target_routes(self):
        sample = """{
          "healthy": false,
          "providerInspections": [
            {"id": "ghidra", "configured": false, "available": false, "providerVersion": null,
             "checks": [{"name": "configuration", "ok": false, "code": "not_configured", "detail": "GHIDRA_INSTALL_DIR is not set", "remediation": "Install Ghidra"}]},
            {"id": "jadx", "configured": true, "available": true, "providerVersion": "1.5.1", "checks": []}
          ]
        }"""
        parsed = rea.parse_doctor_json(sample)
        self.assertTrue(parsed["ok"])
        self.assertFalse(parsed["healthy"])
        self.assertFalse(parsed["providers"]["ghidra"])
        self.assertTrue(parsed["providers"]["jadx"])
        routes = {r["target"]: r for r in parsed["target_routes"]}
        self.assertEqual(routes["Native binaries (ELF, PE, Mach-O)"]["status"], "missing_engine")
        self.assertEqual(routes["Android APKs"]["status"], "ready")
        self.assertEqual(routes["JavaScript/Electron apps (ASAR, extracted trees)"]["status"], "ready")

    def test_parse_doctor_json_rejects_bad_shape(self):
        with self.assertRaises(ValueError):
            rea.parse_doctor_json("[]")


if __name__ == "__main__":
    unittest.main()
