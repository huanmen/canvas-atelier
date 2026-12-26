"""账号管理：成员账号、显卡令牌、每日限额，以及清除已删除成员的数据。

登录账号由影策保管，这里带着管理员自己的登录状态去调它的管理接口。
显卡令牌和每月总额度由显卡网关保管。限额、删除标记和令牌副本存在本服务的 members 表。
"""
from __future__ import annotations

import hashlib
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

from service import APIError
from workflows import is_shared_source

BEIJING = timezone(timedelta(hours=8))
DEFAULTS = {"gpu": 30, "api": 10}
KIND_NAME = {"gpu": "共享显卡", "api": "公益接口"}
MAX_DAILY = 100000

_ready: set[str] = set()
_change = threading.RLock()     # 改账号要跨三处，一次只做一件
_count = threading.Lock()
_pending: dict[tuple[str, str], int] = {}  # 已放行、还没写进任务表的张数


def kind_of(source: str) -> str | None:
    if is_shared_source(source):
        return "gpu"
    return "api" if source.startswith("public:") else None


def day_start_ms() -> int:
    return int(datetime.now(BEIJING).replace(hour=0, minute=0, second=0, microsecond=0).timestamp() * 1000)


def _millis(value: Any) -> int | None:
    try:
        # Go 会给出九位小数，datetime 只认六位
        return int(datetime.fromisoformat(re.sub(r"(\.\d{6})\d+", r"\1", value).replace("Z", "+00:00")).timestamp() * 1000)
    except (TypeError, ValueError):
        return None


def _bad(message: str) -> APIError:
    return APIError(400, "bad_request", message)


def _name(value: Any) -> str:
    value = value.strip() if isinstance(value, str) else ""
    if not 1 <= len(value) <= 40:
        raise _bad("名字要填，最多 40 个字")
    return value


def _password(value: Any) -> str:
    if not isinstance(value, str) or len(value) < 8:
        raise _bad("密码至少 8 位")
    if len(value.encode()) > 72:
        raise _bad("密码太长，最多 72 个英文字符，或 24 个汉字")
    return value


def _daily(value: Any) -> int | None:
    if value is None:
        return None
    if type(value) is not int or not 0 <= value <= MAX_DAILY:
        raise _bad("每日张数请填 0 或更大的整数，留空表示不限")
    return value


