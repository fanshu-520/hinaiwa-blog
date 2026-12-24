"""Run python3 -B test.py. Temporary storage, no external requests or live posts."""
import concurrent.futures
import datetime
import http.client
import ipaddress
import itertools
import json
import os
import socket
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs

import server

PUBLIC = "/blog/discussion"
UNIX = hasattr(socket, "AF_UNIX") and hasattr(socket, "SO_PEERCRED")
CLIENT = "a3" * 16
FINGERPRINT = "f7" * 32
IP = "192.0.2.137"
ORIGIN = "https://example.org"
EMAIL = "Readerposts@gmail.com"
MASK = "R***@g***.com"


class Checks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.root = self.base / "blog"
        for slug in ("one", "two", "about", "archive", "other"):
            folder = self.root / slug
            folder.mkdir(parents=True)
            html = '<article itemtype="https://schema.org/BlogPosting">' if slug != "other" else "<h1>Other</h1>"
            (folder / "index.html").write_text(html, encoding="utf-8")
        self.db = self.base / "test.sqlite3"
        self.clock = self.enterContext(patch("server.utc_now", return_value=datetime.datetime(
            2026, 12, 21, 15, 59, 59, tzinfo=datetime.timezone.utc)))
        self.api = server.Discussion(self.db, self.root)
        self.writer = os.getuid() if UNIX else 1234
        if UNIX:
            self.http = server.Server(str(self.base / "test.sock"), self.api, self.writer)
        else:
            class LocalOnly(server.Server):
                address_family = socket.AF_INET
            self.http = LocalOnly(("127.0.0.1", 0), self.api, self.writer)
            self.enterContext(patch.object(server, "peer_uid", return_value=self.writer))
        thread = threading.Thread(target=self.http.serve_forever, args=(0.01,), daemon=True)
        thread.start()
        self.addCleanup(self.http.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.http.shutdown)
        self.enterContext(patch("server.http.client.HTTPSConnection", side_effect=AssertionError("Unexpected network")))

    def separate_days(self):
        # Exercises that need several accepted comments from the same device.
        days = itertools.count()
        self.clock.side_effect = lambda: self.clock.return_value + datetime.timedelta(days=next(days))

    def call(self, data=None, path=PUBLIC, status=200, headers=None):
        method = "GET" if data is None else "POST"
        fields = {"CF-Connecting-IP": IP}
        if method == "POST":
            fields.update({"Content-Type": "application/json", "Origin": ORIGIN})
        fields.update(headers or {})
        fields = {k: v for k, v in fields.items() if v is not None}
        if isinstance(data, dict) and data.get("action") == "comment":
            data = {"identity": CLIENT, "fingerprint": FINGERPRINT, **data}
        payload = data if isinstance(data, bytes) or data is None else json.dumps(data, ensure_ascii=False).encode()
        # Send headers and data together. Rejected requests can close before a second write.
        if payload is not None:
            fields.setdefault("Content-Length", str(len(payload)))
        lines = [method + " " + path + " HTTP/1.1", "Host: localhost"]
        lines.extend(k + ": " + v for k, v in fields.items())
        head = ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")
        with socket.socket(self.http.address_family, socket.SOCK_STREAM) as client:
            client.settimeout(4)
            client.connect(self.http.server_address)
            client.sendall(head + (payload or b""))
            with http.client.HTTPResponse(client) as response:
                response.begin()
                raw = response.read()
                self.assertIn(response.status, status if isinstance(status, tuple) else (status,), raw)
                self.assertIn("no-store", response.headers["Cache-Control"])
                self.assertNotIn(b"<", raw)
                self.assertNotIn(b"test-secret", raw)
                self.assertNotIn(FINGERPRINT.encode(), raw)
                self.assertNotIn(CLIENT.encode(), raw)
                if path != "/admin":
                    self.assertNotIn(b'"email"', raw)
                    self.assertNotIn(EMAIL.encode(), raw)
                result = json.loads(raw)
                if response.status >= 400:
                    if "code" in result:
                        self.assertEqual((response.status, result["code"]), (429, "daily_limit"))
                        self.assertEqual(set(result), {"error", "code"})
                    else:
                        self.assertEqual(list(result), ["error"])
                return result

    def read(self, slug="one", **kwargs):
        return self.call(path=PUBLIC + "?slug=" + slug, **kwargs)

    def admin(self, action="list", code=200, **kwargs):
        return self.call(dict(action=action, **kwargs), "/admin", code,
                         {"Origin": None, "CF-Connecting-IP": None})

    def comment(self, body="留言", **kwargs):
        return self.call(dict(action="comment", slug="one", body=body, email=EMAIL), **kwargs)

    def mine(self, slug="one", identity=CLIENT, **params):
        return self.call(dict(action="mine", slug=slug, identity=identity, **params))

    def test_mine_private_article_scope_and_moderation(self):
        self.separate_days()
        empty = {"pending": [], "more": False}
        self.assertEqual(self.mine(), empty)
        self.comment("我的")
        other = "b"*32
        self.call(dict(action="comment", slug="one", email=EMAIL, body="同邮箱同网络", identity=other))
        self.call(dict(action="comment", slug="two", email=EMAIL, body="另一篇", nicknameId=7))
        self.assertEqual(self.mine(identity="f"*32), empty)
        self.assertEqual(self.read(headers={"X-Visitor": CLIENT})["comments"], [])
        self.assertEqual(self.read("two")["comments"], [])
        self.assertEqual([r["body"] for r in self.mine(identity=other)["pending"]], ["同邮箱同网络"])
        self.assertEqual([r["body"] for r in self.mine("two")["pending"]], ["另一篇"])
        item = self.admin()["comments"][-1]
        fields = {"id", "body", "avatar", "name", "discriminator", "created"}
        expected = {"pending": [{k: item[k] for k in fields}], "more": False}
        self.assertEqual(self.mine(), expected)
        with closing(self.api.connect()) as db:
            tags = [r[0] for r in db.execute("SELECT owner_digest FROM comments")]
            self.assertEqual(len({tag for tag in tags if len(tag) == 32}), 3)
        self.admin("commentPolicy", slug="one", enabled=False)
        self.assertEqual(self.mine(), expected)
        for status in ("approved", "hidden"):
            self.admin("moderate", id=item["id"], status=status)
            self.assertEqual(self.mine(), empty)
            self.assertEqual(len(self.read()["comments"]), int(status == "approved"))
            self.admin("moderate", id=item["id"], status="pending")
            self.assertEqual(self.mine(), expected)

    def test_mine_legacy_ownership_upgrade(self):
        data = dict(action="comment", slug="one", email="Reader.posts@GMAIL.com", body="旧待审", nicknameId=13)
        self.call(data)
        expected = self.mine()
        self.assertEqual(expected["pending"][0]["body"], "旧待审")
        # Restore the previous schema while preserving the pre-existing author digest.
        with closing(self.api.connect()) as db:
            db.executescript("DROP INDEX pending_owner; ALTER TABLE comments DROP COLUMN owner_digest;")
        self.http.discussion = server.Discussion(self.db, self.root)
        with patch("server.hmac.compare_digest", wraps=server.hmac.compare_digest) as compare:
            self.assertEqual(self.mine(identity="e"*32), {"pending": [], "more": False})
            self.assertEqual(self.mine(), expected)
            self.assertEqual(compare.call_count, 2)
        self.assertEqual(self.mine("two"), {"pending": [], "more": False})
        with closing(self.api.connect()) as db:
            self.assertIsNone(db.execute("SELECT owner_digest FROM comments").fetchone()[0])

    def test_mine_pagination_mixed_records(self):
        self.separate_days()
        for n in range(server.PAGE + 3):
            self.comment(str(n), headers={"CF-Connecting-IP": "192.0.2."+str(n+1)})
        with closing(self.api.connect()) as db, db:
            db.execute("UPDATE comments SET owner_digest=NULL WHERE id IN (1,5)")
        page = self.mine()
        self.assertTrue(page["more"])
        self.assertEqual([r["body"] for r in page["pending"]], [str(n) for n in range(server.PAGE+2, 2, -1)])
        rest = self.mine(before=page["pending"][-1]["id"])
        self.assertFalse(rest["more"])
        self.assertEqual([r["body"] for r in rest["pending"]], ["2", "1", "0"])
        self.assertEqual(self.mine(identity="d"*32), {"pending": [], "more": False})
        self.assertEqual(self.read()["comments"], [])

    def test_mine_validation_privacy_and_rate_limit(self):
        data = dict(action="mine", slug="one", identity=CLIENT)
        for substitute in ({}, {"email": EMAIL}, {"client": CLIENT}, {"fingerprint": FINGERPRINT}):
            self.call(dict(action="mine", slug="one", **substitute), status=400, headers={"X-Visitor": CLIENT})
        for value in (None, 5, [], "", "a"*31, "A"*32, "z"*32, "b"*33):
            self.call(dict(data, identity=value), status=400)
        for before in (True, -1, 0, "1", None, 2**63):
            self.call(dict(data, before=before), status=400)
        self.call(dict(data, status="all"), status=400)
        self.call(dict(data, slug="gone"), status=404)
        self.call(data, status=403, headers={"Origin": None})
        self.call(data, status=403, headers={"Sec-Fetch-Site": "cross-site"})
        self.call(data, status=415, headers={"Content-Type": "text/plain"})
        self.call(path=PUBLIC+"?slug=one&action=mine", status=400)
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        with patch("server.verify", return_value=True) as verify:
            for _ in range(5):
                self.mine()
            verify.assert_not_called()
            with closing(self.api.connect()) as db:
                self.assertEqual(db.execute("SELECT COUNT(*) FROM comment_quota").fetchone()[0], 0)
            self.call(dict(action="comment", slug="one", email=EMAIL, body="读取不占额度", token="new"))
            self.assertEqual(self.mine()["pending"][0]["body"], "读取不占额度")
            verify.assert_called_once()
        ip = "192.0.2.49"
        with patch("server.time.monotonic", return_value=123):
            for _ in range(119):
                self.api.limits.take(ipaddress.ip_address(ip), "read")
            self.call(data, headers={"CF-Connecting-IP": ip})
            self.read(headers={"CF-Connecting-IP": ip}, status=429)

    def test_likes(self):
        data = dict(action="like", slug="one", liked=True, client=CLIENT)
        with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(self.call, [data] * 10))
        self.assertTrue(all(item == {"likes": 1, "liked": True} for item in results))
        self.assertNotIn("liked", self.read())
        visitor = {"X-Visitor": CLIENT}
        self.assertTrue(self.read(headers=visitor)["liked"])
        self.assertFalse(self.read("two", headers=visitor)["liked"])
        self.assertEqual(self.call(dict(data, client="b"*32))["likes"], 2)
        for _ in range(2):
            self.assertEqual(self.call(dict(data, liked=False)), {"likes": 1, "liked": False})
        self.assertFalse(self.read(headers=visitor)["liked"])
        self.read(headers={"X-Visitor": "invalid"}, status=400)
        self.call(dict(data, client="../one"), status=400)
        self.call(dict(data, liked=1), status=400)
        for f in self.base.glob("test.sqlite3*"):
            for marker in (IP.encode(), CLIENT.encode(), b"b"*32):
                self.assertNotIn(marker, f.read_bytes())

    def test_moderation(self):
        self.separate_days()
        self.assertEqual(self.read(), dict(likes=0, comments=[], more=False, mode="manual", siteKey=None,
                                           commentsEnabled=True, allowedDomains=list(server.EMAIL_DOMAINS)))
        self.assertEqual(self.comment(), {"status": "pending"})
        self.assertEqual(self.read()["comments"], [])
        row = self.admin()["comments"][0]
        self.assertEqual((row["name"], row["status"], row["slug"]), (MASK, "pending", "one"))
        self.assertTrue(datetime.datetime.fromisoformat(row["created"]).tzinfo)
        self.admin("mode", mode="auto")
        self.assertEqual(self.comment("新评论"), {"status": "approved"})
        self.assertEqual(self.admin(status="all")["counts"], dict(pending=1, approved=1, hidden=0))
        self.assertEqual(len(self.read()["comments"]), 1)
        self.admin("moderate", id=row["id"], status="approved")
        visible = self.read()["comments"]
        self.assertEqual([r["body"] for r in visible], ["新评论", "留言"])
        self.assertEqual(set(visible[0]), {"id", "name", "body", "created", "avatar", "discriminator"})
        self.assertEqual(self.read("two")["comments"], [])
        self.admin("moderate", id=row["id"], status="hidden")
        self.assertEqual(len(self.read()["comments"]), 1)
        self.assertEqual(self.admin(status="hidden")["counts"]["hidden"], 1)
        self.admin("moderate", id=row["id"], status="pending")
        self.admin("moderate", id=987, status="approved", code=404)
        self.admin("mode", mode="yes", code=400)
        self.assertEqual(server.Discussion(self.db, self.root).admin({"action": "list"})["mode"], "auto")

    def test_delete_requires_admin_and_current_row(self):
        self.comment()
        row = self.admin()["comments"][0]
        target = dict(action="delete", id=row["id"], created=row["created"])
        self.call(target, status=400)
        self.http.writer = self.writer + 1
        self.admin(**target, code=403)
        self.http.writer = self.writer
        for bad in (None, False, 0, -1, "1", 2**63):
            self.admin("delete", id=bad, created=row["created"], code=400)
        self.admin("delete", id=row["id"], code=400)
        self.admin("delete", id=row["id"], created=1234, code=400)
        self.admin("delete", id=row["id"], created="2025-01-01T00:00:00+00:00", code=409)
        self.assertEqual(self.admin()["comments"], [row])
        self.assertEqual(self.admin(**target), {"ok": True})
        self.assertEqual(self.mine(), {"pending": [], "more": False})
        self.assertEqual(self.admin(status="all")["comments"], [])
        self.assertEqual(self.comment(status=429)["code"], "daily_limit")
        # Deleting the last row, restarting and posting in the very same second must not reuse its ID.
        self.http.discussion = server.Discussion(self.db, self.root)
        self.call(dict(action="comment", slug="two", body="不应被旧标签误删", email=EMAIL,
                       identity="b"*32, fingerprint="c"*64), headers={"CF-Connecting-IP": "192.0.2.76"})
        new = self.admin()["comments"][0]
        self.assertGreater(new["id"], row["id"])
        self.assertEqual(new["created"], row["created"])
        self.admin(**target, code=404)
        self.admin("moderate", id=row["id"], status="hidden", code=404)
        self.assertEqual(self.admin()["comments"], [new])

    def test_delete_any_status_keep_others_likes_and_identity(self):
        self.separate_days()
        self.call(dict(action="like", slug="one", liked=True, client=CLIENT))
        self.comment("保留")
        self.comment("隐藏")
        self.comment("已公开")
        approved, hidden, keep = self.admin()["comments"]
        self.admin("moderate", id=approved["id"], status="approved")
        self.admin("moderate", id=hidden["id"], status="hidden")
        self.assertEqual(self.read()["comments"][0]["body"], "已公开")
        for row in (approved, hidden):
            self.assertEqual(self.admin("delete", id=row["id"], created=row["created"]), {"ok": True})
        self.assertEqual(self.admin(status="all")["comments"], [keep])
        self.assertEqual(self.read()["comments"], [])
        self.assertEqual(self.read()["likes"], 1)
        self.assertEqual(self.mine()["pending"][0]["body"], "保留")
        with closing(self.api.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM comments").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM identities").fetchone()[0], 1)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM comment_quota").fetchone()[0], 3)

    def test_article_policy_preserves_published_comments_and_likes(self):
        self.assertEqual(self.admin("commentPolicy", slug="one"), {"enabled": True})
        self.admin("mode", mode="auto")
        self.comment("已经公开")
        old = self.read()["comments"]
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        for _ in range(2):
            self.assertEqual(self.admin("commentPolicy", slug="one", enabled=False), {"enabled": False})
        self.http.discussion = server.Discussion(self.db, self.root, ("test-site", "test-secret"))
        self.assertEqual(self.admin("commentPolicy", slug="one"), {"enabled": False})
        closed = self.read()
        self.assertFalse(closed["commentsEnabled"])
        self.assertNotIn("siteKey", closed)
        self.assertEqual(closed["comments"], old)
        self.assertTrue(self.read("two")["commentsEnabled"])
        self.assertEqual(self.read("two")["siteKey"], "test-site")
        with patch("server.verify") as verify:
            self.call(dict(action="comment", slug="one", body="禁止", email=EMAIL, token="t"), status=409)
            verify.assert_not_called()
        self.call(dict(action="like", slug="one", liked=True, client=CLIENT))
        self.assertEqual(self.read()["likes"], 1)
        self.call(dict(action="like", slug="one", liked=False, client=CLIENT))
        self.assertEqual(self.read()["likes"], 0)
        self.assertEqual(self.admin("commentPolicy", slug="one", enabled=True), {"enabled": True})
        self.assertEqual(self.read()["siteKey"], "test-site")
        self.assertEqual(self.read()["comments"], old)
        self.assertEqual(self.admin(status="all")["counts"]["approved"], 1)

    def test_article_policy_drafts_validation_and_auth(self):
        slug = "20261222-084215-f209ac"
        self.assertEqual(self.admin("commentPolicy", slug=slug, enabled=False), {"enabled": False})
        self.read(slug, status=404)
        (self.root / slug).mkdir()
        (self.root / slug / "index.html").write_bytes((self.root / "one" / "index.html").read_bytes())
        self.assertFalse(self.read(slug)["commentsEnabled"])
        self.assertTrue(self.read()["commentsEnabled"])
        for bad in (None, 1, False, [], "../bad", "UPPER", "", "a"*65, *server.RESERVED):
            self.admin("commentPolicy", slug=bad, enabled=False, code=400)
        for value in ("true", "false", 1, 0, None, {}, []):
            self.admin("commentPolicy", slug=slug, enabled=value, code=400)
        self.call(dict(action="commentPolicy", slug=slug, enabled=True), status=400)
        self.http.writer = self.writer + 1
        self.admin("commentPolicy", slug=slug, enabled=True, code=403)
        self.assertFalse(self.read(slug)["commentsEnabled"])

    def test_article_closed_while_verifying(self):
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        def close_during_verification(secret, token, slug):
            self.api.admin(dict(action="commentPolicy", slug="one", enabled=False))
            return True
        with patch("server.verify", side_effect=close_during_verification) as verify:
            self.call(dict(action="comment", slug="one", body="竞争", email=EMAIL, token="t"), status=409)
            verify.assert_called_once()
        self.assertFalse(self.read()["commentsEnabled"])
        self.assertEqual(self.admin(status="all")["comments"], [])
        with closing(self.api.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM identities").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM spent").fetchone()[0], 0)

    def test_public_boundaries(self):
        for slug in ("../one", "one&slug=two", "about", "archive", "other", "gone", "one/"):
            self.read(slug, status=400 if "&" in slug else 404)
        (self.root / "one" / "index.html").unlink()
        self.comment(status=404)
        self.read(status=404)
        self.call(path=PUBLIC + "/admin", status=404)
        for headers in ({"Origin": "https://example.org.fake"}, {"Sec-Fetch-Site": "cross-site"},
                        {"CF-Connecting-IP": None, "X-Forwarded-For": IP},
                        {"CF-Connecting-IP": "fe80::1%eth0"}, {"CF-Connecting-IP": IP + ", " + IP}):
            self.read("two", headers=headers, status=403)
        self.comment(headers={"Origin": None}, status=403)
        self.comment(headers={"Content-Type": "text/plain"}, status=415)
        self.call(b"{", status=400)
        self.call(b"", headers={"Content-Length": "16385"}, status=413)
        self.call({"action": "mode", "mode": "auto"}, status=400)
        self.http.writer = self.writer + 1
        self.admin(code=403)
        self.admin("mode", mode="auto", code=403)
        self.call({"action": "list"}, "/admin", 403, {"X-Forwarded-User": "ubuntu"})

    def test_plain_text_and_sql(self):
        self.separate_days()
        self.admin("mode", mode="auto")
        sql = "O'Reilly'); DROP TABLE comments; --"
        self.call(dict(action="comment", slug="one", email=EMAIL, name="甲\n乙", body="\x00" + sql + "\r\n1 < 2 & 3\u202e"))
        row = self.read()["comments"][0]
        self.assertEqual(row["body"], sql + "\n1 < 2 & 3")
        self.assertEqual(row["name"], MASK)
        self.comment("<script>alert(1)</script>", status=400)
        self.call(dict(action="comment", slug="one", email=EMAIL, name="<img src=x>", body="x"))
        self.assertEqual(self.admin(status="approved")["comments"][0]["name"], MASK)
        self.comment("<svg/onload=print()>", status=400, headers={"CF-Connecting-IP": "192.0.2.90"})
        self.read("one&before=1%20OR%201", status=400)
        self.admin(status="all' OR TRUE", code=400)
        self.admin("moderate", id="1 OR TRUE", status="hidden", code=400)
        self.assertEqual(self.admin(status="approved")["counts"]["approved"], 2)

    def test_lengths_and_limits(self):
        self.separate_days()
        self.comment(" \u200b ", status=400, headers={"CF-Connecting-IP": "192.0.2.90"})
        self.comment("a"*801, status=400)
        self.call(dict(action="comment", slug="one", email=EMAIL, body=[]), status=400)
        self.call(dict(action="comment", slug="one", email=EMAIL, body="好"*800))
        self.assertNotIn("code", self.comment(status=429, headers={"CF-Connecting-IP": "::ffff:" + IP}))
        for n in range(3):
            self.comment(headers={"CF-Connecting-IP": "2001:db8::" + str(n)})
        self.comment(headers={"CF-Connecting-IP": "2001:db8::ffff"}, status=429)
        self.assertEqual(self.admin()["counts"]["pending"], 4)
        ip = ipaddress.ip_address(IP)
        for _ in range(30):
            self.api.limits.take(ip, "like")
        self.call(dict(action="like", slug="one", liked=True, client=CLIENT), status=429)

    def test_pagination(self):
        self.separate_days()
        self.admin("mode", mode="auto")
        for n in range(server.PAGE+2):
            self.comment(str(n), headers={"CF-Connecting-IP": "192.0.2." + str(n+1)})
        page = self.read()
        self.assertTrue(page["more"])
        self.assertEqual(len(page["comments"]), server.PAGE)
        before = page["comments"][-1]["id"]
        rest = self.read("one&before=" + str(before))
        self.assertEqual([r["body"] for r in rest["comments"]], ["1", "0"])
        self.assertFalse(rest["more"])
        self.assertEqual(len(self.admin(status="all", before=before)["comments"]), 2)
        self.admin(status="all", before=-1, code=400)

    def test_hourly_cap(self):
        ip = ipaddress.ip_address("192.0.2.17")
        with patch("server.time.monotonic") as clock:
            for n in range(12):
                clock.return_value = 61 * n
                self.api.limits.take(ip, "comment")
            clock.return_value = 61 * 12
            with self.assertRaises(server.Refused) as refused:
                self.api.limits.take(ip, "comment")
            self.assertEqual(refused.exception.status, 429)
            clock.return_value = 3601
            self.api.limits.take(ip, "comment")

    def test_required_daily_identifiers(self):
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        data = dict(action="comment", slug="one", email=EMAIL, body="留言", token="test")
        with patch("server.verify") as verify:
            for incomplete in (dict(identity=CLIENT), dict(fingerprint=FINGERPRINT)):
                # Send raw JSON to omit a fixture default.
                self.call(json.dumps(dict(data, **incomplete)).encode(), status=400)
            for n, value in enumerate((None, True, 1, [], {}, "", "g"*64, "A"*64, "0"*63, "f"*65,
                                       "0"*64+"\n"), 1):
                self.call(dict(data, fingerprint=value), status=400,
                          headers={"CF-Connecting-IP": "192.0.2."+str(n)})
            verify.assert_not_called()
        with patch("server.verify", return_value=True):
            self.assertEqual(self.call(data), {"status": "pending"})

    def test_daily_across_articles_and_restart(self):
        self.assertEqual(self.comment(), {"status": "pending"})
        self.http.discussion = server.Discussion(self.db, self.root)
        fresh = dict(action="comment", slug="two", body="换一篇", email="other@qq.com",
                     nicknameId=7, identity="b"*32, fingerprint="c"*64)
        other = {"CF-Connecting-IP": "192.0.2.2"}
        # Match only the original IP, then only the fingerprint, then only the browser.
        ip_hit = self.call(fresh, status=429, headers={"CF-Connecting-IP": "::ffff:" + IP})
        self.assertEqual(ip_hit["code"], "daily_limit")
        self.assertEqual(self.call(dict(fresh, fingerprint=FINGERPRINT), status=429, headers=other), ip_hit)
        self.admin("moderate", id=self.admin()["comments"][0]["id"], status="hidden")
        self.assertEqual(self.call(dict(fresh, identity=CLIENT), status=429, headers=other), ip_hit)
        # Neither of the partial inserts from the two conflicts can remain in the database.
        self.assertEqual(self.call(fresh, headers=other), {"status": "pending"})
        self.assertEqual(self.admin()["counts"], {"hidden": 1, "pending": 1, "approved": 0})
        self.call(dict(action="like", slug="two", liked=True, client=CLIENT))
        self.assertEqual(self.read("two")["likes"], 1)

    def test_daily_exact_ipv6_and_private_storage(self):
        address = "2001:db8:11:22:abcd:ff:f:102"
        self.comment(headers={"CF-Connecting-IP": address})
        fresh = dict(action="comment", slug="one", email=EMAIL, body="评论", identity="b"*32,
                     fingerprint="c"*64)
        blocked = self.call(fresh, status=429, headers={
            "CF-Connecting-IP": ipaddress.ip_address(address).exploded.upper()})
        self.assertEqual(blocked["code"], "daily_limit")
        self.call(fresh, headers={"CF-Connecting-IP": "2001:db8:11:22::2"})
        with closing(self.api.connect()) as db:
            tags = db.execute("SELECT tag FROM comment_quota").fetchall()
            self.assertEqual(len({row["tag"] for row in tags if len(row["tag"]) == 32}), 6)
        for f in self.base.glob("test.sqlite3*"):
            raw = f.read_bytes()
            for marker in (address.encode(), ipaddress.ip_address(address).packed,
                           CLIENT.encode(), bytes.fromhex(CLIENT),
                           FINGERPRINT.encode(), bytes.fromhex(FINGERPRINT)):
                self.assertNotIn(marker, raw)

    def test_daily_beijing_midnight(self):
        self.admin("mode", mode="auto")
        self.assertEqual(self.comment(), {"status": "approved"})
        self.assertEqual(self.comment(status=429)["code"], "daily_limit")
        with closing(self.api.connect()) as db:
            old = {row["tag"] for row in db.execute("SELECT tag FROM comment_quota WHERE day='2026-12-21'")}
        self.assertEqual(len(old), 3)
        self.clock.return_value += datetime.timedelta(seconds=1)  # 16:00:00 UTC
        self.assertEqual(self.comment(), {"status": "approved"})
        with closing(self.api.connect()) as db:
            rows = list(db.execute("SELECT day,tag FROM comment_quota"))
            self.assertEqual([row["day"] for row in rows], ["2026-12-22"]*3)
            self.assertTrue(old.isdisjoint(row["tag"] for row in rows))
        self.assertEqual(len(self.read()["comments"]), 2)

    def test_daily_validation_and_transaction_rollback(self):
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        data = dict(action="comment", slug="one", body="留言", email=EMAIL, token="test")
        with patch("server.verify", return_value=False):
            self.call(data, status=403)
        with closing(self.api.connect()) as db:
            db.execute("CREATE TRIGGER fail BEFORE INSERT ON comments BEGIN SELECT RAISE(ABORT,'fail'); END")
        with patch("server.verify", return_value=True):
            self.call(data, status=503)
            with closing(self.api.connect()) as db:
                for table in ("comment_quota", "comments", "spent", "identities"):
                    self.assertEqual(db.execute("SELECT COUNT(*) FROM "+table).fetchone()[0], 0)
                db.execute("DROP TRIGGER fail")
            self.assertEqual(self.call(data), {"status": "pending"})
        # A known device still has to pass verification before getting the daily error.
        headers = {"CF-Connecting-IP": "192.0.2.90"}
        with patch("server.verify", side_effect=(False, True)) as verify:
            self.call(dict(data, token="bad"), status=403, headers=headers)
            self.assertEqual(self.call(dict(data, token="next"), status=429, headers=headers)["code"], "daily_limit")
            self.assertEqual(verify.call_count, 2)

    def test_daily_concurrent_fingerprint(self):
        gate = threading.Barrier(6, timeout=5)
        def write(n):
            data = dict(action="comment", slug=("one", "two")[n % 2], email=EMAIL, body=str(n),
                        identity=f"{n:032x}", fingerprint=FINGERPRINT)
            gate.wait()
            return self.call(data, headers={"CF-Connecting-IP": "192.0.2."+str(n)}, status=(200, 429))
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(write, range(1, 7)))
        self.assertEqual(results.count({"status": "pending"}), 1)
        self.assertEqual(sum(r.get("code") == "daily_limit" for r in results), 5)
        self.assertEqual(self.admin()["counts"]["pending"], 1)
        with closing(self.api.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM comment_quota").fetchone()[0], 3)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM identities").fetchone()[0], 1)

    def test_turnstile_validation_and_replay(self):
        config = self.base / "turnstile.json"
        self.assertEqual(server.load_keys(config), (None, None))
        with patch.dict(os.environ, {"CREDENTIALS_DIRECTORY": str(self.base)}):
            with self.assertRaises(RuntimeError):
                server.configured_keys()
        config.write_text("{}", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            server.load_keys(config)
        config.write_text(json.dumps(dict(siteKey="test-site", secret="test-secret")), encoding="utf-8")
        self.api.site_key, self.api.secret = server.load_keys(config)
        self.assertEqual(self.read()["siteKey"], "test-site")
        self.comment(status=403)
        data = dict(action="comment", slug="one", email=EMAIL, body="验证", token="single-use-token")
        valid = dict(success=True, hostname="example.org", action="comment", cdata="article_one")
        with patch("server.http.client.HTTPSConnection") as endpoint:
            conn = endpoint.return_value
            response = conn.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps(valid).encode()
            self.assertEqual(self.call(data)["status"], "pending")
            endpoint.assert_called_once_with("challenges.cloudflare.com", timeout=5)
            method, path, body, _ = conn.request.call_args.args
            self.assertEqual((method, path), ("POST", "/turnstile/v0/siteverify"))
            self.assertEqual(parse_qs(body), {"response": [data["token"]], "secret": ["test-secret"]})
            self.call(data, status=403)
            for altered in ({"hostname": "other"}, {"action": "login"}, {"success": 1}, {"success": False},
                            {"cdata": "article_two"}, {"cdata": None}):
                response.read.return_value = json.dumps(dict(valid, **altered)).encode()
                self.assertFalse(server.verify("test-secret", "token", "one"))
            response.status = 302
            self.assertFalse(server.verify("test-secret", "token", "one"))
            conn.request.side_effect = TimeoutError()
            self.call(dict(data, token="unverified"), status=403, headers={"CF-Connecting-IP": "192.0.2.90"})
        self.assertEqual(self.admin()["counts"]["pending"], 1)
        self.call(dict(action="like", slug="one", liked=True, client=CLIENT))
        for f in self.base.glob("test.sqlite3*"):
            for marker in (b"test-secret", b"single-use-token", IP.encode()):
                self.assertNotIn(marker, f.read_bytes())

    def test_exact_email_domains(self):
        self.assertEqual(set(server.EMAIL_DOMAINS), {"qq.com","gmail.com"})
        self.assertEqual(self.read()["allowedDomains"], list(server.EMAIL_DOMAINS))
        for host in server.EMAIL_DOMAINS:
            self.assertEqual(server.email_address("Reader@" + host.upper()), "Reader@" + host)
        for address in ("a@example.org", "a@mail.qq.com", "a@notqq.com", "a@qq.com.example.org",
                        "name+spam@gmail.com", "account+tag@qq.com", "a@foxmail.com", "a@163.com",
                        "a@googlemail.com", "a@outlook.com", "a@gmaıl.com", "user_name@gmail.com",
                        "a@ｑｑ.com", "a@QQ。com", "a@qq.com.", "a@@qq.com", "a@163.com\r\n",
                        "x"*65+"@qq.com", "a..b@qq.com", ".a@qq.com", "a.@qq.com"):
            with self.subTest(address=address), self.assertRaises(server.Refused):
                server.email_address(address)
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        with patch("server.verify") as verifier:
            self.call(dict(action="comment",slug="one",body="留言",email="a@wrong.test",token="t"),status=400)
            verifier.assert_not_called()

    def test_required_private_email_and_avatar(self):
        self.api.site_key, self.api.secret = "test-site", "test-secret"
        data = dict(action="comment", slug="one", body="测试", token="test-token", avatar=50)
        with patch("server.verify", return_value=True) as verify:
            self.call(data, status=400)
            invalid = (None, 1, {}, [], "", " ", "abc", "a@b", "a@b.", "a@-a.com", "a@a_.com",
                       "a@@example.org", "a..b@example.org", ".a@example.org", "a.@example.org",
                       "a@host.org\r\nBcc:other@example.org", "a@invalid.<script>",
                       "x"*65+"@example.org", "a@"+"b"*64+".org", "a@"+"example."*32+"com")
            for n, email in enumerate(invalid, 1):
                with self.subTest(email=email):
                    self.call(dict(data, email=email), status=400, headers={"CF-Connecting-IP": "192.0.2."+str(n)})
            verify.assert_not_called()
            self.assertEqual(self.admin()["counts"]["pending"], 0)
            with patch("server.secrets.randbelow", return_value=5) as avatar:
                self.call(dict(data, email=" Readerposts@GMAIL.COM "))
                avatar.assert_any_call(6)
            verify.assert_called_once_with("test-secret", "test-token", "one")
        row = self.admin()["comments"][0]
        self.assertEqual((row["email"], row["avatar"], row["name"]), (EMAIL, 5, MASK))
        self.admin("moderate", id=row["id"], status="approved")
        for _ in range(2):
            self.http.discussion = server.Discussion(self.db, self.root, ("test-site", "test-secret"))
            public = self.read()["comments"][0]
            self.assertEqual(public["avatar"], 5)
            self.assertNotIn("email", public)
            self.assertEqual(self.admin(status="approved")["comments"][0]["email"], EMAIL)

    def test_masks_and_random_nicknames(self):
        self.separate_days()
        for address, name in (("naiwa@gmail.com", "n***@g***.com"),
                              ("a@example.com", "***@e***.com"),
                              ("ab+alias@private.company.org", "***@p***.org"),
                              ("123456@163.com", "***@***.com"),
                              ("example@x.com", "e***@***.com"),
                              ("Test@例子.公司", "T***@***.***"),
                              ("example@xn--fsqu00a.com", "e***@***.com")):
            self.assertEqual(server.masked_name(address), name)
        self.admin("mode", mode="auto")
        data = dict(action="comment", slug="one", body="测试", name="外部昵称", email=EMAIL)
        for i, bad in enumerate((-1, 100, "1", True, None, 2.5, {}, []), 1):
            self.call(dict(data, nicknameId=bad), status=400, headers={"CF-Connecting-IP": "192.0.2."+str(i)})
        self.call(dict(data, nicknameId=0, email=""), status=400, headers={"CF-Connecting-IP": "192.0.2.90"})
        for number in (0, 50, 99):
            self.call(dict(data, nicknameId=number))
        expected = [self.api.nicknames[n] for n in (99, 50, 0)]
        self.assertIn(" ", expected[1])
        self.assertFalse(expected[2].isascii())
        self.assertEqual(len(set(self.api.nicknames)), 100)
        self.assertEqual([r["name"] for r in self.read()["comments"]], expected)
        self.assertEqual([r["name"] for r in self.admin(status="all")["comments"]], expected)
        with patch("server.load_nicknames", return_value=["新昵称"] * 100):
            self.http.discussion = server.Discussion(self.db, self.root)
            self.assertEqual([r["name"] for r in self.read()["comments"]], expected)

    def test_legacy_database_upgrade(self):
        path = self.base / "legacy.sqlite3"
        with closing(sqlite3.connect(path)) as db:
            db.executescript("""
                CREATE TABLE comments(id INTEGER PRIMARY KEY, slug TEXT NOT NULL, name TEXT NOT NULL,
                    body TEXT NOT NULL, created TEXT NOT NULL, status TEXT NOT NULL);
                INSERT INTO comments VALUES(32,'one','作者','保留','2026-01-01T00:00:00+00:00','approved');
                INSERT INTO comments VALUES(41,'two','旧用户','待审','2026-01-02T00:00:00+00:00','pending');
                CREATE TABLE settings(id INTEGER PRIMARY KEY, mode TEXT NOT NULL);
                INSERT INTO settings VALUES(1,'auto');
                CREATE TABLE likes(slug TEXT, visitor BLOB, PRIMARY KEY(slug,visitor)) WITHOUT ROWID;
                INSERT INTO likes VALUES('one',x'01');
            """)
        self.http.discussion = server.Discussion(path, self.root)
        old = self.admin(status="all")
        self.assertEqual(old["mode"], "auto")
        self.assertEqual([(r["id"], r["body"], r["email"]) for r in old["comments"]],
                         [(41, "待审", None), (32, "保留", None)])
        self.assertEqual([r["name"] for r in old["comments"]], ["匿名", "匿名"])
        self.assertEqual(len({r["discriminator"] for r in old["comments"]}), 2)
        self.assertEqual(self.read()["comments"][0]["name"], "匿名")
        self.assertTrue(all(type(r["avatar"]) is int and r["avatar"] in range(6) for r in old["comments"]))
        self.http.discussion = server.Discussion(path, self.root)
        self.assertEqual(self.admin(status="all"), old)
        self.assertEqual(self.read()["likes"], 1)
        self.assertEqual(self.read()["comments"][0]["avatar"], old["comments"][1]["avatar"])
        self.assertEqual(self.mine("two"), {"pending": [], "more": False})
        self.admin("delete", id=41, created=old["comments"][0]["created"])
        self.assertEqual(self.comment(), {"status": "approved"})
        self.assertEqual(self.admin(status="approved")["comments"][0]["email"], EMAIL)
        self.assertGreater(self.admin(status="approved")["comments"][0]["id"], 41)

    def test_identity_collision_persistence_and_privacy(self):
        self.separate_days()
        self.admin("mode", mode="auto")
        data = dict(action="comment", slug="one", email=EMAIL, body="测试", nicknameId=5, identity=CLIENT)
        with patch("server.discriminator", side_effect=["000007", "000007", "000042"]) as draw:
            self.call(data)
            self.http.discussion = server.Discussion(self.db, self.root)
            self.call(dict(data, email="reader.posts@GMAIL.COM", slug="two"))
            self.call(dict(data, identity="c"*32, discriminator="000007"))
            self.assertEqual(draw.call_count, 3)
        other, initial = self.read()["comments"]
        self.assertEqual([initial["discriminator"], other["discriminator"]], ["000007", "000042"])
        self.assertEqual(other["name"], initial["name"])
        same = self.read("two")["comments"][0]
        for key in ("avatar", "name", "discriminator"):
            self.assertEqual(initial[key], same[key])
        self.call(dict(data, email="different@qq.com"))
        self.call(dict(data, nicknameId=6), headers={"CF-Connecting-IP": "192.0.2.90"})
        rows = self.admin(status="all")["comments"]
        self.assertNotIn(rows[1]["discriminator"], ["000042", "000007"])
        self.assertNotEqual(rows[0]["name"], initial["name"])
        self.assertEqual(rows[-1]["discriminator"], initial["discriminator"])
        with closing(self.api.connect()) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM identities").fetchone()[0], 4)
            self.assertEqual(db.execute("SELECT salt FROM identity_key").fetchone()[0], self.api.salt)
            self.assertNotIn("email", [r["name"] for r in db.execute("PRAGMA table_info(identities)")])
        for response in (self.read(), self.admin(status="all")):
            raw = json.dumps(response)
            for private in ("identity", "digest", "salt", CLIENT, self.api.salt.hex()):
                self.assertNotIn(private, raw)
        for f in self.base.glob("test.sqlite3*"):
            self.assertNotIn(CLIENT.encode(), f.read_bytes())
            self.assertNotIn(bytes.fromhex(CLIENT), f.read_bytes())

    def test_concurrent_identity_reuse(self):
        self.separate_days()
        self.admin("mode", mode="auto")
        def write(n):
            data = dict(action="comment", slug="one", email=EMAIL, body=str(n), identity=CLIENT)
            return self.call(data, headers={"CF-Connecting-IP": "192.0.2." + str(n+1)})
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            self.assertTrue(all(r["status"] == "approved" for r in pool.map(write, range(12))))
        comments = self.read()["comments"]
        self.assertEqual(len(comments), 12)
        self.assertEqual(len({(r["avatar"], r["discriminator"]) for r in comments}), 1)
        self.assertRegex(comments[0]["discriminator"], r"^\d{6}$")

    def test_identity_validation_and_discriminator_expansion(self):
        self.separate_days()
        data = dict(action="comment", slug="one", email=EMAIL, body="测试")
        for n, bad in enumerate((None, 0, True, "", "z"*32, "A"*32, "a"*31, "b"*33), 1):
            self.call(dict(data, identity=bad), status=400, headers={"CF-Connecting-IP": "192.0.2."+str(n)})
        with patch("server.discriminator", side_effect=lambda digits: "0"*digits):
            self.call(data)
            self.call(dict(data, identity="b"*32))
        rows = self.admin()["comments"]
        self.assertEqual([r["discriminator"] for r in rows], ["0000000", "000000"])


if __name__ == "__main__":
    unittest.main()
