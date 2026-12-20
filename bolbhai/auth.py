"""Email + Password and Brevo Email OTP authentication (stdlib only).

Security invariants:
* Passwords are hashed with per-user random salt using `hashlib.scrypt` and verified with
  `hmac.compare_digest`. Plaintext passwords are never stored, logged, or returned.
* OTP codes are 6-digit CSPRNG values (`secrets.randbelow`), stored strictly as salted SHA-256
  digests with purpose scoping (`signup`, `signin`, `verify`), 10-minute TTL, single-use
  invalidation, 60-second resend cooldown, and 5-attempt lockout.
* Session cookies carry random 256-bit tokens; only their SHA-256 digest is persisted.
* Brevo API keys are read strictly from `BREVO_API_KEY` and never printed, logged, or stored.
* If Brevo is not configured, OTP requests fail loudly with `brevo_not_configured` (never faked).
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

from . import config

BREVO_SEND_URL = "https://api.brevo.com/v3/smtp/email"
BREVO_SENDERS_URL = "https://api.brevo.com/v3/senders"
SESSION_COOKIE = "bolbhai_session"
SESSION_TTL = 7 * 24 * 3600
OTP_TTL = 600
OTP_COOLDOWN = 60
OTP_MAX_ATTEMPTS = 5
MIN_PASSWORD_LEN = 8
SCRYPT_N = 16384
SCRYPT_R = 8
SCRYPT_P = 1
SCRYPT_DKLEN = 32

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
_OTP_RE = re.compile(r"^\d{6}$")
_store_lock = threading.Lock()
_sender_cache: tuple[float, str | None] | None = None


class AuthError(RuntimeError):
    def __init__(self, code: str, message: str, *, status: int = 400):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status


def normalize_email(raw: str) -> str:
    email = (raw or "").strip().lower()
    if not email or len(email) > 254 or not _EMAIL_RE.match(email):
        raise AuthError("invalid_email", "Enter a valid email address.", status=400)
    return email


def validate_password(password: str) -> str:
    pw = password or ""
    if len(pw) < MIN_PASSWORD_LEN:
        raise AuthError("weak_password", f"Password must be at least {MIN_PASSWORD_LEN} characters.", status=400)
    if len(pw) > 256:
        raise AuthError("weak_password", "Password is too long (max 256 characters).", status=400)
    return pw


def hash_password(password: str) -> str:
    validate_password(password)
    salt = os.urandom(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=SCRYPT_N, r=SCRYPT_R, p=SCRYPT_P, dklen=SCRYPT_DKLEN)
    return f"scrypt${SCRYPT_N}${SCRYPT_R}${SCRYPT_P}${base64.b64encode(salt).decode()}${base64.b64encode(digest).decode()}"


def verify_password(password: str, encoded: str) -> bool:
    if not password or not encoded:
        return False
    try:
        alg, n_s, r_s, p_s, salt_b64, digest_b64 = encoded.split("$", 5)
        if alg != "scrypt":
            return False
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
        actual = hashlib.scrypt(
            password.encode("utf-8"),
            salt=salt,
            n=int(n_s),
            r=int(r_s),
            p=int(p_s),
            dklen=len(expected),
        )
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _otp_digest(code: str, salt: str) -> str:
    return hashlib.sha256(f"{salt}:{code}".encode("utf-8")).hexdigest()


# --------------------------------------------------------------------------- Brevo integration


def _brevo_key() -> str:
    return config.get(config.BREVO_API_KEY_ENV, "").strip()


def _resolve_brevo_sender(*, allow_network: bool = False) -> tuple[str | None, str]:
    """Return (sender_email, sender_name). Never prints or leaks BREVO_API_KEY."""
    global _sender_cache
    name = config.get(config.BREVO_SENDER_NAME_ENV, "BolBhai").strip() or "BolBhai"
    explicit = config.get(config.BREVO_SENDER_EMAIL_ENV, "").strip()
    if explicit:
        return explicit, name
    key = _brevo_key()
    if not key or not allow_network:
        return None, name
    now = time.time()
    if _sender_cache and now - _sender_cache[0] < 600.0:
        return _sender_cache[1], name
    req = urllib.request.Request(
        BREVO_SENDERS_URL,
        headers={"api-key": key, "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=10.0) as r:
            data = json.loads(r.read().decode("utf-8", "replace"))
        senders = data.get("senders") if isinstance(data.get("senders"), list) else []
        active = next((s for s in senders if isinstance(s, dict) and s.get("active") and s.get("email")), None)
        email = str(active["email"]).strip() if active else None
        _sender_cache = (now, email)
        return email, name
    except Exception:
        return None, name


def brevo_status(*, probe_senders: bool = False) -> dict[str, Any]:
    key_set = bool(_brevo_key())
    sender_email, sender_name = _resolve_brevo_sender(allow_network=probe_senders)
    configured = key_set and bool(sender_email)
    if not key_set:
        note = "Set BREVO_API_KEY (and optionally BREVO_SENDER_EMAIL) in .env to enable Email OTP."
    elif not sender_email:
        note = "BREVO_API_KEY is set; set BREVO_SENDER_EMAIL to a verified Brevo sender email (or verify one in Brevo)."
    else:
        note = f"Ready (sender: {sender_email})"
    return {
        "configured": configured,
        "api_key_set": key_set,
        "sender_email_set": bool(sender_email),
        "sender_email": sender_email if configured else None,
        "sender_name": sender_name,
        "note": note,
    }


def send_brevo_email(to_email: str, subject: str, text_body: str, html_body: str | None = None, *, timeout: float = 12.0) -> None:
    key = _brevo_key()
    if not key:
        raise AuthError("brevo_not_configured", "BREVO_API_KEY is not set. Add it to your environment or .env to send Email OTPs.", status=400)
    sender_email, sender_name = _resolve_brevo_sender(allow_network=True)
    if not sender_email:
        raise AuthError(
            "brevo_not_configured",
            "No verified Brevo sender found. Set BREVO_SENDER_EMAIL in .env to an active sender in your Brevo account.",
            status=400,
        )
    payload: dict[str, Any] = {
        "sender": {"name": sender_name, "email": sender_email},
        "to": [{"email": to_email}],
        "subject": subject,
        "textContent": text_body,
    }
    if html_body:
        payload["htmlContent"] = html_body
    req = urllib.request.Request(
        BREVO_SEND_URL,
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "api-key": key,
            "Content-Type": "application/json",
            "Accept": "application/json",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status not in (200, 201, 202):
                raise AuthError("email_failed", f"Brevo rejected the email request (HTTP {r.status}).", status=502)
    except urllib.error.HTTPError as exc:
        if exc.code in (401, 403):
            raise AuthError("brevo_auth_failed", "Brevo rejected BREVO_API_KEY (check key permissions/validity).", status=502) from exc
        if exc.code == 429:
            raise AuthError("rate_limited", "Brevo rate limit reached. Wait briefly and retry.", status=429) from exc
        raise AuthError("email_failed", f"Brevo email send failed (HTTP {exc.code}).", status=502) from exc
    except AuthError:
        raise
    except Exception as exc:
        raise AuthError("email_failed", f"Could not reach Brevo email service ({type(exc).__name__}).", status=502) from exc


# --------------------------------------------------------------------------- persistent store


def _users_path() -> Path:
    return config.USERS_FILE


def _empty_store() -> dict[str, Any]:
    return {"users": {}, "otps": {}, "sessions": {}}


def _load_store() -> dict[str, Any]:
    p = _users_path()
    if not p.is_file():
        return _empty_store()
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return _empty_store()
        for k in ("users", "otps", "sessions"):
            if not isinstance(data.get(k), dict):
                data[k] = {}
        return data
    except Exception:
        return _empty_store()


def _save_store(data: dict[str, Any]) -> None:
    p = _users_path()
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, p)


def _prune(data: dict[str, Any], now: float) -> None:
    for key in [k for k, v in data["otps"].items() if not isinstance(v, dict) or v.get("expires_at", 0) <= now]:
        data["otps"].pop(key, None)
    for key in [k for k, v in data["sessions"].items() if not isinstance(v, dict) or v.get("expires_at", 0) <= now]:
        data["sessions"].pop(key, None)


def public_user(user: dict[str, Any] | None) -> dict[str, Any] | None:
    if not user:
        return None
    return {
        "email": user.get("email"),
        "verified": bool(user.get("verified")),
        "has_password": bool(user.get("password_hash")),
        "created_at": user.get("created_at"),
    }


def _issue_session(data: dict[str, Any], email: str, now: float) -> str:
    raw = secrets.token_urlsafe(32)
    data["sessions"][_sha256_hex(raw)] = {
        "email": email,
        "created_at": now,
        "expires_at": now + SESSION_TTL,
    }
    return raw


# --------------------------------------------------------------------------- public auth flows


def get_session(raw_token: str | None) -> dict[str, Any] | None:
    if not raw_token:
        return None
    digest = _sha256_hex(raw_token)
    now = time.time()
    with _store_lock:
        data = _load_store()
        sess = data["sessions"].get(digest)
        if not isinstance(sess, dict) or sess.get("expires_at", 0) <= now:
            if digest in data["sessions"]:
                data["sessions"].pop(digest, None)
                _save_store(data)
            return None
        user = data["users"].get(sess.get("email"))
        return public_user(user)


def signout(raw_token: str | None) -> bool:
    if not raw_token:
        return False
    digest = _sha256_hex(raw_token)
    with _store_lock:
        data = _load_store()
        removed = data["sessions"].pop(digest, None) is not None
        if removed:
            _save_store(data)
        return removed


def signup_password(email: str, password: str) -> dict[str, Any]:
    """Create an email + password account. If Brevo is configured, send a verification OTP."""
    norm = normalize_email(email)
    pw_hash = hash_password(password)
    now = time.time()
    with _store_lock:
        data = _load_store()
        _prune(data, now)
        if norm in data["users"]:
            raise AuthError("email_exists", "An account with this email already exists. Sign in instead.", status=409)
        user = {
            "email": norm,
            "password_hash": pw_hash,
            "verified": False,
            "created_at": now,
            "updated_at": now,
        }
        data["users"][norm] = user
        raw_session = _issue_session(data, norm, now)
        _save_store(data)

    otp_sent = False
    otp_note = None
    if _brevo_key():
        try:
            request_otp(norm, purpose="verify")
            otp_sent = True
            otp_note = "Verification code sent to your email."
        except AuthError as exc:
            otp_note = exc.message
    else:
        otp_note = "Account created (unverified). Configure BREVO_API_KEY to enable Email OTP verification."
    return {
        "user": public_user(user),
        "session_token": raw_session,
        "otp_sent": otp_sent,
        "message": otp_note,
    }


def signin_password(email: str, password: str) -> dict[str, Any]:
    norm = normalize_email(email)
    if not password:
        raise AuthError("invalid_credentials", "Email and password are required.", status=400)
    now = time.time()
    with _store_lock:
        data = _load_store()
        _prune(data, now)
        user = data["users"].get(norm)
        pw_hash = user.get("password_hash") if isinstance(user, dict) else None
        if not user or not pw_hash:
            raise AuthError("invalid_credentials", "Invalid email or password (or this account uses Email OTP only).", status=401)
        if not verify_password(password, pw_hash):
            raise AuthError("invalid_credentials", "Invalid email or password.", status=401)
        raw_session = _issue_session(data, norm, now)
        _save_store(data)
    return {"user": public_user(user), "session_token": raw_session}


def request_otp(email: str, purpose: str = "signin") -> dict[str, Any]:
    """Generate and email a 6-digit single-use OTP via Brevo. Never returns or logs the code."""
    norm = normalize_email(email)
    if purpose not in ("signup", "signin", "verify"):
        raise AuthError("invalid_purpose", "OTP purpose must be signup, signin, or verify.", status=400)
    if not _brevo_key():
        raise AuthError("brevo_not_configured", "BREVO_API_KEY is not set. Add it to your environment or .env to send Email OTPs.", status=400)

    now = time.time()
    key = f"{purpose}:{norm}"
    code = f"{secrets.randbelow(1_000_000):06d}"
    salt = secrets.token_hex(16)
    with _store_lock:
        data = _load_store()
        _prune(data, now)
        user = data["users"].get(norm)
        if purpose == "signup" and user:
            raise AuthError("email_exists", "An account with this email already exists. Use Sign in with Email OTP instead.", status=409)
        if purpose == "signin" and not user:
            raise AuthError("account_not_found", "No account found for this email. Sign up first.", status=404)
        if purpose == "verify" and not user:
            raise AuthError("account_not_found", "No account found for this email.", status=404)
        prev = data["otps"].get(key)
        if isinstance(prev, dict) and now - prev.get("sent_at", 0) < OTP_COOLDOWN:
            wait = int(OTP_COOLDOWN - (now - prev["sent_at"])) + 1
            raise AuthError("cooldown", f"Please wait {wait}s before requesting another code.", status=429)
        # Reserve slot before sending so concurrent clicks respect cooldown.
        data["otps"][key] = {
            "email": norm,
            "purpose": purpose,
            "salt": salt,
            "digest": _otp_digest(code, salt),
            "sent_at": now,
            "expires_at": now + OTP_TTL,
            "attempts": 0,
        }
        _save_store(data)

    label = {"signup": "Sign up", "signin": "Sign in", "verify": "Verify your email"}[purpose]
    subject = f"Your BolBhai code: {code}"
    text_body = f"Use this 6-digit code to {label.lower()} to BolBhai:\n\n{code}\n\nIt expires in 10 minutes and can only be used once. If you did not request this, ignore this email."
    html_body = (
        f"<div style='font-family:system-ui,sans-serif;padding:16px'>"
        f"<h2 style='margin:0 0 8px'>BolBhai — {label}</h2>"
        f"<p>Use this 6-digit code (expires in 10 minutes, single use):</p>"
        f"<div style='font-size:28px;font-weight:700;letter-spacing:6px;margin:16px 0'>{code}</div>"
        f"<p style='color:#666;font-size:12px'>If you did not request this code, you can ignore this email.</p>"
        f"</div>"
    )
    try:
        send_brevo_email(norm, subject, text_body, html_body)
    except Exception:
        # Roll back the reserved OTP record so the user can retry cleanly once fixed.
        with _store_lock:
            data = _load_store()
            cur = data["otps"].get(key)
            if isinstance(cur, dict) and cur.get("salt") == salt:
                data["otps"].pop(key, None)
                _save_store(data)
        raise
    return {"ok": True, "email": norm, "purpose": purpose, "expires_in": OTP_TTL, "cooldown": OTP_COOLDOWN}


def verify_otp(email: str, code: str, purpose: str = "signin", *, password: str | None = None) -> dict[str, Any]:
    norm = normalize_email(email)
    clean_code = (code or "").strip()
    if purpose not in ("signup", "signin", "verify"):
        raise AuthError("invalid_purpose", "OTP purpose must be signup, signin, or verify.", status=400)
    if not _OTP_RE.match(clean_code):
        raise AuthError("invalid_otp", "Enter the 6-digit code sent to your email.", status=400)
    pw_hash = hash_password(password) if password else None
    now = time.time()
    key = f"{purpose}:{norm}"
    with _store_lock:
        data = _load_store()
        _prune(data, now)
        rec = data["otps"].get(key)
        if not isinstance(rec, dict):
            raise AuthError("otp_expired", "Code expired or not requested. Request a new code.", status=400)
        expected = str(rec.get("digest") or "")
        actual = _otp_digest(clean_code, str(rec.get("salt") or ""))
        if not hmac.compare_digest(actual, expected):
            rec["attempts"] = int(rec.get("attempts") or 0) + 1
            if rec["attempts"] >= OTP_MAX_ATTEMPTS:
                data["otps"].pop(key, None)
                _save_store(data)
                raise AuthError("otp_locked", "Too many wrong attempts. Request a new code.", status=429)
            _save_store(data)
            left = OTP_MAX_ATTEMPTS - rec["attempts"]
            raise AuthError("invalid_otp", f"Incorrect code ({left} attempt(s) left).", status=400)

        # Single-use: consume immediately.
        data["otps"].pop(key, None)
        user = data["users"].get(norm)
        if purpose == "signup" and not user:
            user = {
                "email": norm,
                "password_hash": pw_hash,
                "verified": True,
                "created_at": now,
                "updated_at": now,
            }
            data["users"][norm] = user
        elif not user:
            _save_store(data)
            raise AuthError("account_not_found", "Account not found.", status=404)
        else:
            user["verified"] = True
            user["updated_at"] = now
            if pw_hash and not user.get("password_hash"):
                user["password_hash"] = pw_hash
        raw_session = _issue_session(data, norm, now)
        _save_store(data)
    return {"user": public_user(user), "session_token": raw_session}
