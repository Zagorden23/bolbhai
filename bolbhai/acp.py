"""Agent Client Protocol (ACP v1) stdio integration for OpenCode and Google Antigravity.

Design and safety invariants:
* Drives official authenticated CLIs (`opencode acp`, `agy acp`) over stdio JSON-RPC 2.0.
* Never asks for, reads, copies, prints, or persists API keys or CLI auth tokens.
* Never falls back silently to another agent, paid API provider, or Ollama.
* Never uses shell interpolation (always argument arrays, shell=False).
* stdout is strictly JSON-RPC protocol; stderr is written to runs/agents/*.stderr.log and
  redacted before surfacing in diagnostics.
* Never auto-approves ACP `session/request_permission` requests.
* Passes `mcpServers: []` to `session/new` so existing agent/MCP configs are never overwritten
  and because neither runtime advertises stdio MCP support for BolBhai's `mcp.json`.
"""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import threading
import time
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable

from . import config

PROTOCOL_VERSION = 1
MAX_EVENTS = 800
MAX_STDERR_LINES = 80
INTERNET_NOTE = "Model service requires internet access; free-tier usage may have rate or quota limits."

# Secret redaction patterns for stderr tails / error messages shown in UI or CLI.
_SECRET_PATTERNS = [
    re.compile(r"(Bearer\s+)[A-Za-z0-9._\-+/=]+", re.I),
    re.compile(r"\b(sk-[A-Za-z0-9_\-]{12,})"),
    re.compile(r"\b(AIza[0-9A-Za-z_\-]{20,})"),
    re.compile(r"\b(ya29\.[0-9A-Za-z_\-\.]{16,})"),
    re.compile(r"\b(gh[pousr]_[A-Za-z0-9]{20,})"),
    re.compile(r'((?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization)["\']?\s*[:=]\s*["\']?)([^\s"\',;}]+)', re.I),
]


def redact_text(text: str) -> str:
    out = text or ""
    for pat in _SECRET_PATTERNS:
        if pat.groups == 2:
            out = pat.sub(r"\1[REDACTED]", out)
        else:
            out = pat.sub("[REDACTED]", out)
    return out


@dataclass(frozen=True)
class AgentSpec:
    id: str
    label: str
    bin_name: str
    bin_env: str
    acp_args: tuple[str, ...]
    login_hint: str
    preferred_free_models: tuple[str, ...] = ()
    description: str = ""


AGENTS: dict[str, AgentSpec] = {
    "opencode": AgentSpec(
        id="opencode",
        label="OpenCode",
        bin_name="opencode",
        bin_env=config.OPENCODE_BIN_ENV,
        acp_args=("acp",),
        login_hint="opencode auth login",
        preferred_free_models=(
            "opencode/deepseek-v4.1-flash-free",
            "opencode/muse-ember-1.1-free",
        ),
        description="Official OpenCode CLI over ACP stdio (uses your signed-in OpenCode account).",
    ),
    "antigravity": AgentSpec(
        id="antigravity",
        label="Google Antigravity",
        bin_name="agy",
        bin_env=config.ANTIGRAVITY_BIN_ENV,
        acp_args=("acp",),
        login_hint="agy acp --login",
        preferred_free_models=(),
        description="Official Google Antigravity CLI over ACP stdio (uses your signed-in Google account).",
    ),
}

AGENT_ORDER: tuple[str, ...] = ("opencode", "antigravity")


class AgentError(RuntimeError):
    def __init__(self, code: str, message: str, *, agent_id: str | None = None):
        super().__init__(message)
        self.code = code
        self.message = redact_text(message)
        self.agent_id = agent_id


def get_spec(agent_id: str) -> AgentSpec:
    key = (agent_id or "").strip().lower()
    if key not in AGENTS:
        raise AgentError("unknown_agent", f"unknown agent '{agent_id}'; expected one of: {', '.join(AGENT_ORDER)}", agent_id=agent_id)
    return AGENTS[key]


def resolve_binary(agent_id: str) -> tuple[str | None, str | None]:
    """Return (executable_path, error_message). Never executes a shell."""
    spec = get_spec(agent_id)

    def _reject_ps1(path: Path, source: str) -> tuple[str | None, str | None] | None:
        if path.suffix.lower() != ".ps1":
            return None
        # PowerShell shims cannot be launched with shell=False; prefer a sibling .cmd/.exe.
        for suffix in (".cmd", ".exe"):
            sibling = path.with_suffix(suffix)
            if sibling.is_file():
                return str(sibling), None
        return None, (
            f"{source} points to a PowerShell script ({path.name}); BolBhai launches without a shell. "
            f"Point {spec.bin_env} at the .cmd/.exe or leave it unset to resolve from PATH"
        )

    override = os.environ.get(spec.bin_env, "").strip()
    if override:
        p = Path(override)
        if not p.is_file():
            return None, f"{spec.bin_env} points to a missing file: {override}"
        bad = _reject_ps1(p, spec.bin_env)
        if bad is not None:
            return bad
        return str(p), None
    found = shutil.which(spec.bin_name)
    if found:
        bad = _reject_ps1(Path(found), "PATH")
        if bad is not None:
            return bad
        return found, None
    return None, f"{spec.bin_name} CLI not found on PATH (install it or set {spec.bin_env})"


def classify_error(raw: Any, agent_id: str | None = None) -> tuple[str, str]:
    """Classify a raw error dict/exception/string into (code, actionable_message)."""
    if isinstance(raw, AgentError):
        return raw.code, raw.message
    spec = AGENTS.get(agent_id or "")
    login_hint = spec.login_hint if spec else "run the agent CLI login command"
    code_num = None
    msg = ""
    if isinstance(raw, dict):
        code_num = raw.get("code")
        msg = str(raw.get("message") or raw.get("error") or "")
        data = raw.get("data")
        if isinstance(data, dict) and data.get("details"):
            msg = f"{msg} ({data['details']})" if msg else str(data["details"])
        elif isinstance(data, str) and data:
            msg = f"{msg} ({data})" if msg else data
    else:
        msg = str(raw or "")
    msg = redact_text(msg).strip()
    low = msg.lower()

    if code_num == -32000 or any(k in low for k in ("not signed in", "auth required", "authentication required", "unauthenticated", "unauthorized", "login required", "please log in", "please sign in", "401")):
        return "not_signed_in", f"Not signed in. Run `{login_hint}` in a terminal and retry. ({msg or 'authentication required'})"
    if any(k in low for k in ("rate limit", "rate_limit", "too many requests", "quota", "resource exhausted", "429", "limit reached")):
        return "rate_limited", f"Rate limited or quota reached. Wait and retry, or choose another model. ({msg})"
    if any(k in low for k in ("model not found", "unknown model", "model unavailable", "invalid model", "not available", "unsupported model", "not listed")):
        return "model_unavailable", f"Requested model is unavailable. Pick a model advertised by the agent. ({msg})"
    if any(k in low for k in ("not found on path", "missing file", "filenotfounderror", "cli_missing")):
        return "cli_missing", msg or f"{spec.bin_name if spec else 'agent'} CLI is missing"
    if any(k in low for k in ("broken pipe", "process exited", "process stopped", "unexpected eof", "eof", "connection closed")):
        return "process_stopped", msg or "Agent process stopped unexpectedly."
    if code_num in (-32700, -32600, -32601, -32602):
        return "protocol_error", msg or f"ACP protocol error ({code_num})"
    return "agent_error", msg or "Unknown agent error"


