"""账号管理和每日限额。显卡网关是假的，不连外网。"""
import json
import re
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import bcrypt

from test_backend import HTTPTests, IMAGE, server  # 由它先设好临时目录
import members


HASH = bcrypt.hashpw(b"u1-old-pass", bcrypt.gensalt(4)).decode()


class FakeGate:
    def __init__(self):
        self.down, self.calls, self.serial = False, [], 0
        self.tokens = {"admin-token": "boss@example.com", "fixture-only": "u1@old.local"}
        self.daily, self.jobs, self.monthly = {}, {}, 150

    def __call__(self, method, path, token, *, json_body=None, timeout=0, **_):
        self.calls.append((method, path))
        if self.down:
            raise OSError("down")
        if token not in self.tokens:
            return 401, b"{}", ""
        ok = lambda data: (200, json.dumps(data).encode(), "")
        if path == "/api/prompt":
            return ok({"prompt_id": "p"})
        if path == "/_gate/live":
            return ok({"you": {"email": self.tokens[token]}})
        assert token == "admin-token", path
        if path == "/_gate/budget":
            self.monthly = (json_body or {}).get("limit", self.monthly)
            return ok({"used": 12.5, "limit": self.monthly})
        email, what = re.fullmatch(r"/_gate/members/([^/]+)/(token|limit|jobs)", path).groups()
        if what == "limit":
            self.daily[email] = json_body["daily"]
            return ok({})
        if what == "jobs":
            left = self.jobs[email] = max(0, self.jobs.get(email, 0) - 20)
            return ok({"remaining": left})
        self.tokens = {t: e for t, e in self.tokens.items() if e != email}
        if method == "POST":
            self.serial += 1
            self.tokens[f"new-{self.serial}"] = email
            return ok({"token": f"new-{self.serial}"})
        return ok({"revoked": 1})


