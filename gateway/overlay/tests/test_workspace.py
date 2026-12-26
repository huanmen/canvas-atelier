"""Exercise per-user access with verified-identity fixtures; no external services."""
import json
import asyncio
from pathlib import Path

import pytest
from aiohttp.test_utils import TestClient, TestServer

from gate import app as app_module
from gate.auth import Identity
from gate.config import Settings
from gate.db import DB_KEY
from gate.profiles import load_profile
from tests.fakes import FakeColab

ROOT = Path(__file__).resolve().parent.parent
ALICE = {"X-Test-Identity": "alice@example.test"}
BOB = {"X-Test-Identity": "bob@example.test"}
OWNER = {"X-Test-Identity": "owner@example.test"}


async def setup(tmp_path, monkeypatch, **env):
    # This fixture replaces identify only inside this test process. Production
    # still verifies the existing Cloudflare Access JWT and its identity claims.
    monkeypatch.setattr(app_module, "identify", lambda headers, *args: Identity(
        headers.get("X-Test-Identity", "alice@example.test"), "user",
        headers.get("X-Test-Identity") == "owner@example.test"))
    settings = Settings.from_env({"AUTH_DISABLED": "true", "ISOLATE_USERS": "true",
        "OWNER_EMAILS": "owner@example.test", "STATE_DIR": str(tmp_path),
        "ARCHIVE_DIR": str(tmp_path / "archive"), "THUMBS_DIR": str(tmp_path / "thumbs"),
        "DEFAULT_PROFILE": "tiny", **env})
    graph = {"1": {"class_type": "CLIPTextEncode", "inputs": {"text": "fixed"}},
             "2": {"class_type": "KSampler", "inputs": {"seed": 0, "steps": 8}}}
    file = tmp_path / "approved.json"
    file.write_text(json.dumps(graph))
    (tmp_path / "workspace-templates.json").write_text(json.dumps({"image": {
        "title": "Image", "profile_id": "tiny", "workflow_file": str(file),
        "prompt_node": "1", "seed_node": "2"}}))
    profiles = {"tiny": load_profile(ROOT / "tests/fixtures/profiles/tiny")}
    app = app_module.build_app(settings, FakeColab(), profiles, run_background=False, run_dispatcher=False)
    client = TestClient(TestServer(app))
    await client.start_server()
    return client, app


def job(db, user, status="queued"):
    return db.create_job(client_prompt_id="prompt-" + user + status, profile_id="tiny",
                         prompt_json={}, submitted_by=user, status=status)


