"""接外部接口时的报错和兼容。不联网。"""
import io
import json
import unittest
import urllib.error
from unittest.mock import patch

import ai_client
from test_backend import HTTPTests
import server

BASE = "https://api.example.com/v1"


class Probe(unittest.TestCase):
    def fail(self, error):
        with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._external_open", side_effect=error):
            with self.assertRaises(ai_client.UpstreamError) as got:
                ai_client.fetch_models(BASE, "fixture-secret")
        self.assertNotIn("fixture-secret", str(got.exception))
        return str(got.exception)

    def test_reasons(self):
        http = lambda code: urllib.error.HTTPError(BASE, code, "fixture-secret", {}, io.BytesIO(b"fixture-secret"))
        self.assertIn("API Key 不对", self.fail(http(401)))
        self.assertIn("/v1 结尾", self.fail(http(404)))
        self.assertIn("自己出错", self.fail(http(502)))
        self.assertIn("20 秒没有回应", self.fail(TimeoutError()))
        self.assertIn("20 秒没有回应", self.fail(urllib.error.URLError(TimeoutError())))
        self.assertIn("连不上", self.fail(urllib.error.URLError(OSError("fixture-secret"))))

    def test_not_an_api(self):
        with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._external_open", return_value=io.BytesIO(b"<html>")):
            with self.assertRaisesRegex(ai_client.UpstreamError, "不是模型接口"):
                ai_client.fetch_models(BASE, "k")
        with self.assertRaisesRegex(ai_client.UpstreamError, "不允许访问"):
            ai_client.fetch_models("http://127.0.0.1/v1", "k")

    def test_full_request_address_is_trimmed(self):
        with patch("ai_client.socket.getaddrinfo", return_value=[]):
            for tail in ("", "/", "/chat/completions", "/chat/completions/", "/responses", "/models", "/images/generations", "/images/edits"):
                self.assertEqual(ai_client.normalize_base_url(BASE + tail), BASE)
            self.assertEqual(ai_client.normalize_base_url("https://api.example.com"), BASE)
            self.assertEqual(ai_client.normalize_base_url("https://api.example.com/models/v1"), "https://api.example.com/models/v1")

    def setUp(self):
        for memory in (ai_client._efforts, ai_client._works_with, ai_client._responses_ok):
            memory.clear()
            self.addCleanup(memory.clear)

    def talk(self, reply, protocol, times=2):
        sent = []

        def post(url, key, payload, **_):
            effort = payload.get("reasoning_effort") or (payload.get("reasoning") or {}).get("effort")
            sent.append((url.rsplit("/v1/")[-1], effort))
            return (*reply(url, effort), "")

        with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._post_json", side_effect=post):
            for _ in range(times):
                got = ai_client.call_chat(base_url=BASE, api_key="k", protocol=protocol, model="m", system_prompt="", user_text="猫")
        return sent, got

    def test_effort_is_fitted_and_responses_kept(self):
        """接口只收 none/low/high/max：换成 low 接着走 Responses，不能误判成不支持 Responses。"""
        bad = {"error": {"message": "reasoning_effort must be one of: none, low, high, max (request id: x)"}}
        good = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}
        sent, got = self.talk(lambda url, e: (200, good) if e in ("low", "high") else (400, bad), "openai-responses")
        self.assertEqual(sent, [("responses", "medium"), ("responses", "low"), ("responses", "low")])
        self.assertEqual(got["usedProtocol"], "openai-responses")

    def test_known_responses_survives_a_hiccup_but_not_removal(self):
        good = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}
        chat = {"choices": [{"message": {"content": "好"}}]}
        self.talk(lambda url, e: (200, good), "openai-responses", 1)
        with patch("ai_client.time.sleep"), self.assertRaises(ai_client.UpstreamError):
            self.talk(lambda url, e: (502, {}), "openai-responses", 1)
        self.assertEqual(self.talk(lambda url, e: (200, good), "openai-responses", 1)[1]["usedProtocol"], "openai-responses")
        self.assertEqual(self.talk(lambda url, e: (404, {}) if url.endswith("responses") else (200, chat), "openai-responses", 1)[1]["usedProtocol"], "openai-chat")

    def test_effort_not_supported_at_all(self):
        sent, _ = self.talk(lambda url, e: (400, {"error": {"message": "bad"}}) if e else (200, {"choices": [{"message": {"content": "好"}}]}), "openai-chat")
        self.assertEqual(sent, [("chat/completions", "medium"), ("chat/completions", None), ("chat/completions", None)])

    def test_supported_values_wording(self):
        ai_client._learn_effort(("u", "m"), {"error": {"message": "Unsupported value: 'medium' is not supported with this model. Supported values are: 'minimal' and 'xhigh'. reasoning.effort"}}, "medium")
        self.assertEqual(ai_client._efforts.get(("u", "m")), ["minimal", "xhigh"])
        self.assertFalse(ai_client._learn_effort(("u", "n"), {"error": {"message": "bad model"}}, "medium"))

    def test_probe_really_uses_a_tool(self):
        call = {"output": [{"type": "function_call", "call_id": "c", "name": "add_card", "arguments": "{}"}]}
        plain = {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}
        for data, on in ((call, True), (plain, False)):
            with patch("ai_client.socket.getaddrinfo", return_value=[]), patch("ai_client._post_json", return_value=(200, data, "")):
                got = ai_client.probe_tools(BASE, "k", "openai-responses", "m")
            self.assertEqual((got["tools"], got["protocol"]), (on, "openai-responses"))


