"""显卡开着时提交：只问用到的节点；同一编号重复提交不会排两遍。"""
import uuid

from aiohttp import web
from aiohttp.test_utils import TestServer
from gate.app import SESSION
from gate.db import DB_KEY
from gate.state import State
from test_native_editor import editor_setup
from test_workspace import ALICE, BOB

HAVE = {"CLIPTextEncode", "Image Resize+", "KSampler"}


async def ready(tmp_path, monkeypatch, **env):
    asked = []

    async def info(request):
        if request.match_info.get("name") is None:
            raise AssertionError("不该取整份节点清单")
        name = request.match_info["name"]
        asked.append(name)
        if name == "Broken":
            return web.Response(status=502)
        return web.json_response({name: {}} if name in HAVE else {})
    backend = web.Application()
    backend.router.add_get("/object_info", info)
    backend.router.add_get("/object_info/{name}", info)
    server = TestServer(backend)
    await server.start_server()
    c, app = await editor_setup(tmp_path, monkeypatch, COLAB_TUNNEL_HOST=str(server.make_url("")).rstrip("/"), **env)
    machine = app[SESSION].machine
    machine.state, machine.session_started = State.READY, 100.0
    return c, app, server, asked, machine


def graph(*names):
    return {str(i): {"class_type": n, "inputs": {}} for i, n in enumerate(names)}


async def test_only_needed_nodes_are_asked_once_per_boot(tmp_path, monkeypatch):
    c, app, server, asked, machine = await ready(tmp_path, monkeypatch, USER_ACTIVE_JOBS="8")
    try:
        for _ in range(3):
            r = await c.post("/api/prompt", headers=ALICE, json={"prompt": graph("CLIPTextEncode", "Image Resize+", "CLIPTextEncode")})
            assert r.status == 200, await r.text()
        assert sorted(asked) == ["CLIPTextEncode", "Image Resize+"]
        machine.session_started = 200.0
        assert (await c.post("/api/prompt", headers=ALICE, json={"prompt": graph("CLIPTextEncode")})).status == 200
        assert asked.count("CLIPTextEncode") == 2
        assert app[DB_KEY] and len((await (await c.get("/api/queue", headers=ALICE)).json())["queue_pending"]) == 4
    finally:
        await c.close(); await server.close()


async def test_missing_or_unreachable_nodes_are_refused(tmp_path, monkeypatch):
    c, app, server, asked, machine = await ready(tmp_path, monkeypatch)
    try:
        for bad in (graph("CLIPTextEncode", "Gone"), {"1": {"class_type": ["x"]}}, {"1": {"class_type": None}}, {"1": 3}, {"1": {"class_type": ""}}):
            r = await c.post("/api/prompt", headers=ALICE, json={"prompt": bad})
            assert (r.status, (await r.json())["error"]["type"]) == (400, "missing_node"), bad
        for _ in range(2):  # 没装的节点不能被记成有
            assert (await c.post("/api/prompt", headers=ALICE, json={"prompt": graph("Gone")})).status == 400
        assert (await c.post("/api/prompt", headers=ALICE, json={"prompt": graph("Broken")})).status == 503
        assert (await (await c.get("/api/queue", headers=ALICE)).json())["queue_pending"] == []
    finally:
        await c.close(); await server.close()


async def test_same_number_is_queued_once(tmp_path, monkeypatch):
    c, app, server, asked, machine = await ready(tmp_path, monkeypatch, USER_ACTIVE_JOBS="1")
    try:
        pid = str(uuid.uuid4())
        send = lambda who, number: c.post("/api/prompt", headers=who, json={"prompt": graph("CLIPTextEncode"), "prompt_id": number})
        for _ in range(2):  # 名额只有 1 个，重发也不能被当成超额
            r = await send(ALICE, pid)
            assert (r.status, (await r.json())["prompt_id"]) == (200, pid)
        assert len((await (await c.get("/api/queue", headers=ALICE)).json())["queue_pending"]) == 1
        r = await send(BOB, pid)  # 撞上别人的编号：当成新任务，不透露也不占用别人的
        assert r.status == 200 and (await r.json())["prompt_id"] != pid
        assert (await send(ALICE, str(uuid.uuid4()))).status == 429
    finally:
        await c.close(); await server.close()
