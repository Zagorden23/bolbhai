"""REA bridge: pinned local CLI, skill discovery/install, MCP registration snippet."""

from __future__ import annotations

import json
import os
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


def vendor_engine_env() -> dict[str, str]:
    """Return portable vendor engine env vars for installed REA backends (never mutates global env)."""
    env: dict[str, str] = {}
    if (config.JDK25_DIR / "bin" / "java.exe").is_file():
        env["JAVA_HOME"] = str(config.JDK25_DIR)
    if (config.GHIDRA_DIR / "Ghidra" / "application.properties").is_file():
        env["GHIDRA_INSTALL_DIR"] = str(config.GHIDRA_DIR)
    if config.JADX_JAR.is_file():
        env["REA_JADX_MCP_JAR"] = str(config.JADX_JAR)
    return env


def rea_env() -> dict[str, str]:
    """Process env supplemented with portable vendor engines (explicit caller env wins)."""
    env = dict(os.environ)
    for k, v in vendor_engine_env().items():
        if not env.get(k):
            env[k] = v
    return env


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
            env=rea_env(),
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


TARGET_ROUTES: tuple[dict, ...] = (
    {"target": "Native binaries (ELF, PE, Mach-O)", "tool": "open_binary → Ghidra/IDA/Kuna analysis", "engines": ("ghidra", "ida", "kuna")},
    {"target": "JavaScript/Electron apps (ASAR, extracted trees)", "tool": "analyze_javascript_application", "engines": ()},
    {"target": "Android APKs", "tool": "inspect_android_package", "engines": ("jadx",), "partial_builtin": True},
    {"target": "Archives (ZIP, APK, IPA, MSIX, DMG, PyInstaller)", "tool": "open_binary → inspect_artifact", "engines": ()},
    {"target": ".NET assemblies", "tool": "inspect_managed_artifact", "engines": ()},
    {"target": "UEFI firmware", "tool": "inspect_uefi_firmware", "engines": ()},
    {"target": "WebAssembly", "tool": "inspect_wasm_artifact", "engines": ()},
    {"target": "Go/Rust binaries", "tool": "inspect_go_binary / inspect_rust_binary", "engines": ()},
    {"target": "Traffic captures (HAR, SAZ, PCAP)", "tool": "inspect_web_network_capture", "engines": ()},
    {"target": "Browser pages (live)", "tool": "list_browser_targets", "engines": ()},
    {"target": "Electron apps (live)", "tool": "list_electron_targets", "engines": ()},
)


def _route_status(route: dict, provider_map: dict[str, dict]) -> dict:
    needed = route["engines"]
    if not needed:
        return {"target": route["target"], "tool": route["tool"], "status": "ready", "detail": "built-in (no native engine required)"}
    ready_names = [e for e in needed if provider_map.get(e, {}).get("available")]
    if ready_names:
        return {"target": route["target"], "tool": route["tool"], "status": "ready", "detail": "engine ready: " + ", ".join(ready_names)}
    if route.get("partial_builtin"):
        reason = provider_map.get(needed[0], {}).get("code") or "unavailable"
        return {"target": route["target"], "tool": route["tool"], "status": "partial", "detail": f"ZIP/manifest inspection built-in; {needed[0]} decompiler {reason}"}
    codes = [f"{e}={provider_map.get(e, {}).get('code') or 'unknown'}" for e in needed]
    return {"target": route["target"], "tool": route["tool"], "status": "missing_engine", "detail": ", ".join(codes)}