class Members:
    def __init__(self, db, secrets: dict[str, Any], gate: Callable, yingce: str, data: Path, assets: Path, works: Path):
        self.db, self.secrets, self.gate, self.yingce = db, secrets, gate, yingce
        self.data, self.assets, self.works = data, assets, works
        key = str(db.db_path)
        if key not in _ready:
            with db._lock, db._conn() as con:
                con.execute("""CREATE TABLE IF NOT EXISTS members (
                    user_id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE,
                    gpu_daily INTEGER, api_daily INTEGER,
                    gate_email TEXT, gate_token TEXT, deleted_at INTEGER, purged_at INTEGER)""")
            _ready.add(key)

    # ---------- 本地记录 ----------
    def _row(self, user_id: str) -> dict[str, Any] | None:
        with self.db._lock, self.db._conn() as con:
            row = con.execute("SELECT * FROM members WHERE user_id = ?", (user_id,)).fetchone()
            return dict(row) if row else None

    def _save(self, account: dict[str, Any], **fields: Any) -> None:
        """没有记录时先按默认限额建一条。"""
        limits = self.limits(account)
        with self.db._lock, self.db._conn() as con:
            con.execute("INSERT OR IGNORE INTO members (user_id, username, gpu_daily, api_daily) VALUES (?, ?, ?, ?)",
                        (account["id"], account["username"], limits["gpu"], limits["api"]))
            if fields:
                con.execute(f"UPDATE members SET {', '.join(f'{k} = ?' for k in fields)} WHERE user_id = ?",
                            (*fields.values(), account["id"]))

    def limits(self, user: dict[str, Any]) -> dict[str, int | None]:
        row = self._row(user["id"])
        if row:
            return {"gpu": row["gpu_daily"], "api": row["api_daily"]}
        # 管理员没设过就不限
        return {"gpu": None, "api": None} if user.get("role") == "admin" else dict(DEFAULTS)

    def token(self, username: str) -> str | None:
        """空字符串表示已经收回，不能再退回到旧配置里的那一个。"""
        with self.db._lock, self.db._conn() as con:
            row = con.execute("SELECT gate_token FROM members WHERE username = ?", (username,)).fetchone()
        if row and row["gate_token"] is not None:
            return row["gate_token"] or None
        token = (self.secrets.get("comfy_tokens") or {}).get(username)
        return str(token) if token else None

    # ---------- 每日限额 ----------
    def used_today(self, user_id: str) -> dict[str, int]:
        used = {"gpu": 0, "api": 0}
        with self.db._lock, self.db._conn() as con:
            for row in con.execute("SELECT source, COUNT(*) AS n FROM jobs WHERE user_id = ? AND created_at >= ? "
                                   "AND status NOT IN ('failed', 'cancelled') GROUP BY source", (user_id, day_start_ms())):
                kind = kind_of(row["source"])
                if kind:
                    used[kind] += row["n"]
        return used

    def quota(self, user: dict[str, Any]) -> dict[str, Any]:
        limits, used = self.limits(user), self.used_today(user["id"])
        return {kind: {"used": used[kind], "limit": limits[kind]} for kind in used}

    def reserve(self, user: dict[str, Any], kind: str, count: int = 1) -> Callable[..., Any]:
        """占几张名额，返回释放函数。release(写入) 把一张写进任务表并放掉它占的名额，最后 release() 放掉剩下的。

        写入和放掉要一起做：分开的话，别的请求可能把同一张算两次。
        """
        limit = self.limits(user)[kind]
        if limit is None:
            return lambda write=None: write() if write else None
        if limit == 0:
            raise APIError(403, "quota_closed", f"管理员没有给你开放{KIND_NAME[kind]}")
        key = (user["id"], kind)
        with _count:
            left = limit - self.used_today(user["id"])[kind] - _pending.get(key, 0)
            if left <= 0:
                raise APIError(429, "quota_used", f"今天的{KIND_NAME[kind]}张数用完了（每天 {limit} 张），北京时间 0 点后可以继续")
            if left < count:
                raise APIError(429, "quota_short", f"今天的{KIND_NAME[kind]}还能画 {left} 张，不够一次出 {count} 张")
            _pending[key] = _pending.get(key, 0) + count
        held = [count]

        def release(write: Callable[[], Any] | None = None) -> Any:
            with _count:
                done = write() if write else None
                n = 1 if write else held[0]
                held[0] -= n
                _pending[key] -= n
                return done
        return release

    # ---------- 影策 ----------
    def _accounts_api(self, cookie: str, method: str, path: str, body: dict[str, Any] | None = None) -> dict[str, Any]:
        req = urllib.request.Request(
            self.yingce + "/api/admin/users" + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Cookie": cookie, "Accept": "application/json", "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return json.loads(resp.read()).get("data") or {}
        except urllib.error.HTTPError as e:
            try:
                message = json.loads(e.read()).get("msg")
            except (ValueError, AttributeError):
                message = None
            # 401 会让网页以为登录过期，只有真的过期才原样返回
            if e.code == 401:
                raise APIError(401, "unauthorized", "登录已过期，请重新登录") from e
            if isinstance(message, str) and re.search("[\u4e00-\u9fff]", message) and e.code < 500:
                raise APIError(400, "account_refused", message) from e
            raise APIError(502, "accounts_failed", "登录服务没有办成，请稍后再试") from e
        except (OSError, ValueError) as e:
            raise APIError(502, "accounts_unavailable", "登录服务没有回应，请稍后再试") from e

    def _accounts(self, cookie: str) -> list[dict[str, Any]]:
        found, page = [], 1
        while True:
            data = self._accounts_api(cookie, "GET", f"?limit=100&page={page}")
            users = data.get("users") or []
            found += users
            if not users or len(found) >= int(data.get("total") or 0):
                return found
            page += 1

    def _account(self, cookie: str, user_id: str) -> dict[str, Any]:
        for account in self._accounts(cookie):
            if account["id"] == user_id:
                return account
        raise APIError(404, "not_found", "没有这个成员，请刷新后再看")

    # ---------- 显卡网关 ----------
    def _gate(self, admin: dict[str, Any], method: str, path: str, body: dict[str, Any] | None = None, timeout: int = 25) -> dict[str, Any]:
        token = self.token(admin["username"])
        if not token:
            raise APIError(502, "no_token", "管理员的显卡令牌没有配置")
        try:
            status, raw, _ = self.gate(method, "/_gate/" + path, token, json_body=body, timeout=timeout)
            data = json.loads(raw) if status == 200 else None
        except (OSError, ValueError) as e:
            raise APIError(502, "gate_unavailable", "显卡网关没有回应，请稍后再试") from e
        if not isinstance(data, dict):
            raise APIError(502, "gate_failed", f"显卡网关没有办成（{status}），请稍后再试")
        return data

    def _email(self, account: dict[str, Any]) -> str:
        """网关按邮箱认人。原来的成员沿用已有的身份，以前的图才不会丢。"""
        row = self._row(account["id"])
        if row and row["gate_email"]:
            return row["gate_email"]
        token = self.token(account["username"])
        email = f"{account['username'].lower()}@studio.local"
        if token:
            try:
                status, raw, _ = self.gate("GET", "/_gate/live", token, timeout=10)
                email = json.loads(raw)["you"]["email"] if status == 200 else None
            except (OSError, ValueError, KeyError, TypeError):
                email = None
            if not email:
                raise APIError(502, "gate_unavailable", "显卡网关没有回应，请稍后再试")
        self._save(account, gate_email=email)
        return email

    def _member_path(self, account: dict[str, Any], what: str) -> str:
        return f"members/{urllib.parse.quote(self._email(account), safe='@')}/{what}"

    def _activate(self, admin, cookie, account) -> None:
        """先配好令牌和限额，最后才放行登录。"""
        path = self._member_path(account, "token")
        self._save(account, gate_token=self._gate(admin, "POST", path)["token"])
        self._gate(admin, "PUT", self._member_path(account, "limit"), {"daily": self.limits(account)["gpu"]})
        self._accounts_api(cookie, "PATCH", "/" + account["id"], {"status": "active"})
        self._save(account, deleted_at=None, purged_at=None)

    def _revoke(self, admin, account) -> None:
        """收回显卡令牌，停掉还没画完的任务。"""
        if self.token(account["username"]):
            self._gate(admin, "DELETE", self._member_path(account, "token"))
            self._save(account, gate_token="")
        with self.db._lock, self.db._conn() as con:
            con.execute("UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE user_id = ? AND status IN ('queued', 'running')",
                        (int(time.time() * 1000), account["id"]))

    def _try_revoke(self, admin, account) -> None:
        """登录已经关掉了，令牌没收回不算失败：下次打开成员列表时再收一次。"""
        try:
            self._revoke(admin, account)
        except APIError:
            pass

    # ---------- 管理员操作 ----------
    def overview(self, admin: dict[str, Any], cookie: str) -> dict[str, Any]:
        members = []
        for account in self._accounts(cookie):
            row = self._row(account["id"]) or {}
            active = account.get("status") == "active"
            if row.get("purged_at") and not active:
                continue
            if not active and self.token(account["username"]):
                self._try_revoke(admin, account)
            with self.db._lock, self.db._conn() as con:
                canvases = con.execute("SELECT COUNT(*) FROM canvases WHERE user_id = ?", (account["id"],)).fetchone()[0]
                images = con.execute("SELECT COUNT(*) FROM jobs WHERE user_id = ? AND status = 'done'", (account["id"],)).fetchone()[0]
            limits, used = self.limits(account), self.used_today(account["id"])
            members.append({
                "id": account["id"], "username": account["username"], "name": account.get("displayName") or account["username"],
                "role": "admin" if account.get("role") == "admin" else "friend",
                "status": "active" if active else "deleted" if row.get("deleted_at") else "disabled",
                "lastLoginAt": _millis(account.get("lastLoginAt")),
                "gpuDaily": limits["gpu"], "apiDaily": limits["api"], "gpuToday": used["gpu"], "apiToday": used["api"],
                "canvases": canvases, "images": images,
            })
        order = {"active": 0, "disabled": 1, "deleted": 2}
        members.sort(key=lambda m: (order[m["status"]], m["role"] != "admin", m["username"].lower()))
        try:
            budget = self._gate(admin, "GET", "budget", timeout=8)
        except APIError:
            budget = None
        return {"members": members, "monthly": budget and {"used": budget["used"], "limit": budget["limit"]}}

    def set_monthly(self, admin: dict[str, Any], body: dict[str, Any]) -> None:
        value = body.get("limit")
        if type(value) is not int or not 1 <= value <= 10000:
            raise _bad("每月总额度请填 1 到 10000 的整数")
        self._gate(admin, "PUT", "budget", {"limit": value})

    def create(self, admin: dict[str, Any], cookie: str, body: dict[str, Any]) -> None:
        username = body.get("username").strip() if isinstance(body.get("username"), str) else ""
        if not re.fullmatch(r"[A-Za-z0-9_-]{3,32}", username):
            raise _bad("登录名用 3 到 32 位字母、数字、下划线或连字符")
        name, password = _name(body.get("name") or username), _password(body.get("password"))
        limits = {"gpu_daily": _daily(body.get("gpuDaily")), "api_daily": _daily(body.get("apiDaily"))}
        with _change:
            account = next((a for a in self._accounts(cookie) if a["username"].lower() == username.lower()), None)
            if account:
                row = self._row(account["id"]) or {}
                if account.get("status") == "active" or not row.get("purged_at"):
                    raise APIError(409, "username_taken", "这个登录名在“已删除”里，可以恢复它，或者先清除它的作品" if row.get("deleted_at") else "这个登录名已经有人用了")
                # 作品都清掉了，登录名可以重新用
                self._accounts_api(cookie, "PATCH", "/" + account["id"], {"displayName": name, "password": password})
            else:
                account = self._accounts_api(cookie, "POST", "", {
                    "username": username, "displayName": name, "password": password, "role": "user", "status": "disabled"})["user"]
            self._save(account, **limits, deleted_at=None, purged_at=None)
            try:
                self._activate(admin, cookie, account)
            except APIError as e:
                raise APIError(502, "not_ready", "账号建好了，但显卡令牌没有配上，所以先停用着。稍后点“启用”再试") from e

    def update(self, admin: dict[str, Any], cookie: str, user_id: str, body: dict[str, Any]) -> None:
        with _change:
            account = self._account(cookie, user_id)
            profile: dict[str, Any] = {}
            if "name" in body:
                profile["displayName"] = _name(body["name"])
            if "password" in body:
                profile["password"] = _password(body["password"])
            status = body.get("status")
            if status not in (None, "active", "disabled"):
                raise _bad("状态不对")
            if account.get("role") == "admin" and ("password" in body or status):
                raise _bad("管理员账号不能在这里停用或重置密码，自己的密码请用“修改密码”")
            limits = {column: _daily(body[key]) for key, column in (("gpuDaily", "gpu_daily"), ("apiDaily", "api_daily")) if key in body}
            if profile:
                self._accounts_api(cookie, "PATCH", "/" + user_id, profile)
            if limits:
                if "gpu_daily" in limits:
                    self._gate(admin, "PUT", self._member_path(account, "limit"), {"daily": limits["gpu_daily"]})
                self._save(account, **limits)
            if status == "active":
                self._activate(admin, cookie, account)
            elif status == "disabled":
                self._accounts_api(cookie, "PATCH", "/" + user_id, {"status": "disabled"})
                self._try_revoke(admin, account)

    def delete(self, admin: dict[str, Any], cookie: str, user_id: str) -> None:
        with _change:
            account = self._account(cookie, user_id)
            if account.get("role") == "admin":
                raise _bad("不能删除管理员账号")
            self._accounts_api(cookie, "DELETE", "/" + user_id)
            self._save(account, deleted_at=int(time.time() * 1000))
            self._try_revoke(admin, account)

    def purge(self, admin: dict[str, Any], cookie: str, user_id: str) -> None:
        """永久清除已删除成员的画布、作品和上传的图。"""
        with _change:
            account = self._account(cookie, user_id)
            row = self._row(user_id) or {}
            if account.get("status") == "active" or not row.get("deleted_at"):
                raise _bad("只能清除已删除成员的作品")
            self._revoke(admin, account)
            path, end = self._member_path(account, "jobs"), time.monotonic() + 100
            while self._gate(admin, "DELETE", path, timeout=60)["remaining"]:
                if time.monotonic() > end:
                    raise APIError(502, "purge_unfinished", "图比较多，这次没有清完，请再点一次")
            self._purge_local(user_id)
            self._save(account, purged_at=int(time.time() * 1000))

    def _purge_local(self, user_id: str) -> None:
        with self.db._lock, self.db._conn() as con:
            files = [self.assets / r[0] for r in con.execute("SELECT relpath FROM assets WHERE user_id = ?", (user_id,))]
            views = []
            for work_id, relpath in con.execute("SELECT id, relpath FROM works WHERE user_id = ?", (user_id,)):
                files.append(self.works / relpath)
                views.append(f"work/{work_id}")
            for job_id, url in con.execute("SELECT id, image_url FROM jobs WHERE user_id = ?", (user_id,)):
                files.append(self.data / "masks" / f"{job_id}.json")
                if url and url.startswith("/_studio/comfy-asset/"):
                    views.append("comfy/" + url.rsplit("/", 1)[1])
            if con.execute("SELECT 1 FROM sqlite_master WHERE name = 'gallery'").fetchone():
                views += ["comfy/" + r[0].rsplit("/", 1)[1] for r in con.execute("SELECT url FROM gallery WHERE user_id = ? AND url LIKE '/_studio/comfy-asset/%'", (user_id,))]
            files += [self.data / "views" / f"{hashlib.sha256(f'{user_id}/{v}'.encode()).hexdigest()}.{ext}" for v in views for ext in ("webp", "json")]
            con.execute("DELETE FROM image_capabilities WHERE channel_id IN (SELECT id FROM channels WHERE scope = 'personal' AND owner_user_id = ?)", (user_id,))
            con.execute("DELETE FROM channels WHERE scope = 'personal' AND owner_user_id = ?", (user_id,))
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if "my_templates" in tables:
                files += [self.data / "templates" / f"{r[0]}.webp" for r in con.execute("SELECT id FROM my_templates WHERE user_id = ?", (user_id,))]
                con.execute("DELETE FROM template_stars WHERE template_id IN (SELECT id FROM my_templates WHERE user_id = ?)", (user_id,))
            for table in ("canvases", "assets", "works", "jobs", "sessions", "template_selections", "gallery", "gallery_users", "my_templates", "template_stars"):
                if table in tables:
                    con.execute(f"DELETE FROM {table} WHERE user_id = ?", (user_id,))
        for path in files:
            path.unlink(missing_ok=True)
