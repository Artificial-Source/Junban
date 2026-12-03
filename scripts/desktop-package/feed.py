"""Private, deterministic feed for installed updater tests; never a public server."""
from __future__ import annotations

import contextlib
import dataclasses
import http.server
import json
import shutil
import socket
import threading
from pathlib import Path


@dataclasses.dataclass(frozen=True)
class Offer:
    version: str
    artifact: Path
    signature: str
    fault: str = "none"
    artifact_ready: threading.Event | None = None


class Feed(http.server.ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), Handler)
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.endpoint = self.origin + "/update"
        self.state = Offer("0.0.0", Path(), "", "no_update")
        self._hits = []
        self._lock = threading.Lock()

    def set(self, state):
        with self._lock:
            self.state = state
            self._hits.clear()

    def take(self, path):
        with self._lock:
            self._hits.append(path)
            return self.state

    def hits(self):
        with self._lock:
            return list(self._hits)

    @contextlib.contextmanager
    def running(self):
        server = threading.Thread(target=self.serve_forever, daemon=True)
        server.start()
        try:
            yield self
        finally:
            self.shutdown()
            self.server_close()
            server.join()


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_):
        return

    def body(self, code, data=b"", content_type="application/json", location=None):
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        if location:
            self.send_header("Location", location)
        self.end_headers()
        if data:
            self.wfile.write(data)

    def do_GET(self):
        state = self.server.take(self.path)
        origin = self.server.origin
        if self.path == "/update":
            if state.fault == "no_update":
                self.body(204)
                return
            if state.fault == "feed_unavailable":
                self.body(503)
                return
            if state.fault == "feed_redirect":
                self.body(302, location=origin + "/unexpected")
                return
            base = origin.replace("127.0.0.1", "127.0.0.2") if state.fault == "different_origin" else origin
            if state.fault == "hostname_artifact":
                base = origin.replace("127.0.0.1", "localhost")
            release = {"version": state.version, "notes": "Junban ephemeral CI update",
                       "signature": state.signature, "url": base + "/artifact"}
            self.body(200, json.dumps(release).encode())
        elif self.path == "/artifact":
            if state.artifact_ready is not None and not state.artifact_ready.wait(timeout=30):
                self.body(503)
                return
            if state.fault == "artifact_redirect":
                self.body(307, location=origin + "/unexpected")
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(state.artifact.stat().st_size))
            self.end_headers()
            try:
                with state.artifact.open("rb") as source:
                    if state.fault == "interrupted":
                        self.wfile.write(source.read(16 * 1024))
                        self.wfile.flush()
                        self.connection.shutdown(socket.SHUT_WR)
                    elif state.fault == "bad_signature":
                        first = source.read(1)
                        self.wfile.write(bytes([first[0] ^ 1]))
                        shutil.copyfileobj(source, self.wfile)
                    else:
                        shutil.copyfileobj(source, self.wfile)
            except (BrokenPipeError, ConnectionResetError):
                # Expected if the updater cancels an interrupted or rejected transfer.
                return
        else:
            self.body(404)
