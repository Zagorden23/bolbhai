"""Local dashboard server: 127.0.0.1 only, token-guarded POSTs, no secret ever rendered."""

from __future__ import annotations

import json
import secrets
import threading
import time
import urllib.parse
from collections import deque
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from . import acp, audit, auth, config, doctor, freefall, macros, oauth, pipelines, providers, rea

MAX_BODY = 64 * 1024
MAX_LINES = 600


@dataclass
class Job:
    id: str
    mode: str
    provider: str
    text: str
    status: str = "running"
    exit_code: int | None = None
    lines: deque = field(default_factory=lambda: deque(maxlen=MAX_LINES))
    started_at: float = field(default_factory=time.time)
    ended_at: float | None = None
    stop_event: threading.Event = field(default_factory=threading.Event)

    def to_dict(self) -> dict:
        return {
            "id": self.id,
            "mode": self.mode,
            "provider": self.provider,
            "text": self.text,
            "status": self.status,
            "exit_code": self.exit_code,
            "lines": list(self.lines),
            "started_at": self.started_at,
            "ended_at": self.ended_at,
        }


class App:
    def __init__(self, port: int = config.PORT):
        self.port = port
        self.token = secrets.token_urlsafe(24)
        self.jobs: dict[str, Job] = {}
        self.order: list[str] = []
        self.lock = threading.Lock()
        self._counter = 0
        self.agents = acp.AgentManager(external_busy_fn=lambda: self.running_job() is not None)
        self.stt_worker = freefall.LocalSttWorker()

    # ---- jobs
    def running_job(self) -> Job | None:
        with self.lock:
            for jid in reversed(self.order):
                job = self.jobs[jid]
                if job.status == "running":
                    return job
        return None

    def start_job(
        self,
        *,
        mode: str,
        text: str,
        provider: str | None,
        voice: bool,
        stt: str | None,
        stt_language: str | None = None,
        decider: str | None = None,
        fps: float | None = None,
        max_turns: int | None,
        confirm: str,
    ) -> Job:
        if mode == "live" and confirm != "live":
            raise PermissionError("live mode needs the typed confirmation 'live'")
        argv = freefall.build_run_args(
            text=text,
            provider=provider,
            mode=mode,
            voice=voice,
            stt=stt,
            stt_language=stt_language,
            decider=decider or "local",
            fps=fps,
            max_turns=max_turns,
            live_confirmed=(mode == "live" and confirm == "live"),
        )
        with self.lock:
            if any(j.status == "running" for j in self.jobs.values()):
                raise RuntimeError("a job is already running; stop it first")
            if self.agents.has_running_prompt():
                raise RuntimeError("an ACP agent prompt is currently running; cancel it first")
            self._counter += 1
            jid = f"j{self._counter}"
            spec = argv[argv.index("--provider") + 1] if "--provider" in argv else "fake:demo"
            job = Job(id=jid, mode=mode, provider=spec, text=text)
            self.jobs[jid] = job
            self.order.append(jid)
            if len(self.order) > 40:
                old = self.order.pop(0)
                self.jobs.pop(old, None)
            # Re-check after inserting so a prompt started concurrently cannot overlap this job.
            if self.agents.has_running_prompt():
                self.jobs.pop(jid, None)
                try:
                    self.order.remove(jid)
                except ValueError:
                    pass
                raise RuntimeError("an ACP agent prompt is currently running; cancel it first")
        threading.Thread(target=self._run_job, args=(job, argv), daemon=True).start()
        return job

    def _run_job(self, job: Job, argv: list[str]) -> None:
        def on_line(line: str) -> None:
            with self.lock:
                job.lines.append(line)

        try:
            res = freefall.stream(
                argv,
                on_line,
                stop_event=job.stop_event,
                env=freefall.child_env(job.provider),
                cwd=str(config.ROOT),
            )
            with self.lock:
                job.exit_code = res.exit_code
                job.status = "stopped" if job.stop_event.is_set() else ("done" if res.exit_code == 0 else "failed")
                job.ended_at = time.time()
        except Exception as exc:
            with self.lock:
                job.lines.append(f"bolbhai: failed to start: {type(exc).__name__}: {exc}")
                job.status = "failed"
                job.ended_at = time.time()

    def stop_job(self, jid: str) -> bool:
        with self.lock:
            job = self.jobs.get(jid)
        if not job or job.status != "running":
            return False
        job.stop_event.set()
        return True

    def shutdown(self) -> None:
        """Stop running Freefall jobs and close every ACP agent child process."""
        with self.lock:
            jobs = list(self.jobs.values())
        for job in jobs:
            if job.status == "running":
                job.stop_event.set()
        try:
            self.agents.shutdown_all()
        except Exception:
            pass
        try:
            self.stt_worker.shutdown()
        except Exception:
            pass