async def test_personal_lists_status_and_pagination(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        own = job(app[DB_KEY], ALICE["X-Test-Identity"])
        foreign = job(app[DB_KEY], BOB["X-Test-Identity"])
        response = await c.get("/_gate/jobs?limit=1", headers=ALICE)
        data = await response.json()
        assert [j["id"] for j in data["jobs"]] == [own["id"]]
        assert data["total"] == data["counts"]["total"] == 1
        assert foreign["id"] not in json.dumps(data)
        status = await (await c.get("/_gate/status", headers=ALICE)).json()
        assert status["counts"]["total"] == 1 and "cu" not in status and "queue" not in status
        assert (await c.get("/", headers=ALICE)).status == 200
        assert (await c.get("/_gate/jobs", headers=OWNER)).status == 200
    finally:
        await c.close()


@pytest.mark.parametrize("method,suffix", [("GET", ""), ("DELETE", ""),
    ("POST", "/retry"), ("POST", "/cancel"), ("POST", "/pin")])
async def test_cannot_read_or_modify_someone_elses_job(tmp_path, monkeypatch, method, suffix):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        foreign = job(app[DB_KEY], BOB["X-Test-Identity"])
        response = await c.request(method, "/_gate/jobs/" + foreign["id"] + suffix, headers=ALICE)
        assert response.status == 404
        assert app[DB_KEY].get_job(foreign["id"])["status"] == "queued"
    finally:
        await c.close()


@pytest.mark.parametrize("path,method", [("/api/history", "GET"), ("/history/test", "GET"),
    ("/view?filename=secret.png", "GET"), ("/ws", "GET"), ("/mcp", "POST"),
    ("/_gate/events", "GET"), ("/api/userdata", "GET"), ("/prompt", "POST"),
    ("/_gate/jobs", "POST"), ("/_gate/stop", "POST"), ("/_gate/fetch", "POST"), ("/_gate/storage/status", "GET")])
async def test_raw_backend_and_admin_routes_are_closed_to_guests(tmp_path, monkeypatch, path, method):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        assert (await c.request(method, path, headers=ALICE)).status == 403
    finally:
        await c.close()


async def test_template_submission_and_limits(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch, USER_ACTIVE_JOBS="1")
    try:
        data = {"template": "image", "prompt": "a flower", "seed": 123}
        response = await c.post("/_gate/workspace/jobs", json=data, headers=ALICE)
        assert response.status == 202
        saved = await response.json()
        assert saved["submitted_by"] == ALICE["X-Test-Identity"]
        assert saved["prompt"]["1"]["inputs"]["text"] == "a flower"
        assert saved["prompt"]["2"]["inputs"]["seed"] == 123
        assert saved["prompt"]["2"]["inputs"]["steps"] == 8
        assert response.headers["Cache-Control"] == "private, no-store"
        assert (await c.post("/_gate/workspace/jobs", json=data, headers=ALICE)).status == 429
        assert (await c.post("/_gate/workspace/jobs", json=data, headers=BOB)).status == 202
    finally:
        await c.close()


async def test_input_validation_and_cross_origin(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        data = {"template": "image", "prompt": "a flower", "seed": 123}
        for extra in ({"prompt": {}}, {"seed": True}, {"seed": -1}, {"prompt": "x" * 4001},
                      {"prompt": ""}, {"submitted_by": "owner@example.test"}, {"graph": {}}):
            assert (await c.post("/_gate/workspace/jobs", json={**data, **extra}, headers=ALICE)).status == 400
        assert (await c.post("/_gate/workspace/jobs", json={**data, "template": "../../other"}, headers=ALICE)).status == 404
        assert (await c.post("/_gate/workspace/jobs", json=data,
                            headers={**ALICE, "Origin": "https://other.example.test"})).status == 403
    finally:
        await c.close()


async def test_assets_and_running_cancellation_are_scoped(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch)
    try:
        db = app[DB_KEY]
        other = job(db, BOB["X-Test-Identity"])
        own = job(db, ALICE["X-Test-Identity"], "running")
        asset = db.add_output_asset("sha", "photo.png", "image/png", 1, "local", "unused")
        db.link_job_asset(other["id"], asset["id"], "output")
        assert not db.user_owns_asset(ALICE["X-Test-Identity"], asset["id"])
        for path in ("assets", "thumbs"):
            assert (await c.get(f"/_gate/archive/{path}/{asset['id']}", headers=ALICE)).status == 404
        assert (await c.post(f"/_gate/jobs/{own['id']}/cancel", headers=ALICE)).status == 409
        assert (await c.delete(f"/_gate/jobs/{own['id']}", headers=ALICE)).status == 409
    finally:
        await c.close()


async def test_daily_budget_is_separate_per_user(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch, USER_DAILY_JOBS="1")
    try:
        job(app[DB_KEY], ALICE["X-Test-Identity"], "completed")
        data = {"template": "image", "prompt": "a flower", "seed": 1}
        assert (await c.post("/_gate/workspace/jobs", json=data, headers=ALICE)).status == 429
        assert (await c.post("/_gate/workspace/jobs", json=data, headers=BOB)).status == 202
    finally:
        await c.close()


async def test_simultaneous_requests_cannot_exceed_personal_limit(tmp_path, monkeypatch):
    c, app = await setup(tmp_path, monkeypatch, USER_ACTIVE_JOBS="1")
    try:
        data = {"template": "image", "prompt": "a flower", "seed": 1}
        responses = await asyncio.gather(*[
            c.post("/_gate/workspace/jobs", json=data, headers=ALICE) for _ in range(5)
        ])
        assert sorted(r.status for r in responses) == [202, 429, 429, 429, 429]
        assert app[DB_KEY].user_counts(ALICE["X-Test-Identity"])["total"] == 1
    finally:
        await c.close()


async def test_asset_download_and_thumbnail_are_private(tmp_path, monkeypatch):
    from gate.app import JOBS
    c, app = await setup(tmp_path, monkeypatch)
    try:
        db = app[DB_KEY]
        own = job(db, ALICE["X-Test-Identity"], "completed")
        data = b"example image bytes"
        path = tmp_path / "archive" / "result.png"
        path.write_bytes(data)
        asset = db.add_output_asset("sha", "result.png", "image/png", len(data), "local", "result.png",
                                    thumb_relpath="thumb.png")
        db.link_job_asset(own["id"], asset["id"], "output")
        thumbs = app[JOBS].thumbs_dir
        thumbs.mkdir(exist_ok=True, parents=True)
        (thumbs / "thumb.png").write_bytes(data)
        for endpoint in ("assets", "thumbs"):
            response = await c.get(f"/_gate/archive/{endpoint}/{asset['id']}", headers=ALICE)
            assert response.status == 200
            assert await response.read() == data
            assert response.headers["Cache-Control"] == "private, no-store"
            assert (await c.get(f"/_gate/archive/{endpoint}/{asset['id']}", headers=BOB)).status == 404
    finally:
        await c.close()


async def test_two_users_share_serial_execution_but_not_results(tmp_path, monkeypatch):
    from gate.app import JOBS, SESSION
    from gate.state import State
    from tests.test_durable_queue import FakeComfyBackend
    async with FakeComfyBackend() as backend:
        c, app = await setup(tmp_path, monkeypatch, COLAB_TUNNEL_HOST=backend.base_url)
        app[SESSION].machine.state = State.READY
        app[SESSION].machine.profile = "tiny"
        app[JOBS].poll_interval_s = 0.03
        dispatcher = asyncio.create_task(app[JOBS].run())
        try:
            created = []
            for identity, prompt in ((ALICE, "alice flower"), (BOB, "bob mountain")):
                r = await c.post("/_gate/workspace/jobs", json={"template": "image", "prompt": prompt, "seed": 42}, headers=identity)
                assert r.status == 202
                created.append(await r.json())
            deadline = asyncio.get_running_loop().time() + 15
            while asyncio.get_running_loop().time() < deadline:
                states = [app[DB_KEY].get_job(j["id"]) for j in created]
                if all(j["status"] == "completed" for j in states):
                    break
                await asyncio.sleep(0.05)
            assert all(j["status"] == "completed" for j in states)
            assert backend.max_concurrent_prompts == 1
            for identity, own, foreign in ((ALICE, states[0], states[1]), (BOB, states[1], states[0])):
                jobs = await (await c.get("/_gate/jobs", headers=identity)).json()
                assert [j["id"] for j in jobs["jobs"]] == [own["id"]]
                asset_id = own["outputs"][0]["id"]
                response = await c.get(f"/_gate/archive/assets/{asset_id}", headers=identity)
                assert response.status == 200
                assert await response.read() == backend.default_output_bytes
                assert (await c.get(f"/_gate/archive/assets/{foreign['outputs'][0]['id']}", headers=identity)).status == 404
        finally:
            app[JOBS].stop()
            dispatcher.cancel()
            try:
                await dispatcher
            except asyncio.CancelledError:
                pass
            await c.close()
