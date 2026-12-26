"""估计还要等多久：开机、排队、下载模型、出图。只读，全部由以往的实际用时推算。"""
from __future__ import annotations

import json
import statistics
from typing import Any

from .state import State

#: 每一步平常要多少秒（2026-12-25 实测），按先后顺序
BOOT_STEPS = {State.ALLOCATING: 40.0, State.INSTALLING: 60.0, State.DOWNLOADING: 55.0, State.BOOTING: 5.0}
#: 隔这么久没画，中间多半关过机，模型要重新装进显存
NEW_VM_GAP = 1200.0
MODEL_EXT = (".safetensors", ".sft", ".ckpt", ".pth", ".gguf")


def boot_left(session, now: float) -> float:
    """显卡还要多久能用。能用时是 0，关着时是整个开机过程。"""
    state = session.machine.state
    if state == State.READY:
        return 0.0
    steps = list(BOOT_STEPS)
    if state not in BOOT_STEPS:
        return sum(BOOT_STEPS.values()) + (20.0 if state in (State.STOPPING, State.SWITCHING) else 0.0)
    spent = now - float((session.stage_durations.get(state.value) or {}).get("start") or now)
    left = max(BOOT_STEPS[state] - spent, 5.0)
    later = sum(BOOT_STEPS[s] for s in steps[steps.index(state) + 1:])
    download = download_left(session)
    if download is None or state == State.ALLOCATING:
        return left + later
    # 装环境时已经在下载了，两边同时进行
    if state == State.INSTALLING:
        return max(left + 20.0, download) + BOOT_STEPS[State.BOOTING]
    return max(download, 3.0) + (later if state == State.DOWNLOADING else 0.0)


def download_left(session) -> float | None:
    """正在下载时还要多少秒，还没有数字时为 None。"""
    d = session.progress.get("download")
    if not isinstance(d, dict) or not d.get("bytes_total"):
        return None
    try:
        return max(0.0, float(d.get("eta_s") or 0))
    except (TypeError, ValueError):
        return None


class Estimator:
    """记住每一组模型平常画一张要多久。连着用同一组模型快，换模型或刚开机慢，分开算。"""

    def __init__(self, db) -> None:
        self.db = db
        self._keys: dict[str, tuple[str, ...]] = {}
        self._read_at = float("-inf")
        self._warm: dict[tuple, float] = {}
        self._cold: dict[tuple, float] = {}
        self._last: tuple[tuple, float] | None = None

    def key(self, job_id: str) -> tuple[str, ...]:
        """这个任务用到的模型文件。只看选模型的栏位，描述里写的文件名不算。"""
        if job_id not in self._keys:
            with self.db._get_conn() as conn:
                row = conn.execute("SELECT prompt_json FROM jobs WHERE id = ?", (job_id,)).fetchone()
            self._keys[job_id] = _models(row["prompt_json"] if row else None)
        return self._keys[job_id]

    def _refresh(self, now: float) -> None:
        if now - self._read_at < 60:
            return
        self._read_at = now
        with self.db._get_conn() as conn:
            rows = conn.execute(
                "SELECT id, started_at, finished_at FROM jobs WHERE status = 'completed' AND started_at IS NOT NULL "
                "AND finished_at > started_at ORDER BY started_at DESC LIMIT 200").fetchall()
        if len(self._keys) > 2000:
            self._keys.clear()
        warm: dict[tuple, list[float]] = {}
        cold: dict[tuple, list[float]] = {}
        last = None
        for row in reversed(rows):
            key = self.key(row["id"])
            same = last and last[0] == key and row["started_at"] - last[1] < NEW_VM_GAP
            (warm if same else cold).setdefault(key, []).append(row["finished_at"] - row["started_at"])
            last = (key, row["finished_at"])
        self._warm = {k: statistics.median(v[-8:]) for k, v in warm.items()}
        self._cold = {k: statistics.median(v[-5:]) for k, v in cold.items()}
        self._last = last

    def typical(self, key: tuple, cold: bool) -> float:
        warm, first = self._warm.get(key), self._cold.get(key)
        if cold:
            return max(first or 0.0, warm or 0.0) if first else (warm + 60.0 if warm else 90.0)
        return warm or (first * 0.5 if first else 45.0)

    def waits(self, session, email: str, running: list[dict], queued: list[dict], now: float) -> list[dict[str, Any]]:
        """这个人每个没画完的任务：前面还有几个，还要多少秒。前面的人只算数量和时间，不带出任何内容。"""
        mine = [j for j in (*running, *queued) if (j.get("submitted_by") or "").lower() == email]
        if not mine:
            return []
        self._refresh(now)
        at = boot_left(session, now)
        ready = session.machine.state == State.READY
        before = self._last[0] if ready and self._last and now - self._last[1] < NEW_VM_GAP else None
        out = []
        for n, job in enumerate((*running, *queued)):
            key = self.key(job["id"])
            need = self.typical(key, key != before)
            before = key
            late = False
            if job["status"] == "archiving":
                need = 5.0
            elif job["status"] == "running" and ready:
                spent = now - float(job.get("started_at") or now)
                late = spent > need and not session.fetching
                need = max(need - spent, 5.0)
                if session.fetching:  # 下完还要装进显存再画
                    left = download_left(session)
                    need = max(need, (45.0 if left is None else left) + self.typical(key, False) + 15.0)
            at += need
            if job in mine:
                out.append({"id": job["id"], "client_prompt_id": job.get("client_prompt_id"),
                            "ahead": n, "eta_s": round(at), "late": late})
        return out


def _models(prompt_json: str | None) -> tuple[str, ...]:
    try:
        prompt = json.loads(prompt_json or "{}")
    except ValueError:
        return ()
    names = set()
    for node in prompt.values() if isinstance(prompt, dict) else ():
        inputs = node.get("inputs") if isinstance(node, dict) else None
        for field, value in (inputs or {}).items() if isinstance(inputs, dict) else ():
            if "name" in field and isinstance(value, str) and value.lower().endswith(MODEL_EXT):
                names.add(value.replace("\\", "/").rsplit("/", 1)[-1])
    return tuple(sorted(names))


def estimator(db) -> Estimator:
    found = getattr(db, "_estimator", None)
    if found is None:
        found = db._estimator = Estimator(db)
    return found
