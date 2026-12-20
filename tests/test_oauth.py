"""Offline tests for the OAuth layer (no network: token endpoints are patched)."""

from __future__ import annotations

import json
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

from bolbhai import config, oauth


class OAuthBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tokens = Path(self.tmp.name) / "tokens.json"
        self._p1 = mock.patch.object(oauth, "TOKENS_PATH", self.tokens)
        self._p2 = mock.patch.object(config, "TOKEN_FILE", self.tokens)
        self._p1.start()
        self._p2.start()
        oauth._flows.clear()

    def tearDown(self):
        for flow in list(oauth._flows.values()):
            flow.receiver.close()
        oauth._flows.clear()
        self._p1.stop()
        self._p2.stop()
        self.tmp.cleanup()


class PkceTests(unittest.TestCase):
    def test_rfc7636_vector(self):
        verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
        self.assertEqual(oauth.pkce_challenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM")

    def test_pkce_pair_is_s256(self):
        verifier, challenge = oauth._pkce()
        self.assertGreaterEqual(len(verifier), 43)
        self.assertEqual(oauth.pkce_challenge(verifier), challenge)
        self.assertNotIn("=", challenge)


class ScopeTests(unittest.TestCase):
    def test_google_default_is_identity_only(self):
        self.assertEqual(oauth.scopes_for("google"), ["openid", "email", "profile"])

    def test_google_capability_adds_scope(self):
        scopes = oauth.scopes_for("google", ["gemini"])
        self.assertIn("https://www.googleapis.com/auth/generative-language.retrieve", scopes)

    def test_microsoft_default_has_offline_access(self):
        scopes = oauth.scopes_for("microsoft")
        self.assertIn("offline_access", scopes)
        self.assertIn("User.Read", scopes)

    def test_microsoft_capability(self):
        self.assertIn("https://cognitiveservices.azure.com/.default", oauth.scopes_for("microsoft", ["azure_openai"]))

    def test_unknown_provider(self):
        with self.assertRaises(oauth.OAuthError):
            oauth.scopes_for("github")


class TenantTests(unittest.TestCase):
    def test_sanitizes_hostile_tenant(self):
        self.assertEqual(oauth._safe_tenant("evil.com/../x"), "common")
        self.assertEqual(oauth._safe_tenant("consumers"), "consumers")
        self.assertEqual(oauth._safe_tenant(""), "common")


class FlowTests(OAuthBase):
    def _register_google(self):
        oauth.save_tokens({"google_client_id": "cid-123"})

    def test_start_requires_client_id(self):
        with self.assertRaises(oauth.OAuthError) as cm:
            oauth.start_flow("google")
        self.assertEqual(cm.exception.code, "not_registered")

    def test_start_url_shape(self):
        self._register_google()
        flow = oauth.start_flow("google")
        self.assertTrue(flow["url"].startswith("https://accounts.google.com/o/oauth2/v2/auth?"))
        self.assertIn("code_challenge_method=S256", flow["url"])
        self.assertIn("client_id=cid-123", flow["url"])
        self.assertIn("state=" + flow["state"], flow["url"])
        self.assertNotIn("client_secret", flow["url"])
        self.assertTrue(flow["redirect_uri"].startswith("http://127.0.0.1:"))
        self.assertTrue(flow["redirect_uri"].endswith("/callback"))
        # cleanup receiver
        oauth._flows[flow["state"]].receiver.close()

    def test_full_loopback_callback(self):
        self._register_google()
        flow = oauth.start_flow("google")

        def fake_exchange(provider, code, redirect_uri, verifier, scopes=None):
            self.assertEqual(code, "auth-code-1")
            self.assertEqual(verifier, oauth._flows[flow["state"]].verifier)
            return {"access_token": "at-1", "refresh_token": "rt-1", "expires_in": 3600, "scope": "openid email"}

        with mock.patch.object(oauth, "exchange_code", side_effect=fake_exchange), mock.patch.object(
            oauth, "fetch_identity", return_value={"email": "a@example.com", "name": "A", "sub": "s1"}
        ):
            url = flow["redirect_uri"] + "?code=auth-code-1&state=" + flow["state"]
            result_box = {}

            def waiter():
                result_box["r"] = oauth.wait_for_flow(flow["state"], timeout=10)

            t = threading.Thread(target=waiter)
            t.start()
            time.sleep(0.3)
            with urllib.request.urlopen(url, timeout=5) as r:
                self.assertEqual(r.status, 200)
            t.join(timeout=10)
            self.assertIn("r", result_box)
            self.assertEqual(result_box["r"]["account"]["email"], "a@example.com")

        stored = oauth.load_tokens()
        self.assertEqual(stored["google"]["access_token"], "at-1")
        self.assertEqual(stored["google"]["refresh_token"], "rt-1")
        st = oauth.status("google")
        self.assertTrue(st["connected"])
        self.assertFalse(st["expired"])
        self.assertEqual(st["account"]["email"], "a@example.com")

    def test_state_mismatch_is_rejected(self):
        self._register_google()
        flow = oauth.start_flow("google")
        with mock.patch.object(oauth, "exchange_code") as ex:
            def waiter():
                try:
                    oauth.wait_for_flow(flow["state"], timeout=5)
                except oauth.OAuthError:
                    pass

            t = threading.Thread(target=waiter)
            t.start()
            time.sleep(0.3)
            try:
                urllib.request.urlopen(flow["redirect_uri"] + "?code=c&state=wrong", timeout=5)
            except urllib.error.HTTPError as exc:
                self.assertEqual(exc.code, 400)
            t.join(timeout=5)
            ex.assert_not_called()
        self.assertFalse(oauth.status("google")["connected"])
        self.assertEqual(oauth.flow_status(flow["state"])["state"], "error")

    def test_provider_error_is_reported(self):
        self._register_google()
        flow = oauth.start_flow("google")
        with mock.patch.object(oauth, "exchange_code") as ex:

            def waiter():
                try:
                    oauth.wait_for_flow(flow["state"], timeout=5)
                except oauth.OAuthError:
                    pass

            t = threading.Thread(target=waiter)
            t.start()
            time.sleep(0.3)
            try:
                urllib.request.urlopen(flow["redirect_uri"] + "?error=access_denied&state=" + flow["state"], timeout=5)
            except urllib.error.HTTPError as exc:
                self.assertEqual(exc.code, 400)
            t.join(timeout=5)
            ex.assert_not_called()
        self.assertIn("access_denied", oauth.flow_status(flow["state"])["error"])


class TokenStoreTests(OAuthBase):
    def test_roundtrip_and_no_plaintext_leak_in_status(self):
        oauth.save_tokens({"google": {"access_token": "SECRET-AT", "refresh_token": "SECRET-RT", "expires_at": time.time() + 3600}})
        self.assertEqual(oauth.load_tokens()["google"]["access_token"], "SECRET-AT")
        st = oauth.status("google")
        self.assertNotIn("SECRET", json.dumps(st))

    def test_disconnect_removes_only_provider(self):
        oauth.save_tokens({"google": {"access_token": "x"}, "microsoft": {"access_token": "y"}})
        oauth.disconnect("google")
        data = oauth.load_tokens()
        self.assertNotIn("google", data)
        self.assertIn("microsoft", data)

    def test_ensure_access_token_refreshes_when_expiring(self):
        oauth.save_tokens(
            {
                "google_client_id": "cid",
                "google": {"access_token": "old", "refresh_token": "rt", "expires_at": time.time() - 5},
            }
        )
        with mock.patch.object(oauth, "refresh", return_value={"access_token": "new", "refresh_token": "rt", "expires_at": time.time() + 3600}) as rf:
            self.assertEqual(oauth.ensure_access_token("google"), "new")
            rf.assert_called_once_with("google")

    def test_ensure_access_token_without_refresh_returns_none(self):
        oauth.save_tokens({"google": {"access_token": "old", "expires_at": time.time() - 5}})
        self.assertIsNone(oauth.ensure_access_token("google"))

    def test_ensure_access_token_returns_valid_token(self):
        oauth.save_tokens({"google": {"access_token": "good", "expires_at": time.time() + 3600}})
        self.assertEqual(oauth.ensure_access_token("google"), "good")


if __name__ == "__main__":
    unittest.main()
