"""Free-first provider registry.

Order is deliberate: offline/local first, free-tier cloud next, paid last.
Status is always measured or env-derived (SET/MISSING) -- never assumed.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request

from . import config

OLLAMA_TAGS_URL = "http://127.0.0.1:11434/api/tags"


def ollama_models(timeout: float = 2.0) -> list[str] | None:
    """None = server unreachable; [] = running with no models."""
    try:
        with urllib.request.urlopen(OLLAMA_TAGS_URL, timeout=timeout) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        return [m.get("name", "") for m in data.get("models", []) if m.get("name")]
    except Exception:
        return None


def provider_chain() -> list[dict]:
    """Free-first chain. `spec` is the exact Freefall --provider string."""
    models = ollama_models()
    ollama_detail = (
        f"{len(models)} model(s) installed"
        if models is not None
        else "server not running (start Ollama)"
    )
    want = config.ollama_model()
    if models is not None and want not in models:
        ollama_detail += f"; {want} not pulled yet"
    azure_ready = bool(
        config.get("AZURE_OPENAI_ENDPOINT") and config.get("AZURE_OPENAI_API_KEY")
    )
    return [
        {
            "name": "Demo (offline scripted)",
            "id": "demo",
            "spec": "fake:demo",
            "cost": "Free · offline · no key",
            "key_status": "SET",
            "detail": "Always works. Dry-run only (Freefall refuses it for --live).",
        },
        {
            "name": "Ollama (local vision)",
            "id": "ollama",
            "spec": f"ollama:{want}",
            "cost": "Free · local",
            "key_status": "SET" if models else "MISSING",
            "detail": ollama_detail,
        },
        {
            "name": "Google Gemini",
            "id": "gemini",
            "spec": f"gemini:{config.gemini_model()}",
            "cost": "Free tier · cloud",
            "key_status": "SET"
            if config.key_present_for(["GEMINI_API_KEY", "GOOGLE_API_KEY"])
            else "MISSING",
            "detail": "Uses GEMINI_API_KEY. Free-tier quota applies; over quota = error, never silent paid fallback.",
        },
        {
            "name": "Vercel AI Gateway",
            "id": "vercel",
            "spec": f"vercel:{config.get('BOLBHAI_VERCEL_MODEL', 'google/gemini-3.1-flash-lite')}",
            "cost": "Free credits · cloud",
            "key_status": "SET" if config.get("AI_GATEWAY_API_KEY") else "MISSING",
            "detail": "Uses AI_GATEWAY_API_KEY (found on this machine). One gateway, many models.",
        },
        {
            "name": "Microsoft Azure OpenAI",
            "id": "azure",
            "spec": f"openai-compatible:{config.get('AZURE_OPENAI_DEPLOYMENT', 'bolbhai')}",
            "cost": "Free account tier (limited) · cloud",
            "key_status": "SET" if azure_ready else "MISSING",
            "detail": "Via openai-compatible adapter. Needs AZURE_OPENAI_ENDPOINT + AZURE_OPENAI_API_KEY + deployment. UNVERIFIED until you provision a free Azure resource.",
        },
        {
            "name": "OpenAI (paid fallback)",
            "id": "openai",
            "spec": f"openai:{config.openai_model()}",
            "cost": "Paid · cloud",
            "key_status": "SET" if config.get("OPENAI_API_KEY") else "MISSING",
            "detail": "Only used when you explicitly pick it. Never auto-selected.",
        },
        {
            "name": "Anthropic",
            "id": "anthropic",
            "spec": "anthropic:claude-haiku-4-5",
            "cost": "Paid · cloud",
            "key_status": "SET" if config.key_present_for(["ANTHROPIC_API_KEY", "CLAUDE_API_KEY"]) else "MISSING",
            "detail": "Optional.",
        },
        {
            "name": "OpenRouter",
            "id": "openrouter",
            "spec": "openrouter:google/gemini-3.1-flash-lite",
            "cost": "Free models exist · cloud",
            "key_status": "SET" if config.get("OPENROUTER_API_KEY") else "MISSING",
            "detail": "Optional gateway to many models.",
        },
    ]


def default_live_spec() -> str:
    """Best free spec that is actually ready, in priority order."""
    models = ollama_models()
    if models and config.ollama_model() in models:
        return f"ollama:{config.ollama_model()}"
    if config.key_present_for(["GEMINI_API_KEY", "GOOGLE_API_KEY"]):
        return f"gemini:{config.gemini_model()}"
    if config.get("AI_GATEWAY_API_KEY"):
        return f"vercel:{config.get('BOLBHAI_VERCEL_MODEL', 'google/gemini-3.1-flash-lite')}"
    if models:
        return f"ollama:{models[0]}"
    return "fake:demo"


def decider_spec() -> str:
    return "local"  # offline heuristics: free, private, no network


def azure_env() -> dict[str, str]:
    """Env that maps Azure OpenAI onto Freefall's openai-compatible adapter."""
    ep = config.get("AZURE_OPENAI_ENDPOINT").rstrip("/")
    if not ep:
        return {}
    return {
        "FREEFALL_OPENAI_COMPATIBLE_BASE_URL": ep + "/openai/v1",
        "OPENAI_COMPATIBLE_API_KEY": config.get("AZURE_OPENAI_API_KEY"),
    }