def parse_doctor_json(raw: str) -> dict:
    """Parse `rea doctor --format json` output into measured engine and route readiness."""
    data = json.loads(raw)
    if not isinstance(data, dict):
        raise ValueError("rea doctor JSON must be an object")
    healthy = bool(data.get("healthy"))
    provider_details: list[dict] = []
    providers: dict[str, bool] = {}
    provider_map: dict[str, dict] = {}
    for item in data.get("providerInspections") or []:
        if not isinstance(item, dict) or not item.get("id"):
            continue
        pid = str(item["id"])
        available = bool(item.get("available"))
        configured = bool(item.get("configured"))
        checks = item.get("checks") if isinstance(item.get("checks"), list) else []
        first_fail = next((c for c in checks if isinstance(c, dict) and not c.get("ok")), None)
        code = str(first_fail.get("code") or first_fail.get("classification") or "unavailable") if first_fail else "ready"
        detail = str(first_fail.get("detail") or "") if first_fail else str(item.get("providerVersion") or "ready")
        remediation = str(first_fail.get("remediation") or "") if first_fail else ""
        rec = {
            "id": pid,
            "configured": configured,
            "available": available,
            "version": item.get("providerVersion"),
            "code": code,
            "detail": detail,
            "remediation": remediation,
        }
        provider_details.append(rec)
        providers[pid] = available
        provider_map[pid] = rec
    routes = [_route_status(r, provider_map) for r in TARGET_ROUTES]
    engines = [k for k, v in providers.items() if v]
    summary = "engines: " + (", ".join(engines) if engines else "none configured (JS/Electron/web/archive analysis still works)")
    return {
        "ok": True,
        "healthy": healthy,
        "providers": providers,
        "provider_details": provider_details,
        "target_routes": routes,
        "detail": summary,
    }


_doctor_cache: tuple[float, dict] | None = None


def doctor(max_age: float = 120.0, refresh: bool = False) -> dict:
    """Run `rea doctor --format json` and summarize measured engine and target-route readiness."""
    global _doctor_cache
    now = time.time()
    if not refresh and _doctor_cache and now - _doctor_cache[0] < max_age:
        return _doctor_cache[1]
    code, out = _run(rea_cmd("doctor", "--format", "json"), timeout=90)
    try:
        parsed = parse_doctor_json(out.strip())
    except Exception:
        # Preserve explicit failure provenance rather than guessing engine state.
        if code != 0:
            parsed = {
                "ok": False,
                "healthy": False,
                "providers": {},
                "provider_details": [],
                "target_routes": [_route_status(r, {}) for r in TARGET_ROUTES],
                "detail": out.strip()[:200] or "rea doctor failed",
            }
        else:
            parsed = {
                "ok": False,
                "healthy": False,
                "providers": {},
                "provider_details": [],
                "target_routes": [_route_status(r, {}) for r in TARGET_ROUTES],
                "detail": "could not parse rea doctor JSON output",
            }
    _doctor_cache = (now, parsed)
    return parsed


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
    """Registration snippet for any MCP client (stdio), including portable engine env when present."""
    node = node_exe()
    if node and config.REA_ENTRY.is_file():
        command, args = node, [str(config.REA_ENTRY), "mcp"]
    else:
        command, args = "npx", ["-y", config.REA_NPM_PIN, "mcp"]
    entry: dict = {"command": command, "args": args}
    eng_env = vendor_engine_env()
    if eng_env:
        entry["env"] = eng_env
    return {"mcpServers": {"rea": entry}}


