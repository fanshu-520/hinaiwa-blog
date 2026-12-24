"""Reader interaction over a private Unix socket. Only the writer UID can moderate."""
import datetime as dt
import hmac
import http.client
import ipaddress
import json
import os
import re
import secrets
import socket
import socketserver
import sqlite3
import struct
import threading
import time
import unicodedata
from contextlib import closing
from hashlib import sha256
from http.server import BaseHTTPRequestHandler
from pathlib import Path
from urllib.parse import parse_qs, urlencode

PUBLIC = "/blog/discussion"
SITE = "example.org"
STATES = ("pending", "approved", "hidden")
RESERVED = {"about", "archive", "admin", "media", "reads", "discussion"}
PAGE = 20
EMAIL_DOMAINS = ("qq.com", "gmail.com")
BEIJING = dt.timezone(dt.timedelta(hours=8))
COMMENT_FIELDS = "c.id AS id,c.body,c.created,i.avatar,i.name,i.discriminator"


class Refused(Exception):
    def __init__(self, status, message, code=None):
        self.status, self.message, self.code = status, message, code


def check(condition, status=400, message="请求参数不正确。"):
    if not condition:
        raise Refused(status, message)


def utc_now():
    return dt.datetime.now(dt.timezone.utc)


def beijing_day(instant):
    return instant.astimezone(BEIJING).date().isoformat()


def load_keys(path, *, required=False):
    try:
        if path.is_symlink():
            raise ValueError()
        data = json.loads(path.read_text(encoding="utf-8"))
        public, secret = data["siteKey"], data["secret"]
        if not all(isinstance(s, str) and 0 < len(s.strip()) <= 256 for s in (public, secret)):
            raise ValueError()
        return public, secret
    except FileNotFoundError:
        if required:
            raise RuntimeError("缺少评论验证凭据。") from None
        return None, None
    except (ValueError, TypeError, KeyError, OSError):
        raise RuntimeError("无法读取评论验证配置。") from None


def configured_keys():
    # A configured systemd credential must never silently switch to unverified comments.
    if "CREDENTIALS_DIRECTORY" in os.environ:
        return load_keys(Path(os.environ["CREDENTIALS_DIRECTORY"]) / "turnstile.json", required=True)
    return load_keys(Path("/etc/naiwa-discussion/turnstile.json"))


def verify(secret, token, slug):
    """A fixed HTTPS destination, without proxies, redirects or forwarded visitor headers."""
    if not isinstance(token, str) or not re.fullmatch(r"[!-~]{1,2048}", token):
        return False
    try:
        with closing(http.client.HTTPSConnection("challenges.cloudflare.com", timeout=5)) as conn:
            conn.request("POST", "/turnstile/v0/siteverify",
                         urlencode({"secret": secret, "response": token}),
                         {"Content-Type": "application/x-www-form-urlencoded"})
            response = conn.getresponse()
            if response.status != 200:
                return False
            result = json.loads(response.read(16384))
        return (isinstance(result, dict) and result.get("success") is True
                and result.get("hostname") == SITE and result.get("action") == "comment"
                and result.get("cdata") == "article_" + slug)
    except (OSError, http.client.HTTPException, ValueError, RecursionError):
        return False


def comment_body(value):
    check(isinstance(value, str))
    value = value.replace("\r\n", "\n").replace("\r", "\n").replace("\t", " ")
    value = "".join(c for c in unicodedata.normalize("NFC", value)
                    if c == "\n" or unicodedata.category(c) not in ("Cc", "Cf", "Cs"))
    value = value.strip()
    check(value, 400, "请填写评论内容。")
    check(len(value) <= 800, 400, "评论最多 800 个字符。")
    check(not re.search(r"<[a-zA-Z/!?]", value), 400, "请使用纯文本，不要插入 HTML 标签。")
    return value


