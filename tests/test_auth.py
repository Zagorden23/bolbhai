"""Offline tests for Email + Password and Brevo Email OTP auth (no real emails sent)."""

from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from bolbhai import auth, config, server


class AuthBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.users_file = Path(self.tmp.name) / "users.json"
        self._p1 = mock.patch.object(config, "USERS_FILE", self.users_file)
        self._p2 = mock.patch.object(auth, "_sender_cache", None)
        self._p1.start()
        self._p2.start()

    def tearDown(self):
        self._p2.stop()
        self._p1.stop()
        self.tmp.cleanup()


class PasswordAndBrevoTests(AuthBase):
    def test_scrypt_hash_and_verify(self):
        h = auth.hash_password("correct horse battery")
        self.assertTrue(h.startswith("scrypt$"))
        self.assertNotIn("correct horse", h)
        self.assertTrue(auth.verify_password("correct horse battery", h))
        self.assertFalse(auth.verify_password("wrong password", h))

    def test_validation_rejects_bad_email_and_short_password(self):
        with self.assertRaises(auth.AuthError):
            auth.normalize_email("not-an-email")
        with self.assertRaises(auth.AuthError):
            auth.hash_password("short")
        self.assertEqual(auth.normalize_email("  Alice@Example.COM "), "alice@example.com")

    def test_brevo_status_never_leaks_key(self):
        with mock.patch.dict(os.environ, {"BREVO_API_KEY": "xkeysib-secret-never-leak", "BREVO_SENDER_EMAIL": "sender@example.com"}):
            st = auth.brevo_status()
        self.assertTrue(st["configured"])
        self.assertNotIn("xkeysib-secret-never-leak", json.dumps(st))

    def test_missing_brevo_fails_loudly_on_otp(self):
        with mock.patch.dict(os.environ, {"BREVO_API_KEY": "", "BREVO_SENDER_EMAIL": ""}, clear=False):
            with self.assertRaises(auth.AuthError) as ctx:
                auth.request_otp("user@example.com", purpose="signup")
            self.assertEqual(ctx.exception.code, "brevo_not_configured")

    def test_password_signup_and_signin_without_brevo(self):
        with mock.patch.dict(os.environ, {"BREVO_API_KEY": ""}, clear=False):
            res = auth.signup_password("Alice@Example.com", "strongpass123")
        self.assertEqual(res["user"]["email"], "alice@example.com")
        self.assertFalse(res["user"]["verified"])
        self.assertNotIn("password_hash", res["user"])
        # Raw file stores scrypt hash, never plaintext password
        raw = self.users_file.read_text(encoding="utf-8")
        self.assertNotIn("strongpass123", raw)
        self.assertNotIn(res["session_token"], raw)

        # Duplicate rejected
        with self.assertRaises(auth.AuthError) as ctx:
            auth.signup_password("alice@example.com", "strongpass123")
        self.assertEqual(ctx.exception.code, "email_exists")

        # Wrong password rejected
        with self.assertRaises(auth.AuthError):
            auth.signin_password("alice@example.com", "wrongpass123")

        # Right password succeeds and session validates
        login = auth.signin_password("alice@example.com", "strongpass123")
        sess = auth.get_session(login["session_token"])
        self.assertEqual(sess["email"], "alice@example.com")
        self.assertTrue(auth.signout(login["session_token"]))
        self.assertIsNone(auth.get_session(login["session_token"]))

    def test_otp_signup_cooldown_lockout_and_single_use(self):
        captured = {}

        def fake_send(to_email, subject, text_body, html_body=None, timeout=12.0):
            captured["to"] = to_email
            captured["subject"] = subject
            captured["code"] = re.search(r"\b(\d{6})\b", text_body).group(1)

        with mock.patch.dict(os.environ, {"BREVO_API_KEY": "k", "BREVO_SENDER_EMAIL": "s@example.com"}), mock.patch.object(
            auth, "send_brevo_email", side_effect=fake_send
        ):
            r = auth.request_otp("new@example.com", purpose="signup")
            self.assertTrue(r["ok"])
            self.assertNotIn(captured["code"], json.dumps(r))
            # Plaintext code must never be stored on disk
            self.assertNotIn(captured["code"], self.users_file.read_text(encoding="utf-8"))
            # Cooldown enforced
            with self.assertRaises(auth.AuthError) as ctx:
                auth.request_otp("new@example.com", purpose="signup")
            self.assertEqual(ctx.exception.code, "cooldown")
            # Wrong purpose rejected
            with self.assertRaises(auth.AuthError):
                auth.verify_otp("new@example.com", captured["code"], purpose="signin")
            # Correct code succeeds & marks verified
            ok = auth.verify_otp("new@example.com", captured["code"], purpose="signup")
            self.assertTrue(ok["user"]["verified"])
            # Single-use: replay rejected
            with self.assertRaises(auth.AuthError):
                auth.verify_otp("new@example.com", captured["code"], purpose="signup")

            # Lockout after 5 wrong attempts
            auth.request_otp("new@example.com", purpose="signin")
            for i in range(auth.OTP_MAX_ATTEMPTS):
                with self.assertRaises(auth.AuthError) as ctx:
                    auth.verify_otp("new@example.com", "000000" if captured["code"] != "000000" else "999999", purpose="signin")
            self.assertEqual(ctx.exception.code, "otp_locked")

    def test_otp_failure_rolls_back_reservation(self):
        with mock.patch.dict(os.environ, {"BREVO_API_KEY": "k", "BREVO_SENDER_EMAIL": "s@example.com"}), mock.patch.object(
            auth, "send_brevo_email", side_effect=auth.AuthError("brevo_auth_failed", "bad key", status=502)
        ):
            with self.assertRaises(auth.AuthError):
                auth.request_otp("bob@example.com", purpose="signup")
            data = json.loads(self.users_file.read_text(encoding="utf-8"))
            self.assertEqual(data["otps"], {})

    def test_otp_expiry_rejected(self):
        captured = {}

        def fake_send(_to, _subj, text_body, _html=None, timeout=12.0):
            captured["code"] = re.search(r"\b(\d{6})\b", text_body).group(1)

        with mock.patch.dict(os.environ, {"BREVO_API_KEY": "k", "BREVO_SENDER_EMAIL": "s@example.com"}), mock.patch.object(
            auth, "send_brevo_email", side_effect=fake_send
        ):
            auth.request_otp("exp@example.com", purpose="signup")
            raw = json.loads(self.users_file.read_text(encoding="utf-8"))
            for v in raw["otps"].values():
                v["expires_at"] = time.time() - 1
            self.users_file.write_text(json.dumps(raw), encoding="utf-8")
            with self.assertRaises(auth.AuthError) as ctx:
                auth.verify_otp("exp@example.com", captured["code"], purpose="signup")
            self.assertEqual(ctx.exception.code, "otp_expired")


