#!/usr/bin/env python3
"""Serve only this read-only illustration, on loopback, with no dependencies.

The existing 8921 subapp proxy can mount this server without a dashboard
restart. This is not the 8921 dashboard backend and cannot access its APIs.
"""

import argparse
import base64
import hmac
import re
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
FILES = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/flow.js": ("flow.js", "text/javascript; charset=utf-8"),
    "/case-player.js": ("case-player.js", "text/javascript; charset=utf-8"),
}
REVIEW_FILES = {
    "": ("review.html", "text/html; charset=utf-8"),
    "review.css": ("review.css", "text/css; charset=utf-8"),
    "review.js": ("review.js", "text/javascript; charset=utf-8"),
    "review-streams.js": ("review-streams.js", "text/javascript; charset=utf-8"),
    "review-video.js": ("review-video.js", "text/javascript; charset=utf-8"),
    "review-comparison.js": ("review-comparison.js", "text/javascript; charset=utf-8"),
    "review-comparison.css": ("review-comparison.css", "text/css; charset=utf-8"),
    "review-architecture.js": ("review-architecture.js", "text/javascript; charset=utf-8"),
    "review-architecture.css": ("review-architecture.css", "text/css; charset=utf-8"),
    "joyvl-figure2.png": ("joyvl-figure2.png", "image/png"),
}


def short_capability(token):
    """128-bit, URL-safe capability; not a guessable/public alias."""
    digest = hmac.new(bytes.fromhex(token), b"anydive-review-short-url-v1", "sha256").digest()
    return base64.urlsafe_b64encode(digest[:16]).decode().rstrip("=")


def private_file(value):
    path = Path(value).resolve(strict=True)
    if path.is_relative_to(ROOT.parents[2]):
        raise ValueError("Private review data/keys must be outside the repository")
    if not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError("Private review files must have mode 0600 or stricter")
    return path


class Handler(BaseHTTPRequestHandler):
    # A capability grants access to private conversations. Never log its URL.
    def log_request(self, code="-", size="-"):
        self.log_message("%s %s %s", self.command, code, size)

    def log_error(self, format, *args):
        self.log_message("request failed")

    def do_GET(self):
        self.serve()

    def do_HEAD(self):
        self.serve(head=True)

    def serve(self, head=False):
        parsed = urlsplit(self.path)
        path = parsed.path
        if path == "/review" and getattr(self.server, "review_entry", False):
            # Relative Location preserves an arbitrary reverse-proxy prefix.
            self.send_response(302)
            self.send_header("Location", "review/" + ("?" + parsed.query if parsed.query else ""))
            self.send_header("Cache-Control", "no-store")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        private = path.startswith(("/review/", "/r/"))
        if private:
            parts = path.split("/")
            # Opt-in local portal: access is governed by the controlled 8921
            # network/port-forward, NOT by a secret URL. Never enable publicly.
            direct = (len(parts) == 3 and parts[1] == "review"
                      and getattr(self.server, "review_entry", False)
                      and getattr(self.server, "review_data", None) is not None)
            if direct:
                resource = parts[2]
            else:
                token = getattr(self.server, "review_token", "")
                if token and parts[1] == "r":
                    token = short_capability(token)
                if (len(parts) != 4 or not token or
                        not hmac.compare_digest(parts[2].encode(), token.encode())):
                    self.send_error(404)
                    return
                resource = parts[3]
            if resource == "data.json":
                content_type = "application/json; charset=utf-8"
                body = self.server.review_data
            elif resource in REVIEW_FILES:
                filename, content_type = REVIEW_FILES[resource]
                body = (ROOT / filename).read_bytes()
            else:
                self.send_error(404)
                return
        elif path in FILES:
            filename, content_type = FILES[path]
            body = (ROOT / filename).read_bytes()
            mount = getattr(self.server, "mount_path", "")
            if filename == "index.html" and mount:
                # A proxy strips its prefix, so /anydive-flow and /anydive-flow/
                # both arrive as /. Explicit mount-relative URLs work in both.
                for asset in ("style.css", "flow.js", "case-player.js"):
                    body = body.replace(('"./' + asset + '"').encode(),
                                        ('"' + mount + '/' + asset + '"').encode())
            if filename == "index.html" and getattr(self.server, "review_entry", False):
                href = mount + "/review/" if mount else "./review/"
                body = body.replace(b"<!-- REVIEW_ENTRY -->", (
                    '<nav class="review-entry" aria-label="真实日志入口">'
                    f'<a id="real-review-link" href="{href}">真实日志复盘 →</a>'
                    '<small>真实 Case · 模型输入 / 输出 / Harness 执行记录</small></nav>'
                ).encode())
        else:
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Robots-Tag", "noindex, nofollow, noarchive")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            + ("img-src 'self' data:; " if private else "img-src data:; ")
            + "media-src 'none'; object-src 'none'; "
            "base-uri 'none'; form-action 'none'; "
            + ("connect-src 'self'" if private else "connect-src 'none'"),
        )
        self.end_headers()
        if not head:
            self.wfile.write(body)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8951)
    parser.add_argument("--mount-path", default="",
                        help="Reverse-proxy prefix, e.g. /anydive-flow; fixes entry URLs without a trailing slash")
    parser.add_argument("--review-data", help="Optional private bundle, outside Git, mode 0600")
    parser.add_argument("--review-key-file", help="Optional file containing a 64-hex capability")
    parser.add_argument("--review-entry", action="store_true",
                        help="Expose a one-click review entry to ALL users of this controlled local dashboard")
    args = parser.parse_args()
    args.mount_path = args.mount_path.rstrip("/")
    if args.mount_path and not re.fullmatch(r"(?:/[A-Za-z0-9_-]+)+", args.mount_path):
        parser.error("--mount-path must contain only safe path segments")
    if bool(args.review_data) != bool(args.review_key_file):
        parser.error("--review-data and --review-key-file must be provided together")
    if args.review_entry and not args.review_data:
        parser.error("--review-entry requires --review-data; use only on a controlled local dashboard")
    data, token = None, ""
    if args.review_data:
        data = private_file(args.review_data).read_bytes()
        token = private_file(args.review_key_file).read_text().strip()
        if not re.fullmatch(r"[a-f0-9]{64}", token):
            parser.error("Review capability must be 32 random bytes encoded as lowercase hex")
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.review_data, server.review_token = data, token
        server.review_entry = args.review_entry
        server.mount_path = args.mount_path
        print(f"AnyDive information flow: http://127.0.0.1:{args.port}/", flush=True)
        server.serve_forever()
