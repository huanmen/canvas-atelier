"""我的模板和模板收藏。

我的模板由使用者从自己画好的卡片存下，默认只有本人可见；管理员可以把自己的设为所有人可用。
"""
from __future__ import annotations

import io
import json
import time
import uuid
from pathlib import Path
from typing import Any, Callable

from service import APIError
from workflows import KREA_TEMPLATES, PLAIN_MODELS, STYLE_META, is_shared_source

RATIOS = ("1:1", "3:4", "2:3", "9:16", "4:3", "3:2", "16:9")
MODES = ("", "t2i", "i2i", "edit", "redraw", "pose", "line")
SIDE = 640
MAX_MINE = 300

_ready: set[str] = set()


def _text(value: Any, limit: int) -> str:
    return value.strip()[:limit] if isinstance(value, str) else ""


class MyTemplates:
    def __init__(self, db, data: Path, view: Callable):
        self.db, self.dir, self.view = db, data / "templates", view
        key = str(db.db_path)
        if key not in _ready:
            with db._lock, db._conn() as con:
                con.executescript("""
                    CREATE TABLE IF NOT EXISTS my_templates (
                        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, name TEXT NOT NULL, shared INTEGER NOT NULL DEFAULT 0,
                        card_json TEXT NOT NULL, created_at INTEGER NOT NULL);
                    CREATE INDEX IF NOT EXISTS idx_my_templates_user ON my_templates(user_id);
                    CREATE TABLE IF NOT EXISTS template_stars (user_id TEXT NOT NULL, template_id TEXT NOT NULL, created_at INTEGER NOT NULL,
                        PRIMARY KEY (user_id, template_id));
                """)
            _ready.add(key)

    def _row(self, template_id: str) -> dict[str, Any] | None:
        with self.db._lock, self.db._conn() as con:
            row = con.execute("SELECT * FROM my_templates WHERE id = ?", (template_id,)).fetchone()
            return dict(row) if row else None

    def _mine(self, user: dict[str, Any], template_id: str) -> dict[str, Any]:
        row = self._row(template_id)
        if not row or row["user_id"] != user["id"]:
            raise APIError(404, "not_found", "没有找到这个模板，请刷新后再看")
        return row

    @staticmethod
    def _name(value: Any) -> str:
        name = _text(value, 40)
        if not name:
            raise APIError(400, "bad_request", "模板要有名字")
        return name

    @staticmethod
    def _shared(user: dict[str, Any], value: Any) -> int:
        if value and not user["isAdmin"]:
            raise APIError(403, "admin_required", "只有管理员能把模板给所有人用")
        return int(bool(value))

    @staticmethod
    def _card(value: Any) -> dict[str, Any]:
        """只留画图要用的设定，别的一律不收。"""
        value = value if isinstance(value, dict) else {}
        card = {
            "styleId": _text(value.get("styleId"), 40), "templateId": _text(value.get("templateId"), 80), "source": _text(value.get("source"), 200) or "shared",
            "mode": _text(value.get("mode"), 20), "ratio": _text(value.get("ratio"), 5), "outRatio": _text(value.get("outRatio"), 5),
            "prompt": _text(value.get("prompt"), 8000), "needsRef": value.get("needsRef") is True, "params": {},
        }
        params = value.get("params")
        if isinstance(params, dict):
            card["params"] = {str(k)[:60]: v for k, v in list(params.items())[:20] if isinstance(v, (bool, int, float)) or isinstance(v, str) and len(v) <= 100}
        if (card["styleId"] not in (*STYLE_META, *PLAIN_MODELS) or card["ratio"] not in RATIOS or card["outRatio"] not in ("", *RATIOS)
                or card["mode"] not in MODES or card["templateId"] and card["templateId"] not in KREA_TEMPLATES):
            raise APIError(400, "bad_request", "这张卡的设定存不了模板，请刷新后再试")
        if not card["prompt"]:
            raise APIError(400, "bad_request", "先写好画面描述再存")
        return card

    def _public(self, row: dict[str, Any], user: dict[str, Any]) -> dict[str, Any]:
        card, mine = json.loads(row["card_json"]), row["user_id"] == user["id"]
        # 别人用不了存模板那个人自己的接口
        if not mine and not is_shared_source(card["source"]) and not card["source"].startswith("public:"):
            card.update(source="shared", params={})
        return {"id": row["id"], "name": row["name"], "mine": mine, "shared": bool(row["shared"]), "createdAt": row["created_at"],
                "preview": f"/_studio/my-templates/{row['id']}/preview", "card": card}

    def overview(self, user: dict[str, Any]) -> dict[str, Any]:
        with self.db._lock, self.db._conn() as con:
            rows = [dict(r) for r in con.execute("SELECT * FROM my_templates WHERE user_id = ? OR shared = 1 ORDER BY created_at DESC", (user["id"],))]
            stars = [r[0] for r in con.execute("SELECT template_id FROM template_stars WHERE user_id = ? ORDER BY created_at DESC", (user["id"],))]
        return {"templates": [self._public(r, user) for r in rows], "stars": stars}

    def create(self, user: dict[str, Any], body: dict[str, Any]) -> None:
        name, shared, card = self._name(body.get("name")), self._shared(user, body.get("shared")), self._card(body.get("card"))
        with self.db._lock, self.db._conn() as con:
            if con.execute("SELECT COUNT(*) FROM my_templates WHERE user_id = ?", (user["id"],)).fetchone()[0] >= MAX_MINE:
                raise APIError(400, "too_many", f"我的模板最多存 {MAX_MINE} 个，先删掉几个不用的")
        got = self.view(user, _text(body.get("image"), 300))
        if not got:
            raise APIError(400, "no_image", "效果图没有取到，请稍后再试")
        from PIL import Image
        with Image.open(io.BytesIO(got[0])) as im:
            im = im.convert("RGBA" if "A" in im.getbands() or "transparency" in im.info else "RGB")
            im.thumbnail((SIDE, SIDE))
            out = io.BytesIO()
            im.save(out, "WEBP", quality=84)
        tid = f"my_{uuid.uuid4().hex[:16]}"
        self.dir.mkdir(parents=True, exist_ok=True)
        (self.dir / f"{tid}.webp").write_bytes(out.getvalue())
        with self.db._lock, self.db._conn() as con:
            con.execute("INSERT INTO my_templates VALUES (?, ?, ?, ?, ?, ?)", (tid, user["id"], name, shared, json.dumps(card, ensure_ascii=False), int(time.time() * 1000)))

    def update(self, user: dict[str, Any], template_id: str, body: dict[str, Any]) -> None:
        row = self._mine(user, template_id)
        name = self._name(body["name"]) if "name" in body else row["name"]
        shared = self._shared(user, body["shared"]) if "shared" in body else row["shared"]
        with self.db._lock, self.db._conn() as con:
            con.execute("UPDATE my_templates SET name = ?, shared = ? WHERE id = ?", (name, shared, template_id))

    def delete(self, user: dict[str, Any], template_id: str) -> None:
        self._mine(user, template_id)
        with self.db._lock, self.db._conn() as con:
            con.execute("DELETE FROM my_templates WHERE id = ?", (template_id,))
            con.execute("DELETE FROM template_stars WHERE template_id = ?", (template_id,))
        (self.dir / f"{template_id}.webp").unlink(missing_ok=True)

    def star(self, user: dict[str, Any], body: dict[str, Any]) -> None:
        template_id = _text(body.get("id"), 80)
        if not template_id or type(body.get("on")) is not bool:
            raise APIError(400, "bad_request", "没有说明收藏哪个模板")
        with self.db._lock, self.db._conn() as con:
            if body["on"]:
                con.execute("INSERT OR IGNORE INTO template_stars VALUES (?, ?, ?)", (user["id"], template_id, int(time.time() * 1000)))
            else:
                con.execute("DELETE FROM template_stars WHERE user_id = ? AND template_id = ?", (user["id"], template_id))

    def preview(self, user: dict[str, Any], template_id: str) -> bytes | None:
        row = self._row(template_id)
        path = self.dir / f"{template_id}.webp"
        return path.read_bytes() if row and (row["user_id"] == user["id"] or row["shared"]) and path.is_file() else None
