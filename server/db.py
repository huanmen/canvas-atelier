"""SQLite persistence layer for Studio Adapter (WAL mode, strict user isolation)."""
from __future__ import annotations

import json
import hashlib
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlsplit


class StudioDB:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        con = sqlite3.connect(str(self.db_path), timeout=15, check_same_thread=False)
        try:
            con.row_factory = sqlite3.Row
            con.execute("PRAGMA journal_mode=WAL")
            con.execute("PRAGMA foreign_keys=ON")
            with con:
                yield con
        finally:
            con.close()

    def _init_schema(self) -> None:
        with self._lock, self._conn() as con:
            con.executescript(
                """
                CREATE TABLE IF NOT EXISTS canvases (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    doc_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_canvases_user ON canvases(user_id, updated_at DESC);

                CREATE TABLE IF NOT EXISTS assets (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    filename TEXT NOT NULL,
                    mime TEXT NOT NULL,
                    relpath TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_assets_user ON assets(user_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS works (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    canvas_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    style_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    model_label TEXT NOT NULL,
                    ratio TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    relpath TEXT NOT NULL,
                    mime TEXT NOT NULL,
                    created_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_works_user ON works(user_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    canvas_id TEXT NOT NULL,
                    node_id TEXT NOT NULL,
                    style_id TEXT NOT NULL,
                    source TEXT NOT NULL,
                    model_label TEXT NOT NULL,
                    ratio TEXT NOT NULL,
                    prompt TEXT NOT NULL,
                    status TEXT NOT NULL,
                    progress REAL NOT NULL DEFAULT 0.0,
                    comfy_job_id TEXT,
                    comfy_prompt_id TEXT,
                    work_id TEXT,
                    image_url TEXT,
                    error_message TEXT,
                    reference_image_sent INTEGER,
                    created_at INTEGER NOT NULL,
                    finished_at INTEGER
                );
                CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs(user_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS channels (
                    id TEXT PRIMARY KEY,
                    scope TEXT NOT NULL,
                    owner_user_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    protocol TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    api_key TEXT NOT NULL,
                    enabled INTEGER NOT NULL DEFAULT 1,
                    models_json TEXT NOT NULL,
                    updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_channels_scope ON channels(scope, owner_user_id);
                CREATE TABLE IF NOT EXISTS removed_channels (id TEXT PRIMARY KEY);
                CREATE TABLE IF NOT EXISTS image_capabilities (
                    channel_id TEXT NOT NULL, model_id TEXT NOT NULL, operation TEXT NOT NULL,
                    fingerprint TEXT NOT NULL, parameters_json TEXT NOT NULL, checked_at INTEGER NOT NULL,
                    PRIMARY KEY(channel_id, model_id, operation)
                );
                CREATE TABLE IF NOT EXISTS sessions (
                    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL,
                    messages_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, updated_at DESC);
                CREATE TABLE IF NOT EXISTS template_selections (
                    user_id TEXT PRIMARY KEY, ids_json TEXT NOT NULL
                );
                """
            )
            # 历史任务没有发送证据，保留 NULL；重开已有数据库时补齐字段。
            columns = {row["name"] for row in con.execute("PRAGMA table_info(jobs)")}
            if "reference_image_sent" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN reference_image_sent INTEGER")
            if "is_mask" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN is_mask INTEGER NOT NULL DEFAULT 0")
            if "template_id" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN template_id TEXT NOT NULL DEFAULT ''")
            if "stage" not in columns:
                con.execute("ALTER TABLE jobs ADD COLUMN stage TEXT NOT NULL DEFAULT ''")

    def seed_public_channels(self, seed_list: list[dict[str, Any]]) -> None:
        """Insert initial public channels from secrets.json only if they don't exist yet. 管理员删掉的不再补回来。"""
        now = int(time.time() * 1000)
        with self._lock, self._conn() as con:
            for item in seed_list:
                exists = con.execute("SELECT 1 FROM channels WHERE id = ? UNION SELECT 1 FROM removed_channels WHERE id = ?", (item["id"],) * 2).fetchone()
                if exists:
                    continue
                con.execute(
                    """
                    INSERT INTO channels (id, scope, owner_user_id, name, protocol, base_url, api_key, enabled, models_json, updated_at)
                    VALUES (?, 'public', '__public__', ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        item["id"],
                        item["name"],
                        item["protocol"],
                        item["baseUrl"],
                        item["apiKey"],
                        1 if item.get("enabled", True) else 0,
                        json.dumps(item.get("models", []), ensure_ascii=False),
                        now,
                    ),
                )

    # ---------- Canvases ----------
    def list_canvases(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock, self._conn() as con:
            rows = con.execute(
                "SELECT id, name, doc_json, updated_at FROM canvases WHERE user_id = ? ORDER BY updated_at DESC",
                (user_id,),
            ).fetchall()
            out = []
            for r in rows:
                doc = json.loads(r["doc_json"])
                out.append(doc)
            return out

    def upsert_canvas(self, user_id: str, doc: dict[str, Any]) -> dict[str, Any]:
        cid = str(doc.get("id") or f"c_{uuid.uuid4().hex[:10]}")
        name = str(doc.get("name") or "未命名画布")[:80]
        now = int(time.time() * 1000)
        clean = {**doc, "id": cid, "name": name, "updatedAt": now}
        with self._lock, self._conn() as con:
            existing = con.execute("SELECT user_id FROM canvases WHERE id = ?", (cid,)).fetchone()
            if existing and existing["user_id"] != user_id:
                raise PermissionError("canvas_owner_mismatch")
            con.execute(
                """
                INSERT INTO canvases (id, user_id, name, doc_json, updated_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name, doc_json=excluded.doc_json, updated_at=excluded.updated_at
                """,
                (cid, user_id, name, json.dumps(clean, ensure_ascii=False), now),
            )
            return clean

    def delete_canvas(self, user_id: str, canvas_id: str) -> bool:
        with self._lock, self._conn() as con:
            cur = con.execute("DELETE FROM canvases WHERE id = ? AND user_id = ?", (canvas_id, user_id))
            return cur.rowcount > 0

    # ---------- Assets ----------
    def get_canvas(self, user_id: str, canvas_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT doc_json FROM canvases WHERE id=? AND user_id=?", (canvas_id, user_id)).fetchone()
            return json.loads(row[0]) if row else None

    # ---------- Sessions and template selections ----------
    @staticmethod
    def _session(row: sqlite3.Row) -> dict[str, Any]:
        return {"id": row["id"], "title": row["title"], "messages": json.loads(row["messages_json"]),
                "createdAt": row["created_at"], "updatedAt": row["updated_at"]}

    def list_sessions(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock, self._conn() as con:
            rows = con.execute("SELECT * FROM sessions WHERE user_id=? ORDER BY updated_at DESC, id", (user_id,)).fetchall()
            return [{k: v for k, v in self._session(r).items() if k != "messages"} for r in rows]

    def get_session(self, user_id: str, session_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM sessions WHERE id=? AND user_id=?", (session_id, user_id)).fetchone()
            return self._session(row) if row else None

    def create_session(self, user_id: str, title: str, messages: list[dict[str, Any]]) -> dict[str, Any]:
        sid, now = f"s_{uuid.uuid4().hex}", int(time.time() * 1000)
        with self._lock, self._conn() as con:
            con.execute("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)",
                        (sid, user_id, title, json.dumps(messages, ensure_ascii=False), now, now))
        return self.get_session(user_id, sid)

    def update_session(self, user_id: str, session_id: str, fields: dict[str, Any], *, append: bool = False) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            con.execute("BEGIN IMMEDIATE")
            row = con.execute("SELECT * FROM sessions WHERE id=? AND user_id=?", (session_id, user_id)).fetchone()
            if not row:
                return None
            old = self._session(row)
            messages = old["messages"] + fields.get("messages", []) if append else fields.get("messages", old["messages"])
            con.execute("UPDATE sessions SET title=?, messages_json=?, updated_at=? WHERE id=? AND user_id=?",
                        (fields.get("title", old["title"]), json.dumps(messages, ensure_ascii=False),
                         int(time.time() * 1000), session_id, user_id))
            return {**old, "title": fields.get("title", old["title"]), "messages": messages,
                    "updatedAt": int(time.time() * 1000)}

    def delete_session(self, user_id: str, session_id: str) -> bool:
        with self._lock, self._conn() as con:
            return con.execute("DELETE FROM sessions WHERE id=? AND user_id=?", (session_id, user_id)).rowcount > 0

    def get_templates(self, user_id: str) -> list[str]:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT ids_json FROM template_selections WHERE user_id=?", (user_id,)).fetchone()
            return json.loads(row[0]) if row else []

    def save_templates(self, user_id: str, ids: list[str]) -> list[str]:
        with self._lock, self._conn() as con:
            con.execute("INSERT INTO template_selections VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET ids_json=excluded.ids_json",
                        (user_id, json.dumps(ids, ensure_ascii=False)))
        return ids

    def create_asset(self, user_id: str, asset_id: str, filename: str, mime: str, relpath: str, size_bytes: int) -> dict[str, Any]:
        now = int(time.time() * 1000)
        with self._lock, self._conn() as con:
            con.execute(
                "INSERT INTO assets (id, user_id, filename, mime, relpath, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
                (asset_id, user_id, filename, mime, relpath, size_bytes, now),
            )
        return {"id": asset_id, "filename": filename, "mime": mime, "size": size_bytes, "url": f"/_studio/assets/{asset_id}"}

    def get_asset(self, user_id: str, asset_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM assets WHERE id = ? AND user_id = ?", (asset_id, user_id)).fetchone()
            return dict(row) if row else None

    # ---------- Works ----------
    def create_work(self, user_id: str, data: dict[str, Any], job_id: str | None = None, **job: Any) -> dict[str, Any] | None:
        """存一张作品。给了 job_id 就同时把那个任务改成完成；任务已经结束或取消时两样都不做，返回 None。"""
        wid = data.get("id") or f"w_{uuid.uuid4().hex[:12]}"
        now = int(time.time() * 1000)
        with self._lock, self._conn() as con:
            if job_id is not None and not con.execute(
                """UPDATE jobs SET status = 'done', progress = 1.0, work_id = ?, image_url = ?, reference_image_sent = ?, finished_at = ?
                   WHERE id = ? AND user_id = ? AND status IN ('queued', 'running')""",
                (wid, f"/_studio/works/{wid}/file", bool(job.get("referenceImageSent")), now, job_id, user_id),
            ).rowcount:
                return None
            con.execute(
                """
                INSERT INTO works (id, user_id, canvas_id, node_id, style_id, source, model_label, ratio, prompt, relpath, mime, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    wid,
                    user_id,
                    data.get("canvasId", ""),
                    data.get("nodeId", ""),
                    data.get("styleId", "portrait"),
                    data.get("source", "external"),
                    data.get("modelLabel", ""),
                    data.get("ratio", "3:4"),
                    data.get("prompt", ""),
                    data["relpath"],
                    data.get("mime", "image/png"),
                    now,
                ),
            )
        return {
            "id": wid,
            "canvasId": data.get("canvasId", ""),
            "nodeId": data.get("nodeId", ""),
            "styleId": data.get("styleId", "portrait"),
            "source": data.get("source", "external"),
            "modelLabel": data.get("modelLabel", ""),
            "ratio": data.get("ratio", "3:4"),
            "prompt": data.get("prompt", ""),
            "url": f"/_studio/works/{wid}/file",
            "createdAt": now,
        }

    def list_works(self, user_id: str, limit: int = 80) -> list[dict[str, Any]]:
        with self._lock, self._conn() as con:
            rows = con.execute(
                "SELECT * FROM works WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "canvasId": r["canvas_id"],
                    "nodeId": r["node_id"],
                    "styleId": r["style_id"],
                    "source": r["source"],
                    "modelLabel": r["model_label"],
                    "ratio": r["ratio"],
                    "prompt": r["prompt"],
                    "url": f"/_studio/works/{r['id']}/file",
                    "createdAt": r["created_at"],
                }
                for r in rows
            ]

    def get_work_raw(self, user_id: str, work_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM works WHERE id = ? AND user_id = ?", (work_id, user_id)).fetchone()
            return dict(row) if row else None

    # ---------- Jobs ----------
    def create_job(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]:
        jid = data.get("id") or f"j_{uuid.uuid4().hex[:12]}"
        now = int(time.time() * 1000)
        with self._lock, self._conn() as con:
            con.execute(
                """
                INSERT INTO jobs (id, user_id, canvas_id, node_id, style_id, source, model_label, ratio, prompt,
                                  status, progress, comfy_job_id, comfy_prompt_id, work_id, image_url, error_message,
                                  reference_image_sent, created_at, finished_at, is_mask, template_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    jid,
                    user_id,
                    data.get("canvasId", ""),
                    data.get("nodeId", ""),
                    data.get("styleId", "portrait"),
                    data.get("source", "shared"),
                    data.get("modelLabel", "免费共享 L4"),
                    data.get("ratio", "3:4"),
                    data.get("prompt", ""),
                    data.get("status", "queued"),
                    float(data.get("progress", 0.0)),
                    data.get("comfyJobId"),
                    data.get("comfyPromptId"),
                    data.get("workId"),
                    data.get("imageUrl"),
                    data.get("errorMessage"),
                    data.get("referenceImageSent"),
                    now,
                    data.get("finishedAt"),
                    int(bool(data.get("isMask"))),
                    data.get("templateId", ""),
                ),
            )
        return self.get_job(user_id, jid)  # type: ignore[return-value]

    def update_job(self, user_id: str, job_id: str, **fields: Any) -> dict[str, Any] | None:
        return self._update_job(user_id, job_id, False, fields)[0]

    def update_active_job(self, user_id: str, job_id: str, **fields: Any):
        """Atomically protect terminal states from stale remote snapshots."""
        return self._update_job(user_id, job_id, True, fields)

    def _update_job(self, user_id, job_id, only_active, fields):
        allowed = {
            "stage": "stage",
            "status": "status",
            "progress": "progress",
            "comfyJobId": "comfy_job_id",
            "comfyPromptId": "comfy_prompt_id",
            "workId": "work_id",
            "imageUrl": "image_url",
            "errorMessage": "error_message",
            "finishedAt": "finished_at",
            "referenceImageSent": "reference_image_sent",
        }
        sets = []
        vals = []
        for k, v in fields.items():
            if k in allowed:
                sets.append(f"{allowed[k]} = ?")
                vals.append(v)
        if not sets:
            return self.get_job(user_id, job_id), False
        vals.extend([job_id, user_id])
        with self._lock, self._conn() as con:
            condition = " AND status IN ('queued', 'running')" if only_active else ""
            changed = con.execute(f"UPDATE jobs SET {', '.join(sets)} WHERE id = ? AND user_id = ?{condition}", vals).rowcount > 0
        return self.get_job(user_id, job_id), changed

    def _row_to_job(self, r: sqlite3.Row) -> dict[str, Any]:
        image_url = r["image_url"]
        if r["is_mask"]:
            image_url = f"/_studio/works/{r['work_id']}/file" if r["status"] == "done" and r["work_id"] else None
        return {
            "isMask": bool(r["is_mask"]),
            "stage": r["stage"],
            "id": r["id"],
            "canvasId": r["canvas_id"],
            "nodeId": r["node_id"],
            "styleId": r["style_id"],
            "templateId": r["template_id"],
            "source": r["source"],
            "modelLabel": r["model_label"],
            "ratio": r["ratio"],
            "prompt": r["prompt"],
            "status": r["status"],
            "progress": r["progress"],
            "comfyJobId": r["comfy_job_id"],
            "comfyPromptId": r["comfy_prompt_id"],
            "workId": r["work_id"],
            "imageUrl": image_url,
            "url": image_url,
            "errorMessage": r["error_message"],
            "error": r["error_message"],
            "referenceImageSent": None if r["reference_image_sent"] is None else bool(r["reference_image_sent"]),
            "createdAt": r["created_at"],
            "finishedAt": r["finished_at"],
        }

    def get_job(self, user_id: str, job_id: str) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM jobs WHERE id = ? AND user_id = ?", (job_id, user_id)).fetchone()
            return self._row_to_job(row) if row else None

    def list_jobs(self, user_id: str, limit: int = 40) -> list[dict[str, Any]]:
        with self._lock, self._conn() as con:
            rows = con.execute(
                "SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
            return [self._row_to_job(r) for r in rows]

    def mask_jobs(self, user_id: str) -> list[dict[str, Any]]:
        """Unbounded lookup for filtering remote archives, including unsynced jobs."""
        with self._lock, self._conn() as con:
            return [self._row_to_job(r) for r in con.execute(
                "SELECT * FROM jobs WHERE user_id=? AND is_mask=1", (user_id,))]

    # ---------- Channels ----------
    @staticmethod
    def image_endpoint_fingerprint(channel: dict[str, Any], model_id: str) -> str:
        value = [channel["baseUrl"].rstrip("/"), channel.get("apiKey", ""), model_id]
        return hashlib.sha256(json.dumps(value).encode()).hexdigest()

    def save_image_capabilities(self, channel: dict[str, Any], model_id: str,
                                parameters: dict[str, Any], operation: str = "generations") -> None:
        """Called only by the local probe, never from channel-save request bodies."""
        with self._lock, self._conn() as con:
            con.execute("INSERT OR REPLACE INTO image_capabilities VALUES (?, ?, ?, ?, ?, ?)",
                        (channel["id"], model_id, operation, self.image_endpoint_fingerprint(channel, model_id),
                         json.dumps(parameters), int(time.time() * 1000)))

    def image_capabilities(self, channel: dict[str, Any], model_id: str,
                           operation: str = "generations") -> dict[str, Any]:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM image_capabilities WHERE channel_id=? AND model_id=? AND operation=?",
                              (channel["id"], model_id, operation)).fetchone()
        if not row or row["fingerprint"] != self.image_endpoint_fingerprint(channel, model_id):
            return {}
        return json.loads(row["parameters_json"])

    def _row_to_channel(self, r: sqlite3.Row, include_secret: bool = False) -> dict[str, Any]:
        obj: dict[str, Any] = {
            "id": r["id"],
            "scope": r["scope"],
            "name": r["name"],
            "protocol": r["protocol"],
            "baseUrl": r["base_url"],
            "hasApiKey": bool(r["api_key"]),
            "apiKeyStatus": "已配置" if r["api_key"] else "未配置",
            "enabled": bool(r["enabled"]),
            "models": json.loads(r["models_json"]),
            "updatedAt": r["updated_at"],
        }
        if include_secret:
            obj["apiKey"] = r["api_key"]
            obj["ownerUserId"] = r["owner_user_id"]
        return obj

    def list_channels_for_user(self, user_id: str, include_secret: bool = False) -> list[dict[str, Any]]:
        with self._lock, self._conn() as con:
            rows = con.execute(
                """
                SELECT * FROM channels
                WHERE scope = 'public' OR (scope = 'personal' AND owner_user_id = ?)
                ORDER BY CASE WHEN scope='public' THEN 0 ELSE 1 END, updated_at ASC
                """,
                (user_id,),
            ).fetchall()
            return [self._row_to_channel(r, include_secret=include_secret) for r in rows]

    def get_channel_for_user(self, user_id: str, is_admin: bool, channel_id: str, include_secret: bool = False) -> dict[str, Any] | None:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT * FROM channels WHERE id = ?", (channel_id,)).fetchone()
            if not row:
                return None
            if row["scope"] == "personal" and row["owner_user_id"] != user_id:
                return None
            return self._row_to_channel(row, include_secret=include_secret)

    def upsert_channel(self, user_id: str, is_admin: bool, payload: dict[str, Any], channel_id: str | None = None) -> dict[str, Any]:
        scope = str(payload.get("scope") or "personal")
        if scope not in ("public", "personal"):
            raise ValueError("invalid_scope")
        if scope == "public" and not is_admin:
            raise PermissionError("admin_required")

        cid = channel_id or str(payload.get("id") or f"ch_{uuid.uuid4().hex[:10]}")
        name = str(payload.get("name") or "未命名渠道").strip()[:64]
        protocol = str(payload.get("protocol") or "openai-responses").strip()
        if protocol not in ("openai-responses", "openai-chat", "openai-images"):
            protocol = "openai-responses"
        base_url = str(payload.get("baseUrl") or "").strip().rstrip("/")
        parsed_url = urlsplit(base_url)
        if parsed_url.scheme not in ("https", "http") or not parsed_url.hostname or parsed_url.username or parsed_url.password or parsed_url.query or parsed_url.fragment:
            raise ValueError("invalid_base_url")
        enabled = 1 if payload.get("enabled", True) else 0
        models = payload.get("models")
        if not isinstance(models, list):
            models = []
        clean_models = []
        seen_ids = set()
        for m in models:
            if not isinstance(m, dict):
                continue
            mid = str(m.get("id") or "").strip()
            if not mid or mid in seen_ids:
                continue
            seen_ids.add(mid)
            kind = str(m.get("kind") or ("image" if protocol == "openai-images" else "chat"))
            if kind not in ("chat", "image"):
                kind = "chat"
            clean_models.append({
                "id": mid,
                "label": str(m.get("label") or mid)[:64],
                "kind": kind,
                "enabled": bool(m.get("enabled", True)),
                "supportsTools": bool(m.get("supportsTools", False)),
                "supportsImageInput": bool(m.get("supportsImageInput", True)),
                "supportsReasoning": bool(m.get("supportsReasoning", kind == "chat")),
            })

        now = int(time.time() * 1000)
        owner = "__public__" if scope == "public" else user_id
        with self._lock, self._conn() as con:
            existing = con.execute("SELECT * FROM channels WHERE id = ?", (cid,)).fetchone()
            if existing:
                if existing["scope"] == "public" and not is_admin:
                    raise PermissionError("admin_required")
                if existing["scope"] == "personal" and existing["owner_user_id"] != user_id:
                    raise PermissionError("not_owner")
                # Keep existing key if apiKey is empty/omitted
                raw_key = payload.get("apiKey")
                new_key = raw_key.strip() if isinstance(raw_key, str) else ""
                # 存着的密钥只给原来的地址用，不能跟着发到新地址
                if not new_key and existing["api_key"] and base_url != existing["base_url"].rstrip("/"):
                    raise ValueError("api_key_required")
                api_key = new_key or existing["api_key"]
                con.execute(
                    """
                    UPDATE channels SET name=?, protocol=?, base_url=?, api_key=?, enabled=?, models_json=?, updated_at=?
                    WHERE id=?
                    """,
                    (name, protocol, base_url, api_key, enabled, json.dumps(clean_models, ensure_ascii=False), now, cid),
                )
            else:
                api_key = str(payload.get("apiKey") or "").strip()
                con.execute(
                    """
                    INSERT INTO channels (id, scope, owner_user_id, name, protocol, base_url, api_key, enabled, models_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (cid, scope, owner, name, protocol, base_url, api_key, enabled, json.dumps(clean_models, ensure_ascii=False), now),
                )
            row = con.execute("SELECT * FROM channels WHERE id = ?", (cid,)).fetchone()
            return self._row_to_channel(row, include_secret=False)

    def mark_tools(self, channel_id: str, model_id: str, on: bool) -> None:
        """用过以后知道了模型会不会用工具，记到接口上。"""
        with self._lock, self._conn() as con:
            row = con.execute("SELECT models_json FROM channels WHERE id = ?", (channel_id,)).fetchone()
            models = json.loads(row["models_json"]) if row else []
            hit = [m for m in models if m["id"] == model_id and m.get("supportsTools") is not on]
            if hit:
                hit[0]["supportsTools"] = on
                con.execute("UPDATE channels SET models_json = ? WHERE id = ?", (json.dumps(models, ensure_ascii=False), channel_id))

    def delete_channel(self, user_id: str, is_admin: bool, channel_id: str) -> bool:
        with self._lock, self._conn() as con:
            row = con.execute("SELECT scope, owner_user_id FROM channels WHERE id = ?", (channel_id,)).fetchone()
            if not row:
                return False
            if row["scope"] == "public" and not is_admin:
                raise PermissionError("admin_required")
            if row["scope"] == "personal" and row["owner_user_id"] != user_id:
                raise PermissionError("not_owner")
            con.execute("DELETE FROM channels WHERE id = ?", (channel_id,))
            if row["scope"] == "public":
                con.execute("INSERT OR IGNORE INTO removed_channels (id) VALUES (?)", (channel_id,))
            return True
