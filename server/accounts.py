"""登录和账号。密码只存 bcrypt 结果，登录凭证只存哈希，都在 studio.db 里。

不开放注册：成员由管理员在网页上新增。第一个管理员，或者管理员忘了密码，在服务器上运行：
    python3 accounts.py admin 登录名
从影策搬账号（只能在还没有账号时用），标准输入是账号的 JSON 数组：
    python3 accounts.py import < 账号.json
"""
from __future__ import annotations

import hashlib
import re
import secrets
import sqlite3
import threading
import time
import uuid
from typing import Any

import bcrypt

from service import APIError

COOKIE = "studio_session"
ROUNDS = 10                 # 和从影策搬来的一致，两种账号验证起来一样快
LIFE = 30 * 86400           # 登录保持 30 天，过了一半还在用就续上
TRY_WINDOW = 600            # 10 分钟内
TRY_USER, TRY_IP = 10, 40   # 同一地址对同一个登录名、对所有登录名最多错几次

_ready: set[str] = set()
_hashing = threading.BoundedSemaphore(2)
_tries: dict[Any, list[float]] = {}
_tries_lock = threading.Lock()


def check_username(value: Any) -> str:
    value = value.strip() if isinstance(value, str) else ""
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,32}", value):
        raise APIError(400, "bad_request", "登录名用 3 到 32 位字母、数字、下划线或连字符")
    return value


def check_password(value: Any) -> str:
    if not isinstance(value, str) or len(value) < 8:
        raise APIError(400, "bad_request", "密码至少 8 位")
    if len(value.encode("utf-8", "replace")) > 72:
        raise APIError(400, "bad_request", "密码太长，最多 72 个英文字符，或 24 个汉字")
    if "\0" in value or value.encode("utf-8", "replace").decode() != value:
        raise APIError(400, "bad_request", "密码里有不能用的字符")
    return value


def _bcrypt(work, *args):
    """算一次要几十毫秒的 CPU，同时最多两个，别把服务器占满。"""
    if not _hashing.acquire(timeout=10):
        raise APIError(503, "busy", "现在登录的人有点多，请稍后再试")
    try:
        return work(*args)
    finally:
        _hashing.release()


def _hash(password: str) -> str:
    return _bcrypt(bcrypt.hashpw, password.encode(), bcrypt.gensalt(ROUNDS)).decode()


NOBODY = f"$2b${ROUNDS}$" + "." * 53   # 没有这个人时也照样算一次，免得从快慢看出有没有


def _matches(password: Any, hashed: str | None) -> bool:
    raw = password.encode("utf-8", "replace") if isinstance(password, str) else b""
    if not raw or len(raw) > 72 or b"\0" in raw:
        return False
    return _bcrypt(bcrypt.checkpw, raw, (hashed or NOBODY).encode()) and hashed is not None


