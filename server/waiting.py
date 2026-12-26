"""提前开机，以及每个没画完的任务大约还要等多久。

共享显卡的估计由显卡网关给出：只有它知道所有人的队列、开机进度和每组模型平常的用时。
外部接口看不到进度，用同一个接口最近几次的用时推算。网关是旧版、没带这些数字时一律不写。
"""
from __future__ import annotations

import json
import statistics
import time
from typing import Any, Callable

from service import APIError
from workflows import is_shared_source

ACTIVE = ("queued", "running")
REFUSED = {
    "monthly_budget": "这个月的显卡额度用完了，下个月 1 号恢复。急用请找管理员",
    "daily_budget": "今天的显卡额度用完了，明天恢复",
    "low_balance": "显卡余额不够了，请找管理员",
    "quiet_hours": "现在是停机时段，晚点再来",
    "personal_daily_limit": "你今天的张数用完了，北京时间 0 点后可以继续",
}
DOWN = {
    **REFUSED,
    "no_stock": "谷歌那边暂时没有空闲的显卡",
    "refused": "谷歌没有批准开显卡，要等管理员处理",
    "stuck": "连续几次没有开成",
}


def unavailable(reason: str, retry: Any = None, can_wake: bool = False) -> dict[str, Any]:
    """显卡用不了。画布照常用，网页只锁住显卡上的模型。"""
    return {"kind": "unavailable", "reason": DOWN.get(reason, reason), "retryInSec": _whole(retry), "canWake": can_wake}


def down(live: dict[str, Any]) -> dict[str, Any] | None:
    """网关说显卡用不了时的说明；能用，或网关是旧版没说，都是 None。"""
    found = live.get("down")
    if not isinstance(found, dict):
        return None
    code = str(found.get("reason") or "")
    return unavailable(code if code in DOWN else "显卡暂时开不了", found.get("retry_in"), code == "stuck")


def _num(value: Any) -> float | None:
    return max(0.0, float(value)) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _whole(value: Any) -> int | None:
    found = _num(value)
    return None if found is None else round(found)


def timing(live: dict[str, Any]) -> dict[str, Any]:
    """整张显卡的两个时间：还要多久能用，没人用的话还有多久关机。"""
    if down(live):
        return {"readyInSec": None, "offInSec": None}
    return {"readyInSec": _whole(live.get("boot_left_sec")), "offInSec": _whole(live.get("idle_left_sec"))}


def waits(db, user_id: str, live: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """本站任务编号 → 前面还有几个、还要多少秒。"""
    rows = [r for r in live.get("your_jobs") or [] if isinstance(r, dict)]
    if not rows:
        return {}
    by_id = {r.get("id"): r for r in rows if r.get("id")}
    by_prompt = {r.get("client_prompt_id"): r for r in rows if r.get("client_prompt_id")}
    fetching = live.get("fetching") if isinstance(live.get("fetching"), dict) else None
    out = {}
    for job in db.list_jobs(user_id, limit=40):
        if job["status"] not in ACTIVE or not is_shared_source(job["source"]):
            continue
        row = by_id.get(job.get("comfyJobId")) or by_prompt.get(job.get("comfyPromptId"))
        if not row:
            continue
        ahead = _whole(row.get("ahead"))
        stuck = down(live)  # 不知道什么时候有卡，就不估时间
        wait = {"ahead": ahead, "etaSec": None if stuck else _whole(row.get("eta_s")), "late": not stuck and row.get("late") is True}
        if fetching and ahead == 0:
            wait["download"] = {"done": _num(fetching.get("done")) or 0.0, "total": _num(fetching.get("total")) or 0.0}
        out[job["id"]] = wait
    return out


def add_external_eta(db, jobs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """外部接口的任务：最近几次用时的中位数，减去已经等的时间。没画过的接口不估。"""
    waiting = [j for j in jobs if j["status"] in ACTIVE and not is_shared_source(j["source"])]
    if not waiting:
        return jobs
    usual = {}
    with db._lock, db._conn() as con:
        for source in {j["source"] for j in waiting}:
            took = [r[0] / 1000 for r in con.execute(
                "SELECT finished_at - created_at FROM jobs WHERE source = ? AND status = 'done' AND finished_at > created_at "
                "ORDER BY created_at DESC LIMIT 8", (source,))]
            if took:
                usual[source] = statistics.median(took)
    now = time.time()
    ids = {j["id"] for j in waiting}
    return [{**j, "etaSec": max(3, round(usual[j["source"]] - spent)), "late": spent > usual[j["source"]]}
            if j["id"] in ids and j["source"] in usual and (spent := now - j["createdAt"] / 1000) >= 0 else j for j in jobs]


def wake(gate: Callable, members, user: dict[str, Any], token: str | None) -> dict[str, Any]:
    """提前开机。没有名额的人不能开，免得开了也画不了。"""
    if not token:
        raise APIError(403, "no_comfy_token", "当前账号没有开通共享显卡")
    quota = members.quota(user)["gpu"]
    if quota["limit"] == 0:
        raise APIError(403, "quota_closed", "管理员没有给你开放共享显卡")
    if quota["limit"] is not None and quota["used"] >= quota["limit"]:
        raise APIError(429, "quota_used", REFUSED["personal_daily_limit"])
    try:
        status, raw, _ = gate("POST", "/_gate/wake", token, json_body={}, timeout=20)
        body = json.loads(raw.decode("utf-8", "replace"))
    except (OSError, ValueError) as e:
        raise APIError(502, "gpu_unavailable", "显卡没有回应，请稍后再试") from e
    if status not in (200, 202) or not isinstance(body, dict):
        error = body.get("error") if isinstance(body, dict) else None
        code = error.get("code") if isinstance(error, dict) else error
        raise APIError(429 if status == 429 else 409 if code in REFUSED else 502, "wake_refused", REFUSED.get(str(code), "没有开成，请稍后再试"))
    if body.get("state") == "stopping":
        raise APIError(409, "stopping", "显卡正在关机，半分钟后再点")
    return {"started": body.get("joined") is not True, "state": str(body.get("state") or "")}
