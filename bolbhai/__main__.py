"""CLI entry point: python -m bolbhai <command>."""

from __future__ import annotations

import argparse
import subprocess
import sys
import time

from . import acp, audit, auth, config, doctor, freefall, macros, oauth, pipelines, providers, rea, server


def _cmd_doctor(args) -> int:
    print(doctor.report(deep=args.deep, ping=args.ping))
    return 0


def _cmd_providers(_args) -> int:
    print("Freefall providers (free-first chain):")
    for p in providers.provider_chain():
        print(f"  {p['key_status']:<8} {p['name']:<26} {p['spec']:<48} {p['detail']}")
    print(f"\nDefault live provider: {providers.default_live_spec()}")
    print("\nACP agents (official CLI runtimes, separate from Freefall live):")
    for a in acp.probe_all():
        mark = "READY" if a["ok"] else a["status_label"].upper()
        detail = a["error"] or f"login via `{a['login_hint']}` - no API key needed"
        print(f"  {mark:<10} {a['label']:<22} {a['id']:<14} {detail}")
    return 0


def _cmd_demo(args) -> int:
    try:
        argv = freefall.build_run_args(
            text=args.text,
            provider="fake:demo",
            mode="dry",
            voice=args.voice,
            stt_language=args.stt_language,
            decider=args.decider,
            fps=args.fps,
        )
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    res = freefall.stream(argv, lambda line: print(line, flush=True), env=freefall.child_env("fake:demo"))
    return 0 if res.exit_code == 0 else 1


def _cmd_live(args) -> int:
    confirmed = bool(args.yes_live)
    if not confirmed:
        if not sys.stdin or not sys.stdin.isatty():
            print("live mode needs a terminal to type the confirmation, or pass --yes-live explicitly", file=sys.stderr)
            return 2
        print(f"About to run LIVE with provider {freefall.resolve_provider(args.provider, 'live')}.")
        print("Freefall will capture the screen and inject real mouse/keyboard input. Esc twice stops everything.")
        answer = input("Type 'live' to continue: ").strip()
        if answer != "live":
            print("aborted")
            return 1
        confirmed = True
    try:
        argv = freefall.build_run_args(
            text=args.text,
            provider=args.provider,
            mode="live",
            voice=args.voice,
            stt=args.stt,
            stt_language=args.stt_language,
            decider=args.decider,
            fps=args.fps,
            max_turns=args.max_turns,
            live_confirmed=confirmed,
        )
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if not sys.stdin or not sys.stdin.isatty():
        # Non-interactive: BolBhai already asked for the typed confirmation above.
        pass
    res = freefall.stream(argv, lambda line: print(line, flush=True), env=freefall.child_env(args.provider))
    return 0 if res.exit_code == 0 else 1


def _cmd_notes(args) -> int:
    action = args.notes_action or "list"
    try:
        if action == "list":
            data = freefall.notes_list()
            apps = data.get("apps") or {}
            if not apps:
                print("No per-app notes yet.")
                return 0
            for app, lines in apps.items():
                print(f"{app}:")
                for line in lines:
                    print(f"  - {line}")
            return 0
        if action == "add":
            freefall.notes_add(args.app, args.note)
            print(f"added note for {args.app}")
            return 0
        if action == "remove":
            freefall.notes_remove(args.app)
            print(f"removed notes for {args.app}")
            return 0
        if action == "clear":
            freefall.notes_clear()
            print("cleared all per-app notes")
            return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 2