def _attempt(ip: str, username: str):
    """先记一次，答对了再划掉：同时来很多个也绕不过去。"""
    now, keys = time.time(), (((ip, username.lower()), TRY_USER), ((ip,), TRY_IP))
    with _tries_lock:
        for key in [k for k, v in _tries.items() if v[-1] < now - TRY_WINDOW]:
            del _tries[key]
        for key, most in keys:
            recent = [t for t in _tries.get(key, ()) if t >= now - TRY_WINDOW]
            if len(recent) >= most:
                wait = max(1, int(recent[-most] + TRY_WINDOW - now + 59) // 60)
                raise APIError(429, "too_many_tries", f"密码错了太多次，请 {wait} 分钟后再试")
        for key, _ in keys:
            _tries.setdefault(key, []).append(now)

    def undo():
        with _tries_lock:
            for key, _ in keys:
                if now in _tries.get(key, ()):
                    _tries[key].remove(now)
                    if not _tries[key]:
                        del _tries[key]
    return undo


def _digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def token_in(cookie_header: str | None) -> str | None:
    found = re.search(rf"(?:^|;)\s*{COOKIE}=([A-Za-z0-9_-]{{43}})\s*(?:;|$)", cookie_header or "")
    return found.group(1) if found else None


def set_cookie(token: str | None, secure: bool) -> str:
    """token 为 None 时清掉。"""
    return f"{COOKIE}={token or ''}; Path=/; Max-Age={LIFE if token else 0}; HttpOnly; SameSite=Lax" + ("; Secure" if secure else "")


class Accounts:
    def __init__(self, db):
        self.db = db
        key = str(db.db_path)
        if key not in _ready:
            with db._lock, db._conn() as con:
                con.execute("""CREATE TABLE IF NOT EXISTS accounts (
                    id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL,
                    role TEXT NOT NULL, status TEXT NOT NULL, password_hash TEXT NOT NULL,
                    created_at INTEGER NOT NULL, last_login_at INTEGER)""")
                con.execute("""CREATE TABLE IF NOT EXISTS logins (
                    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL)""")
                con.execute("CREATE INDEX IF NOT EXISTS idx_logins_user ON logins(user_id)")
            _ready.add(key)

    def _all(self, sql: str, *args: Any) -> list[dict[str, Any]]:
        with self.db._lock, self.db._conn() as con:
            return [dict(r) for r in con.execute(sql, args)]

    # ---------- 账号 ----------
    def all(self) -> list[dict[str, Any]]:
        return self._all("SELECT id, username, name, role, status, last_login_at FROM accounts")

    def get(self, user_id: str) -> dict[str, Any]:
        found = self._all("SELECT id, username, name, role, status, last_login_at FROM accounts WHERE id = ?", user_id)
        if not found:
            raise APIError(404, "not_found", "没有这个成员，请刷新后再看")
        return found[0]

    def create(self, username: str, name: str, password: str, *, role: str = "user", status: str = "disabled") -> dict[str, Any]:
        uid, hashed = uuid.uuid4().hex, _hash(check_password(password))
        try:
            with self.db._lock, self.db._conn() as con:
                con.execute("INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, ?, NULL)",
                            (uid, check_username(username), name, role, status, hashed, int(time.time() * 1000)))
        except sqlite3.IntegrityError as e:
            raise APIError(409, "username_taken", "这个登录名已经有人用了") from e
        return self.get(uid)

    def update(self, user_id: str, *, name: str | None = None, password: str | None = None, status: str | None = None, was: str | None = None) -> None:
        """改密码或停用时，这个人所有设备上的登录一起失效。was 是核对过的旧哈希：期间被别人改过就不写。"""
        fields = {k: v for k, v in (("name", name), ("status", status)) if v is not None}
        if password is not None:
            fields["password_hash"] = _hash(check_password(password))
        if not fields:
            return
        with self.db._lock, self.db._conn() as con:
            done = con.execute(f"UPDATE accounts SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ? AND password_hash = COALESCE(?, password_hash)",
                               (*fields.values(), user_id, was)).rowcount
            if was and not done:
                raise APIError(409, "password_changed", "密码刚刚被改过，请重新登录后再试")
            if password is not None or status not in (None, "active"):
                con.execute("DELETE FROM logins WHERE user_id = ?", (user_id,))

    # ---------- 登录 ----------
    def login(self, username: Any, password: Any, ip: str) -> str:
        username = username.strip() if isinstance(username, str) else ""
        undo = _attempt(ip, username)
        found = self._all("SELECT id, status, password_hash FROM accounts WHERE username = ?", username)
        if not found and not self._all("SELECT 1 FROM accounts LIMIT 1"):
            undo()
            raise APIError(503, "no_accounts", "还没有管理员账号，请先在服务器上运行 python3 accounts.py admin 登录名")
        account = found[0] if found else {}
        if not _matches(password, account.get("password_hash")):
            raise APIError(401, "wrong_password", "用户名或密码不对")
        undo()
        if account["status"] != "active":
            raise APIError(403, "account_disabled", "这个账号已经停用，请联系管理员")
        token, now = secrets.token_urlsafe(32), int(time.time())
        with self.db._lock, self.db._conn() as con:
            con.execute("DELETE FROM logins WHERE expires_at <= ?", (now,))
            # 验证密码要一会儿，期间可能刚被停用或改了密码
            made = con.execute("INSERT INTO logins SELECT ?, id, ? FROM accounts WHERE id = ? AND status = 'active' AND password_hash = ?",
                               (_digest(token), now + LIFE, account["id"], account["password_hash"])).rowcount
            if made:
                con.execute("UPDATE accounts SET last_login_at = ? WHERE id = ?", (now * 1000, account["id"]))
        if not made:
            raise APIError(401, "wrong_password", "账号刚刚被改过，请重新登录")
        return token

    def user_of(self, token: str | None) -> dict[str, Any] | None:
        if not token:
            return None
        found = self._all("SELECT a.id, a.username, a.name, a.role, l.expires_at FROM logins l JOIN accounts a ON a.id = l.user_id "
                          "WHERE l.token_hash = ? AND l.expires_at > ? AND a.status = 'active'", _digest(token), int(time.time()))
        if not found:
            return None
        a = found[0]
        admin = a["role"] == "admin"
        return {"id": a["id"], "username": a["username"], "displayName": a["name"], "role": "admin" if admin else "friend", "isAdmin": admin}

    def renew(self, token: str) -> bool:
        """过了一半才续，不用每次都写库。"""
        now = int(time.time())
        with self.db._lock, self.db._conn() as con:
            return con.execute("UPDATE logins SET expires_at = ? WHERE token_hash = ? AND expires_at > ? AND expires_at < ?",
                               (now + LIFE, _digest(token), now, now + LIFE // 2)).rowcount > 0

    def logout(self, token: str | None) -> None:
        if token:
            with self.db._lock, self.db._conn() as con:
                con.execute("DELETE FROM logins WHERE token_hash = ?", (_digest(token),))

    def change_password(self, user: dict[str, Any], current: Any, new: Any, ip: str) -> None:
        check_password(new)
        undo = _attempt(ip, user["username"])
        was = self._all("SELECT password_hash FROM accounts WHERE id = ?", user["id"])[0]["password_hash"]
        if not _matches(current, was):
            raise APIError(401, "wrong_password", "当前密码不正确")
        undo()
        self.update(user["id"], password=new, was=was)

    # ---------- 命令行 ----------
    def set_admin(self, username: str, password: str) -> str:
        found = self._all("SELECT id, role FROM accounts WHERE username = ?", check_username(username))
        if not found:
            self.create(username, username, password, role="admin", status="active")
            return "管理员建好了"
        if found[0]["role"] != "admin":
            raise APIError(400, "bad_request", "这个登录名是普通成员，请在网页的“账号管理”里改")
        self.update(found[0]["id"], password=password, status="active")
        return "管理员密码改好了，原来的登录都已退出"

    def bring_in(self, rows: list[dict[str, Any]]) -> int:
        """整批搬进来，有一条不对就都不写。"""
        ready = []
        for r in rows:
            if not (re.fullmatch(r"[A-Za-z0-9_-]{1,64}", r["id"]) and r["username"] and r["role"] in ("admin", "user") and r["status"] in ("active", "disabled")
                    and re.fullmatch(r"\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}", r["password_hash"])):
                raise ValueError("有账号的内容不对，一个都没有搬")
            ready.append((r["id"], r["username"], r.get("name") or r["username"], r["role"], r["status"], r["password_hash"],
                          int(r.get("created_at") or time.time() * 1000), r.get("last_login_at") and int(r["last_login_at"])))
        if not any(r[3] == "admin" and r[4] == "active" for r in ready):
            raise ValueError("名单里没有能用的管理员，一个都没有搬")
        with self.db._lock, self.db._conn() as con:
            if con.execute("SELECT 1 FROM accounts LIMIT 1").fetchone():
                raise ValueError("已经有账号了，不能再整批搬")
            con.executemany("INSERT INTO accounts VALUES (?, ?, ?, ?, ?, ?, ?, ?)", ready)
        return len(ready)


def main(argv: list[str]) -> int:
    import getpass
    import json
    import os
    import sys
    from pathlib import Path

    from db import StudioDB
    if not (argv[:1] == ["import"] and len(argv) == 1 or argv[:1] == ["admin"] and len(argv) == 2):
        print(__doc__)
        return 2
    accounts = Accounts(StudioDB(Path(os.environ.get("STUDIO_ADAPTER_DATA", "/var/lib/studio-adapter")) / "studio.db"))
    try:
        if argv[0] == "import":
            print("搬好了", accounts.bring_in(json.load(sys.stdin)), "个账号")
        elif sys.stdin.isatty():
            check_username(argv[1])
            password = getpass.getpass("新密码（至少 8 位，输入时不显示）：")
            if password != getpass.getpass("再输一次："):
                raise ValueError("两次输入的不一样")
            print(accounts.set_admin(argv[1], password))
        else:
            print(accounts.set_admin(argv[1], sys.stdin.readline().rstrip("\r\n")))
    except (APIError, ValueError, KeyError, TypeError) as e:
        print("没有办成：", e if isinstance(e, (APIError, ValueError)) else "名单的格式不对", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    import sys
    raise SystemExit(main(sys.argv[1:]))
