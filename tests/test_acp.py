"""Offline ACP integration tests using a mocked ACP stdio child process.

No live accounts, network calls, or real OpenCode/Antigravity binaries are required.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from bolbhai import __main__ as cli, acp, config, doctor, server

# Self-contained mock ACP v1 server executed via `sys.executable <script> <flavor>`.
MOCK_ACP_SCRIPT = r"""
import json, os, sys, threading, time

flavor = sys.argv[1] if len(sys.argv) > 1 else "opencode"
sys.stderr.write("mock-stderr: startup Bearer secret-token-1234567890\n")
sys.stderr.flush()

write_lock = threading.Lock()
cancel_event = threading.Event()
perm_wait = {}
sessions = {}
init_params = {}
new_session_params = {}
session_counter = 0
perm_counter = 100

def send(obj):
    with write_lock:
        sys.stdout.write(json.dumps(obj) + "\n")
        sys.stdout.flush()

def noise(line):
    with write_lock:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()

def initial_options():
    if flavor == "opencode":
        return [
            {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "azure-grok/grok-4.7", "options": [
                {"value": "azure-grok/grok-4.7", "name": "azure-grok/Grok 4.7"},
                {"value": "opencode/big-pickle", "name": "Big Pickle"},
                {"value": "opencode/alpha-free", "name": "Alpha Free"},
                {"value": "opencode/muse-ember-1.1-free", "name": "Muse Ember 1.1 Free"},
                {"value": "opencode/deepseek-v4.1-flash-free", "name": "DeepSeek v4.1 Flash Free"},
            ]},
            {"id": "effort", "name": "Effort", "category": "thought_level", "type": "select", "currentValue": "default", "options": [
                {"value": "default", "name": "Default"}, {"value": "low", "name": "Low"}, {"value": "high", "name": "High"},
            ]},
            {"id": "mode", "name": "Mode", "category": "mode", "type": "select", "currentValue": "build", "options": [
                {"value": "build", "name": "Build"}, {"value": "plan", "name": "Plan"},
            ]},
        ]
    return [
        {"id": "model", "name": "Model", "category": "model", "type": "select", "currentValue": "gemini-4-neon", "options": [
            {"value": "gemini-4-neon", "name": "Gemini Neon"},
            {"value": "gemini-helium", "name": "Gemini Helium"},
        ]},
        {"id": "thought_level", "name": "Thinking Level", "category": "thought_level", "type": "select", "currentValue": "high", "options": [
            {"value": "low", "name": "Low"}, {"value": "high", "name": "High"},
        ]},
        {"id": "mode", "name": "Mode", "category": "mode", "type": "select", "currentValue": "default", "options": [
            {"value": "default", "name": "Default"}, {"value": "plan", "name": "Plan"},
        ]},
    ]

