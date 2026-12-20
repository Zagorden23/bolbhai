"""Freefall bridge: build argv, run dry-run or live sessions, stream output.

Safety rules enforced here, not in the UI:
* `--no-confirm` is never passed. Sends, deletes, payments and credentials keep Freefall's
  own confirmation gate.
* `--live` is only added when the caller passed `live_confirmed=True`; the CLI gets that from
  a typed confirmation, the dashboard from the typed word `live`.
* `fake:*` providers are dry-run only (Freefall itself refuses them for live).
"""

from __future__ import annotations

import json
import os
import subprocess
import time
from dataclasses import dataclass, field
from pathlib import Path

from . import config, providers


def available() -> bool:
    return config.FREEFALL_EXE.is_file()


def _exe() -> str:
    if not available():
        raise FileNotFoundError(f"freefall not found at {config.FREEFALL_EXE}")
    return str(config.FREEFALL_EXE)


def version() -> str | None:
    if not available():
        return None
    try:
        out = subprocess.run(
            [_exe(), "--version"], capture_output=True, text=True, timeout=20, encoding="utf-8", errors="replace"
        )
        text = (out.stdout or out.stderr).strip().splitlines()
        if not text:
            return None
        return text[0].strip().removeprefix("freefall ").strip() or None
    except Exception:
        return None


def resolve_provider(provider: str | None, mode: str) -> str:
    spec = (provider or "").strip()
    if mode == "dry":
        return spec or "fake:demo"
    if not spec:
        spec = providers.default_live_spec()
    return spec


def build_run_args(
    *,
    text: str,
    provider: str | None = None,
    mode: str = "dry",
    voice: bool = False,
    stt: str | None = None,
    stt_language: str | None = None,
    decider: str | None = None,
    fps: float | None = None,
    max_turns: int | None = None,
    runs_dir: Path | None = None,
    live_confirmed: bool = False,
) -> list[str]:
    text = (text or "").strip()
    if not text:
        raise ValueError("task text is required")
    if mode not in ("dry", "live"):
        raise ValueError("mode must be 'dry' or 'live'")
    spec = resolve_provider(provider, mode)
    if mode == "live":
        if not live_confirmed:
            raise PermissionError("live mode needs explicit confirmation")
        if spec.startswith("fake:"):
            raise ValueError("the scripted demo provider cannot run live")
    target_runs = runs_dir if runs_dir is not None else config.FREEFALL_RUNS_DIR
    args = [_exe(), "run", "--provider", spec, "--text", text, "--runs-dir", str(target_runs)]
    if decider:
        args += ["--decider", decider.strip()]
    if voice:
        args.append("--voice")
    if stt:
        args += ["--stt", stt]
    if stt_language and stt_language.strip() and stt_language.strip().lower() != "auto":
        args += ["--stt-language", stt_language.strip()]
    if fps is not None:
        val = float(fps)
        if not (0.2 <= val <= 10.0):
            raise ValueError("fps must be between 0.2 and 10")
        args += ["--fps", f"{val:g}"]
    if max_turns:
        args += ["--max-turns", str(int(max_turns))]
    if mode == "live":
        # Non-interactive child: the typed confirmation already happened in BolBhai.
        args += ["--live", "--yes-live"]
    else:
        args.append("--dry-run")
    if "--no-confirm" in args:  # defensive: can never happen, but fail closed
        raise PermissionError("--no-confirm is not allowed")
    return args


def child_env(provider: str | None) -> dict[str, str]:
    env = dict(os.environ)
    spec = (provider or "").strip()
    if spec.startswith("openai-compatible:") or spec == "azure":
        env.update({k: v for k, v in providers.azure_env().items() if v})
    return env


def _decode(raw: bytes) -> str:
    return raw.decode("utf-8", errors="replace").rstrip("\r\n")


@dataclass
class StreamResult:
    exit_code: int
    lines: list[str] = field(default_factory=list)
    started_at: float = field(default_factory=time.time)
    ended_at: float | None = None


