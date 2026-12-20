"""Provider access layer: Google + Microsoft OAuth 2.0 (authorization code + PKCE, loopback only).

Design notes
------------
* Public clients: only a client ID is required. A client secret is optional and used when
  present (Google "Desktop app" clients, or confidential Microsoft apps).
* Redirect URIs are loopback only (http://127.0.0.1:<port>/callback). Nothing is ever sent to
  a remote host except the provider's own auth/token/userinfo endpoints.
* `state` is single-use, bound to the PKCE verifier, and expires. Tokens are stored in
  .bolbhai-tokens.json (gitignored, chmod 600 best effort) and never rendered or logged.
"""

from __future__ import annotations

import base64
import hashlib
import json
import os
import secrets
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser
from dataclasses import dataclass, field
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

from . import config

TOKENS_PATH = config.TOKEN_FILE

IDENTITY_GOOGLE = ["openid", "email", "profile"]
IDENTITY_MICROSOFT = ["openid", "profile", "email", "offline_access", "User.Read"]

GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token"
GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
MICROSOFT_AUTH_URL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/authorize"
MICROSOFT_TOKEN_URL = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"
MICROSOFT_USERINFO_URL = "https://graph.microsoft.com/oidc/userinfo"

FLOW_TTL = 600.0  # seconds a pending authorization stays valid
REFRESH_SKEW = 60.0  # refresh this long before expiry

# Optional capability scopes. Off by default: identity-only consent is the least privilege
# and avoids "unverified app" blocks. Request more only when the user asks for that capability.
GOOGLE_CAPABILITY_SCOPES = {
    "gemini": ["https://www.googleapis.com/auth/generative-language.retrieve"],
}
MICROSOFT_CAPABILITY_SCOPES = {
    "azure_openai": ["https://cognitiveservices.azure.com/.default"],
}


class OAuthError(Exception):
    def __init__(self, code: str, message: str = ""):
        super().__init__(message or code)
        self.code = code
        self.message = message or code


# --------------------------------------------------------------------------- token store


