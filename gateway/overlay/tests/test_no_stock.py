"""谷歌暂时没货：不锁死，隔 5 分钟再试；其他拒绝照旧锁住。显卡用不了时如实说明原因。"""
import importlib.util
import json
import sys
import time
import types
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from gate.config import AutoStop
from gate.queue import JobManager
from gate.state import State
from gate.stopper import gpu_down

ROOT = Path(__file__).resolve().parent.parent
ALLOC, WAKE = "rest-allocation.json", "queue-wake.json"


class Reply:
    ok, status_code, content = True, 200, b"{}"

    def __init__(self, data):
        self.data = data

    def json(self):
        return self.data


@pytest.fixture
def colab(tmp_path, monkeypatch):
    fake = types.ModuleType("colab_cli.client")
    fake.Accelerator, fake.AssignmentVariant = SimpleNamespace(L4="L4"), SimpleNamespace(GPU="GPU")
    fake.PostAssignmentResponse = lambda **kw: kw
    monkeypatch.setitem(sys.modules, "colab_cli", types.ModuleType("colab_cli"))
    monkeypatch.setitem(sys.modules, "colab_cli.client", fake)
    monkeypatch.setenv("COLAB_REST_STATE", str(tmp_path / ALLOC))
    monkeypatch.setenv("COLAB_QUOTA_PROJECT", "test")
    spec = importlib.util.spec_from_file_location("rest_backend", ROOT / "colab_rest_backend.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    Client = type("Client", (), {"_issue_request": lambda self: None})
    mod.install(Client)
    client, client.posts, client.error, client.live = Client(), [], None, []
    runtime = {"name": "runtimes/comfy-private", "runtimeSpec": {"accelerator": "L4"},
               "connectionInfo": {"token": "t", "url": "https://x.invalid", "expireTime": "2099-01-01T00:00:00Z", "endpoint": "e"}}

    def request(method, url, **kw):
        if method == "POST":
            client.posts.append(kw["params"]["requestId"])
            return Reply({"name": f"operations/{len(client.posts)}", "done": True, **({"error": client.error} if client.error else {"response": runtime})})
        if url.endswith("/runtimes"):
            return Reply({"runtimes": client.live})
        if url.endswith("/runtimespecs"):
            return Reply({"runtimeSpecs": [{"eligible": True, "key": {"accelerator": "L4"}}]})
        raise AssertionError(url)
    client.session = SimpleNamespace(request=request)
    return client


def refuse(*reasons):
    return {"code": 9, "details": [{"reason": r} for r in reasons]}


def test_no_stock_is_tried_again_with_a_new_request(colab, tmp_path):
    colab.error = refuse("NO_RUNTIMES")
    for _ in range(2):
        with pytest.raises(RuntimeError, match="NO_RUNTIMES"):
            colab.assign(None, accelerator="L4")
    saved = json.loads((tmp_path / ALLOC).read_text())
    assert set(saved) == {"runtime_name", "no_stock_at"} and time.time() - saved["no_stock_at"] < 5
    colab.error = None
    assert colab.assign(None, accelerator="L4")["endpoint"] == "e"
    assert len(set(colab.posts)) == 3
    assert "no_stock_at" not in json.loads((tmp_path / ALLOC).read_text())


@pytest.mark.parametrize("reasons", [("QUOTA",), ("NO_RUNTIMES", "QUOTA"), ()])
def test_other_refusals_stay_locked(colab, tmp_path, reasons):
    colab.error = refuse(*reasons)
    with pytest.raises(RuntimeError):
        colab.assign(None, accelerator="L4")
    assert json.loads((tmp_path / ALLOC).read_text())["refused"] is True
    colab.error = None
    with pytest.raises(RuntimeError, match="administrator review"):
        colab.assign(None, accelerator="L4")
    assert len(colab.posts) == 1


def test_no_stock_never_opens_a_second_gpu(colab):
    colab.error = refuse("NO_RUNTIMES")
    with pytest.raises(RuntimeError):
        colab.assign(None, accelerator="L4")
    colab.error, colab.live = None, [{"name": "runtimes/someone-else"}]
    with pytest.raises(RuntimeError, match="Unmanaged"):
        colab.assign(None, accelerator="L4")
    assert len(colab.posts) == 1


def manager(tmp_path, now, refused="", no_stock=False):
    m = object.__new__(JobManager)
    m.settings = SimpleNamespace(queue_auto_wake=True, state_dir=str(tmp_path))

    async def wake(*a, **kw):
        if no_stock:
            (tmp_path / ALLOC).write_text(json.dumps({"no_stock_at": now + 20}))
        return SimpleNamespace(refused=refused)
    m.session = SimpleNamespace(machine=SimpleNamespace(state=State.SLEEPING), clock=lambda: now, wake=AsyncMock(side_effect=wake))
    m.db = SimpleNamespace(list_jobs=lambda **kw: [dict(id="one", profile_id="tiny", created_at=1)])
    return m


async def woke(m):
    await m.wake_for_pending_jobs()
    return m.session.wake.await_count == 1


async def test_no_stock_keeps_trying_every_five_minutes(tmp_path):
    now = 10_000
    for _ in range(12):
        assert await woke(manager(tmp_path, now, no_stock=True))
        assert not await woke(manager(tmp_path, now + 310, no_stock=True))  # 从没货那一刻起等满 5 分钟
        now += 321
    # 换成别的失败，还是最多 3 次
    tries = 0
    for _ in range(6):
        tries += await woke(manager(tmp_path, now))
        now += 400
    assert tries == 3


async def test_quota_refusal_does_not_use_up_tries(tmp_path):
    now = 10_000
    for _ in range(5):
        assert await woke(manager(tmp_path, now, refused="monthly_budget"))
        assert not await woke(manager(tmp_path, now + 200))
        now += 301
    assert await woke(manager(tmp_path, now))


async def test_real_refusal_waits_for_the_administrator(tmp_path):
    (tmp_path / ALLOC).write_text(json.dumps({"refused": True}))
    assert not await woke(manager(tmp_path, 10_000))
    assert not (tmp_path / WAKE).exists()
    (tmp_path / ALLOC).unlink()
    assert await woke(manager(tmp_path, 10_000))


def session(state=State.SLEEPING, now=10_000, month=0.0, **cfg):
    return SimpleNamespace(machine=SimpleNamespace(state=state), clock=lambda: now, settings=SimpleNamespace(auto_stop=AutoStop(**cfg)),
                           ledger=SimpleNamespace(today=lambda: 0.0, month=lambda: month, balance=None))


def test_reason_shown_to_people(tmp_path):
    def down(queued=0, **kw):
        return gpu_down(session(**kw), str(tmp_path), queued)
    assert down() is None and down(state=State.READY) is None
    assert down(month=150, monthly_cu_budget=150) == {"reason": "monthly_budget", "retry_in": None}
    assert down(state=State.READY, month=150, monthly_cu_budget=150) is None
    (tmp_path / ALLOC).write_text(json.dumps({"no_stock_at": 10_000}))
    assert down(now=10_060) == {"reason": "no_stock", "retry_in": 240}
    assert down(now=10_301) is None  # 没人排队：等够了就放开
    assert down(now=10_301, queued=1) == {"reason": "no_stock", "retry_in": 0}
    assert down(now=10_301, state=State.ALLOCATING) == {"reason": "no_stock", "retry_in": 0}
    assert down(now=10_301, state=State.INSTALLING) is None  # 申请到了
    assert down(now=20_000, queued=1) is None
    (tmp_path / WAKE).write_text(json.dumps({"attempts": 3}))
    assert down(now=20_000, queued=1) == {"reason": "stuck", "retry_in": None} and down(now=20_000) is None
    (tmp_path / ALLOC).write_text(json.dumps({"refused": True}))
    assert down(queued=1) == {"reason": "refused", "retry_in": None}
    (tmp_path / ALLOC).write_text("坏的")
    (tmp_path / WAKE).unlink()
    assert down(queued=1) is None
