"""作品库：每个人的全部成图、收藏和回收站。

图片分两处：外部接口和蒙版合成的存在本机 works/，共享显卡画的存在显卡网关。gallery 表给每张图记一行，
搜索、翻页、收藏和删除都只看这张表。删除先进回收站，满 3 天由 sweep() 清掉图片本身。
"""
from __future__ import annotations

import hashlib
import json
import logging
import threading
import time
from pathlib import Path
from typing import Any, Callable

from service import APIError

log = logging.getLogger("studio-adapter")

KEEP_MS = 3 * 24 * 3600 * 1000
PAGE = 60
MAX_IDS = 500
ASSET = "/_studio/comfy-asset/"

_ready: set[str] = set()
_sweeping = threading.Lock()


class Gallery:
    def __init__(self, db, gate: Callable, members, works: Path, data: Path):
        self.db, self.gate, self.members, self.works, self.data = db, gate, members, works, data
        key = str(db.db_path)
        if key not in _ready:
            with db._lock, db._conn() as con:
                con.executescript("""
                    CREATE TABLE IF NOT EXISTS gallery (
                        id TEXT NOT NULL, user_id TEXT NOT NULL, url TEXT NOT NULL,
                        job_id TEXT NOT NULL DEFAULT '', gate_job_id TEXT NOT NULL DEFAULT '',
                        style_id TEXT NOT NULL DEFAULT '', template_id TEXT NOT NULL DEFAULT '',
                        source TEXT NOT NULL DEFAULT '', model_label TEXT NOT NULL DEFAULT '',
                        ratio TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
                        starred INTEGER NOT NULL DEFAULT 0, deleted_at INTEGER, purged INTEGER NOT NULL DEFAULT 0,
                        PRIMARY KEY (user_id, id));
                    CREATE INDEX IF NOT EXISTS idx_gallery_time ON gallery(user_id, created_at DESC, id DESC);
                    CREATE INDEX IF NOT EXISTS idx_gallery_deleted ON gallery(deleted_at) WHERE deleted_at IS NOT NULL;
                    CREATE TABLE IF NOT EXISTS gallery_users (user_id TEXT PRIMARY KEY, username TEXT NOT NULL, scanned INTEGER NOT NULL DEFAULT 0);
                """)
            _ready.add(key)

    # ---------- 收录 ----------
    def collect(self, user_id: str) -> None:
        """把本机已经画完的任务和图片记进来。已经有的行不动，删掉的不会再冒出来。"""
        with self.db._lock, self.db._conn() as con:
            con.execute("""
                INSERT OR IGNORE INTO gallery (id, user_id, url, job_id, gate_job_id, style_id, template_id, source, model_label, ratio, prompt, created_at)
                SELECT w.id, w.user_id, '/_studio/works/' || w.id || '/file', COALESCE(j.id, ''), COALESCE(j.comfy_job_id, ''), w.style_id,
                       COALESCE(j.template_id, ''), w.source, w.model_label, w.ratio, w.prompt, w.created_at
                FROM works w LEFT JOIN jobs j ON j.work_id = w.id AND j.user_id = w.user_id WHERE w.user_id = ?""", (user_id,))
            con.execute(f"""
                INSERT OR IGNORE INTO gallery (id, user_id, url, job_id, gate_job_id, style_id, template_id, source, model_label, ratio, prompt, created_at)
                SELECT 'l4_' || substr(image_url, {len(ASSET) + 1}), user_id, image_url, id, COALESCE(comfy_job_id, ''), style_id,
                       template_id, source, model_label, ratio, prompt, COALESCE(finished_at, created_at)
                FROM jobs WHERE user_id = ? AND status = 'done' AND is_mask = 0 AND image_url LIKE '{ASSET}%'""", (user_id,))

    def _scan(self, user: dict[str, Any], token: str, whole: bool) -> None:
        """收录在节点编辑器等别处画的图。第一次翻完全部历史，以后从最近的往回看，看到没有新图的那一页为止。"""
        try:
            email = self.members._email(user)
        except APIError:
            return
        size, offset = 100, 0
        with self.db._lock, self.db._conn() as con:
            own = {r["comfy_prompt_id"]: dict(r) for r in con.execute(
                "SELECT * FROM jobs WHERE user_id = ? AND comfy_prompt_id IS NOT NULL", (user["id"],))}
            masked = {r["comfy_job_id"] for r in con.execute("SELECT comfy_job_id FROM jobs WHERE user_id = ? AND is_mask = 1", (user["id"],))}
        while True:
            status, raw, _ = self.gate("GET", f"/_gate/jobs?limit={size}&offset={offset}", token, timeout=10)
            if status != 200:
                return
            jobs = json.loads(raw).get("jobs", [])
            rows = []
            for r in jobs:
                local = own.get(r.get("client_prompt_id")) or {}
                # 管理员的令牌能看到所有人的任务，只收自己的
                if r.get("status") != "completed" or r.get("id") in masked or local.get("is_mask") or (r.get("submitted_by") or email).lower() != email.lower():
                    continue
                for a in r.get("outputs") or []:
                    if str(a.get("mime", "")).startswith("image/"):
                        rows.append((f"l4_{a['id']}", user["id"], ASSET + a["id"], local.get("id", ""), r["id"], local.get("style_id", ""),
                                     local.get("template_id", ""), local.get("source", "shared"), local.get("model_label", ""), local.get("ratio", ""),
                                     local.get("prompt") or r.get("prompt_text") or "", int((r.get("finished_at") or r.get("created_at") or time.time()) * 1000)))
            with self.db._lock, self.db._conn() as con:
                fresh = con.executemany("INSERT OR IGNORE INTO gallery (id, user_id, url, job_id, gate_job_id, style_id, template_id, source, model_label, ratio, prompt, created_at) "
                                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows).rowcount
                if len(jobs) < size:
                    con.execute("UPDATE gallery_users SET scanned = 1 WHERE user_id = ?", (user["id"],))
            if len(jobs) < size or not whole and fresh <= 0:
                return
            offset += size

    def refresh(self, user: dict[str, Any]) -> None:
        with self.db._lock, self.db._conn() as con:
            con.execute("INSERT INTO gallery_users (user_id, username) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET username = excluded.username", (user["id"], user["username"]))
            scanned = con.execute("SELECT scanned FROM gallery_users WHERE user_id = ?", (user["id"],)).fetchone()[0]
        self.collect(user["id"])
        token = self.members.token(user["username"])
        if token:
            try:
                self._scan(user, token, not scanned)
            except Exception as e:  # 网关那边读不到，也要能看已经收录的
                log.warning("gallery scan deferred (%s)", type(e).__name__)

    # ---------- 查看 ----------
    def page(self, user: dict[str, Any], view: str = "all", query: str = "", cursor: str = "", limit: int = PAGE) -> dict[str, Any]:
        if view not in ("all", "starred", "trash"):
            raise APIError(400, "bad_request", "没有这个分类")
        words = query.lower().split()[:8]
        # 翻页和搜索时不用再去网关对一遍
        if not cursor and not words and view != "trash":
            self.refresh(user)
        else:
            self.collect(user["id"])
        order = "deleted_at" if view == "trash" else "created_at"
        where, args = ["user_id = ?", "purged = 0"], [user["id"]]
        if view == "trash":
            where.append("deleted_at > ?")
            args.append(int(time.time() * 1000) - KEEP_MS)
        else:
            where.append("deleted_at IS NULL")
        if view == "starred":
            where.append("starred = 1")
        for word in words:
            where.append("instr(lower(prompt || ' ' || model_label), ?) > 0")
            args.append(word)
        with self.db._lock, self.db._conn() as con:
            total = con.execute(f"SELECT COUNT(*) FROM gallery WHERE {' AND '.join(where)}", args).fetchone()[0]
            if cursor:
                at, _, last = cursor.partition("_")
                where.append(f"({order}, id) < (?, ?)")
                args += [int(at), last]
            rows = con.execute(f"SELECT * FROM gallery WHERE {' AND '.join(where)} ORDER BY {order} DESC, id DESC LIMIT ?", (*args, limit + 1)).fetchall()
        more, rows = len(rows) > limit, rows[:limit]
        return {"works": [self._public(r) for r in rows], "total": total, "next": f"{rows[-1][order]}_{rows[-1]['id']}" if more else None}

    @staticmethod
    def _public(r) -> dict[str, Any]:
        return {"id": r["id"], "jobId": r["job_id"], "url": r["url"], "styleId": r["style_id"], "templateId": r["template_id"], "source": r["source"],
                "modelLabel": r["model_label"], "ratio": r["ratio"], "prompt": r["prompt"], "createdAt": r["created_at"], "starred": bool(r["starred"]),
                "expiresAt": r["deleted_at"] + KEEP_MS if r["deleted_at"] else None}

    # ---------- 收藏、删除、恢复 ----------
    def update(self, user: dict[str, Any], body: dict[str, Any]) -> int:
        ids = body.get("ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= MAX_IDS or any(not isinstance(i, str) for i in ids):
            raise APIError(400, "bad_request", f"一次选 1 到 {MAX_IDS} 幅作品")
        now, sets, args, where = int(time.time() * 1000), [], [], ""
        if type(body.get("starred")) is bool:
            sets.append("starred = ?")
            args.append(int(body["starred"]))
        if body.get("deleted") is True:
            sets.append("deleted_at = COALESCE(deleted_at, ?)")
            args.append(now)
        elif body.get("deleted") is False:
            sets.append("deleted_at = NULL")
            where = " AND (deleted_at IS NULL OR deleted_at > ?)"
        if not sets:
            raise APIError(400, "bad_request", "没有说明要改什么")
        with self.db._lock, self.db._conn() as con:
            changed = con.execute(f"UPDATE gallery SET {', '.join(sets)} WHERE user_id = ? AND purged = 0 AND id IN ({','.join('?' * len(ids))}){where}",
                                  (*args, user["id"], *ids, *([now - KEEP_MS] if where else []))).rowcount
        if not changed:
            raise APIError(404, "not_found", "已经超过 3 天，不能恢复了" if where else "没有找到这幅作品，请刷新后再看")
        return changed

    # ---------- 到期清理 ----------
    def sweep(self) -> int:
        """清掉回收站里满 3 天的图。还放在某张画布上的先留着文件，等画布不用了再清。"""
        if not _sweeping.acquire(blocking=False):
            return 0
        try:
            with self.db._lock, self.db._conn() as con:
                due = [dict(r) for r in con.execute(
                    "SELECT g.*, u.username FROM gallery g LEFT JOIN gallery_users u ON u.user_id = g.user_id "
                    "WHERE g.purged = 0 AND g.deleted_at <= ? ORDER BY g.user_id", (int(time.time() * 1000) - KEEP_MS,))]
            done, docs, owner = 0, "", None
            for row in due:
                if row["user_id"] != owner:
                    owner = row["user_id"]
                    with self.db._lock, self.db._conn() as con:
                        docs = "\n".join(r[0] for r in con.execute("SELECT doc_json FROM canvases WHERE user_id = ?", (owner,)))
                if row["url"] + '"' in docs:
                    continue
                try:
                    done += self._purge(row)
                except OSError as e:
                    log.warning("work not purged yet (%s)", type(e).__name__)
            return done
        finally:
            _sweeping.release()

    def _purge(self, row: dict[str, Any]) -> bool:
        with self.db._lock, self.db._conn() as con:
            siblings = con.execute("SELECT COUNT(*) FROM gallery WHERE user_id = ? AND gate_job_id = ? AND id <> ? AND purged = 0",
                                   (row["user_id"], row["gate_job_id"], row["id"])).fetchone()[0]
        # 网关那边只能整个任务一起删。同一个任务还有别的图留着时先不删，等最后一张
        if row["gate_job_id"] and not siblings:
            token = self.members.token(row["username"] or "")
            if not token:
                return False
            status, _, _ = self.gate("DELETE", f"/_gate/jobs/{row['gate_job_id']}?delete_files=1", token, timeout=30)
            if status not in (200, 404):
                return False
        remote = row["url"].startswith(ASSET)
        name = "comfy/" + row["url"][len(ASSET):] if remote else "work/" + row["id"]
        with self.db._lock, self.db._conn() as con:
            file = con.execute("SELECT relpath FROM works WHERE id = ? AND user_id = ?", (row["id"], row["user_id"])).fetchone()
        if file:
            (self.works / file["relpath"]).unlink(missing_ok=True)
        cached = hashlib.sha256(f"{row['user_id']}/{name}".encode()).hexdigest()
        for ext in ("webp", "json"):
            (self.data / "views" / f"{cached}.{ext}").unlink(missing_ok=True)
        with self.db._lock, self.db._conn() as con:
            con.execute("DELETE FROM works WHERE id = ? AND user_id = ?", (row["id"], row["user_id"]))
            con.execute("UPDATE jobs SET image_url = NULL, work_id = NULL WHERE user_id = ? AND id = ?", (row["user_id"], row["job_id"]))
            # 留一行空记录，免得下次收录时又加回来
            con.execute("UPDATE gallery SET purged = 1, prompt = '', gate_job_id = '' WHERE user_id = ? AND id = ?", (row["user_id"], row["id"]))
        return True