def _cmd_speech(args) -> int:
    action = args.speech_action or "status"
    try:
        if action == "status":
            for m in freefall.speech_models():
                mark = "ok  " if m["installed"] else "MISS"
                print(f"  {mark}  {m['spec']:<22} {m['status']}")
            return 0
        res = freefall.manage_speech_model(action, args.model)
        if res.get("output"):
            print(res["output"])
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def _cmd_replay(args) -> int:
    try:
        if args.run == "list":
            runs = freefall.list_runs()
            if not runs:
                print("No recorded Freefall runs yet.")
                return 0
            for r in runs:
                print(f"  {r['name']:<44} {r['size']:>8} bytes")
            return 0
        res = freefall.replay_run(args.run)
        print(res["output"])
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def _cmd_bench(args) -> int:
    try:
        res = freefall.bench_capture(args.n)
        print(res["output"])
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def _cmd_auth(args) -> int:
    import getpass

    action = args.auth_action or "status"
    try:
        if action == "status":
            br = auth.brevo_status(probe_senders=True)
            print("Active sign-in/up methods: email+password, email-otp (Brevo)")
            print("Google / Microsoft OAuth: deferred")
            print(f"Brevo API key: {'SET' if br['api_key_set'] else 'MISSING'}")
            print(f"Brevo sender:  {br['sender_email'] or 'MISSING'}")
            print(f"Status:        {br['note']}")
            return 0 if br["configured"] else 1
        if action == "signup":
            email = args.email or input("Email: ").strip()
            pw = getpass.getpass("Password (min 8 chars): ")
            res = auth.signup_password(email, pw)
            print(f"signed up: {res['user']['email']} (verified={res['user']['verified']})")
            if res.get("message"):
                print(res["message"])
            return 0
        if action == "signin":
            email = args.email or input("Email: ").strip()
            pw = getpass.getpass("Password: ")
            res = auth.signin_password(email, pw)
            print(f"signed in: {res['user']['email']} (verified={res['user']['verified']})")
            return 0
        if action == "otp-send":
            res = auth.request_otp(args.email, args.purpose)
            print(f"OTP sent to {res['email']} for {res['purpose']} (expires in {res['expires_in']}s)")
            return 0
        if action == "otp-verify":
            code = args.code or input("6-digit code: ").strip()
            pw = getpass.getpass("Optional password for new account (Enter to skip): ") if args.with_password else None
            res = auth.verify_otp(args.email, code, args.purpose, password=(pw or None))
            print(f"verified: {res['user']['email']} (verified={res['user']['verified']})")
            return 0
    except auth.AuthError as exc:
        print(f"error ({exc.code}): {exc.message}", file=sys.stderr)
        return 1
    return 2


def _cmd_connect(args) -> int:
    pid = args.provider
    data = oauth.load_tokens()
    changed = False
    if args.client_id:
        data[f"{pid}_client_id"] = args.client_id.strip()
        changed = True
    if args.secret:
        data[f"{pid}_client_secret"] = args.secret.strip()
        changed = True
    if args.tenant and pid == "microsoft":
        data["microsoft_tenant"] = args.tenant.strip()
        changed = True
    if changed:
        oauth.save_tokens(data)
    if not args.client_id and not (data.get(f"{pid}_client_id") or config.get(f"{pid.upper()}_CLIENT_ID")):
        steps = oauth.google_register_steps() if pid == "google" else oauth.microsoft_register_steps()
        print(f"{pid} is not registered yet. One-time setup:\n")
        for i, s in enumerate(steps, 1):
            print(f"  {i}. {s}")
        print(f"\nThen run: python -m bolbhai connect {pid} --client-id <YOUR_CLIENT_ID>")
        return 1
    try:
        result = oauth.connect(pid, open_browser=not args.no_browser, timeout=args.timeout, capabilities=args.capability)
    except oauth.OAuthError as exc:
        print(f"authorization failed: {exc.message}", file=sys.stderr)
        return 1
    acct = result.get("account") or {}
    print(f"connected {pid}: {acct.get('email') or acct.get('name') or '(identity hidden)'}")
    print(f"scopes: {result.get('scope', '')}")
    return 0


def _cmd_disconnect(args) -> int:
    oauth.disconnect(args.provider)
    print(f"disconnected {args.provider}")
    return 0


def _cmd_oauth_status(_args) -> int:
    for c in oauth.cards():
        acct = (c.get("account") or {}).get("email") or ""
        print(f"{c['label']:<10} {c['status']:<14} client_id={'set' if c['client_id_set'] else 'missing'}  {acct}")
        if c["status"] == "NOT REGISTERED":
            for s in c["register_steps"]:
                print(f"    - {s}")
    return 0


