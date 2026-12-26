"""External AI client supporting OpenAI Responses API (default), Chat Completions fallback,
multimodal image inputs, reasoning effort, model discovery, connectivity testing, and Image APIs.
"""
from __future__ import annotations

import base64
import hashlib
import http.client
import ipaddress
import json
import re
import socket
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Callable

SSL_CTX = ssl.create_default_context()
UA = "StudioAdapter/1.0"

IMAGE_MODEL_HINTS = ("image", "seedream", "flux", "dall", "imagen", "ideogram", "midjourney", "recraft", "kolors", "wanx", "mj-")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # Never forward stored Authorization headers to a redirect destination.
        return None


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%")[0])
    ip = getattr(ip, "ipv4_mapped", None) or ip
    return ip.is_global and not ip.is_multicast


def _connect_public(address: tuple[str, int], timeout: float, source_address: Any = None) -> socket.socket:
    """只连公网地址。检查和连接用同一次解析的结果，域名中途改指内网也绕不过去。"""
    found = socket.getaddrinfo(*address, type=socket.SOCK_STREAM)
    if not found or not all(_public(x[4][0]) for x in found):
        raise OSError("目标域名解析到内网地址，已拒绝访问")
    last = OSError("连不上")
    for family, kind, proto, _, where in found:
        sock = None
        try:
            sock = socket.socket(family, kind, proto)  # 机器没开 IPv6 时这一步就会报错，接着试 IPv4
            sock.settimeout(timeout)
            sock.connect(where)
            return sock
        except OSError as e:
            last = e
            if sock:
                sock.close()
    raise last


class _HTTP(http.client.HTTPConnection):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_public


class _HTTPS(http.client.HTTPSConnection):  # 证书和域名照常核对
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self._create_connection = _connect_public


class _PublicHTTP(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(_HTTP, req)


class _PublicHTTPS(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(_HTTPS, req, context=SSL_CTX)


def _external_open(req: urllib.request.Request, timeout: int):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect(), _PublicHTTP(), _PublicHTTPS())
    return opener.open(req, timeout=timeout)


def normalize_base_url(url: str) -> str:
    u = url.strip().rstrip("/")
    if not u:
        return ""
    parsed = urllib.parse.urlsplit(u)
    if parsed.scheme not in ("https", "http") or not parsed.hostname:
        raise ValueError("Base URL 必须以 https:// 或 http:// 开头")
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Base URL 不能包含凭据、查询参数或片段")
    host = parsed.hostname.lower()
    if host in ("localhost", "localhost.localdomain") or host.endswith(".local") or host.endswith(".internal"):
        raise ValueError("不允许访问内网地址")
    try:
        if not _public(host):
            raise ValueError("不允许访问私有或回环 IP 地址")
    except ValueError as e:
        if "不允许" in str(e):
            raise
        # 早点告诉使用者；真正的把关在 _connect_public
        try:
            for info in socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80)):
                if not _public(info[4][0]):
                    raise ValueError("目标域名解析到内网地址，已拒绝访问")
        except socket.gaierror:
            pass
    # 常有人把完整的请求地址整个贴进来，去掉后面那段
    u = re.sub(r"/(chat/completions|completions|responses|models|images/(generations|edits))$", "", u)
    if not re.search(r"/v\d+$", u):
        u += "/v1"
    return u


def guess_model_kind(model_id: str, model_obj: dict[str, Any] | None = None, protocol: str = "") -> str:
    if protocol == "openai-images":
        return "image"
    if isinstance(model_obj, dict):
        t = str(model_obj.get("type") or "").lower()
        if t == "image":
            return "image"
        eps = model_obj.get("supported_endpoint_types")
        if isinstance(eps, list) and "image-generation" in eps:
            return "image"
    low = model_id.lower()
    if any(h in low for h in IMAGE_MODEL_HINTS):
        return "image"
    return "chat"


