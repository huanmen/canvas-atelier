"""Optional browser sign-in using individually revocable database access keys."""
from __future__ import annotations

import os
import secrets
import time
from aiohttp import web

from .auth import IDENT
from .db import DB_KEY

HANDOFF_TTL_S = 60.0
HANDOFF_MAX_PENDING = 64
_HANDOFF_CODES: dict[str, tuple[str, float]] = {}

PAGE = """<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · 生图工作台</title><style>
body{font:16px system-ui;background:#f7f8f4;color:#172020;margin:10vh auto;padding:24px;max-width:440px}
main{background:white;border:1px solid #dde3db;padding:28px;border-radius:16px}
input,button{box-sizing:border-box;width:100%;font:inherit;padding:12px;margin:10px 0;border:1px solid #bcc8bc;border-radius:8px}
button{background:#205a45;color:white}small{color:#53645b}</style>
<main><h1>生图工作台</h1><p>使用管理员提供的个人访问密钥登录。</p>
<form method="post" action="/auth/login"><label>个人访问密钥
<input type="password" name="key" required maxlength="128" autocomplete="current-password"></label>
<button>登录</button></form><small>每人一个密钥。请妥善保存，不要分享自己的密钥。</small></main></html>"""


def login_page() -> web.Response:
    return web.Response(text=PAGE, content_type="text/html", headers={"Cache-Control": "no-store"})


def _prune_handoff(now: float) -> None:
    expired = [k for k, (_, exp) in _HANDOFF_CODES.items() if exp <= now]
    for k in expired:
        _HANDOFF_CODES.pop(k, None)
    while len(_HANDOFF_CODES) >= HANDOFF_MAX_PENDING:
        oldest = min(_HANDOFF_CODES.items(), key=lambda item: item[1][1])[0]
        _HANDOFF_CODES.pop(oldest, None)


def _allowed_handoff_origins(settings) -> set[str]:
    origins = {f"https://{settings.public_host}"}
    raw = os.environ.get("HANDOFF_ALLOWED_ORIGINS", "https://studio.example.com")
    for part in raw.split(","):
        p = part.strip().rstrip("/")
        if p:
            origins.add(p)
    return origins


def handoff_start_handler(settings_key):
    async def handoff_start(request: web.Request) -> web.Response:
        settings = request.app[settings_key]
        if not settings.token_login:
            return web.json_response({"error": "token_login_disabled"}, status=404)
        ident = request.get(IDENT)
        if ident is None or not ident.is_owner:
            return web.json_response({"error": "owner_required"}, status=403)
        auth = request.headers.get("Authorization", "")
        key = auth[7:].strip() if auth.startswith("Bearer ") else request.cookies.get("agent_token", "")
        info = request.app[DB_KEY].verify_token(key) if 20 <= len(key) <= 128 else None
        if not info or info["email"].lower() != ident.email.lower():
            return web.json_response({"error": "invalid_token"}, status=401)
        now = time.monotonic()
        _prune_handoff(now)
        code = secrets.token_urlsafe(32)
        _HANDOFF_CODES[code] = (key, now + HANDOFF_TTL_S)
        return web.json_response({
            "code": code,
            "expires_in": int(HANDOFF_TTL_S),
            "target_url": f"https://{settings.public_host}/auth/handoff",
        }, headers={"Cache-Control": "no-store"})
    return handoff_start


def middleware(settings_key):
    @web.middleware
    async def token_login_mw(request, handler):
        settings = request.app[settings_key]
        if not settings.token_login or request.path not in ("/auth/login", "/auth/logout", "/auth/handoff"):
            return await handler(request)
        if request.method == "GET" and request.path == "/auth/login":
            return login_page()
        if request.method != "POST":
            return web.Response(status=405)
        origin = request.headers.get("Origin")
        if request.path == "/auth/handoff":
            if origin not in _allowed_handoff_origins(settings):
                return web.Response(status=403, text="Invalid origin")
            if request.content_length is None or request.content_length > 1024:
                return web.Response(status=413)
            body = await request.post()
            code = str(body.get("code", "")).strip()
            now = time.monotonic()
            entry = _HANDOFF_CODES.pop(code, None) if code else None
            _prune_handoff(now)
            if not entry or entry[1] <= now:
                return web.Response(status=401, text="登录交接码无效或已过期，请从画布重新点击打开。", headers={"Cache-Control": "no-store"})
            key = entry[0]
            info = request.app[DB_KEY].verify_token(key) if 20 <= len(key) <= 128 else None
            if not info or (settings.allowed_emails and info["email"].lower() not in settings.allowed_emails):
                return web.Response(status=401, text="访问密钥无效，请联系管理员。", headers={"Cache-Control": "no-store"})
            response = web.HTTPSeeOther("/?editor=1")
            response.set_cookie("agent_token", key, path="/", secure=True, httponly=True,
                                samesite="Strict", max_age=7 * 86400)
            response.headers["Cache-Control"] = "no-store"
            return response
        # Only the configured HTTPS origin can create or clear browser sessions.
        if origin != f"https://{settings.public_host}":
            return web.Response(status=403, text="Invalid origin")
        if request.path == "/auth/logout":
            response = web.HTTPSeeOther("/auth/login")
            response.del_cookie("agent_token", path="/")
            return response
        if request.content_length is None or request.content_length > 1024:
            return web.Response(status=413)
        body = await request.post()
        key = str(body.get("key", ""))
        info = request.app[DB_KEY].verify_token(key) if 20 <= len(key) <= 128 else None
        if not info or (settings.allowed_emails and info["email"].lower() not in settings.allowed_emails):
            return web.Response(status=401, text="访问密钥无效，请联系管理员。", headers={"Cache-Control": "no-store"})
        response = web.HTTPSeeOther("/")
        response.set_cookie("agent_token", key, path="/", secure=True, httponly=True,
                            samesite="Strict", max_age=7 * 86400)
        response.headers["Cache-Control"] = "no-store"
        return response
    return token_login_mw
