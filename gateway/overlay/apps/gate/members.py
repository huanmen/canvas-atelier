"""成员的访问令牌、每日张数和每月总额度。

画布工坊的“账号管理”调用，只有管理员能用。张数只算还有效的任务：失败、取消和中断的不计。
"""
from __future__ import annotations

import json
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

from aiohttp import web

from .auth import IDENT, is_owner
from .db import DB_KEY

log = logging.getLogger("gate.members")
BEIJING = timezone(timedelta(hours=8))
MONTHLY = "monthly"
PURGE_BATCH = 20


def day_start(now: datetime | None = None) -> float:
    """北京时间今天 0 点。"""
    return (now or datetime.now(BEIJING)).astimezone(BEIJING).replace(hour=0, minute=0, second=0, microsecond=0).timestamp()


def _read(db, key: str, default):
    with db._get_conn() as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, value INTEGER)")
        row = conn.execute("SELECT value FROM limits WHERE key = ?", (key,)).fetchone()
        return row["value"] if row else default


def _write(db, key: str, value: int | None) -> None:
    with db._get_conn() as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, value INTEGER)")
        conn.execute("INSERT INTO limits VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", (key, value))


def daily_limit(db, settings, email: str) -> int | None:
    """None 表示不限。没有单独设过的人用全局默认值。"""
    return _read(db, f"daily:{email.lower()}", settings.user_daily_jobs)


def apply_monthly(db, settings) -> None:
    """重启后沿用管理员改过的每月总额度。"""
    value = _read(db, MONTHLY, None)
    if value:
        object.__setattr__(settings.auto_stop, "monthly_cu_budget", float(value))


def _count(value, low: int, high: int) -> int:
    if type(value) is not int or not low <= value <= high:
        raise ValueError
    return value


def add_routes(router, settings_key, session_key, jobs_key, store_key) -> None:
    def guarded(handler):
        async def run(request):
            ident = request.get(IDENT)
            if ident is None or not ident.is_owner:
                return web.json_response({"error": "owner_required"}, status=403)
            app, email = request.app, request.match_info.get("email", "").strip().lower()
            try:
                body = await request.json() if request.can_read_body else {}
                if not isinstance(body, dict):
                    raise ValueError
                result = await handler(app, app[DB_KEY], email, body)
            except ValueError:
                return web.json_response({"error": "invalid_request"}, status=400)
            if result is None:
                # 管理员自己的令牌和作品不走这里，免得把自己锁在外面。
                return web.json_response({"error": "owner_protected"}, status=403)
            return web.json_response(result, headers={"Cache-Control": "no-store"})
        return run

    def revoke(db, email: str) -> int:
        with db._get_conn() as conn:
            return conn.execute("DELETE FROM agent_tokens WHERE email = ?", (email,)).rowcount

    async def stop_jobs(app, db, email: str) -> None:
        with db._get_conn() as conn:
            rows = conn.execute("SELECT id FROM jobs WHERE LOWER(submitted_by) = ? AND status IN "
                                "('queued', 'running', 'archiving', 'interrupted')", (email,)).fetchall()
        for row in rows:
            await app[jobs_key].cancel_job(row["id"])

    async def budget(app, db, _email, body):
        cfg = app[settings_key].auto_stop
        if "limit" in body:
            _write(db, MONTHLY, _count(body["limit"], 1, 10000))
            apply_monthly(db, app[settings_key])
            app[jobs_key].mark_db_dirty()
        return {"used": app[session_key].ledger.month(), "limit": cfg.monthly_cu_budget}

    async def issue(app, db, email, _body):
        """换发令牌。同一个人只有最新的一个有效。"""
        if is_owner(email, app[settings_key], db):
            return None
        if "@" not in email or len(email) > 200:
            raise ValueError
        revoke(db, email)
        token = db.create_direct_token(email, "studio", force_new=True)["token"]
        app[jobs_key].mark_db_dirty()
        return {"token": token}

    async def close(app, db, email, _body):
        if is_owner(email, app[settings_key], db):
            return None
        removed = revoke(db, email)
        await stop_jobs(app, db, email)
        app[jobs_key].mark_db_dirty()
        return {"revoked": removed}

    async def limit(app, db, email, body):
        value = body["daily"] if "daily" in body else -1
        _write(db, f"daily:{email}", None if value is None else _count(value, 0, 100000))
        app[jobs_key].mark_db_dirty()
        return {"daily": value}

    async def purge(app, db, email, _body):
        """删掉这个人的任务、成图和上传的图。一次最多一批，调用方按 remaining 继续。"""
        if is_owner(email, app[settings_key], db):
            return None
        await stop_jobs(app, db, email)
        with db._get_conn() as conn:
            rows = conn.execute("SELECT id FROM jobs WHERE LOWER(submitted_by) = ? LIMIT ?", (email, PURGE_BATCH)).fetchall()
        for row in rows:
            await app[jobs_key].delete_job(row["id"], delete_files=True)
        remaining = db.user_counts(email)["total"]
        if not remaining:
            await purge_uploads(app, db, email)
        return {"deleted": len(rows), "remaining": remaining}

    async def purge_uploads(app, db, email: str) -> None:
        from .native_editor import user_id
        root = Path(app[settings_key].state_dir).parent / "editor-users"
        mine = root / user_id(email) / "uploads.json"
        if not mine.exists():
            return
        kept: set[str] = set()
        for path in root.glob("*/uploads.json"):
            if path != mine:
                kept.update(json.loads(path.read_text()).values())
        for asset_id in set(json.loads(mine.read_text()).values()) - kept:
            asset = db.get_asset(asset_id)
            if not asset:
                continue
            with db._get_conn() as conn:
                if conn.execute("SELECT 1 FROM job_assets WHERE asset_id = ? LIMIT 1", (asset_id,)).fetchone():
                    continue
                conn.execute("DELETE FROM assets WHERE id = ?", (asset_id,))
                # 相同内容的图只存一份，别人也传过就不能删文件。
                shared = conn.execute("SELECT 1 FROM assets WHERE storage_key = ? LIMIT 1", (asset["storage_key"],)).fetchone()
            if not shared:
                try:
                    await app[store_key].delete_blob(asset["storage_key"], asset.get("remote_id", ""))
                except Exception as e:  # noqa: BLE001
                    log.warning("upload blob not deleted: %s", type(e).__name__)
        mine.unlink()

    router.add_get("/_gate/budget", guarded(budget))
    router.add_put("/_gate/budget", guarded(budget))
    router.add_post("/_gate/members/{email}/token", guarded(issue))
    router.add_delete("/_gate/members/{email}/token", guarded(close))
    router.add_put("/_gate/members/{email}/limit", guarded(limit))
    router.add_delete("/_gate/members/{email}/jobs", guarded(purge))
