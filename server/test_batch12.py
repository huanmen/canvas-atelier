"""Codex 审查第 11 批后修的几处。只用本机端口，不联网。"""
import http.server
import socket
import threading
import unittest
import urllib.error
import urllib.request
from unittest.mock import patch

import ai_client
from test_backend import HTTPTests

BASE = "https://api.example.com/v1"
CHAT = {"choices": [{"message": {"content": "好"}}]}
RESP = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}


class PublicOnly(unittest.TestCase):
    def setUp(self):
        self.hits = hits = []

        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                hits.append(self.headers["Host"])
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b"{}")

            def log_message(self, *_):
                pass

        self.httpd = http.server.HTTPServer(("127.0.0.1", 0), H)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def open(self, host):
        with ai_client._external_open(urllib.request.Request(f"http://{host}:{self.port}/v1/models"), timeout=5) as r:
            return r.status

    def test_name_that_turns_private_after_the_check(self):
        """检查时是公网，真正连接时改指内网：必须在连接时拦下。"""
        answers = [[(2, 1, 6, "", ("93.184.216.34", self.port))], [(2, 1, 6, "", ("127.0.0.1", self.port))]]
        with patch("ai_client.socket.getaddrinfo", side_effect=answers):
            ai_client.normalize_base_url(f"http://rebind.example.com:{self.port}")
            with self.assertRaises(urllib.error.URLError):
                self.open("rebind.example.com")
        self.assertEqual(self.hits, [])

    def test_mixed_and_missing_answers(self):
        mixed = [(2, 1, 6, "", ("93.184.216.34", self.port)), (2, 1, 6, "", ("127.0.0.1", self.port))]
        for answer in (mixed, []):
            with patch("ai_client.socket.getaddrinfo", return_value=answer), self.assertRaises(urllib.error.URLError):
                self.open("x.example.com")
        self.assertEqual(self.hits, [])

    def test_allowed_address_still_works_and_ignores_proxy(self):
        here = [(2, 1, 6, "", ("127.0.0.1", self.port))]
        with patch("ai_client._public", return_value=True), patch("ai_client.socket.getaddrinfo", return_value=here), patch.dict("os.environ", {"http_proxy": "http://127.0.0.1:1"}):
            self.assertEqual(self.open("ok.example.com"), 200)
        self.assertEqual(self.hits, [f"ok.example.com:{self.port}"])

    def test_no_ipv6_on_this_machine(self):
        both = [(socket.AF_INET6, 1, 6, "", ("2606:4700:4700::1111", self.port, 0, 0)), (socket.AF_INET, 1, 6, "", ("127.0.0.1", self.port))]
        real = socket.socket

        def make(family, *rest, **more):
            if family == socket.AF_INET6:
                raise OSError("Address family not supported by protocol")
            return real(family, *rest, **more)

        with patch("ai_client._public", return_value=True), patch("ai_client.socket.getaddrinfo", return_value=both), patch("ai_client.socket.socket", side_effect=make):
            self.assertEqual(self.open("both.example.com"), 200)

    def test_addresses(self):
        for a in ("127.0.0.1", "10.0.0.1", "169.254.169.254", "100.100.100.200", "::1", "::ffff:127.0.0.1", "fe80::1%eth0", "0.0.0.0", "224.0.0.1"):
            self.assertFalse(ai_client._public(a), a)
        for a in ("8.8.8.8", "2606:4700:4700::1111"):
            self.assertTrue(ai_client._public(a), a)

    def test_https_keeps_checking_the_certificate_name(self):
        c = ai_client._HTTPS("api.example.com", context=ai_client.SSL_CTX)
        self.assertIs(c._create_connection, ai_client._connect_public)
        self.assertTrue(ai_client.SSL_CTX.check_hostname)


class Learned(unittest.TestCase):
    def setUp(self):
        for memory in (ai_client._efforts, ai_client._works_with, ai_client._responses_ok):
            memory.clear()
            self.addCleanup(memory.clear)

    def talk(self, reply, protocol="openai-responses", key="k"):
        sent = []

        def post(url, api_key, payload, **_):
            effort = payload.get("reasoning_effort") or (payload.get("reasoning") or {}).get("effort")
            sent.append((url.rsplit("/v1/")[-1], effort))
            return (*reply(url, effort), "")

        with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._post_json", side_effect=post):
            ai_client.call_chat(base_url=BASE, api_key=key, protocol=protocol, model="m", system_prompt="", user_text="猫")
        return sent

    def test_someone_choosing_chat_does_not_move_others_off_responses(self):
        ok = lambda url, e: (200, RESP if url.endswith("responses") else CHAT)
        self.talk(ok, "openai-chat")
        self.assertEqual(self.talk(ok), [("responses", "medium")])

    def test_each_key_and_each_way_learns_for_itself(self):
        none = lambda url, e: (400, {"error": {"message": "reasoning effort is not supported"}}) if e else (200, RESP if url.endswith("responses") else CHAT)
        ok = lambda url, e: (200, RESP if url.endswith("responses") else CHAT)
        self.talk(none, key="a")
        self.assertEqual(self.talk(ok, key="a"), [("responses", None)])
        self.assertEqual(self.talk(ok, key="b"), [("responses", "medium")])
        self.assertEqual(self.talk(ok, "openai-chat", key="a"), [("chat/completions", "medium")])

    def test_conclusions_expire(self):
        gone = lambda url, e: (404, {}) if url.endswith("responses") else (200, CHAT)
        self.talk(gone)
        self.assertEqual(self.talk(gone), [("chat/completions", "medium")])
        now = ai_client.time.monotonic()
        with patch("ai_client.time.monotonic", return_value=now + ai_client._Memory.KEEP + 5):
            self.assertEqual(self.talk(gone), [("responses", "medium"), ("chat/completions", "medium")])

    def test_refused_value_repeated_in_the_error_is_not_supported(self):
        bad = {"error": {"message": "reasoning_effort must be one of: none, low, high, max", "param": "reasoning.effort", "value": "medium"}}
        reply = lambda url, e: (200, RESP) if e in ("low", "high") else (400, bad)
        self.assertEqual(self.talk(reply), [("responses", "medium"), ("responses", "low")])
        self.assertEqual(self.talk(reply), [("responses", "low")])

    def probe(self, reply):
        with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._post_json", side_effect=lambda url, key, payload, **_: (*reply(payload), "")):
            return ai_client.probe_tools(BASE, "k", "openai-responses", "m")

    def test_probe_does_not_call_a_missing_model_working(self):
        with self.assertRaisesRegex(ai_client.UpstreamError, "没有这个模型"):
            self.probe(lambda payload: (404, {}))
        with self.assertRaisesRegex(ai_client.UpstreamError, "没有返回内容"):
            self.probe(lambda payload: (200, {"output": []}))

    def test_probe_model_that_only_talks(self):
        got = self.probe(lambda payload: (400, {}) if payload.get("tools") else (200, CHAT))
        self.assertEqual((got["tools"], got["protocol"]), (False, "openai-chat"))


class Marks(HTTPTests):
    def test_missing_model_is_reported_as_failure(self):
        with patch("server.fetch_models", return_value=([{"id": "chat"}], 10)), patch("ai_client._post_json", return_value=(404, {}, "")):
            body = self.request("POST", "channels/test", {"baseUrl": BASE, "apiKey": "k", "model": "gone"})[1]
        self.assertFalse(body["ok"])
        self.assertNotIn("supportsTools", body)
        self.assertIn("gone 没有正常回复", body["message"])


if __name__ == "__main__":
    unittest.main()
