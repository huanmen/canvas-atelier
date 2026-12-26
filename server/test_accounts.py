"""登录、退出、改密码，以及从影策搬账号。走真实的请求处理，不连外网。"""
import io
import json
import os
import re
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

import bcrypt

import test_backend  # 由它先设好临时目录
from test_backend import ROOT, server
import accounts
from db import StudioDB

OLD = bcrypt.hashpw("影策的密码1".encode(), bcrypt.gensalt(10, prefix=b"2a")).decode()


class Wire:
    def __init__(self, raw):
        self.reader, self.writer = io.BytesIO(raw), io.BytesIO()

    def makefile(self, *_a, **_k): return self.reader
    def sendall(self, data): self.writer.write(data)
    def gettimeout(self): return None
    def settimeout(self, _): pass


class AccountTests(unittest.TestCase):
    tearDownClass = test_backend.IMPORT_DATA.cleanup

    def setUp(self):
        tmp = tempfile.TemporaryDirectory(prefix="studio-test-", dir=ROOT)
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        server.DB = StudioDB(self.dir / "studio.db")
        server.SECRETS = {}
        accounts._tries.clear()
        self.book = server.accounts()

    def fill(self):
        self.book.bring_in([
            {"id": "a" * 32, "username": "boss", "name": "老板", "role": "admin", "status": "active", "password_hash": OLD, "last_login_at": 5},
            {"id": "b" * 32, "username": "Amy", "name": "艾米", "role": "user", "status": "active", "password_hash": OLD},
            {"id": "c" * 32, "username": "gone", "name": "走了", "role": "user", "status": "disabled", "password_hash": OLD}])

    def call(self, method, path, data=None, cookie="", ip="1.1.1.1", **extra):
        body = json.dumps(data).encode() if data is not None else b""
        headers = {"Host": "localhost", "Cookie": cookie, "X-Forwarded-For": f"9.9.9.9, {ip}", "X-Forwarded-Proto": "https", "Content-Length": len(body), "Connection": "close", **extra}
        wire = Wire((f"{method} /_studio/{path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n").encode() + body)
        server.StudioHandler(wire, ("127.0.0.1", 1), None)
        head, _, raw = wire.writer.getvalue().partition(b"\r\n\r\n")
        found = re.search(r"Set-Cookie: (.+)", head.decode())
        return int(head.split()[1]), json.loads(raw), found.group(1).strip() if found else None

    def login(self, name="Amy", password="影策的密码1", **kw):
        return self.call("POST", "auth/login", {"username": name, "password": password}, **kw)

    def signed(self, name="Amy", password="影策的密码1"):
        status, body, cookie = self.login(name, password)
        self.assertEqual(status, 200, body)
        return cookie.split(";")[0]

    def test_old_password_still_works_and_cookie_is_locked_down(self):
        self.fill()
        status, body, cookie = self.login("amy")
        self.assertEqual((status, body["user"]), (200, {"id": "b" * 32, "username": "Amy", "displayName": "艾米", "role": "friend", "isAdmin": False}))
        for part in ("HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=2592000"):
            self.assertIn(part, cookie)
        token = accounts.token_in(cookie)
        self.assertNotIn(token, json.dumps(body))
        self.assertNotIn(token.encode(), b"".join(p.read_bytes() for p in self.dir.glob("studio.db*")))
        self.assertEqual(self.call("GET", "me", cookie=f"x=1; studio_session={token}; y=2")[1]["user"]["username"], "Amy")
        self.assertEqual(self.call("GET", "auth/session", cookie=f"studio_session={token}")[1]["user"]["displayName"], "艾米")
        self.assertLess(abs(self.book.get("b" * 32)["last_login_at"] / 1000 - time.time()), 5)

    def test_wrong_logins_say_the_same_thing(self):
        self.fill()
        answers = [self.login(n, p)[:2] for n, p in (("Amy", "wrong-pass"), ("nobody", "wrong-pass"), ("gone", "wrong-pass"), ("Amy", ""), ("Amy", None), (None, "x"), ("Amy", "a\0b"), ("Amy", "长" * 40))]
        self.assertEqual(answers, [(401, {"error": {"code": "wrong_password", "message": "用户名或密码不对"}})] * 8)
        self.assertEqual(self.login("gone")[1]["error"]["code"], "account_disabled")
        for cookie in ("", "studio_session=", "studio_session=" + "x" * 43, "open_ai_canvas_session=abc", "xstudio_session=" + "x" * 43):
            self.assertEqual(self.call("GET", "me", cookie=cookie)[0], 401)
            self.assertEqual(self.call("GET", "auth/session", cookie=cookie)[:2], (200, {"user": None}))
        self.assertEqual(self.call("POST", "auth/login", {}, Origin="https://evil.example")[0], 403)
        self.assertEqual(self.call("GET", "auth/nothing")[0], 404)

    def test_guessing_is_slowed_down_per_visitor(self):
        self.fill()
        self.assertEqual([self.login(password="nope-nope")[0] for _ in range(11)], [401] * 10 + [429])
        self.assertEqual(self.login()[0], 429)  # 密码对了也要等
        self.assertIn("分钟后再试", self.login()[1]["error"]["message"])
        self.assertEqual(self.login(ip="2.2.2.2")[0], 200)  # 别人猜密码，不会把本人锁在外面
        with patch("accounts.time.time", return_value=time.time() + accounts.TRY_WINDOW + 1):
            self.assertEqual(self.login()[0], 200)

    def test_guessing_many_names_or_all_at_once_is_also_limited(self):
        self.fill()
        self.assertEqual([self.login(f"name{i}", "nope-nope")[0] for i in range(41)].count(429), 1)
        accounts._tries.clear()
        with ThreadPoolExecutor(20) as pool:
            codes = list(pool.map(lambda _: self.login(password="nope-nope")[0], range(20)))
        self.assertEqual((codes.count(401), codes.count(429)), (10, 10))

    def test_right_password_does_not_use_up_tries(self):
        self.fill()
        self.assertEqual([self.login()[0] for _ in range(12)], [200] * 12)
        self.assertEqual(accounts._tries, {})

    def test_logout_only_this_device(self):
        self.fill()
        one, two = self.signed(), self.signed()
        status, _, cookie = self.call("POST", "auth/logout", {}, cookie=one)
        self.assertEqual((status, cookie.split(";")[0], "Max-Age=0" in cookie), (200, "studio_session=", True))
        self.assertEqual([self.call("GET", "me", cookie=c)[0] for c in (one, two)], [401, 200])
        self.assertEqual(self.call("POST", "auth/logout", {}, cookie=one)[0], 200)

    def test_change_password(self):
        self.fill()
        one, two, boss = self.signed(), self.signed(), self.signed("boss")
        change = lambda now, new, cookie=one: self.call("POST", "auth/password", {"currentPassword": now, "newPassword": new}, cookie=cookie)
        self.assertEqual(change("不对的密码", "brand-new-pass")[1]["error"]["message"], "当前密码不正确")
        self.assertEqual([change("影策的密码1", bad)[0] for bad in ("short", "长" * 25, None, "nul\0nul-nul")], [400] * 4)
        self.assertEqual(change("影策的密码1", "brand-new-pass", "")[0], 401)
        self.assertEqual(self.call("GET", "me", cookie=one)[0], 200)
        self.assertEqual(change("影策的密码1", "brand-new-pass")[0], 200)
        self.assertEqual([self.call("GET", "me", cookie=c)[0] for c in (one, two, boss)], [401, 401, 200])
        self.assertEqual([self.login(password=p)[0] for p in ("影策的密码1", "brand-new-pass")], [401, 200])

    def test_admin_actions_end_logins_at_once(self):
        self.fill()
        boss = self.signed("boss")
        for body in ({"password": "admin-gave-this"}, {"status": "disabled"}):
            cookie = self.signed("Amy", "影策的密码1" if "password" in body else "admin-gave-this")
            self.assertEqual(self.call("PUT", f"admin/members/{'b' * 32}", body, cookie=boss)[0], 200)
            self.assertEqual(self.call("GET", "me", cookie=cookie)[0], 401)
        self.assertEqual(self.login("Amy", "admin-gave-this")[1]["error"]["code"], "account_disabled")
        self.call("PUT", f"admin/members/{'b' * 32}", {"status": "active"}, cookie=boss)
        self.assertEqual(self.login("Amy", "admin-gave-this")[0], 200)

    def test_login_expires_and_renews_after_half(self):
        self.fill()
        cookie, now = self.signed(), time.time()
        at = lambda days: patch("accounts.time.time", return_value=now + days * 86400)
        self.assertIsNone(self.call("GET", "auth/session", cookie=cookie)[2])
        with at(16):
            self.assertIn("Max-Age=2592000", self.call("GET", "auth/session", cookie=cookie)[2])
        with at(45):
            self.assertEqual(self.call("GET", "me", cookie=cookie)[0], 200)
        with at(47):
            self.assertEqual(self.call("GET", "me", cookie=cookie)[0], 401)
            self.assertIsNone(self.call("GET", "auth/session", cookie=cookie)[1]["user"])

    def test_disabled_while_password_is_being_checked(self):
        self.fill()
        real = accounts._matches

        def slow(*args):
            ok = real(*args)
            self.book.update("b" * 32, status="disabled")
            return ok
        with patch("accounts._matches", side_effect=slow):
            self.assertEqual(self.login()[0], 401)
        self.assertEqual(self.book._all("SELECT COUNT(*) AS n FROM logins")[0]["n"], 0)

    def test_admin_reset_wins_over_a_change_already_under_way(self):
        self.fill()
        cookie, real = self.signed(), accounts._matches

        def slow(*args):
            ok = real(*args)
            self.book.update("b" * 32, password="admin-reset-it")
            return ok
        with patch("accounts._matches", side_effect=slow):
            self.assertEqual(self.call("POST", "auth/password", {"currentPassword": "影策的密码1", "newPassword": "thief-chose-it"}, cookie=cookie)[0], 409)
        self.assertEqual([self.login(password=p)[0] for p in ("thief-chose-it", "admin-reset-it")], [401, 200])

    def test_unfinished_request_does_not_hold_the_server(self):
        self.fill()
        http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.StudioHandler)
        threading.Thread(target=http.serve_forever, args=(0.01,), daemon=True).start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        real = server.StudioHandler._read_within
        for path, body in (("auth/login", b'{"us'), ("sessions", b"{")):  # 一个读内容，一个没登录直接丢掉
            with patch.object(server.StudioHandler, "_read_within", lambda self, size, seconds: real(self, size, 0.6)), socket.create_connection(http.server_address, timeout=8) as s:
                s.sendall(f"POST /_studio/{path} HTTP/1.1\r\nHost: localhost\r\nContent-Length: 200\r\n\r\n".encode() + body)
                began, reply = time.monotonic(), b""
                s.settimeout(0.2)
                while time.monotonic() - began < 5:  # 每 0.2 秒挤一个字节
                    try:
                        part = s.recv(4096)
                        if not part:
                            break
                        reply += part
                    except TimeoutError:
                        s.sendall(b"x")
                    except OSError:
                        break
                self.assertLess(time.monotonic() - began, 3, path)
                self.assertIn(reply.split()[1], (b"408", b"401"))

    def test_moving_in_is_all_or_nothing(self):
        good = {"id": "a", "username": "boss", "name": "老板", "role": "admin", "status": "active", "password_hash": OLD}
        for rows in ([], [{**good, "role": "user"}], [good, {**good, "id": "b", "username": "x", "password_hash": "plain"}], [good, {**good, "id": "b/c", "username": "x"}]):
            with self.assertRaises(ValueError):
                self.book.bring_in(rows)
        with self.assertRaises(Exception):
            self.book.bring_in([good, {**good, "id": "b", "username": "BOSS"}])  # 大小写不同也算重名
        self.assertEqual(self.book.all(), [])
        self.assertEqual(self.login("boss")[1]["error"]["code"], "no_accounts")
        self.fill()
        with self.assertRaises(ValueError):
            self.book.bring_in([good])
        self.assertEqual(len(self.book.all()), 3)

    def test_command_line(self):
        env = {**os.environ, "STUDIO_ADAPTER_DATA": str(self.dir), "PYTHONUTF8": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        run = lambda *args, text="": subprocess.run([sys.executable, str(ROOT / "accounts.py"), *args], input=text, capture_output=True, text=True, encoding="utf-8", env=env, timeout=30)
        self.assertEqual(run().returncode, 2)
        self.assertEqual(run("admin", "boss", text="short\n").returncode, 1)
        made = run("admin", "boss", text="first-password\n")
        self.assertEqual((made.returncode, "first-password" in made.stdout + made.stderr), (0, False), made.stderr)
        cookie = self.signed("boss", "first-password")
        self.assertEqual(run("admin", "boss", text="forgot-so-reset\n").returncode, 0)
        self.assertEqual(self.call("GET", "me", cookie=cookie)[0], 401)
        self.assertTrue(self.call("GET", "me", cookie=self.signed("boss", "forgot-so-reset"))[1]["user"]["isAdmin"])
        self.assertEqual(run("import", text="[]").returncode, 1)


if __name__ == "__main__":
    unittest.main()