def stream(args: list[str], on_line, stop_event=None, env: dict | None = None, cwd: str | None = None) -> StreamResult:
    """Run a child process, feeding decoded output lines to on_line as they arrive."""
    config.RUNS_DIR.mkdir(parents=True, exist_ok=True)
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.Popen(
        args,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
        env=env or dict(os.environ),
        cwd=cwd,
        creationflags=creationflags,
    )
    res = StreamResult(exit_code=-1)

    def pump() -> None:
        assert proc.stdout is not None
        for raw in iter(proc.stdout.readline, b""):
            line = _decode(raw)
            res.lines.append(line)
            try:
                on_line(line)
            except Exception:
                pass
        try:
            proc.stdout.close()
        except Exception:
            pass

    import threading

    t = threading.Thread(target=pump, daemon=True)
    t.start()
    while proc.poll() is None:
        if stop_event is not None and stop_event.is_set():
            try:
                proc.terminate()
                proc.wait(timeout=5)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            break
        time.sleep(0.1)
    t.join(timeout=5)
    res.exit_code = proc.returncode if proc.returncode is not None else -1
    res.ended_at = time.time()
    return res


# --------------------------------------------------------------------------- Skydive-class Freefall helpers


def _run_ff(args: list[str], timeout: float = 60.0) -> tuple[int, str]:
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    out = subprocess.run(
        [_exe(), *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        shell=False,
        creationflags=creationflags,
    )
    return out.returncode, (out.stdout or "") + (out.stderr or "")


def speech_models() -> list[dict]:
    """Measured status of Freefall's SHA-256 verified on-device STT models."""
    code, text = _run_ff(["speech-model", "status"], timeout=30.0)
    seen: dict[str, str] = {}
    for line in text.splitlines():
        parts = line.strip().split()
        if len(parts) >= 2 and parts[0] in config.SPEECH_MODELS:
            seen[parts[0]] = parts[1]
    return [
        {
            "spec": spec,
            "status": seen.get(spec, "unknown" if code != 0 else "missing"),
            "installed": seen.get(spec, "missing") not in ("missing", "unknown"),
        }
        for spec in config.SPEECH_MODELS
    ]


def manage_speech_model(action: str, spec: str) -> dict:
    if action not in ("install", "remove"):
        raise ValueError("action must be 'install' or 'remove'")
    if spec not in config.SPEECH_MODELS:
        raise ValueError(f"unknown speech model '{spec}'; expected one of: {', '.join(config.SPEECH_MODELS)}")
    code, text = _run_ff(["speech-model", action, spec], timeout=600.0 if action == "install" else 30.0)
    if code != 0:
        raise RuntimeError(text.strip()[:500] or f"speech-model {action} failed (exit {code})")
    return {"ok": True, "action": action, "spec": spec, "output": text.strip()[-1000:], "models": speech_models()}


def _notes_json(args: list[str]) -> dict:
    code, text = _run_ff(["notes", "--json", *args], timeout=20.0)
    try:
        data = json.loads((text or "").strip().splitlines()[-1])
    except Exception:
        raise RuntimeError(text.strip()[:400] or f"freefall notes failed (exit {code})")
    if not data.get("ok"):
        raise ValueError(str(data.get("error") or "freefall notes error"))
    return data


def notes_list() -> dict:
    return _notes_json(["list"])


def notes_add(app: str, note: str) -> dict:
    app = (app or "").strip()
    note = (note or "").strip()
    if not app or not note:
        raise ValueError("app name and note text are required")
    return _notes_json(["add", app, note])


def notes_remove(app: str) -> dict:
    app = (app or "").strip()
    if not app:
        raise ValueError("app name is required")
    return _notes_json(["remove", app])


def notes_clear() -> dict:
    return _notes_json(["clear"])


def list_runs(runs_dir: Path | None = None, limit: int = 30) -> list[dict]:
    root = runs_dir if runs_dir is not None else config.FREEFALL_RUNS_DIR
    if not root.is_dir():
        return []
    files = sorted(root.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)[:limit]
    out = []
    for p in files:
        st = p.stat()
        out.append({"name": p.name, "size": st.st_size, "modified_at": st.st_mtime})
    return out


def replay_run(name: str | None = None, runs_dir: Path | None = None) -> dict:
    root = (runs_dir if runs_dir is not None else config.FREEFALL_RUNS_DIR).resolve()
    if not root.is_dir():
        raise FileNotFoundError("no Freefall runs recorded yet")
    if name:
        clean = Path(name).name
        if clean != name or not clean.endswith(".jsonl"):
            raise ValueError("invalid run filename")
        target = (root / clean).resolve()
        if target.parent != root or not target.is_file():
            raise FileNotFoundError(f"run not found: {clean}")
    else:
        runs = list_runs(root, limit=1)
        if not runs:
            raise FileNotFoundError("no Freefall runs recorded yet")
        target = root / runs[0]["name"]
    code, text = _run_ff(["replay", str(target)], timeout=30.0)
    if code != 0:
        raise RuntimeError(text.strip()[:500] or f"freefall replay failed (exit {code})")
    return {"name": target.name, "output": text.strip()}


def bench_capture(n: int = 5) -> dict:
    count = max(1, min(int(n), 20))
    code, text = _run_ff(["bench", "capture", "-n", str(count)], timeout=60.0)
    if code != 0:
        raise RuntimeError(text.strip()[:500] or f"freefall bench capture failed (exit {code})")
    return {"ok": True, "n": count, "output": text.strip()}


class FreefallMcpBridge:
    """Opt-in loopback-only authenticated HTTP MCP server exposing Freefall's safety-gated tools."""

    def __init__(self, preferred_port: int = 8766):
        self.preferred_port = preferred_port
        self.port: int | None = None
        self._token: str | None = None
        self._proc: subprocess.Popen | None = None

    @staticmethod
    def _pick_port(preferred: int) -> int:
        import socket

        for candidate in (preferred, 0):
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
                    s.bind(("127.0.0.1", candidate))
                    return int(s.getsockname()[1])
            except OSError:
                continue
        raise RuntimeError("could not bind a loopback port for Freefall MCP")

    def start(self, timeout: float = 25.0) -> dict:
        import secrets
        import socket

        if self.is_running():
            return self.status()
        port = self._pick_port(self.preferred_port)
        token = secrets.token_urlsafe(36)  # >= 48 printable ASCII chars, no spaces
        env = dict(os.environ)
        env["FREEFALL_MCP_TOKEN"] = token
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.Popen(
            [_exe(), "mcp", "--http", f"127.0.0.1:{port}"],
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            shell=False,
            creationflags=creationflags,
        )
        deadline = time.time() + timeout
        ready = False
        while time.time() < deadline:
            if proc.poll() is not None:
                break
            try:
                with socket.create_connection(("127.0.0.1", port), timeout=0.3):
                    ready = True
                    break
            except OSError:
                time.sleep(0.15)
        if not ready:
            self._proc = proc
            self.stop()
            raise RuntimeError("Freefall HTTP MCP server failed to start on 127.0.0.1")
        self.port = port
        self._token = token
        self._proc = proc
        return self.status()

    def is_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    def url(self) -> str | None:
        return f"http://127.0.0.1:{self.port}/mcp" if self.port else None

    def status(self) -> dict:
        """Safe metadata only — never exposes the bearer token."""
        running = self.is_running()
        return {"running": running, "port": self.port if running else None, "url": self.url() if running else None}

    def acp_server_entry(self) -> dict:
        if not self.is_running() or not self._token or not self.port:
            raise RuntimeError("Freefall MCP bridge is not running")
        return {
            "type": "http",
            "name": "freefall",
            "url": f"http://127.0.0.1:{self.port}/mcp",
            "headers": [{"name": "Authorization", "value": f"Bearer {self._token}"}],
        }

    def stop(self) -> None:
        proc = self._proc
        self._proc = None
        self._token = None
        self.port = None
        if proc is None or proc.poll() is not None:
            return
        if os.name == "nt":
            try:
                subprocess.run(
                    ["taskkill", "/T", "/F", "/PID", str(proc.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    stdin=subprocess.DEVNULL,
                    timeout=5,
                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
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
            except Exception:
                pass


def _foreground_window_title() -> str:
    if os.name != "nt":
        return ""
    try:
        import ctypes

        user32 = ctypes.windll.user32
        hwnd = user32.GetForegroundWindow()
        if not hwnd:
            return ""
        length = user32.GetWindowTextLengthW(hwnd)
        if length <= 0:
            return ""
        buf = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buf, length + 1)
        return buf.value.strip()[:200]
    except Exception:
        return ""


def capture_preview(max_width: int = 640) -> dict:
    """On-demand local desktop snapshot (read-only) using Freefall's mss/PIL runtime."""
    if not config.FREEFALL_PY.is_file():
        raise FileNotFoundError("Freefall Python runtime is missing")
    width_cap = max(240, min(int(max_width), 1280))
    code = (
        "import base64, io, json, mss; from PIL import Image\n"
        "with mss.mss() as sct:\n"
        "    mon = sct.monitors[1] if len(sct.monitors) > 1 else sct.monitors[0]\n"
        "    raw = sct.grab(mon)\n"
        "    img = Image.frombytes('RGB', raw.size, raw.rgb)\n"
        "    orig = list(img.size)\n"
        f"    cap = {width_cap}\n"
        "    if img.width > cap:\n"
        "        img = img.resize((cap, max(1, int(img.height * cap / img.width))), Image.Resampling.BILINEAR)\n"
        "    buf = io.BytesIO(); img.save(buf, format='JPEG', quality=65)\n"
        "    b64 = base64.b64encode(buf.getvalue()).decode('ascii')\n"
        "    print(json.dumps({'display': orig, 'preview': list(img.size), 'bytes': len(buf.getvalue()), 'data_url': 'data:image/jpeg;base64,' + b64}))\n"
    )
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    out = subprocess.run(
        [str(config.FREEFALL_PY), "-c", code],
        capture_output=True,
        text=True,
        timeout=20.0,
        encoding="utf-8",
        errors="replace",
        stdin=subprocess.DEVNULL,
        shell=False,
        creationflags=creationflags,
    )
    if out.returncode != 0:
        raise RuntimeError((out.stderr or out.stdout or "capture failed").strip()[:400])
    data = json.loads(out.stdout.strip().splitlines()[-1])
    data["foreground_window"] = _foreground_window_title()
    data["captured_at"] = time.time()
    return data


MAX_WAV_BYTES = 5 * 1024 * 1024

_STT_WORKER_SCRIPT = (
    "import json, pathlib, sys\n"
    "from freefall.audio import local_speech as ls\n"
    "loaded_spec, loaded_model = None, None\n"
    "for raw in sys.stdin:\n"
    "    raw = raw.strip()\n"
    "    if not raw:\n"
    "        continue\n"
    "    try:\n"
    "        req = json.loads(raw)\n"
    "        op = req.get('op', 'transcribe')\n"
    "        spec = req.get('model') or ls.downloaded()\n"
    "        if not spec:\n"
    "            out = {'ok': False, 'error': 'No on-device speech model installed. Run: python -m bolbhai speech install whisper:small'}\n"
    "        else:\n"
    "            why = ls.problem(spec)\n"
    "            if why:\n"
    "                out = {'ok': False, 'error': why}\n"
    "            else:\n"
    "                if loaded_model is None or loaded_spec != spec:\n"
    "                    loaded_model = None\n"
    "                    loaded_model = ls.Model(spec)\n"
    "                    loaded_spec = spec\n"
    "                if op == 'warm':\n"
    "                    out = {'ok': True, 'model': loaded_spec, 'warm': True}\n"
    "                else:\n"
    "                    pcm = pathlib.Path(req['pcm_path']).read_bytes()\n"
    "                    text = loaded_model.transcribe(pcm, int(req['rate']), str(req.get('language') or ''))\n"
    "                    out = {'ok': True, 'model': loaded_spec, 'text': text}\n"
    "    except Exception as exc:\n"
    "        out = {'ok': False, 'error': f'{type(exc).__name__}: {exc}'}\n"
    "    sys.stdout.write(json.dumps(out) + '\\n')\n"
    "    sys.stdout.flush()\n"
)


def _decode_wav_pcm(wav_bytes: bytes, *, model: str | None = None, language: str = "") -> tuple[bytes, int, str]:
    import io
    import wave

    if not wav_bytes or len(wav_bytes) > MAX_WAV_BYTES:
        raise ValueError(f"WAV audio must be between 1 byte and {MAX_WAV_BYTES // (1024 * 1024)} MiB")
    if model and model not in config.SPEECH_MODELS:
        raise ValueError(f"unknown speech model '{model}'")
    try:
        with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
            channels = wf.getnchannels()
            sampwidth = wf.getsampwidth()
            rate = wf.getframerate()
            pcm = wf.readframes(wf.getnframes())
    except Exception as exc:
        raise ValueError(f"invalid WAV audio: {exc}") from exc
    if sampwidth != 2 or channels not in (1, 2) or not (8000 <= rate <= 48000):
        raise ValueError("audio must be 16-bit PCM mono/stereo WAV (8-48 kHz)")
    if channels == 2:
        import struct

        samples = struct.unpack(f"<{len(pcm) // 2}h", pcm)
        mono = [((samples[i] + samples[i + 1]) // 2) for i in range(0, len(samples) - 1, 2)]
        pcm = struct.pack(f"<{len(mono)}h", *mono)
    lang = (language or "").strip().lower()
    if lang == "auto":
        lang = ""
    if len(lang) > 12 or not all(c.isalpha() or c == "-" for c in lang):
        raise ValueError("invalid language code")
    return pcm, rate, lang


class LocalSttWorker:
    """Persistent warm ONNX speech-to-text worker (eliminates cold model load per utterance)."""

    def __init__(self, python_exe: Path | None = None, script: str = _STT_WORKER_SCRIPT):
        import threading

        self._python_exe = python_exe
        self._script = script
        self._proc: subprocess.Popen | None = None
        self._lock = threading.Lock()
        self.loaded_model: str | None = None

    def _ensure_started(self) -> subprocess.Popen:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        exe = self._python_exe or config.FREEFALL_PY
        if not exe.is_file():
            raise FileNotFoundError("Freefall Python runtime is missing")
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self._proc = subprocess.Popen(
            [str(exe), "-u", "-c", self._script],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            shell=False,
            creationflags=creationflags,
        )
        return self._proc

    def _rpc(self, payload: dict) -> dict:
        proc = self._ensure_started()
        assert proc.stdin is not None and proc.stdout is not None
        try:
            proc.stdin.write(json.dumps(payload, separators=(",", ":")) + "\n")
            proc.stdin.flush()
            line = proc.stdout.readline()
        except OSError as exc:
            self.shutdown()
            raise RuntimeError(f"local STT worker stopped: {exc}") from exc
        if not line:
            self.shutdown()
            raise RuntimeError("local STT worker exited unexpectedly")
        res = json.loads(line)
        if not res.get("ok"):
            raise RuntimeError(str(res.get("error") or "local STT worker error"))
        if res.get("model"):
            self.loaded_model = str(res["model"])
        return res

    def status(self) -> dict:
        alive = self._proc is not None and self._proc.poll() is None
        return {"warm": bool(alive and self.loaded_model), "running": alive, "model": self.loaded_model if alive else None}

    def warm(self, *, model: str | None = None) -> dict:
        if model and model not in config.SPEECH_MODELS:
            raise ValueError(f"unknown speech model '{model}'")
        t0 = time.monotonic()
        with self._lock:
            res = self._rpc({"op": "warm", "model": model or ""})
        res["duration_ms"] = int((time.monotonic() - t0) * 1000)
        return res

    def transcribe_wav(self, wav_bytes: bytes, *, model: str | None = None, language: str = "") -> dict:
        import tempfile

        pcm, rate, lang = _decode_wav_pcm(wav_bytes, model=model, language=language)
        t0 = time.monotonic()
        with tempfile.NamedTemporaryFile(prefix="bolbhai_stt_", suffix=".pcm", delete=False) as tf:
            tf.write(pcm)
            pcm_path = Path(tf.name)
        try:
            with self._lock:
                res = self._rpc({"op": "transcribe", "pcm_path": str(pcm_path), "rate": rate, "model": model or "", "language": lang})
        finally:
            pcm_path.unlink(missing_ok=True)
        res["duration_ms"] = int((time.monotonic() - t0) * 1000)
        return res

    def shutdown(self) -> None:
        proc = self._proc
        self._proc = None
        self.loaded_model = None
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        try:
            if proc.stdout:
                proc.stdout.close()
        except Exception:
            pass
        try:
            proc.wait(timeout=2)
        except Exception:
            try:
                proc.terminate()
                proc.wait(timeout=2)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


def transcribe_wav(wav_bytes: bytes, *, model: str | None = None, language: str = "") -> dict:
    """One-shot local WAV transcription helper (CLI use; server uses persistent LocalSttWorker)."""
    worker = LocalSttWorker()
    try:
        return worker.transcribe_wav(wav_bytes, model=model, language=language)
    finally:
        worker.shutdown()
