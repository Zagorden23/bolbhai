"""Freefall argv safety + provider chain tests (no subprocess spawned)."""

from __future__ import annotations

import unittest
from unittest import mock

from bolbhai import config, freefall, providers


class ArgvTests(unittest.TestCase):
    @mock.patch.object(freefall, "available", return_value=True)
    def test_dry_defaults_to_fake_demo(self, _avail):
        args = freefall.build_run_args(text="scroll down")
        self.assertIn("fake:demo", args)
        self.assertIn("--dry-run", args)
        self.assertNotIn("--live", args)
        self.assertNotIn("--no-confirm", args)

    @mock.patch.object(freefall, "available", return_value=True)
    def test_live_requires_confirmation(self, _avail):
        with self.assertRaises(PermissionError):
            freefall.build_run_args(text="open notepad", provider="gemini:x", mode="live", live_confirmed=False)

    @mock.patch.object(freefall, "available", return_value=True)
    def test_live_rejects_fake_provider(self, _avail):
        with self.assertRaises(ValueError):
            freefall.build_run_args(text="open notepad", provider="fake:demo", mode="live", live_confirmed=True)

    @mock.patch.object(freefall, "available", return_value=True)
    def test_live_confirmed_flags(self, _avail):
        args = freefall.build_run_args(text="open notepad", provider="gemini:gemini-3.1-flash-lite", mode="live", live_confirmed=True)
        self.assertIn("--live", args)
        self.assertIn("--yes-live", args)
        self.assertNotIn("--no-confirm", args)
        self.assertEqual(args[args.index("--provider") + 1], "gemini:gemini-3.1-flash-lite")

    @mock.patch.object(freefall, "available", return_value=True)
    def test_empty_text_rejected(self, _avail):
        with self.assertRaises(ValueError):
            freefall.build_run_args(text="   ")

    @mock.patch.object(freefall, "available", return_value=True)
    def test_voice_and_stt_flags(self, _avail):
        args = freefall.build_run_args(
            text="scroll",
            voice=True,
            stt="parakeet:v3",
            stt_language="hi",
            decider="local",
            fps=2.5,
            max_turns=4,
        )
        self.assertIn("--voice", args)
        self.assertEqual(args[args.index("--stt") + 1], "parakeet:v3")
        self.assertEqual(args[args.index("--stt-language") + 1], "hi")
        self.assertEqual(args[args.index("--decider") + 1], "local")
        self.assertEqual(args[args.index("--fps") + 1], "2.5")
        self.assertEqual(args[args.index("--max-turns") + 1], "4")
        self.assertIn("--runs-dir", args)

    @mock.patch.object(freefall, "available", return_value=True)
    def test_invalid_fps_rejected(self, _avail):
        with self.assertRaises(ValueError):
            freefall.build_run_args(text="scroll", fps=50)

    def test_speech_model_allowlist_and_replay_traversal(self):
        import tempfile
        from pathlib import Path

        with self.assertRaises(ValueError):
            freefall.manage_speech_model("install", "evil:model")
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                freefall.replay_run("../secret.jsonl", runs_dir=Path(tmp))

    def test_mcp_bridge_status_hides_token_and_formats_acp_entry(self):
        bridge = freefall.FreefallMcpBridge(preferred_port=0)
        bridge.port = 8766
        bridge._token = "secret-bearer-token-value-1234567890"
        with mock.patch.object(bridge, "is_running", return_value=True):
            st = bridge.status()
            self.assertEqual(st, {"running": True, "port": 8766, "url": "http://127.0.0.1:8766/mcp"})
            self.assertNotIn("secret-bearer-token", str(st))
            entry = bridge.acp_server_entry()
            self.assertEqual(entry["type"], "http")
            self.assertEqual(entry["name"], "freefall")
            self.assertEqual(entry["url"], "http://127.0.0.1:8766/mcp")
            self.assertEqual(entry["headers"], [{"name": "Authorization", "value": "Bearer secret-bearer-token-value-1234567890"}])


class ProviderChainTests(unittest.TestCase):
    def test_demo_first_and_free_before_paid(self):
        chain = providers.provider_chain()
        ids = [p["id"] for p in chain]
        self.assertEqual(ids[0], "demo")
        self.assertLess(ids.index("gemini"), ids.index("openai"))
        self.assertLess(ids.index("ollama"), ids.index("openai"))

    def test_azure_env_mapping(self):
        with mock.patch.dict("os.environ", {"AZURE_OPENAI_ENDPOINT": "https://x.openai.azure.com/", "AZURE_OPENAI_API_KEY": "k"}):
            env = providers.azure_env()
        self.assertEqual(env["FREEFALL_OPENAI_COMPATIBLE_BASE_URL"], "https://x.openai.azure.com/openai/v1")
        self.assertEqual(env["OPENAI_COMPATIBLE_API_KEY"], "k")

    def test_default_live_never_paid_without_keys(self):
        with mock.patch.object(providers, "ollama_models", return_value=None), mock.patch.dict(
            "os.environ", {"GEMINI_API_KEY": "", "GOOGLE_API_KEY": "", "AI_GATEWAY_API_KEY": ""}, clear=False
        ):
            self.assertEqual(providers.default_live_spec(), "fake:demo")


if __name__ == "__main__":
    unittest.main()