class Handler(BaseHTTPRequestHandler):
    server_version = "BolBhai"
    sys_version = ""

    @property
    def app(self) -> App:
        return self.server.app  # type: ignore[attr-defined]

    def log_message(self, fmt, *args):  # keep console quiet
        pass

    # ---- helpers
    def _send(self, code: int, body: bytes, ctype: str, extra_headers: list[tuple[str, str]] | None = None) -> None:
        try:
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            for hk, hv in extra_headers or ():
                self.send_header(hk, hv)
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, OSError):
            self.close_connection = True  # client went away mid-response

    def _json(self, code: int, obj, extra_headers: list[tuple[str, str]] | None = None) -> None:
        self._send(code, json.dumps(obj).encode("utf-8"), "application/json; charset=utf-8", extra_headers=extra_headers)

    def _session_cookie(self) -> str | None:
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            k, sep, v = part.strip().partition("=")
            if sep and k == auth.SESSION_COOKIE:
                return v.strip()
        return None

    def _set_session_header(self, token: str | None) -> list[tuple[str, str]]:
        if token:
            return [("Set-Cookie", f"{auth.SESSION_COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={auth.SESSION_TTL}")]
        return [("Set-Cookie", f"{auth.SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0")]

    def _html(self, code: int, text: str) -> None:
        csp = "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
        body = text.encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Security-Policy", csp)
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Referrer-Policy", "no-referrer")
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, OSError):
            self.close_connection = True

    def _read_json(self) -> dict:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0 or length > MAX_BODY:
            return {}
        raw = self.rfile.read(length)
        try:
            data = json.loads(raw.decode("utf-8"))
        except Exception:
            return {}
        return data if isinstance(data, dict) else {}

    def _check_post(self) -> bool:
        origin = self.headers.get("Origin")
        if origin and not (origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:")):
            self._json(403, {"error": "cross-origin request rejected"})
            return False
        supplied = self.headers.get("X-Bolbhai-Token") or ""
        if not secrets.compare_digest(supplied, self.app.token):
            self._json(403, {"error": "missing or bad X-Bolbhai-Token"})
            return False
        return True

    # ---- routes
    def do_GET(self):
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        try:
            if path in ("/", "/index.html"):
                page = config.DASHBOARD.read_text(encoding="utf-8")
                self._html(200, page.replace("__BOLBHAI_TOKEN__", self.app.token))
            elif path == "/favicon.ico":
                self.send_response(204)
                self.end_headers()
            elif path == "/api/status":
                self._json(200, doctor.status(deep=query.get("deep", ["0"])[0] == "1"))
            elif path == "/api/providers":
                self._json(200, {"providers": providers.provider_chain(), "default_live": providers.default_live_spec()})
            elif path == "/api/agents":
                refresh = query.get("refresh", ["0"])[0] == "1"
                self._json(
                    200,
                    {
                        "agents": self.app.agents.list_agents(refresh=refresh),
                        "prefs": acp.load_prefs(),
                        "sessions": self.app.agents.list_sessions(),
                        "internet_note": acp.INTERNET_NOTE,
                    },
                )
            elif path == "/api/agents/sessions":
                self._json(200, {"sessions": self.app.agents.list_sessions()})
            elif path.startswith("/api/agents/sessions/"):
                sid = path.split("/")[4]
                ms = self.app.agents.get_session(sid)
                if not ms:
                    self._json(404, {"error": "session not found"})
                    return
                try:
                    after = int(query.get("after", ["0"])[0])
                except ValueError:
                    after = 0
                self._json(200, ms.snapshot(after_seq=after))
            elif path == "/api/skills":
                self._json(200, {"skills": rea.skills(), "rea_version": rea.version()})
            elif path == "/api/rea/doctor":
                self._json(200, rea.doctor(refresh=query.get("refresh", ["0"])[0] == "1"))
            elif path == "/api/macros":
                self._json(200, {"macros": macros.list_macros()})
            elif path == "/api/pipelines":
                self._json(200, {"pipelines": pipelines.list_pipelines(), "valid_kinds": list(pipelines.VALID_STEP_KINDS)})
            elif path == "/api/audit":
                try:
                    lim = int(query.get("limit", ["50"])[0])
                except ValueError:
                    lim = 50
                cat = query.get("category", [""])[0] or None
                self._json(200, {"entries": audit.recent(lim, category=cat)})
            elif path == "/api/screen/preview":
                self._json(200, freefall.capture_preview())
            elif path == "/api/notes":
                self._json(200, freefall.notes_list())
            elif path == "/api/speech":
                self._json(200, {"models": freefall.speech_models(), "worker": self.app.stt_worker.status()})
            elif path == "/api/voice/status":
                self._json(200, self.app.stt_worker.status())
            elif path == "/api/runs":
                self._json(200, {"runs": freefall.list_runs()})
            elif path.startswith("/api/runs/"):
                rname = urllib.parse.unquote(path.split("/", 3)[3])
                self._json(200, freefall.replay_run(rname))
            elif path == "/api/oauth":
                self._json(200, {"cards": oauth.cards()})
            elif path == "/api/auth/status":
                probe = query.get("refresh", ["0"])[0] == "1"
                self._json(
                    200,
                    {
                        "user": auth.get_session(self._session_cookie()),
                        "brevo": auth.brevo_status(probe_senders=probe),
                        "methods": ["email_password", "email_otp"],
                        "oauth_enabled": False,
                    },
                )
            elif path.startswith("/api/oauth/flow/"):
                self._json(200, oauth.flow_status(path.rsplit("/", 1)[-1]))
            elif path.startswith("/api/oauth/") and path.endswith("/status"):
                pid = path.split("/")[3]
                self._json(200, oauth.status(pid))
            elif path == "/api/jobs":
                with self.app.lock:
                    jobs = [self.app.jobs[j].to_dict() for j in self.app.order]
                self._json(200, {"jobs": jobs[-10:]})
            elif path.startswith("/api/jobs/"):
                jid = path.rsplit("/", 1)[-1]
                with self.app.lock:
                    job = self.app.jobs.get(jid)
                self._json(200, job.to_dict() if job else {"error": "not found"})
            elif path == "/api/footer":
                self._json(200, {"text": f"BolBhai 0.1.0 · Freefall {freefall.version() or 'missing'} · REA {rea.version() or 'missing'} · local only on 127.0.0.1:{self.app.port}"})
            else:
                self._json(404, {"error": "not found"})
        except FileNotFoundError as exc:
            self._json(404, {"error": str(exc)})
        except ValueError as exc:
            self._json(400, {"error": str(exc)})
        except auth.AuthError as exc:
            self._json(exc.status, {"error": exc.message, "code": exc.code})
        except oauth.OAuthError as exc:
            self._json(400, {"error": exc.message, "code": exc.code})
        except Exception as exc:
            self._json(500, {"error": f"{type(exc).__name__}"})

    def do_POST(self):
        if not self._check_post():
            return
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path
        query = urllib.parse.parse_qs(parsed.query)
        if path == "/api/voice/transcribe":
            try:
                try:
                    length = int(self.headers.get("Content-Length") or 0)
                except ValueError:
                    length = 0
                if length <= 0 or length > freefall.MAX_WAV_BYTES:
                    self._json(400, {"error": f"WAV body must be 1..{freefall.MAX_WAV_BYTES} bytes"})
                    return
                wav_bytes = self.rfile.read(length)
                lang = query.get("language", [""])[0]
                model = query.get("model", [""])[0] or None
                res = self.app.stt_worker.transcribe_wav(wav_bytes, model=model, language=lang)
                audit.record("voice", "transcribe", {"model": res.get("model"), "duration_ms": res.get("duration_ms"), "chars": len(res.get("text") or "")})
                self._json(200, res)
            except ValueError as exc:
                self._json(400, {"error": str(exc)})
            except Exception as exc:
                audit.record("voice", "transcribe", {"error": str(exc)}, ok=False)
                self._json(500, {"error": str(exc)})
            return
        body = self._read_json()
        try:
            if path == "/api/auth/signup":
                res = auth.signup_password(str(body.get("email") or ""), str(body.get("password") or ""))
                tok = res.pop("session_token", None)
                audit.record("auth", "signup", {"email": res["user"]["email"], "otp_sent": res.get("otp_sent")})
                self._json(200, res, extra_headers=self._set_session_header(tok))
            elif path == "/api/auth/signin":
                res = auth.signin_password(str(body.get("email") or ""), str(body.get("password") or ""))
                tok = res.pop("session_token", None)
                audit.record("auth", "signin", {"email": res["user"]["email"]})
                self._json(200, res, extra_headers=self._set_session_header(tok))
            elif path == "/api/auth/otp/request":
                res = auth.request_otp(str(body.get("email") or ""), str(body.get("purpose") or "signin"))
                audit.record("auth", "otp_request", {"email": res["email"], "purpose": res["purpose"]})
                self._json(200, res)
            elif path == "/api/auth/otp/verify":
                pw = str(body["password"]) if body.get("password") else None
                res = auth.verify_otp(str(body.get("email") or ""), str(body.get("code") or ""), str(body.get("purpose") or "signin"), password=pw)
                tok = res.pop("session_token", None)
                audit.record("auth", "otp_verify", {"email": res["user"]["email"]})
                self._json(200, res, extra_headers=self._set_session_header(tok))
            elif path == "/api/auth/signout":
                auth.signout(self._session_cookie())
                audit.record("auth", "signout", {})
                self._json(200, {"ok": True}, extra_headers=self._set_session_header(None))
            elif path.startswith("/api/oauth/") and path.endswith("/start"):
                pid = path.split("/")[3]
                caps = body.get("capabilities") or []
                if not isinstance(caps, list):
                    caps = []
                flow = oauth.start_flow(pid, capabilities=[str(c) for c in caps])
                self._json(200, flow)
            elif path.startswith("/api/oauth/") and path.endswith("/disconnect"):
                pid = path.split("/")[3]
                oauth.disconnect(pid)
                self._json(200, oauth.status(pid))
            elif path.startswith("/api/oauth/") and path.endswith("/refresh"):
                pid = path.split("/")[3]
                oauth.refresh(pid)
                self._json(200, oauth.status(pid))
            elif path == "/api/run":
                mode = "live" if body.get("mode") == "live" else "dry"
                text = str(body.get("text") or "").strip()
                if not text:
                    self._json(400, {"error": "task text is required"})
                    return
                fps_val = None
                if body.get("fps") not in (None, ""):
                    fps_val = float(body["fps"])
                job = self.app.start_job(
                    mode=mode,
                    text=text,
                    provider=(str(body.get("provider")) if body.get("provider") else None),
                    voice=bool(body.get("voice")),
                    stt=(str(body.get("stt")) if body.get("stt") else None),
                    stt_language=(str(body.get("stt_language")) if body.get("stt_language") else None),
                    decider=(str(body.get("decider")) if body.get("decider") else "local"),
                    fps=fps_val,
                    max_turns=(int(body["max_turns"]) if body.get("max_turns") else None),
                    confirm=str(body.get("confirm") or ""),
                )
                audit.record("freefall", "start", {"id": job.id, "mode": mode, "provider": job.provider})
                self._json(200, job.to_dict())
            elif path == "/api/notes/add":
                self._json(200, freefall.notes_add(str(body.get("app") or ""), str(body.get("note") or "")))
            elif path == "/api/notes/remove":
                self._json(200, freefall.notes_remove(str(body.get("app") or "")))
            elif path == "/api/notes/clear":
                self._json(200, freefall.notes_clear())
            elif path == "/api/speech/install":
                self._json(200, freefall.manage_speech_model("install", str(body.get("model") or "")))
            elif path == "/api/speech/remove":
                self._json(200, freefall.manage_speech_model("remove", str(body.get("model") or "")))
            elif path == "/api/voice/warm":
                res = self.app.stt_worker.warm(model=(str(body.get("model")) if body.get("model") else None))
                audit.record("voice", "warm", {"model": res.get("model"), "duration_ms": res.get("duration_ms")})
                self._json(200, res)
            elif path == "/api/bench":
                self._json(200, freefall.bench_capture(int(body.get("n") or 5)))
            elif path == "/api/agents/sessions":
                agent_id = str(body.get("agent") or "").strip()
                model = str(body.get("model")).strip() if body.get("model") else None
                cwd = str(body.get("cwd")).strip() if body.get("cwd") else None
                with_ff_mcp = bool(body.get("with_freefall_mcp"))
                ms = self.app.agents.start_session(agent_id, model=model, cwd=cwd, with_freefall_mcp=with_ff_mcp)
                audit.record("agent", "session_start", {"id": ms.id, "agent": ms.agent_id, "model": ms.meta.get("current_model"), "freefall_mcp": with_ff_mcp})
                self._json(200, ms.snapshot())
            elif path == "/api/agents/compare":
                if self.app.running_job() is not None or self.app.agents.has_running_prompt():
                    raise RuntimeError("another job or prompt is already running; stop/cancel it first")
                models = {}
                if body.get("opencode_model"):
                    models["opencode"] = str(body["opencode_model"]).strip()
                if body.get("antigravity_model"):
                    models["antigravity"] = str(body["antigravity_model"]).strip()
                res = acp.compare_agents(str(body.get("text") or ""), models=models)
                audit.record("agent", "compare", {"agents": [r["agent"] for r in res["results"]], "ok": [r["ok"] for r in res["results"]]})
                self._json(200, res)
            elif path == "/api/pipelines/run":
                if self.app.running_job() is not None or self.app.agents.has_running_prompt():
                    raise RuntimeError("another job or prompt is already running; stop/cancel it first")
                self._json(200, pipelines.run_pipeline(str(body.get("id") or ""), str(body.get("input") or "")))
            elif path == "/api/pipelines/add":
                item = pipelines.add_pipeline(str(body.get("name") or ""), body.get("steps") or [], description=str(body.get("description") or ""))
                self._json(200, {"pipeline": item, "pipelines": pipelines.list_pipelines()})
            elif path == "/api/pipelines/remove":
                removed = pipelines.remove_pipeline(str(body.get("id") or ""))
                self._json(200, {"removed": removed, "pipelines": pipelines.list_pipelines()})
            elif path == "/api/rea/triage":
                tr = rea.triage_target(str(body.get("path") or ""))
                audit.record("rea", "triage", {"detected": tr["detected"], "status": tr["status"]})
                self._json(200, tr)
            elif path == "/api/macros/add":
                item = macros.add_macro(
                    str(body.get("name") or ""),
                    str(body.get("target") or ""),
                    str(body.get("text") or ""),
                    model=str(body.get("model") or ""),
                )
                self._json(200, {"macro": item, "macros": macros.list_macros()})
            elif path == "/api/macros/remove":
                removed = macros.remove_macro(str(body.get("id") or ""))
                self._json(200, {"removed": removed, "macros": macros.list_macros()})
            elif path.startswith("/api/agents/sessions/") and path.endswith("/config"):
                sid = path.split("/")[4]
                ms = self.app.agents.select_option(
                    sid,
                    config_id=(str(body.get("config_id")) if body.get("config_id") else None),
                    model=(str(body.get("model")) if body.get("model") else None),
                    value=(str(body.get("value")) if body.get("value") is not None else None),
                )
                self._json(200, ms.snapshot())
            elif path.startswith("/api/agents/sessions/") and path.endswith("/prompt"):
                sid = path.split("/")[4]
                ms = self.app.agents.send_prompt(sid, str(body.get("text") or ""))
                self._json(200, ms.snapshot())
            elif path.startswith("/api/agents/sessions/") and path.endswith("/cancel"):
                sid = path.split("/")[4]
                self._json(200, {"cancelled": self.app.agents.cancel_prompt(sid)})
            elif path.startswith("/api/agents/sessions/") and path.endswith("/permission"):
                sid = path.split("/")[4]
                rec = self.app.agents.answer_permission(
                    sid,
                    str(body.get("request_id") or ""),
                    option_id=(str(body.get("option_id")) if body.get("option_id") else None),
                    cancelled=bool(body.get("cancelled")),
                )
                audit.record("agent", "permission", {"session": sid, "status": rec["status"], "chosen": (rec.get("chosen") or {}).get("kind")})
                self._json(200, {"permission": rec})
            elif path.startswith("/api/agents/sessions/") and path.endswith("/close"):
                sid = path.split("/")[4]
                self._json(200, {"closed": self.app.agents.close_session(sid)})
            elif path.startswith("/api/jobs/") and path.endswith("/stop"):
                jid = path.split("/")[3]
                self._json(200, {"stopped": self.app.stop_job(jid)})
            else:
                self._json(404, {"error": "not found"})
        except acp.AgentError as exc:
            http_code = 404 if exc.code == "not_found" else (400 if exc.code in ("unknown_agent", "invalid_request", "model_unavailable") else 502)
            self._json(http_code, {"error": exc.message, "code": exc.code})
        except FileNotFoundError as exc:
            self._json(404, {"error": str(exc)})
        except PermissionError as exc:
            self._json(403, {"error": str(exc)})
        except (ValueError, RuntimeError) as exc:
            self._json(409, {"error": str(exc)})
        except auth.AuthError as exc:
            self._json(exc.status, {"error": exc.message, "code": exc.code})
        except oauth.OAuthError as exc:
            self._json(400, {"error": exc.message, "code": exc.code})
        except Exception as exc:
            self._json(500, {"error": f"{type(exc).__name__}"})


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def handle_error(self, request, client_address):
        # A browser cancelling a request is normal; only surface real bugs.
        import sys

        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionError, BrokenPipeError, ConnectionAbortedError)):
            return
        super().handle_error(request, client_address)


def make_server(port: int = config.PORT, host: str = config.HOST) -> Server:
    srv = Server((host, port), Handler)
    srv.app = App(port=srv.server_address[1])  # type: ignore[attr-defined]
    return srv


def serve(port: int = config.PORT, open_browser: bool = True) -> None:
    srv = make_server(port)
    url = f"http://{config.HOST}:{srv.server_address[1]}/"
    print(f"BolBhai dashboard: {url}  (Ctrl+C to stop)")
    if open_browser:
        try:
            import webbrowser

            webbrowser.open(url)
        except Exception:
            pass
    try:
        srv.serve_forever(poll_interval=0.2)
    except KeyboardInterrupt:
        print("\nstopping")
    finally:
        srv.app.shutdown()  # type: ignore[attr-defined]
        srv.server_close()