def triage_target(raw_path: str, *, doctor_info: dict | None = None) -> dict:
    """Read-only magic-byte/extension triage mapping a local path to its REA starting tool."""
    clean = (raw_path or "").strip().strip('"')
    if not clean:
        raise ValueError("target path is required")
    target = Path(clean)
    if not target.exists():
        raise FileNotFoundError(f"target does not exist: {clean}")

    name_low = target.name.lower()
    detected = "unknown"
    route_idx = 3  # Archives / generic inspect_artifact fallback
    cmd_hint = f'python -m bolbhai rea inspect-artifact "{target}"'

    if target.is_dir():
        if (target / "package.json").is_file() or any(target.glob("*.js")) or any(target.glob("*.mjs")):
            detected = "JavaScript / Electron source tree"
            route_idx = 1
            cmd_hint = f'python -m bolbhai rea analyze-javascript-application "{target}" --detail summary --json'
        else:
            detected = "Directory (inspect contents / JS tree)"
            route_idx = 1
            cmd_hint = f'python -m bolbhai rea analyze-javascript-application "{target}" --detail summary --json'
    else:
        head = b""
        try:
            with target.open("rb") as f:
                head = f.read(64)
        except OSError as exc:
            raise ValueError(f"cannot read target: {exc}") from exc

        if name_low.endswith(".asar"):
            detected = "Electron ASAR package"
            route_idx = 1
            cmd_hint = f'python -m bolbhai rea analyze-javascript-application "{target}" --detail summary --json'
        elif name_low.endswith(".apk"):
            detected = "Android APK package"
            route_idx = 2
            cmd_hint = f'python -m bolbhai rea inspect-android-package "{target}"'
        elif name_low.endswith(".wasm") or head.startswith(b"\x00asm"):
            detected = "WebAssembly module"
            route_idx = 6
            cmd_hint = f'python -m bolbhai rea inspect-wasm-artifact "{target}"'
        elif name_low.endswith((".har", ".saz", ".pcap", ".pcapng")):
            detected = "Web / network traffic capture"
            route_idx = 8
            cmd_hint = f'python -m bolbhai rea inspect-web-network-capture "{target}"'
        elif name_low.endswith((".rom", ".fd", ".bin", ".uefi")):
            detected = "Firmware / UEFI image candidate"
            route_idx = 5
            cmd_hint = f'python -m bolbhai rea inspect-uefi-firmware "{target}"'
        elif name_low.endswith((".zip", ".ipa", ".msix", ".appx", ".dmg", ".jar")):
            detected = "Archive / package"
            route_idx = 3
            cmd_hint = f'python -m bolbhai rea inspect-artifact "{target}"'
        elif head.startswith(b"\x7fELF"):
            detected = "Native ELF binary"
            route_idx = 0
            cmd_hint = f'python -m bolbhai rea open-binary "{target}"'
        elif head.startswith((b"\xfe\xed\xfa\xce", b"\xfe\xed\xfa\xcf", b"\xcf\xfa\xed\xfe", b"\xce\xfa\xed\xfe", b"\xca\xfe\xba\xbe")):
            detected = "Native Mach-O binary"
            route_idx = 0
            cmd_hint = f'python -m bolbhai rea open-binary "{target}"'
        elif head.startswith(b"MZ"):
            # Quick heuristic: .NET assemblies usually contain BSJB metadata marker in the file
            is_dotnet = False
            try:
                if target.stat().st_size <= 8 * 1024 * 1024:
                    is_dotnet = b"BSJB" in target.read_bytes()
            except OSError:
                is_dotnet = False
            if is_dotnet:
                detected = ".NET managed PE assembly"
                route_idx = 4
                cmd_hint = f'python -m bolbhai rea inspect-managed-artifact "{target}"'
            else:
                detected = "Native Windows PE binary"
                route_idx = 0
                cmd_hint = f'python -m bolbhai rea open-binary "{target}"'
        elif name_low.endswith((".js", ".mjs", ".cjs")):
            detected = "JavaScript file"
            route_idx = 1
            cmd_hint = f'python -m bolbhai rea analyze-javascript-application "{target.parent}" --detail summary --json'
        else:
            detected = f"Generic file ({target.suffix or 'no extension'})"
            route_idx = 3

    info = doctor_info if doctor_info is not None else doctor(refresh=False)
    routes = info.get("target_routes") or [_route_status(r, {}) for r in TARGET_ROUTES]
    route = routes[route_idx] if route_idx < len(routes) else {"status": "unknown", "tool": "inspect_artifact", "detail": ""}
    return {
        "path": str(target),
        "is_dir": target.is_dir(),
        "size": None if target.is_dir() else target.stat().st_size,
        "detected": detected,
        "target_type": route.get("target", ""),
        "starting_tool": route.get("tool", ""),
        "status": route.get("status", "unknown"),
        "detail": route.get("detail", ""),
        "command": cmd_hint,
    }


def write_mcp_json(path: Path | None = None) -> Path:
    path = path or (config.ROOT / "mcp.json")
    path.write_text(json.dumps(mcp_config(), indent=2) + "\n", encoding="utf-8")
    return path