class MemberTests(HTTPTests):
    def setUp(self):
        super().setUp()
        server.SECRETS = {"comfy_tokens": {"admin": "admin-token", "u1": "fixture-only"}}
        self.accounts, self.gateway = server.accounts(), FakeGate()
        self.accounts.bring_in([{"id": "admin", "username": "admin", "name": "管理员", "role": "admin", "status": "active", "password_hash": HASH, "last_login_at": 1798070400123},
                                {"id": "u1", "username": "u1", "name": "朋友01", "role": "user", "status": "active", "password_hash": HASH}])
        self.comfy.side_effect = self.gateway
        p = patch.object(server, "DATA_DIR", server.ASSETS_DIR.parent)
        p.start()
        self.addCleanup(p.stop)

    def of(self, name):
        return next(a for a in self.accounts.all() if a["username"] == name)

    def opens(self, name, password):
        """能不能用这个密码登录。"""
        try:
            return bool(self.accounts.login(name, password, "test"))
        except server.APIError:
            return False

    def admin(self, method, path, data=None):
        status, body = self.request(method, "admin/" + path, data, user="admin")
        return status, body

    def member(self, name):
        return next((m for m in self.admin("GET", "members")[1]["members"] if m["username"] == name), None)

    def add(self, **extra):
        return self.admin("POST", "members", {"username": "Amy", "name": "小艾", "password": "secret-pass", "gpuDaily": 5, "apiDaily": None, **extra})

    def draw(self, user="u1", source="shared"):
        canvas = {"u1": "own", "u2": "other"}.get(user, "")
        return self.request("POST", "jobs", {"canvasId": canvas, "nodeId": "n1", "styleId": "moss", "source": source, "ratio": "1:1", "prompt": "猫"}, user=user)

    def test_only_admin(self):
        for method, path in (("GET", "members"), ("POST", "members"), ("PUT", "members/u1"), ("DELETE", "members/u1"), ("DELETE", "members/u1/data"), ("PUT", "monthly")):
            self.assertEqual(self.request(method, "admin/" + path, {}, user="u1")[0], 403)
            self.assertEqual(self.request(method, "admin/" + path, {}, user="nobody")[0], 401)
        self.assertEqual(self.of("u1")["status"], "active")
        self.assertEqual(self.request("POST", "admin/members", {}, user="admin", origin="https://evil.example")[0], 403)

    def test_list_has_numbers_only(self):
        self.draw()
        status, body = self.admin("GET", "members")
        self.assertEqual((status, body["monthly"]), (200, {"used": 12.5, "limit": 150}))
        boss, friend = body["members"]
        self.assertEqual((boss["role"], boss["gpuDaily"], boss["apiDaily"], boss["lastLoginAt"]), ("admin", None, None, 1798070400123))
        self.assertEqual(friend, {"id": "u1", "username": "u1", "name": "朋友01", "role": "friend", "status": "active", "lastLoginAt": None,
                                  "gpuDaily": 30, "apiDaily": 10, "gpuToday": 1, "apiToday": 0, "canvases": 1, "images": 0})
        self.gateway.down = True
        status, body = self.admin("GET", "members")
        self.assertEqual((status, body["monthly"], len(body["members"])), (200, None, 2))

    def test_create_member(self):
        status, body = self.add()
        self.assertEqual(status, 200, body)
        self.assertNotIn("secret-pass", json.dumps(body))
        self.assertNotIn("new-1", json.dumps(body))
        self.assertEqual(self.of("Amy")["status"], "active")
        self.assertTrue(self.opens("amy", "secret-pass"))
        self.assertEqual(self.gateway.daily, {"amy@studio.local": 5})
        self.assertEqual(server.comfy_token_for("Amy"), "new-1")
        self.assertEqual({k: self.member("Amy")[k] for k in ("name", "gpuDaily", "apiDaily", "status")}, {"name": "小艾", "gpuDaily": 5, "apiDaily": None, "status": "active"})
        self.assertEqual(self.add(username="amy")[0], 409)
        self.assertEqual(server.comfy_token_for("Amy"), "new-1")  # 重名不能动到原来的人

    def test_bad_input_changes_nothing(self):
        for extra in ({"username": "ab"}, {"username": "中文名"}, {"password": "short"}, {"password": "长" * 25}, {"gpuDaily": -1}, {"gpuDaily": "5"}, {"apiDaily": True}, {"name": "长" * 41}):
            status, body = self.add(**extra)
            self.assertEqual(status, 400, extra)
            self.assertRegex(body["error"]["message"], "[\u4e00-\u9fff]")
        for body in ({"gpuDaily": 1.5}, {"password": "1"}, {"status": "gone"}, {"name": " "}):
            self.assertEqual(self.admin("PUT", "members/u1", body)[0], 400)
        for limit in (0, None, "9", 10001):
            self.assertEqual(self.admin("PUT", "monthly", {"limit": limit})[0], 400)
        self.assertEqual((len(self.accounts.all()), self.gateway.daily, self.gateway.monthly), (2, {}, 150))
        self.assertEqual(self.admin("PUT", "monthly", {"limit": 90})[1]["monthly"]["limit"], 90)

    def test_gate_down_while_creating_can_be_finished_later(self):
        self.gateway.down = True
        status, body = self.add()
        self.assertEqual(status, 502)
        self.assertIn("启用", body["error"]["message"])
        self.assertEqual(self.of("Amy")["status"], "disabled")
        self.gateway.down = False
        self.assertEqual(self.admin("PUT", f"members/{self.of('Amy')['id']}", {"status": "active"})[0], 200)
        self.assertEqual((self.of("Amy")["status"], self.gateway.daily["amy@studio.local"]), ("active", 5))

    def test_disable_and_enable_keep_identity(self):
        self.draw()
        self.assertEqual(self.admin("PUT", "members/u1", {"status": "disabled"})[0], 200)
        self.assertEqual(self.of("u1")["status"], "disabled")
        self.assertIsNone(server.comfy_token_for("u1"))  # 不退回旧配置里的令牌
        self.assertNotIn("fixture-only", self.gateway.tokens)
        self.assertEqual(server.DB.list_jobs("u1")[0]["status"], "cancelled")
        self.assertEqual(self.member("u1")["status"], "disabled")
        self.admin("PUT", "members/u1", {"status": "active"})
        self.assertEqual(self.gateway.tokens[server.comfy_token_for("u1")], "u1@old.local")

    def test_revoke_is_retried_when_gate_was_down(self):
        self.member("u1")
        self.gateway.down = True
        self.assertEqual(self.admin("PUT", "members/u1", {"status": "disabled"})[0], 200)
        self.assertEqual(self.of("u1")["status"], "disabled")
        self.assertIn("fixture-only", self.gateway.tokens)
        self.gateway.down = False
        self.assertEqual(self.member("u1")["status"], "disabled")
        self.assertNotIn("fixture-only", self.gateway.tokens)

    def test_admin_account_is_protected(self):
        for method, path, body in (("PUT", "members/admin", {"status": "disabled"}), ("PUT", "members/admin", {"password": "new-password"}), ("DELETE", "members/admin", None)):
            self.assertEqual(self.admin(method, path, body)[0], 400)
        self.assertEqual(self.of("admin")["status"], "active")
        self.assertEqual(self.admin("PUT", "members/admin", {"name": "老板", "gpuDaily": 50})[0], 200)
        self.assertEqual((self.of("admin")["name"], self.gateway.daily), ("老板", {"boss@example.com": 50}))

    def test_edit_name_password_and_limits(self):
        self.assertEqual(self.admin("PUT", "members/u1", {"name": "老王", "password": "another-pass", "gpuDaily": None, "apiDaily": 0})[0], 200)
        self.assertEqual((self.of("u1")["name"], self.opens("u1", "another-pass"), self.opens("u1", "u1-old-pass")), ("老王", True, False))
        self.assertEqual({k: self.member("u1")[k] for k in ("gpuDaily", "apiDaily")}, {"gpuDaily": None, "apiDaily": 0})
        self.assertEqual(self.gateway.daily, {"u1@old.local": None})
        self.assertEqual(self.admin("PUT", "members/nobody", {"name": "x"})[0], 404)

    def test_members_work_without_a_gate(self):
        server.SECRETS, self.comfy.side_effect = {}, AssertionError("no gate")
        self.assertEqual(self.add()[0], 200)
        amy = f"members/{self.of('Amy')['id']}"
        self.assertEqual((self.of("Amy")["status"], server.comfy_token_for("Amy")), ("active", None))
        for body in ({"gpuDaily": 3}, {"status": "disabled"}, {"status": "active"}):
            self.assertEqual(self.admin("PUT", amy, body)[0], 200)
        self.assertEqual([self.admin("DELETE", amy + tail)[0] for tail in ("", "/data")], [200, 200])
        self.assertIsNone(self.member("Amy"))

    def test_missing_admin_token_does_not_skip_the_gate(self):
        """管理员令牌临时丢了：在网关有过身份的人不能当成“没接网关”。"""
        full, self.gateway.jobs["u1@old.local"] = server.SECRETS, 3
        self.admin("PUT", "members/u1", {"name": "老王", "gpuDaily": 4})
        server.SECRETS = {"comfy_tokens": {"u1": "fixture-only"}}
        self.assertEqual(self.admin("PUT", "members/u1", {"status": "disabled"})[0], 200)
        self.assertEqual(self.admin("PUT", "members/u1", {"status": "active"})[0], 502)
        self.assertEqual(self.of("u1")["status"], "disabled")
        server.SECRETS = full
        self.assertEqual(self.admin("DELETE", "members/u1")[0], 200)
        self.assertNotIn("fixture-only", self.gateway.tokens)
        server.SECRETS = {}
        self.assertEqual(self.admin("DELETE", "members/u1/data")[0], 502)
        self.assertEqual((self.gateway.jobs["u1@old.local"], len(server.DB.list_canvases("u1"))), (3, 1))
        server.SECRETS = full
        self.assertEqual(self.admin("DELETE", "members/u1/data")[0], 200)
        self.assertEqual(self.gateway.jobs["u1@old.local"], 0)

    def test_listing_does_not_revoke_someone_just_enabled(self):
        self.gateway.down = True
        self.admin("PUT", "members/u1", {"status": "disabled"})  # 令牌还没收回
        self.gateway.down = False
        stale = self.accounts.all()
        self.assertEqual(self.admin("PUT", "members/u1", {"status": "active"})[0], 200)
        token = server.comfy_token_for("u1")
        with patch("accounts.Accounts.all", return_value=stale):
            self.assertEqual(self.admin("GET", "members")[0], 200)
        self.assertEqual((server.comfy_token_for("u1"), token in self.gateway.tokens), (token, True))

    def test_delete_keeps_work_until_purged(self):
        (server.ASSETS_DIR / "u1").mkdir()
        status, body = self.request("POST", "assets", {"dataUrl": IMAGE, "filename": "a.png"})
        self.assertEqual(status, 200, body)
        self.draw()
        server.DB.create_session("u1", "会话", [])
        server.DB.upsert_channel("u1", False, {**self.channel, "id": "mine", "scope": "personal"})
        self.assertEqual(self.admin("DELETE", "members/u1/data")[0], 400)  # 没删除账号不能清
        self.assertEqual(self.admin("DELETE", "members/u1")[0], 200)
        gone = self.member("u1")
        self.assertEqual((gone["status"], gone["canvases"], self.of("u1")["status"]), ("deleted", 1, "disabled"))
        self.assertIsNone(server.comfy_token_for("u1"))
        self.gateway.jobs["u1@old.local"] = 45
        self.assertEqual(self.admin("DELETE", "members/u1/data")[0], 200)
        self.assertEqual(self.gateway.jobs["u1@old.local"], 0)
        self.assertIsNone(self.member("u1"))
        with server.DB._conn() as con:
            for table in ("canvases", "assets", "works", "jobs", "sessions"):
                self.assertEqual(con.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id = 'u1'").fetchone()[0], 0, table)
            self.assertEqual([r[0] for r in con.execute("SELECT id FROM channels")], ["public"])
        self.assertEqual([p for p in server.ASSETS_DIR.rglob("*") if p.is_file()], [])
        self.assertEqual(len(server.DB.list_canvases("u2")), 1)  # 别人的不动

    def test_username_is_free_again_after_purge(self):
        self.add()
        self.admin("DELETE", f"members/{self.of('Amy')['id']}")
        status, body = self.add()
        self.assertEqual(status, 409)
        self.assertIn("恢复", body["error"]["message"])
        self.admin("DELETE", f"members/{self.of('Amy')['id']}/data")
        self.assertEqual(self.add(name="新人", password="brand-new-pass", gpuDaily=7)[0], 200)
        self.assertEqual((self.member("Amy")["name"], self.member("Amy")["gpuDaily"], self.opens("Amy", "brand-new-pass")), ("新人", 7, True))
        self.assertEqual(self.gateway.tokens[server.comfy_token_for("Amy")], "amy@studio.local")

    def test_deleted_member_can_be_restored(self):
        self.admin("DELETE", "members/u1")
        self.admin("PUT", "members/u1", {"status": "active"})
        self.assertEqual((self.member("u1")["status"], self.member("u1")["canvases"]), ("active", 1))

    def test_daily_gpu_limit(self):
        self.admin("PUT", "members/u1", {"gpuDaily": 2})
        self.assertEqual([self.draw()[0] for _ in range(3)], [202, 202, 429])
        status, body = self.draw()
        self.assertIn("每天 2 张", body["error"]["message"])
        self.assertEqual(self.request("GET", "quota")[1], {"quota": {"gpu": {"used": 2, "limit": 2}, "api": {"used": 0, "limit": 10}}})
        first, second = server.DB.list_jobs("u1")
        server.DB.update_job("u1", first["id"], status="failed")
        self.assertEqual(self.draw()[0], 202)  # 失败的不算
        with server.DB._conn() as con:
            con.execute("UPDATE jobs SET created_at = ?", (members.day_start_ms() - 1,))
        self.assertEqual(self.draw()[0], 202)  # 昨天的不算
        self.admin("PUT", "members/u1", {"gpuDaily": 0})
        status, body = self.draw()
        self.assertEqual((status, body["error"]["code"]), (403, "quota_closed"))
        self.assertEqual([self.draw("admin")[0] for _ in range(3)], [202] * 3)

    def test_concurrent_requests_do_not_exceed_limit(self):
        self.admin("PUT", "members/u1", {"gpuDaily": 3})

        def slow(*args, **kwargs):
            time.sleep(0.05)
            return self.gateway(*args, **kwargs)
        self.comfy.side_effect = slow
        with ThreadPoolExecutor(8) as pool:
            codes = list(pool.map(lambda _: self.draw()[0], range(8)))
        self.assertEqual((codes.count(202), codes.count(429)), (3, 5))
        self.assertFalse(any(members._pending.values()))

    def test_public_limit_is_separate_and_personal_is_free(self):
        server.DB.upsert_channel("admin", True, {**self.channel, "id": "img", "protocol": "openai-images", "models": [{"id": "image", "kind": "image", "enabled": True}]})
        server.DB.upsert_channel("u1", False, {**self.channel, "id": "mine", "scope": "personal", "protocol": "openai-images", "models": [{"id": "draw", "kind": "image", "enabled": True}]})
        source = server.public_pools(server.DB, "u1")[0]["source"]
        self.admin("PUT", "members/u1", {"gpuDaily": 0, "apiDaily": 1})
        with patch("server._run_external_image_job"):
            self.assertEqual([self.draw(source=source)[0] for _ in range(2)], [202, 429])
            self.assertEqual([self.draw(source="mine::draw")[0] for _ in range(3)], [202] * 3)
        self.assertEqual(self.request("GET", "quota")[1]["quota"]["api"], {"used": 1, "limit": 1})


if __name__ == "__main__":
    unittest.main()