class Replies(HTTPTests):
    def test_probe_result_reaches_the_page(self):
        with patch("server.fetch_models", return_value=([{"id": "chat"}], 10)), patch("server.probe_tools", return_value={"tools": True, "protocol": "openai-responses", "seconds": 8}) as probe:
            body = self.request("POST", "channels/test", {"baseUrl": BASE, "apiKey": "k", "model": "chat"})[1]
            self.assertTrue(body["ok"] and body["supportsTools"])
            self.assertIn("会调用工具，走 Responses 接口", body["message"])
            self.assertNotIn("supportsTools", self.request("POST", "channels/test", {"baseUrl": BASE, "apiKey": "k"})[1])
            self.assertEqual(probe.call_count, 1)

    def test_tools_are_marked_after_use(self):
        server.DB.upsert_channel("admin", True, {"id": "talk", "scope": "public", "name": "t", "protocol": "openai-responses", "baseUrl": BASE, "apiKey": "k", "models": [{"id": "m", "kind": "chat"}]})
        state = lambda: server.DB.get_channel_for_user("admin", True, "talk")["models"][0]["supportsTools"]
        self.assertFalse(state())
        ask = {"modelKey": "talk::m", "system": "s", "messages": [{"role": "user", "text": "放卡片"}], "tools": []}
        with patch("service.agent_turn", return_value={"text": "", "raw": [], "protocol": "openai-responses", "calls": [{"id": "1", "name": "x", "args": {}}]}):
            self.assertEqual(self.request("POST", "agent", ask)[0], 200)
        self.assertTrue(state())
        with patch("service.agent_turn", side_effect=ai_client.ToolsUnsupported("不会")):
            self.assertEqual(self.request("POST", "agent", ask)[0], 422)
        self.assertTrue(state())  # 一次失败说明不了模型不会用工具，成员也不该改到大家的标记

    def test_reason_reaches_the_page(self):
        with patch("server.fetch_models", side_effect=ai_client.UpstreamError("API Key 不对（401）")):
            status, body = self.request("POST", "channels/fetch-models", {"baseUrl": BASE, "apiKey": "k"})
            self.assertEqual((status, body["error"]["message"]), (400, "API Key 不对（401）"))
            self.assertEqual(self.request("POST", "channels/test", {"baseUrl": BASE, "apiKey": "k"})[1]["message"], "API Key 不对（401）")
        with patch("server.fetch_models", side_effect=RuntimeError("fixture-only")):
            self.assertNotIn("fixture-only", json.dumps(self.request("POST", "channels/fetch-models", {"baseUrl": BASE, "apiKey": "k"})[1]))
        status, body = self.request("POST", "channels", {"name": "x", "baseUrl": "https://a.example.com/v1?key=1", "apiKey": "k"})
        self.assertEqual(status, 400)
        self.assertIn("接口地址不对", body["error"]["message"])


def load_tests(loader, _tests, _pattern):
    only = type("Only", (Replies,), {n: None for n in dir(HTTPTests) if n.startswith("test_")})
    return unittest.TestSuite([loader.loadTestsFromTestCase(Probe), loader.loadTestsFromTestCase(only)])


if __name__ == "__main__":
    unittest.main()
