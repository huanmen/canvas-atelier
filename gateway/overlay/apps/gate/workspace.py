"""Restricted personal workspaces sharing a serial GPU queue.

Identity is supplied by the existing verified Access JWT middleware. Guests
submit administrator-installed templates and never reach the raw Comfy proxy.
"""
from __future__ import annotations

import asyncio
import copy
import json
from pathlib import Path

from aiohttp import web

from .auth import IDENT
from .db import DB_KEY
from .eta import boot_left, estimator
from .members import daily_limit, day_start
from .stopper import gpu_down


def reject(status: int, code: str) -> web.Response:
    return web.json_response({"error": code}, status=status)


def registry(settings) -> dict:
    path = Path(settings.state_dir) / "workspace-templates.json"
    if not path.exists():
        return {}
    result = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(result, dict):
        raise ValueError("workspace template registry must be an object")
    return result


def counts(db, email: str) -> dict:
    return db.user_counts(email, day_start())


def limit_reached(db, settings, email: str) -> bool:
    c = counts(db, email)
    active = sum(c.get(status, 0) for status in ("queued", "running", "archiving", "interrupted"))
    daily = daily_limit(db, settings, email)
    return active >= settings.user_active_jobs or (daily is not None and c["daily"] >= daily)


def daily_limit_reached(db, settings, email: str) -> bool:
    daily = daily_limit(db, settings, email)
    return daily is not None and counts(db, email)["daily"] >= daily




def build_live_payload(db, session, settings, identity) -> dict:
    """Read-only GPU + queue status for the studio pill. Never calls session.touch()."""
    st = session.status()
    email = (identity.email or "").lower()
    active_rows = (
        db.list_jobs(status="running", limit=200, offset=0)
        + db.list_jobs(status="archiving", limit=200, offset=0)
        + db.list_jobs(status="queued", limit=500, offset=0)
    )
    running_rows = [j for j in active_rows if j.get("status") in ("running", "archiving")]
    queued_rows = sorted(
        [j for j in active_rows if j.get("status") == "queued"],
        key=lambda j: (j.get("created_at") or 0.0, j.get("id") or ""),
    )
    your_running = [j for j in running_rows if (j.get("submitted_by") or "").lower() == email]
    your_queued = [j for j in queued_rows if (j.get("submitted_by") or "").lower() == email]
    if your_running:
        your_ahead = 0
        your_job_id = your_running[0]["id"]
    elif your_queued:
        first_id = your_queued[0]["id"]
        idx = next((i for i, j in enumerate(queued_rows) if j["id"] == first_id), 0)
        your_ahead = len(running_rows) + idx
        your_job_id = first_id
    else:
        your_ahead = 0
        your_job_id = None
    progress = st.get("progress") or {}
    stage = str(progress.get("stage") or "")
    state = str(st.get("state") or "")
    download = progress.get("download") if isinstance(progress.get("download"), dict) else {}
    stage_progress_map = {
        "allocating": 0.08,
        "installing": 0.28,
        "bootstrapping": 0.28,
        "downloading": 0.40,
        "download": 0.40,
        "booting": 0.84,
        "starting_comfy": 0.84,
        "comfy_boot": 0.84,
        "smoke_testing": 0.94,
        "verifying": 0.94,
        "switching": 0.55,
    }
    wake_progress = stage_progress_map.get(stage, stage_progress_map.get(state, 0.2 if state not in ("", "sleeping", "ready", "failed", "stopping") else 0.0))
    if state == "downloading" or stage in ("download", "downloading"):
        total = float(download.get("bytes_total") or 0)
        done = float(download.get("bytes_done") or 0)
        if total > 0:
            wake_progress = 0.35 + 0.45 * max(0.0, min(1.0, done / total))
    rem = st.get("remaining_s")
    idle_remaining_sec = int(max(0, round(rem))) if isinstance(rem, (int, float)) else None
    idle_timeout_sec = int(settings.auto_stop.idle_timeout_min * 60)
    now = session.clock()
    ready = state == "ready"
    idle_left = None
    if ready and idle_timeout_sec and not active_rows:
        idle_left = int(max(0, idle_timeout_sec - (now - session.last_activity)))
        if idle_remaining_sec is not None:
            idle_left = min(idle_left, idle_remaining_sec)
    fetching = None
    if ready and session.fetching:  # 不常用的模型第一次用到，正在下载
        fetching = {"done": float(download.get("bytes_done") or 0) / 1e9, "total": float(download.get("bytes_total") or 0) / 1e9}
    running_rows.sort(key=lambda j: (j.get("created_at") or 0.0, j.get("id") or ""))
    return {
        "boot_left_sec": round(boot_left(session, now)),
        "idle_left_sec": idle_left,
        "fetching": fetching,
        "your_jobs": estimator(db).waits(session, email, running_rows, queued_rows, now),
        "state": st.get("state", "sleeping"),
        "down": gpu_down(session, settings.state_dir, len(queued_rows)),
        "stage": stage,
        "wake_progress": wake_progress,
        "download_done_gb": download.get("done_gb"),
        "download_total_gb": download.get("total_gb"),
        "files_done": download.get("files_done"),
        "files_total": download.get("files_total"),
        "idle_timeout_sec": idle_timeout_sec,
        "idle_remaining_sec": idle_remaining_sec,
        "queue_total": len(queued_rows),
        "running_total": len(running_rows),
        "your_ahead": your_ahead,
        "your_running": bool(your_running),
        "your_queued": len(your_queued),
        "your_job_id": your_job_id,
        "active_profile": st.get("profile") or settings.default_profile,
        "you": {"email": identity.email, "owner": bool(identity.is_owner)},
    }