def fetch_models(base_url: str, api_key: str, protocol: str = "openai-responses") -> tuple[list[dict[str, Any]], int]:
    try:
        u = normalize_base_url(base_url)
    except ValueError as e:
        raise UpstreamError(str(e)) from None
    if not u:
        raise UpstreamError("请先填写接口地址")
    t0 = time.monotonic()
    req = urllib.request.Request(
        u + "/models",
        headers={"Authorization": f"Bearer {api_key}", "User-Agent": UA},
        method="GET",
    )
    try:
        with _external_open(req, timeout=20) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        why = {401: "API Key 不对或已失效，检查有没有少复制几位", 402: "接口余额不足", 403: "接口拒绝了这个 API Key", 404: "这个地址没有模型列表，检查接口地址，一般以 /v1 结尾",
               429: "接口正忙或额度用完了，稍等一会儿再试"}.get(e.code, "接口自己出错了，稍后再试" if e.code >= 500 else "接口没有收下这次请求，检查接口地址")
        raise UpstreamError(f"{why}（{e.code}）") from None
    except ValueError:
        raise UpstreamError("这个地址返回的不是模型接口的内容，检查接口地址，一般以 /v1 结尾") from None
    except Exception as e:
        slow = isinstance(e, TimeoutError) or isinstance(getattr(e, "reason", None), TimeoutError)
        raise UpstreamError("接口 20 秒没有回应，稍后再试" if slow else "连不上这个地址，检查接口地址有没有写错") from None

    latency_ms = int((time.monotonic() - t0) * 1000)
    raw_list = data.get("data") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    out = []
    seen = set()
    for item in raw_list:
        mid = str(item.get("id") if isinstance(item, dict) else item).strip()
        if not mid or mid in seen:
            continue
        seen.add(mid)
        kind = guess_model_kind(mid, item if isinstance(item, dict) else None, protocol)
        out.append({
            "id": mid,
            "label": mid,
            "kind": kind,
            "enabled": False,
            "supportsImageInput": True,
            "supportsReasoning": kind == "chat",
        })
    return out, latency_ms


class UpstreamError(RuntimeError):
    """模型接口没有办成。说明是写给使用者看的，不带接口原文。"""


class ToolsUnsupported(UpstreamError):
    """这个模型或接口不收工具。"""


WHY = {401: "密钥不对或已失效", 402: "接口余额不足", 403: "接口不允许使用这个模型", 404: "接口里没有这个模型", 408: "模型太久没有回应", 413: "内容太大，接口没有收下", 429: "接口正忙或额度用完了，稍等一会儿再试"}


RETRY_AFTER = 3  # 秒


def _failed(status: int) -> UpstreamError:
    return UpstreamError(f"{WHY.get(status, '模型接口出错了' if status >= 500 else '模型接口没有收下这次请求')}（{status}）")


def _post_twice(url: str, api_key: str, payload: dict[str, Any], **more: Any) -> tuple[int, dict[str, Any]]:
    """接口一时忙不过来，过几秒再试一次。助手要连着问好多轮，抖一下不该半路断掉。等了很久才失败的不再等。"""
    began = time.monotonic()
    status, data, _ = _post_json(url, api_key, payload, **more)
    if status in (429, 502, 503) and time.monotonic() - began < 15:
        time.sleep(RETRY_AFTER)
        status, data, _ = _post_json(url, api_key, payload, **more)
    return status, data


class _Memory(dict):
    """试出来的结论，过 12 小时重新试，免得接口改好了还一直按旧的来。"""
    KEEP = 12 * 3600

    def get(self, key: Any, default: Any = None) -> Any:
        value, at = super().get(key, (default, None))
        if at is not None and time.monotonic() - at > self.KEEP:
            self.pop(key, None)
            return default
        return value

    def keep(self, key: Any, value: Any) -> None:
        self[key] = (value, time.monotonic())


def _key(url: str, api_key: str, model: str) -> tuple[str, str, str]:
    """同一个地址，不同的密钥能用的东西可能不一样，分开记。"""
    return url, model, hashlib.sha256(api_key.encode()).hexdigest()[:16]


