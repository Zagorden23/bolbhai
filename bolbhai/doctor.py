"""Measured health checks. Every status is derived from a probe or an env lookup."""

from __future__ import annotations

import re
import subprocess
import time

from . import acp, auth, config, freefall, oauth, providers, rea

_cache: dict[str, tuple[float, object]] = {}


def _cached(key: str, max_age: float, fn):
    hit = _cache.get(key)
    now = time.time()
    if hit and now - hit[0] < max_age:
        return hit[1]
    val = fn()
    _cache[key] = (now, val)
    return val


def _node_version() -> str | None:
    m = re.search(r"v?(\d+\.\d+\.\d+)", config.NODE24_DIR.name)
    return m.group(1) if m else None


def _freefall_doctor_raw() -> dict:
    if not freefall.available():
        return {"ok": False, "text": "freefall not installed"}
    try:
        out = subprocess.run(
            [str(config.FREEFALL_EXE), "doctor"],
            capture_output=True,
            text=True,
            timeout=45,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
        return {"ok": True, "text": (out.stdout or "") + (out.stderr or "")}
    except Exception as exc:
        return {"ok": False, "text": f"doctor failed: {type(exc).__name__}"}


def freefall_doctor() -> dict:
    raw = _cached("ff_doctor", 300.0, _freefall_doctor_raw)
    text = raw["text"]
    perms: dict[str, str] = {}
    for name, state in re.findall(r"^\s{2}(Screen capture|Input injection|Microphone)\s{2,}(\S+)", text, re.M):
        perms[name.lower().replace(" ", "_")] = state
    display = None
    m = re.search(r"id\s+\d+\s+main:\s+origin\s+\([^)]*\)\s+(\d+x\d+[^\n]*)", text)
    if m:
        display = m.group(1).strip()
    brain_running = "Brain on 127.0.0.1:8765: running" in text
    return {"raw_ok": raw["ok"], "permissions": perms, "display": display, "brain_running": brain_running, "text": text}


def _stt_status() -> dict:
    if not freefall.available():
        return {"ok": False, "label": "missing", "detail": "freefall not installed"}
    try:
        out = subprocess.run(
            [str(config.FREEFALL_EXE), "speech-model", "status"],
            capture_output=True,
            text=True,
            timeout=30,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
        text = (out.stdout or "") + (out.stderr or "")
    except Exception:
        text = ""
    # `speech-model status` prints "<model> missing|present" per line.
    local = [
        line.split()[0]
        for line in text.splitlines()
        if line.strip().startswith(("parakeet", "canary", "whisper")) and "missing" not in line
    ]
    cloud = bool(config.get("OPENAI_API_KEY"))
    if local:
        return {"ok": True, "label": "on-device", "detail": ", ".join(local)}
    if cloud:
        return {"ok": True, "label": "cloud (OpenAI)", "detail": "audio leaves the PC; no on-device model installed (freefall speech-model install whisper:small)"}
    return {"ok": False, "label": "missing", "detail": "no speech model: run `freefall speech-model install whisper:small` or set OPENAI_API_KEY"}


def status(deep: bool = False) -> dict:
    ff_ver = _cached("ff_ver", 300.0, freefall.version)
    rea_ver = rea.version()
    node_ok = config.NODE24_EXE.is_file()
    skills = rea.skills()
    installed = sum(1 for s in skills if s["installed"])
    models = providers.ollama_models()
    mcp_file = config.ROOT / "mcp.json"
    mcp_ok = mcp_file.is_file() and '"rea"' in mcp_file.read_text(encoding="utf-8", errors="replace")

    out: dict = {
        "freefall": {"ok": bool(ff_ver), "label": ff_ver or "missing", "detail": str(config.FREEFALL_EXE) if ff_ver else "not installed"},
        "rea_cli": {"ok": bool(rea_ver), "label": rea_ver or "missing", "detail": "vendored checkout" if rea_ver else "REA CLI unavailable"},
        "rea_mcp": {"ok": mcp_ok, "label": "registered" if mcp_ok else "not registered", "detail": "mcp.json in workspace" if mcp_ok else "run `python -m bolbhai rea mcp-write`"},
        "rea_skill": {
            "ok": bool(skills),
            "label": f"{len(skills)} skills" if skills else "missing",
            "detail": f"{installed}/{len(skills)} installed in .agents/skills" if skills else "no REA skills found",
        },
        "node24": {"ok": node_ok, "label": "v" + (_node_version() or "?"), "detail": "portable Node pinned by REA" if node_ok else "vendor/node-v24.24.0-win-x64 missing"},
        "ollama": {
            "ok": bool(models),
            "label": f"{len(models)} model(s)" if models else ("running, no models" if models == [] else "not running"),
            "detail": f"wanted {config.ollama_model()}" if models is not None and config.ollama_model() not in models else "",
        },
    }

    ff_doc = freefall_doctor()
    perms = ff_doc["permissions"]
    out["screen"] = {"ok": perms.get("screen_capture") == "ok", "label": perms.get("screen_capture", "unknown"), "detail": ff_doc.get("display") or ""}
    out["mic"] = {"ok": perms.get("microphone") == "ok", "label": perms.get("microphone", "unknown"), "detail": "16 kHz mono PCM16 input"}
    out["input"] = {"ok": perms.get("input_injection") == "ok", "label": perms.get("input_injection", "unknown"), "detail": "limited = elevated targets need an administrator terminal"}
    out["stt"] = _cached("stt", 300.0, _stt_status)

    if deep:
        rd = rea.doctor()
        out["rea_engine"] = {"ok": rd.get("healthy", False), "label": "ready" if rd.get("healthy") else "partial", "detail": rd.get("detail", "")}

    out["oauth"] = {c["provider"]: {"ok": c["connected"] and not c["expired"], "label": c["status"], "detail": (c.get("account") or {}).get("email", "")} for c in oauth.cards()}
    br = _cached("brevo_status", 120.0, lambda: auth.brevo_status(probe_senders=True))
    out["brevo"] = {"ok": br["configured"], "label": "ready" if br["configured"] else ("no sender" if br["api_key_set"] else "missing key"), "detail": br["note"]}
    agent_probes = _cached("acp_agents", 60.0, acp.probe_all)
    out["agents"] = {
        a["id"]: {
            "ok": a["ok"],
            "label": a["status_label"],
            "detail": (a["error"] or a["mcp_note"] or ""),
            "installed": a["installed"],
            "initialized": a["initialized"],
            "version": a["version"],
            "error_code": a["error_code"],
            "error": a["error"],
            "login_hint": a["login_hint"],
            "mcp_note": a["mcp_note"],
            "preferred_free_models": a.get("preferred_free_models") or [],
        }
        for a in agent_probes
    }
    return out


def report(deep: bool = False, ping: bool = False) -> str:
    st = status(deep=deep)
    lines = ["BolBhai doctor", ""]
    order = [
        ("freefall", "Freefall brain"),
        ("rea_cli", "REA CLI"),
        ("rea_mcp", "REA MCP registration"),
        ("rea_skill", "REA skills"),
        ("rea_engine", "REA analysis engines"),
        ("node24", "Node 24 portable"),
        ("screen", "Screen capture"),
        ("input", "Input injection"),
        ("mic", "Microphone"),
        ("stt", "Speech-to-text"),
        ("ollama", "Ollama (local models)"),
    ]
    for key, label in order:
        if key not in st:
            continue
        v = st[key]
        mark = "ok  " if v["ok"] else "MISS"
        lines.append(f"  {label:<24} {mark}  {str(v.get('label', '')):<22} {v.get('detail', '')}".rstrip())

    lines.append("")
    lines.append("ACP agents (official CLI runtimes, no API keys required)")
    agents_map = st.get("agents") or {}
    for aid in acp.AGENT_ORDER:
        spec = acp.AGENTS[aid]
        a = agents_map.get(aid) or {}
        mark = "ok  " if a.get("ok") else "MISS"
        detail = a.get("error") or f"installed={bool(a.get('installed'))} initialized={bool(a.get('initialized'))}"
        lines.append(f"  {spec.label:<24} {mark}  {str(a.get('label', 'unknown')):<22} {detail}".rstrip())
        if a.get("ok"):
            lines.append(f"    auth: existing CLI login ({spec.login_hint}) - internet required; free limits may apply")
            if spec.preferred_free_models:
                lines.append(f"    known free models: {', '.join(spec.preferred_free_models)}")
            mcp_note = a.get("mcp_note") or a.get("detail")
            if mcp_note:
                lines.append(f"    mcp: {mcp_note}")

    lines.append("")
    lines.append("Account auth (Email + Password & Brevo Email OTP; Google/MS OAuth deferred)")
    br = st.get("brevo") or {}
    lines.append(f"  Brevo Email OTP          {'ok  ' if br.get('ok') else 'MISS'}  {str(br.get('label', 'unknown')):<22} {br.get('detail', '')}".rstrip())
    lines.append("")
    lines.append("Provider access (deferred)")
    for c in oauth.cards():
        acct = (c.get("account") or {}).get("email") or ""
        lines.append(f"  {c['label']:<10} {c['status']:<14} client_id={'set' if c['client_id_set'] else 'missing'}  {acct}".rstrip())
    lines.append("")
    lines.append("Provider keys (names only)")
    for p in providers.provider_chain():
        lines.append(f"  {p['name']:<26} {p['key_status']:<8} {p['spec']}")
    lines.append("")
    lines.append(f"Default live provider: {providers.default_live_spec()}")
    if ping:
        lines.append("")
        lines.append("Live pings")
        for name, res in providers.live_checks().items():
            mark = "ok" if res["ok"] else ("skip" if res["ok"] is None else "FAIL")
            lines.append(f"  {name:<8} {mark:<5} {res['detail']}")
    return "\n".join(lines) + "\n"