def _cmd_rea(args) -> int:
    rest = list(args.rest or [])
    if not rest or rest[0] == "skills":
        for s in rea.skills():
            print(f"{'installed' if s['installed'] else 'available':<9} {s['name']:<28} {s['description'][:90]}")
        return 0
    if rest[0] == "install-skills":
        done = rea.install_skills()
        print("installed: " + ", ".join(done) if done else "no REA skills found to install")
        return 0
    if rest[0] == "mcp-write":
        path = rea.write_mcp_json()
        print(f"wrote {path}")
        return 0
    if rest[0] == "doctor":
        d = rea.doctor(refresh=True)
        print(f"healthy={d['healthy']} {d['detail']}")
        for p in d.get("provider_details") or []:
            mark = "ok  " if p.get("available") else "MISS"
            print(f"  {mark}  {p['id']:<8} {p.get('version') or p.get('code') or ''}")
        return 0 if d.get("ok") else 1
    if rest[0] == "triage":
        if len(rest) < 2:
            print("usage: python -m bolbhai rea triage <path>", file=sys.stderr)
            return 2
        try:
            res = rea.triage_target(rest[1])
        except Exception as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        print(f"Target:        {res['path']}")
        print(f"Detected:      {res['detected']}")
        print(f"Route status:  {res['status']} ({res['detail']})")
        print(f"Starting tool: {res['starting_tool']}")
        print(f"Command:       {res['command']}")
        return 0
    argv = rea.rea_cmd(*rest)
    return subprocess.call(argv, env=rea.rea_env())


def _prompt_permission_cli(req: dict, mode: str) -> tuple[str | None, bool]:
    """Never auto-approve permissions. Returns (option_id, cancelled)."""
    options = [o for o in (req.get("options") or []) if isinstance(o, dict) and o.get("optionId")]
    tc = req.get("toolCall") if isinstance(req.get("toolCall"), dict) else {}
    title = tc.get("title") or tc.get("kind") or "tool action"
    if mode == "reject" or not sys.stdin or not sys.stdin.isatty() or not options:
        print(f"\n[permission cancelled/rejected: {title}]", file=sys.stderr, flush=True)
        reject = next((o for o in options if o.get("kind") == "reject_once"), None)
        return (str(reject["optionId"]), False) if reject else (None, True)
    print(f"\n[permission requested] {title}", file=sys.stderr, flush=True)
    if tc.get("rawInput") is not None:
        print(f"  input: {acp.redact_text(str(tc['rawInput']))[:400]}", file=sys.stderr, flush=True)
    for idx, opt in enumerate(options, 1):
        print(f"  {idx}. {opt.get('name') or opt['optionId']} ({opt.get('kind') or 'option'})", file=sys.stderr, flush=True)
    print("  0. Cancel", file=sys.stderr, flush=True)
    try:
        raw = input("Choose option number: ").strip()
    except (EOFError, KeyboardInterrupt):
        return None, True
    if raw == "0" or not raw.isdigit():
        return None, True
    pos = int(raw)
    if 1 <= pos <= len(options):
        return str(options[pos - 1]["optionId"]), False
    return None, True


