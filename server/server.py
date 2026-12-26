"""Studio Adapter HTTP server (127.0.0.1:18091).

Bridges studio.example.com <-> ComfyUI single-L4 gate
and external OpenAI-compatible APIs with strict 5-user isolation.
"""
from __future__ import annotations

import base64
import hashlib
import io
import json
import logging
import mimetypes
import os
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import weakref
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import waiting
from accounts import Accounts, set_cookie, token_in
from ai_client import UpstreamError, call_chat, call_external_image, fetch_models, probe_tools
from db import StudioDB
from workflows import build_comfy_prompt, build_cutout, build_edit, build_control, build_upscale, clean_edit_prompt, CONTROLS, EDIT_MODELS, MAX_REFS, TOOLS, ToolError, upscale_multiplier, is_shared_source, SHARED_MODELS, KREA_TEMPLATES, REFERENCE_TEMPLATE
from image_models import (browser_channels, image_catalogue, public_pools, pool_parameters,
                          resolve_pool, rotated_members, validate_parameters)
from gallery import Gallery
from members import Members
from mytemplates import MyTemplates
from service import APIError, StudioService, choose_model, ids, session_fields, text

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("studio-adapter")

LISTEN_HOST = os.environ.get("STUDIO_ADAPTER_HOST", "127.0.0.1")
LISTEN_PORT = int(os.environ.get("STUDIO_ADAPTER_PORT", "18091"))
COMFY_INTERNAL = os.environ.get("COMFY_INTERNAL_URL", "http://127.0.0.1:18081").rstrip("/")
DATA_DIR = Path(os.environ.get("STUDIO_ADAPTER_DATA", "/var/lib/studio-adapter"))
SECRETS_FILE = Path(os.environ.get("STUDIO_ADAPTER_SECRETS", "/etc/studio-adapter/secrets.json"))

ASSETS_DIR = DATA_DIR / "assets"
WORKS_DIR = DATA_DIR / "works"
ASSETS_DIR.mkdir(parents=True, exist_ok=True)
WORKS_DIR.mkdir(parents=True, exist_ok=True)

DB = StudioDB(DATA_DIR / "studio.db")


def load_secrets() -> dict[str, Any]:
    if not SECRETS_FILE.is_file():
        return {"comfy_tokens": {}, "seed_channels": []}
    return json.loads(SECRETS_FILE.read_text(encoding="utf-8"))


SECRETS = load_secrets()
if SECRETS.get("seed_channels"):
    DB.seed_public_channels(SECRETS["seed_channels"])


def accounts() -> Accounts:
    return Accounts(DB)


def signed_in(cookie_header: str) -> dict[str, Any] | None:
    return accounts().user_of(token_in(cookie_header))


def members() -> Members:
    return Members(DB, SECRETS, comfy_request, DATA_DIR, ASSETS_DIR, WORKS_DIR)


def gallery() -> Gallery:
    return Gallery(DB, comfy_request, members(), WORKS_DIR, DATA_DIR)


def my_templates() -> MyTemplates:
    return MyTemplates(DB, DATA_DIR, image_view)


def comfy_token_for(username: str) -> str | None:
    return members().token(username)