def email_address(value):
    # Local format validation only. Never send the address to external services.
    error = "请填写有效的邮箱地址。"
    check(isinstance(value, str), 400, error)
    value = value.strip(" ")
    local, _, domain = value.partition("@")
    check(len(value) <= 254 and 1 <= len(local) <= 64
          and re.fullmatch(r"[a-zA-Z0-9._-]+", local)
          and not local.startswith(".") and not local.endswith(".") and ".." not in local, 400, error)
    # Exact ASCII host match. Neither subdomains nor IDNA lookalikes qualify.
    check(domain.isascii() and domain.lower() in EMAIL_DOMAINS, 400, "请使用页面列出的邮箱后缀。")
    if domain.lower() == "gmail.com":
        check(re.fullmatch(r"[a-zA-Z0-9.]+", local), 400, error)
    return local + "@" + domain.lower()


def masked_name(email):
    # Old rows can contain private or untrusted free-form names.
    if not email:
        return "匿名"
    local, _, domain = email.partition("@")
    account = local.partition("+")[0]
    first = account[0] if len(account) > 2 and re.match(r"[A-Za-z]", account) else ""
    labels = domain.lower().split(".")
    host = ""
    if (domain.isascii() and len(labels[0]) > 1 and labels[0][0].isalpha()
            and not any(label.startswith("xn--") for label in labels)):
        host = labels[0][0]
    suffix = labels[-1] if labels[-1] in {"com", "net", "org", "cn", "hk", "tw", "io", "edu", "uk"} else "***"
    return first + "***@" + host + "***." + suffix


def load_nicknames():
    path = Path(__file__).with_name("nicknames.json")
    if not path.exists():
        path = path.parent.parent / "src" / "nicknames.json"
    names = json.loads(path.read_text(encoding="utf-8"))
    if not (isinstance(names, list) and len(names) == 100 and all(
        isinstance(name, str) and 0 < len(name) <= 24 and name == " ".join(name.split())
        and name.replace(" ", "").isalnum() for name in names
    ) and len(set(names)) == 100):
        raise RuntimeError("评论昵称表无效。")
    return names


def valid_slug(slug):
    return isinstance(slug, str) and re.fullmatch(r"[a-z0-9-]{1,64}", slug) and slug not in RESERVED


def article(root, slug):
    check(valid_slug(slug), 404, "文章不存在。")
    directory = root / slug
    page = directory / "index.html"
    check(not directory.is_symlink() and not page.is_symlink() and page.is_file(), 404, "文章不存在。")
    with page.open("rb") as f:
        check(b'https://schema.org/BlogPosting' in f.read(65536), 404, "该页面不是文章。")


def client_id(slug, client):
    check(isinstance(client, str) and re.fullmatch(r"[0-9a-f]{32}", client))
    return sha256((slug + ":" + client).encode("ascii")).digest()