# 声明支持 Responses、实际只能走 Chat Completions 的
_works_with = _Memory()
# 走 Responses 成功过的，以后偶尔慢一次也不再改走别的写法
_responses_ok = _Memory()
# 不收我们某一档思考强度的模型，按接口写法记下它收哪几档；空的就是都不收
_efforts = _Memory()
EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh", "max")


def _learn_effort(key: Any, data: Any, refused: str) -> bool:
    """接口嫌思考强度不对时，从它的说明里读出收哪几档。和思考强度无关的错误返回 False。

    refused 是刚被拒的那一档，说明里常会原样重复一遍，不能算进去。"""
    said = json.dumps(data, ensure_ascii=False).lower()
    if "effort" not in said:
        return False
    found = re.search(r"(?:one of|supported values(?: are)?|allowed values(?: are)?)(.*)", said)
    _efforts.keep(key, [e for e in EFFORTS if e != refused and re.search(rf"\b{e}\b", found.group(1))] if found else [])
    return True


def _fit_effort(key: Any, wanted: str) -> str | None:
    """换成这个模型收的、最接近的一档，一样近时取低的，回得快。都不收就不带。"""
    takes = _efforts.get(key)
    if takes is None or wanted in takes:
        return wanted
    at = EFFORTS.index(wanted)
    near = [e for e in takes if e != "none"]
    return min(near, key=lambda e: (abs(EFFORTS.index(e) - at), EFFORTS.index(e))) if near else None


def _responses(url: str, api_key: str, payload: dict[str, Any], first: bool, timeout: int = 95) -> dict[str, Any] | None:
    """调一次 Responses 接口。第一次就不支持或没有回应时返回 None，改用 Chat Completions。"""
    key = _key(url, api_key, payload["model"])
    known = _responses_ok.get(key, False)
    if known:
        timeout = 95
    wanted = (payload.get("reasoning") or {}).get("effort")

    def post() -> tuple[int, dict[str, Any]]:
        if wanted:
            fit = _fit_effort((key, "responses"), wanted)
            payload.pop("reasoning", None)
            if fit:
                payload["reasoning"] = {"effort": fit}
        if first and not known:
            return _post_json(url + "/responses", api_key, payload, timeout=timeout)[:2]
        return _post_twice(url + "/responses", api_key, payload, timeout=timeout)

    try:
        status, data = post()
        if status in (400, 422) and "reasoning" in payload and _learn_effort((key, "responses"), data, payload["reasoning"]["effort"]):
            status, data = post()
    except (OSError, ValueError):
        if first and not known:
            return None
        raise UpstreamError("模型太久没有回应，请稍后再试") from None
    if 200 <= status < 300:
        _responses_ok.keep(key, True)
        return data
    if first and (status in (400, 404, 405, 415, 422, 501) or not known and status in (500, 502, 503, 504)):
        _responses_ok.pop(key, None)
        return None
    raise _failed(status)


def _completions(url: str, api_key: str, payload: dict[str, Any]) -> dict[str, Any]:
    """调一次 Chat Completions，返回模型的那条消息。不认识思考强度时去掉再试。"""
    key = (_key(url, api_key, payload["model"]), "chat")
    wanted = payload.pop("reasoning_effort", None)

    def post() -> tuple[int, dict[str, Any]]:
        payload.pop("reasoning_effort", None)
        fit = _fit_effort(key, wanted) if wanted else None
        if fit:
            payload["reasoning_effort"] = fit
        return _post_twice(url + "/chat/completions", api_key, payload)

    try:
        status, data = post()
        if status == 400 and "reasoning_effort" in payload and _learn_effort(key, data, payload["reasoning_effort"]):
            status, data = post()
        if status == 400 and "reasoning_effort" in payload:
            payload.pop("reasoning_effort")
            status, data, _ = _post_json(url + "/chat/completions", api_key, payload)
            if 200 <= status < 300:
                _efforts.keep(key, [])
    except (OSError, ValueError):
        raise UpstreamError("模型太久没有回应，请稍后再试") from None
    if not 200 <= status < 300:
        if payload.get("tools") and status in (400, 404, 422, 501):
            raise ToolsUnsupported("这个模型不会使用工具")
        raise _failed(status)
    return (data.get("choices") or [{}])[0].get("message") or {}