def make_middleware(settings_key, jobs_key, session_key, web_dir):
    submissions = asyncio.Lock()
    async def isolated_workspace(request, handler):
        settings = request.app[settings_key]
        if not settings.isolate_users:
            return await handler(request)
        identity = request.get(IDENT)
        if identity is None:
            return await handler(request)  # Existing auth middleware decides public routes.
        if identity.is_owner:
            response = await handler(request)
            if request.path.startswith("/_gate/archive/"):
                response.headers["Cache-Control"] = "private, no-store"
            return response
        db = request.app[DB_KEY]
        path, method = request.path, request.method
        if not identity.email:
            return reject(403, "verified_identity_required")
        if method not in ("GET", "HEAD"):
            origin = request.headers.get("Origin")
            if origin and origin not in (f"https://{request.host}", f"http://{request.host}"):
                return reject(403, "cross_origin_request")
        if path in ("/", "/index.html") and method == "GET":
            response = web.Response(text=(web_dir / "workspace.html").read_text(encoding="utf-8"), content_type="text/html")
        elif path == "/_gate/workspace/templates" and method == "GET":
            response = web.json_response({"templates": [
                {"id": key, "title": entry.get("title", key)}
                for key, entry in registry(settings).items()
            ]})
        elif path == "/_gate/live" and method == "GET":
            response = web.json_response(build_live_payload(db, request.app[session_key], settings, identity))
        elif path == "/_gate/status" and method == "GET":
            response = web.json_response({
                "state": request.app[session_key].machine.state.value,
                "you": {"email": identity.email, "owner": False},
                "counts": counts(db, identity.email),
                "limits": {"active": settings.user_active_jobs, "daily": daily_limit(db, settings, identity.email)},
            })
        elif path == "/_gate/wake" and method == "POST":
            # 提前开机。成员不能选机型和配置；每月总额度由 session.wake 把关，没人用照样 20 分钟后关
            if daily_limit_reached(db, settings, identity.email):
                return reject(429, "personal_daily_limit")
            res = await request.app[session_key].wake(None, by=identity.email)
            if res.refused:
                return reject(409, res.refused)
            response = web.json_response({"joined": res.joined, "state": res.state}, status=200 if res.joined else 202)
        elif path == "/_gate/workspace/jobs" and method == "POST":
            if limit_reached(db, settings, identity.email):
                return reject(429, "personal_job_limit")
            try:
                body = await request.json()
                if not isinstance(body, dict) or set(body) - {"template", "prompt", "seed"}:
                    return reject(400, "invalid_parameters")
                prompt, seed = body.get("prompt"), body.get("seed", 42)
                if not isinstance(prompt, str) or not 1 <= len(prompt.strip()) <= 4000:
                    return reject(400, "invalid_prompt")
                if type(seed) is not int or not 0 <= seed <= 2**53 - 1:
                    return reject(400, "invalid_seed")
                template_id = body.get("template")
                if not isinstance(template_id, str):
                    return reject(400, "invalid_template")
                entry = registry(settings).get(template_id)
                if entry is None:
                    return reject(404, "template_not_found")
                # Registry and graph files are installed by the administrator, never by callers.
                graph = copy.deepcopy(json.loads(Path(entry["workflow_file"]).read_text(encoding="utf-8")))
                graph[str(entry["prompt_node"])]["inputs"][entry.get("prompt_field", "text")] = prompt.strip()
                graph[str(entry["seed_node"])]["inputs"][entry.get("seed_field", "seed")] = seed
                job = await request.app[jobs_key].enqueue_prompt(
                    graph, profile_id=entry["profile_id"], submitted_by=identity.email,
                    workflow_id=template_id,
                )
                response = web.json_response(job, status=202)
            except (ValueError, TypeError):
                return reject(400, "invalid_request")
        elif path == "/_gate/jobs" and method == "GET":
            try:
                limit = max(1, min(200, int(request.query.get("limit", 50))))
                offset = max(0, int(request.query.get("offset", 0)))
            except ValueError:
                return reject(400, "invalid_pagination")
            c = counts(db, identity.email)
            response = web.json_response({"jobs": db.user_jobs(identity.email, limit, offset),
                                          "total": c["total"], "counts": c, "limit": limit, "offset": offset})
        elif request.match_info.get("job_id") and path.startswith("/_gate/jobs/"):
            job = db.get_job(request.match_info["job_id"], include_prompt=False)
            if not job or job["submitted_by"].lower() != identity.email.lower():
                return reject(404, "not_found")
            if method == "POST" and path.endswith("/retry") and limit_reached(db, settings, identity.email):
                return reject(429, "personal_job_limit")
            if method == "POST" and path.endswith("/cancel") and job["status"] in ("running", "archiving"):
                return reject(409, "running_cancel_requires_administrator")
            if method == "DELETE" and job["status"] in ("running", "archiving"):
                return reject(409, "running_delete_requires_administrator")
            response = await handler(request)
        elif request.match_info.get("asset_id") and path.startswith("/_gate/archive/") and method in ("GET", "HEAD"):
            if not db.user_owns_asset(identity.email, request.match_info["asset_id"]):
                return reject(404, "not_found")
            response = await handler(request)
        else:
            # Includes raw history, /view, uploads, /ws, MCP, logs, userdata and admin controls.
            return reject(403, "administrator_route")
        response.headers["Cache-Control"] = "private, no-store"
        response.headers["Vary"] = "Cookie, Authorization, Cf-Access-Jwt-Assertion"
        return response
    @web.middleware
    async def guarded_workspace(request, handler):
        settings = request.app[settings_key]
        identity = request.get(IDENT)
        if settings.isolate_users and identity and not identity.is_owner and request.method == "POST" and (
            request.path == "/_gate/workspace/jobs" or request.path.endswith("/retry")
        ):
            async with submissions:
                return await isolated_workspace(request, handler)
        return await isolated_workspace(request, handler)
    return guarded_workspace


async def workspace_route(request):
    # Real handling occurs in the middleware after verified authentication.
    return reject(403, "workspace_for_invited_users")


def private_response_headers(settings_key):
    async def prepare(request, response):
        identity = request.get(IDENT)
        if request.app[settings_key].isolate_users and (
            request.path.startswith("/_gate/archive/") or (identity and not identity.is_owner)
        ):
            if request.path.startswith(("/assets/", "/scripts/", "/locales/", "/fonts/")):
                response.headers["Cache-Control"] = "private, max-age=86400"
                return
            response.headers["Cache-Control"] = "private, no-store"
            response.headers["Vary"] = "Cookie, Authorization, Cf-Access-Jwt-Assertion"
    return prepare
