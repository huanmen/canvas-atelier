"""等待时间的估计，以及成员提前开机。"""
import json
import secrets

import pytest_asyncio

from gate import app as app_module
from gate.db import DB_KEY
from gate.eta import BOOT_STEPS, boot_left, estimator
from gate.state import State
from tests.test_workspace import ALICE, BOB, OWNER, setup

FULL = sum(BOOT_STEPS.values())


@pytest_asyncio.fixture
async def start(tmp_path, monkeypatch):
    clients = []

    async def go(**env):
        client, app = await setup(tmp_path, monkeypatch, **env)
        clients.append(client)
        return client, app
    yield go
    for client in clients:
        await client.close()


def graph(*models):
    return {str(i): {"class_type": "UNETLoader", "inputs": {"unet_name": m, "text": "ghost.safetensors"}} for i, m in enumerate(models)}


def add(db, who, models, status, created, started=None, finished=None):
    job = db.create_job(client_prompt_id=secrets.token_hex(8), profile_id="tiny", prompt_json=graph(*models), submitted_by=who)
    with db._get_conn() as conn:
        conn.execute("UPDATE jobs SET status=?, created_at=?, started_at=?, finished_at=? WHERE id=?", (status, created, started, finished, job["id"]))
    return job["id"]


async def test_members_can_wake_but_not_choose_or_stop(start, monkeypatch):
    client, app = await start()
    session = app[app_module.SESSION]
    seen = []

    async def wake(profile, by="", **kw):
        seen.append((profile, by, kw))
        return app_module.Session.wake.__globals__["WakeResult"](False, "allocating", "tiny")
    monkeypatch.setattr(session, "wake", wake)
    r = await client.post("/_gate/wake", json={"profile": "other", "accelerator": "A100"}, headers=ALICE)
    assert r.status == 202 and (await r.json())["state"] == "allocating"
    assert seen == [(None, "alice@example.test", {})]
    for path in ("/_gate/stop", "/_gate/extend", "/_gate/switch", "/_gate/fetch"):
        assert (await client.post(path, json={}, headers=ALICE)).status == 403


async def test_wake_is_refused_over_budget_and_over_daily_limit(start, monkeypatch):
    client, app = await start(MONTHLY_CU_BUDGET="1", USER_DAILY_JOBS="1")
    session, db = app[app_module.SESSION], app[DB_KEY]
    session.ledger.add(5)
    r = await client.post("/_gate/wake", json={}, headers=ALICE)
    assert r.status == 409 and (await r.json())["error"] == "monthly_budget"
    add(db, "bob@example.test", ["a.safetensors"], "completed", session.clock(), 1, 2)
    r = await client.post("/_gate/wake", json={}, headers=BOB)
    assert r.status == 429 and (await r.json())["error"] == "personal_daily_limit"
    assert session.machine.state == State.SLEEPING


async def test_live_reports_waits_for_own_jobs_only(start, monkeypatch):
    client, app = await start()
    db, session = app[DB_KEY], app[app_module.SESSION]
    now = session.clock()
    # 同一组模型连着画：第一张 80 秒，后面 20 秒
    for i, (a, b) in enumerate([(0, 80), (90, 110), (120, 140)]):
        add(db, "alice@example.test", ["k.safetensors"], "completed", now - 9000 + a, now - 9000 + a, now - 9000 + b)
    first = add(db, "bob@example.test", ["k.safetensors"], "queued", now - 5)
    second = add(db, "alice@example.test", ["k.safetensors"], "queued", now - 4)
    live = await (await client.get("/_gate/live", headers=ALICE)).json()
    assert live["boot_left_sec"] == FULL
    [mine] = live["your_jobs"]
    assert (mine["id"], mine["ahead"], mine["eta_s"], mine["late"]) == (second, 1, FULL + 80 + 20, False)
    assert first not in json.dumps(live) and "bob" not in json.dumps(live)
    [theirs] = (await (await client.get("/_gate/live", headers=BOB)).json())["your_jobs"]
    assert (theirs["ahead"], theirs["eta_s"]) == (0, FULL + 80)
    assert (await (await client.get("/_gate/live", headers=OWNER)).json())["your_jobs"] == []


async def test_running_fetching_and_late(start, monkeypatch):
    client, app = await start(IDLE_TIMEOUT_MIN="20")
    db, session = app[DB_KEY], app[app_module.SESSION]
    now = session.clock()
    monkeypatch.setattr(session, "clock", lambda: now)
    session.machine.state = State.READY
    session.last_activity = now - 300
    live = await (await client.get("/_gate/live", headers=ALICE)).json()
    assert live["boot_left_sec"] == 0 and live["idle_left_sec"] == 900 and live["fetching"] is None
    for a, b in [(0, 80), (90, 110), (120, 140)]:
        add(db, "bob@example.test", ["k.safetensors"], "completed", now - 9000 + a, now - 9000 + a, now - 9000 + b)
    job = add(db, "alice@example.test", ["k.safetensors"], "running", now - 40, now - 30)

    async def read():
        body = await (await client.get("/_gate/live", headers=ALICE)).json()
        return body, body["your_jobs"][0]
    live, mine = await read()
    assert live["idle_left_sec"] is None and (mine["eta_s"], mine["late"]) == (50, False)
    session.fetching = ["x"]
    session.progress["download"] = {"bytes_done": 4e9, "bytes_total": 12e9, "eta_s": 24}
    live, mine = await read()
    assert live["fetching"] == {"done": 4.0, "total": 12.0} and mine["eta_s"] == 24 + 20 + 15
    session.fetching = []
    with db._get_conn() as conn:
        conn.execute("UPDATE jobs SET started_at=? WHERE id=?", (now - 200, job))
    _, mine = await read()
    assert mine["late"] and mine["eta_s"] == 5


async def test_boot_left_shrinks(start, monkeypatch):
    client, app = await start()
    session = app[app_module.SESSION]
    seen = []
    for state, spent, download in [(State.SLEEPING, 0, None), (State.ALLOCATING, 10, None), (State.INSTALLING, 5, 100), (State.INSTALLING, 50, 60),
                                   (State.DOWNLOADING, 10, 50), (State.DOWNLOADING, 50, 10), (State.BOOTING, 1, 0), (State.READY, 0, 0)]:
        session.machine.state = state
        session.stage_durations = {state.value: {"start": 1000.0}}
        session.progress = {} if download is None else {"download": {"bytes_total": 9, "eta_s": download}}
        seen.append(boot_left(session, 1000.0 + spent))
    assert seen == sorted(seen, reverse=True) and seen[0] == FULL and seen[-1] == 0
    assert estimator(app[DB_KEY]) is estimator(app[DB_KEY])