def load_tokens() -> dict:
    try:
        if TOKENS_PATH.is_file():
            data = json.loads(TOKENS_PATH.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def save_tokens(data: dict) -> None:
    TOKENS_PATH.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".bolbhai-tokens-", dir=str(TOKENS_PATH.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=1)
        os.replace(tmp, TOKENS_PATH)
    finally:
        if os.path.exists(tmp):
            try:
                os.unlink(tmp)
            except OSError:
                pass
    try:
        os.chmod(TOKENS_PATH, 0o600)
    except Exception:
        pass


def _update_tokens(**changes) -> None:
    data = load_tokens()
    data.update(changes)
    save_tokens(data)


# --------------------------------------------------------------------------- clients


def _safe_tenant(tenant: str) -> str:
    tenant = (tenant or "common").strip()
    if not tenant or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.-" for c in tenant):
        return "common"
    return tenant


def google_client() -> dict:
    t = load_tokens()
    return {
        "client_id": t.get("google_client_id") or config.get("GOOGLE_CLIENT_ID", ""),
        "client_secret": t.get("google_client_secret") or config.get("GOOGLE_CLIENT_SECRET", ""),
    }


def microsoft_client() -> dict:
    t = load_tokens()
    return {
        "client_id": t.get("microsoft_client_id") or config.get("MICROSOFT_CLIENT_ID", ""),
        "client_secret": t.get("microsoft_client_secret") or config.get("MICROSOFT_CLIENT_SECRET", ""),
        "tenant": _safe_tenant(t.get("microsoft_tenant") or config.get("AZURE_TENANT_ID", "common")),
    }


def google_ready() -> bool:
    return bool(google_client()["client_id"])


def microsoft_ready() -> bool:
    return bool(microsoft_client()["client_id"])


def _provider(provider_id: str) -> str:
    pid = (provider_id or "").strip().lower()
    if pid not in ("google", "microsoft"):
        raise OAuthError("unknown_provider", f"unsupported provider: {provider_id!r}")
    return pid


def _endpoints(provider_id: str) -> dict:
    if provider_id == "google":
        return {"auth": GOOGLE_AUTH_URL, "token": GOOGLE_TOKEN_URL, "userinfo": GOOGLE_USERINFO_URL}
    tenant = microsoft_client()["tenant"]
    return {
        "auth": MICROSOFT_AUTH_URL.format(tenant=tenant),
        "token": MICROSOFT_TOKEN_URL.format(tenant=tenant),
        "userinfo": MICROSOFT_USERINFO_URL,
    }


def scopes_for(provider_id: str, capabilities: list[str] | None = None) -> list[str]:
    provider_id = _provider(provider_id)
    if provider_id == "google":
        base, caps = list(IDENTITY_GOOGLE), GOOGLE_CAPABILITY_SCOPES
    else:
        base, caps = list(IDENTITY_MICROSOFT), MICROSOFT_CAPABILITY_SCOPES
    for cap in capabilities or []:
        for s in caps.get(cap, []):
            if s not in base:
                base.append(s)
    return base


# --------------------------------------------------------------------------- PKCE


def _pkce() -> tuple[str, str]:
    verifier = secrets.token_urlsafe(48)
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def pkce_challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


# --------------------------------------------------------------------------- loopback receiver


class LoopbackReceiver:
    """One-shot HTTP listener on 127.0.0.1 that captures the authorization redirect."""

    def __init__(self, preferred_port: int, pinned: bool = False):
        self.params: dict[str, str] | None = None
        self.event = threading.Event()
        self._server: HTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port = 0
        receiver = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):  # silence default stderr logging
                pass

            def do_GET(self):
                parsed = urllib.parse.urlsplit(self.path)
                if parsed.path != "/callback":
                    self.send_response(404)
                    self.end_headers()
                    return
                q = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
                receiver.params = q
                ok = "code" in q and "error" not in q
                body = _callback_page(ok, q.get("error_description") or q.get("error") or "")
                data = body.encode("utf-8")
                self.send_response(200 if ok else 400)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                self.wfile.write(data)
                receiver.event.set()
                threading.Timer(0.2, receiver.close).start()

        try:
            self._server = HTTPServer(("127.0.0.1", preferred_port), Handler)
        except OSError:
            if pinned:
                raise OAuthError(
                    "port_in_use",
                    f"loopback port {preferred_port} is in use and BOLBHAI_REDIRECT_URI pins it",
                )
            self._server = HTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(target=self._server.serve_forever, kwargs={"poll_interval": 0.1}, daemon=True)

    @property
    def redirect_uri(self) -> str:
        return f"http://127.0.0.1:{self.port}/callback"

    def start(self) -> None:
        if self._thread:
            self._thread.start()

    def wait(self, timeout: float) -> bool:
        return self.event.wait(timeout)

    def close(self) -> None:
        srv, self._server = self._server, None
        if srv is not None:
            try:
                srv.shutdown()
            except Exception:
                pass
            try:
                srv.server_close()
            except Exception:
                pass


def _callback_page(ok: bool, detail: str) -> str:
    title = "BolBhai: connected" if ok else "BolBhai: authorization failed"
    msg = "You can close this tab and return to BolBhai." if ok else (detail or "Authorization was not completed.")
    safe = (detail or "").replace("<", "&lt;").replace(">", "&gt;")[:400]
    return (
        "<!doctype html><meta charset=utf-8><title>" + title + "</title>"
        "<body style='font:14px system-ui;background:#0b1220;color:#d7e2f5;padding:40px'>"
        f"<h2 style='color:{'#6fbf73' if ok else '#d25f5f'}'>{title}</h2><p>{msg if ok else safe}</p>"
        + ("<script>setTimeout(function(){window.close()},1500)</script>" if ok else "")
        + "</body>"
    )


# --------------------------------------------------------------------------- pending flows


@dataclass
class Flow:
    provider: str
    state: str
    verifier: str
    redirect_uri: str
    receiver: LoopbackReceiver
    scopes: list[str]
    created_at: float = field(default_factory=time.time)
    result: dict | None = None
    error: str | None = None
    resolved: bool = False
    watched: bool = False
    done: threading.Event = field(default_factory=threading.Event)


_flows: dict[str, Flow] = {}
_flows_lock = threading.Lock()


def _prune_flows() -> None:
    now = time.time()
    with _flows_lock:
        stale = [s for s, f in _flows.items() if now - f.created_at > FLOW_TTL]
        for s in stale:
            f = _flows.pop(s)
            f.receiver.close()