def _mcp_note(capabilities: dict[str, Any] | None) -> str:
    caps = capabilities or {}
    mcp = caps.get("mcpCapabilities") or caps.get("mcp_capabilities") or {}
    if isinstance(mcp, dict) and mcp.get("stdio"):
        return "Runtime advertises stdio MCP support; BolBhai leaves mcpServers empty to avoid altering your agent setup."
    return "REA stdio MCP (mcp.json) is not injected: this runtime does not advertise stdio MCP (HTTP only). The agent uses tools configured in its own CLI runtime and workspace .agents/skills."


# --------------------------------------------------------------------------- preferences (non-secret)


def load_prefs() -> dict[str, Any]:
    path = config.AGENT_STATE_FILE
    default: dict[str, Any] = {"selected_agent": "opencode", "models": {}, "options": {}}
    if not path.is_file():
        return default
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return default
        selected = str(data.get("selected_agent") or "opencode")
        if selected not in AGENTS:
            selected = "opencode"
        models = data.get("models") if isinstance(data.get("models"), dict) else {}
        options = data.get("options") if isinstance(data.get("options"), dict) else {}
        return {
            "selected_agent": selected,
            "models": {str(k): str(v) for k, v in models.items() if k in AGENTS and isinstance(v, str) and v},
            "options": {
                str(k): {str(ok): str(ov) for ok, ov in v.items() if isinstance(ov, str)}
                for k, v in options.items()
                if k in AGENTS and isinstance(v, dict)
            },
        }
    except Exception:
        return default