def _cmd_agents(args) -> int:
    action = args.agent_action or "status"
    if action == "status":
        print(f"Note: {acp.INTERNET_NOTE}\n")
        exit_code = 0
        for a in acp.probe_all():
            mark = "ok  " if a["ok"] else "MISS"
            print(f"  {mark}  {a['label']:<22} {a['status_label']:<20} {a['binary'] or a['error']}")
            if a["ok"]:
                if a["preferred_free_models"]:
                    print(f"        known free IDs: {', '.join(a['preferred_free_models'])}")
                print(f"        {a['mcp_note']}")
            else:
                print(f"        hint: {a['error'] or a['login_hint']}")
                exit_code = 1
        return exit_code

    if action == "models":
        try:
            info = acp.list_models(args.agent, cwd=args.cwd)
        except acp.AgentError as exc:
            print(f"error ({exc.code}): {exc.message}", file=sys.stderr)
            return 1
        print(f"{info['label']} ({info.get('version') or '?'})")
        if info.get("tier_name"):
            print(f"Tier: {info['tier_name']}")
        print(f"Active model: {info.get('current_model') or '(default)'}")
        chosen = acp.default_model_for(args.agent, info)
        if chosen:
            print(f"BolBhai default: {chosen} (saved preference or first advertised known-free ID; override with --model)")
        print()
        opts = info.get("model_options") or []
        if not opts:
            print("No models advertised by ACP session.")
            return 0
        for o in opts:
            tag = " [known free]" if o.get("group") == "recommended_free" else (" [free]" if o.get("group") == "free" else "")
            print(f"  {o['value']:<48} {o['name']}{tag}")
        return 0

    if action == "run":
        spec = acp.get_spec(args.agent)
        exe, err = acp.resolve_binary(spec.id)
        if not exe:
            print(f"error (cli_missing): {err}", file=sys.stderr)
            return 1
        text = (args.text or "").strip()
        if not text:
            print("error: --text is required", file=sys.stderr)
            return 2

        def on_update(params: dict) -> None:
            upd = params.get("update") if isinstance(params.get("update"), dict) else {}
            utype = upd.get("sessionUpdate")
            if utype == "agent_message_chunk":
                c = upd.get("content") or {}
                if isinstance(c, dict) and c.get("type") == "text":
                    print(c.get("text") or "", end="", flush=True)
            elif utype == "tool_call":
                print(f"\n[tool: {upd.get('title') or upd.get('kind') or upd.get('toolCallId')}]", file=sys.stderr, flush=True)

        client_box: list[acp.AcpClient] = []

        def on_perm(req: dict) -> None:
            opt_id, cancelled = _prompt_permission_cli(req, args.permission_mode)
            if client_box:
                client_box[0].respond_permission(req["request_id"], option_id=opt_id, cancelled=cancelled)

        ff_bridge = None
        try:
            with acp.AcpClient(spec.id, [exe, *spec.acp_args], cwd=args.cwd, on_update=on_update, on_permission=on_perm) as client:
                client_box.append(client)
                client.initialize()
                mcp_servers = []
                if getattr(args, "with_freefall_mcp", False):
                    caps = client.agent_capabilities or {}
                    mcp_caps = caps.get("mcpCapabilities") or caps.get("mcp_capabilities") or {}
                    if not (isinstance(mcp_caps, dict) and mcp_caps.get("http")):
                        raise acp.AgentError("protocol_error", f"{spec.label} did not advertise HTTP MCP support", agent_id=spec.id)
                    ff_bridge = freefall.FreefallMcpBridge()
                    ff_bridge.start()
                    mcp_servers.append(ff_bridge.acp_server_entry())
                    print(f"[freefall-mcp: attached at {ff_bridge.url()} (loopback bearer auth)]", file=sys.stderr, flush=True)
                meta = client.new_session(cwd=args.cwd, mcp_servers=mcp_servers)
                chosen_model = args.model or acp.default_model_for(spec.id, meta)
                if chosen_model:
                    client.set_model(meta["session_id"], chosen_model)
                    meta = client.session_meta
                if args.effort:
                    effort_opt = next((o for o in meta.get("config_options", []) if o.get("category") == "thought_level" or o.get("id") in ("effort", "thought_level")), None)
                    if not effort_opt:
                        raise acp.AgentError("invalid_request", f"{spec.label} did not advertise a thinking/effort option", agent_id=spec.id)
                    client.set_config_option(meta["session_id"], effort_opt["id"], args.effort)
                    meta = client.session_meta
                if args.mode:
                    mode_opt = next((o for o in meta.get("config_options", []) if o.get("category") == "mode" or o.get("id") == "mode"), None)
                    if not mode_opt:
                        raise acp.AgentError("invalid_request", f"{spec.label} did not advertise a mode option", agent_id=spec.id)
                    client.set_config_option(meta["session_id"], mode_opt["id"], args.mode)
                    meta = client.session_meta
                print(f"[{spec.label} | model={meta.get('current_model') or 'default'}]", file=sys.stderr, flush=True)
                try:
                    res = client.prompt(meta["session_id"], text)
                    print()
                    stop = res.get("stopReason") or "end_turn"
                    if stop != "end_turn":
                        print(f"[stopped: {stop}]", file=sys.stderr)
                except KeyboardInterrupt:
                    client.cancel(meta["session_id"])
                    print("\n[cancelled]", file=sys.stderr)
                    return 130
        except acp.AgentError as exc:
            print(f"\nerror ({exc.code}): {exc.message}", file=sys.stderr)
            return 1
        finally:
            if ff_bridge is not None:
                ff_bridge.stop()
        return 0

    if action == "compare":
        models = {}
        if args.opencode_model:
            models["opencode"] = args.opencode_model
        if args.antigravity_model:
            models["antigravity"] = args.antigravity_model
        try:
            out = acp.compare_agents(args.text, models=models, cwd=args.cwd)
        except Exception as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 1
        for r in out["results"]:
            print(f"=== {r['label']} | model={r['model'] or '?'} | {r['duration_ms']} ms ===")
            if r["ok"]:
                print(r["text"].strip())
            else:
                print(f"ERROR ({r['error_code']}): {r['error']}")
            print()
        return 0 if any(r["ok"] for r in out["results"]) else 1

    print(f"unknown agents action: {action}", file=sys.stderr)
    return 2