def handle_prompt(rid, params):
    cancel_event.clear()
    text = (params.get("prompt") or [{}])[0].get("text", "")
    sid = params.get("sessionId", "")
    if "INSPECT" in text:
        payload = {"pid": os.getpid(), "initialize": init_params, "session_new": new_session_params}
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "INSPECT=" + json.dumps(payload)}}}})
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "end_turn"}})
        return
    if "NOISE" in text:
        noise("this is not json")
        noise("[banner] plain text on stdout")
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "noise-ok"}}}})
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "end_turn"}})
        return
    if "NEVER" in text:
        return
    if "CFGUPDATE" in text:
        st = sessions.get(sid) or {"options": initial_options()}
        eff = next((o for o in st["options"] if o["id"] in ("effort", "thought_level")), None)
        if eff is not None:
            eff = dict(eff)
            eff["currentValue"] = eff["options"][-1]["value"]
            send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "config_option_update", "configOptions": [eff]}}})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "cfg-updated"}}}})
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "end_turn"}})
        return
    if "ERR_AUTH" in text:
        send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32000, "message": "Authentication required"}})
        return
    if "ERR_RATE" in text:
        send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32002, "message": "429 rate limit exceeded"}})
        return
    if "ERR_MODEL" in text:
        send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "model not found"}})
        return
    if "CRASH" in text:
        sys.stderr.write("fatal crash\n")
        sys.stderr.flush()
        sys.exit(2)
    if "SLOW_CANCEL" in text:
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "working..."}}}})
        for _ in range(50):
            if cancel_event.is_set():
                send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "cancelled"}})
                return
            time.sleep(0.05)
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "end_turn"}})
        return
    if "PERM" in text:
        opts = [
            {"optionId": "allow-1", "name": "Allow once", "kind": "allow_once"},
            {"optionId": "reject-1", "name": "Reject", "kind": "reject_once"},
        ]
        if "PERM_ALWAYS" in text:
            opts.insert(1, {"optionId": "allow-all", "name": "Allow always", "kind": "allow_always"})
        ev = threading.Event()
        box = {}
        global perm_counter
        perm_counter += 1
        rpc_perm = perm_counter
        perm_wait[rpc_perm] = (ev, box)
        send({
            "jsonrpc": "2.0",
            "id": rpc_perm,
            "method": "session/request_permission",
            "params": {
                "sessionId": sid,
                "toolCall": {"toolCallId": "tc-perm", "title": "Write demo.txt", "kind": "edit", "rawInput": {"path": "demo.txt"}},
                "options": opts,
            },
        })
        deadline = time.time() + 10
        while time.time() < deadline and not ev.is_set() and not cancel_event.is_set():
            time.sleep(0.02)
        outcome = (box.get("result") or {}).get("outcome") or ({"outcome": "cancelled"} if not ev.is_set() else {})
        send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "perm=" + json.dumps(outcome)}}}})
        send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "cancelled" if cancel_event.is_set() else "end_turn"}})
        return

    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "thinking"}}}})
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "plan", "entries": [{"content": "step 1", "status": "completed", "priority": "high"}]}}})
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "tool_call", "toolCallId": "tc-1", "title": "Edit note.py", "kind": "edit", "status": "in_progress", "rawInput": {"file": "note.py"}}}})
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "tool_call_update", "toolCallId": "tc-1", "status": "completed", "rawOutput": {"ok": True}, "content": [{"type": "diff", "path": "note.py", "oldText": "a = 1", "newText": "a = 2"}]}}})
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Hello "}}}})
    send({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": sid, "update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "from " + flavor}}}})
    send({"jsonrpc": "2.0", "id": rid, "result": {"stopReason": "end_turn"}})

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    msg = json.loads(raw)
    if "method" not in msg and "id" in msg:
        entry = perm_wait.pop(msg["id"], None)
        if entry:
            entry[1]["result"] = msg.get("result")
            entry[0].set()
        continue
    method = msg.get("method")
    rid = msg.get("id")
    params = msg.get("params") or {}
    if method == "initialize":
        init_params = params
        if flavor == "opencode":
            send({"jsonrpc": "2.0", "id": rid, "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "OpenCode", "version": "2.2.6-mock"},
                "agentCapabilities": {"loadSession": True, "mcpCapabilities": {"http": True, "sse": False}, "promptCapabilities": {"image": True}, "sessionCapabilities": {"close": {}}},
                "authMethods": [{"id": "opencode-login", "name": "Login with opencode", "description": "Run opencode auth login"}],
            }})
        else:
            send({"jsonrpc": "2.0", "id": rid, "result": {
                "protocolVersion": 1,
                "agentInfo": {"name": "Antigravity ACP Server", "version": "1.5.32-mock"},
                "agentCapabilities": {"loadSession": True, "mcpCapabilities": {"http": True}, "promptCapabilities": {"image": True}, "sessionCapabilities": {"close": {}}},
                "authMethods": [{"id": "oauth-personal", "name": "Continue with Google", "description": "Log in with Google"}],
            }})
    elif method == "session/new":
        new_session_params = params
        session_counter += 1
        sid = ("ses-oc-" if flavor == "opencode" else "ses-ag-") + str(session_counter)
        sessions[sid] = {"options": initial_options(), "legacy_current": "gemini-4-neon-high"}
        res = {"sessionId": sid, "configOptions": sessions[sid]["options"]}
        if flavor != "opencode":
            res["models"] = {"currentModelId": "gemini-4-neon-high", "availableModels": [
                {"modelId": "gemini-4-neon-high", "name": "Gemini Neon (High)"},
                {"modelId": "gemini-helium-medium", "name": "Gemini Helium (Medium)"},
            ]}
            res["modes"] = {"currentModeId": "default", "availableModes": [{"id": "default", "name": "Default"}, {"id": "plan", "name": "Plan"}]}
            res["_meta"] = {"antigravity": {"tier": {"name": "Google AI Pro"}}}
        send({"jsonrpc": "2.0", "id": rid, "result": res})
    elif method == "session/set_config_option":
        st = sessions.get(params.get("sessionId"))
        cid = params.get("configId")
        val = params.get("value")
        opt = next((o for o in (st or {}).get("options", []) if o["id"] == cid), None)
        if st is None or opt is None:
            send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "unknown config option: " + str(cid)}})
        elif val not in [o["value"] for o in opt["options"]]:
            if cid == "model":
                msg = "Invalid params: model not found: " + str(val)
            else:
                msg = "Invalid params: invalid value for " + str(cid) + ": " + str(val)
            send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": msg}})
        else:
            opt["currentValue"] = val
            send({"jsonrpc": "2.0", "id": rid, "result": {"configOptions": st["options"]}})
    elif method == "session/set_model":
        st = sessions.get(params.get("sessionId"))
        legacy = ["gemini-4-neon-high", "gemini-helium-medium"]
        mid = params.get("modelId")
        if mid not in legacy:
            send({"jsonrpc": "2.0", "id": rid, "error": {"code": -32602, "message": "Unknown model ID: " + str(mid)}})
        else:
            if st is not None:
                st["legacy_current"] = mid
            send({"jsonrpc": "2.0", "id": rid, "result": {}})
    elif method == "session/prompt":
        threading.Thread(target=handle_prompt, args=(rid, params), daemon=True).start()
    elif method == "session/cancel":
        cancel_event.set()
    elif method == "session/close":
        send({"jsonrpc": "2.0", "id": rid, "result": {}})