def _parts(text: str, urls: list[str], responses: bool, assistant: bool = False) -> list[dict[str, Any]]:
    parts = [{"type": "output_text" if responses and assistant else "input_text" if responses else "text", "text": text}]
    for url in urls:
        parts.append({"type": "input_image", "image_url": url} if responses else
                     {"type": "image_url", "image_url": {"url": url}})
    return parts


def _thread(system_prompt: str, messages: list[dict[str, Any]], responses: bool) -> list[dict[str, Any]]:
    out = [{"role": "developer" if responses else "system", "content": system_prompt}]
    for m in messages:
        mine = m.get("role") == "assistant"
        out.append({"role": "assistant" if mine else "user",
                    "content": _parts(str(m.get("text") or m.get("content") or ""), [] if mine else m.get("images", []), responses, mine)})
    return out


def _chat_tools(definitions: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"type": "function", "function": {k: v for k, v in t.items() if k != "type"}} for t in definitions]


def agent_turn(*, base_url: str, api_key: str, protocol: str, model: str, system_prompt: str, messages: list[dict[str, Any]],
               tools: list[dict[str, Any]], turns: list[dict[str, Any]], reasoning_effort: str = "medium", used: str = "") -> dict[str, Any]:
    """助手的一轮。工具在使用者的浏览器里执行，这里只问模型下一步做什么。

    turns 是前几轮：raw 是模型的原文（思考和调用编号都在里面，要原样带回），results 是执行结果。
    """
    u = normalize_base_url(base_url)
    key = _key(u, api_key, model)
    way = used or ("openai-chat" if protocol != "openai-responses" else _works_with.get(key) or "openai-responses")
    if way == "openai-responses":
        items = _thread(system_prompt, messages, True)
        for t in turns:
            items += t["raw"]
            items += [{"type": "function_call_output", "call_id": r["id"], "output": r["output"]} for r in t["results"]]
        payload: dict[str, Any] = {"model": model, "input": items, "tools": [{"type": "function", **t} for t in tools]}
        if reasoning_effort != "off":
            payload["reasoning"] = {"effort": reasoning_effort}
        data = _responses(u, api_key, payload, not turns, timeout=60 if not turns else 95)
        if data is not None:
            raw = [x for x in data.get("output") or [] if isinstance(x, dict)]
            calls = [(x.get("call_id"), x.get("name"), x.get("arguments")) for x in raw if x.get("type") == "function_call"]
            return {"text": _extract_responses_text(data), "raw": raw, "protocol": way, "calls": _calls(calls)}
    items = _thread(system_prompt, messages, False)
    for t in turns:
        items += t["raw"]
        items += [{"role": "tool", "tool_call_id": r["id"], "content": r["output"]} for r in t["results"]]
    payload = {"model": model, "messages": items, "stream": False, "tools": _chat_tools(tools)}
    if reasoning_effort != "off":
        payload["reasoning_effort"] = reasoning_effort
    msg = _completions(u, api_key, payload)
    if protocol == "openai-responses" and not _works_with.get(key):
        _works_with.keep(key, "openai-chat")
    calls = [(c.get("id"), (c.get("function") or {}).get("name"), (c.get("function") or {}).get("arguments")) for c in msg.get("tool_calls") or [] if isinstance(c, dict)]
    return {"text": _extract_chat_text({"choices": [{"message": msg}]}), "raw": [msg], "protocol": "openai-chat", "calls": _calls(calls)}