def _cmd_macros(args) -> int:
    action = args.macro_action or "list"
    try:
        if action == "list":
            for m in macros.list_macros():
                tag = "builtin" if m.get("builtin") else "custom"
                print(f"  [{tag:<7}] {m['id']:<20} {m['target']:<13} {m['name']}")
            return 0
        if action == "add":
            item = macros.add_macro(args.name, args.target, args.text, model=args.model or "")
            print(f"added macro {item['id']} ({item['target']})")
            return 0
        if action == "remove":
            ok = macros.remove_macro(args.id)
            print("removed" if ok else "not found")
            return 0 if ok else 1
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 2


def _cmd_pipelines(args) -> int:
    action = args.pipe_action or "list"
    try:
        if action == "list":
            for p in pipelines.list_pipelines():
                tag = "builtin" if p.get("builtin") else "custom"
                kinds = " -> ".join(s["kind"] for s in p.get("steps") or [])
                print(f"  [{tag:<7}] {p['id']:<20} {p['name']}  ({kinds})")
            return 0
        if action == "run":
            res = pipelines.run_pipeline(args.id, args.input or "", cwd=args.cwd)
            for s in res["steps"]:
                mark = "ok" if s["ok"] else "FAIL"
                print(f"=== Step {s['index']} [{s['kind']}] {mark} ({s['duration_ms']} ms) ===")
                print(s["output"] if s["ok"] else f"ERROR: {s['error']}")
                print()
            return 0 if res["ok"] else 1
        if action == "remove":
            ok = pipelines.remove_pipeline(args.id)
            print("removed" if ok else "not found")
            return 0 if ok else 1
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1
    return 2


def _cmd_audit(args) -> int:
    entries = audit.recent(args.n, category=args.category)
    if not entries:
        print("No audit entries yet.")
        return 0
    for e in entries:
        ts = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(e.get("ts") or 0))
        mark = "ok  " if e.get("ok", True) else "FAIL"
        print(f"  {ts}  {mark}  {e.get('category', ''):<10} {e.get('action', ''):<16} {e.get('detail') or ''}")
    return 0


def _cmd_voice_transcribe(args) -> int:
    from pathlib import Path

    try:
        wav_bytes = Path(args.wav).read_bytes()
        res = freefall.transcribe_wav(wav_bytes, model=args.model, language=args.language or "")
        print(res["text"])
        print(f"[model={res['model']} · {res['duration_ms']} ms]", file=sys.stderr)
        return 0
    except Exception as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 1


