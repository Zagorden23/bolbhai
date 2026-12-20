"""Config loading: process env wins, then local .env (gitignored). Values never printed/logged."""

from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VENDOR = ROOT / "vendor"
FREEFALL_DIR = VENDOR / "freefall"
REA_DIR = VENDOR / "rea"
REA_ENTRY = REA_DIR / "scripts" / "rea.mjs"
REA_SKILL_SRC = REA_DIR / ".agents" / "skills"
REA_NPM_PIN = "rea-agents@7.1.0"
NODE24_DIR = VENDOR / "node-v24.24.0-win-x64"
NODE24_EXE = NODE24_DIR / "node.exe"
JDK25_DIR = VENDOR / "jdk-25"
GHIDRA_DIR = VENDOR / "ghidra"
JADX_JAR = VENDOR / "jadx" / "jadx-headless-mcp-0.8.0-all.jar"
FREEFALL_EXE = FREEFALL_DIR / ".venv" / "Scripts" / "freefall.exe"
FREEFALL_PY = FREEFALL_DIR / ".venv" / "Scripts" / "python.exe"
DASHBOARD = ROOT / "dashboard" / "index.html"
TOKEN_FILE = ROOT / ".bolbhai-tokens.json"
AGENT_STATE_FILE = ROOT / ".bolbhai-agents.json"
USERS_FILE = ROOT / ".bolbhai-users.json"
MACROS_FILE = ROOT / ".bolbhai-macros.json"
PIPELINES_FILE = ROOT / ".bolbhai-pipelines.json"
WORKSPACE_SKILLS = ROOT / ".agents" / "skills"
RUNS_DIR = ROOT / "runs"
AUDIT_LOG = RUNS_DIR / "audit.jsonl"
FREEFALL_RUNS_DIR = RUNS_DIR / "freefall"
AGENT_LOGS_DIR = RUNS_DIR / "agents"

SPEECH_MODELS = ("parakeet:v3", "canary:180m-flash", "whisper:small", "whisper:turbo")

OPENCODE_BIN_ENV = "BOLBHAI_OPENCODE_BIN"
ANTIGRAVITY_BIN_ENV = "BOLBHAI_ANTIGRAVITY_BIN"
BREVO_API_KEY_ENV = "BREVO_API_KEY"
BREVO_SENDER_EMAIL_ENV = "BREVO_SENDER_EMAIL"
BREVO_SENDER_NAME_ENV = "BREVO_SENDER_NAME"

HOST = "127.0.0.1"
PORT = 8777
OAUTH_CALLBACK_PORT = 8767
OAUTH_TIMEOUT = 180.0


def load_dotenv(path: Path | None = None) -> dict[str, str]:
    """Parse KEY=value lines from .env without overriding the process env."""
    path = path or (ROOT / ".env")
    out: dict[str, str] = {}
    if not path.is_file():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key, val = key.strip(), val.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = val
        out[key] = val
    return out


def env_status(name: str) -> str:
    return "SET" if os.environ.get(name) else "MISSING"


def get(name: str, default: str = "") -> str:
    return os.environ.get(name, default) or default


def ollama_model() -> str:
    return get("BOLBHAI_OLLAMA_MODEL", "qwen3-vl:8b")


def gemini_model() -> str:
    return get("BOLBHAI_GEMINI_MODEL", "gemini-3.1-flash-lite")


def openai_model() -> str:
    return get("BOLBHAI_OPENAI_MODEL", "gpt-4o-mini")


def key_present_for(env_names: list[str]) -> bool:
    return any(get(n) for n in env_names)


def callback_uri(port: int | None = None) -> str:
    """Loopback-only redirect URI. Must match what is registered with the provider."""
    override = get("BOLBHAI_REDIRECT_URI")
    if override:
        return override
    return f"http://127.0.0.1:{port or OAUTH_CALLBACK_PORT}/callback"