def comfy_request(
    method: str,
    path: str,
    token: str,
    *,
    json_body: dict[str, Any] | None = None,
    raw_body: bytes | None = None,
    content_type: str | None = None,
    timeout: int = 25,
) -> tuple[int, bytes, str]:
    headers: dict[str, str] = {"Authorization": f"Bearer {token}"}
    # 网关把普通成员带来源的 /_gate 写请求（取消、开机）当成跨站拒绝；这里是服务器之间调用，不带来源
    if not path.startswith("/_gate/"):
        headers["Origin"] = "https://comfy.example.com"
    data = raw_body
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        headers["Content-Type"] = "application/json"
    elif content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(COMFY_INTERNAL + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read(), resp.headers.get("Content-Type", "application/json")
    except urllib.error.HTTPError as e:
        return e.code, e.read(), e.headers.get("Content-Type", "application/json")


def submit_graph(token: str, graph: dict[str, Any]) -> tuple[int, str]:
    """交给共享队列。编号由这边定：没等到回复时原样再交一次，网关认得编号，不会排两遍。"""
    number = str(uuid.uuid4())
    for last in (False, True):
        try:
            st, raw, _ = comfy_request("POST", "/api/prompt", token, json_body={"prompt": graph, "prompt_id": number}, timeout=25)
            break
        except OSError:
            if last:
                raise
    return st, str(json.loads(raw.decode("utf-8", "replace")).get("prompt_id") or "") if st == 200 else ""


# 在编辑器里打开还没放图的工作流时，载入图片的节点先写这个名字，等人自己选图
EDITOR_BLANK = "请选一张图片.png"


def upload_ref_to_comfy(token: str, filename: str, mime: str, content: bytes) -> str:
    boundary = f"----ComfyRef{uuid.uuid4().hex}"
    parts = [
        f"--{boundary}\r\n".encode(),
        f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'.encode(),
        f"Content-Type: {mime}\r\n\r\n".encode(),
        content,
        f"\r\n--{boundary}--\r\n".encode(),
    ]
    body = b"".join(parts)
    status, resp_bytes, _ = comfy_request(
        "POST", "/upload/image", token, raw_body=body, content_type=f"multipart/form-data; boundary={boundary}", timeout=30
    )
    if status != 200:
        raise RuntimeError(f"上传参考图到 L4 失败 (HTTP {status}): {resp_bytes.decode('utf-8', 'replace')[:180]}")
    parsed = json.loads(resp_bytes.decode("utf-8", "replace"))
    name = parsed.get("name")
    if not name:
        raise RuntimeError("L4 未返回参考图文件名")
    return str(name)


def map_comfy_live_to_gpu_state(live: dict[str, Any]) -> dict[str, Any]:
    if found := waiting.down(live):
        return found
    state = str(live.get("state") or "sleeping")
    stage = str(live.get("stage") or state)
    stage_map = {
        "allocating": "正在申请显卡",
        "installing": "正在准备运行环境",
        "bootstrapping": "正在准备运行环境",
        "connecting": "正在连接显卡",
        "downloading": "正在装载画风模型",
        "download": "正在装载画风模型",
        "booting": "正在启动画图程序",
        "starting_comfy": "正在启动画图程序",
        "comfy_boot": "正在启动画图程序",
        "smoke_testing": "正在做启动检查",
        "verifying": "正在做启动检查",
        "switching": "正在切换画风模型",
        "stopping": "正在关闭显卡",
    }
    boot_states = {
        "waking", "allocating", "installing", "downloading", "booting",
        "smoke_testing", "switching", "connecting", "bootstrapping",
    }
    if state in boot_states:
        stage_name = stage_map.get(stage) or stage_map.get(state) or "正在唤醒共享显卡"
        done = live.get("download_done_gb")
        total = live.get("download_total_gb")
        if state == "downloading" and isinstance(done, (int, float)) and isinstance(total, (int, float)) and total > 0:
            stage_name = f"正在装载画风模型 {done:.1f}/{total:.1f} GB"
        try:
            progress = float(live.get("wake_progress") or 0)
        except (TypeError, ValueError):
            progress = 0.0
        return {"kind": "waking", "progress": max(0.0, min(1.0, progress)), "stage": stage_name}
    if live.get("your_running"):
        return {"kind": "generating", "progress": 0.55, "styleName": "共享 L4 生图中"}
    if int(live.get("your_queued", 0) or 0) > 0:
        return {"kind": "queued", "ahead": int(live.get("your_ahead", 0) or 0)}
    if state == "ready":
        rem = live.get("idle_remaining_sec")
        if int(live.get("running_total", 0) or 0) > 0 or int(live.get("queue_total", 0) or 0) > 0:
            return {"kind": "queued", "ahead": int(live.get("running_total", 0) or 0) + int(live.get("queue_total", 0) or 0)}
        sleep_in = int(rem) if isinstance(rem, (int, float)) else None
        return {"kind": "idle", "sleepInSec": sleep_in}
    if state == "stopping":
        return {"kind": "waking", "progress": 0.0, "stage": "正在关闭显卡"}
    return {"kind": "sleeping"}


_MASK_LOCKS = weakref.WeakValueDictionary()
_MASK_LOCK_GUARD = threading.Lock()


# 接口没存上时告诉使用者哪里不对
WHY_NOT_SAVED = {"invalid_base_url": "接口地址不对，要以 https:// 开头，后面不能带问号参数", "api_key_required": "换了接口地址，请重新填写 API Key"}


class MaskPermanentError(ValueError):
    pass


class MaskValidationError(ValueError):
    pass


def _mask_sidecar(job):
    return DATA_DIR / "masks" / f"{job['id']}.json"


def _clean_mask_sidecar(job):
    try:
        _mask_sidecar(job).unlink(missing_ok=True)
    except OSError:
        log.warning('mask job %s sidecar cleanup deferred', job['id'])


def _composite_mask_result(user, job, img_url, tok, finished_at=None, remote_id=None):
    """Serialize completion per job; deterministic files/rows survive interrupted retries."""
    key = (str(DB.db_path), user['id'], job['id'])
    with _MASK_LOCK_GUARD:
        lock = _MASK_LOCKS.setdefault(key, threading.RLock())
    with lock:
        current = DB.get_job(user['id'], job['id'])
        if not current:
            return None
        side = _mask_sidecar(current)
        if current['status'] == 'done':
            _clean_mask_sidecar(current)
            return current['imageUrl']
        if current['status'] in ('failed', 'cancelled'):
            return None
        wid = 'w_mask_' + hashlib.sha256(job['id'].encode()).hexdigest()[:32]
        rel = f"{user['id']}/{wid}.png"
        target = WORKS_DIR / rel
        url = f'/_studio/works/{wid}/file'
        def persist():
            persisted, changed = DB.update_active_job(user['id'], job['id'], status='done', progress=1.0,
                                    imageUrl=url, workId=wid, stage='保存', errorMessage=None,
                                    comfyJobId=remote_id or current.get('comfyJobId'),
                                    finishedAt=int((finished_at or time.time()) * 1000))
            if persisted and persisted['status'] == 'done':
                _clean_mask_sidecar(current)
                return persisted['imageUrl']
            return None
        if not side.exists() and DB.get_work_raw(user['id'], wid) and target.is_file():
            return persist()
        try:
            from mask_composite import composite_png, validate_mask
            saved = json.loads(side.read_text(encoding='utf-8'))
            original = base64.b64decode(saved['original'], validate=True)
            mask = base64.b64decode(saved['mask'], validate=True)
            radius = validate_mask(original, mask, saved.get('feather', 0))
        except Exception as exc:
            raise MaskPermanentError('图已生成，但原图或蒙版记录缺失、损坏，没能合成') from exc
        if not img_url:
            raise RuntimeError('编辑结果尚未归档')
        aid = img_url.rsplit('/', 1)[-1]
        status, edited, _ = comfy_request('GET', f'/_gate/archive/assets/{aid}', tok, timeout=30)
        if status != 200:
            raise RuntimeError('编辑结果暂时无法下载')
        try:
            png = composite_png(original, edited, mask, radius, saved.get('box'))
        except Exception as exc:
            raise MaskPermanentError('图已生成，但结果图片无法解码，没能合成') from exc
        target.parent.mkdir(parents=True, exist_ok=True)
        temporary = target.with_suffix('.tmp')
        temporary.write_bytes(png)
        os.replace(temporary, target)
        if not DB.get_work_raw(user['id'], wid):
            DB.create_work(user['id'], {**current, 'id': wid, 'relpath': rel, 'mime': 'image/png'})
        return persist()


def sync_user_comfy_jobs(user: dict[str, Any]) -> list[dict[str, Any]]:
    """Sync active L4 jobs from the gateway for this user and merge with SQLite job list."""
    jobs = DB.list_jobs(user["id"], limit=40)
    for job in jobs:
        if job.get('isMask') and job['status'] in ('done', 'cancelled'):
            _clean_mask_sidecar(job)
    tok = comfy_token_for(user["username"])
    if not tok:
        return jobs
    need_sync = [j for j in jobs if is_shared_source(j["source"]) and j["status"] in ("queued", "running")]
    if not need_sync:
        return jobs
    try:
        status, body, _ = comfy_request("GET", "/_gate/jobs?limit=50", tok, timeout=10)
    except Exception:
        return jobs
    if status != 200:
        return jobs
    try:
        remote_jobs = json.loads(body.decode("utf-8", "replace")).get("jobs", [])
    except Exception:
        return jobs
    by_prompt = {str(r.get("client_prompt_id") or ""): r for r in remote_jobs}
    by_id = {str(r.get("id") or ""): r for r in remote_jobs}

    updated = []
    for j in jobs:
        if is_shared_source(j["source"]) and j["status"] in ("queued", "running"):
            rj = by_id.get(j.get("comfyJobId") or "") or by_prompt.get(j.get("comfyPromptId") or "")
            if rj:
                rstatus = rj.get("status")
                patch: dict[str, Any] = {"comfyJobId": rj.get("id")}
                if rstatus == "queued":
                    patch["status"] = "queued"
                    patch["progress"] = 0.08
                elif rstatus in ("running", "archiving"):
                    patch["status"] = "running"
                    patch["progress"] = 0.85 if rstatus == "archiving" else 0.55
                    patch["stage"] = "保存" if rstatus == "archiving" else "生成"
                elif rstatus == "completed":
                    outputs = rj.get("outputs") or []
                    img_url = None
                    for a in outputs:
                        if str(a.get("mime", "")).startswith("image/"):
                            img_url = f"/_studio/comfy-asset/{a['id']}"
                            break
                    if j.get('isMask'):
                        try:
                            _composite_mask_result(user, j, img_url, tok, rj.get('finished_at'), rj.get('id'))
                            j = DB.get_job(user['id'], j['id']) or j
                        except Exception as exc:
                            permanent = isinstance(exc, MaskPermanentError)
                            expired = time.time() - (rj.get('finished_at') or j['createdAt'] / 1000) > 600
                            # 永久合成失败保留 sidecar，供人工恢复原图和选区。
                            try:
                                j, changed = DB.update_active_job(user['id'], j['id'], comfyJobId=rj.get('id'),
                                    status='failed' if permanent or expired else 'running', stage='保存',
                                    imageUrl=None, errorMessage=(str(exc) if permanent else
                                        '图已生成，但超过十分钟仍没能保存合成图') if permanent or expired else None,
                                    finishedAt=int(time.time() * 1000) if permanent or expired else None)
                            except Exception:
                                log.warning('mask job %s persistence deferred', j['id'])
                        updated.append(j)
                        continue
                    patch["status"] = "done"
                    patch["progress"] = 1.0
                    patch["imageUrl"] = img_url
                    patch["finishedAt"] = int((rj.get("finished_at") or time.time()) * 1000)
                elif rstatus in ("canceled", "cancelled"):
                    patch["status"] = "cancelled"
                    patch["finishedAt"] = int(time.time() * 1000)
                elif rstatus in ("failed", "error", "interrupted"):
                    patch["status"] = "failed"
                    patch["errorMessage"] = rj.get("error_message") or "L4 生图任务执行失败"
                    patch["finishedAt"] = int(time.time() * 1000)
                    if rstatus == "interrupted":
                        # 网关仍把中断的任务算作进行中。这里已按失败处理，取消它才会让出名额。
                        try:
                            comfy_request("POST", f"/_gate/jobs/{rj.get('id')}/cancel", tok, json_body={}, timeout=10)
                        except Exception:
                            log.warning("interrupted job %s slot not released", j["id"])
                j, changed = DB.update_active_job(user["id"], j["id"], **patch)
                if j.get('isMask') and (j['status'] == 'done' or
                        (changed and rstatus in ('canceled', 'cancelled', 'failed', 'error', 'interrupted'))):
                    _clean_mask_sidecar(j)
        updated.append(j)
    return updated


def _parse_suggestions(text: str, intent: str) -> tuple[list[dict[str, str]], bool]:
    """Extract prompt suggestions or 4-panel storyboard items from assistant reply."""
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if intent == "storyboard":
        panels = []
        for ln in lines:
            m = re.match(r"^(?:分镜|镜头|第)?\s*[1-4一二三四][：:.\s、]+(.+)$", ln)
            if m and len(m.group(1).strip()) > 6:
                panels.append({"label": f"分镜 {len(panels)+1}", "text": m.group(1).strip()})
        if len(panels) >= 2:
            return panels[:4], True
    # Otherwise offer the clean refined paragraph as one-click fill
    best = ""
    for ln in reversed(lines):
        cleaned = re.sub(r"^[>*#\-\d.\s]+", "", ln).strip().strip("「」\"'“”")
        if len(cleaned) >= 12 and not cleaned.startswith(("建议", "说明", "总结", "注：")):
            best = cleaned
            break
    if best:
        return [{"label": "填入生图卡", "text": best}], False
    return [], False


VIEW_SIDE = 1600
_view_locks: dict[str, threading.Lock] = {}
_view_guard = threading.Lock()


def preview_of(owner: str, name: str, load) -> tuple[bytes, str] | None:
    """画布上看的图：最长边 1600 的 WebP，做好后存着。原图从网关取一次要十几秒，只在下载时取。

    load() 返回 (原图, 类型)，取不到返回 None。文件名带账号，读得到原图的人才会有自己的那份。
    """
    path = DATA_DIR / "views" / f"{hashlib.sha256(f'{owner}/{name}'.encode()).hexdigest()}.webp"
    if path.is_file():
        return path.read_bytes(), "image/webp"
    with _view_guard:
        lock = _view_locks.setdefault(path.name, threading.Lock())
    try:
        with lock:  # 卡片和对比图会同时要同一张，只取一次
            if path.is_file():
                return path.read_bytes(), "image/webp"
            got = load()
            if not got:
                return None
            try:
                from PIL import Image
                note_info(owner, name, got[0])
                with Image.open(io.BytesIO(got[0])) as im:
                    im = im.convert("RGBA" if "A" in im.getbands() or "transparency" in im.info else "RGB")
                    im.thumbnail((VIEW_SIDE, VIEW_SIDE))
                    out = io.BytesIO()
                    im.save(out, "WEBP", quality=88)
                path.parent.mkdir(parents=True, exist_ok=True)
                tmp = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
                tmp.write_bytes(out.getvalue())
                tmp.replace(path)
                return out.getvalue(), "image/webp"
            except Exception:
                log.warning("preview not made for %s; sending the original", name)
                return got
    finally:
        with _view_guard:
            _view_locks.pop(path.name, None)


def info_path(owner: str, name: str) -> Path:
    return DATA_DIR / "views" / f"{hashlib.sha256(f'{owner}/{name}'.encode()).hexdigest()}.json"


def note_info(owner: str, name: str, data: bytes) -> dict[str, Any]:
    """量出一张图的分辨率、大小和格式并记下来，下次不用再取原图。"""
    from PIL import Image
    with Image.open(io.BytesIO(data)) as im:
        info = {"width": im.width, "height": im.height, "bytes": len(data), "format": im.format or ""}
    path = info_path(owner, name)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{uuid.uuid4().hex}.tmp")
    tmp.write_text(json.dumps(info), encoding="utf-8")
    tmp.replace(path)
    return info


def image_info(user: dict[str, Any], url: str) -> dict[str, Any] | None:
    """一张图的分辨率、文件大小和格式。只认本人的图。"""
    kind, _, rest = url.removeprefix("/_studio/").partition("/")
    names = {"works": f"work/{rest.split('/')[0]}", "comfy-asset": f"comfy/{rest}", "assets": f"asset/{rest}"}
    if kind not in names:
        return None
    known = info_path(user["id"], names[kind])
    if known.is_file():
        return json.loads(known.read_text(encoding="utf-8"))
    data = _resolve_image_data_url(user, url)
    return note_info(user["id"], names[kind], base64.b64decode(data.split(",", 1)[1])) if data else None


def image_view(user: dict[str, Any], url: str) -> tuple[bytes, str] | None:
    """一张成图的预览。只认本人的图。"""
    work = re.fullmatch(r"/_studio/works/([\w-]+)/file", url)
    if work:
        rec = DB.get_work_raw(user["id"], work[1])
        path = WORKS_DIR / rec["relpath"] if rec else None
        return preview_of(user["id"], f"work/{work[1]}", lambda: (path.read_bytes(), rec["mime"])) if path and path.is_file() else None
    remote = re.fullmatch(r"/_studio/comfy-asset/([\w-]+)", url)
    token = comfy_token_for(user["username"]) if remote else None
    if not token:
        return None

    def original():
        st, data, ctype = comfy_request("GET", f"/_gate/archive/assets/{remote[1]}", token, timeout=30)
        return (data, ctype) if st == 200 else None
    return preview_of(user["id"], f"comfy/{remote[1]}", original)


def image_size(data: bytes) -> tuple[int, int]:
    try:
        from PIL import Image
        with Image.open(io.BytesIO(data)) as im:
            return im.size
    except Exception as exc:
        raise ToolError("读不出这张图片的尺寸，请换一张") from exc


def is_line_art(data: bytes) -> bool:
    """白底线稿：大片白，几乎没有颜色和中间调。照片要先提取轮廓，线稿直接用。"""
    try:
        from PIL import Image
        with Image.open(io.BytesIO(data)) as im:
            small = im.convert("RGB").resize((192, 192), Image.Resampling.NEAREST)
    except Exception as exc:
        raise ToolError("读不出这张图片，请换一张") from exc
    pixels = [small.getpixel((x, y)) for y in range(192) for x in range(192)]
    white = sum(min(p) > 225 for p in pixels) / len(pixels)
    rest = [p for p in pixels if min(p) <= 225]
    colored = sum(max(p) - min(p) > 40 for p in rest) / len(pixels)
    middle = sum(90 < sum(p) / 3 <= 225 for p in rest) / len(pixels)
    if white > 0.998:
        raise ToolError("这张图几乎是空白的，没有线条可以照着画")
    return white > 0.7 and colored < 0.02 and middle < 0.15


def _resolve_image_data_url(user: dict[str, Any], raw: str) -> str | None:
    """Convert either data:image/... or local /_studio/assets|works|comfy-asset URL into a data URL."""
    if not isinstance(raw, str):
        return None
    if raw.startswith("data:image/"):
        match = re.fullmatch(r"data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)", raw)
        if not match:
            return None
        try:
            data = base64.b64decode(match[2], validate=True)
        except ValueError:
            return None
        return raw if 0 < len(data) <= 15 * 1024 * 1024 else None
    if raw.startswith("/_studio/assets/"):
        aid = raw.split("/")[-1].split("?")[0]
        rec = DB.get_asset(user["id"], aid)
        if rec:
            p = ASSETS_DIR / rec["relpath"]
            if p.is_file():
                b64 = base64.b64encode(p.read_bytes()).decode("ascii")
                return f"data:{rec['mime']};base64,{b64}"
    if raw.startswith("/_studio/works/"):
        parts = raw.split("/")
        if len(parts) >= 4:
            wid = parts[3]
            rec = DB.get_work_raw(user["id"], wid)
            if rec:
                p = WORKS_DIR / rec["relpath"]
                if p.is_file():
                    b64 = base64.b64encode(p.read_bytes()).decode("ascii")
                    return f"data:{rec['mime']};base64,{b64}"
    if raw.startswith("/_studio/comfy-asset/"):
        aid = raw.split("/")[-1].split("?")[0]
        if not re.fullmatch(r"[a-zA-Z0-9_-]+", aid):
            return None
        tok = comfy_token_for(user["username"])
        if tok:
            st, data, ctype = comfy_request("GET", f"/_gate/archive/assets/{aid}", tok, timeout=20)
            if st == 200 and data:
                mime = ctype.split(";")[0].strip() if ctype.startswith("image/") else "image/png"
                return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"
    return None


def _run_external_image_job(
    user: dict[str, Any],
    job_id: str,
    channel: dict[str, Any],
    model_id: str,
    prompt: str,
    ratio: str,
    canvas_id: str,
    node_id: str,
    style_id: str,
    ref_bytes: bytes | None,
    ref_mime: str,
    *,
    candidates: list[tuple[dict[str, Any], str]] | None = None,
    parameters: dict[str, str] | None = None,
    more_refs: list[tuple[bytes, str]] | None = None,
) -> None:
    try:
        if not DB.update_active_job(user["id"], job_id, status="running", progress=0.35)[1]:
            return  # 还没开始就取消了
        endpoints = candidates if candidates is not None else [(channel, model_id)]
        for index, (endpoint, upstream_model) in enumerate(endpoints):
            try:
                img_bytes, mime = call_external_image(
                    base_url=endpoint["baseUrl"], api_key=endpoint["apiKey"], model=upstream_model,
                    prompt=prompt, ratio=ratio, ref_bytes=ref_bytes, ref_mime=ref_mime, more_refs=more_refs,
                    parameters=parameters, allow_size_fallback=candidates is None,
                    use_default_size=candidates is None,
                )
                break
            except Exception:
                if index == len(endpoints) - 1:
                    raise
        job = DB.get_job(user["id"], job_id)
        if not job or job["status"] == "cancelled":
            return  # 等的时候取消了，这张不要
        ext = "png" if "png" in mime else ("webp" if "webp" in mime else "jpg")
        wid = f"w_{uuid.uuid4().hex[:12]}"
        user_dir = WORKS_DIR / user["id"]
        user_dir.mkdir(parents=True, exist_ok=True)
        rel = f"{user['id']}/{wid}.{ext}"
        (WORKS_DIR / rel).write_bytes(img_bytes)
        work = DB.create_work(
            user["id"],
            {
                "id": wid,
                "canvasId": canvas_id,
                "nodeId": node_id,
                "styleId": style_id,
                "source": job["source"],
                "modelLabel": job["modelLabel"],
                "ratio": ratio,
                "prompt": prompt,
                "relpath": rel,
                "mime": mime,
            },
            job_id,
            referenceImageSent=bool(ref_bytes),
        )
        if not work:  # 存的时候正好取消了
            (WORKS_DIR / rel).unlink(missing_ok=True)
    except Exception as e:
        log.warning("external image job %s failed (%s)", job_id, type(e).__name__)
        DB.update_active_job(
            user["id"],
            job_id,
            status="failed",
            errorMessage="外部生图失败，请检查渠道配置或稍后重试",
            finishedAt=int(time.time() * 1000),
        )


class StudioHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    _unread = 0

    def parse_request(self) -> bool:
        ok = super().parse_request()
        length = self.headers.get("Content-Length", "") if ok else ""
        self._unread = int(length) if length.isdigit() else 0
        return ok

    def end_headers(self) -> None:
        # 没读完的请求内容会被当成同一连接的下一个请求：短的读掉，长的回复完就断开
        left, self._unread = self._unread, 0
        if left and not (left <= 64 * 1024 and self._skip(left)):
            self.send_header("Connection", "close")
        super().end_headers()

    def _read_within(self, size: int, seconds: float) -> bytes | None:
        """在限定的总时间里读完，一点一点慢慢发的也不等。没读完返回 None。"""
        before, end, got = self.connection.gettimeout(), time.monotonic() + seconds, b""
        try:
            while len(got) < size:
                self.connection.settimeout(max(0.01, end - time.monotonic()))
                part = self.rfile.read1(size - len(got))
                if not part or time.monotonic() > end:
                    return None
                got += part
            return got
        except OSError:
            return None
        finally:
            self.connection.settimeout(before)

    def _skip(self, size: int) -> bool:
        return self._read_within(size, 2) is not None

    def log_message(self, fmt: str, *args: Any) -> None:
        # Request lines can contain caller-provided credentials in query strings.
        log.info("request completed from %s", self.client_address[0])

    def _send_json(self, code: int, data: Any, cookie: str | None = None) -> None:
        secrets = getattr(self, "_response_secrets", [])
        user = getattr(self, "_response_user", None)
        aliases = {}
        if user and not user["isAdmin"]:
            pools = public_pools(DB, user["id"])
            # Redact historical records too, including disabled public models.
            for ch in DB.list_channels_for_user(user["id"]):
                if ch["scope"] == "public":
                    for model in ch["models"]:
                        old = f"{ch['id']}::{model['id']}"
                        pool = resolve_pool(pools, old)
                        aliases[old] = ((pool["source"], pool["label"]) if pool else
                                        ("public:image:" + hashlib.sha256(model["id"].encode()).hexdigest()[:24],
                                         model.get("label") or model["id"]))

        def public(value: Any) -> Any:
            if isinstance(value, dict):
                if isinstance(value.get("source"), str) and value["source"] in aliases:
                    source, label = aliases[value["source"]]
                    value = {**value, "source": source, "modelLabel": label}
                return {k: public(v) for k, v in value.items() if k.lower().replace("_", "") != "apikey"}
            if isinstance(value, list):
                return [public(v) for v in value]
            if isinstance(value, str):
                for secret in secrets:
                    if secret:
                        value = value.replace(secret, "已配置")
            return value

        if code >= 400 and self.command != "GET":
            # 只记哪类接口没办成，不记内容和编号
            log.warning("%s %s -> %s", self.command, "/".join(urllib.parse.urlsplit(self.path).path.split("/")[:3]), code)
        data = public(data)
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "private, no-store")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(raw)

    def _send_bytes(self, code: int, body: bytes, content_type: str, cache: str = "private, max-age=3600") -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self, max_bytes: int = 25 * 1024 * 1024, seconds: float | None = None) -> dict[str, Any]:
        if self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            raise ValueError("不支持 Transfer-Encoding")
        cl = int(self.headers.get("Content-Length") or "0")
        if cl < 0 or cl > max_bytes:
            self.close_connection = True
            raise ValueError("请求体过大")
        self._unread = 0
        raw = b"{}" if cl == 0 else self.rfile.read(cl) if seconds is None else self._read_within(cl, seconds)
        if raw is None:
            self.close_connection = True
            raise APIError(408, "too_slow", "请求没有发完，请再试一次")
        value = json.loads(raw.decode("utf-8"))
        if not isinstance(value, dict):
            raise ValueError("请求体必须为 JSON 对象")
        incoming_key = value.get("apiKey")
        if isinstance(incoming_key, str) and incoming_key:
            self._response_secrets = getattr(self, "_response_secrets", []) + [incoming_key]
        return value

    def _service_route(self, user: dict[str, Any], path: str) -> bool:
        """Dispatch session/template/chat routes with consistent validation and safe errors."""
        method = self.command
        match = re.fullmatch(r"/_studio/sessions/([a-zA-Z0-9_-]+)", path)
        known = path in ("/_studio/sessions", "/_studio/templates", "/_studio/templates/pick", "/_studio/chat", "/_studio/polish", "/_studio/agent") or match
        if not known:
            return False
        service = StudioService(DB, _resolve_image_data_url)
        try:
            if path == "/_studio/sessions" and method == "GET":
                self._send_json(200, {"sessions": DB.list_sessions(user["id"])})
            elif path == "/_studio/sessions" and method == "POST":
                fields = session_fields(self._read_json())
                self._send_json(201, {"session": DB.create_session(user["id"], fields.get("title", "新会话"), fields.get("messages", []))})
            elif match and method in ("GET", "PUT", "DELETE"):
                sid = match[1]
                if not DB.get_session(user["id"], sid):
                    raise APIError(404, "not_found", "会话不存在")
                if method == "GET":
                    self._send_json(200, {"session": DB.get_session(user["id"], sid)})
                elif method == "PUT":
                    saved = DB.update_session(user["id"], sid, session_fields(self._read_json()))
                    if not saved:
                        raise APIError(404, "not_found", "会话不存在")
                    self._send_json(200, {"session": saved})
                else:
                    ok = DB.delete_session(user["id"], sid)
                    self._send_json(200 if ok else 404, {"ok": ok})
            elif path == "/_studio/templates" and method in ("GET", "PUT"):
                if method == "GET":
                    selected = DB.get_templates(user["id"])
                else:
                    body = self._read_json()
                    selected = DB.save_templates(user["id"], ids(body.get("templateIds", body.get("ids"))))
                self._send_json(200, {"templateIds": selected, "ids": selected})
            elif path == "/_studio/templates/pick" and method == "POST":
                body = self._read_json()
                templates = body.get("templates")
                if isinstance(templates, list):
                    for item in templates:
                        if isinstance(item, dict) and not item.get("description") and item.get("intro"):
                            item["description"] = item.get("intro")
                channel, model = choose_model(DB, user, body)
                picked = service.pick(channel, model, text(body.get("text", body.get("need", "")), "text"), service.catalogue(body))
                picked["ids"] = picked["templateIds"]
                self._send_json(200, picked)
            elif path == "/_studio/agent" and method == "POST":
                self._send_json(200, service.agent(user, self._read_json(max_bytes=20 * 1024 * 1024)))
            elif path in ("/_studio/chat", "/_studio/polish") and method == "POST":
                body = self._read_json(max_bytes=20 * 1024 * 1024)
                if "nodeReferences" not in body and isinstance(body.get("references"), list):
                    body["nodeReferences"] = body["references"]
                    images = list(body.get("images") or [])
                    for ref in body["references"]:
                        image = ref.get("image") if isinstance(ref, dict) else None
                        if isinstance(image, str) and image and image not in images:
                            images.append(image)
                    body["images"] = images[:4]
                result = service.chat(user, body, polish=path.endswith("/polish"))
                if path.endswith("/chat"):
                    suggestions, storyboard = _parse_suggestions(result["text"], str(body.get("intent", "free")))
                    result.update(suggestions=suggestions, storyboard=storyboard)
                self._send_json(200, result)
            else:
                self._send_json(405, {"error": {"code": "method_not_allowed", "message": "请求方法不支持"}})
        except APIError as e:
            self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
        except (ValueError, TypeError, KeyError):
            self._send_json(400, {"error": {"code": "bad_request", "message": "请求参数无效，请检查字段类型、模型勾选和资源权限"}})
        except UpstreamError as e:
            self._send_json(502, {"error": {"code": "upstream_failed", "message": str(e)}})
        except Exception as e:
            log.warning("model request failed (%s)", type(e).__name__)
            self._send_json(502, {"error": {"code": "upstream_failed", "message": "模型调用失败，请检查渠道或稍后重试"}})
        return True

    def _member_route(self, user: dict[str, Any], path: str) -> bool:
        """账号管理。只有管理员能用；只给出数量和用量，不给画布和图片。"""
        match = re.fullmatch(r"/_studio/admin/(monthly|members(?:/([a-zA-Z0-9_-]+)(/data)?)?)", path)
        if not match:
            return False
        what, member_id, data = match.groups()
        try:
            if not user["isAdmin"]:
                raise APIError(403, "admin_required", "只有管理员能管理账号")
            m, method = members(), self.command
            if method == "GET" and what == "members":
                pass
            elif method == "PUT" and what == "monthly":
                m.set_monthly(user, self._read_json(4096))
            elif method == "POST" and what == "members":
                m.create(user, self._read_json(4096))
            elif method == "PUT" and member_id and not data:
                m.update(user, member_id, self._read_json(4096))
            elif method == "DELETE" and member_id:
                (m.purge if data else m.delete)(user, member_id)
            else:
                raise APIError(405, "method_not_allowed", "请求方法不支持")
            self._send_json(200, m.overview(user))
        except APIError as e:
            self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
        except (ValueError, TypeError, KeyError):
            self._send_json(400, {"error": {"code": "bad_request", "message": "填写的内容有问题，请检查后再试"}})
        except Exception as e:
            log.warning("member request failed (%s)", type(e).__name__)
            self._send_json(500, {"error": {"code": "failed", "message": "没有办成，请稍后再试"}})
        return True

    def _library_route(self, user: dict[str, Any], path: str) -> bool:
        """作品库、我的模板和模板收藏。都只动本人的东西。"""
        mine = re.fullmatch(r"/_studio/my-templates(?:/(my_[a-z0-9]+)(/preview)?)?", path)
        if not mine and path not in ("/_studio/works", "/_studio/works/update", "/_studio/template-stars"):
            return False
        method, (template_id, preview) = self.command, mine.groups() if mine else (None, None)
        try:
            if preview and method == "GET":
                image = my_templates().preview(user, template_id)
                if not image:
                    raise APIError(404, "not_found", "没有找到这个模板")
                self._send_bytes(200, image, "image/webp")
                return True
            if path == "/_studio/works" and method == "GET":
                qs = {k: v[0] for k, v in urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query).items()}
                self._send_json(200, gallery().page(user, qs.get("view", "all"), qs.get("q", "")[:200], qs.get("cursor", "")))
                return True
            if path == "/_studio/works/update" and method == "POST":
                self._send_json(200, {"changed": gallery().update(user, self._read_json(64 * 1024))})
                return True
            store = my_templates()
            if path == "/_studio/template-stars" and method == "PUT":
                store.star(user, self._read_json(4096))
            elif mine and not template_id and method == "POST":
                store.create(user, self._read_json(64 * 1024))
            elif mine and template_id and not preview and method == "PUT":
                store.update(user, template_id, self._read_json(4096))
            elif mine and template_id and not preview and method == "DELETE":
                store.delete(user, template_id)
            elif not (mine and not template_id and method == "GET"):
                raise APIError(405, "method_not_allowed", "请求方法不支持")
            self._send_json(200, store.overview(user))
        except APIError as e:
            self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
        except (ValueError, TypeError, KeyError):
            self._send_json(400, {"error": {"code": "bad_request", "message": "请求的内容有问题，请刷新后再试"}})
        except Exception as e:
            log.warning("library request failed (%s)", type(e).__name__)
            self._send_json(500, {"error": {"code": "failed", "message": "没有办成，请稍后再试"}})
        return True

    def _auth_route(self, path: str) -> bool:
        """登录、退出、改密码。这几个不要求已经登录。"""
        if not path.startswith("/_studio/auth/"):
            return False
        what, book, token = (self.command, path.rsplit("/", 1)[1]), accounts(), token_in(self.headers.get("Cookie"))
        secure = self.headers.get("X-Forwarded-Proto") == "https"
        # 前面的 Caddy 会把来访地址写在最后一个
        ip = (self.headers.get("X-Forwarded-For") or self.client_address[0]).rsplit(",", 1)[-1].strip()
        try:
            user = signed_in(self.headers.get("Cookie", ""))
            if what == ("GET", "session"):
                self._send_json(200, {"user": user}, set_cookie(token, secure) if user and token and book.renew(token) else None)
            elif what == ("POST", "login"):
                body = self._read_json(4096, 10)
                fresh = book.login(body.get("username"), body.get("password"), ip)
                book.logout(token)
                self._send_json(200, {"user": book.user_of(fresh)}, set_cookie(fresh, secure))
            elif what == ("POST", "logout"):
                book.logout(token)
                self._send_json(200, {"ok": True}, set_cookie(None, secure))
            elif what == ("POST", "password"):
                if not user:
                    raise APIError(401, "unauthorized", "登录已过期，请重新登录")
                body = self._read_json(4096, 10)
                book.change_password(user, body.get("currentPassword"), body.get("newPassword"), ip)
                self._send_json(200, {"ok": True}, set_cookie(None, secure))
            else:
                raise APIError(404, "not_found", "接口不存在")
        except APIError as e:
            self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
        except (ValueError, TypeError):
            self._send_json(400, {"error": {"code": "bad_request", "message": "填写的内容有问题，请检查后再试"}})
        except Exception as e:
            log.warning("auth request failed (%s)", type(e).__name__)
            self._send_json(500, {"error": {"code": "failed", "message": "没有办成，请稍后再试"}})
        return True

    def _require_user(self) -> dict[str, Any] | None:
        user = signed_in(self.headers.get("Cookie", ""))
        if not user:
            self._send_json(401, {"error": {"code": "unauthorized", "message": "请先登录账号"}})
            return None
        self._response_secrets = [ch["apiKey"] for ch in DB.list_channels_for_user(user["id"], include_secret=True)]
        self._response_user = user
        self._response_secrets.append(comfy_token_for(user["username"]))
        return user

    def _require_origin(self) -> bool:
        origin = self.headers.get("Origin")
        parsed = urllib.parse.urlsplit(origin or "")
        same_origin = parsed.scheme in ("http", "https") and parsed.netloc == self.headers.get("Host") and parsed.path == ""
        allowed = os.environ.get("STUDIO_ALLOWED_ORIGINS", "https://studio.example.com,http://127.0.0.1:18091,http://localhost:5173,http://127.0.0.1:4173,http://localhost:4173").split(",")
        if origin and not same_origin and origin not in allowed:
            self._send_json(403, {"error": {"code": "invalid_origin", "message": "非法来源请求"}})
            return False
        return True

    def do_GET(self) -> None:
        parsed = urllib.parse.urlsplit(self.path)
        path = parsed.path

        if path == "/_studio/healthz":
            self._send_json(200, {"ok": True, "service": "studio-comfy-adapter"})
            return

        if self._auth_route(path):
            return

        user = self._require_user()
        if not user:
            return

        if self._service_route(user, path) or self._member_route(user, path) or self._library_route(user, path):
            return

        if path == "/_studio/me":
            channels = browser_channels(DB, user)
            self._send_json(200, {"user": user, "channels": channels, "imageModels": image_catalogue(DB, user["id"])})
            return

        if path == "/_studio/quota":
            self._send_json(200, {"quota": members().quota(user)})
            return

        if path == "/_studio/gpu":
            tok = comfy_token_for(user["username"])
            if not tok:
                self._send_json(200, {"gpu": waiting.unavailable("当前账号没有开通共享显卡"), "waits": {}})
                return
            try:
                st, body, _ = comfy_request("GET", "/_gate/live", tok, timeout=8)
                if st != 200:
                    raise RuntimeError("gate_unavailable")
                live = json.loads(body.decode("utf-8", "replace"))
                self._send_json(200, {"gpu": {**map_comfy_live_to_gpu_state(live), **waiting.timing(live)}, "waits": waiting.waits(DB, user["id"], live)})
            except Exception:
                self._send_json(200, {"gpu": waiting.unavailable("连不上显卡服务器，会自动重试"), "waits": {}})
            return

        if path == "/_studio/canvases":
            self._send_json(200, {"canvases": DB.list_canvases(user["id"])})
            return

        if re.fullmatch(r"/_studio/canvases/[a-zA-Z0-9_-]+", path):
            canvas = DB.get_canvas(user["id"], path.split("/")[-1])
            self._send_json(200 if canvas else 404, {"canvas": canvas} if canvas else {"error": {"code": "not_found", "message": "画布不存在"}})
            return

        if path == "/_studio/channels":
            self._send_json(200, {"channels": browser_channels(DB, user), "imageModels": image_catalogue(DB, user["id"])})
            return

        if path == "/_studio/image-models":
            self._send_json(200, {"models": image_catalogue(DB, user["id"])})
            return

        if path == "/_studio/jobs":
            jobs = sync_user_comfy_jobs(user)
            self._send_json(200, {"jobs": waiting.add_external_eta(DB, jobs)})
            return

        if urllib.parse.parse_qs(parsed.query).get("info") == ["1"] and re.fullmatch(r"/_studio/(assets/[\w-]+|comfy-asset/[\w-]+|works/[\w-]+/file)", path):
            try:
                info = image_info(user, path)
            except Exception as e:
                log.warning("image info failed (%s)", type(e).__name__)
                info = None
            self._send_json(200 if info else 404, info or {"error": {"code": "not_found", "message": "没有取到这张图"}})
            return

        if path.startswith("/_studio/assets/"):
            aid = path.split("/")[-1]
            rec = DB.get_asset(user["id"], aid)
            if not rec:
                self._send_json(404, {"error": {"code": "not_found", "message": "素材不存在"}})
                return
            p = ASSETS_DIR / rec["relpath"]
            if not p.is_file():
                self._send_json(404, {"error": {"code": "not_found", "message": "文件缺失"}})
                return
            self._send_bytes(200, p.read_bytes(), rec["mime"])
            return

        if path.startswith("/_studio/works/") and path.endswith("/file"):
            parts = path.split("/")
            wid = parts[3] if len(parts) >= 5 else ""
            rec = DB.get_work_raw(user["id"], wid)
            if not rec:
                self._send_json(404, {"error": {"code": "not_found", "message": "作品不存在"}})
                return
            p = WORKS_DIR / rec["relpath"]
            if not p.is_file():
                self._send_json(404, {"error": {"code": "not_found", "message": "文件缺失"}})
                return
            if urllib.parse.parse_qs(parsed.query).get("view") == ["1"]:
                self._send_bytes(200, *image_view(user, path))
                return
            self._send_bytes(200, p.read_bytes(), rec["mime"])
            return

        if path.startswith("/_studio/comfy-asset/"):
            aid = path.split("/")[-1]
            if not re.match(r"^[a-zA-Z0-9_\-]+$", aid):
                self._send_json(400, {"error": {"code": "bad_id", "message": "无效资源 ID"}})
                return
            tok = comfy_token_for(user["username"])
            if not tok:
                self._send_json(404, {"error": {"code": "not_found", "message": "资源不存在"}})
                return
            qs = urllib.parse.parse_qs(parsed.query)
            if qs.get("view") == ["1"]:
                got = image_view(user, path)
                if got:
                    self._send_bytes(200, *got)
                else:
                    self._send_json(404, {"error": {"code": "not_found", "message": "图片不可访问"}})
                return
            upstream = f"/_gate/archive/thumbs/{aid}" if qs.get("thumb") == ["1"] else f"/_gate/archive/assets/{aid}"
            st, data, ctype = comfy_request("GET", upstream, tok, timeout=30)
            if st != 200:
                self._send_json(st, {"error": {"code": "not_found", "message": "图片不可访问"}})
                return
            self._send_bytes(200, data, ctype)
            return

        self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在"}})

    def do_PUT(self) -> None:
        if not self._require_origin():
            return
        user = self._require_user()
        if not user:
            return
        path = urllib.parse.urlsplit(self.path).path

        if self._service_route(user, path) or self._member_route(user, path) or self._library_route(user, path):
            return

        if path.startswith("/_studio/canvases/"):
            cid = path.split("/")[-1]
            try:
                body = self._read_json()
                body["id"] = cid
                saved = DB.upsert_canvas(user["id"], body)
                self._send_json(200, {"canvas": saved})
            except PermissionError:
                self._send_json(403, {"error": {"code": "forbidden", "message": "无权修改他人画布"}})
            except Exception as e:
                self._send_json(400, {"error": {"code": "bad_request", "message": "请求处理失败，请检查参数或渠道配置"}})
            return

        if path.startswith("/_studio/channels/"):
            cid = path.split("/")[-1]
            try:
                body = self._read_json()
                saved = DB.upsert_channel(user["id"], user["isAdmin"], body, channel_id=cid)
                self._send_json(200, {"channel": saved})
            except PermissionError:
                self._send_json(403, {"error": {"code": "forbidden", "message": "仅管理员可修改公共默认渠道"}})
            except Exception as e:
                self._send_json(400, {"error": {"code": "bad_request", "message": WHY_NOT_SAVED.get(str(e), "请求处理失败，请检查参数或渠道配置")}})
            return

        self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在"}})

    def do_DELETE(self) -> None:
        if not self._require_origin():
            return
        user = self._require_user()
        if not user:
            return
        path = urllib.parse.urlsplit(self.path).path

        if self._service_route(user, path) or self._member_route(user, path) or self._library_route(user, path):
            return

        if path.startswith("/_studio/canvases/"):
            cid = path.split("/")[-1]
            ok = DB.delete_canvas(user["id"], cid)
            self._send_json(200 if ok else 404, {"ok": ok})
            return

        if path.startswith("/_studio/channels/"):
            cid = path.split("/")[-1]
            try:
                ok = DB.delete_channel(user["id"], user["isAdmin"], cid)
                self._send_json(200 if ok else 404, {"ok": ok})
            except PermissionError:
                self._send_json(403, {"error": {"code": "forbidden", "message": "仅管理员可删除公共默认渠道"}})
            return

        self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在"}})

    def do_POST(self) -> None:
        if not self._require_origin():
            return
        path = urllib.parse.urlsplit(self.path).path
        if self._auth_route(path):
            return
        user = self._require_user()
        if not user:
            return

        if self._service_route(user, path) or self._member_route(user, path) or self._library_route(user, path):
            return

        # 1. Create canvas
        if path == "/_studio/canvases":
            try:
                body = self._read_json()
                saved = DB.upsert_canvas(user["id"], body)
                self._send_json(200, {"canvas": saved})
            except PermissionError:
                self._send_json(403, {"error": {"code": "forbidden", "message": "无权修改他人画布"}})
            except Exception as e:
                self._send_json(400, {"error": {"code": "bad_request", "message": "请求处理失败，请检查参数或渠道配置"}})
            return

        # 2. Upload reference/chat image asset (JSON base64 dataUrl for zero-dependency reliability)
        if path == "/_studio/assets":
            try:
                body = self._read_json(max_bytes=20 * 1024 * 1024)
                data_url = str(body.get("dataUrl") or "")
                filename = str(body.get("filename") or "image.png")[:120]
                m = re.match(r"^data:(image/[a-zA-Z0-9.+\-]+);base64,(.+)$", data_url, re.DOTALL)
                if not m:
                    self._send_json(400, {"error": {"code": "invalid_image", "message": "请上传有效的图片文件"}})
                    return
                mime = m.group(1).lower()
                if mime not in ("image/png", "image/jpeg", "image/webp", "image/gif"):
                    raise ValueError("不支持的图片类型")
                raw = base64.b64decode(m.group(2), validate=True)
                if len(raw) > 15 * 1024 * 1024:
                    self._send_json(400, {"error": {"code": "too_large", "message": "图片不能超过 15MB"}})
                    return
                ext = mimetypes.guess_extension(mime) or ".png"
                aid = f"a_{uuid.uuid4().hex[:12]}"
                udir = ASSETS_DIR / user["id"]
                udir.mkdir(parents=True, exist_ok=True)
                rel = f"{user['id']}/{aid}{ext}"
                (ASSETS_DIR / rel).write_bytes(raw)
                rec = DB.create_asset(user["id"], aid, filename, mime, rel, len(raw))
                self._send_json(200, {"asset": rec})
            except Exception as e:
                self._send_json(400, {"error": {"code": "upload_failed", "message": "请求处理失败，请检查参数或渠道配置"}})
            return

        # 3. Create API Channel
        if path == "/_studio/channels":
            try:
                body = self._read_json()
                saved = DB.upsert_channel(user["id"], user["isAdmin"], body)
                self._send_json(200, {"channel": saved})
            except PermissionError:
                self._send_json(403, {"error": {"code": "forbidden", "message": "仅管理员可创建公共默认渠道"}})
            except Exception as e:
                self._send_json(400, {"error": {"code": "bad_request", "message": WHY_NOT_SAVED.get(str(e), "请求处理失败，请检查参数或渠道配置")}})
            return

        # 4. Fetch models from upstream /v1/models
        if path == "/_studio/channels/fetch-models":
            try:
                body = self._read_json()
                base_url = str(body.get("baseUrl") or "").strip()
                api_key = str(body.get("apiKey") or "").strip()
                protocol = str(body.get("protocol") or "openai-responses")
                cid = body.get("channelId")
                if cid and not api_key:
                    ch = DB.get_channel_for_user(user["id"], user["isAdmin"], str(cid), include_secret=True)
                    if not ch:
                        self._send_json(404, {"error": {"code": "not_found", "message": "渠道不存在"}})
                        return
                    if ch["scope"] == "public" and not user["isAdmin"]:
                        self._send_json(403, {"error": {"code": "admin_required", "message": "仅管理员可拉取公共默认渠道模型"}})
                        return
                    # Never send stored secret to a caller-supplied URL
                    base_url = ch["baseUrl"]
                    api_key = ch["apiKey"]
                    protocol = body.get("protocol") or ch["protocol"]
                models, latency = fetch_models(base_url, api_key, protocol)
                self._send_json(200, {"models": models, "latencyMs": latency})
            except Exception as e:
                self._send_json(400, {"error": {"code": "fetch_failed", "message": str(e) if isinstance(e, UpstreamError) else "请求处理失败，请检查参数或渠道配置"}})
            return

        # 5. Test channel connectivity
        if path == "/_studio/channels/test":
            try:
                body = self._read_json()
                base_url = str(body.get("baseUrl") or "").strip()
                api_key = str(body.get("apiKey") or "").strip()
                protocol = str(body.get("protocol") or "openai-responses")
                cid = body.get("channelId")
                if cid and not api_key:
                    ch = DB.get_channel_for_user(user["id"], user["isAdmin"], str(cid), include_secret=True)
                    if not ch:
                        self._send_json(404, {"error": {"code": "not_found", "message": "渠道不存在"}})
                        return
                    if ch["scope"] == "public" and not user["isAdmin"]:
                        self._send_json(403, {"error": {"code": "admin_required", "message": "仅管理员可测试公共默认渠道"}})
                        return
                    base_url = ch["baseUrl"]
                    api_key = ch["apiKey"]
                    protocol = body.get("protocol") or ch["protocol"]
                models, latency = fetch_models(base_url, api_key, protocol)
                said, found = f"连通正常（{latency}ms，发现 {len(models)} 个可用模型）", {}
                model = str(body.get("model") or "").strip()[:200]
                if model and protocol != "openai-images":
                    # 能列出模型不等于能用，再真让它调一次工具
                    try:
                        got = probe_tools(base_url, api_key, protocol, model)
                    except UpstreamError as e:
                        raise UpstreamError(f"接口连得上，但 {model} 没有正常回复：{e}") from None
                    way = "Responses" if got["protocol"] == "openai-responses" else "Chat Completions"
                    other = "，Responses 没走通，改用了 Chat Completions" if protocol == "openai-responses" and way != "Responses" else f"，走 {way} 接口"
                    said = f"{model} 能对话，{'会' if got['tools'] else '不会'}调用工具{other}，用时 {got['seconds']} 秒"
                    found = {"supportsTools": got["tools"], "usedProtocol": got["protocol"]}
                self._send_json(200, {"ok": True, "latencyMs": latency, "modelCount": len(models), "message": said, **found})
            except Exception as e:
                self._send_json(200, {"ok": False, "latencyMs": 0, "modelCount": 0, "message": str(e) if isinstance(e, UpstreamError) else "连接失败，请检查渠道配置"})
            return

        if path == "/_studio/gpu/wake":
            try:
                self._send_json(202, waiting.wake(comfy_request, members(), user, comfy_token_for(user["username"])))
            except APIError as e:
                self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
            return

        # 6. Admin-only 60s one-time POST handoff to ComfyUI
        if path == "/_studio/admin/comfy-handoff":
            if not user["isAdmin"]:
                self._send_json(403, {"error": {"code": "admin_required", "message": "仅管理员可进入高级节点编辑器"}})
                return
            tok = comfy_token_for(user["username"])
            if not tok:
                self._send_json(500, {"error": {"code": "no_token", "message": "管理员 Comfy 令牌未配置"}})
                return
            st, data, _ = comfy_request("POST", "/auth/handoff/start", tok, json_body={}, timeout=10)
            if st != 200:
                self._send_json(502, {"error": {"code": "handoff_failed", "message": f"无法创建 Comfy 跳转凭证 (HTTP {st})"}})
                return
            payload = json.loads(data.decode("utf-8", "replace"))
            if isinstance(payload, dict) and payload.get("target_url") and not payload.get("action"):
                payload["action"] = payload["target_url"]
            self._send_json(200, payload)
            return


        # 8. Submit generation job (either Free Shared L4 OR External Image API)
        # 7. 出图。editor-graph 走同一条路，只是不提交，把节点图交给高级编辑器打开
        only_graph = path == "/_studio/admin/editor-graph"
        if only_graph and not user["isAdmin"]:
            self._send_json(403, {"error": {"code": "admin_required", "message": "仅管理员可进入高级节点编辑器"}})
            return
        if path == "/_studio/jobs" or only_graph:
            sides: list[Path] = []
            release = None
            try:
                body = self._read_json(max_bytes=20 * 1024 * 1024)
                canvas_id = str(body.get("canvasId") or "")
                node_id = str(body.get("nodeId") or "")
                style_id = str(body.get("styleId") or "portrait")
                template_id = str(body.get("templateId") or "").strip()
                source = str(body.get("source") or "shared")
                ratio = str(body.get("ratio") or "3:4")
                prompt = str(body.get("prompt") or "").strip()
                mode = str(body.get("mode") or "").strip()
                count = body.get("count", 1)
                if type(count) is not int or not 1 <= count <= 4:
                    raise ToolError("一次出 1 到 4 张")
                mask_id = str(body.get('maskAssetId') or '')
                if only_graph and not is_shared_source(source):
                    raise ToolError("外部接口没有节点图，换成共享显卡的模型再打开")
                if only_graph and mask_id:
                    raise ToolError("涂抹过的图只能在画布上改，清空涂抹后再打开")
                if mask_id and mode != 'edit':
                    raise MaskValidationError('蒙版只能用于改图')
                if canvas_id and not DB.get_canvas(user["id"], canvas_id):
                    self._send_json(404, {"error": {"code": "not_found", "message": "画布不存在"}})
                    return
                if mode in TOOLS:
                    if not is_shared_source(source):
                        raise ToolError("放大和抠图只能用共享显卡")
                    if mask_id:
                        raise MaskValidationError('放大和抠图不用蒙版')
                    if not only_graph and (not isinstance(body.get("references"), list) or len(body["references"]) != 1):
                        raise ToolError("请连一张要处理的图片")
                    source, template_id, count = "shared", "", 1
                    prompt = f"高清放大 {body.get('factor', 2)} 倍" if mode == "upscale" else "抠图，去掉背景"
                if not prompt:
                    self._send_json(400, {"error": {"code": "empty_prompt", "message": "请先填写画面描述"}})
                    return

                # Extract optional reference image bytes (from uploaded asset or dataUrl)
                refs = body.get("references") or []
                ref_bytes: bytes | None = None
                ref_mime = "image/png"
                ref_weight = 0.6
                shared_model = (source.split(":", 1)[1] if ":" in source else style_id) if is_shared_source(source) else ""
                if mode in CONTROLS:
                    if shared_model not in CONTROLS[mode]:
                        raise ToolError(("按姿势" if mode == "pose" else "按线稿") + "出图只能用 " + "、".join(SHARED_MODELS[m] for m in CONTROLS[mode]))
                    if not isinstance(refs, list) or len(refs) != 1 and not only_graph:
                        raise ToolError("请连一张要照着画的图")
                    prompt = clean_edit_prompt(prompt)
                    if not prompt:
                        raise ToolError("请写下要画什么，不要只引用参考图")
                if mode in ("edit", "t2i") and shared_model not in EDIT_MODELS + ("zimage", "anima"):
                    if mask_id:
                        raise MaskValidationError('蒙版编辑只能用共享显卡上的改图模型')
                    mode = ""
                if mode == "t2i":
                    refs = []
                if mode == "edit":
                    prompt = clean_edit_prompt(prompt)
                    if not prompt:
                        raise ValueError("请写下要改什么，不要只引用参考图")
                if not isinstance(refs, list) or any(not isinstance(r, dict) for r in refs):
                    raise ValueError("参考图的写法不对")
                most = MAX_REFS.get(shared_model, 1) if mode == "edit" else 1 if is_shared_source(source) else 4
                if mode == "edit" and len(refs) > most:
                    raise ToolError(f"一次最多用 {most} 张参考图")
                if len(refs) > 1 and mask_id:
                    raise MaskValidationError('涂抹过的图一次只能单独改')
                more_refs: list[tuple[bytes, str]] = []
                for ref in refs[1:most]:
                    extra = _resolve_image_data_url(user, str(ref.get("url") or "") or f"/_studio/assets/{ref.get('assetId') or ''}")
                    if not extra:
                        raise ToolError("有一张参考图不存在，请重新选一张")
                    head, data = extra.split(",", 1)
                    more_refs.append((base64.b64decode(data), head[5:].split(";")[0]))
                if refs:
                    first_ref = refs[0]
                    ref_weight = float(first_ref.get("weight", 60)) / 100.0
                    ref_url = str(first_ref.get("url") or "")
                    asset_id = str(first_ref.get("assetId") or "")
                    if not ref_url and asset_id:
                        ref_url = f"/_studio/assets/{asset_id}"
                    data_url = _resolve_image_data_url(user, ref_url)
                    if not data_url:
                        raise ValueError("参考图片不存在或无权访问")
                    if data_url:
                        m = re.match(r"^data:(image/[a-zA-Z0-9.+\-]+);base64,(.+)$", data_url, re.DOTALL)
                        if m:
                            ref_mime = m.group(1)
                            ref_bytes = base64.b64decode(m.group(2))

                job_ids = [f"j_{uuid.uuid4().hex[:12]}" for _ in range(count)]
                if mask_id:
                    if not ref_bytes:
                        raise MaskValidationError('蒙版编辑需要一张原图')
                    mask_data = _resolve_image_data_url(user, f'/_studio/assets/{mask_id}')
                    if not mask_data:
                        raise MaskValidationError('蒙版不存在或无权访问')
                    try:
                        from mask_composite import crop_box, crop_png, validate_mask
                    except ImportError as exc:
                        raise MaskValidationError('蒙版编辑需要 Pillow 图片处理组件，请联系管理员') from exc
                    try:
                        mask_bytes = base64.b64decode(mask_data.split(',', 1)[1])
                        radius = validate_mask(ref_bytes, mask_bytes, body.get('feather', 0))
                        box = crop_box(mask_bytes)
                        mask_crop = crop_png(mask_bytes, box)
                        original_bytes = ref_bytes
                        ref_bytes, ref_mime = crop_png(ref_bytes, box), 'image/png'
                    except ValueError as exc:
                        raise MaskValidationError(str(exc)) from exc
                    mask_dir = DATA_DIR / 'masks'
                    try:
                        mask_dir.mkdir(parents=True, exist_ok=True)
                        record = json.dumps({
                            'original': base64.b64encode(original_bytes).decode('ascii'), 'box': box,
                            'mask': mask_data.split(',', 1)[1], 'feather': radius})
                        for job_id in job_ids:
                            sides.append(mask_dir / f'{job_id}.json')
                            sides[-1].write_text(record, encoding='utf-8')
                    except OSError as exc:
                        raise MaskValidationError('蒙版记录无法保存，请稍后重试') from exc

                # Branch A: Free Shared L4 via the ComfyUI gateway using THIS user's personal token
                if template_id == REFERENCE_TEMPLATE and not ref_bytes and not only_graph:
                    raise ValueError("此模板必须携带参考图")
                if template_id in KREA_TEMPLATES and not is_shared_source(source):
                    raise ValueError("此模板需要共享 Krea 2 模型")
                if is_shared_source(source):
                    if body.get("parameters"):
                        raise ValueError("共享模型不接受外部接口参数")
                    tok = comfy_token_for(user["username"])
                    if not tok:
                        self._send_json(403, {"error": {"code": "no_comfy_token", "message": "当前账号未绑定 L4 算力身份"}})
                        return
                    if not only_graph:
                        release = members().reserve(user, "gpu", count)
                    if mode == "edit" and shared_model not in EDIT_MODELS:
                        raise ToolError("这个模型不能改图，请换成 " + "、".join(SHARED_MODELS[m] for m in EDIT_MODELS))
                    control = "edge" if mode == "line" and ref_bytes and not is_line_art(ref_bytes) else mode
                    if mode == "upscale":
                        multiplier = upscale_multiplier(*image_size(ref_bytes) if ref_bytes else (1024, 1024), body.get("factor", 2))
                    ref_comfy_name: str | None = None
                    if ref_bytes:
                        ext = "png" if "png" in ref_mime else ("webp" if "webp" in ref_mime else "jpg")
                        ref_comfy_name = upload_ref_to_comfy(tok, f"ref.{ext}", ref_mime, ref_bytes)
                    elif only_graph and (mode in TOOLS or mode in CONTROLS or mode == "edit" or template_id == REFERENCE_TEMPLATE):
                        ref_comfy_name = EDITOR_BLANK
                    more_names = tuple(upload_ref_to_comfy(tok, f"ref{i}.{'png' if 'png' in mime else 'webp' if 'webp' in mime else 'jpg'}", mime, data)
                                       for i, (data, mime) in enumerate(more_refs, 2))
                    model_id = source.split(":", 1)[1] if ":" in source else None
                    mask_comfy_name = upload_ref_to_comfy(tok, 'mask.png', 'image/png', mask_crop) if mask_id else None

                    def build() -> dict[str, Any]:
                        if mode == "upscale":
                            return build_upscale(ref_comfy_name, multiplier)
                        elif mode == "cutout":
                            return build_cutout(ref_comfy_name)
                        elif mode in CONTROLS:
                            return build_control(shared_model, prompt, ref_comfy_name, control)
                        elif mode == "edit":
                            if not ref_comfy_name:
                                raise ToolError("改图和图生图需要参考图")
                            return build_edit(shared_model, clean_edit_prompt(prompt), ref_comfy_name, mask_filename=mask_comfy_name, ratio=str(body.get("outRatio") or "") or None, more=more_names)
                        else:
                            return build_comfy_prompt(
                                style_id=style_id,
                                prompt=prompt,
                                ratio=ratio,
                                ref_filename=ref_comfy_name,
                                ref_weight=ref_weight,
                                template_id=template_id,
                                model_id=model_id,
                            )

                    if only_graph:
                        self._send_json(200, {"graph": build()})
                        return
                    jobs, problem = [], None
                    for job_id in job_ids:  # 每张各自排队，随机种子不同
                        graph = build()
                        try:
                            st, prompt_id = submit_graph(tok, graph)
                        except OSError:
                            if not jobs:
                                raise
                            st = 502
                        if st != 200:
                            problem = (st, "排队的图太多了，等前面的画完再提交" if st == 429 else "共享队列提交失败，请稍后重试")
                            break
                        jobs.append(release(lambda: DB.create_job(user["id"], {
                            "id": job_id,
                            "isMask": bool(mask_id),
                            "canvasId": canvas_id,
                            "nodeId": node_id,
                            "styleId": style_id,
                            "templateId": template_id if template_id in KREA_TEMPLATES else "",
                            "source": "shared:krea" if template_id in KREA_TEMPLATES else source,
                            "modelLabel": TOOLS[mode] if mode in TOOLS else "Krea 2" if template_id in KREA_TEMPLATES else SHARED_MODELS.get(shared_model, "免费共享 L4"),
                            "ratio": ratio,
                            "prompt": prompt,
                            "status": "queued",
                            "progress": 0.05,
                            "comfyPromptId": prompt_id,
                            "referenceImageSent": bool(ref_comfy_name),
                        })))
                        sides = [p for p in sides if p.stem != job_id]
                    if not jobs:
                        self._send_json(problem[0], {"error": {"code": "comfy_submit_failed", "message": problem[1]}})
                        return
                    self._send_json(202, {"job": jobs[0], "jobs": jobs, "warning": f"只排上了 {len(jobs)} 张：{problem[1]}" if problem else None})
                    return

                # Public aliases resolve to a model pool; personal channels stay independent.
                pool = resolve_pool(public_pools(DB, user["id"]), source)
                candidates = None
                parameters = body.get("parameters", body.get("params", {}))
                if pool:
                    release = members().reserve(user, "api", count)
                    parameters = validate_parameters(parameters, pool_parameters(DB, pool, "edits" if ref_bytes else "generations"))
                    ch, model_id = None, ""
                    source, model_label = pool["source"], pool["label"]
                elif "::" in source:
                    cid, model_id = source.split("::", 1)
                    ch = DB.get_channel_for_user(user["id"], user["isAdmin"], cid, include_secret=True)
                    if ch and ch["scope"] == "public":
                        raise ValueError("请先勾选所选生图模型")
                    if not ch or not ch["enabled"]:
                        self._send_json(404, {"error": {"code": "channel_not_found", "message": "所选生图渠道不可用"}})
                        return
                    if not any(m.get("id") == model_id and m.get("enabled") and m.get("kind") == "image" for m in ch["models"]):
                        raise ValueError("请先勾选所选生图模型")
                    if not isinstance(parameters, dict) or set(parameters) - {"size", "quality"} or any(not isinstance(v, str) or len(v) > 100 for v in parameters.values()):
                        raise ValueError("无效的生图参数")
                    model_label = f"{ch['name']} · {model_id}"
                else:
                    self._send_json(400, {"error": {"code": "invalid_source", "message": "无效的生图模型选择"}})
                    return
                jobs = []
                for job_id in job_ids:
                    if pool:  # 每张各轮换一次接口
                        candidates = [(channel, model["id"]) for channel, model in rotated_members(pool)]
                        ch, model_id = candidates[0]
                    fields = {"id": job_id, "canvasId": canvas_id, "nodeId": node_id, "styleId": style_id, "source": source, "modelLabel": model_label,
                              "ratio": ratio, "prompt": prompt, "status": "queued", "progress": 0.1, "referenceImageSent": None if ref_bytes else False}
                    jobs.append(release(lambda: DB.create_job(user["id"], fields)) if release else DB.create_job(user["id"], fields))
                    threading.Thread(
                        target=_run_external_image_job,
                        args=(user, job_id, ch, model_id, prompt, ratio, canvas_id, node_id, style_id, ref_bytes, ref_mime),
                        kwargs={"candidates": candidates, "parameters": parameters, "more_refs": more_refs},
                        daemon=True,
                    ).start()
                self._send_json(202, {"job": jobs[0], "jobs": jobs})
            except APIError as e:
                self._send_json(e.status, {"error": {"code": e.code, "message": str(e)}})
            except Exception as e:
                self._send_json(400, {"error": {"code": "job_failed", "message": str(e) if isinstance(e, (MaskValidationError, ToolError)) else "任务提交失败，请检查参数或渠道配置"}})
            finally:
                if release:
                    release()
                for side in sides:
                    side.unlink(missing_ok=True)
            return

        # 9. Cancel queued job
        if path.startswith("/_studio/jobs/") and path.endswith("/cancel"):
            parts = path.split("/")
            jid = parts[3] if len(parts) >= 5 else ""
            job = DB.get_job(user["id"], jid)
            if not job:
                self._send_json(404, {"error": {"code": "not_found", "message": "任务不存在"}})
                return
            if job["status"] not in ("queued", "running"):
                self._send_json(409, {"error": {"code": "cancel_denied", "message": "这张已经结束了，不用取消"}})
                return
            if is_shared_source(job["source"]) and job.get("stage") == "保存":
                self._send_json(409, {"error": {"code": "cancel_denied", "message": "这张已经画完，正在保存"}})
                return
            if is_shared_source(job["source"]):
                if not job.get("comfyJobId"):
                    try:
                        sync_user_comfy_jobs(user)
                        job = DB.get_job(user["id"], jid)
                    except Exception:
                        pass
                if not job.get("comfyJobId"):
                    self._send_json(409, {"error": {"code": "cancel_pending", "message": "队列任务同步中，请稍后取消"}})
                    return
                tok = comfy_token_for(user["username"])
                if not tok:
                    self._send_json(403, {"error": {"code": "no_comfy_token", "message": "当前账号未绑定算力身份"}})
                    return
                if tok:
                    st, resp_raw, _ = comfy_request("POST", f"/_gate/jobs/{job['comfyJobId']}/cancel", tok, json_body={}, timeout=10)
                    if st not in (200, 202):
                        self._send_json(409 if st == 409 else 502, {"error": {"code": "cancel_denied", "message": "这张已经画完了，马上就能看到" if st == 409 else "显卡服务器没有回应取消，请再试一次"}})
                        return
            updated, changed = DB.update_active_job(user["id"], jid, status="cancelled", finishedAt=int(time.time() * 1000))
            if job.get('isMask') and (changed or updated['status'] == 'done'):
                _clean_mask_sidecar(job)
            self._send_json(200, {"job": updated})
            return

        self._send_json(404, {"error": {"code": "not_found", "message": "接口不存在"}})


def _sweep_forever() -> None:
    while True:
        try:
            gone = gallery().sweep()
            if gone:
                log.info("purged %d works from trash", gone)
        except Exception as e:
            log.warning("trash sweep failed (%s)", type(e).__name__)
        time.sleep(3600)


def main() -> None:
    server = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), StudioHandler)
    log.info("studio-comfy-adapter listening on http://%s:%d", LISTEN_HOST, LISTEN_PORT)
    threading.Thread(target=_sweep_forever, daemon=True).start()
    server.serve_forever()


if __name__ == "__main__":
    main()