def probe_tools(base_url: str, api_key: str, protocol: str, model: str) -> dict[str, Any]:
    """真让模型用一次工具，看会不会、实际走的哪种接口。"""
    tool = {"name": "add_card", "description": "在画布上放一张卡片", "parameters": {"type": "object", "properties": {"name": {"type": "string"}}, "required": ["name"]}}
    began = time.monotonic()
    key = _key(normalize_base_url(base_url), api_key, model)
    for memory, k in ((_works_with, key), (_efforts, (key, "responses")), (_efforts, (key, "chat"))):
        memory.pop(k, None)  # 重新试，不沿用以前的结论
    try:
        got = agent_turn(base_url=base_url, api_key=api_key, protocol=protocol, model=model, system_prompt="你能操作画布。需要放卡片时调用工具。",
                         messages=[{"role": "user", "text": "放一张叫「测试」的卡片"}], tools=[tool], turns=[], reasoning_effort="low")
    except ToolsUnsupported:
        # 不收工具，也可能是这个模型根本用不了。不带工具再问一句，答得上来才算能对话
        # 只问一次、最多等 45 秒，网页等不了太久
        try:
            status, data, _ = _post_json(key[0] + "/chat/completions", api_key, {"model": model, "messages": [{"role": "user", "content": "你好"}], "stream": False}, timeout=45)
        except (OSError, ValueError):
            raise UpstreamError("模型太久没有回应，请稍后再试") from None
        if not 200 <= status < 300:
            raise _failed(status)
        got = {"calls": [], "text": _extract_chat_text(data), "protocol": "openai-chat"}
    if not got["calls"] and not got["text"]:
        raise UpstreamError("没有返回内容")
    return {"tools": any(c["name"] == "add_card" for c in got["calls"]), "protocol": got["protocol"], "seconds": round(time.monotonic() - began)}


def _calls(raw: list[tuple[Any, Any, Any]]) -> list[dict[str, Any]]:
    out = []
    for cid, name, arguments in raw:
        try:
            args = json.loads(arguments or "{}")
        except (ValueError, TypeError):
            args = None
        out.append({"id": str(cid or ""), "name": str(name or ""), "args": args if isinstance(args, dict) else None})
    return out


