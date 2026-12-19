"""First-party article totals. One serial writer behind the local reverse proxy."""
import datetime
import hmac
import ipaddress
import json
import os
import re
import secrets
import socketserver
import sqlite3
import time
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from zoneinfo import ZoneInfo

HK = ZoneInfo("Asia/Hong_Kong")
SLUG = re.compile(r"[a-z0-9-]{1,64}")
RESERVED = {"about", "archive", "media", "admin"}
AUTOMATED = re.compile(r"bot|spider|crawler|preview|headless|lighthouse|slurp|curl/|wget/|python-", re.I)
BROWSERS = (
    ("edge", r"Edg(?:e|A|iOS)?/(\d{1,3})"),
    ("opera", r"(?:OPR|Opera)/(\d{1,3})"),
    ("samsung", r"SamsungBrowser/(\d{1,3})"),
    ("firefox", r"(?:Firefox|FxiOS)/(\d{1,3})"),
    ("chromium", r"(?:Chrome|CriOS|Chromium)/(\d{1,3})"),
    ("safari", r"Version/(\d{1,3}).*Safari/"),
)
SYSTEMS = (("ios", "iphone|ipad|ipod"), ("android", "android"),
           ("windows", "windows"), ("chromeos", "cros"),
           ("mac", "macintosh|mac os x"), ("linux", "linux"))


def today():
    return datetime.datetime.now(HK).date().isoformat()


def published(root):
    # Resolve the atomic symlink once per request. Never read article sources.
    directory = root.resolve(strict=True)
    return {p.name for p in directory.iterdir()
            if SLUG.fullmatch(p.name) and p.name not in RESERVED
            and not p.is_symlink() and (p / "index.html").is_file()}


def visitor(headers):
    def one(key):
        values = headers.get_all(key, [])
        return values[0] if len(values) == 1 else ""

    if one("Sec-Fetch-Site") != "same-origin":
        return None
    if any(k in headers for k in ("Purpose", "Sec-Purpose", "X-Moz")):
        return None
    ua = one("User-Agent")
    if not ua or len(ua) > 512 or AUTOMATED.search(ua):
        return None
    address = one("CF-Connecting-IP")
    if "%" in address:
        return None
    try:
        ip = ipaddress.ip_address(address)
    except ValueError:
        return None
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    browser = "other"
    for name, pattern in BROWSERS:
        match = re.search(pattern, ua, re.I)
        if match:
            browser = name + match[1]
            break
    system = next((name for name, pattern in SYSTEMS if re.search(pattern, ua, re.I)), "other")
    return ip.packed, (browser + "/" + system).encode("ascii")


class Counter:
    def __init__(self, path, clock=today):
        self.clock = clock
        self.db = sqlite3.connect(path, timeout=2)
        self.db.executescript("""
            PRAGMA journal_mode=DELETE;
            PRAGMA secure_delete=ON;
            PRAGMA synchronous=FULL;
            PRAGMA temp_store=MEMORY;
            CREATE TABLE IF NOT EXISTS epoch(id INTEGER PRIMARY KEY CHECK(id=1),
                                             day TEXT NOT NULL, secret BLOB NOT NULL);
            CREATE TABLE IF NOT EXISTS seen(token BLOB PRIMARY KEY) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS totals(slug TEXT PRIMARY KEY, n INTEGER NOT NULL);
        """)
        self.day = None
        self.rotate()

    def rotate(self):
        day = self.clock()
        if self.day == day:
            return
        row = self.db.execute("SELECT day,secret FROM epoch WHERE id=1").fetchone()
        if row and row[0] == day:
            secret = row[1]
        else:
            secret = secrets.token_bytes(32)
            with self.db:
                self.db.execute("DELETE FROM seen")
                self.db.execute("REPLACE INTO epoch VALUES(1,?,?)", (day, secret))
        self.day, self.secret = day, secret
        self.window, self.buckets = None, {}

    def record(self, slug, identity):
        self.rotate()
        address, family = identity
        window = int(time.monotonic() // 60)
        if window != self.window:
            self.window, self.buckets = window, {}
        key = hmac.digest(self.secret, b"limit\0" + address, "sha256")
        attempts = self.buckets.get(key, 0)
        if attempts >= 60 or (not attempts and len(self.buckets) >= 32768):
            return
        self.buckets[key] = attempts + 1
        message = b"article\0" + slug.encode("ascii") + b"\0" + address.hex().encode("ascii") + b"\0" + family
        token = hmac.digest(self.secret, message, "sha256")
        with self.db:
            if self.db.execute("INSERT OR IGNORE INTO seen VALUES(?)", (token,)).rowcount:
                self.db.execute("""INSERT INTO totals VALUES(?,1)
                    ON CONFLICT(slug) DO UPDATE SET n=n+1""", (slug,))

    def totals(self, slugs):
        values = dict(self.db.execute("SELECT slug,n FROM totals"))
        return {slug: values.get(slug, 0) for slug in sorted(slugs)}


class Handler(BaseHTTPRequestHandler):
    timeout = 2
    # Close each connection. No request data, address, header or traceback logs.
    def log_message(self, *args):
        pass

    def respond(self, status, data=None):
        body = json.dumps(data or {}, separators=(",", ":")).encode("ascii")
        self.send_response_only(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("CDN-Cache-Control", "no-store")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error(self, code, *args, **kwargs):
        self.respond(code)

    def do_GET(self):
        if self.path != "/blog/reads":
            return self.respond(404)
        if self.headers.get("Content-Length", "0") != "0" or "Transfer-Encoding" in self.headers:
            return self.respond(400)
        counter = self.server.counter
        try:
            slugs = published(self.server.root)
            requested = self.headers.get_all("X-Naiwa-Article", [])
            if requested and self.command == "GET":
                if len(requested) != 1 or requested[0] not in slugs:
                    return self.respond(404)
                identity = visitor(self.headers)
                if identity:
                    counter.record(requested[0], identity)
            data = counter.totals(slugs)
        except (sqlite3.Error, OSError, RuntimeError):
            return self.respond(503)
        self.respond(200, data)

    do_HEAD = do_GET


class Server(socketserver.UnixStreamServer):
    request_queue_size = 128

    def service_actions(self):
        self.counter.rotate()

    def handle_error(self, request, client_address):
        pass


if __name__ == "__main__":
    os.umask(0o077)
    socket = Path(os.environ["RUNTIME_DIRECTORY"]) / "reads.sock"
    socket.unlink(missing_ok=True)
    with Server(str(socket), Handler) as server:
        server.root = Path(os.environ["BLOG_PUBLIC"])
        server.counter = Counter(Path(os.environ["STATE_DIRECTORY"]) / "reads.sqlite3")
        socket.chmod(0o660)
        server.serve_forever(poll_interval=0.5)
