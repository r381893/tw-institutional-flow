#!/usr/bin/env python3
"""
Local Web Server for TWSE/TPEx Institutional Capital Flow Bubble Chart.

Serves `public/` static files and provides:
  - GET  /api/status  -> server health & latest data timestamp
  - POST /api/refresh -> runs `scripts/update_data.py` to pull latest market close data
"""

from __future__ import annotations

import argparse
import functools
import http.server
import json
import subprocess
import sys
import threading
import urllib.parse
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE_DIR / "scripts"))
import stock_detail_service  # noqa: E402
PUBLIC_DIR = BASE_DIR / "public"
UPDATE_SCRIPT = BASE_DIR / "scripts" / "update_data.py"
FLOW_JSON = PUBLIC_DIR / "data" / "market_flow.json"

_update_lock = threading.Lock()


class AppRequestHandler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PUBLIC_DIR), **kwargs)

    def end_headers(self) -> None:
        if self.path.startswith("/data/") or self.path.startswith("/api/"):
            self.send_header("Cache-Control", "no-store, max-age=0")
        super().end_headers()

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urllib.parse.urlparse(self.path)
        clean_path = parsed.path
        if clean_path == "/api/status":
            meta = {}
            if FLOW_JSON.exists():
                try:
                    raw = json.loads(FLOW_JSON.read_text(encoding="utf-8"))
                    meta = raw.get("meta", {})
                except Exception:
                    pass
            self._send_json(
                200,
                {
                    "ok": True,
                    "updating": _update_lock.locked(),
                    "meta": meta,
                },
            )
            return

        if clean_path.startswith("/api/stock/"):
            code = clean_path.split("/api/stock/", 1)[1].strip("/")
            if not code or not code.isalnum():
                self._send_json(400, {"ok": False, "error": "無效的股票代號"})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            force = qs.get("refresh", ["0"])[0] == "1"
            try:
                data = stock_detail_service.get_stock_detail(code, force_refresh=force)
                self._send_json(200, data)
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            return

        super().do_GET()

    def do_POST(self) -> None:
        if self.path.split("?")[0] == "/api/refresh":
            if not _update_lock.acquire(blocking=False):
                self._send_json(409, {"ok": False, "error": "目前已有更新任務執行中，請稍候"})
                return
            try:
                proc = subprocess.run(
                    [sys.executable, str(UPDATE_SCRIPT)],
                    cwd=str(BASE_DIR),
                    capture_output=True,
                    text=True,
                    timeout=300,
                )
                if proc.returncode == 0:
                    self._send_json(200, {"ok": True, "output": proc.stdout[-1000:]})
                else:
                    self._send_json(
                        500,
                        {"ok": False, "error": (proc.stderr or proc.stdout)[-800:]},
                    )
            except Exception as exc:
                self._send_json(500, {"ok": False, "error": str(exc)})
            finally:
                _update_lock.release()
            return
        self._send_json(404, {"ok": False, "error": "Not found"})


def main() -> None:
    parser = argparse.ArgumentParser(description="Start TW Institutional Flow local web server.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    args = parser.parse_args()

    server = http.server.ThreadingHTTPServer((args.host, args.port), AppRequestHandler)
    print(f"Serving TW Institutional Flow Bubble Chart at http://{args.host}:{args.port}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
        server.server_close()


if __name__ == "__main__":
    main()
