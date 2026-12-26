"""成员令牌、每日张数和每月总额度。"""
import json
from datetime import datetime

from gate import app as app_module
from gate.app import JOBS, SETTINGS, STORE
from gate.db import DB_KEY
from gate.members import BEIJING, apply_monthly, day_start
from gate.native_editor import user_id
from gate.workspace import limit_reached
from tests.test_workspace import ALICE, BOB, OWNER, job, setup

A, B, O = (h["X-Test-Identity"] for h in (ALICE, BOB, OWNER))


async def test_only_owner_can_call(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        for method, path in (("GET", "budget"), ("PUT", "budget"), ("POST", f"members/{B}/token"), ("DELETE", f"members/{B}/token"),
                             ("PUT", f"members/{A}/limit"), ("DELETE", f"members/{B}/jobs")):
            assert (await c.request(method, "/_gate/" + path, headers=ALICE, json={"daily": 999, "limit": 999})).status == 403
        assert limit_reached(app[DB_KEY], app[SETTINGS], A) is False
    finally:
        await c.close()


async def test_token_is_replaced_and_revoked(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch)
    db = app[DB_KEY]
    try:
        first = (await (await c.post(f"/_gate/members/{A}/token", headers=OWNER)).json())["token"]
        second = (await (await c.post(f"/_gate/members/{A}/token", headers=OWNER)).json())["token"]
        assert db.verify_token(first) is None and db.verify_token(second)["email"] == A
        other = db.create_direct_token(B, "x")["token"]
        queued = job(db, A)
        assert (await (await c.delete(f"/_gate/members/{A}/token", headers=OWNER)).json())["revoked"] == 1
        assert db.verify_token(second) is None and db.verify_token(other)
        assert db.get_job(queued["id"])["status"] == "canceled"
        for method, path in (("POST", "token"), ("DELETE", "token"), ("DELETE", "jobs")):
            assert (await c.request(method, f"/_gate/members/{O}/{path}", headers=OWNER)).status == 403
        assert (await c.post("/_gate/members/noat/token", headers=OWNER)).status == 400
    finally:
        await c.close()


async def test_daily_limit_per_person(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch, USER_DAILY_JOBS="2", USER_ACTIVE_JOBS="50")
    db, settings = app[DB_KEY], app[SETTINGS]
    put = lambda who, value: c.put(f"/_gate/members/{who}/limit", headers=OWNER, json={"daily": value})
    try:
        for status in ("failed", "canceled", "completed"):
            job(db, A, status)
        assert not limit_reached(db, settings, A)  # 失败和取消不计
        job(db, A)
        assert limit_reached(db, settings, A) and not limit_reached(db, settings, B)
        assert (await put(A, 3)).status == 200 and not limit_reached(db, settings, A)
        assert (await put(A, 0)).status == 200 and limit_reached(db, settings, A)
        assert (await put(A.upper(), None)).status == 200 and not limit_reached(db, settings, A)
        for bad in (-1, "3", 1.5, True):
            assert (await put(A, bad)).status == 400
        assert (await c.put(f"/_gate/members/{A}/limit", headers=OWNER, json={})).status == 400
        assert not limit_reached(db, settings, A)
        assert (await (await c.get("/_gate/status", headers=ALICE)).json())["limits"]["daily"] is None
    finally:
        await c.close()


def test_day_starts_at_beijing_midnight():
    assert day_start(datetime(2026, 12, 25, 0, 1, tzinfo=BEIJING)) == datetime(2026, 12, 25, tzinfo=BEIJING).timestamp()
    assert day_start(datetime(2026, 12, 24, 23, 59, tzinfo=BEIJING)) == datetime(2026, 12, 24, tzinfo=BEIJING).timestamp()


async def test_monthly_budget_survives_restart(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch, MONTHLY_CU_BUDGET="150")
    try:
        assert (await (await c.get("/_gate/budget", headers=OWNER)).json()) == {"used": 0, "limit": 150}
        for bad in (0, -1, None, "9", 10001):  # 0 在网关里等于不限，不能让人误填
            assert (await c.put("/_gate/budget", headers=OWNER, json={"limit": bad})).status == 400
        assert (await (await c.put("/_gate/budget", headers=OWNER, json={"limit": 80})).json())["limit"] == 80
        assert app[SETTINGS].auto_stop.monthly_cu_budget == 80
        object.__setattr__(app[SETTINGS].auto_stop, "monthly_cu_budget", 150.0)
        apply_monthly(app[DB_KEY], app[SETTINGS])
        assert app[SETTINGS].auto_stop.monthly_cu_budget == 80
    finally:
        await c.close()


async def test_purge_removes_only_that_persons_files(tmp_path, monkeypatch):
    state = tmp_path / "state"
    c, app = await setup(tmp_path, monkeypatch, STATE_DIR=str(state))
    db, store, manager = app[DB_KEY], app[STORE], app[JOBS]
    try:
        mine, same, theirs = [await manager.store_input_bytes(n, data, mime="image/png") for n, data in
                              (("a.png", b"mine"), ("b.png", b"same"), ("c.png", b"theirs"))]
        for who, assets in ((A, (mine, same)), (B, (same, theirs))):
            folder = tmp_path / "editor-users" / user_id(who)
            folder.mkdir(parents=True)
            (folder / "uploads.json").write_text(json.dumps({x["filename"]: x["id"] for x in assets}))
        for i in range(23):
            db.create_job(client_prompt_id=f"p{i}", profile_id="tiny", prompt_json={}, submitted_by=A, status="completed")
        kept = job(db, B, "completed")
        first = await (await c.delete(f"/_gate/members/{A}/jobs", headers=OWNER)).json()
        assert first == {"deleted": 20, "remaining": 3} and db.get_asset(mine["id"])
        assert (await (await c.delete(f"/_gate/members/{A}/jobs", headers=OWNER)).json())["remaining"] == 0
        assert db.get_asset(mine["id"]) is None and not (store.archive_dir / mine["storage_key"]).exists()
        assert db.get_asset(same["id"]) and db.get_asset(theirs["id"]) and db.get_job(kept["id"])
        assert (await (await c.delete(f"/_gate/members/{A}/jobs", headers=OWNER)).json()) == {"deleted": 0, "remaining": 0}
    finally:
        await c.close()
