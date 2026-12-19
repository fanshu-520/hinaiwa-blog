"""Regression tests. All socket traffic and database files are local fixtures."""
import concurrent.futures
import datetime
import http.client
import json
import socket
import tempfile
import threading
import unittest
from pathlib import Path

from server import Counter, Handler, HK, Server


class Checks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.path = root / "reads.sqlite3"
        self.page = root / "public"
        for p in ("one", "two", "about", "archive"):
            (self.page / p).mkdir(parents=True)
            (self.page / p / "index.html").touch()
        self.day = "2026-01-01"
        self.addr = str(root / "fixture.sock")
        self.server = Server(self.addr, Handler)
        self.server.root = self.page
        self.server.counter = self.counter = Counter(self.path, lambda: self.day)
        self.addCleanup(self.counter.db.close)
        self.addCleanup(self.server.server_close)
        self.ip = "192.0.2.123"
        self.firefox = "Mozilla/5.0 (X11; Linux x86_64) Firefox/135.0"

    def start(self):
        # Create SQLite connection in the single serving thread, just as in production.
        def run():
            self.server.counter = Counter(self.path, lambda: self.day)
            try:
                self.server.serve_forever(poll_interval=0.02)
            finally:
                self.server.counter.db.close()
        thread = threading.Thread(target=run, daemon=True)
        thread.start()
        self.addCleanup(thread.join)
        self.addCleanup(self.server.shutdown)

    def call(self, slug="", method="GET", path="/blog/reads", status=200, **extra):
        headers = {"Sec-Fetch-Site": "same-origin", "User-Agent": self.firefox,
                   "CF-Connecting-IP": self.ip}
        if slug:
            headers["X-Naiwa-Article"] = slug
        headers.update(extra)
        client = http.client.HTTPConnection("localhost", timeout=4)
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
            sock.settimeout(4)
            sock.connect(self.addr)
            client.sock = sock
            client.request(method, path, headers=headers)
            res = client.getresponse()
            self.assertEqual(res.status, status)
            self.assertIn("no-store", res.headers["Cache-Control"])
            return json.loads(res.read() or "{}")

    def test_http(self):
        self.start()
        zero = {"one": 0, "two": 0}
        self.assertEqual(self.call(), zero)
        self.assertEqual(self.call("one", method="HEAD"), {})
        for headers in [{"Sec-Fetch-Site": "cross-site"}, {"Sec-Fetch-Site": ""},
                        {"Purpose": "prefetch"}, {"Sec-Purpose": "prefetch;prerender"},
                        {"User-Agent": "Googlebot"}, {"CF-Connecting-IP": "", "X-Forwarded-For": self.ip},
                        {"CF-Connecting-IP": "bad"}, {"CF-Connecting-IP": "fe80::1%2"}]:
            self.assertEqual(self.call("one", **headers), zero)
        for forbidden in ["../one", "about", "archive", "draft", "one,two"]:
            self.call(forbidden, status=404)
        self.call("one", path="/blog/reads?bad", status=404)
        self.assertEqual(self.call(), zero)
        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            results = list(pool.map(self.call, ["one"] * 32))
        self.assertTrue(all(r == {"one": 1, "two": 0} for r in results))
        self.assertEqual(self.call("two"), {"one": 1, "two": 1})
        self.assertEqual(self.call("one", **{"CF-Connecting-IP": "::ffff:" + self.ip})["one"], 1)
        self.assertEqual(self.call("one", **{"X-Forwarded-For": "192.0.2.45"})["one"], 1)
        def read(ip, agent=self.firefox):
            return self.call("one", **{"CF-Connecting-IP": ip, "User-Agent": agent})["one"]
        self.assertEqual(read("2001:db8::1"), 2)
        self.assertEqual(read("2001:0db8:0000::1"), 2)
        self.assertEqual(read(self.ip, self.firefox.replace("135.0", "135.9")), 2)
        self.assertEqual(read(self.ip, self.firefox.replace("Linux", "Android")), 3)
        self.assertEqual(read(self.ip, self.firefox.replace("Firefox", "Chrome")), 4)
        source = self.page / "one"
        outside = self.page.parent / "withdrawn"
        source.rename(outside)
        self.assertEqual(self.call(), {"two": 1})
        self.call("one", status=404)
        outside.rename(source)
        self.assertEqual(self.call("one")["one"], 4)
        data = self.path.read_bytes()
        for marker in (self.ip.encode(), b"Mozilla", b"Linux", b"firefox", b"2001:db8"):
            self.assertNotIn(marker, data)

    def test_midnight_restart_and_rollbacks(self):
        tz = datetime.timezone.utc
        for minute, day in [(959, 1), (960, 2)]:
            t = datetime.datetime(2026, 1, 1, tzinfo=tz) + datetime.timedelta(minutes=minute)
            self.assertEqual(t.astimezone(HK).day, day)
        c = self.counter
        who = (b"abcd", b"other")
        c.record("one", who)
        c.record("two", who)
        self.assertEqual(c.db.execute("SELECT COUNT(*) FROM seen").fetchone(), (2,))
        key = c.secret
        c.db.close()
        c = Counter(self.path, lambda: self.day)
        self.addCleanup(c.db.close)
        self.assertEqual(c.secret, key)
        c.record("one", who)
        self.assertEqual(c.totals(["one"])["one"], 1)
        self.day = "2026-01-02"
        c.rotate()
        self.assertNotEqual(c.secret, key)
        self.assertNotIn(key, self.path.read_bytes())
        self.assertEqual(c.db.execute("SELECT COUNT(*) FROM seen").fetchone(), (0,))
        c.record("one", who)
        self.assertEqual(c.totals(["one", "two"]), {"one": 2, "two": 1})
        c.db.execute("CREATE TRIGGER fail BEFORE INSERT ON totals BEGIN SELECT RAISE(ABORT,'test'); END")
        import sqlite3
        with self.assertRaises(sqlite3.IntegrityError):
            c.record("two", who)
        c.db.execute("DROP TRIGGER fail")
        c.record("two", who)
        self.assertEqual(c.totals(["two"]), {"two": 2})

    def test_budget(self):
        from unittest.mock import patch
        with patch("server.time.monotonic", return_value=10):
            for i in range(100):
                self.counter.record("one", (b"abcd", str(i).encode()))
        self.assertEqual(self.counter.totals(["one"]), {"one": 60})
        with patch("server.time.monotonic", return_value=70):
            self.counter.record("one", (b"abcd", b"new"))
        self.assertEqual(self.counter.totals(["one"]), {"one": 61})


if __name__ == "__main__":
    unittest.main()