def browser_identity(value):
    check(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{32}", value))
    return value


def discriminator(digits):
    return str(secrets.randbelow(10**digits)).zfill(digits)


def positive(value):
    check(type(value) is int and 0 < value < 2**63)
    return value


class Limits:
    """Process-local short-lived counters. Neither addresses nor browser IDs go into logs."""
    def __init__(self):
        self.lock = threading.Lock()
        self.key = secrets.token_bytes(32)
        self.windows = {}

    def take(self, ip, action):
        # Count IPv6 privacy addresses from a single /64 together.
        address = ip.packed if ip.version == 4 else ip.packed[:8]
        tag = hmac.digest(self.key, address, "sha256")
        with self.lock:
            rules = [(60, {"read": 120, "like": 30, "comment": 3}[action])]
            if action == "comment":
                rules.append((3600, 12))
            for seconds, maximum in rules:
                number = int(time.monotonic() // seconds)
                key = (action, seconds)
                if self.windows.get(key, (None,))[0] != number:
                    self.windows[key] = (number, {})
                bucket = self.windows[key][1]
                n = bucket.get(tag, 0)
                check(n < maximum and (n or len(bucket) < 16384), 429, "操作太频繁，请稍后再试。")
                bucket[tag] = n + 1


class Discussion:
    def __init__(self, path, root, keys=(None, None)):
        self.path, self.root = path, root
        self.site_key, self.secret = keys
        self.limits = Limits()
        self.nicknames = load_nicknames()
        with closing(self.connect()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS settings(id INTEGER PRIMARY KEY CHECK(id=1),
                    mode TEXT NOT NULL CHECK(mode IN ('manual','auto')));
                INSERT OR IGNORE INTO settings VALUES(1,'manual');
                CREATE TABLE IF NOT EXISTS closed_comments(slug TEXT PRIMARY KEY) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS comment_quota(day TEXT NOT NULL,
                    tag BLOB NOT NULL CHECK(length(tag)=32), PRIMARY KEY(day,tag)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS comment_sequence(id INTEGER PRIMARY KEY CHECK(id=1),
                    highest INTEGER NOT NULL CHECK(highest>=0));
                CREATE TABLE IF NOT EXISTS likes(slug TEXT, visitor BLOB,
                    PRIMARY KEY(slug,visitor)) WITHOUT ROWID;
                CREATE TABLE IF NOT EXISTS identity_key(id INTEGER PRIMARY KEY CHECK(id=1),
                    salt BLOB NOT NULL CHECK(length(salt)=32));
                CREATE TABLE IF NOT EXISTS identities(id INTEGER PRIMARY KEY,
                    digest BLOB NOT NULL UNIQUE CHECK(length(digest)=32), name TEXT NOT NULL,
                    discriminator TEXT NOT NULL CHECK(length(discriminator) BETWEEN 6 AND 12
                        AND discriminator NOT GLOB '*[^0-9]*'),
                    avatar INTEGER NOT NULL CHECK(avatar BETWEEN 0 AND 5), UNIQUE(name,discriminator));
                CREATE TABLE IF NOT EXISTS comments(id INTEGER PRIMARY KEY, slug TEXT NOT NULL,
                    name TEXT NOT NULL, body TEXT NOT NULL, created TEXT NOT NULL,
                    status TEXT NOT NULL CHECK(status IN ('pending','approved','hidden')),
                    email TEXT, avatar INTEGER NOT NULL CHECK(avatar BETWEEN 0 AND 5),
                    nickname_id INTEGER CHECK(nickname_id BETWEEN 0 AND 99),
                    identity_id INTEGER REFERENCES identities(id),
                    owner_digest BLOB CHECK(length(owner_digest)=32));
                CREATE INDEX IF NOT EXISTS article_comments ON comments(slug,status,id);
                CREATE INDEX IF NOT EXISTS moderation ON comments(status,id);
                CREATE TABLE IF NOT EXISTS spent(token BLOB PRIMARY KEY, expires INTEGER NOT NULL);
            """)
            # Existing comments predate the email field. Keep them and assign a stable avatar once.
            with db:
                db.execute("BEGIN IMMEDIATE")
                db.execute("DELETE FROM comment_quota WHERE day<?", (beijing_day(utc_now()),))
                columns = {row["name"] for row in db.execute("PRAGMA table_info(comments)")}
                if "email" not in columns:
                    db.execute("ALTER TABLE comments ADD COLUMN email TEXT")
                if "avatar" not in columns:
                    db.execute("ALTER TABLE comments ADD COLUMN avatar INTEGER NOT NULL DEFAULT 0 CHECK(avatar BETWEEN 0 AND 5)")
                    db.execute("UPDATE comments SET avatar=abs(random() % 6)")
                if "nickname_id" not in columns:
                    db.execute("ALTER TABLE comments ADD COLUMN nickname_id INTEGER CHECK(nickname_id BETWEEN 0 AND 99)")
                if "identity_id" not in columns:
                    db.execute("ALTER TABLE comments ADD COLUMN identity_id INTEGER REFERENCES identities(id)")
                if "owner_digest" not in columns:
                    db.execute("ALTER TABLE comments ADD COLUMN owner_digest BLOB CHECK(length(owner_digest)=32)")
                db.execute("CREATE INDEX IF NOT EXISTS pending_owner ON comments(slug,owner_digest,id DESC) "
                           "WHERE status='pending'")
                # Existing tables use INTEGER PRIMARY KEY without AUTOINCREMENT.
                # Seed a persistent high-water mark before any deletion is possible.
                db.execute("INSERT INTO comment_sequence VALUES(1,(SELECT COALESCE(MAX(id),0) FROM comments)) "
                           "ON CONFLICT(id) DO UPDATE SET highest=MAX(highest,excluded.highest)")
                db.execute("INSERT OR IGNORE INTO identity_key VALUES(1,?)", (secrets.token_bytes(32),))
                self.salt = db.execute("SELECT salt FROM identity_key WHERE id=1").fetchone()[0]
                # Never infer shared ownership from a legacy email address or public name.
                while rows := db.execute("SELECT id,name,nickname_id,email,avatar FROM comments "
                                         "WHERE identity_id IS NULL LIMIT 256").fetchall():
                    for row in rows:
                        email = row["email"] or ""
                        name = row["name"] if email and row["nickname_id"] is not None else masked_name(email)
                        key, _ = self.author(db, secrets.token_hex(16), email, name, row["avatar"])
                        db.execute("UPDATE comments SET identity_id=? WHERE id=?", (key, row["id"]))

    def connect(self):
        db = sqlite3.connect(self.path, timeout=3)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys=ON")
        return db

    def reserve_comment(self, db, instant, ip, fingerprint, browser):
        # One transaction with the comment. A conflict rolls back every partial reservation.
        day = beijing_day(instant)
        prefix = b"comment-quota\0" + day.encode("ascii") + b"\0"
        db.execute("DELETE FROM comment_quota WHERE day<?", (day,))
        for label, value in ((b"ip", ip.packed), (b"fingerprint", bytes.fromhex(fingerprint)),
                             (b"identity", bytes.fromhex(browser))):
            tag = hmac.digest(self.salt, prefix + label + b"\0" + value, "sha256")
            inserted = db.execute("INSERT INTO comment_quota(day,tag) VALUES(?,?) "
                                  "ON CONFLICT(day,tag) DO NOTHING", (day, tag))
            if not inserted.rowcount:
                raise Refused(429, "每天只能评论一次，请在北京时间零点后再来。", "daily_limit")

    @staticmethod
    def next_comment_id(db):
        # Serialized by the enclosing BEGIN IMMEDIATE, including across restarts.
        highest = db.execute("SELECT highest FROM comment_sequence WHERE id=1").fetchone()[0]
        check(highest < 2**63 - 1, 503, "暂时无法分配评论编号。")
        db.execute("UPDATE comment_sequence SET highest=? WHERE id=1", (highest + 1,))
        return highest + 1

    def owner_digest(self, slug, browser):
        payload = b"comment-owner-v1\0" + slug.encode("ascii") + b"\0" + bytes.fromhex(browser)
        return hmac.digest(self.salt, payload, "sha256")

    def author_digest(self, browser, email, name):
        local, _, domain = email.partition("@")
        if domain.lower() == "gmail.com":
            local = local.replace(".", "")
        normalized = local.casefold().encode() + b"@" + domain.encode("idna").lower()
        payload = b"\0".join((bytes.fromhex(browser), normalized, name.encode("utf-8")))
        return hmac.digest(self.salt, payload, "sha256")

    def author(self, db, browser, email, name, avatar=None):
        # Called inside BEGIN IMMEDIATE. No raw browser ID is retained.
        digest = self.author_digest(browser, email, name)
        row = db.execute("SELECT id,avatar FROM identities WHERE digest=?", (digest,)).fetchone()
        if row:
            return row["id"], row["avatar"]
        if avatar is None:
            avatar = secrets.randbelow(6)
        # A crowded six-digit space can grow without changing previous numbers.
        for digits in range(6, 13):
            for _ in range(20):
                created = db.execute("INSERT INTO identities(digest,name,discriminator,avatar) VALUES(?,?,?,?) "
                                     "ON CONFLICT(name,discriminator) DO NOTHING",
                                     (digest, name, discriminator(digits), avatar))
                if created.rowcount:
                    return created.lastrowid, avatar
        raise Refused(503, "暂时无法分配评论编号，请稍后再试。")

    @staticmethod
    def likes(db, slug):
        return db.execute("SELECT COUNT(*) FROM likes WHERE slug=?", (slug,)).fetchone()[0]

    @staticmethod
    def mode(db):
        return db.execute("SELECT mode FROM settings WHERE id=1").fetchone()[0]

    @staticmethod
    def comments_enabled(db, slug):
        return db.execute("SELECT 1 FROM closed_comments WHERE slug=?", (slug,)).fetchone() is None

    def require_comments(self, db, slug):
        check(self.comments_enabled(db, slug), 409, "这篇文章已关闭评论。")

    def listing(self, db, before, status, slug=None, visitor=None):
        fields = COMMENT_FIELDS
        if slug is None:
            fields += ",c.slug,c.status,c.email"
        where, args = ["1"], []
        if status != "all":
            where.append("status=?")
            args.append(status)
        if slug:
            where.append("slug=?")
            args.append(slug)
        if before is not None:
            where.append("c.id<?")
            args.append(positive(before))
        sql = ("SELECT " + fields + " FROM comments c JOIN identities i ON i.id=c.identity_id WHERE "
               + " AND ".join(where) + " ORDER BY c.id DESC LIMIT ?")
        rows = [dict(row) for row in db.execute(sql, [*args, PAGE + 1])]
        result = dict(comments=rows[:PAGE], more=len(rows) > PAGE, mode=self.mode(db))
        if slug:
            result["commentsEnabled"] = self.comments_enabled(db, slug)
            if result["commentsEnabled"]:
                result["siteKey"] = self.site_key
                result["allowedDomains"] = EMAIL_DOMAINS
            result["likes"] = self.likes(db, slug)
            if visitor is not None:
                result["liked"] = db.execute("SELECT 1 FROM likes WHERE slug=? AND visitor=?",
                                             (slug, client_id(slug, visitor))).fetchone() is not None
        else:
            result["siteKey"] = self.site_key
            counts = dict.fromkeys(STATES, 0)
            counts.update(db.execute("SELECT status,COUNT(*) FROM comments GROUP BY status"))
            result["counts"] = counts
        return result

    def mine(self, db, slug, data):
        check(data.keys() <= {"action", "slug", "identity", "before"})
        browser = browser_identity(data.get("identity"))
        last = positive(data["before"]) - 1 if "before" in data else 2**63 - 1
        owner = self.owner_digest(slug, browser)

        # Legacy comments lack owner_digest. Check the original author HMAC using
        # only stored email/name, on this read connection, without changing any row.
        def legacy_owner(email, name, digest):
            return bool(email) and hmac.compare_digest(self.author_digest(browser, email, name), digest)

        db.create_function("legacy_owner", 3, legacy_owner)
        # Separate index lookups avoid scanning other readers' new pending comments.
        select = ("SELECT " + COMMENT_FIELDS + " FROM comments c INDEXED BY pending_owner "
                  "JOIN identities i ON i.id=c.identity_id "
                  "WHERE c.status='pending' AND c.slug=? AND c.id<=? ")
        sql = (select + "AND c.owner_digest=? UNION ALL "
               + select + "AND c.owner_digest IS NULL AND legacy_owner(c.email,i.name,i.digest) "
               "ORDER BY id DESC LIMIT ?")
        rows = [dict(row) for row in db.execute(sql, (slug, last, owner, slug, last, PAGE + 1))]
        return {"pending": rows[:PAGE], "more": len(rows) > PAGE}

    def public(self, ip, action, data, visitor=None):
        check(action in ("read", "mine", "like", "comment"))
        self.limits.take(ip, "read" if action == "mine" else action)
        slug = data.get("slug")
        article(self.root, slug)
        if action == "comment":
            with closing(self.connect()) as db:
                self.require_comments(db, slug)
            email = email_address(data.get("email"))
            browser = browser_identity(data.get("identity"))
            fingerprint = data.get("fingerprint")
            check(isinstance(fingerprint, str) and re.fullmatch(r"[0-9a-f]{64}", fingerprint))
            nickname = data.get("nicknameId")
            if "nicknameId" in data:
                check(type(nickname) is int and 0 <= nickname < len(self.nicknames), 400, "请选择有效的随机昵称。")
                name = self.nicknames[nickname]
            else:
                name = masked_name(email)
            body = comment_body(data.get("body"))
            if self.secret:
                token = data.get("token")
                check(verify(self.secret, token, slug), 403, "人机验证未通过，请重试。")
                article(self.root, slug)
        with closing(self.connect()) as db, db:
            if action == "read":
                db.execute("BEGIN")
                return self.listing(db, data.get("before"), "approved", slug, visitor)
            if action == "mine":
                return self.mine(db, slug, data)
            if action == "like":
                who = client_id(slug, data.get("client"))
                liked = data.get("liked")
                check(type(liked) is bool)
                sql = "INSERT OR IGNORE INTO likes VALUES(?,?)" if liked else "DELETE FROM likes WHERE slug=? AND visitor=?"
                db.execute(sql, (slug, who))
                return dict(likes=self.likes(db, slug), liked=liked)
            db.execute("BEGIN IMMEDIATE")
            # The author may have closed comments while Siteverify was in progress.
            self.require_comments(db, slug)
            if self.secret:
                # Reject simultaneous redemptions even before Siteverify's replay state converges.
                now = int(time.time())
                db.execute("DELETE FROM spent WHERE expires<=?", (now,))
                new = db.execute("INSERT OR IGNORE INTO spent VALUES(?,?)",
                                 (sha256(token.encode("ascii")).digest(), now + 360))
                check(new.rowcount, 403, "验证已使用，请重新验证。")
            status = "pending" if self.mode(db) == "manual" else "approved"
            instant = utc_now()
            self.reserve_comment(db, instant, ip, fingerprint, browser)
            created = instant.isoformat(timespec="seconds")
            key, avatar = self.author(db, browser, email, name)
            db.execute("INSERT INTO comments(id,slug,name,body,created,status,email,avatar,nickname_id,identity_id,"
                       "owner_digest) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                       (self.next_comment_id(db), slug, name, body, created, status, email, avatar, nickname, key,
                        self.owner_digest(slug, browser)))
            return {"status": status}

    def admin(self, data):
        action = data.get("action")
        with closing(self.connect()) as db, db:
            if action == "commentPolicy":
                # Drafts may set this policy before their first publication.
                slug = data.get("slug")
                check(valid_slug(slug))
                if "enabled" in data:
                    enabled = data["enabled"]
                    check(type(enabled) is bool)
                    if enabled:
                        db.execute("DELETE FROM closed_comments WHERE slug=?", (slug,))
                    else:
                        db.execute("INSERT OR IGNORE INTO closed_comments(slug) VALUES(?)", (slug,))
                return {"enabled": self.comments_enabled(db, slug)}
            if action == "list":
                status = data.get("status", "pending")
                check(status in (*STATES, "all"))
                db.execute("BEGIN")
                return self.listing(db, data.get("before"), status)
            if action == "mode":
                mode = data.get("mode")
                check(mode in ("auto", "manual"))
                db.execute("UPDATE settings SET mode=? WHERE id=1", (mode,))
            elif action == "delete":
                target = positive(data.get("id"))
                created = data.get("created")
                check(isinstance(created, str) and 0 < len(created) <= 64)
                db.execute("BEGIN IMMEDIATE")
                row = db.execute("SELECT created FROM comments WHERE id=?", (target,)).fetchone()
                check(row is not None, 404, "评论不存在。")
                check(row["created"] == created, 409, "评论已变化，请刷新后重试。")
                db.execute("DELETE FROM comments WHERE id=?", (target,))
            else:
                status = data.get("status")
                check(action == "moderate" and status in STATES)
                updated = db.execute("UPDATE comments SET status=? WHERE id=?", (status, positive(data.get("id"))))
                check(updated.rowcount, 404, "评论不存在。")
            return {"ok": True}


def peer_uid(connection):
    if not hasattr(socket, "SO_PEERCRED") or connection.family != socket.AF_UNIX:
        return None
    data = connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize("=iII"))
    return struct.unpack("=iII", data)[1]


class Handler(BaseHTTPRequestHandler):
    timeout = 5

    def log_message(self, *args):
        pass

    def respond(self, code, value):
        body = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        body = body.replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e").encode("utf-8")
        self.send_response_only(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("CDN-Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Robots-Tag", "noindex, nofollow")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_error(self, code, *args, **kwargs):
        self.respond(code, {"error": "请求无效。"})

    def one(self, name):
        values = self.headers.get_all(name, [])
        check(len(values) <= 1)
        return values[0] if values else None

    def payload(self):
        mime = self.one("Content-Type") or ""
        check(mime.split(";")[0].strip().lower() == "application/json", 415, "请发送 JSON 数据。")
        length = self.one("Content-Length") or ""
        check(re.fullmatch(r"[0-9]{1,10}", length))
        check(0 < int(length) <= 16384, 413, "请求体过大。")
        raw = self.rfile.read(int(length))
        check(len(raw) == int(length))
        data = json.loads(raw.decode("utf-8"))
        check(isinstance(data, dict))
        return data

    def dispatch(self):
        check("Transfer-Encoding" not in self.headers)
        blog = self.server.discussion
        if self.path == "/admin":
            uid = peer_uid(self.connection)
            check(self.command == "POST" and uid is not None and uid == self.server.writer,
                  403, "只能在写作台管理评论。")
            return blog.admin(self.payload())
        path, sep, query = self.path.partition("?")
        check(path == PUBLIC, 404, "接口不存在。")
        origin = self.one("Origin")
        check(origin == "https://" + SITE or (self.command == "GET" and origin is None),
              403, "请从博客原文操作。")
        check(self.one("Sec-Fetch-Site") in (None, "same-origin", "none"), 403, "请从博客原文操作。")
        address = self.one("CF-Connecting-IP")
        check(address and "%" not in address, 403, "请通过博客访问。")
        try:
            ip = ipaddress.ip_address(address)
        except ValueError:
            raise Refused(403, "请通过博客访问。") from None
        ip = getattr(ip, "ipv4_mapped", None) or ip
        if self.command == "GET":
            check(self.one("Content-Length") in (None, "0"))
            params = parse_qs(query, keep_blank_values=True, strict_parsing=True, max_num_fields=2)
            check(all(k in ("slug", "before") and len(v) == 1 for k, v in params.items()))
            data = {k: v[0] for k, v in params.items()}
            if "before" in data:
                check(re.fullmatch(r"[1-9][0-9]{0,18}", data["before"]))
                data["before"] = int(data["before"])
            return blog.public(ip, "read", data, self.one("X-Visitor"))
        check(not sep)
        data = self.payload()
        check(data.get("action") in ("like", "comment", "mine"))
        return blog.public(ip, data["action"], data)

    def do_GET(self):
        try:
            result = self.dispatch()
        except Refused as e:
            error = {"error": e.message}
            if e.code:
                error["code"] = e.code
            return self.respond(e.status, error)
        except (ValueError, RecursionError):
            return self.send_error(400)
        except (sqlite3.Error, OSError):
            return self.respond(503, {"error": "评论服务暂时不可用。"})
        self.respond(200, result)

    do_POST = do_GET


class Server(socketserver.ThreadingMixIn, socketserver.TCPServer):
    # No TCP fallback. Tests override address_family where AF_UNIX is unavailable.
    address_family = getattr(socket, "AF_UNIX", None)
    daemon_threads = True
    request_queue_size = 64

    def __init__(self, address, discussion, writer):
        self.discussion, self.writer = discussion, writer
        self.slots = threading.BoundedSemaphore(12)
        super().__init__(address, Handler)

    def process_request(self, request, address):
        if not self.slots.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, address):
        try:
            super().process_request_thread(request, address)
        finally:
            self.slots.release()

    def handle_error(self, request, client_address):
        pass


if __name__ == "__main__":
    import pwd
    os.umask(0o077)
    endpoint = Path(os.environ["RUNTIME_DIRECTORY"]) / "api.sock"
    db = Path(os.environ["STATE_DIRECTORY"]) / "discussion.sqlite3"
    service = Discussion(db, Path(os.environ["BLOG_PUBLIC"]), configured_keys())
    endpoint.unlink(missing_ok=True)
    with Server(str(endpoint), service, pwd.getpwnam("ubuntu").pw_uid) as server:
        endpoint.chmod(0o660)
        server.serve_forever()