def _cmd_hotkey(args) -> int:
    """Register a Windows global hotkey (pure ctypes, no extra deps) to open the BolBhai dashboard."""
    if sys.platform != "win32":
        print("global hotkey launcher is currently Windows-only", file=sys.stderr)
        return 1
    import ctypes
    from ctypes import wintypes
    import webbrowser

    combo = (args.combo or "ctrl+shift+space").lower().replace(" ", "")
    parts = combo.split("+")
    mods = 0x4000  # MOD_NOREPEAT
    vk = None
    mod_map = {"alt": 0x0001, "ctrl": 0x0002, "control": 0x0002, "shift": 0x0004, "win": 0x0008}
    for part in parts:
        if part in mod_map:
            mods |= mod_map[part]
        elif part == "space":
            vk = 0x20
        elif len(part) == 1 and part.isalnum():
            vk = ord(part.upper())
        else:
            print(f"unsupported hotkey token: {part}", file=sys.stderr)
            return 2
    if not vk or mods == 0x4000:
        print("specify at least one modifier (ctrl/alt/shift) and a key (e.g. ctrl+shift+space)", file=sys.stderr)
        return 2

    url = f"http://{config.HOST}:{args.port}/"
    user32 = ctypes.windll.user32
    hk_id = 1
    if not user32.RegisterHotKey(None, hk_id, mods, vk):
        print(f"could not register hotkey '{combo}' (already in use by another app?)", file=sys.stderr)
        return 1
    print(f"BolBhai hotkey active: {combo} -> {url}  (Ctrl+C to stop)")
    msg = wintypes.MSG()
    WM_HOTKEY = 0x0312
    try:
        while True:
            if user32.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):
                if msg.message == WM_HOTKEY and msg.wParam == hk_id:
                    webbrowser.open(url)
            else:
                import time

                time.sleep(0.05)
    except KeyboardInterrupt:
        print("\nstopped hotkey")
    finally:
        user32.UnregisterHotKey(None, hk_id)
    return 0


