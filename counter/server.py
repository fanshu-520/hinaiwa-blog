"""First-party article and visit totals. One serial writer behind the local reverse proxy."""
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
from collections import OrderedDict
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


def snapshot(path):
    """Local absolute counts, never added to the article ledger."""
    if not path.exists():
        return {}, set(), None
    data = json.loads(path.read_text(encoding="utf-8"))
    stamp = datetime.date.fromisoformat(data["date"]).isoformat()
    plays = data["plays"]
    rounded = set(data.get("rounded", []))
    if not isinstance(plays, dict) or not rounded.issubset(plays) or any(
        not SLUG.fullmatch(k) or k in RESERVED or type(n) is not int or not 0 <= n <= 10**12
        for k, n in plays.items()
    ) or sum(plays.values()) > 10**14:
        raise ValueError("Invalid play counts")
    return plays, rounded, stamp


class Counter:
    def __init__(self, path, clock=today, media=None):
        self.plays, self.rounded, self.as_of = media or ({}, set(), None)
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
            CREATE TABLE IF NOT EXISTS site_seen(token BLOB PRIMARY KEY) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS site(id INTEGER PRIMARY KEY CHECK(id=1),
                measured INTEGER NOT NULL, start TEXT NOT NULL,
                initial_reads INTEGER NOT NULL, initial_plays INTEGER NOT NULL);
        """)
        self.day = None
        self.rotate()

    def begin(self, slugs):
        # Freeze once before accepting traffic. Restarts and edits never rebase.
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO site VALUES(1,0,?,?,?)", (
                self.clock(), sum(self.totals(slugs).values()),
                sum(self.plays.get(s, 0) for s in slugs)))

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
                self.db.execute("DELETE FROM site_seen")
                self.db.execute("REPLACE INTO epoch VALUES(1,?,?)", (day, secret))
        self.day, self.secret = day, secret
        self.window, self.buckets = None, {}

        self.active = OrderedDict()
        self.unique = self.db.execute("SELECT COUNT(*) FROM site_seen").fetchone()[0]

    def allowed(self, address, scope):
        window = int(time.monotonic() // 60)
        if window != self.window:
            self.window, self.buckets = window, {}
        key = hmac.digest(self.secret, b"limit\0" + scope + address, "sha256")
        attempts = self.buckets.get(key, 0)
        if attempts >= 60 or (not attempts and len(self.buckets) >= 32768):
            return
        self.buckets[key] = attempts + 1
        return True

    def expire(self):
        cutoff = time.monotonic() - 120
        while self.active and next(iter(self.active.values())) <= cutoff:
            self.active.popitem(last=False)

    def visit(self, identity):
        self.rotate()
        address, family = identity
        if not self.allowed(address, b"site"):
            return
        # Presence keeps the browser-level identity used by the old daily counter.
        message = b"site\0" + address.hex().encode("ascii") + b"\0" + family
        presence = hmac.digest(self.secret, message, "sha256")
        self.expire()
        if presence not in self.active:
            # Only the canonical IP participates in daily and cumulative visits.
            token = hmac.digest(self.secret, b"daily-ip\0" + address, "sha256")
            with self.db:
                # Adopt an existing same-day visit on upgrade without counting it twice.
                self.db.execute("UPDATE OR IGNORE site_seen SET token=? WHERE token=?", (token, presence))
                fresh = self.db.execute("INSERT OR IGNORE INTO site_seen VALUES(?)", (token,)).rowcount
                if fresh and not self.db.execute("UPDATE site SET measured=measured+1 WHERE id=1").rowcount:
                    raise RuntimeError("Site counter not initialized")
            self.unique += fresh
        self.active[presence] = time.monotonic()
        self.active.move_to_end(presence)

    def stats(self):
        self.rotate()
        self.expire()
        measured, start, reads, plays = self.db.execute(
            "SELECT measured,start,initial_reads,initial_plays FROM site WHERE id=1").fetchone()
        # Only off-site plays are estimated. Keep every historical article read.
        estimate = reads + (plays + 1) // 2
        return dict(online=len(self.active), today=self.unique, measured=measured, start=start,
                    initialReads=reads, initialPlays=plays, estimate=estimate, total=estimate + measured)

    def record(self, slug, identity):
        self.rotate()
        address, family = identity
        if not self.allowed(address, b"article"):
            return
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
        self.send_header("Vary", "X-Naiwa-Stats, X-Naiwa-Article")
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
            modes = self.headers.get_all("X-Naiwa-Stats", [])
            requested = self.headers.get_all("X-Naiwa-Article", [])
            if modes and (len(modes) != 1 or modes[0] not in {"summary", "visit", "pulse", "status"}):
                return self.respond(400)
            mode = modes[0] if modes else ""
            if requested and mode and mode != "visit":
                return self.respond(400)
            writing = self.command == "GET"
            brief = mode in {"pulse", "status"}
            slugs = set() if brief else published(self.server.root)
            if requested and writing and (len(requested) != 1 or requested[0] not in slugs):
                return self.respond(404)
            if writing and (requested or mode in {"visit", "pulse"}):
                identity = visitor(self.headers)
                if identity:
                    if mode:
                        counter.visit(identity)
                    if requested:
                        counter.record(requested[0], identity)
            if brief:
                data = counter.stats()
            else:
                data = counter.totals(slugs)
                if mode:
                    data = dict(reads=data, plays={k: counter.plays[k] for k in slugs & counter.plays.keys()},
                                rounded=sorted(slugs & counter.rounded), asOf=counter.as_of, site=counter.stats())
        except (sqlite3.Error, OSError, RuntimeError):
            return self.respond(503)
        self.respond(200, data)

    do_HEAD = do_GET


class Server(socketserver.UnixStreamServer):
    request_queue_size = 128

    def service_actions(self):
        self.counter.rotate()
        self.counter.expire()

    def handle_error(self, request, client_address):
        pass


if __name__ == "__main__":
    os.umask(0o077)
    socket = Path(os.environ["RUNTIME_DIRECTORY"]) / "reads.sock"
    socket.unlink(missing_ok=True)
    with Server(str(socket), Handler) as server:
        server.root = Path(os.environ["BLOG_PUBLIC"])
        server.counter = Counter(Path(os.environ["STATE_DIRECTORY"]) / "reads.sqlite3",
                                 media=snapshot(Path(__file__).with_name("plays.json")))
        server.counter.begin(published(server.root))
        socket.chmod(0o660)
        server.serve_forever(poll_interval=0.5)
