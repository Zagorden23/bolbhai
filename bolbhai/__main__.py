"""Thin CLI launcher for BolBhai's native Windows app and vendored Freefall brain."""

from __future__ import annotations

import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FREEFALL_EXE = ROOT / "vendor" / "freefall" / ".venv" / "Scripts" / "freefall.exe"
APP_CSPROJ = ROOT / "app" / "BolBhai.csproj"
APP_EXE = ROOT / "app" / "bin" / "Release" / "net10.0-windows" / "BolBhai.exe"
APP_EXE_DEBUG = ROOT / "app" / "bin" / "Debug" / "net10.0-windows" / "BolBhai.exe"


def _ensure_app(rebuild: bool = False) -> Path:
    if not rebuild:
        if APP_EXE.is_file():
            return APP_EXE
        if APP_EXE_DEBUG.is_file():
            return APP_EXE_DEBUG
    dotnet = shutil.which("dotnet")
    if not dotnet:
        raise RuntimeError(".NET SDK (`dotnet`) is required to build BolBhai.exe")
    res = subprocess.run(
        [dotnet, "build", str(APP_CSPROJ), "-c", "Release"],
        cwd=str(ROOT),
    )
    if res.returncode != 0 or not APP_EXE.is_file():
        raise RuntimeError("Failed to build BolBhai.exe")
    return APP_EXE


def _run_freefall(args: list[str]) -> int:
    if not FREEFALL_EXE.is_file():
        print(f"Error: vendored Freefall brain not found at {FREEFALL_EXE}", file=sys.stderr)
        return 1
    return subprocess.run([str(FREEFALL_EXE), *args], cwd=str(ROOT)).returncode


def main(argv: list[str] | None = None) -> int:
    args = list(sys.argv[1:] if argv is None else argv)
    cmd = args[0] if args else "app"

    if cmd in ("-h", "--help", "help"):
        print(
            "BolBhai — Native Windows voice & screen agent (powered by Freefall)\n\n"
            "Usage:\n"
            "  python -m bolbhai [app]          Launch the native Windows desktop app\n"
            "  python -m bolbhai build          Build app/BolBhai.csproj (Release)\n"
            "  python -m bolbhai demo           Run offline Freefall dry-run demo in terminal\n"
            "  python -m bolbhai doctor [...]   Run Freefall setup diagnostics\n"
            "  python -m bolbhai serve [...]    Start the Freefall WebSocket brain directly\n"
            "  python -m bolbhai bench [...]    Benchmark capture / provider latency\n"
            "  python -m bolbhai replay [...]   Inspect 6-clock timing table from runs/freefall\n"
            "  python -m bolbhai notes [...]    Manage per-app notes (~/.freefall/app-notes.json)\n"
            "  python -m bolbhai speech [...]   Manage local ONNX STT models\n"
        )
        return 0

    if cmd == "build":
        _ensure_app(rebuild=True)
        print(f"Built {APP_EXE}")
        return 0

    if cmd == "app":
        exe = _ensure_app(rebuild=False)
        subprocess.Popen([str(exe)], cwd=str(ROOT))
        return 0

    if cmd == "demo":
        return _run_freefall(["run", "--dry-run", "--provider", "fake:demo", "--decider", "local", "--text", "scroll down"])

    if cmd in ("doctor", "serve", "bench", "replay", "notes", "speech", "run", "mcp"):
        return _run_freefall(args)

    print(f"Unknown command: {cmd}. Run `python -m bolbhai --help`.", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