def _cmd_serve(args) -> int:
    server.serve(port=args.port, open_browser=not args.no_open)
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="bolbhai", description="BolBhai: voice + screen agent hub (Freefall brain + REA skills)")
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("doctor", help="measured health report")
    s.add_argument("--deep", action="store_true", help="also run REA's provider audit")
    s.add_argument("--ping", action="store_true", help="also make a live call to each configured provider")
    s.set_defaults(fn=_cmd_doctor)

    s = sub.add_parser("providers", help="free-first provider chain")
    s.set_defaults(fn=_cmd_providers)

    s = sub.add_parser("demo", help="offline scripted dry run (no key, nothing injected)")
    s.add_argument("--text", default="scroll down")
    s.add_argument("--voice", action="store_true")
    s.add_argument("--stt-language", default=None, help="ISO 639-1 code (e.g. hi, en, es) or auto")
    s.add_argument("--decider", default="local", help="fast decision backend (default: local)")
    s.add_argument("--fps", type=float, default=None, help="capture rate (0.2-10)")
    s.set_defaults(fn=_cmd_demo)

    s = sub.add_parser("live", help="run a real Freefall session (asks you to type 'live')")
    s.add_argument("--text", required=True)
    s.add_argument("--provider", default=None, help="e.g. gemini:gemini-3.1-flash-lite, ollama:qwen3-vl:8b")
    s.add_argument("--voice", action="store_true")
    s.add_argument("--stt", default=None)
    s.add_argument("--stt-language", default=None, help="ISO 639-1 code (e.g. hi, en, es) or auto")
    s.add_argument("--decider", default="local", help="fast decision backend (default: local)")
    s.add_argument("--fps", type=float, default=None, help="capture rate (0.2-10)")
    s.add_argument("--max-turns", type=int, default=None)
    s.add_argument("--yes-live", action="store_true", help="skip the typed confirmation (only for scripted use)")
    s.set_defaults(fn=_cmd_live)

    s = sub.add_parser("notes", help="manage per-app Freefall instructions")
    nsub = s.add_subparsers(dest="notes_action")
    nsub.add_parser("list", help="list all per-app notes")
    na = nsub.add_parser("add", help="add a note for one app")
    na.add_argument("app")
    na.add_argument("note")
    nr = nsub.add_parser("remove", help="remove all notes for one app")
    nr.add_argument("app")
    nsub.add_parser("clear", help="clear all per-app notes")
    s.set_defaults(fn=_cmd_notes)

    s = sub.add_parser("speech", help="manage SHA-256 verified on-device speech-to-text models")
    spsub = s.add_subparsers(dest="speech_action")
    spsub.add_parser("status", help="check installed on-device STT models")
    si = spsub.add_parser("install", help="download and verify an on-device STT model")
    si.add_argument("model", choices=list(config.SPEECH_MODELS))
    sr = spsub.add_parser("remove", help="remove a downloaded on-device STT model")
    sr.add_argument("model", choices=list(config.SPEECH_MODELS))
    s.set_defaults(fn=_cmd_speech)

    s = sub.add_parser("replay", help="show Freefall's 6-clock timing table for a recorded run")
    s.add_argument("run", nargs="?", default=None, help="run filename in runs/freefall/, or 'list'")
    s.set_defaults(fn=_cmd_replay)

    s = sub.add_parser("bench", help="measure real screen capture latency on this PC")
    s.add_argument("-n", type=int, default=5, help="number of frames (1-20)")
    s.set_defaults(fn=_cmd_bench)

    s = sub.add_parser("auth", help="email + password and Brevo email OTP sign-in/up (active auth)")
    ausub = s.add_subparsers(dest="auth_action")
    ausub.add_parser("status", help="show active auth methods and Brevo readiness (no secrets)")
    asu = ausub.add_parser("signup", help="create an email + password account (prompts for password)")
    asu.add_argument("--email", default=None)
    asi = ausub.add_parser("signin", help="sign in with email + password (prompts for password)")
    asi.add_argument("--email", default=None)
    aos = ausub.add_parser("otp-send", help="send a 6-digit OTP via Brevo")
    aos.add_argument("--email", required=True)
    aos.add_argument("--purpose", choices=["signup", "signin", "verify"], default="signin")
    aov = ausub.add_parser("otp-verify", help="verify a 6-digit Brevo OTP")
    aov.add_argument("--email", required=True)
    aov.add_argument("--code", default=None)
    aov.add_argument("--purpose", choices=["signup", "signin", "verify"], default="signin")
    aov.add_argument("--with-password", action="store_true")
    s.set_defaults(fn=_cmd_auth)

    s = sub.add_parser("connect", help="connect a Google or Microsoft account (OAuth + PKCE, loopback only)")
    s.add_argument("provider", choices=["google", "microsoft"])
    s.add_argument("--client-id", default=None, help="store the OAuth client ID in .bolbhai-tokens.json")
    s.add_argument("--secret", default=None, help="optional client secret (Desktop/public clients do not need one)")
    s.add_argument("--tenant", default=None, help="Microsoft tenant (common, consumers, organizations or a tenant id)")
    s.add_argument("--capability", action="append", default=[], choices=["gemini", "azure_openai"])
    s.add_argument("--no-browser", action="store_true")
    s.add_argument("--timeout", type=float, default=config.OAUTH_TIMEOUT)
    s.set_defaults(fn=_cmd_connect)

    s = sub.add_parser("disconnect", help="forget a provider's stored tokens")
    s.add_argument("provider", choices=["google", "microsoft"])
    s.set_defaults(fn=_cmd_disconnect)

    s = sub.add_parser("oauth-status", help="show OAuth registration + connection state")
    s.set_defaults(fn=_cmd_oauth_status)

    s = sub.add_parser("rea", help="REA skills and CLI passthrough")
    s.add_argument("rest", nargs=argparse.REMAINDER)
    s.set_defaults(fn=_cmd_rea)

    s = sub.add_parser("agents", help="OpenCode and Google Antigravity ACP agent status, models, and prompts")
    asub = s.add_subparsers(dest="agent_action")
    asub.add_parser("status", help="check CLI installation and ACP initialization readiness")
    am = asub.add_parser("models", help="list models advertised by an agent's ACP session")
    am.add_argument("--agent", required=True, choices=list(acp.AGENT_ORDER))
    am.add_argument("--cwd", default=None)
    ar = asub.add_parser("run", help="run a prompt via ACP stdio (never auto-approves permissions)")
    ar.add_argument("--agent", required=True, choices=list(acp.AGENT_ORDER))
    ar.add_argument("--text", required=True)
    ar.add_argument("--model", default=None, help="exact model ID advertised by the agent")
    ar.add_argument("--effort", default=None, help="thinking/effort option advertised by the agent")
    ar.add_argument("--mode", default=None, help="session mode option advertised by the agent")
    ar.add_argument("--cwd", default=None)
    ar.add_argument("--permission-mode", choices=["prompt", "reject"], default="prompt", help="ask interactively (default) or reject all permission requests")
    ar.add_argument("--with-freefall-mcp", action="store_true", help="opt-in: attach authenticated loopback Freefall HTTP MCP server to the ACP session")
    acmp = asub.add_parser("compare", help="run one prompt sequentially on OpenCode and Antigravity side-by-side")
    acmp.add_argument("--text", required=True)
    acmp.add_argument("--opencode-model", default=None)
    acmp.add_argument("--antigravity-model", default=None)
    acmp.add_argument("--cwd", default=None)
    s.set_defaults(fn=_cmd_agents)

    s = sub.add_parser("macros", help="manage reusable safe workflow macros (no live Freefall macros)")
    msub = s.add_subparsers(dest="macro_action")
    msub.add_parser("list", help="list built-in and custom macros")
    ma = msub.add_parser("add", help="save a custom workflow macro")
    ma.add_argument("name")
    ma.add_argument("target", choices=list(macros.VALID_TARGETS))
    ma.add_argument("text")
    ma.add_argument("--model", default=None)
    mr = msub.add_parser("remove", help="delete a custom macro by id")
    mr.add_argument("id")
    s.set_defaults(fn=_cmd_macros)

    s = sub.add_parser("pipelines", help="run or manage multi-step chained workflows (no live Freefall)")
    psub = s.add_subparsers(dest="pipe_action")
    psub.add_parser("list", help="list built-in and custom pipelines")
    pr = psub.add_parser("run", help="run a pipeline sequentially")
    pr.add_argument("id")
    pr.add_argument("--input", default="")
    pr.add_argument("--cwd", default=None)
    prm = psub.add_parser("remove", help="delete a custom pipeline")
    prm.add_argument("id")
    s.set_defaults(fn=_cmd_pipelines)

    s = sub.add_parser("audit", help="view the local redacted safety & activity audit log")
    s.add_argument("-n", type=int, default=30, help="number of recent entries")
    s.add_argument("--category", default=None, help="filter by auth, agent, freefall, pipeline, rea, voice")
    s.set_defaults(fn=_cmd_audit)

    s = sub.add_parser("voice-transcribe", help="transcribe a 16-bit PCM WAV file 100% locally via whisper:small")
    s.add_argument("wav", help="path to WAV file")
    s.add_argument("--language", default="auto", help="ISO 639-1 code (e.g. hi, en) or auto")
    s.add_argument("--model", default=None, choices=list(config.SPEECH_MODELS))
    s.set_defaults(fn=_cmd_voice_transcribe)

    s = sub.add_parser("hotkey", help="Windows global hotkey launcher that opens the local dashboard")
    s.add_argument("--combo", default="ctrl+shift+space", help="e.g. ctrl+shift+space or ctrl+alt+b")
    s.add_argument("--port", type=int, default=config.PORT)
    s.set_defaults(fn=_cmd_hotkey)

    s = sub.add_parser("serve", help="run the local dashboard on 127.0.0.1")
    s.add_argument("--port", type=int, default=config.PORT)
    s.add_argument("--no-open", action="store_true")
    s.set_defaults(fn=_cmd_serve)
    return p


def main(argv: list[str] | None = None) -> int:
    config.load_dotenv()
    args = build_parser().parse_args(argv)
    return int(args.fn(args) or 0)


if __name__ == "__main__":
    raise SystemExit(main())