def save_prefs(prefs: dict[str, Any]) -> None:
    clean = {
        "selected_agent": prefs.get("selected_agent") if prefs.get("selected_agent") in AGENTS else "opencode",
        "models": {str(k): str(v) for k, v in (prefs.get("models") or {}).items() if k in AGENTS and v},
        "options": {
            str(k): {str(ok): str(ov) for ok, ov in v.items() if ov}
            for k, v in (prefs.get("options") or {}).items()
            if k in AGENTS and isinstance(v, dict)
        },
    }
    path = config.AGENT_STATE_FILE
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(clean, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def default_model_for(agent_id: str, meta: dict[str, Any], prefs: dict[str, Any] | None = None) -> str | None:
    """Pick a default model only from what the ACP session actually advertised.

    Priority: saved (non-secret) preference -> first advertised known-free OpenCode ID ->
    None (leave the agent's own advertised default in place).
    """
    spec = AGENTS.get(agent_id)
    if not spec:
        return None
    prefs = prefs if prefs is not None else load_prefs()
    advertised = {o["value"] for o in (meta.get("model_options") or []) if o.get("value")}
    advertised |= {o["value"] for o in (meta.get("available_models") or []) if o.get("value")}
    saved = (prefs.get("models") or {}).get(agent_id)
    if saved and saved in advertised:
        return saved
    if agent_id == "opencode":
        for model_id in spec.preferred_free_models:
            if model_id in advertised:
                return model_id
    return None


# --------------------------------------------------------------------------- session metadata parsing


def _normalize_model_options(agent_id: str, options: list[dict[str, Any]]) -> list[dict[str, Any]]:
    spec = AGENTS.get(agent_id)
    preferred = list(spec.preferred_free_models) if spec else []
    preferred_rank = {m: i for i, m in enumerate(preferred)}
    out: list[dict[str, Any]] = []
    for raw in options:
        if not isinstance(raw, dict):
            continue
        val = str(raw.get("value") or raw.get("modelId") or "").strip()
        if not val:
            continue
        name = str(raw.get("name") or val)
        if val in preferred_rank:
            group = "recommended_free"
            order = (0, preferred_rank[val], val)
        elif agent_id == "opencode" and val.startswith("opencode/") and val.endswith("-free"):
            group = "free"
            order = (1, 0, val)
        else:
            group = "other"
            order = (2, 0, name.lower())
        item: dict[str, Any] = {"value": val, "name": name, "group": group}
        if raw.get("description"):
            item["description"] = str(raw["description"])
        out.append({"_order": order, **item})
    out.sort(key=lambda x: x["_order"])
    for item in out:
        item.pop("_order", None)
    return out


def extract_session_meta(agent_id: str, result: dict[str, Any]) -> dict[str, Any]:
    """Normalize `session/new` (and `config_option_update`) across OpenCode and Antigravity shapes."""
    raw_configs = result.get("configOptions") if isinstance(result.get("configOptions"), list) else []
    config_options: list[dict[str, Any]] = []
    current_model: str | None = None
    model_config_id: str | None = None
    model_options: list[dict[str, Any]] = []

    for opt in raw_configs:
        if not isinstance(opt, dict):
            continue
        oid = str(opt.get("id") or "")
        cat = str(opt.get("category") or oid)
        otype = str(opt.get("type") or "select")
        cur = opt.get("currentValue")
        raw_opts = opt.get("options") if isinstance(opt.get("options"), list) else []
        if oid == "model" or cat == "model":
            norm_opts = _normalize_model_options(agent_id, raw_opts)
            model_config_id = oid or "model"
            model_options = norm_opts
            if cur is not None:
                current_model = str(cur)
        else:
            norm_opts = [
                {
                    "value": str(o.get("value") or ""),
                    "name": str(o.get("name") or o.get("value") or ""),
                    **({"description": str(o["description"])} if o.get("description") else {}),
                }
                for o in raw_opts
                if isinstance(o, dict) and o.get("value") is not None
            ]
        config_options.append(
            {
                "id": oid,
                "name": str(opt.get("name") or oid),
                "category": cat,
                "type": otype,
                "currentValue": str(cur) if cur is not None else "",
                "options": norm_opts,
            }
        )

    # Legacy/parallel `models` field (advertised by Antigravity 1.5.32 alongside configOptions)
    raw_models = result.get("models") if isinstance(result.get("models"), dict) else {}
    available_models_raw = raw_models.get("availableModels") if isinstance(raw_models.get("availableModels"), list) else []
    available_models = _normalize_model_options(agent_id, available_models_raw) if available_models_raw else []
    legacy_current_model = str(raw_models.get("currentModelId") or "") or None
    if not current_model and legacy_current_model:
        current_model = legacy_current_model
    if not model_options and available_models:
        model_options = available_models

    # Legacy/parallel `modes` field
    raw_modes = result.get("modes") if isinstance(result.get("modes"), dict) else {}
    available_modes = [
        {
            "value": str(m.get("id") or ""),
            "name": str(m.get("name") or m.get("id") or ""),
            **({"description": str(m["description"])} if m.get("description") else {}),
        }
        for m in (raw_modes.get("availableModes") or [])
        if isinstance(m, dict) and m.get("id")
    ]
    current_mode = str(raw_modes.get("currentModeId") or "") or None

    # Read-only tier display metadata (Antigravity reports `_meta.antigravity.tier.name`)
    meta = result.get("_meta") if isinstance(result.get("_meta"), dict) else {}
    ag_meta = meta.get("antigravity") if isinstance(meta.get("antigravity"), dict) else {}
    tier = ag_meta.get("tier") if isinstance(ag_meta.get("tier"), dict) else {}
    tier_name = str(tier.get("name") or "") or None

    return {
        "session_id": str(result.get("sessionId") or ""),
        "config_options": config_options,
        "model_config_id": model_config_id,
        "model_options": model_options,
        "available_models": available_models,
        "current_model": current_model,
        "legacy_current_model": legacy_current_model,
        "modes": available_modes,
        "current_mode": current_mode,
        "tier_name": tier_name,
    }


def _kill_process_tree(proc: subprocess.Popen) -> None:
    """Terminate a child process (and its tree on Windows, e.g. opencode.CMD -> opencode.exe)."""
    if proc.poll() is not None:
        return
    if os.name == "nt":
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            subprocess.run(
                ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                timeout=5,
                creationflags=creationflags,
                shell=False,
            )
            proc.wait(timeout=3)
            return
        except Exception:
            pass
    try:
        proc.terminate()
        proc.wait(timeout=3)
    except Exception:
        try:
            proc.kill()
            proc.wait(timeout=2)
        except Exception:
            pass


# --------------------------------------------------------------------------- ACP stdio client


class AcpClient:
    """Thread-safe newline-delimited JSON-RPC 2.0 client for an ACP stdio subprocess."""

    def __init__(
        self,
        agent_id: str,
        argv: list[str],
        *,
        cwd: str | None = None,
        on_update: Callable[[dict[str, Any]], None] | None = None,
        on_permission: Callable[[dict[str, Any]], None] | None = None,
        on_exit: Callable[[int | None, str], None] | None = None,
        log_dir: Path | None = None,
    ):
        self.agent_id = agent_id
        self.argv = list(argv)
        self.cwd = cwd or str(config.ROOT)
        self.on_update = on_update
        self.on_permission = on_permission
        self.on_exit = on_exit
        self._log_dir = log_dir or config.AGENT_LOGS_DIR

        self._proc: subprocess.Popen | None = None
        self._write_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._meta_lock = threading.Lock()
        self._next_id = 0
        self._pending: dict[int, tuple[threading.Event, dict[str, Any]]] = {}
        self._pending_permissions: dict[str, Any] = {}  # str(rpc_id) -> raw rpc_id
        self._stderr_tail: deque[str] = deque(maxlen=MAX_STDERR_LINES)
        self._protocol_noise_count = 0
        self._closed = False
        self._stdout_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._stderr_log = None
        self.stderr_log_path: Path | None = None

        self.agent_info: dict[str, Any] = {}
        self.agent_capabilities: dict[str, Any] = {}
        self.auth_methods: list[dict[str, str]] = []
        self.protocol_version: int | None = None
        self.session_meta: dict[str, Any] = {}

    def start(self) -> None:
        if not Path(self.cwd).is_dir():
            raise AgentError("invalid_request", f"working directory does not exist: {self.cwd}", agent_id=self.agent_id)
        self._log_dir.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        self.stderr_log_path = self._log_dir / f"{self.agent_id}-{stamp}-{os.getpid()}-{id(self) & 0xFFFF:x}.stderr.log"
        self._stderr_log = open(self.stderr_log_path, "ab")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        try:
            self._proc = subprocess.Popen(
                self.argv,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                cwd=self.cwd,
                shell=False,
                bufsize=0,
                creationflags=creationflags,
            )
        except FileNotFoundError as exc:
            self._close_log()
            raise AgentError("cli_missing", f"executable not found: {self.argv[0]}", agent_id=self.agent_id) from exc
        except OSError as exc:
            self._close_log()
            raise AgentError("process_stopped", f"failed to start {self.argv[0]}: {exc}", agent_id=self.agent_id) from exc

        self._stdout_thread = threading.Thread(target=self._read_stdout, name=f"acp-out-{self.agent_id}", daemon=True)
        self._stderr_thread = threading.Thread(target=self._read_stderr, name=f"acp-err-{self.agent_id}", daemon=True)
        self._stdout_thread.start()
        self._stderr_thread.start()

    def _close_log(self) -> None:
        if self._stderr_log is not None:
            try:
                self._stderr_log.close()
            except Exception:
                pass
            self._stderr_log = None

    def is_alive(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def stderr_tail(self, limit: int = 12) -> str:
        with self._state_lock:
            lines = list(self._stderr_tail)[-limit:]
        return "\n".join(lines).strip()

    def protocol_noise_count(self) -> int:
        with self._state_lock:
            return self._protocol_noise_count

    def _send_json(self, payload: dict[str, Any]) -> None:
        if self._proc is None or self._proc.stdin is None or self._closed:
            raise AgentError("process_stopped", "agent process is not running", agent_id=self.agent_id)
        raw = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
        try:
            with self._write_lock:
                view = memoryview(raw)
                while view:
                    written = self._proc.stdin.write(view)
                    if written is None:  # buffered stream accepted everything
                        break
                    if written <= 0:
                        raise BrokenPipeError("stdin write returned 0 bytes")
                    view = view[written:]
                self._proc.stdin.flush()
        except (BrokenPipeError, OSError, ValueError) as exc:
            tail = self.stderr_tail(6)
            detail = f" ({tail})" if tail else ""
            code, msg = classify_error(f"process stopped while writing to stdin{detail}", self.agent_id)
            raise AgentError(code, msg, agent_id=self.agent_id) from exc

    def request(self, method: str, params: dict[str, Any], timeout: float = 30.0) -> dict[str, Any]:
        ev = threading.Event()
        box: dict[str, Any] = {}
        with self._state_lock:
            self._next_id += 1
            rid = self._next_id
            self._pending[rid] = (ev, box)
        try:
            self._send_json({"jsonrpc": "2.0", "id": rid, "method": method, "params": params})
        except Exception:
            with self._state_lock:
                self._pending.pop(rid, None)
            raise
        if not ev.wait(timeout):
            with self._state_lock:
                self._pending.pop(rid, None)
            raise AgentError("timeout", f"timed out waiting for '{method}' response ({timeout:.0f}s)", agent_id=self.agent_id)
        if "transport_error" in box:
            raise AgentError("process_stopped", box["transport_error"], agent_id=self.agent_id)
        if "error" in box:
            code, msg = classify_error(box["error"], self.agent_id)
            raise AgentError(code, msg, agent_id=self.agent_id)
        res = box.get("result")
        return res if isinstance(res, dict) else {}

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self._send_json({"jsonrpc": "2.0", "method": method, "params": params})

    def _fail_all_pending(self, reason: str) -> None:
        with self._state_lock:
            pending = list(self._pending.values())
            self._pending.clear()
            self._pending_permissions.clear()
        for ev, box in pending:
            box["transport_error"] = reason
            ev.set()

    def _read_stderr(self) -> None:
        assert self._proc is not None and self._proc.stderr is not None
        try:
            for raw in iter(self._proc.stderr.readline, b""):
                if self._stderr_log is not None:
                    try:
                        self._stderr_log.write(raw)
                        self._stderr_log.flush()
                    except Exception:
                        pass
                line = redact_text(raw.decode("utf-8", errors="replace").rstrip("\r\n"))
                if line:
                    with self._state_lock:
                        self._stderr_tail.append(line)
        except Exception:
            pass
        finally:
            try:
                self._proc.stderr.close()
            except Exception:
                pass

    def _read_stdout(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        try:
            for raw in iter(self._proc.stdout.readline, b""):
                line = raw.decode("utf-8", errors="replace").strip()
                if not line:
                    continue
                try:
                    msg = json.loads(line)
                except json.JSONDecodeError:
                    with self._state_lock:
                        self._protocol_noise_count += 1
                    continue
                if not isinstance(msg, dict):
                    with self._state_lock:
                        self._protocol_noise_count += 1
                    continue
                self._handle_message(msg)
        except Exception:
            pass
        finally:
            try:
                self._proc.stdout.close()
            except Exception:
                pass
            code = self._proc.poll()
            tail = self.stderr_tail(8)
            reason = f"agent process stopped (exit {code})" if code is not None else "agent process stopped unexpectedly"
            if tail:
                reason = f"{reason}: {tail}"
            self._fail_all_pending(reason)
            if self.on_exit and not self._closed:
                try:
                    self.on_exit(code, redact_text(reason))
                except Exception:
                    pass

    def _handle_message(self, msg: dict[str, Any]) -> None:
        # Incoming response to a client request
        if "method" not in msg and "id" in msg:
            rid = msg["id"]
            with self._state_lock:
                entry = self._pending.pop(rid, None)
            if entry:
                ev, box = entry
                if "error" in msg:
                    box["error"] = msg["error"]
                else:
                    box["result"] = msg.get("result")
                ev.set()
            return

        method = str(msg.get("method") or "")
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}

        # Incoming notification
        if "id" not in msg:
            if method == "session/update" and self.on_update:
                try:
                    self.on_update(params)
                except Exception:
                    pass
            return

        # Incoming agent -> client request (MUST reply with matching id)
        rpc_id = msg["id"]
        if method == "session/request_permission":
            req_key = str(rpc_id)
            with self._state_lock:
                self._pending_permissions[req_key] = rpc_id
            if self.on_permission:
                try:
                    self.on_permission({"request_id": req_key, **params})
                except Exception:
                    self.respond_permission(req_key, cancelled=True)
            else:
                # Fail closed: never auto-approve when no interactive handler is attached.
                self.respond_permission(req_key, cancelled=True)
            return

        # Unsupported client capability / unknown request: return JSON-RPC Method Not Found.
        try:
            self._send_json(
                {
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "error": {"code": -32601, "message": f"Method not supported by BolBhai client: {method}"},
                }
            )
        except Exception:
            pass

    def respond_permission(self, request_id: str, *, option_id: str | None = None, cancelled: bool = False) -> bool:
        with self._state_lock:
            rpc_id = self._pending_permissions.pop(str(request_id), None)
        if rpc_id is None:
            return False
        if cancelled or not option_id:
            result = {"outcome": {"outcome": "cancelled"}}
        else:
            result = {"outcome": {"outcome": "selected", "optionId": option_id}}
        self._send_json({"jsonrpc": "2.0", "id": rpc_id, "result": result})
        return True

    def cancel_pending_permissions(self) -> int:
        with self._state_lock:
            items = list(self._pending_permissions.items())
            self._pending_permissions.clear()
        for _key, rpc_id in items:
            try:
                self._send_json({"jsonrpc": "2.0", "id": rpc_id, "result": {"outcome": {"outcome": "cancelled"}}})
            except Exception:
                pass
        return len(items)

    # ---- ACP methods

    def initialize(self, timeout: float = 20.0) -> dict[str, Any]:
        res = self.request(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "clientCapabilities": {
                    "fs": {"readTextFile": False, "writeTextFile": False},
                    "terminal": False,
                },
                "clientInfo": {"name": "bolbhai", "version": "0.1.0"},
            },
            timeout=timeout,
        )
        self.protocol_version = res.get("protocolVersion") if isinstance(res.get("protocolVersion"), int) else None
        self.agent_info = res.get("agentInfo") if isinstance(res.get("agentInfo"), dict) else {}
        self.agent_capabilities = res.get("agentCapabilities") if isinstance(res.get("agentCapabilities"), dict) else {}
        raw_auth = res.get("authMethods") if isinstance(res.get("authMethods"), list) else []
        self.auth_methods = [
            {"id": str(a.get("id") or ""), "name": str(a.get("name") or ""), "description": str(a.get("description") or "")}
            for a in raw_auth
            if isinstance(a, dict)
        ]
        return res

    def new_session(
        self,
        cwd: str | None = None,
        timeout: float = 30.0,
        mcp_servers: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        # Pass mcpServers: [] by default; only attach opt-in authenticated HTTP MCP entries.
        res = self.request(
            "session/new",
            {"cwd": cwd or self.cwd, "mcpServers": list(mcp_servers or [])},
            timeout=timeout,
        )
        meta = extract_session_meta(self.agent_id, res)
        if not meta["session_id"]:
            raise AgentError("protocol_error", "agent did not return a sessionId", agent_id=self.agent_id)
        with self._meta_lock:
            self.session_meta = meta
        return meta

    def apply_config_options(self, session_id: str, config_options: list[dict[str, Any]]) -> dict[str, Any]:
        """Merge an ACP `configOptions` snapshot into session_meta without dropping advertised models."""
        with self._meta_lock:
            prev = self.session_meta or {}
            updated = extract_session_meta(
                self.agent_id,
                {
                    "sessionId": session_id,
                    "configOptions": config_options,
                    "models": {
                        "availableModels": prev.get("available_models") or [],
                        "currentModelId": prev.get("legacy_current_model"),
                    },
                    "modes": {
                        "availableModes": prev.get("modes") or [],
                        "currentModeId": prev.get("current_mode"),
                    },
                    "_meta": {"antigravity": {"tier": {"name": prev.get("tier_name")}}} if prev.get("tier_name") else {},
                },
            )
            has_model_option = any(
                isinstance(o, dict) and (o.get("id") == "model" or o.get("category") == "model") for o in config_options
            )
            if not has_model_option:
                updated["model_config_id"] = prev.get("model_config_id")
                updated["model_options"] = prev.get("model_options") or updated.get("model_options") or []
                if not updated.get("current_model"):
                    updated["current_model"] = prev.get("current_model")
            self.session_meta = updated
            return updated

    def set_config_option(self, session_id: str, config_id: str, value: str, timeout: float = 20.0) -> dict[str, Any]:
        res = self.request(
            "session/set_config_option",
            {"sessionId": session_id, "configId": config_id, "value": value},
            timeout=timeout,
        )
        if isinstance(res.get("configOptions"), list):
            self.apply_config_options(session_id, res["configOptions"])
        return res

    def set_model(self, session_id: str, model_id: str, timeout: float = 20.0) -> dict[str, Any]:
        """Select a model using the capability the agent actually advertises. Fails loudly if unavailable."""
        wanted = (model_id or "").strip()
        if not wanted:
            raise AgentError("model_unavailable", "model ID cannot be empty", agent_id=self.agent_id)
        with self._meta_lock:
            meta = dict(self.session_meta)
        cfg_id = meta.get("model_config_id")
        cfg_values = {o["value"] for o in (meta.get("model_options") or [])}
        legacy_values = {o["value"] for o in (meta.get("available_models") or [])}

        if cfg_id and wanted in cfg_values:
            return self.set_config_option(session_id, cfg_id, wanted, timeout=timeout)
        if wanted in legacy_values:
            res = self.request("session/set_model", {"sessionId": session_id, "modelId": wanted}, timeout=timeout)
            with self._meta_lock:
                self.session_meta["current_model"] = wanted
                self.session_meta["legacy_current_model"] = wanted
            return res
        raise AgentError(
            "model_unavailable",
            f"Model '{wanted}' is not advertised by {AGENTS[self.agent_id].label}. Pick an advertised model.",
            agent_id=self.agent_id,
        )

    def prompt(self, session_id: str, text: str, timeout: float = 300.0) -> dict[str, Any]:
        if not (text or "").strip():
            raise AgentError("invalid_request", "prompt text is required", agent_id=self.agent_id)
        return self.request(
            "session/prompt",
            {"sessionId": session_id, "prompt": [{"type": "text", "text": text}]},
            timeout=timeout,
        )

    def cancel(self, session_id: str) -> None:
        self.cancel_pending_permissions()
        self.notify("session/cancel", {"sessionId": session_id})

    def supports_close(self) -> bool:
        sc = self.agent_capabilities.get("sessionCapabilities") or self.agent_capabilities.get("session_capabilities") or {}
        return isinstance(sc, dict) and "close" in sc

    def close_session(self, session_id: str, timeout: float = 5.0) -> None:
        if not session_id or not self.is_alive() or not self.supports_close():
            return
        try:
            self.request("session/close", {"sessionId": session_id}, timeout=timeout)
        except Exception:
            pass

    def shutdown(self) -> None:
        if self._closed:
            return
        sid = self.session_meta.get("session_id")
        if sid and self.is_alive():
            self.cancel_pending_permissions()
            self.close_session(sid, timeout=3.0)
        self._closed = True
        proc = self._proc
        if proc is not None:
            if proc.stdin is not None:
                try:
                    proc.stdin.close()
                except Exception:
                    pass
            try:
                proc.wait(timeout=2.0)
            except Exception:
                _kill_process_tree(proc)
        self._fail_all_pending("session closed")
        if self._stdout_thread is not None:
            self._stdout_thread.join(timeout=2.0)
        if self._stderr_thread is not None:
            self._stderr_thread.join(timeout=2.0)
        self._close_log()

    def __enter__(self) -> "AcpClient":
        self.start()
        return self

    def __exit__(self, *_exc) -> None:
        self.shutdown()


# --------------------------------------------------------------------------- probing / discovery


def probe_agent(agent_id: str, timeout: float = 20.0) -> dict[str, Any]:
    """Measure real installation and ACP initialize readiness without leaking credentials."""
    spec = get_spec(agent_id)
    exe, err = resolve_binary(agent_id)
    base: dict[str, Any] = {
        "id": spec.id,
        "label": spec.label,
        "description": spec.description,
        "bin_env": spec.bin_env,
        "login_hint": spec.login_hint,
        "preferred_free_models": list(spec.preferred_free_models),
        "internet_note": INTERNET_NOTE,
        "installed": bool(exe),
        "binary": exe,
        "initialized": False,
        "ok": False,
        "version": None,
        "status_label": "missing",
        "error_code": None,
        "error": None,
        "capabilities": {},
        "auth_methods": [],
        "mcp_note": "",
    }
    if not exe:
        base["error_code"] = "cli_missing"
        base["error"] = err
        return base

    client = AcpClient(spec.id, [exe, *spec.acp_args])
    try:
        client.start()
        client.initialize(timeout=timeout)
        info = client.agent_info
        ver = str(info.get("version") or "").strip() or None
        caps = client.agent_capabilities
        base.update(
            {
                "initialized": True,
                "ok": True,
                "version": ver,
                "status_label": f"ready ({ver})" if ver else "ready",
                "capabilities": {
                    "load_session": bool(caps.get("loadSession") or caps.get("load_session")),
                    "session_close": client.supports_close(),
                    "image_prompt": bool((caps.get("promptCapabilities") or {}).get("image")),
                    "http_mcp": bool(((caps.get("mcpCapabilities") or caps.get("mcp_capabilities") or {}).get("http"))),
                    "stdio_mcp": bool(((caps.get("mcpCapabilities") or caps.get("mcp_capabilities") or {}).get("stdio"))),
                },
                "auth_methods": client.auth_methods,
                "mcp_note": _mcp_note(caps),
            }
        )
    except AgentError as exc:
        base["status_label"] = exc.code.replace("_", " ")
        base["error_code"] = exc.code
        base["error"] = exc.message
    except Exception as exc:
        code, msg = classify_error(exc, spec.id)
        base["status_label"] = code.replace("_", " ")
        base["error_code"] = code
        base["error"] = msg
    finally:
        client.shutdown()
    return base


def probe_all(timeout: float = 20.0) -> list[dict[str, Any]]:
    return [probe_agent(aid, timeout=timeout) for aid in AGENT_ORDER]


def list_models(agent_id: str, *, cwd: str | None = None, timeout: float = 30.0) -> dict[str, Any]:
    """Start a temporary ACP session, read advertised models/options, and close cleanly."""
    spec = get_spec(agent_id)
    exe, err = resolve_binary(agent_id)
    if not exe:
        raise AgentError("cli_missing", err or f"{spec.bin_name} not found", agent_id=agent_id)
    with AcpClient(spec.id, [exe, *spec.acp_args], cwd=cwd) as client:
        client.initialize(timeout=timeout)
        meta = client.new_session(cwd=cwd, timeout=timeout)
        return {
            "agent": spec.id,
            "label": spec.label,
            "version": client.agent_info.get("version"),
            "tier_name": meta.get("tier_name"),
            "current_model": meta.get("current_model"),
            "model_options": meta.get("model_options") or [],
            "available_models": meta.get("available_models") or [],
            "config_options": meta.get("config_options") or [],
        }


# --------------------------------------------------------------------------- live session manager (dashboard)


def _summarize_tool_call(raw: dict[str, Any]) -> dict[str, Any]:
    """Normalize an ACP tool_call / tool_call_update payload for safe UI rendering."""
    content_items = []
    diffs = []
    for item in (raw.get("content") or []):
        if not isinstance(item, dict):
            continue
        itype = item.get("type")
        if itype == "diff":
            diffs.append(
                {
                    "path": str(item.get("path") or ""),
                    "oldText": str(item.get("oldText") if item.get("oldText") is not None else ""),
                    "newText": str(item.get("newText") if item.get("newText") is not None else ""),
                }
            )
        elif itype == "content" and isinstance(item.get("content"), dict):
            inner = item["content"]
            if inner.get("type") == "text":
                content_items.append(redact_text(str(inner.get("text") or "")))
        elif itype == "terminal":
            content_items.append(f"[terminal: {item.get('terminalId', '')}]")
    locations = [
        str(loc.get("path") or "") + (f":{loc['line']}" if loc.get("line") else "")
        for loc in (raw.get("locations") or [])
        if isinstance(loc, dict) and loc.get("path")
    ]
    out: dict[str, Any] = {}
    for src, dst in (("toolCallId", "id"), ("title", "title"), ("kind", "kind"), ("status", "status")):
        if raw.get(src) is not None:
            out[dst] = str(raw[src])
    if locations:
        out["locations"] = locations
    if raw.get("rawInput") is not None:
        out["input"] = redact_text(json.dumps(raw["rawInput"], ensure_ascii=False))[:2000] if not isinstance(raw["rawInput"], str) else redact_text(raw["rawInput"])[:2000]
    if raw.get("rawOutput") is not None:
        out["output"] = redact_text(json.dumps(raw["rawOutput"], ensure_ascii=False))[:4000] if not isinstance(raw["rawOutput"], str) else redact_text(raw["rawOutput"])[:4000]
    if content_items:
        out["text"] = "\n".join(content_items)[:4000]
    if diffs:
        out["diffs"] = diffs
    return out


@dataclass
class ManagedSession:
    id: str
    agent_id: str
    label: str
    client: AcpClient
    acp_session_id: str
    status: str = "ready"  # ready | running | closed | stopped | error
    error_code: str | None = None
    error: str | None = None
    meta: dict[str, Any] = field(default_factory=dict)
    created_at: float = field(default_factory=time.time)
    ended_at: float | None = None
    events: deque = field(default_factory=lambda: deque(maxlen=MAX_EVENTS))
    seq: int = 0
    tool_calls: dict[str, dict[str, Any]] = field(default_factory=dict)
    tool_order: list[str] = field(default_factory=list)
    plan: list[dict[str, Any]] = field(default_factory=list)
    usage: dict[str, Any] = field(default_factory=dict)
    title: str | None = None
    freefall_mcp: Any = None
    permissions: dict[str, dict[str, Any]] = field(default_factory=dict)
    permission_order: list[str] = field(default_factory=list)
    lock: threading.Lock = field(default_factory=threading.Lock)
    cancel_requested: bool = False

    def push_event(self, kind: str, data: dict[str, Any]) -> None:
        with self.lock:
            self.seq += 1
            self.events.append({"seq": self.seq, "ts": time.time(), "kind": kind, **data})

    def snapshot(self, after_seq: int = 0) -> dict[str, Any]:
        with self.lock:
            ev = [e for e in self.events if e["seq"] > after_seq]
            tools = [dict(self.tool_calls[tid]) for tid in self.tool_order if tid in self.tool_calls]
            perms = [dict(self.permissions[pid]) for pid in self.permission_order if pid in self.permissions]
            pending_perms = [p for p in perms if p["status"] == "pending"]
            meta = self.meta
            return {
                "id": self.id,
                "acp_session_id": self.acp_session_id,
                "agent": self.agent_id,
                "label": self.label,
                "version": self.client.agent_info.get("version"),
                "status": self.status,
                "error_code": self.error_code,
                "error": self.error,
                "current_model": meta.get("current_model"),
                "model_config_id": meta.get("model_config_id"),
                "model_options": meta.get("model_options") or [],
                "config_options": meta.get("config_options") or [],
                "tier_name": meta.get("tier_name"),
                "title": self.title,
                "usage": dict(self.usage),
                "freefall_mcp": bool(self.freefall_mcp and self.freefall_mcp.is_running()),
                "mcp_note": _mcp_note(self.client.agent_capabilities),
                "internet_note": INTERNET_NOTE,
                "seq": self.seq,
                "events": ev,
                "tool_calls": tools[-60:],
                "plan": list(self.plan),
                "permissions": perms[-40:],
                "pending_permissions": pending_perms,
                "created_at": self.created_at,
                "ended_at": self.ended_at,
                "stderr_log": str(self.client.stderr_log_path) if self.client.stderr_log_path else None,
            }


class AgentManager:
    """Owns live ACP sessions for the dashboard server, respecting one-running-prompt-at-a-time."""

    def __init__(self, *, external_busy_fn: Callable[[], bool] | None = None):
        self._sessions: dict[str, ManagedSession] = {}
        self._order: list[str] = []
        self._lock = threading.Lock()
        self._start_lock = threading.Lock()
        self._counter = 0
        self._external_busy_fn = external_busy_fn
        self._probe_cache: tuple[float, list[dict[str, Any]]] | None = None

    def list_agents(self, refresh: bool = False) -> list[dict[str, Any]]:
        now = time.time()
        if not refresh and self._probe_cache and now - self._probe_cache[0] < 60.0:
            return self._probe_cache[1]
        data = probe_all()
        self._probe_cache = (now, data)
        return data

    def has_running_prompt(self) -> bool:
        with self._lock:
            return any(s.status == "running" for s in self._sessions.values())

    def list_sessions(self) -> list[dict[str, Any]]:
        with self._lock:
            sessions = [self._sessions[sid] for sid in self._order if sid in self._sessions]
        return [
            {
                "id": s.id,
                "agent": s.agent_id,
                "label": s.label,
                "status": s.status,
                "current_model": s.meta.get("current_model"),
                "tier_name": s.meta.get("tier_name"),
                "pending_permissions": sum(1 for p in s.permissions.values() if p["status"] == "pending"),
                "created_at": s.created_at,
            }
            for s in sessions[-10:]
        ]

    def get_session(self, sid: str) -> ManagedSession | None:
        with self._lock:
            return self._sessions.get(sid)

    def start_session(
        self,
        agent_id: str,
        *,
        model: str | None = None,
        cwd: str | None = None,
        with_freefall_mcp: bool = False,
    ) -> ManagedSession:
        """Start one ACP session. Only one live session is kept; a new session replaces an idle one.

        Model choice is limited to models the ACP session actually advertises:
        explicit `model` (must be advertised, else `model_unavailable`), else the saved non-secret
        preference, else (OpenCode) the first advertised known-free ID, else the agent's default.
        """
        spec = get_spec(agent_id)
        explicit_model = (model or "").strip() or None
        workdir = cwd or str(config.ROOT)
        if not Path(workdir).is_dir():
            raise AgentError("invalid_request", f"working directory does not exist: {workdir}", agent_id=spec.id)

        with self._start_lock:
            exe, err = resolve_binary(spec.id)
            if not exe:
                raise AgentError("cli_missing", err or f"{spec.bin_name} CLI missing", agent_id=spec.id)

            with self._lock:
                if any(s.status == "running" for s in self._sessions.values()):
                    raise RuntimeError("an agent prompt is currently running; cancel it first")
                stale = [s for s in self._sessions.values() if s.status != "closed"]
                self._counter += 1
                sid = f"a{self._counter}"
            for old in stale:
                try:
                    self.close_session(old.id)
                except Exception:
                    pass

            ms_ref: list[ManagedSession] = []

            def on_update(params: dict[str, Any]) -> None:
                if not ms_ref:
                    return
                self._handle_update(ms_ref[0], params)

            def on_permission(req: dict[str, Any]) -> None:
                if not ms_ref:
                    return
                self._handle_permission(ms_ref[0], req)

            def on_exit(code: int | None, reason: str) -> None:
                if not ms_ref:
                    return
                ms = ms_ref[0]
                with ms.lock:
                    if ms.status in ("closed",):
                        return
                    ms.status = "stopped"
                    ms.error_code = "process_stopped"
                    ms.error = reason
                    ms.ended_at = time.time()
                    for p in ms.permissions.values():
                        if p["status"] == "pending":
                            p["status"] = "cancelled"
                ms.push_event("status", {"status": "stopped", "error": reason})

            client = AcpClient(
                spec.id,
                [exe, *spec.acp_args],
                cwd=workdir,
                on_update=on_update,
                on_permission=on_permission,
                on_exit=on_exit,
            )
            ff_bridge = None
            try:
                client.start()
                client.initialize(timeout=25.0)
                mcp_servers: list[dict[str, Any]] = []
                if with_freefall_mcp:
                    caps = client.agent_capabilities or {}
                    mcp_caps = caps.get("mcpCapabilities") or caps.get("mcp_capabilities") or {}
                    if not (isinstance(mcp_caps, dict) and mcp_caps.get("http")):
                        raise AgentError("protocol_error", f"{spec.label} did not advertise HTTP MCP support", agent_id=spec.id)
                    from . import freefall as _ff

                    ff_bridge = _ff.FreefallMcpBridge()
                    ff_bridge.start()
                    mcp_servers.append(ff_bridge.acp_server_entry())
                meta = client.new_session(cwd=workdir, timeout=35.0, mcp_servers=mcp_servers)
            except Exception as exc:
                if ff_bridge is not None:
                    ff_bridge.stop()
                client.shutdown()
                code, msg = classify_error(exc, spec.id)
                raise AgentError(code, msg, agent_id=spec.id) from exc

            ms = ManagedSession(
                id=sid,
                agent_id=spec.id,
                label=spec.label,
                client=client,
                acp_session_id=meta["session_id"],
                meta=meta,
                freefall_mcp=ff_bridge,
            )
            ms_ref.append(ms)

            wanted = explicit_model or default_model_for(spec.id, meta)
            if wanted:
                try:
                    client.set_model(ms.acp_session_id, wanted, timeout=20.0)
                    ms.meta = dict(client.session_meta)
                except Exception as exc:
                    if ff_bridge is not None:
                        ff_bridge.stop()
                    client.shutdown()
                    code, msg = classify_error(exc, spec.id)
                    raise AgentError(code, msg, agent_id=spec.id) from exc

            # Persist non-secret agent/model preference
            prefs = load_prefs()
            prefs["selected_agent"] = spec.id
            if ms.meta.get("current_model"):
                prefs["models"][spec.id] = ms.meta["current_model"]
            save_prefs(prefs)

            ms.push_event(
                "status",
                {"status": "ready", "text": f"Session started with {spec.label} ({ms.meta.get('current_model') or 'default model'})."},
            )
            with self._lock:
                self._sessions[sid] = ms
                self._order.append(sid)
                while len(self._order) > 12:
                    old_id = self._order[0]
                    old = self._sessions.get(old_id)
                    if old and old.status not in ("closed", "stopped", "error"):
                        break
                    self._order.pop(0)
                    self._sessions.pop(old_id, None)
            return ms

    def _handle_update(self, ms: ManagedSession, params: dict[str, Any]) -> None:
        update = params.get("update") if isinstance(params.get("update"), dict) else {}
        utype = str(update.get("sessionUpdate") or "")
        if utype == "agent_message_chunk":
            content = update.get("content") if isinstance(update.get("content"), dict) else {}
            if content.get("type") == "text":
                ms.push_event("text", {"text": str(content.get("text") or "")})
        elif utype == "agent_thought_chunk":
            content = update.get("content") if isinstance(update.get("content"), dict) else {}
            if content.get("type") == "text":
                ms.push_event("thought", {"text": str(content.get("text") or "")})
        elif utype in ("tool_call", "tool_call_update"):
            summary = _summarize_tool_call(update)
            tid = summary.get("id") or f"tool-{ms.seq}"
            with ms.lock:
                existing = ms.tool_calls.get(tid, {"id": tid})
                merged = dict(existing)
                for k, v in summary.items():
                    if k == "diffs" and "diffs" in merged:
                        merged["diffs"] = merged["diffs"] + v
                    else:
                        merged[k] = v
                ms.tool_calls[tid] = merged
                if tid not in ms.tool_order:
                    ms.tool_order.append(tid)
            ms.push_event("tool_call", {"tool_call": merged})
        elif utype == "plan":
            entries = update.get("entries") if isinstance(update.get("entries"), list) else []
            with ms.lock:
                ms.plan = [
                    {
                        "content": str(e.get("content") or ""),
                        "status": str(e.get("status") or ""),
                        "priority": str(e.get("priority") or ""),
                    }
                    for e in entries
                    if isinstance(e, dict)
                ]
            ms.push_event("plan", {"entries": list(ms.plan)})
        elif utype == "config_option_update" and isinstance(update.get("configOptions"), list):
            with ms.lock:
                new_meta = ms.client.apply_config_options(ms.acp_session_id, update["configOptions"])
                ms.meta = new_meta
            ms.push_event("config", {"current_model": new_meta.get("current_model")})
        elif utype == "usage_update":
            usage_info = {k: update[k] for k in ("used", "size", "cost") if update.get(k) is not None}
            if usage_info:
                with ms.lock:
                    ms.usage.update(usage_info)
        elif utype == "session_info_update" and update.get("title"):
            with ms.lock:
                ms.title = str(update["title"])[:200]
        elif utype == "current_mode_update" and update.get("currentModeId"):
            with ms.lock:
                ms.meta["current_mode"] = str(update["currentModeId"])
            ms.push_event("mode", {"mode": str(update["currentModeId"])})

    def _handle_permission(self, ms: ManagedSession, req: dict[str, Any]) -> None:
        rid = str(req.get("request_id") or "")
        tc = req.get("toolCall") if isinstance(req.get("toolCall"), dict) else {}
        options = []
        for opt in (req.get("options") or []):
            if not isinstance(opt, dict) or not opt.get("optionId"):
                continue
            options.append(
                {
                    "optionId": str(opt["optionId"]),
                    "name": str(opt.get("name") or opt["optionId"]),
                    "kind": str(opt.get("kind") or ""),
                }
            )
        record = {
            "request_id": rid,
            "status": "pending",
            "tool_call": _summarize_tool_call(tc),
            "options": options,
            "chosen": None,
            "ts": time.time(),
        }
        with ms.lock:
            ms.permissions[rid] = record
            if rid not in ms.permission_order:
                ms.permission_order.append(rid)
        ms.push_event("permission", {"permission": record})

    def select_option(self, sid: str, *, config_id: str | None = None, model: str | None = None, value: str | None = None) -> ManagedSession:
        ms = self.get_session(sid)
        if not ms:
            raise AgentError("not_found", "session not found")
        if ms.status == "running":
            raise RuntimeError("cannot change options while a prompt is running; cancel it first")
        if ms.status != "ready":
            raise AgentError("process_stopped", f"session is {ms.status}", agent_id=ms.agent_id)
        if model:
            ms.client.set_model(ms.acp_session_id, model, timeout=20.0)
        elif config_id and value is not None:
            ms.client.set_config_option(ms.acp_session_id, config_id, value, timeout=20.0)
        else:
            raise ValueError("specify model or config_id + value")
        with ms.lock:
            ms.meta = dict(ms.client.session_meta)
        prefs = load_prefs()
        prefs["selected_agent"] = ms.agent_id
        if ms.meta.get("current_model"):
            prefs["models"][ms.agent_id] = ms.meta["current_model"]
        if config_id and value is not None and config_id != "model":
            prefs.setdefault("options", {}).setdefault(ms.agent_id, {})[config_id] = value
        save_prefs(prefs)
        ms.push_event("config", {"current_model": ms.meta.get("current_model"), "config_id": config_id or "model", "value": model or value})
        return ms

    def send_prompt(self, sid: str, text: str) -> ManagedSession:
        text = (text or "").strip()
        if not text:
            raise ValueError("prompt text is required")
        ms = self.get_session(sid)
        if not ms:
            raise AgentError("not_found", "session not found")
        if self._external_busy_fn and self._external_busy_fn():
            raise RuntimeError("a Freefall job is currently running; stop it first")
        with self._lock:
            if any(s.status == "running" for s in self._sessions.values()):
                raise RuntimeError("another agent prompt is already running; cancel it first")
            with ms.lock:
                if ms.status != "ready":
                    raise AgentError(ms.error_code or "process_stopped", ms.error or f"session is {ms.status}", agent_id=ms.agent_id)
                ms.status = "running"
                ms.error_code = None
                ms.error = None
                ms.cancel_requested = False
        # Re-check outside self._lock (App.start_job holds App.lock while calling has_running_prompt).
        if self._external_busy_fn and self._external_busy_fn():
            with ms.lock:
                if ms.status == "running":
                    ms.status = "ready"
            raise RuntimeError("a Freefall job is currently running; stop it first")
        ms.push_event("user", {"text": text})
        threading.Thread(target=self._run_prompt, args=(ms, text), daemon=True).start()
        return ms

    def _run_prompt(self, ms: ManagedSession, text: str) -> None:
        try:
            res = ms.client.prompt(ms.acp_session_id, text, timeout=300.0)
            stop_reason = str(res.get("stopReason") or "end_turn")
            turn_usage = res.get("usage") if isinstance(res.get("usage"), dict) else None
            with ms.lock:
                if turn_usage:
                    ms.usage["last_turn"] = turn_usage
                if ms.status == "running":
                    ms.status = "ready"
                ms.cancel_requested = False
            ms.push_event("turn_end", {"stop_reason": stop_reason, **({"usage": turn_usage} if turn_usage else {})})
        except AgentError as exc:
            if exc.code == "timeout":
                try:
                    ms.client.cancel(ms.acp_session_id)
                except Exception:
                    pass
            with ms.lock:
                closed = ms.status == "closed"
                if ms.status == "running":
                    ms.status = "stopped" if exc.code == "process_stopped" else "ready"
                if not closed:
                    ms.error_code = exc.code
                    ms.error = exc.message
                ms.cancel_requested = False
            if not closed:
                ms.push_event("error", {"error_code": exc.code, "error": exc.message})
        except Exception as exc:
            code, msg = classify_error(exc, ms.agent_id)
            with ms.lock:
                closed = ms.status == "closed"
                if ms.status == "running":
                    ms.status = "ready"
                if not closed:
                    ms.error_code = code
                    ms.error = msg
                ms.cancel_requested = False
            if not closed:
                ms.push_event("error", {"error_code": code, "error": msg})

    def cancel_prompt(self, sid: str) -> bool:
        ms = self.get_session(sid)
        if not ms:
            return False
        with ms.lock:
            if ms.status != "running":
                return False
            ms.cancel_requested = True
            for p in ms.permissions.values():
                if p["status"] == "pending":
                    p["status"] = "cancelled"
        ms.client.cancel(ms.acp_session_id)
        ms.client.cancel_pending_permissions()
        ms.push_event("status", {"status": "cancelling", "text": "Cancellation requested."})
        return True

    def answer_permission(self, sid: str, request_id: str, *, option_id: str | None = None, cancelled: bool = False) -> dict[str, Any]:
        ms = self.get_session(sid)
        if not ms:
            raise AgentError("not_found", "session not found")
        with ms.lock:
            rec = ms.permissions.get(str(request_id))
            if not rec:
                raise AgentError("not_found", "permission request not found")
            if rec["status"] != "pending":
                raise RuntimeError(f"permission request is already {rec['status']}")
            allowed_ids = {o["optionId"]: o for o in rec["options"]}
            if not cancelled:
                if not option_id or option_id not in allowed_ids:
                    raise ValueError("option_id is not one of the options offered by the agent")
        ok = ms.client.respond_permission(request_id, option_id=option_id, cancelled=cancelled)
        if not ok:
            with ms.lock:
                rec["status"] = "cancelled"
            raise RuntimeError("permission request is no longer active")
        with ms.lock:
            rec["status"] = "cancelled" if cancelled else "answered"
            rec["chosen"] = None if cancelled else allowed_ids[option_id]
            snapshot = dict(rec)
        ms.push_event("permission_answered", {"permission": snapshot})
        return snapshot

    def close_session(self, sid: str) -> bool:
        ms = self.get_session(sid)
        if not ms:
            return False
        with ms.lock:
            ms.status = "closed"
            ms.ended_at = time.time()
            for p in ms.permissions.values():
                if p["status"] == "pending":
                    p["status"] = "cancelled"
        ms.client.shutdown()
        if ms.freefall_mcp is not None:
            try:
                ms.freefall_mcp.stop()
            except Exception:
                pass
        ms.push_event("status", {"status": "closed", "text": "Session closed."})
        return True

    def shutdown_all(self) -> None:
        with self._lock:
            sessions = list(self._sessions.values())
        for ms in sessions:
            try:
                self.close_session(ms.id)
            except Exception:
                pass


def compare_agents(
    text: str,
    *,
    models: dict[str, str] | None = None,
    cwd: str | None = None,
    timeout: float = 90.0,
) -> dict[str, Any]:
    """Run the same prompt sequentially on OpenCode and Antigravity (never parallel, never auto-approves).

    Respects free-first defaults and reports real per-agent errors with zero cross-agent fallback.
    """
    prompt_text = (text or "").strip()
    if not prompt_text:
        raise ValueError("prompt text is required")
    wanted_models = models or {}
    results: list[dict[str, Any]] = []
    for aid in AGENT_ORDER:
        spec = AGENTS[aid]
        t0 = time.monotonic()
        rec: dict[str, Any] = {
            "agent": aid,
            "label": spec.label,
            "ok": False,
            "model": None,
            "tier_name": None,
            "text": "",
            "stop_reason": None,
            "usage": None,
            "duration_ms": 0,
            "error_code": None,
            "error": None,
        }
        exe, err = resolve_binary(aid)
        if not exe:
            rec["error_code"] = "cli_missing"
            rec["error"] = err
            results.append(rec)
            continue
        chunks: list[str] = []

        def _on_upd(params: dict[str, Any], _chunks: list[str] = chunks) -> None:
            upd = params.get("update") if isinstance(params.get("update"), dict) else {}
            if upd.get("sessionUpdate") == "agent_message_chunk":
                c = upd.get("content") or {}
                if isinstance(c, dict) and c.get("type") == "text":
                    _chunks.append(str(c.get("text") or ""))

        try:
            with AcpClient(aid, [exe, *spec.acp_args], cwd=cwd or str(config.ROOT), on_update=_on_upd, on_permission=None) as client:
                client.initialize(timeout=25.0)
                meta = client.new_session(cwd=cwd or str(config.ROOT), timeout=35.0)
                chosen = (wanted_models.get(aid) or "").strip() or default_model_for(aid, meta)
                if chosen:
                    client.set_model(meta["session_id"], chosen, timeout=20.0)
                    meta = client.session_meta
                rec["model"] = meta.get("current_model")
                rec["tier_name"] = meta.get("tier_name")
                res = client.prompt(meta["session_id"], prompt_text, timeout=timeout)
                rec["ok"] = True
                rec["text"] = "".join(chunks)
                rec["stop_reason"] = str(res.get("stopReason") or "end_turn")
                if isinstance(res.get("usage"), dict):
                    rec["usage"] = res["usage"]
        except AgentError as exc:
            rec["error_code"] = exc.code
            rec["error"] = exc.message
        except Exception as exc:
            code, msg = classify_error(exc, aid)
            rec["error_code"] = code
            rec["error"] = msg
        finally:
            rec["duration_ms"] = int((time.monotonic() - t0) * 1000)
        results.append(rec)
    return {"prompt": prompt_text, "results": results, "created_at": time.time()}
