"""Real token identity, cookie attributes, revocation and tenant isolation."""
import pytest
from aiohttp.test_utils import TestClient, TestServer
from gate.app import build_app
from gate.config import ConfigError, Settings
from gate.db import DB_KEY
from tests.fakes import FakeColab


def test_token_mode_requires_explicit_owner_and_auth():
    with pytest.raises(ConfigError):
        Settings.from_env({"TOKEN_LOGIN": "true"})
    with pytest.raises(ConfigError):
        Settings.from_env({"TOKEN_LOGIN": "true", "AUTH_DISABLED": "true", "OWNER_EMAILS": "owner@example.test"})


async def test_real_login_isolation_and_revocation(tmp_path):
    settings = Settings.from_env({"TOKEN_LOGIN": "true", "ISOLATE_USERS": "true",
        "PUBLIC_HOST": "comfy.example.test", "OWNER_EMAILS": "owner@example.test",
        "STATE_DIR": str(tmp_path), "ARCHIVE_DIR": str(tmp_path / "archive")})
    app = build_app(settings, FakeColab(), {}, run_background=False)
    client = TestClient(TestServer(app))
    await client.start_server()
    try:
        db = app[DB_KEY]
        alice = db.create_direct_token("alice@example.test", "Alice")
        bob = db.create_direct_token("bob@example.test", "Bob")
        origin = {"Origin": "https://comfy.example.test"}
        assert (await client.get("/", headers={"Accept": "text/html"})).status == 200
        assert (await client.get("/_gate/jobs")).status == 401
        assert (await client.post("/auth/login", data={"key": alice["token"]})).status == 403
        assert (await client.post("/auth/login", data={"key": "invalid"}, headers=origin)).status == 401
        response = await client.post("/auth/login", data={"key": alice["token"]}, headers=origin, allow_redirects=False)
        assert response.status == 303
        cookie = response.cookies["agent_token"]
        assert cookie["httponly"] and cookie["secure"] and cookie["samesite"] == "Strict"
        foreign = db.create_job(client_prompt_id="bob", profile_id="test", prompt_json={}, submitted_by=bob["email"])
        headers = {"Cookie": "agent_token=" + alice["token"]}
        status = await (await client.get("/_gate/status", headers=headers)).json()
        assert status["you"] == {"email": alice["email"], "owner": False}
        assert (await client.get("/_gate/jobs/" + foreign["id"], headers=headers)).status == 404
        assert (await client.get("/history", headers=headers)).status == 403
        db.revoke_token(alice["id"], alice["email"])
        assert (await client.get("/_gate/status", headers=headers)).status == 401
        assert (await client.post("/auth/logout", headers=origin, allow_redirects=False)).status == 303
    finally:
        await client.close()