def _post_json(url: str, api_key: str, payload: dict[str, Any], timeout: int = 95) -> tuple[int, dict[str, Any], str]:
    req = urllib.request.Request(
        url,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "User-Agent": UA,
        },
        method="POST",
    )
    try:
        with _external_open(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", "replace")
            return resp.status, json.loads(raw), raw
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            parsed = json.loads(raw)
        except Exception:
            parsed = {"error": {"message": raw[:300]}}
        return e.code, parsed, raw


def _extract_responses_text(data: dict[str, Any]) -> str:
    if isinstance(data.get("output_text"), str) and data["output_text"].strip():
        return data["output_text"].strip()
    parts: list[str] = []
    for item in data.get("output") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") == "message":
            for c in item.get("content") or []:
                if isinstance(c, dict) and c.get("type") in ("output_text", "text") and c.get("text"):
                    parts.append(str(c["text"]))
        elif item.get("type") == "output_text" and item.get("text"):
            parts.append(str(item["text"]))
    return "\n".join(parts).strip()


def _extract_chat_text(data: dict[str, Any]) -> str:
    choices = data.get("choices") or []
    if not choices:
        return ""
    msg = choices[0].get("message") or {}
    content = msg.get("content")
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        return "\n".join(str(c.get("text", "")) for c in content if isinstance(c, dict) and c.get("text")).strip()
    return ""


def call_chat(
    *,
    base_url: str,
    api_key: str,
    protocol: str,
    model: str,
    system_prompt: str,
    user_text: str,
    history: list[dict[str, Any]] | None = None,
    images: list[str] | None = None,
    reasoning_effort: str = "medium",
    tools: list[dict[str, Any]] | None = None,
    tool_executor: Callable[[str, dict[str, Any]], Any] | None = None,
    max_tool_rounds: int = 4,
) -> dict[str, Any]:
    """Run a bounded tool loop. Only unsupported initial Responses requests may fall back.

    Tool definitions use Responses function format; execution is bound to the authenticated
    user by the caller. Images are retained in history and in every protocol fallback.
    """
    u = normalize_base_url(base_url)
    if not u or not api_key or not model:
        raise ValueError("请先在右侧「设置」中配置并勾选一个对话模型")
    if reasoning_effort not in ("off", "low", "medium", "high"):
        raise ValueError("无效的思考强度")
    definitions = tools or []
    allowed = {t["name"] for t in definitions}
    trace: list[dict[str, Any]] = []

    def execute(name: str, arguments: str) -> str:
        if len(trace) >= 8:
            raise RuntimeError("工具调用次数超限")
        try:
            args = json.loads(arguments)
            if name not in allowed or not tool_executor:
                result = {"error": "tool_not_allowed"}
            elif not isinstance(args, dict):
                result = {"error": "invalid_arguments"}
            else:
                result = tool_executor(name, args)
        except (ValueError, TypeError, KeyError):
            result = {"error": "invalid_arguments"}
        trace.append({"name": name, "ok": not (isinstance(result, dict) and "error" in result)})
        return json.dumps(result, ensure_ascii=False)

    thread = [*(history or [])[-20:], {"role": "user", "text": user_text, "images": images or []}]

    if protocol == "openai-responses" and not _works_with.get(_key(u, api_key, model)):
        payload: dict[str, Any] = {"model": model, "input": _thread(system_prompt, thread, True)}
        if definitions:
            payload["tools"] = definitions
        if reasoning_effort != "off":
            payload["reasoning"] = {"effort": reasoning_effort}
        for turn in range(max_tool_rounds + 1):
            data = _responses(u, api_key, payload, turn == 0)
            if data is None:
                break
            calls = [x for x in data.get("output", []) if x.get("type") == "function_call"]
            if not calls:
                text = _extract_responses_text(data)
                if not text:
                    raise UpstreamError("模型没有返回内容，请再试一次")
                return {"text": text, "usedProtocol": "openai-responses", "toolCalls": trace}
            if turn == max_tool_rounds:
                raise RuntimeError("工具调用轮数超限")
            # Replay all output, including reasoning and function-call IDs, before results.
            payload["input"].extend(data["output"])
            for call in calls:
                payload["input"].append({"type": "function_call_output", "call_id": call["call_id"],
                                         "output": execute(call["name"], call.get("arguments", "{}"))})

    payload = {"model": model, "messages": _thread(system_prompt, thread, False), "stream": False}
    if definitions:
        payload["tools"] = _chat_tools(definitions)
    if reasoning_effort != "off":
        payload["reasoning_effort"] = reasoning_effort
    for turn in range(max_tool_rounds + 1):
        try:
            msg = _completions(u, api_key, payload)
        except ToolsUnsupported:
            if turn:
                raise
            # 不会用工具的模型也能聊天
            payload.pop("tools", None)
            msg = _completions(u, api_key, payload)
        if protocol == "openai-responses" and not _works_with.get(_key(u, api_key, model)):
            _works_with.keep(_key(u, api_key, model), "openai-chat")
        calls = msg.get("tool_calls") or []
        if not calls:
            text = _extract_chat_text({"choices": [{"message": msg}]})
            if not text:
                raise UpstreamError("模型没有返回内容，请再试一次")
            return {"text": text, "usedProtocol": "openai-chat", "toolCalls": trace}
        if turn == max_tool_rounds:
            raise RuntimeError("工具调用轮数超限")
        payload["messages"].append(msg)
        for call in calls:
            fn = call["function"]
            payload["messages"].append({"role": "tool", "tool_call_id": call["id"],
                                         "content": execute(fn["name"], fn.get("arguments", "{}"))})
    raise RuntimeError("工具调用未完成")


def _encode_multipart(fields: dict[str, str], files: list[tuple[str, str, str, bytes]]) -> tuple[bytes, str]:
    boundary = f"----StudioBoundary{uuid.uuid4().hex}"
    body = bytearray()
    for k, v in fields.items():
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(f'Content-Disposition: form-data; name="{k}"\r\n\r\n'.encode())
        body.extend(v.encode("utf-8"))
        body.extend(b"\r\n")
    for field_name, filename, mime, content in files:
        body.extend(f"--{boundary}\r\n".encode())
        body.extend(f'Content-Disposition: form-data; name="{field_name}"; filename="{filename}"\r\n'.encode())
        body.extend(f"Content-Type: {mime}\r\n\r\n".encode())
        body.extend(content)
        body.extend(b"\r\n")
    body.extend(f"--{boundary}--\r\n".encode())
    return bytes(body), f"multipart/form-data; boundary={boundary}"


RATIO_TO_OPENAI_SIZE = {
    "1:1": "1024x1024",
    "3:4": "1024x1536",
    "2:3": "1024x1536",
    "9:16": "1024x1536",
    "4:3": "1536x1024",
    "3:2": "1536x1024",
    "16:9": "1536x1024",
}


def call_external_image(
    *,
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    ratio: str = "3:4",
    ref_bytes: bytes | None = None,
    ref_mime: str = "image/png",
    more_refs: list[tuple[bytes, str]] | None = None,
    parameters: dict[str, str] | None = None,
    allow_size_fallback: bool = True,
    use_default_size: bool = True,
) -> tuple[bytes, str]:
    """Call OpenAI-compatible /v1/images/generations (or /v1/images/edits with reference image)."""
    u = normalize_base_url(base_url)
    size = RATIO_TO_OPENAI_SIZE.get(ratio, "1024x1024")
    parameters = parameters or {}
    if set(parameters) - {"size", "quality"} or any(not isinstance(v, str) for v in parameters.values()):
        raise ValueError("无效的生图参数")
    size = parameters.get("size", size)
    fields = {"model": model, "prompt": prompt, **({"size": size} if use_default_size else {}), **parameters}
    data: dict[str, Any] | None = None

    # 带参考图的任务必须走编辑接口，失败时不能静默丢图。
    if ref_bytes:
        refs = [(ref_bytes, ref_mime), *(more_refs or [])]
        # 几张参考图时用数组写法，一张时保持原来的写法，兼容性最好
        field = "image[]" if len(refs) > 1 else "image"
        mp_body, ctype = _encode_multipart(fields, [
            (field, f"ref{i or ''}.{'png' if 'png' in mime else 'webp' if 'webp' in mime else 'jpg'}", mime, data_)
            for i, (data_, mime) in enumerate(refs)])
        req = urllib.request.Request(
            u + "/images/edits",
            data=mp_body,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": ctype, "User-Agent": UA},
            method="POST",
        )
        try:
            with _external_open(req, timeout=140) as resp:
                data = json.loads(resp.read().decode("utf-8", "replace"))
        except Exception:
            raise RuntimeError("外部参考图生图失败，请检查渠道是否支持图片编辑") from None

    else:
        payload = {**fields, "n": 1}
        status, parsed, raw = _post_json(u + "/images/generations", api_key, payload, timeout=140)
        if not (200 <= status < 300):
            # Retry once with 1024x1024 if custom size wasn't supported
            if allow_size_fallback and "size" not in parameters and status == 400 and size != "1024x1024":
                payload["size"] = "1024x1024"
                status, parsed, raw = _post_json(u + "/images/generations", api_key, payload, timeout=140)
            if not (200 <= status < 300):
                raise RuntimeError(f"外部生图失败 (HTTP {status})")
        data = parsed

    items = data.get("data") if isinstance(data, dict) else None
    if not items or not isinstance(items, list):
        raise RuntimeError("外部生图未返回有效图片数据")
    first = items[0]
    if isinstance(first, dict) and first.get("b64_json"):
        return base64.b64decode(first["b64_json"]), "image/png"
    if isinstance(first, dict) and first.get("url"):
        image_url = urllib.parse.urlsplit(first["url"])
        normalize_base_url(f"{image_url.scheme}://{image_url.netloc}")
        img_req = urllib.request.Request(first["url"], headers={"User-Agent": UA})
        with _external_open(img_req, timeout=60) as resp:
            ctype = resp.headers.get("Content-Type", "image/png").split(";")[0].strip()
            return resp.read(), ctype if ctype.startswith("image/") else "image/png"
    raise RuntimeError("外部生图响应格式无法识别")