class AuthHttpTests(AuthBase):
    def setUp(self):
        super().setUp()
        self.srv = server.make_server(0)
        self.base = f"http://127.0.0.1:{self.srv.server_address[1]}"
        self.token = self.srv.app.token
        self.thread = threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        super().tearDown()

    def _req(self, method: str, path: str, body=None, cookie: str | None = None, token: bool = True):
        headers = {}
        data = None
        if method == "POST":
            headers["Content-Type"] = "application/json"
            if token:
                headers["X-Bolbhai-Token"] = self.token
            data = json.dumps(body or {}).encode("utf-8")
        if cookie:
            headers["Cookie"] = cookie
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode("utf-8")), r.headers.get("Set-Cookie")
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8")), exc.headers.get("Set-Cookie")

    def test_auth_http_flow_cookie_and_csrf_guard(self):
        code, _, _ = self._req("POST", "/api/auth/signup", {"email": "a@b.com", "password": "password123"}, token=False)
        self.assertEqual(code, 403)

        with mock.patch.dict(os.environ, {"BREVO_API_KEY": ""}, clear=False):
            code, body, set_cookie = self._req("POST", "/api/auth/signup", {"email": "a@b.com", "password": "password123"})
        self.assertEqual(code, 200)
        self.assertIn("HttpOnly", set_cookie)
        self.assertIn("SameSite=Strict", set_cookie)
        cookie = set_cookie.split(";", 1)[0]

        code, st, _ = self._req("GET", "/api/auth/status", cookie=cookie)
        self.assertEqual(code, 200)
        self.assertEqual(st["user"]["email"], "a@b.com")
        self.assertEqual(st["oauth_enabled"], False)

        code, _, clr = self._req("POST", "/api/auth/signout", {}, cookie=cookie)
        self.assertEqual(code, 200)
        self.assertIn("Max-Age=0", clr)
        code, st2, _ = self._req("GET", "/api/auth/status", cookie=cookie)
        self.assertIsNone(st2["user"])


if __name__ == "__main__":
    unittest.main()