# --------------------------------------------------------------------------- live pings


def _get(url: str, headers: dict | None = None, timeout: float = 12.0) -> tuple[int, bytes]:
    req = urllib.request.Request(url, headers={"Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read() if hasattr(exc, "read") else b""
    except Exception as exc:
        return 0, str(type(exc).__name__).encode()


def ping_gemini() -> dict:
    key = config.get("GEMINI_API_KEY") or config.get("GOOGLE_API_KEY")
    if not key:
        return {"ok": None, "detail": "no key"}
    status, body = _get("https://generativelanguage.googleapis.com/v1beta/models?key=" + key)
    if status != 200:
        return {"ok": False, "detail": f"HTTP {status or 'unreachable'}"}
    try:
        names = [m.get("name", "").removeprefix("models/") for m in json.loads(body).get("models", [])]
    except Exception:
        return {"ok": False, "detail": "bad JSON"}
    want = config.gemini_model()
    return {
        "ok": True,
        "detail": f"{len(names)} models visible; configured {want}: {'yes' if want in names else 'NOT LISTED'}",
    }


def ping_openai() -> dict:
    key = config.get("OPENAI_API_KEY")
    if not key:
        return {"ok": None, "detail": "no key"}
    base = config.get("OPENAI_BASE_URL", "https://api.openai.com/v1").rstrip("/")
    status, body = _get(base + "/models", {"Authorization": f"Bearer {key}"})
    if status != 200:
        return {"ok": False, "detail": f"HTTP {status or 'unreachable'}"}
    try:
        names = [m.get("id", "") for m in json.loads(body).get("data", [])]
    except Exception:
        return {"ok": False, "detail": "bad JSON"}
    want = config.openai_model()
    return {"ok": True, "detail": f"{len(names)} models visible; configured {want}: {'yes' if want in names else 'NOT LISTED'}"}


def ping_azure() -> dict:
    ep = config.get("AZURE_OPENAI_ENDPOINT").rstrip("/")
    key = config.get("AZURE_OPENAI_API_KEY")
    dep = config.get("AZURE_OPENAI_DEPLOYMENT", "bolbhai")
    if not (ep and key):
        return {"ok": None, "detail": "not configured"}
    api = config.get("AZURE_OPENAI_API_VERSION", "2024-10-21")
    status, _ = _get(f"{ep}/openai/deployments/{dep}/chat/completions?api-version={api}", {"api-key": key})
    # 400/401/404 mean reachable-but-misconfigured; only 200 counts as ready.
    return {"ok": status == 200, "detail": f"deployment {dep}: HTTP {status or 'unreachable'}"}


def ping_vercel() -> dict:
    key = config.get("AI_GATEWAY_API_KEY")
    if not key:
        return {"ok": None, "detail": "no key"}
    status, _ = _get("https://ai-gateway.vercel.sh/v1/models", {"Authorization": f"Bearer {key}"})
    return {"ok": status == 200, "detail": f"HTTP {status or 'unreachable'}"}


def live_checks() -> dict[str, dict]:
    return {
        "gemini": ping_gemini(),
        "openai": ping_openai(),
        "azure": ping_azure(),
        "vercel": ping_vercel(),
    }
