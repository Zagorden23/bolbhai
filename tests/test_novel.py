"""Offline tests for novel BolBhai features: macros, REA target triage, and multi-agent compare."""

from __future__ import annotations

import json
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from bolbhai import acp, config, macros, rea, server
from tests.test_acp import MOCK_ACP_SCRIPT


class MacrosTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self._p = mock.patch.object(config, "MACROS_FILE", Path(self.tmp.name) / "macros.json")
        self._p.start()

    def tearDown(self):
        self._p.stop()
        self.tmp.cleanup()

    def test_builtin_add_remove_and_live_rejected(self):
        items = macros.list_macros()
        self.assertTrue(any(m["builtin"] for m in items))

        with self.assertRaises(ValueError):
            macros.add_macro("Bad", "freefall_live", "click everything")
        with self.assertRaises(ValueError):
            macros.remove_macro("repo-summary")

        added = macros.add_macro("Audit Auth", "antigravity", "check auth.py")
        self.assertFalse(added["builtin"])
        self.assertTrue(any(m["id"] == added["id"] for m in macros.list_macros()))
        self.assertTrue(macros.remove_macro(added["id"]))
        self.assertFalse(macros.remove_macro(added["id"]))


class TriageTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.fake_doc = {
            "target_routes": [
                {"target": "Native binaries (ELF, PE, Mach-O)", "tool": "open_binary → Ghidra/IDA/Kuna analysis", "status": "ready", "detail": "engine ready: ghidra"},
                {"target": "JavaScript/Electron apps (ASAR, extracted trees)", "tool": "analyze_javascript_application", "status": "ready", "detail": "built-in"},
                {"target": "Android APKs", "tool": "inspect_android_package", "status": "ready", "detail": "engine ready: jadx"},
                {"target": "Archives (ZIP, APK, IPA, MSIX, DMG, PyInstaller)", "tool": "open_binary → inspect_artifact", "status": "ready", "detail": "built-in"},
                {"target": ".NET assemblies", "tool": "inspect_managed_artifact", "status": "ready", "detail": "built-in"},
                {"target": "UEFI firmware", "tool": "inspect_uefi_firmware", "status": "ready", "detail": "built-in"},
                {"target": "WebAssembly", "tool": "inspect_wasm_artifact", "status": "ready", "detail": "built-in"},
                {"target": "Go/Rust binaries", "tool": "inspect_go_binary / inspect_rust_binary", "status": "ready", "detail": "built-in"},
                {"target": "Traffic captures (HAR, SAZ, PCAP)", "tool": "inspect_web_network_capture", "status": "ready", "detail": "built-in"},
            ]
        }

    def tearDown(self):
        self.tmp.cleanup()

    def test_magic_byte_and_extension_detection(self):
        elf = self.root / "bin_elf"
        elf.write_bytes(b"\x7fELF" + b"\x00" * 32)
        self.assertIn("ELF", rea.triage_target(str(elf), doctor_info=self.fake_doc)["detected"])

        pe = self.root / "app.exe"
        pe.write_bytes(b"MZ" + b"\x00" * 32)
        self.assertIn("PE", rea.triage_target(str(pe), doctor_info=self.fake_doc)["detected"])

        dotnet = self.root / "lib.dll"
        dotnet.write_bytes(b"MZ" + b"\x00" * 16 + b"BSJB" + b"\x00" * 16)
        self.assertIn(".NET", rea.triage_target(str(dotnet), doctor_info=self.fake_doc)["detected"])

        wasm = self.root / "mod.bin"
        wasm.write_bytes(b"\x00asm\x01\x00\x00\x00")
        self.assertIn("WebAssembly", rea.triage_target(str(wasm), doctor_info=self.fake_doc)["detected"])

        apk = self.root / "app.apk"
        apk.write_bytes(b"PK\x03\x04")
        self.assertIn("APK", rea.triage_target(str(apk), doctor_info=self.fake_doc)["detected"])

        jsdir = self.root / "jsapp"
        jsdir.mkdir()
        (jsdir / "package.json").write_text("{}", encoding="utf-8")
        self.assertIn("JavaScript", rea.triage_target(str(jsdir), doctor_info=self.fake_doc)["detected"])

        with self.assertRaises(FileNotFoundError):
            rea.triage_target(str(self.root / "missing.exe"), doctor_info=self.fake_doc)


class CompareTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.script = self.tmp_path / "mock_acp.py"
        self.script.write_text(MOCK_ACP_SCRIPT, encoding="utf-8")
        self._p1 = mock.patch.object(config, "AGENT_STATE_FILE", self.tmp_path / "agents.json")
        self._p2 = mock.patch.object(config, "AGENT_LOGS_DIR", self.tmp_path / "logs")
        self._p1.start()
        self._p2.start()

    def tearDown(self):
        self._p2.stop()
        self._p1.stop()
        self.tmp.cleanup()

    def test_compare_runs_both_agents_sequentially(self):
        with mock.patch.object(acp, "resolve_binary", return_value=(sys.executable, None)), mock.patch.dict(
            acp.AGENTS,
            {
                "opencode": acp.AgentSpec("opencode", "OpenCode", sys.executable, config.OPENCODE_BIN_ENV, (str(self.script), "opencode"), "opencode auth login", ("opencode/deepseek-v4.1-flash-free", "opencode/muse-ember-1.1-free")),
                "antigravity": acp.AgentSpec("antigravity", "Google Antigravity", sys.executable, config.ANTIGRAVITY_BIN_ENV, (str(self.script), "antigravity"), "agy acp --login"),
            },
        ):
            out = acp.compare_agents("hello")
        self.assertEqual([r["agent"] for r in out["results"]], ["opencode", "antigravity"])
        self.assertTrue(all(r["ok"] for r in out["results"]))
        self.assertEqual(out["results"][0]["model"], "opencode/deepseek-v4.1-flash-free")
        self.assertIn("Hello from opencode", out["results"][0]["text"])
        self.assertIn("Hello from antigravity", out["results"][1]["text"])


class NovelRoutesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self._p = mock.patch.object(config, "MACROS_FILE", Path(self.tmp.name) / "macros.json")
        self._p.start()
        self.srv = server.make_server(0)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.token = self.srv.app.token
        self.thread = threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self._p.stop()
        self.tmp.cleanup()

    def _req(self, method: str, path: str, body=None, token: bool = True):
        headers = {}
        data = None
        if method == "POST":
            headers["Content-Type"] = "application/json"
            if token:
                headers["X-Bolbhai-Token"] = self.token
            data = json.dumps(body or {}).encode("utf-8")
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def test_macros_and_triage_routes_and_csrf(self):
        code, _ = self._req("POST", "/api/macros/add", {"name": "x", "target": "opencode", "text": "hi"}, token=False)
        self.assertEqual(code, 403)
        code, _ = self._req("POST", "/api/rea/triage", {"path": str(config.ROOT)}, token=False)
        self.assertEqual(code, 403)
        code, data = self._req("GET", "/api/macros")
        self.assertEqual(code, 200)
        self.assertGreaterEqual(len(data["macros"]), 3)


if __name__ == "__main__":
    unittest.main()
