"""Dashboard server tests: token guard, routes, job lifecycle (Freefall mocked)."""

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

from bolbhai import config, oauth, server


class ServerBase(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self._p1 = mock.patch.object(oauth, "TOKENS_PATH", Path(self.tmp.name) / "tokens.json")
        self._p2 = mock.patch.object(config, "TOKEN_FILE", Path(self.tmp.name) / "tokens.json")
        self._p1.start()
        self._p2.start()
        self.srv = server.make_server(0)
        self.port = self.srv.server_address[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.thread = threading.Thread(target=self.srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        self.token = self.srv.app.token

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self._p1.stop()
        self._p2.stop()
        self.tmp.cleanup()

    def get(self, path):
        try:
            with urllib.request.urlopen(self.base + path, timeout=10) as r:
                return r.status, r.read().decode("utf-8")
        except urllib.error.HTTPError as exc:
            return exc.code, exc.read().decode("utf-8")

    def post(self, path, body=None, token=True, headers=None):
        data = json.dumps(body or {}).encode("utf-8")
        h = {"Content-Type": "application/json"}
        if token:
            h["X-Bolbhai-Token"] = self.token
        h.update(headers or {})
        req = urllib.request.Request(self.base + path, data=data, headers=h, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            return exc.code, json.loads(exc.read().decode("utf-8"))


class RouteTests(ServerBase):
    def test_index_embeds_token_and_hides_nothing_else(self):
        code, body = self.get("/")
        self.assertEqual(code, 200)
        self.assertIn(self.token, body)
        self.assertNotIn("__BOLBHAI_TOKEN__", body)

    def test_unknown_route_is_404_json(self):
        code, body = self.get("/api/nope")
        self.assertEqual(code, 404)
        self.assertIn("error", json.loads(body))

    def test_skills_endpoint(self):
        code, body = self.get("/api/skills")
        self.assertEqual(code, 200)
        data = json.loads(body)
        self.assertIn("reverse-engineer-anything", [s["name"] for s in data["skills"]])

    def test_providers_endpoint(self):
        code, body = self.get("/api/providers")
        data = json.loads(body)
        self.assertEqual(data["providers"][0]["id"], "demo")
        self.assertTrue(data["default_live"])

    def test_footer(self):
        code, body = self.get("/api/footer")
        self.assertEqual(code, 200)
        self.assertIn("BolBhai", json.loads(body)["text"])


class GuardTests(ServerBase):
    def test_post_without_token_is_403(self):
        code, body = self.post("/api/oauth/google/start", token=False)
        self.assertEqual(code, 403)

    def test_post_with_wrong_token_is_403(self):
        code, _ = self.post("/api/oauth/google/start", token=False, headers={"X-Bolbhai-Token": "nope"})
        self.assertEqual(code, 403)

    def test_cross_origin_post_is_403(self):
        code, _ = self.post("/api/oauth/google/start", headers={"Origin": "https://evil.example"})
        self.assertEqual(code, 403)

    def test_same_origin_post_is_allowed(self):
        code, body = self.post("/api/oauth/google/start", headers={"Origin": f"http://127.0.0.1:{self.port}"})
        # no client id stored in this temp token file -> clean 400 not_registered
        self.assertEqual(code, 400)
        self.assertEqual(body.get("code"), "not_registered")


class JobTests(ServerBase):
    def test_live_requires_typed_confirmation(self):
        code, body = self.post("/api/run", {"mode": "live", "text": "open notepad", "provider": "gemini:x", "confirm": "yes"})
        self.assertEqual(code, 403)

    def test_empty_text_rejected(self):
        code, body = self.post("/api/run", {"mode": "dry", "text": "  "})
        self.assertEqual(code, 400)

    def test_dry_job_runs_and_streams(self):
        def fake_stream(argv, on_line, stop_event=None, env=None, cwd=None):
            on_line("line one")
            on_line("line two")
            return server.freefall.StreamResult(exit_code=0, lines=["line one", "line two"])

        with mock.patch.object(server.freefall, "stream", side_effect=fake_stream):
            code, job = self.post("/api/run", {"mode": "dry", "text": "scroll down"})
            self.assertEqual(code, 200)
            jid = job["id"]
            deadline = time.time() + 5
            while time.time() < deadline:
                _, raw = self.get("/api/jobs/" + jid)
                cur = json.loads(raw)
                if cur["status"] != "running":
                    break
                time.sleep(0.05)
            self.assertEqual(cur["status"], "done")
            self.assertEqual(cur["exit_code"], 0)
            self.assertEqual(cur["lines"], ["line one", "line two"])

    def test_second_job_rejected_while_running(self):
        release = threading.Event()

        def slow_stream(argv, on_line, stop_event=None, env=None, cwd=None):
            on_line("started")
            release.wait(5)
            return server.freefall.StreamResult(exit_code=0)

        with mock.patch.object(server.freefall, "stream", side_effect=slow_stream):
            code, job = self.post("/api/run", {"mode": "dry", "text": "scroll down"})
            self.assertEqual(code, 200)
            code2, body2 = self.post("/api/run", {"mode": "dry", "text": "scroll again"})
            self.assertEqual(code2, 409)
            release.set()
            deadline = time.time() + 5
            while time.time() < deadline:
                _, raw = self.get("/api/jobs/" + job["id"])
                if json.loads(raw)["status"] != "running":
                    break
                time.sleep(0.05)


if __name__ == "__main__":
    unittest.main()
