#!/usr/bin/env python3
"""Synthetic-only tests; no private conversations, reports or keys in fixtures."""
import contextlib
import importlib.util
import io
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1] / "docs/information-flow"


def module(name, filename):
    spec = importlib.util.spec_from_file_location(name, ROOT / filename)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


builder = module("review_builder", "build-review.py")
server_module = module("review_server", "serve.py")


class ReviewTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def fixture(self):
        r = {"time": "2026-01-01T00:00:00Z", "session": "one", "event": "model-payload",
             "traceId": 1, "state": "request", "interactionId": 5,
             "requestBody": {"truncated": True, "body": {"messages": [
                 {"role": "user", "content": "</pre><script>not executed</script>"},
                 {"role": "user", "content": [{"type": "image_url", "omitted": True}]}]}}}
        response = {**r, "state": "completed", "responseBody": {"body": {"content": "synthetic"}}}
        response.pop("requestBody")
        self.rows = [r, response,
                     {**response, "session": "two", "responseBody": {"body": {"content": "WRONG SESSION"}}},
                     {"time": r["time"], "session": "one", "event": "effect", "interactionId": 6},
                     {"time": r["time"], "session": "one", "event": "effect", "interactionId": 5}]
        report = self.root / "report.json"
        report.write_text(json.dumps({"records": self.rows, "frames": []}))
        source = {"id": "first", "path": str(report), "provenance": {"commit": "fixture"}}
        return {"description": "synthetic", "boundary": "synthetic", "reports": [source],
                "cases": [{"id": "one", "title": "fixture", "summary": "fixture",
                           "facts": [], "hypotheses": [], "gaps": [], "session": "one",
                           "traceIds": [1], "interactionIds": [5]}]}

    def test_exact_pairing_and_unmodified_snapshots(self):
        m = self.fixture()
        m["reports"].append({**m["reports"][0], "id": "second"})
        data = builder.build(m)
        c = data["cases"][0]
        self.assertEqual(len(c["requests"]), 1)
        self.assertEqual(c["requests"][0]["request"], self.rows[0])
        self.assertEqual(c["requests"][0]["responses"], [self.rows[1]])
        self.assertEqual(c["requests"][0]["sources"], ["first", "second"])
        self.assertEqual(len(c["events"]), 1)
        self.assertEqual(c["events"][0]["record"]["interactionId"], 5)

    def test_no_response_invention(self):
        m = self.fixture()
        Path(m["reports"][0]["path"]).write_text(json.dumps({"records": [self.rows[0]]}))
        self.assertEqual(builder.build(m)["cases"][0]["requests"][0]["responses"], [])

    def test_bottleneck_annotations_are_separate_from_original_records(self):
        m = self.fixture()
        notes = [{"title": "synthetic timing annotation",
                  "start": {"session": "one", "traceId": 1},
                  "end": {"session": "one", "recordSequence": 42},
                  "change": "Code-only expectation, not a measured speedup"}]
        m["cases"][0]["bottlenecks"] = notes
        c = builder.build(m)["cases"][0]
        self.assertEqual(c["bottlenecks"], notes)
        self.assertEqual(c["requests"][0]["request"], self.rows[0])
        self.assertNotIn("change", c["requests"][0]["request"])

    def test_event_only_case_never_invents_model_requests(self):
        m = self.fixture()
        m["cases"][0].update(traceIds=[], eventOnly=True,
                             streams=[{"title": "gate", "conclusion": "synthetic annotation"}])
        c = builder.build(m)["cases"][0]
        self.assertEqual(c["requests"], [])
        self.assertEqual(len(c["events"]), 1)
        self.assertEqual(c["streams"][0]["title"], "gate")
        m["cases"][0]["eventOnly"] = False
        with self.assertRaises(ValueError): builder.build(m)

    def test_missing_or_conflicting_request_fails(self):
        m = self.fixture()
        m["cases"][0]["traceIds"] = [2]
        with self.assertRaises(ValueError): builder.build(m)
        m["cases"][0]["traceIds"] = [1]
        self.rows.append({**self.rows[0], "interactionId": 99})
        Path(m["reports"][0]["path"]).write_text(json.dumps({"records": self.rows}))
        with self.assertRaises(ValueError): builder.build(m)

    def test_private_file_permissions(self):
        path = self.root / "private.json"
        path.write_text("{}")
        path.chmod(0o644)
        with self.assertRaises(ValueError): server_module.private_file(path)
        path.chmod(0o600)
        self.assertEqual(server_module.private_file(path), path.resolve())
        with self.assertRaises(ValueError): server_module.private_file(ROOT / "review.html")

    def test_server_capability_headers_and_traversal(self):
        log = io.StringIO()
        srv = ThreadingHTTPServer(("127.0.0.1", 0), server_module.Handler)
        srv.review_token = "a" * 64  # Deliberately synthetic test capability.
        srv.review_data = b'{"privateFixture":true}'
        thread = threading.Thread(target=srv.serve_forever)
        thread.start()
        base = f"http://127.0.0.1:{srv.server_port}"
        def get(path, method="GET"):
            try:
                with urllib.request.urlopen(urllib.request.Request(base + path, method=method)) as r:
                    return r.status, dict(r.headers), r.read()
            except urllib.error.HTTPError as r:
                return r.code, dict(r.headers), r.read()
        try:
            with contextlib.redirect_stderr(log):
                for path in ["/review/", "/review/data.json", "/review/" + "b" * 64 + "/data.json",
                             "/review/" + srv.review_token + "/../data.json",
                             "/review/" + srv.review_token + "/%2e%2e/data.json",
                             "/review/" + srv.review_token + "/unknown", "/review.json", "/review.js"]:
                    self.assertEqual(get(path)[0], 404)
                url = "/review/" + srv.review_token + "/"
                short_url = "/r/" + server_module.short_capability(srv.review_token) + "/"
                self.assertEqual(len(server_module.short_capability(srv.review_token)), 22)
                self.assertEqual(get(short_url)[0], 200)
                self.assertEqual(get(short_url + "data.json")[2], srv.review_data)
                self.assertEqual(get("/r/wrong/data.json")[0], 404)
                self.assertEqual(get("/r/" + srv.review_token + "/")[0], 404)
                self.assertEqual(get(short_url + "%2e%2e/data.json")[0], 404)
                for name in ["", "review.js", "review-streams.js", "review-video.js", "review.css",
                             "review-comparison.js", "review-comparison.css", "review-architecture.js",
                             "review-architecture.css", "joyvl-figure2.png", "data.json"]:
                    status, headers, body = get(url + name)
                    self.assertEqual(status, 200)
                    self.assertEqual(headers["Cache-Control"], "no-store")
                    self.assertEqual(headers["Referrer-Policy"], "no-referrer")
                    self.assertIn("connect-src 'self'", headers["Content-Security-Policy"])
                    self.assertIn("img-src 'self' data:", headers["Content-Security-Policy"])
                    if name == "joyvl-figure2.png":
                        self.assertEqual(headers["Content-Type"], "image/png")
                        self.assertTrue(body.startswith(b"\x89PNG\r\n\x1a\n"))
                    self.assertEqual(get("/" + name)[0], 404 if name else 200)
                self.assertEqual(get(url + "data.json", "HEAD")[2], b"")
                public = get("/")
                self.assertNotIn(srv.review_token.encode(), public[2])
                self.assertNotIn(b"privateFixture", public[2])
                self.assertNotIn(b'id="real-review-link"', public[2])
                self.assertIn("connect-src 'none'", public[1]["Content-Security-Policy"])
                self.assertIn("img-src data:", public[1]["Content-Security-Policy"])
                srv.review_entry = True
                portal = get("/")
                self.assertIn(b'id="real-review-link" href="./review/"', portal[2])
                self.assertNotIn(srv.review_token.encode(), portal[2])
                for name in ["", "review.js", "review.css", "review-comparison.js",
                             "review-comparison.css", "joyvl-figure2.png", "data.json"]:
                    self.assertEqual(get("/review/" + name)[0], 200)
                self.assertEqual(get("/review/data.json")[2], srv.review_data)
                # urllib follows /review -> review/, preserving proxy prefixes
                # in a browser; the no-slash route is no longer a 404.
                self.assertEqual(get("/review")[0], 200)
                srv.mount_path = "/anydive-flow"
                mounted = get("/")[2]
                self.assertIn(b'href="/anydive-flow/review/"', mounted)
                for asset in [b"style.css", b"flow.js", b"case-player.js"]:
                    self.assertIn(b'"/anydive-flow/' + asset + b'"', mounted)
                    self.assertNotIn(b'"./' + asset + b'"', mounted)
                srv.mount_path = ""
                self.assertEqual(get("/review/%2e%2e/data.json")[0], 404)
                srv.review_entry = False
                self.assertEqual(get("/review/")[0], 404)
                self.assertEqual(get("/review/data.json")[0], 404)
                for name in ["review-comparison.js", "review-comparison.css", "joyvl-figure2.png"]:
                    self.assertEqual(get("/review/" + name)[0], 404)
                srv.review_token = ""
                self.assertEqual(get(url)[0], 404)
                self.assertEqual(get(short_url)[0], 404)
            self.assertNotIn("a" * 64, log.getvalue())
        finally:
            srv.shutdown(); srv.server_close(); thread.join()


if __name__ == "__main__":
    unittest.main()
