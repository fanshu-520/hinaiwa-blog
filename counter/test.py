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

from server import Counter, Handler, HK, Server, snapshot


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
            self.server.counter = Counter(self.path, lambda: self.day,
                                          ({"one": 100, "draft": 321}, {"one"}, self.day))
            self.server.counter.begin({"one", "two"})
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

    def test_site_http(self):
        self.start()
        def get(mode, **more):
            return self.call(**{"X-Naiwa-Stats": mode}, **more)
        summary = get("summary")
        self.assertEqual(summary["plays"], {"one": 100})
        self.assertEqual(summary["rounded"], ["one"])
        self.assertEqual(summary["site"]["total"], 50)
        self.assertEqual(summary["site"]["today"], 0)
        get("visit", method="HEAD")
        get("visit", **{"User-Agent": "HeadlessChrome/130"})
        get("pulse", **{"Sec-Fetch-Site": "cross-site"})
        get("visit", **{"Purpose": "prefetch"})
        get("visit", **{"CF-Connecting-IP": ""})
        get("unknown", status=400)
        get("summary", slug="one", status=400)
        self.assertEqual(get("status")["measured"], 0)
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
            for s in pool.map(get, ["pulse"] * 32):
                self.assertEqual((s["online"], s["today"], s["total"]), (1, 1, 51))
        self.assertEqual(get("visit", slug="one")["reads"]["one"], 1)
        self.assertEqual(get("visit", slug="two")["reads"]["two"], 1)
        self.assertEqual(self.call(), {"one": 1, "two": 1})
        self.assertEqual(get("status")["measured"], 1)
        self.assertEqual(get("pulse", **{"CF-Connecting-IP": "192.0.2.31"})["total"], 52)
        (self.page / "one").rename(self.page.parent / "withdrawn")
        self.assertEqual(get("summary")["plays"], {})
        self.assertEqual(get("summary")["rounded"], [])
        for marker in [self.ip.encode(), b"Mozilla", b"firefox"]:
            self.assertNotIn(marker, self.path.read_bytes())

    def test_site_window_and_history(self):
        from unittest.mock import patch
        c = self.counter
        who = (b"abcd", b"other")
        c.record("one", who)
        c.plays = {"one": 100, "draft": 70}
        c.begin({"one"})
        self.assertEqual(c.stats()["estimate"], 51)
        with patch("server.time.monotonic") as clock:
            clock.return_value = 0
            c.visit(who)
            clock.return_value = 119
            self.assertEqual(c.stats()["online"], 1)
            c.visit(who)
            clock.return_value = 239
            self.assertEqual(c.stats()["online"], 0)
            c.visit(who)
            self.assertEqual(c.stats()["today"], 1)
        c.record("two", who)
        c.db.close()
        c = Counter(self.path, lambda: self.day)
        self.addCleanup(c.db.close)
        c.begin({"one", "two"})
        c.visit(who)
        self.assertEqual(c.stats()["total"], 52)
        self.assertEqual(c.stats()["initialReads"], 1)
        self.day = "2026-01-02"
        self.assertEqual(c.stats()["today"], 0)
        self.assertEqual(c.stats()["online"], 0)
        c.visit(who)
        self.assertEqual(c.stats()["total"], 53)
        self.assertEqual(c.stats()["measured"], 2)

    def test_only_plays_are_halved(self):
        c = self.counter
        for i in range(6):
            c.record("one", (bytes([i]), b"other"))
        c.plays = {"one": 15, "draft": 100}
        c.begin({"one"})
        self.assertEqual(c.stats()["initialReads"], 6)
        self.assertEqual(c.stats()["estimate"], 14)
        c.plays["one"] = 300
        c.begin({"one"})
        self.assertEqual(c.stats()["total"], 14)
        who = (b"abcd", b"other")
        c.visit(who)
        c.visit(who)
        c.record("one", who)
        c.record("two", who)
        self.assertEqual(c.stats()["measured"], 1)
        self.assertEqual(c.stats()["total"], 15)

    def test_reads_without_a_play_snapshot(self):
        c = self.counter
        c.record("one", (b"abcd", b"other"))
        c.begin({"one"})
        self.assertEqual(c.stats()["total"], 1)

    def test_daily_ip_across_clients_and_pages(self):
        self.start()
        def visit(i):
            ua = self.firefox if i % 2 else "Mozilla/5.0 (Android) Chrome/136.0"
            ip = self.ip if i % 3 else "::ffff:" + self.ip
            return self.call(**{"X-Naiwa-Stats": "pulse", "CF-Connecting-IP": ip, "User-Agent": ua})
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            for s in pool.map(visit, range(24)):
                self.assertEqual((s["today"], s["measured"], s["total"]), (1, 1, 51))
        for slug, ua in [("one", self.firefox), ("two", self.firefox), ("one", "Safari/600")]:
            result = self.call(slug, **{"X-Naiwa-Stats": "visit", "User-Agent": ua})
            self.assertEqual(result["site"]["measured"], 1)
        self.assertEqual(result["reads"], {"one": 2, "two": 1})
        self.assertEqual(result["site"]["online"], 3)
        for ip, expected in [("2001:db8::1", 2), ("2001:0db8:0::1", 2), ("2001:db8::2", 3)]:
            s = self.call(**{"X-Naiwa-Stats": "pulse", "CF-Connecting-IP": ip})
            self.assertEqual((s["today"], s["measured"], s["total"]), (expected, expected, 50 + expected))

    def test_daily_ip_survives_restart_and_resets_at_midnight(self):
        c = self.counter
        c.begin({"one"})
        c.visit((b"abcd", b"firefox135/linux"))
        c.db.close()
        c = Counter(self.path, lambda: self.day)
        self.addCleanup(c.db.close)
        c.visit((b"abcd", b"chromium136/android"))
        self.assertEqual(c.stats()["today"], 1)
        self.assertEqual(c.stats()["total"], 1)
        self.day = "2026-01-02"
        c.visit((b"abcd", b"chromium136/android"))
        c.visit((b"abcd", b"firefox135/linux"))
        self.assertEqual(c.stats()["today"], 1)
        self.assertEqual(c.stats()["total"], 2)

    def test_adopt_same_day_visit_on_upgrade(self):
        import hmac
        c = self.counter
        c.begin({"one"})
        old = hmac.digest(c.secret, b"site\0" + b"61626364\0firefox135/linux", "sha256")
        with c.db:
            c.db.execute("INSERT INTO site_seen VALUES(?)", (old,))
            c.db.execute("UPDATE site SET measured=10 WHERE id=1")
        c.db.close()
        c = Counter(self.path, lambda: self.day)
        self.addCleanup(c.db.close)
        c.visit((b"abcd", b"firefox135/linux"))
        c.visit((b"abcd", b"chromium136/android"))
        self.assertEqual(c.stats()["today"], 1)
        self.assertEqual(c.stats()["measured"], 10)
        self.assertEqual(c.db.execute("SELECT COUNT(*) FROM site_seen").fetchone(), (1,))
        c.visit((b"efgh", b"firefox135/linux"))
        self.assertEqual(c.stats()["measured"], 11)

    def test_site_rollback(self):
        import sqlite3
        c = self.counter
        c.begin({"one"})
        c.db.execute("CREATE TRIGGER fail BEFORE UPDATE ON site BEGIN SELECT RAISE(ABORT,'test'); END")
        with self.assertRaises(sqlite3.IntegrityError):
            c.visit((b"abcd", b"other"))
        self.assertEqual(c.stats()["today"], 0)
        c.db.execute("DROP TRIGGER fail")
        c.visit((b"abcd", b"other"))
        self.assertEqual(c.stats()["total"], 1)

    def test_snapshot(self):
        path = self.path.parent / "plays.json"
        self.assertEqual(snapshot(path), ({}, set(), None))
        for plays in [{"one": True}, {"draft": -5}, {"../one": 8}, {"two": 3.3}]:
            path.write_text(json.dumps(dict(plays=plays, date=self.day)))
            with self.assertRaises(ValueError):
                snapshot(path)
        path.write_text(json.dumps(dict(plays={"one": 0}, date=self.day)))
        self.assertEqual(snapshot(path), ({"one": 0}, set(), self.day))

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