"""


class AcpTestBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.script = self.tmp_path / "mock_acp.py"
        self.script.write_text(MOCK_ACP_SCRIPT, encoding="utf-8")
        self.prefs_file = self.tmp_path / "agents.json"
        self.logs_dir = self.tmp_path / "logs"
        self._p1 = mock.patch.object(config, "AGENT_STATE_FILE", self.prefs_file)
        self._p2 = mock.patch.object(config, "AGENT_LOGS_DIR", self.logs_dir)
        self._p1.start()
        self._p2.start()

    def tearDown(self):
        self._p1.stop()
        self._p2.stop()
        self.tmp.cleanup()

    def make_client(self, flavor: str, **kwargs) -> acp.AcpClient:
        return acp.AcpClient(flavor, [sys.executable, str(self.script), flavor], log_dir=self.logs_dir, **kwargs)

    def mock_agents_patch(self):
        return mock.patch.dict(
            acp.AGENTS,
            {
                "opencode": acp.AgentSpec("opencode", "OpenCode", sys.executable, config.OPENCODE_BIN_ENV, (str(self.script), "opencode"), "opencode auth login", ("opencode/deepseek-v4.1-flash-free", "opencode/muse-ember-1.1-free"), "mock opencode"),
                "antigravity": acp.AgentSpec("antigravity", "Google Antigravity", sys.executable, config.ANTIGRAVITY_BIN_ENV, (str(self.script), "antigravity"), "agy acp --login", (), "mock antigravity"),
            },
        )


class BinaryAndErrorTests(AcpTestBase):
    def test_env_override_missing_file_reports_cli_missing(self):
        with mock.patch.dict(os.environ, {config.OPENCODE_BIN_ENV: str(self.tmp_path / "missing.exe")}):
            exe, err = acp.resolve_binary("opencode")
        self.assertIsNone(exe)
        self.assertIn(config.OPENCODE_BIN_ENV, err)

    def test_env_override_existing_file(self):
        fake_bin = self.tmp_path / "fake_agy.exe"
        fake_bin.write_text("x", encoding="utf-8")
        with mock.patch.dict(os.environ, {config.ANTIGRAVITY_BIN_ENV: str(fake_bin)}):
            exe, err = acp.resolve_binary("antigravity")
        self.assertEqual(exe, str(fake_bin))
        self.assertIsNone(err)

    def test_ps1_override_rejected_or_sibling_preferred(self):
        # A bare .ps1 cannot be launched without a shell -> rejected with a clear error.
        only_ps1 = self.tmp_path / "opencode.ps1"
        only_ps1.write_text("Write-Output x", encoding="utf-8")
        with mock.patch.dict(os.environ, {config.OPENCODE_BIN_ENV: str(only_ps1)}):
            exe, err = acp.resolve_binary("opencode")
        self.assertIsNone(exe)
        self.assertIn("PowerShell", err)
        self.assertIn(".cmd", err)

        # If a sibling .cmd/.exe exists, prefer it instead of the .ps1 shim.
        (self.tmp_path / "opencode.cmd").write_text("@echo off\r\n", encoding="utf-8")
        with mock.patch.dict(os.environ, {config.OPENCODE_BIN_ENV: str(only_ps1)}):
            exe, err = acp.resolve_binary("opencode")
        self.assertEqual(exe, str(self.tmp_path / "opencode.cmd"))
        self.assertIsNone(err)

        # Same protection when PATH resolves to a .ps1 shim.
        with mock.patch.object(acp.shutil, "which", return_value=str(only_ps1)):
            exe, err = acp.resolve_binary("opencode")
        self.assertEqual(exe, str(self.tmp_path / "opencode.cmd"))
        self.assertIsNone(err)

    def test_error_classification_and_redaction(self):
        code, msg = acp.classify_error({"code": -32000, "message": "Authorization: Bearer abcdef123456789"}, "antigravity")
        self.assertEqual(code, "not_signed_in")
        self.assertIn("agy acp --login", msg)
        self.assertNotIn("abcdef123456789", msg)

        code, _ = acp.classify_error("429 too many requests", "opencode")
        self.assertEqual(code, "rate_limited")

        code, _ = acp.classify_error("unknown model requested", "opencode")
        self.assertEqual(code, "model_unavailable")

        code, _ = acp.classify_error("process stopped unexpectedly", "opencode")
        self.assertEqual(code, "process_stopped")

    def test_prefs_roundtrip(self):
        acp.save_prefs({"selected_agent": "antigravity", "models": {"opencode": "opencode/deepseek-v4.1-flash-free"}, "options": {"opencode": {"effort": "high"}}})
        loaded = acp.load_prefs()
        self.assertEqual(loaded["selected_agent"], "antigravity")
        self.assertEqual(loaded["models"]["opencode"], "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(loaded["options"]["opencode"]["effort"], "high")
        # Saved prefs never contain secrets.
        raw = self.prefs_file.read_text(encoding="utf-8")
        self.assertNotIn("token", raw.lower())
        self.assertNotIn("key", raw.lower())

    def test_default_model_for_priority(self):
        meta = {
            "model_options": [
                {"value": "opencode/deepseek-v4.1-flash-free"},
                {"value": "opencode/muse-ember-1.1-free"},
                {"value": "azure-grok/grok-4.7"},
            ]
        }
        # No saved pref -> first advertised known-free OpenCode ID (never the paid default).
        self.assertEqual(acp.default_model_for("opencode", meta, prefs={"models": {}}), "opencode/deepseek-v4.1-flash-free")
        # Saved pref wins when it is advertised.
        self.assertEqual(
            acp.default_model_for("opencode", meta, prefs={"models": {"opencode": "opencode/muse-ember-1.1-free"}}),
            "opencode/muse-ember-1.1-free",
        )
        # Saved pref that is no longer advertised is ignored in favour of an advertised free ID.
        self.assertEqual(
            acp.default_model_for("opencode", meta, prefs={"models": {"opencode": "opencode/removed-free"}}),
            "opencode/deepseek-v4.1-flash-free",
        )
        # OpenCode without any advertised known-free ID keeps the agent's own default.
        self.assertIsNone(acp.default_model_for("opencode", {"model_options": [{"value": "azure-grok/grok-4.7"}]}, prefs={"models": {}}))
        # Antigravity keeps its account default unless the user saved an advertised model.
        ag_meta = {"model_options": [{"value": "gemini-4-neon"}, {"value": "gemini-helium"}]}
        self.assertIsNone(acp.default_model_for("antigravity", ag_meta, prefs={"models": {}}))
        self.assertEqual(acp.default_model_for("antigravity", ag_meta, prefs={"models": {"antigravity": "gemini-helium"}}), "gemini-helium")


class AcpProtocolTests(AcpTestBase):
    def test_opencode_init_models_and_ordering(self):
        with self.make_client("opencode") as client:
            client.initialize()
            self.assertEqual(client.agent_info["version"], "2.2.6-mock")
            self.assertTrue(client.supports_close())
            meta = client.new_session()
            opts = meta["model_options"]
            # Known working free IDs must come first when advertised.
            self.assertEqual(opts[0]["value"], "opencode/deepseek-v4.1-flash-free")
            self.assertEqual(opts[0]["group"], "recommended_free")
            self.assertEqual(opts[1]["value"], "opencode/muse-ember-1.1-free")
            self.assertEqual(opts[1]["group"], "recommended_free")
            self.assertEqual(opts[2]["group"], "free")
            self.assertEqual(meta["current_model"], "azure-grok/grok-4.7")

            # Selecting an advertised free model works via session/set_config_option.
            client.set_model(meta["session_id"], "opencode/deepseek-v4.1-flash-free")
            self.assertEqual(client.session_meta["current_model"], "opencode/deepseek-v4.1-flash-free")
            # The returned configOptions snapshot is full and preserves the model list.
            model_opt = next(o for o in client.session_meta["config_options"] if o["id"] == "model")
            self.assertEqual(model_opt["currentValue"], "opencode/deepseek-v4.1-flash-free")
            self.assertEqual(len(model_opt["options"]), 5)
            self.assertEqual(len(client.session_meta["model_options"]), 5)

            # Selecting an unadvertised model fails loudly (no silent fallback!).
            with self.assertRaises(acp.AgentError) as ctx:
                client.set_model(meta["session_id"], "opencode/does-not-exist")
            self.assertEqual(ctx.exception.code, "model_unavailable")

            # Stderr went to log file, never contaminated stdout.
            self.assertEqual(client.protocol_noise_count(), 0)
            self.assertTrue(client.stderr_log_path and client.stderr_log_path.is_file())
            self.assertNotIn("secret-token-1234567890", client.stderr_tail())
            proc = client._proc
        assert proc is not None
        self.assertIsNotNone(proc.poll())

    def test_antigravity_models_tier_and_legacy_set_model(self):
        with self.make_client("antigravity") as client:
            client.initialize()
            meta = client.new_session()
            self.assertEqual(meta["tier_name"], "Google AI Pro")
            self.assertEqual(meta["current_model"], "gemini-4-neon")
            self.assertEqual(set(o["value"] for o in meta["model_options"]), {"gemini-4-neon", "gemini-helium"})
            # Legacy combined modelId uses session/set_model
            client.set_model(meta["session_id"], "gemini-helium-medium")
            self.assertEqual(client.session_meta["current_model"], "gemini-helium-medium")
            with self.assertRaises(acp.AgentError) as ctx:
                client.set_model(meta["session_id"], "gemini-not-real")
            self.assertEqual(ctx.exception.code, "model_unavailable")
            # Config option model selection uses session/set_config_option.
            client.set_model(meta["session_id"], "gemini-helium")
            self.assertEqual(client.session_meta["current_model"], "gemini-helium")
            self.assertEqual(client.session_meta["tier_name"], "Google AI Pro")

    def test_client_capabilities_and_empty_mcp_servers(self):
        updates = []
        with self.make_client("opencode", on_update=updates.append) as client:
            client.initialize()
            meta = client.new_session()
            res = client.prompt(meta["session_id"], "INSPECT")
            self.assertEqual(res["stopReason"], "end_turn")
        text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
        payload = json.loads(text.split("INSPECT=", 1)[1])
        caps = payload["initialize"]["clientCapabilities"]
        self.assertEqual(caps["fs"], {"readTextFile": False, "writeTextFile": False})
        self.assertFalse(caps["terminal"])
        self.assertEqual(payload["initialize"]["clientInfo"]["name"], "bolbhai")
        self.assertEqual(payload["session_new"]["mcpServers"], [])
        self.assertEqual(Path(payload["session_new"]["cwd"]).resolve(), config.ROOT.resolve())

    def test_stateful_config_options_effort_and_mode(self):
        with self.make_client("opencode") as client:
            client.initialize()
            meta = client.new_session()
            sid = meta["session_id"]
            client.set_model(sid, "opencode/muse-ember-1.1-free")
            client.set_config_option(sid, "effort", "high")
            client.set_config_option(sid, "mode", "plan")
            cur = {o["id"]: o["currentValue"] for o in client.session_meta["config_options"]}
            self.assertEqual(cur, {"model": "opencode/muse-ember-1.1-free", "effort": "high", "mode": "plan"})
            self.assertEqual(client.session_meta["current_model"], "opencode/muse-ember-1.1-free")
            self.assertEqual(len(client.session_meta["model_options"]), 5)
            # Invalid non-model option value is classified as a protocol error, not silently accepted.
            with self.assertRaises(acp.AgentError) as ctx:
                client.set_config_option(sid, "effort", "extreme")
            self.assertEqual(ctx.exception.code, "protocol_error")
            # Invalid model value fails as model_unavailable.
            with self.assertRaises(acp.AgentError) as ctx:
                client.set_config_option(sid, "model", "opencode/nope")
            self.assertEqual(ctx.exception.code, "model_unavailable")

    def test_apply_config_options_preserves_models(self):
        with self.make_client("opencode") as client:
            client.initialize()
            meta = client.new_session()
            client.set_model(meta["session_id"], "opencode/deepseek-v4.1-flash-free")
            updated = client.apply_config_options(
                meta["session_id"],
                [{"id": "effort", "name": "Effort", "category": "thought_level", "type": "select", "currentValue": "high", "options": [{"value": "high", "name": "High"}]}],
            )
            self.assertEqual(updated["current_model"], "opencode/deepseek-v4.1-flash-free")
            self.assertEqual(len(updated["model_options"]), 5)
            self.assertEqual(next(o for o in updated["config_options"] if o["id"] == "effort")["currentValue"], "high")

    def test_prompt_streaming_tool_calls_and_diffs(self):
        updates = []
        with self.make_client("opencode", on_update=updates.append) as client:
            client.initialize()
            meta = client.new_session()
            res = client.prompt(meta["session_id"], "hello")
            self.assertEqual(res["stopReason"], "end_turn")
        types = [u["update"]["sessionUpdate"] for u in updates]
        self.assertIn("agent_thought_chunk", types)
        self.assertIn("plan", types)
        self.assertIn("tool_call", types)
        self.assertIn("tool_call_update", types)
        text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
        self.assertEqual(text, "Hello from opencode")

    def test_stdout_noise_is_counted_and_ignored(self):
        updates = []
        with self.make_client("opencode", on_update=updates.append) as client:
            client.initialize()
            meta = client.new_session()
            res = client.prompt(meta["session_id"], "NOISE")
            self.assertEqual(res["stopReason"], "end_turn")
            self.assertEqual(client.protocol_noise_count(), 2)
        text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
        self.assertEqual(text, "noise-ok")

    def test_request_timeout(self):
        with self.make_client("opencode") as client:
            client.initialize()
            meta = client.new_session()
            t0 = time.time()
            with self.assertRaises(acp.AgentError) as ctx:
                client.request("session/prompt", {"sessionId": meta["session_id"], "prompt": [{"type": "text", "text": "NEVER"}]}, timeout=0.4)
            self.assertEqual(ctx.exception.code, "timeout")
            self.assertLess(time.time() - t0, 5.0)
            # Client remains usable after a timed-out request.
            res = client.prompt(meta["session_id"], "hello")
            self.assertEqual(res["stopReason"], "end_turn")

    def test_permission_fail_closed_without_handler(self):
        updates = []
        with self.make_client("opencode", on_update=updates.append, on_permission=None) as client:
            client.initialize()
            meta = client.new_session()
            client.prompt(meta["session_id"], "PERM")
        text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
        self.assertIn('"cancelled"', text)

    def test_permission_allow_once_and_always_and_reject(self):
        def make_handler(target_kind: str):
            def handle(req):
                opt = next(o for o in req["options"] if o["kind"] == target_kind)
                client.respond_permission(req["request_id"], option_id=opt["optionId"])
            return handle

        for prompt_text, kind, expect in (
            ("PERM", "allow_once", "allow-1"),
            ("PERM_ALWAYS", "allow_always", "allow-all"),
            ("PERM", "reject_once", "reject-1"),
        ):
            updates = []
            client = self.make_client("opencode", on_update=updates.append)
            client.on_permission = make_handler(kind)
            with client:
                client.initialize()
                meta = client.new_session()
                client.prompt(meta["session_id"], prompt_text)
            text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
            self.assertIn(expect, text)

    def test_cancel_pending_permission_responds_cancelled(self):
        seen = []
        updates = []
        with self.make_client("opencode", on_update=updates.append, on_permission=seen.append) as client:
            client.initialize()
            meta = client.new_session()
            box = {}
            t = threading.Thread(target=lambda: box.setdefault("r", client.prompt(meta["session_id"], "PERM")))
            t.start()
            deadline = time.time() + 5
            while time.time() < deadline and not seen:
                time.sleep(0.02)
            self.assertEqual(len(seen), 1)
            # cancel() responds "cancelled" to any pending permission request, then notifies session/cancel.
            client.cancel(meta["session_id"])
            self.assertEqual(client.cancel_pending_permissions(), 0)
            t.join(timeout=5)
            self.assertEqual(box["r"]["stopReason"], "cancelled")
        text = "".join(u["update"]["content"]["text"] for u in updates if u["update"]["sessionUpdate"] == "agent_message_chunk")
        self.assertIn('"outcome": "cancelled"', text)

    def test_cancel_pending_permissions_returns_count(self):
        seen = []
        with self.make_client("opencode", on_permission=seen.append) as client:
            client.initialize()
            meta = client.new_session()
            box = {}
            t = threading.Thread(target=lambda: box.setdefault("r", client.prompt(meta["session_id"], "PERM")))
            t.start()
            deadline = time.time() + 5
            while time.time() < deadline and not seen:
                time.sleep(0.02)
            self.assertEqual(client.cancel_pending_permissions(), 1)
            self.assertEqual(client.cancel_pending_permissions(), 0)
            t.join(timeout=5)
            self.assertEqual(box["r"]["stopReason"], "end_turn")

    def test_cancel_stops_slow_prompt(self):
        updates = []
        with self.make_client("opencode", on_update=updates.append) as client:
            client.initialize()
            meta = client.new_session()
            box = {}
            t = threading.Thread(target=lambda: box.setdefault("r", client.prompt(meta["session_id"], "SLOW_CANCEL")))
            t.start()
            time.sleep(0.25)
            client.cancel(meta["session_id"])
            t.join(timeout=5)
            self.assertEqual(box["r"]["stopReason"], "cancelled")

    def test_error_responses_classified(self):
        with self.make_client("antigravity") as client:
            client.initialize()
            meta = client.new_session()
            for text, expected in (("ERR_AUTH", "not_signed_in"), ("ERR_RATE", "rate_limited"), ("ERR_MODEL", "model_unavailable")):
                with self.assertRaises(acp.AgentError) as ctx:
                    client.prompt(meta["session_id"], text)
                self.assertEqual(ctx.exception.code, expected)

    def test_probe_agent_measures_install_and_initialize(self):
        with self.mock_agents_patch(), mock.patch.object(acp, "resolve_binary", return_value=(sys.executable, None)):
            probe = acp.probe_agent("opencode")
        self.assertTrue(probe["installed"])
        self.assertTrue(probe["initialized"])
        self.assertTrue(probe["ok"])
        self.assertEqual(probe["version"], "2.2.6-mock")
        self.assertEqual(probe["status_label"], "ready (2.2.6-mock)")
        self.assertIn("HTTP only", probe["mcp_note"])
        self.assertEqual(probe["preferred_free_models"], ["opencode/deepseek-v4.1-flash-free", "opencode/muse-ember-1.1-free"])


class ServerAgentApiTests(AcpTestBase):
    def setUp(self):
        super().setUp()
        self._p_res = mock.patch.object(acp, "resolve_binary", return_value=(sys.executable, None))
        self._p_oc = self.mock_agents_patch()
        self._p_res.start()
        self._p_oc.start()
        self.srv = server.make_server(0)
        self.port = self.srv.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.token = self.srv.app.token
        self.thread = threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.srv.app.shutdown()
        self.srv.shutdown()
        self.srv.server_close()
        self._p_oc.stop()
        self._p_res.stop()
        super().tearDown()

    def _get(self, path: str):
        try:
            with self.opener.open(self.base + path, timeout=10) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def _post(self, path: str, body=None, token: bool = True):
        data = json.dumps(body or {}).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if token:
            headers["X-Bolbhai-Token"] = self.token
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method="POST")
        try:
            with self.opener.open(req, timeout=15) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))

    def _wait_idle(self, sid: str, timeout: float = 5.0) -> dict:
        deadline = time.time() + timeout
        cur = {}
        while time.time() < deadline:
            _, cur = self._get(f"/api/agents/sessions/{sid}")
            if cur.get("status") != "running":
                return cur
            time.sleep(0.05)
        return cur

    def _wait_pending(self, sid: str, timeout: float = 5.0) -> list:
        deadline = time.time() + timeout
        pending = []
        while time.time() < deadline:
            _, cur = self._get(f"/api/agents/sessions/{sid}")
            pending = cur.get("pending_permissions") or []
            if pending:
                return pending
            time.sleep(0.05)
        return pending

    def test_post_requires_token(self):
        code, _ = self._post("/api/agents/sessions", {"agent": "opencode"}, token=False)
        self.assertEqual(code, 403)

    def test_list_session_prompt_permission_and_close(self):
        code, data = self._get("/api/agents?refresh=1")
        self.assertEqual(code, 200)
        self.assertEqual([a["id"] for a in data["agents"]], ["opencode", "antigravity"])
        self.assertTrue(all(a["ok"] for a in data["agents"]))
        self.assertIn("mcp_note", data["agents"][0])
        self.assertEqual(data["sessions"], [])

        code, snap = self._post("/api/agents/sessions", {"agent": "opencode", "model": "opencode/deepseek-v4.1-flash-free"})
        self.assertEqual(code, 200)
        sid = snap["id"]
        self.assertEqual(snap["current_model"], "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(len(snap["model_options"]), 5)

        # Stream a normal prompt with tool call + diff
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "hello"})
        self.assertEqual(code, 200)
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")
        self.assertEqual(cur["tool_calls"][0]["diffs"][0]["path"], "note.py")
        text = "".join(e.get("text", "") for e in cur["events"] if e["kind"] == "text")
        self.assertEqual(text, "Hello from opencode")

        # Permission roundtrip (validate unknown option rejected)
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "PERM"})
        self.assertEqual(code, 200)
        pending = self._wait_pending(sid)
        self.assertEqual(len(pending), 1)
        rid = pending[0]["request_id"]
        # Unoffered allow_always option must be rejected
        code, _ = self._post(f"/api/agents/sessions/{sid}/permission", {"request_id": rid, "option_id": "allow-all"})
        self.assertEqual(code, 409)
        code, _ = self._post(f"/api/agents/sessions/{sid}/permission", {"request_id": rid, "option_id": "allow-1"})
        self.assertEqual(code, 200)
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")
        self.assertEqual(cur["permissions"][0]["status"], "answered")
        self.assertEqual(cur["permissions"][0]["chosen"]["optionId"], "allow-1")

        # Cross-exclusion: while an ACP prompt runs, Freefall live/dry job is rejected with 409
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "SLOW_CANCEL"})
        self.assertEqual(code, 200)
        code, _ = self._post("/api/run", {"mode": "dry", "text": "scroll"})
        self.assertEqual(code, 409)
        code, _ = self._post(f"/api/agents/sessions/{sid}/cancel", {})
        self.assertEqual(code, 200)
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")

        code, closed = self._post(f"/api/agents/sessions/{sid}/close", {})
        self.assertEqual(code, 200)
        self.assertTrue(closed["closed"])

    def test_free_first_default_saved_pref_and_unavailable_model(self):
        # No explicit model and no saved pref -> first advertised known-free OpenCode ID.
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        self.assertEqual(snap["current_model"], "opencode/deepseek-v4.1-flash-free")
        sid1 = snap["id"]

        # Explicit advertised model is honored and saved as the non-secret preference.
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode", "model": "opencode/muse-ember-1.1-free"})
        self.assertEqual(code, 200)
        self.assertEqual(snap["current_model"], "opencode/muse-ember-1.1-free")
        sid2 = snap["id"]
        # Starting a new session closes the previous idle one (only one live session).
        code, old = self._get(f"/api/agents/sessions/{sid1}")
        self.assertEqual(old["status"], "closed")

        # Saved pref is reused when advertised.
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        self.assertEqual(snap["current_model"], "opencode/muse-ember-1.1-free")
        sid3 = snap["id"]

        # Explicit unadvertised model fails loudly with 400 model_unavailable.
        code, err = self._post("/api/agents/sessions", {"agent": "opencode", "model": "opencode/not-a-model"})
        self.assertEqual(code, 400)
        self.assertEqual(err["code"], "model_unavailable")

        # Antigravity keeps its account default (no hard-coded model) and offers account models.
        code, snap = self._post("/api/agents/sessions", {"agent": "antigravity"})
        self.assertEqual(code, 200)
        self.assertEqual(snap["current_model"], "gemini-4-neon")
        self.assertEqual(snap["tier_name"], "Google AI Pro")
        self.assertEqual({o["value"] for o in snap["model_options"]}, {"gemini-4-neon", "gemini-helium"})
        code, err = self._post("/api/agents/sessions", {"agent": "antigravity", "model": "gemini-not-real"})
        self.assertEqual(code, 400)
        self.assertEqual(err["code"], "model_unavailable")
        _ = sid2, sid3

    def test_second_start_closes_old_session_process(self):
        code, snap1 = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        ms1 = self.srv.app.agents.get_session(snap1["id"])
        assert ms1 is not None
        proc1 = ms1.client._proc
        assert proc1 is not None

        code, snap2 = self._post("/api/agents/sessions", {"agent": "antigravity"})
        self.assertEqual(code, 200)
        self.assertEqual(ms1.status, "closed")
        self.assertIsNotNone(proc1.poll())

        code, listing = self._get("/api/agents/sessions")
        self.assertEqual(code, 200)
        by_id = {s["id"]: s for s in listing["sessions"]}
        self.assertEqual(by_id[snap1["id"]]["status"], "closed")
        self.assertEqual(by_id[snap2["id"]]["status"], "ready")

    def test_start_rejected_while_prompt_running(self):
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        sid = snap["id"]
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "SLOW_CANCEL"})
        self.assertEqual(code, 200)
        code, err = self._post("/api/agents/sessions", {"agent": "antigravity"})
        self.assertEqual(code, 409)
        self.assertIn("running", err["error"])
        code, _ = self._post(f"/api/agents/sessions/{sid}/cancel", {})
        self.assertEqual(code, 200)
        self._wait_idle(sid)
        # Also cannot change options while a prompt is running.
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "SLOW_CANCEL"})
        self.assertEqual(code, 200)
        code, _ = self._post(f"/api/agents/sessions/{sid}/config", {"model": "opencode/muse-ember-1.1-free"})
        self.assertEqual(code, 409)
        self._post(f"/api/agents/sessions/{sid}/cancel", {})
        self._wait_idle(sid)

    def test_cancel_during_pending_permission(self):
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        sid = snap["id"]
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "PERM"})
        self.assertEqual(code, 200)
        pending = self._wait_pending(sid)
        self.assertEqual(len(pending), 1)
        # Cancel while the permission request is still pending.
        code, res = self._post(f"/api/agents/sessions/{sid}/cancel", {})
        self.assertEqual(code, 200)
        self.assertTrue(res["cancelled"])
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")
        self.assertEqual(cur["pending_permissions"], [])
        self.assertEqual(cur["permissions"][0]["status"], "cancelled")
        # Answering the now-cancelled request fails cleanly.
        code, _ = self._post(f"/api/agents/sessions/{sid}/permission", {"request_id": pending[0]["request_id"], "option_id": "allow-1"})
        self.assertEqual(code, 409)
        # Session stays usable afterwards.
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "hello"})
        self.assertEqual(code, 200)
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")

    def test_config_option_update_merges_without_dropping_models(self):
        code, snap = self._post("/api/agents/sessions", {"agent": "opencode"})
        self.assertEqual(code, 200)
        sid = snap["id"]
        code, _ = self._post(f"/api/agents/sessions/{sid}/prompt", {"text": "CFGUPDATE"})
        self.assertEqual(code, 200)
        cur = self._wait_idle(sid)
        self.assertEqual(cur["status"], "ready")
        self.assertEqual(cur["current_model"], "opencode/deepseek-v4.1-flash-free")
        self.assertEqual(len(cur["model_options"]), 5)
        eff = next(o for o in cur["config_options"] if o["id"] == "effort")
        self.assertEqual(eff["currentValue"], "high")
        # Select option via the generic config endpoint (mode=plan).
        code, snap2 = self._post(f"/api/agents/sessions/{sid}/config", {"config_id": "mode", "value": "plan"})
        self.assertEqual(code, 200)
        mode = next(o for o in snap2["config_options"] if o["id"] == "mode")
        self.assertEqual(mode["currentValue"], "plan")

    def test_unknown_agent_and_bad_cwd(self):
        code, err = self._post("/api/agents/sessions", {"agent": "nope"})
        self.assertEqual(code, 400)
        self.assertEqual(err["code"], "unknown_agent")
        code, err = self._post("/api/agents/sessions", {"agent": "opencode", "cwd": str(self.tmp_path / "does-not-exist")})
        self.assertEqual(code, 400)
        self.assertEqual(err["code"], "invalid_request")


class CliAgentRunTests(AcpTestBase):
    def test_agents_run_free_first_default_and_permission_reject(self):
        with self.mock_agents_patch(), mock.patch.object(acp, "resolve_binary", return_value=(sys.executable, None)):
            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rc = cli.main(["agents", "run", "--agent", "opencode", "--text", "hello", "--permission-mode", "reject"])
            self.assertEqual(rc, 0)
            self.assertIn("Hello from opencode", out.getvalue())
            self.assertIn("[OpenCode | model=opencode/deepseek-v4.1-flash-free]", err.getvalue())

            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rc = cli.main(["agents", "run", "--agent", "opencode", "--text", "PERM", "--permission-mode", "reject"])
            self.assertEqual(rc, 0)
            self.assertIn("reject-1", out.getvalue())
            self.assertIn("permission cancelled/rejected", err.getvalue())

            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rc = cli.main(["agents", "run", "--agent", "antigravity", "--text", "hello", "--permission-mode", "reject"])
            self.assertEqual(rc, 0)
            self.assertIn("Hello from antigravity", out.getvalue())
            self.assertIn("[Google Antigravity | model=gemini-4-neon]", err.getvalue())

            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rc = cli.main(["agents", "run", "--agent", "opencode", "--text", "hello", "--model", "opencode/not-real"])
            self.assertEqual(rc, 1)
            self.assertIn("model_unavailable", err.getvalue())

    def test_agents_run_error_classification(self):
        with self.mock_agents_patch(), mock.patch.object(acp, "resolve_binary", return_value=(sys.executable, None)):
            out = io.StringIO()
            err = io.StringIO()
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                rc = cli.main(["agents", "run", "--agent", "antigravity", "--text", "ERR_AUTH"])
            self.assertEqual(rc, 1)
            self.assertIn("not_signed_in", err.getvalue())
            self.assertIn("agy acp --login", err.getvalue())


class DoctorAgentStatusTests(AcpTestBase):
    def test_doctor_status_and_report_include_measured_agent_fields(self):
        probe = {
            "id": "opencode",
            "label": "OpenCode",
            "description": "d",
            "bin_env": config.OPENCODE_BIN_ENV,
            "login_hint": "opencode auth login",
            "preferred_free_models": ["opencode/deepseek-v4.1-flash-free"],
            "internet_note": acp.INTERNET_NOTE,
            "installed": True,
            "binary": "C:/fake/opencode.cmd",
            "initialized": True,
            "ok": True,
            "version": "2.2.6",
            "status_label": "ready (2.2.6)",
            "error_code": None,
            "error": None,
            "capabilities": {},
            "auth_methods": [],
            "mcp_note": "REA stdio MCP (mcp.json) is not injected: this runtime does not advertise stdio MCP (HTTP only).",
        }
        probe_ag = dict(probe, id="antigravity", label="Google Antigravity", login_hint="agy acp --login", preferred_free_models=[], version="1.5.32", status_label="ready (1.5.32)", mcp_note="agy mcp note")
        ff_doc = {"raw_ok": True, "permissions": {"screen_capture": "ok", "microphone": "ok", "input_injection": "ok"}, "display": "1920x1200 px", "brain_running": False, "text": ""}
        doctor._cache.clear()
        try:
            with mock.patch.object(acp, "probe_all", return_value=[probe, probe_ag]), \
                 mock.patch.object(doctor, "freefall_doctor", return_value=ff_doc), \
                 mock.patch.object(doctor, "_stt_status", return_value={"ok": True, "label": "on-device", "detail": "whisper"}), \
                 mock.patch.object(doctor.providers, "ollama_models", return_value=None):
                st = doctor.status()
                rep = doctor.report()
        finally:
            doctor._cache.clear()
        a = st["agents"]["opencode"]
        self.assertTrue(a["ok"])
        self.assertTrue(a["installed"])
        self.assertTrue(a["initialized"])
        self.assertEqual(a["version"], "2.2.6")
        self.assertEqual(a["mcp_note"], probe["mcp_note"])
        self.assertEqual(st["agents"]["antigravity"]["mcp_note"], "agy mcp note")
        self.assertIn("installed=True initialized=True", rep)
        self.assertIn("mcp: " + probe["mcp_note"], rep)
        self.assertIn("known free models: opencode/deepseek-v4.1-flash-free", rep)
        self.assertIn("mcp: agy mcp note", rep)


class CliParserTests(unittest.TestCase):
    def test_agents_subcommands_parse(self):
        parser = cli.build_parser()
        a1 = parser.parse_args(["agents", "status"])
        self.assertEqual(a1.command, "agents")
        self.assertEqual(a1.agent_action, "status")
        a2 = parser.parse_args(["agents", "models", "--agent", "opencode"])
        self.assertEqual(a2.agent, "opencode")
        a3 = parser.parse_args(["agents", "run", "--agent", "antigravity", "--text", "hi", "--model", "m1", "--permission-mode", "reject"])
        self.assertEqual(a3.agent, "antigravity")
        self.assertEqual(a3.permission_mode, "reject")


if __name__ == "__main__":
    unittest.main()
