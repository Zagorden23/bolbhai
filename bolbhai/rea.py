"""REA bridge: pinned local CLI, skill discovery/install, MCP registration snippet."""

from __future__ import annotations

import json
import shutil
import subprocess
import time
from pathlib import Path

from . import config


def node_exe() -> str | None:
    if config.NODE24_EXE.is_file():
        return str(config.NODE24_EXE)
    return shutil.which("node")


def rea_cmd(*args: str) -> list[str]:
    """Prefer the vendored checkout + pinned Node 24; fall back to npx with the pinned version."""
    node = node_exe()
    if node and config.REA_ENTRY.is_file():
        return [node, str(config.REA_ENTRY), *args]
    npx = shutil.which("npx")
    if npx:
        return [npx, "-y", config.REA_NPM_PIN, *args]
    raise FileNotFoundError("neither vendored REA nor npx is available")


def _run(args: list[str], timeout: float = 60.0) -> tuple[int, str]:
    try:
        out = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout,
            encoding="utf-8",
            errors="replace",
            stdin=subprocess.DEVNULL,
        )
        return out.returncode, (out.stdout or "") + (out.stderr or "")
    except subprocess.TimeoutExpired:
        return -1, "timed out"
    except FileNotFoundError as exc:
        return -1, str(exc)


_version_cache: tuple[float, str | None] | None = None


def version(max_age: float = 300.0) -> str | None:
    global _version_cache
    now = time.time()
    if _version_cache and now - _version_cache[0] < max_age:
        return _version_cache[1]
    code, out = _run(rea_cmd("--version"), timeout=30)
    val = out.strip().splitlines()[0].strip() if code == 0 and out.strip() else None
    _version_cache = (now, val)
    return val


def doctor(max_age: float = 300.0) -> dict:
    """Run `rea doctor` and summarize the facts BolBhai cares about."""
    code, out = _run(rea_cmd("doctor"), timeout=90)
    healthy = None
    for line in out.splitlines()[:10]:
        if line.strip().startswith("healthy:"):
            healthy = line.split(":", 1)[1].strip() == "true"
            break
    providers = {}
    current = None
    for line in out.splitlines():
        s = line.strip()
        if s.startswith("- id:"):
            current = s.split(":", 1)[1].strip()
        elif current and s.startswith("available:"):
            providers[current] = s.split(":", 1)[1].strip() == "true"
            current = None
    if code != 0 and healthy is None:
        return {"ok": False, "healthy": False, "providers": {}, "detail": out.strip()[:200] or "rea doctor failed"}
    engines = [k for k, v in providers.items() if v]
    detail = "engines: " + (", ".join(engines) if engines else "none configured (JS/Electron/web analysis still works)")
    return {"ok": True, "healthy": bool(healthy), "providers": providers, "detail": detail}


# --------------------------------------------------------------------------- skills


def _parse_frontmatter(text: str) -> dict[str, str]:
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return {}
    out: dict[str, str] = {}
    parent = ""
    for line in lines[1:]:
        if line.strip() == "---":
            break
        if not line.strip() or ":" not in line:
            continue
        if line.startswith((" ", "\t")):
            key, _, val = line.strip().partition(":")
            if parent == "metadata" and key.strip() == "version":
                out["version"] = val.strip().strip('"').strip("'")
            continue
        key, _, val = line.partition(":")
        key = key.strip()
        val = val.strip().strip('"').strip("'")
        if key == "metadata" and not val:
            parent = "metadata"
            continue
        parent = ""
        out[key] = val
    return out


def skills() -> list[dict]:
    """Skills shipped by the vendored REA checkout, with install state for this workspace."""
    src = config.REA_SKILL_SRC if config.REA_SKILL_SRC.is_dir() else config.REA_DIR / "skills"
    if not src.is_dir():
        return []
    found = []
    for child in sorted(src.iterdir()):
        skill_md = child / "SKILL.md"
        if not child.is_dir() or not skill_md.is_file():
            continue
        meta = _parse_frontmatter(skill_md.read_text(encoding="utf-8", errors="replace"))
        found.append(
            {
                "name": meta.get("name") or child.name,
                "description": meta.get("description") or "",
                "version": (meta.get("version") or ""),
                "source": str(skill_md),
                "installed": (config.WORKSPACE_SKILLS / child.name / "SKILL.md").is_file(),
            }
        )
    return found


def install_skills() -> list[str]:
    """Copy REA skills into this workspace's .agents/skills so agents here can load them."""
    src = config.REA_SKILL_SRC if config.REA_SKILL_SRC.is_dir() else config.REA_DIR / "skills"
    installed: list[str] = []
    if not src.is_dir():
        return installed
    config.WORKSPACE_SKILLS.mkdir(parents=True, exist_ok=True)
    for child in sorted(src.iterdir()):
        if not (child / "SKILL.md").is_file():
            continue
        dest = config.WORKSPACE_SKILLS / child.name
        shutil.copytree(child, dest, dirs_exist_ok=True)
        installed.append(child.name)
    return installed


def mcp_config() -> dict:
    """Registration snippet for any MCP client (stdio)."""
    node = node_exe()
    if node and config.REA_ENTRY.is_file():
        command, args = node, [str(config.REA_ENTRY), "mcp"]
    else:
        command, args = "npx", ["-y", config.REA_NPM_PIN, "mcp"]
    return {"mcpServers": {"rea": {"command": command, "args": args}}}


def write_mcp_json(path: Path | None = None) -> Path:
    path = path or (config.ROOT / "mcp.json")
    path.write_text(json.dumps(mcp_config(), indent=2) + "\n", encoding="utf-8")
    return path