def start_flow(provider_id: str, capabilities: list[str] | None = None, port: int | None = None) -> dict:
    """Begin an authorization-code + PKCE flow. Returns the URL to open in a browser."""
    provider_id = _provider(provider_id)
    _prune_flows()
    client = google_client() if provider_id == "google" else microsoft_client()
    if not client["client_id"]:
        raise OAuthError("not_registered", f"{provider_id} OAuth client ID is not configured")

    override = config.get("BOLBHAI_REDIRECT_URI")
    want_port = port or _port_from_uri(override) or config.OAUTH_CALLBACK_PORT
    receiver = LoopbackReceiver(want_port, pinned=bool(override))
    receiver.start()
    redirect_uri = override or receiver.redirect_uri

    verifier, challenge = _pkce()
    state = secrets.token_urlsafe(24)
    scopes = scopes_for(provider_id, capabilities)
    flow = Flow(
        provider=provider_id,
        state=state,
        verifier=verifier,
        redirect_uri=redirect_uri,
        receiver=receiver,
        scopes=scopes,
    )
    with _flows_lock:
        _flows[state] = flow

    params = {
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(scopes),
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if provider_id == "google":
        params["access_type"] = "offline"
        params["prompt"] = "consent"
        params["include_granted_scopes"] = "true"
    url = _endpoints(provider_id)["auth"] + "?" + urllib.parse.urlencode(params)
    return {
        "provider": provider_id,
        "url": url,
        "state": state,
        "redirect_uri": redirect_uri,
        "scopes": scopes,
        "expires_in": int(FLOW_TTL),
    }


def _port_from_uri(uri: str) -> int | None:
    if not uri:
        return None
    try:
        p = urllib.parse.urlsplit(uri)
        if p.hostname not in ("127.0.0.1", "localhost"):
            raise OAuthError("bad_redirect", "BOLBHAI_REDIRECT_URI must point at 127.0.0.1")
        return p.port
    except OAuthError:
        raise
    except Exception:
        return None


def _resolve_flow(flow: Flow) -> None:
    """Handle the captured callback exactly once."""
    with _flows_lock:
        if flow.resolved:
            return
        flow.resolved = True
    try:
        params = flow.receiver.params
        if not params:
            flow.error = "no callback received"
            return
        if params.get("error"):
            desc = params.get("error_description") or ""
            flow.error = f"{params['error']}: {desc}" if desc else params["error"]
            return
        if not hmac_compare(params.get("state", ""), flow.state):
            flow.error = "state mismatch (possible CSRF); discarded"
            return
        code = params.get("code")
        if not code:
            flow.error = "callback had no authorization code"
            return
        tokens = exchange_code(flow.provider, code, flow.redirect_uri, flow.verifier, flow.scopes)
        identity = fetch_identity(flow.provider, tokens["access_token"])
        record = _token_record(tokens, flow.scopes, identity)
        data = load_tokens()
        data[flow.provider] = record
        save_tokens(data)
        flow.result = {
            "provider": flow.provider,
            "account": record.get("account", {}),
            "scope": record.get("scope", ""),
            "expires_at": record.get("expires_at"),
        }
    except OAuthError as exc:
        flow.error = f"{exc.code}: {exc.message}"
    except Exception as exc:  # never leak token material in the message
        flow.error = f"exchange_failed: {type(exc).__name__}"
    finally:
        flow.done.set()
        flow.receiver.close()


def hmac_compare(a: str, b: str) -> bool:
    import hmac

    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def _watch_flow(flow: Flow, timeout: float) -> None:
    def run():
        if flow.receiver.wait(timeout):
            _resolve_flow(flow)
        else:
            flow.error = "timed out waiting for the browser to finish authorization"
            flow.done.set()
            flow.receiver.close()

    threading.Thread(target=run, daemon=True).start()


def wait_for_flow(state: str, timeout: float = config.OAUTH_TIMEOUT) -> dict:
    with _flows_lock:
        flow = _flows.get(state)
    if flow is None:
        raise OAuthError("unknown_state", "no such pending authorization")
    start_watcher = False
    with _flows_lock:
        if not flow.watched:
            flow.watched = True
            start_watcher = True
    if start_watcher:
        _watch_flow(flow, timeout)
    flow.done.wait(timeout + 5)
    if flow.error:
        raise OAuthError("authorization_failed", flow.error)
    if flow.result is None:
        raise OAuthError("authorization_pending", "authorization is still pending")
    return flow.result


def flow_status(state: str) -> dict:
    with _flows_lock:
        flow = _flows.get(state)
    if flow is None:
        return {"state": "unknown"}
    if flow.error:
        return {"state": "error", "error": flow.error}
    if flow.result:
        return {"state": "connected", "result": flow.result}
    return {"state": "pending"}


# --------------------------------------------------------------------------- token endpoint


def _http_json(url: str, *, data: dict | None = None, headers: dict | None = None, timeout: float = 20.0) -> dict:
    body = urllib.parse.urlencode(data).encode("utf-8") if data is not None else None
    req = urllib.request.Request(url, data=body, headers={"Accept": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", "replace")
        try:
            err = json.loads(raw)
            detail = err.get("error_description") or err.get("error") or f"HTTP {exc.code}"
            code = err.get("error") or f"http_{exc.code}"
        except Exception:
            detail, code = f"HTTP {exc.code}", f"http_{exc.code}"
        raise OAuthError(code, detail) from None
    except urllib.error.URLError as exc:
        raise OAuthError("network_error", str(exc.reason)) from None
    try:
        out = json.loads(raw)
    except Exception:
        raise OAuthError("bad_response", "provider returned non-JSON") from None
    if not isinstance(out, dict):
        raise OAuthError("bad_response", "provider returned unexpected JSON")
    return out


def exchange_code(provider_id: str, code: str, redirect_uri: str, verifier: str, scopes: list[str] | None = None) -> dict:
    provider_id = _provider(provider_id)
    client = google_client() if provider_id == "google" else microsoft_client()
    form = {
        "grant_type": "authorization_code",
        "code": code,
        "client_id": client["client_id"],
        "redirect_uri": redirect_uri,
        "code_verifier": verifier,
    }
    if client.get("client_secret"):
        form["client_secret"] = client["client_secret"]
    if provider_id == "microsoft":
        form["scope"] = " ".join(scopes or IDENTITY_MICROSOFT)
    tokens = _http_json(_endpoints(provider_id)["token"], data=form)
    if not tokens.get("access_token"):
        raise OAuthError("bad_response", "token response had no access_token")
    return tokens


def refresh(provider_id: str) -> dict:
    """Refresh the stored access token. Raises OAuthError if not possible."""
    provider_id = _provider(provider_id)
    data = load_tokens()
    rec = data.get(provider_id) or {}
    refresh_token = rec.get("refresh_token")
    if not refresh_token:
        raise OAuthError("no_refresh_token", "no refresh token stored; connect the provider again")
    client = google_client() if provider_id == "google" else microsoft_client()
    form = {
        "grant_type": "refresh_token",
        "refresh_token": refresh_token,
        "client_id": client["client_id"],
    }
    if client.get("client_secret"):
        form["client_secret"] = client["client_secret"]
    if provider_id == "microsoft":
        stored = [s for s in (rec.get("scope") or "").split() if s]
        form["scope"] = " ".join(stored or IDENTITY_MICROSOFT)
    tokens = _http_json(_endpoints(provider_id)["token"], data=form)
    if not tokens.get("access_token"):
        raise OAuthError("bad_response", "refresh response had no access_token")
    if "refresh_token" not in tokens:
        tokens["refresh_token"] = refresh_token
    merged = _token_record(tokens, rec.get("scope", "").split(), rec.get("account", {}))
    data[provider_id] = merged
    save_tokens(data)
    return merged


def _token_record(tokens: dict, scopes: list[str], identity: dict) -> dict:
    expires_in = tokens.get("expires_in")
    try:
        expires_at = time.time() + float(expires_in) if expires_in is not None else None
    except (TypeError, ValueError):
        expires_at = None
    return {
        "access_token": tokens.get("access_token", ""),
        "refresh_token": tokens.get("refresh_token", ""),
        "token_type": tokens.get("token_type", "Bearer"),
        "scope": tokens.get("scope") or " ".join(scopes),
        "expires_at": expires_at,
        "obtained_at": time.time(),
        "account": identity,
    }


def fetch_identity(provider_id: str, access_token: str) -> dict:
    provider_id = _provider(provider_id)
    out = _http_json(_endpoints(provider_id)["userinfo"], headers={"Authorization": f"Bearer {access_token}"})
    if provider_id == "google":
        email = out.get("email") or ""
        name = out.get("name") or ""
    else:
        email = out.get("email") or out.get("preferred_username") or out.get("upn") or ""
        name = out.get("name") or ""
    return {"email": email, "name": name, "sub": out.get("sub") or ""}


def ensure_access_token(provider_id: str) -> str | None:
    """Return a valid access token, refreshing it when it is about to expire."""
    provider_id = _provider(provider_id)
    rec = (load_tokens().get(provider_id) or {})
    token = rec.get("access_token")
    if not token:
        return None
    expires_at = rec.get("expires_at")
    if expires_at is not None and time.time() > float(expires_at) - REFRESH_SKEW:
        if not rec.get("refresh_token"):
            return None
        try:
            rec = refresh(provider_id)
            token = rec.get("access_token")
        except OAuthError:
            return None
    return token or None


def disconnect(provider_id: str) -> None:
    provider_id = _provider(provider_id)
    data = load_tokens()
    if provider_id in data:
        data.pop(provider_id, None)
        save_tokens(data)


# --------------------------------------------------------------------------- registration helpers


def google_register_steps(redirect: str | None = None) -> list[str]:
    redirect = redirect or config.callback_uri()
    return [
        "Open https://console.cloud.google.com/apis/credentials (free Google account works).",
        "Create Credentials -> OAuth client ID -> Application type: Desktop app.",
        "Desktop clients accept any loopback port, so no redirect URI entry is needed; if you pick Web app instead, add " + redirect,
        "Enable the APIs you need (Gemini API: generativelanguage.googleapis.com).",
        "Copy the Client ID into GOOGLE_CLIENT_ID (secret is optional for Desktop clients).",
        "Free tier: GEMINI_API_KEY from https://aistudio.google.com/apikey works without OAuth at all.",
    ]


def microsoft_register_steps(redirect: str | None = None) -> list[str]:
    redirect = redirect or config.callback_uri()
    return [
        "Open https://portal.azure.com -> Microsoft Entra ID -> App registrations -> New registration.",
        f"Add redirect URI (platform: Mobile and desktop applications): {redirect}",
        "Authentication -> Allow public client flows: Yes (needed for PKCE without a secret).",
        "API permissions: Microsoft Graph delegated User.Read (default), plus Azure OpenAI only if you use Entra for it.",
        "Copy Application (client) ID into MICROSOFT_CLIENT_ID. A client secret is optional.",
        "Free Azure account: https://azure.microsoft.com/free (Azure OpenAI needs a provisioned resource + deployment).",
    ]


# --------------------------------------------------------------------------- status + cards


def status(provider_id: str) -> dict:
    provider_id = _provider(provider_id)
    client = google_client() if provider_id == "google" else microsoft_client()
    rec = load_tokens().get(provider_id) or {}
    expires_at = rec.get("expires_at")
    expired = bool(expires_at is not None and time.time() > float(expires_at) - REFRESH_SKEW)
    return {
        "provider": provider_id,
        "client_id_set": bool(client["client_id"]),
        "secret_set": bool(client.get("client_secret")),
        "ready": bool(client["client_id"]),
        "connected": bool(rec.get("access_token")),
        "expired": expired,
        "can_refresh": bool(rec.get("refresh_token")),
        "expires_at": expires_at,
        "account": rec.get("account", {}) if rec else {},
        "scope": rec.get("scope", "") if rec else "",
    }


def cards() -> list[dict]:
    out = []
    for pid, label, note in (
        ("google", "Google", "Gemini free tier via GEMINI_API_KEY already works without OAuth."),
        ("microsoft", "Microsoft", "Azure OpenAI needs a provisioned resource + deployment; UNVERIFIED until a ping passes."),
    ):
        st = status(pid)
        out.append(
            {
                "provider": pid,
                "label": label,
                "status": "CONNECTED" if st["connected"] and not st["expired"] else ("READY" if st["ready"] else "NOT REGISTERED"),
                **st,
                "scopes": scopes_for(pid),
                "capability_scopes": (GOOGLE_CAPABILITY_SCOPES if pid == "google" else MICROSOFT_CAPABILITY_SCOPES),
                "register_steps": google_register_steps() if pid == "google" else microsoft_register_steps(),
                "note": note,
            }
        )
    return out


# --------------------------------------------------------------------------- CLI connect


def connect(provider_id: str, *, open_browser: bool = True, timeout: float = config.OAUTH_TIMEOUT, capabilities: list[str] | None = None) -> dict:
    """Run the full loopback flow synchronously (used by `python -m bolbhai connect`)."""
    flow = start_flow(provider_id, capabilities=capabilities)
    print(f"\nOpen this URL in your browser to authorize {provider_id}:\n\n{flow['url']}\n")
    print(f"Waiting for the callback on {flow['redirect_uri']} (timeout {int(timeout)}s)...")
    if open_browser:
        try:
            webbrowser.open(flow["url"])
        except Exception:
            pass
    return wait_for_flow(flow["state"], timeout)
