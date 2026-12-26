"""Offline acceptance tests. Upstreams are stubbed; no GPU or external API is contacted."""
from __future__ import annotations

import base64
from contextlib import closing
import http.client
import io
import json
import os
from pathlib import Path
import sqlite3
import struct
import tempfile
import threading
import unittest
from unittest.mock import patch
import zlib


ROOT = Path(__file__).resolve().parent
IMPORT_DATA = tempfile.TemporaryDirectory(prefix="studio-import-", dir=ROOT)
os.environ["STUDIO_ADAPTER_DATA"] = IMPORT_DATA.name
os.environ["STUDIO_ADAPTER_SECRETS"] = str(Path(IMPORT_DATA.name) / "absent.json")

import ai_client
from db import StudioDB
import server
from service import TOOLS
from workflows import STYLE_META, _denoise_from_weight, build_comfy_prompt
from image_models import public_pools, pool_parameters, rotated_members, resolve_pool


def red_png() -> bytes:
    def chunk(kind, data):
        return struct.pack("!I", len(data)) + kind + data + struct.pack("!I", zlib.crc32(kind + data))
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack("!2I5B", 32, 32, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress((b"\0" + b"\xff\0\0" * 32) * 32)) + chunk(b"IEND", b""))


IMAGE = "data:image/png;base64," + base64.b64encode(red_png()).decode()


def final(answer="完成", responses=True):
    return (200, {"output": [{"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": answer}]}]}, "") if responses else (
        200, {"choices": [{"message": {"role": "assistant", "content": answer}}]}, "")


def tool(name="read_canvas_cards", arguments=None, responses=True):
    arguments = json.dumps(arguments or {"canvasId": "own"})
    return (200, {"output": [{"type": "function_call", "id": "fc_1", "call_id": "call_1", "name": name, "arguments": arguments}]}, "") if responses else (
        200, {"choices": [{"message": {"role": "assistant", "content": None,
              "reasoning_content": "preserve reasoning", "tool_calls": [{"id": "call_1", "type": "function", "function": {"name": name, "arguments": arguments}}]}}]}, "")


class WorkflowTests(unittest.TestCase):
    def test_krea_templates_override_style_without_prefix_or_lora(self):
        for template in server.KREA_TEMPLATES:
            for style in ("ink", "anime-avatar", "moss"):
                graph = build_comfy_prompt(style, "  原始描述  ", template_id=template,
                                           ref_filename="reference.png" if template == server.REFERENCE_TEMPLATE else None)
                self.assertEqual(graph["6"]["inputs"]["text"], "原始描述")
                self.assertIn("krea2", graph["10"]["inputs"]["unet_name"])
                self.assertFalse(any(n["class_type"] == "LoraLoaderModelOnly" for n in graph.values()))
        with self.assertRaises(ValueError):
            build_comfy_prompt("portrait", "描述", template_id=server.REFERENCE_TEMPLATE)

    def test_reference_is_connected_to_sampler_for_every_style_and_weight(self):
        for style in STYLE_META:
            for weight in (0, 0.6, 1):
                with self.subTest(style=style, weight=weight):
                    graph = build_comfy_prompt(style, "换成黑色修女服，背景改成教堂", seed=42,
                                               ref_filename="uploaded-reference.png", ref_weight=weight)
                    sampler = next(n for n in graph.values() if n["class_type"] in ("KSampler", "SamplerCustom"))
                    encoded = graph[sampler["inputs"]["latent_image"][0]]
                    self.assertEqual(encoded["class_type"], "VAEEncode")
                    scaled = graph[encoded["inputs"]["pixels"][0]]
                    self.assertEqual(scaled["class_type"], "ImageScale")
                    loaded = graph[scaled["inputs"]["image"][0]]
                    self.assertEqual(loaded, {"class_type": "LoadImage", "inputs": {"image": "uploaded-reference.png"}})
                    positive = graph[sampler["inputs"]["positive"][0]]
                    self.assertIn("换成黑色修女服，背景改成教堂", positive["inputs"]["text"])
                    schedule = sampler if sampler["class_type"] == "KSampler" else graph[sampler["inputs"]["sigmas"][0]]
                    denoise = schedule["inputs"]["denoise"]
                    self.assertEqual(denoise, _denoise_from_weight(weight))
                    self.assertGreaterEqual(denoise, 0.65)
                    self.assertLess(denoise, 1)

    def test_reference_strength_is_monotonic_with_editing_room_at_100_percent(self):
        values = [_denoise_from_weight(i / 100) for i in range(101)]
        self.assertEqual(values, sorted(values, reverse=True))
        self.assertEqual(values[0], 0.90)
        self.assertEqual(values[60], 0.75)
        self.assertEqual(values[100], 0.65)
        self.assertEqual(_denoise_from_weight(-1), values[0])
        self.assertEqual(_denoise_from_weight(2), values[100])

    def test_without_reference_uses_empty_latent_and_full_denoise(self):
        for style in STYLE_META:
            with self.subTest(style=style):
                graph = build_comfy_prompt(style, "猫", seed=42, ref_weight=1)
                self.assertFalse(any(n["class_type"] == "LoadImage" for n in graph.values()))
                sampler = next(n for n in graph.values() if n["class_type"] in ("KSampler", "SamplerCustom"))
                latent = graph[sampler["inputs"]["latent_image"][0]]
                self.assertIn(latent["class_type"], ("EmptyLatentImage", "EmptyFlux2LatentImage"))
                schedule = sampler if sampler["class_type"] == "KSampler" else graph[sampler["inputs"]["sigmas"][0]]
                self.assertEqual(schedule["inputs"]["denoise"], 1.0)


class JobPersistenceTests(unittest.TestCase):
    def test_existing_database_migration_preserves_jobs_and_unknown_reference_state(self):
        with tempfile.TemporaryDirectory(prefix="studio-test-", dir=ROOT) as tmp:
            path = Path(tmp) / "legacy.db"
            with closing(sqlite3.connect(path)) as con:
                con.execute("""CREATE TABLE jobs (
                    id TEXT PRIMARY KEY, user_id TEXT, canvas_id TEXT, node_id TEXT,
                    style_id TEXT, source TEXT, model_label TEXT, ratio TEXT, prompt TEXT,
                    status TEXT, progress REAL, comfy_job_id TEXT, comfy_prompt_id TEXT,
                    work_id TEXT, image_url TEXT, error_message TEXT, created_at INTEGER, finished_at INTEGER
                )""")
                con.execute("INSERT INTO jobs (id, user_id, prompt, status, created_at) VALUES ('old', 'u1', '旧提示词', 'done', 123)")
                con.commit()
            db = StudioDB(path)
            self.assertEqual(db.get_job("u1", "old")["prompt"], "旧提示词")
            self.assertIsNone(db.get_job("u1", "old")["referenceImageSent"])
            sent = db.create_job("u1", {"referenceImageSent": True})
            absent = db.create_job("u1", {"referenceImageSent": False})
            pending = db.create_job("u1", {})
            reopened = StudioDB(path)
            self.assertIs(reopened.get_job("u1", sent["id"])["referenceImageSent"], True)
            self.assertIs(reopened.get_job("u1", absent["id"])["referenceImageSent"], False)
            self.assertIsNone(reopened.get_job("u1", pending["id"])["referenceImageSent"])
            self.assertIsNone(reopened.update_job("u2", sent["id"], referenceImageSent=False))
            self.assertIs(reopened.get_job("u1", sent["id"])["referenceImageSent"], True)
            reopened.update_job("u1", pending["id"], referenceImageSent=True)
            self.assertIs(StudioDB(path).get_job("u1", pending["id"])["referenceImageSent"], True)
            self.assertEqual(reopened.list_jobs("u2"), [])


class ProtocolTests(unittest.TestCase):
    def setUp(self):
        ai_client._works_with.clear()
        ai_client._responses_ok.clear()
        ai_client._efforts.clear()
        self.norm = patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1")
        self.norm.start()
        self.addCleanup(self.norm.stop)

    def call(self, **kwargs):
        return ai_client.call_chat(base_url="https://example.invalid", api_key="fixture-only", protocol="openai-responses",
                                   model="chat", system_prompt="system", user_text="资料", tools=TOOLS,
                                   tool_executor=lambda name, args: {"cards": [{"id": "n1", "text": "猫"}]}, **kwargs)

    def test_responses_tool_cycle_replays_outputs_and_reasoning(self):
        first = tool()
        first[1]["output"].insert(0, {"type": "reasoning", "id": "r1", "summary": []})
        with patch("ai_client._post_json", side_effect=[first, final("猫")]) as post:
            result = self.call(images=[IMAGE], reasoning_effort="high")
            second = post.call_args_list[1].args[2]
            self.assertEqual(second["input"][-1]["call_id"], "call_1")
            self.assertIn("猫", second["input"][-1]["output"])
            self.assertIn({"type": "reasoning", "id": "r1", "summary": []}, second["input"])
            self.assertEqual(second["reasoning"], {"effort": "high"})
            self.assertEqual(result["toolCalls"], [{"name": "read_canvas_cards", "ok": True}])

    def test_fallback_keeps_images_nodes_history_and_chat_tool_cycle(self):
        with patch("ai_client._post_json", side_effect=[(404, {}, ""), tool(responses=False), final("猫", False)]) as post:
            result = self.call(images=[IMAGE], history=[{"role": "user", "text": "前文", "images": [IMAGE]}])
            self.assertEqual(result["usedProtocol"], "openai-chat")
            body = post.call_args.args[2]
            self.assertEqual(body["messages"][1]["content"][1]["image_url"]["url"], IMAGE)
            self.assertEqual(body["messages"][-3]["content"][1]["image_url"]["url"], IMAGE)
            self.assertEqual(body["messages"][-2]["reasoning_content"], "preserve reasoning")
            self.assertEqual(body["messages"][-1]["tool_call_id"], "call_1")
            self.assertEqual(body["tools"][0]["function"]["name"], "read_canvas_cards")

    def test_reasoning_retry_never_drops_image(self):
        with patch("ai_client._post_json", side_effect=[(404, {}, ""), (400, {}, ""), final("红色", False)]) as post:
            self.assertEqual(self.call(images=[IMAGE])["text"], "红色")
            payload = post.call_args.args[2]
            self.assertNotIn("reasoning_effort", payload)
            self.assertEqual(payload["messages"][-1]["content"][1]["image_url"]["url"], IMAGE)

    def test_image_rejection_fails_instead_of_text_only_retry(self):
        with patch("ai_client._post_json", side_effect=[(404, {}, ""), (400, {}, ""), (400, {}, ""), (400, {}, "")]) as post:
            with self.assertRaises(RuntimeError):
                self.call(images=[IMAGE])
            # 去掉思考强度、去掉工具都试过，图片一直带着
            self.assertEqual(post.call_count, 4)
            self.assertNotIn("tools", post.call_args.args[2])
            for c in post.call_args_list[1:]:
                self.assertEqual(c.args[2]["messages"][-1]["content"][1]["image_url"]["url"], IMAGE)

    def test_unknown_tool_is_returned_as_error(self):
        with patch("ai_client._post_json", side_effect=[tool("read_other_users"), final()]) as post:
            result = self.call()
            self.assertFalse(result["toolCalls"][0]["ok"])
            self.assertIn("tool_not_allowed", post.call_args.args[2]["input"][-1]["output"])

    def test_malformed_arguments_are_returned_to_model(self):
        response = tool()
        response[1]["output"][0]["arguments"] = "{"
        with patch("ai_client._post_json", side_effect=[response, final()]) as post:
            self.call()
            self.assertIn("invalid_arguments", post.call_args.args[2]["input"][-1]["output"])

    def test_tool_round_limit(self):
        with patch("ai_client._post_json", side_effect=[tool(), tool()]):
            with self.assertRaisesRegex(RuntimeError, "轮数"):
                self.call(max_tool_rounds=1)

    def test_no_fallback_after_tool_execution(self):
        with patch("ai_client._post_json", side_effect=[tool(), (404, {}, "")]) as post:
            with self.assertRaises(RuntimeError):
                self.call()
            self.assertEqual(post.call_count, 2)
            self.assertTrue(all(x.args[0].endswith("/responses") for x in post.call_args_list))

    def test_auth_errors_do_not_fallback_or_echo_upstream(self):
        with patch("ai_client._post_json", return_value=(401, {"error": {"message": "fixture-only"}}, "fixture-only")) as post:
            with self.assertRaises(RuntimeError) as ctx:
                self.call()
            self.assertNotIn("fixture-only", str(ctx.exception))
            self.assertEqual(post.call_count, 1)

    def test_parallel_tool_calls_have_a_total_budget(self):
        response = tool()
        response[1]["output"] *= 9
        with patch("ai_client._post_json", return_value=response):
            with self.assertRaisesRegex(RuntimeError, "次数"):
                self.call()

    def test_empty_output_is_failure(self):
        with patch("ai_client._post_json", return_value=(200, {"output": []}, "")):
            with self.assertRaises(RuntimeError):
                self.call()


class HTTPTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.log.disabled = True
        cls.http = None
        if os.environ.get("STUDIO_TEST_NETWORK") == "1":
            cls.http = server.ThreadingHTTPServer(("127.0.0.1", 0), server.StudioHandler)
            cls.thread = threading.Thread(target=cls.http.serve_forever, daemon=True)
            cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        if cls.http:
            cls.http.shutdown()
            cls.http.server_close()
            cls.thread.join()
        IMPORT_DATA.cleanup()

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="studio-test-", dir=ROOT)
        self.addCleanup(self.tmp.cleanup)
        server.DB = StudioDB(Path(self.tmp.name) / "test.db")
        server.ASSETS_DIR = Path(self.tmp.name) / "assets"
        server.WORKS_DIR = Path(self.tmp.name) / "works"
        server.ASSETS_DIR.mkdir()
        server.WORKS_DIR.mkdir()
        server.SECRETS = {"comfy_tokens": {"u1": "fixture-only"}}
        self.auth = patch("server.verify_yingce_session", side_effect=lambda cookie:
                          {"id": cookie, "username": cookie, "role": "admin" if cookie == "admin" else "friend",
                           "isAdmin": cookie == "admin"} if cookie in ("u1", "u2", "admin") else None)
        self.auth.start()
        self.addCleanup(self.auth.stop)
        ai_client._works_with.clear()
        ai_client._responses_ok.clear()
        ai_client._efforts.clear()
        self.norm = patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1")
        self.norm.start()
        self.addCleanup(self.norm.stop)
        self.upstream = patch("ai_client._post_json", side_effect=AssertionError("unexpected upstream request"))
        self.post = self.upstream.start()
        self.addCleanup(self.upstream.stop)
        self.gate = patch("server.comfy_request", side_effect=AssertionError("unexpected GPU request"))
        self.comfy = self.gate.start()
        self.addCleanup(self.gate.stop)
        self.channel = {"id": "public", "scope": "public", "name": "公益", "protocol": "openai-responses",
                        "baseUrl": "https://example.invalid", "apiKey": "fixture-only", "models": [
                            {"id": "chat", "kind": "chat", "enabled": True},
                            {"id": "disabled", "kind": "chat", "enabled": False},
                            {"id": "image", "kind": "image", "enabled": True},
                            {"id": "image-off", "kind": "image", "enabled": False}]}
        server.DB.upsert_channel("admin", True, self.channel)
        server.DB.upsert_canvas("u1", {"id": "own", "nodes": [{"id": "n1", "text": "猫"}]})
        server.DB.upsert_canvas("u2", {"id": "other", "nodes": [{"id": "private", "text": "别人的内容"}]})

    def request(self, method, path, data=None, user="u1", origin=None):
        headers = {"Cookie": user, "Content-Type": "application/json", "Connection": "close"}
        if origin:
            headers["Origin"] = origin
        body = json.dumps(data, ensure_ascii=False).encode() if data is not None else b""
        conn = None
        if self.http:
            conn = http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)
            conn.request(method, "/_studio/" + path, body, headers)
            response = conn.getresponse()
        else:
            # Exercise BaseHTTPRequestHandler parsing, headers, routing and serialization
            # through a memory transport when socket connections are unavailable.
            class MemorySocket:
                def __init__(self, wire):
                    self.reader, self.writer = io.BytesIO(wire), io.BytesIO()
                def makefile(self, *args, **kwargs):
                    return self.reader
                def sendall(self, data):
                    self.writer.write(data)
                def gettimeout(self):
                    return None
                def settimeout(self, value):
                    pass
            headers["Content-Length"] = str(len(body))
            wire = (f"{method} /_studio/{path} HTTP/1.1\r\nHost: localhost\r\n" + "".join(f"{k}: {v}\r\n" for k, v in headers.items()) + "\r\n").encode() + body
            sock = MemorySocket(wire)
            server.StudioHandler(sock, ("127.0.0.1", 1), None)
            response = http.client.HTTPResponse(MemorySocket(sock.writer.getvalue()))
            response.begin()
        raw = response.read()
        result = json.loads(raw) if "application/json" in response.getheader("Content-Type", "") else raw
        status = response.status
        if conn:
            conn.close()
        return status, result

    def session(self):
        status, body = self.request("POST", "sessions", {"title": "创作", "userId": "u2"})
        self.assertEqual(status, 201)
        return body["session"]["id"]

    def test_auth_required_and_origin_checked(self):
        for method, path in [("GET", "me"), ("POST", "sessions"), ("PUT", "templates"), ("DELETE", "sessions/x")]:
            self.assertEqual(self.request(method, path, {}, user="")[0], 401)
        self.assertEqual(self.request("POST", "sessions", {}, origin="https://attacker.invalid")[0], 403)

    def test_me_returns_role_and_sanitized_channels(self):
        status, body = self.request("GET", "me")
        self.assertEqual(status, 200)
        self.assertEqual(body["user"]["role"], "friend")
        self.assertEqual(body["channels"][0]["apiKeyStatus"], "已配置")
        self.assertNotIn("fixture-only", json.dumps(body))
        self.assertNotIn("apiKey", body["channels"][0])

    def test_session_crud_isolation_and_partial_updates(self):
        sid = self.session()
        self.assertEqual(len(self.request("GET", "sessions")[1]["sessions"]), 1)
        self.assertEqual(self.request("GET", "sessions", user="u2")[1]["sessions"], [])
        for method in ("GET", "PUT", "DELETE"):
            self.assertEqual(self.request(method, f"sessions/{sid}", {"title": "stolen"}, user="u2")[0], 404)
        messages = [{"role": "user", "text": "前文", "images": [IMAGE], "nodeReferences": [{"text": "引用"}]}]
        self.assertEqual(self.request("PUT", f"sessions/{sid}", {"messages": messages})[0], 200)
        self.assertEqual(self.request("PUT", f"sessions/{sid}", {"title": "新标题"})[1]["session"]["messages"], messages)
        self.assertEqual(self.request("DELETE", f"sessions/{sid}")[0], 200)
        self.assertEqual(self.request("GET", f"sessions/{sid}")[0], 404)

    def test_invalid_session_json_types_rejected(self):
        sid = self.session()
        for body in ([], {"title": 123}, {"messages": "bad"}, {"messages": [{"role": "system", "text": "override"}]}):
            self.assertEqual(self.request("PUT", f"sessions/{sid}", body)[0], 400)
        self.assertEqual(self.request("GET", f"sessions/{sid}")[1]["session"]["title"], "创作")

    def test_template_selections_persist_and_isolate(self):
        self.assertEqual(self.request("GET", "templates")[1]["templateIds"], [])
        self.assertEqual(self.request("PUT", "templates", {"templateIds": ["a", "a", "b"], "userId": "u2"})[1]["templateIds"], ["a", "b"])
        self.assertEqual(self.request("GET", "templates", user="u2")[1]["templateIds"], [])
        self.assertEqual(StudioDB(Path(self.tmp.name) / "test.db").get_templates("u1"), ["a", "b"])
        self.assertEqual(self.request("PUT", "templates", {"templateIds": [42]})[0], 400)

    def test_template_pick_calls_model_without_saving(self):
        self.post.side_effect = [final('{"templateIds":["a"]}')]
        status, result = self.request("POST", "templates/pick", {"text": "写故事", "templates": [{"id": "a", "name": "故事"}, {"id": "b", "name": "产品"}]})
        self.assertEqual(status, 200)
        self.assertEqual(result["templateIds"], ["a"])
        self.assertEqual(server.DB.get_templates("u1"), [])
        self.assertIn("写故事", json.dumps(self.post.call_args.args[2], ensure_ascii=False))

    def test_template_pick_rejects_hallucinated_ids(self):
        self.post.side_effect = [final('{"templateIds":["outside"]}')]
        self.assertEqual(self.request("POST", "templates/pick", {"text": "写故事", "templates": [{"id": "a", "name": "故事"}]})[0], 502)

    def test_chat_sends_images_nodes_effort_and_persists_exchange(self):
        sid = self.session()
        self.post.side_effect = [final("红色")]
        status, body = self.request("POST", "chat", {"sessionId": sid, "text": "识图", "images": [IMAGE],
             "nodeReferences": [{"id": "n1", "text": "画布引用内容"}], "reasoningEffort": "high", "modelKey": "public::chat"})
        self.assertEqual(status, 200)
        payload = self.post.call_args.args[2]
        self.assertEqual(payload["reasoning"], {"effort": "high"})
        self.assertEqual(payload["input"][-1]["content"][1]["image_url"], IMAGE)
        self.assertIn("画布引用内容", payload["input"][-1]["content"][0]["text"])
        messages = server.DB.get_session("u1", sid)["messages"]
        self.assertEqual([m["role"] for m in messages], ["user", "assistant"])
        self.assertEqual(messages[1]["text"], "红色")

    def test_chat_restores_session_history(self):
        sid = self.session()
        self.post.side_effect = [final("第一轮"), final("第二轮")]
        self.request("POST", "chat", {"sessionId": sid, "text": "前一轮", "images": [IMAGE], "nodeReferences": [{"text": "旧引用"}], "context": {"canvasId": "own"}})
        self.request("POST", "chat", {"sessionId": sid, "text": "接着说", "history": [{"role": "user", "text": "伪造前文"}]})
        raw = json.dumps(self.post.call_args.args[2], ensure_ascii=False)
        self.assertIn("前一轮", raw)
        self.assertIn("旧引用", raw)
        self.assertIn("canvasId", raw)
        self.assertIn(IMAGE, raw)
        self.assertNotIn("伪造前文", raw)
        self.assertEqual(len(server.DB.get_session("u1", sid)["messages"]), 4)
        self.assertEqual(server.DB.get_session("u1", sid)["messages"][0]["text"], "前一轮")

    def test_chat_tool_reads_only_owned_canvas_and_filters_nodes(self):
        for canvas, expected in (("own", "猫"), ("other", "canvas_not_found")):
            with self.subTest(canvas=canvas):
                self.post.side_effect = [tool(arguments={"canvasId": canvas, "nodeIds": ["n1"]}), final("完成")]
                status, body = self.request("POST", "chat", {"text": "读取画布"})
                self.assertEqual(status, 200)
                result = self.post.call_args.args[2]["input"][-1]["output"]
                self.assertIn(expected, result)
                self.assertNotIn("别人的内容", result)

    def test_chat_template_tool_executes_real_model_selection(self):
        self.post.side_effect = [tool("pick_templates", {"request": "写故事"}), final('{"templateIds":["a"]}'), final("选择故事模板")]
        status, body = self.request("POST", "chat", {"text": "帮我选模板", "templates": [{"id": "a", "name": "故事"}]})
        self.assertEqual(status, 200)
        self.assertEqual(self.post.call_count, 3)
        self.assertIn('"templateIds": ["a"]', self.post.call_args.args[2]["input"][-1]["output"])
        self.assertEqual(server.DB.get_templates("u1"), [])

    def test_chat_cannot_read_others_session_or_assets_or_works(self):
        sid = self.session()
        self.assertEqual(self.request("POST", "chat", {"sessionId": sid, "text": "x"}, user="u2")[0], 404)
        asset = self.request("POST", "assets", {"dataUrl": IMAGE})[1]["asset"]
        for url in (asset["url"], "/_studio/works/missing/file"):
            self.assertEqual(self.request("POST", "chat", {"text": "x", "images": [url]}, user="u2")[0], 400)
        self.assertEqual(self.post.call_count, 0)

    def test_uploaded_image_is_resolved_into_model_payload(self):
        asset = self.request("POST", "assets", {"dataUrl": IMAGE})[1]["asset"]
        self.post.side_effect = [final("红色")]
        self.assertEqual(self.request("POST", "chat", {"text": "颜色", "images": [asset["url"]]})[0], 200)
        self.assertEqual(self.post.call_args.args[2]["input"][-1]["content"][1]["image_url"], IMAGE)

    def test_chat_failure_does_not_save_or_echo_secret(self):
        sid = self.session()
        self.post.side_effect = RuntimeError("fixture-only")
        status, body = self.request("POST", "chat", {"sessionId": sid, "text": "x"})
        self.assertEqual(status, 502)
        self.assertNotIn("fixture-only", json.dumps(body))
        self.assertEqual(server.DB.get_session("u1", sid)["messages"], [])

    def test_model_reply_cannot_echo_configured_key(self):
        self.post.side_effect = [final("fixture-only")]
        status, body = self.request("POST", "chat", {"text": "x"})
        self.assertEqual(status, 200)
        self.assertEqual(body["text"], "已配置")
        self.assertNotIn("fixture-only", json.dumps(body))

    def test_sessions_survive_database_reopen_and_concurrent_appends(self):
        sid = self.session()
        db = StudioDB(Path(self.tmp.name) / "test.db")
        workers = [threading.Thread(target=db.update_session, args=("u1", sid, {"messages": [{"role": "user", "text": str(i)}]}), kwargs={"append": True}) for i in range(8)]
        for worker in workers:
            worker.start()
        for worker in workers:
            worker.join()
        self.assertEqual(len(db.get_session("u1", sid)["messages"]), 8)
        self.assertEqual(db.get_session("u1", sid)["title"], "创作")

    def test_same_origin_is_supported_on_custom_host(self):
        self.assertEqual(self.request("POST", "sessions", {}, origin="http://localhost")[0], 201)

    def test_rejects_active_image_content(self):
        image = "data:image/svg+xml;base64," + base64.b64encode(b"<svg/>").decode()
        self.assertEqual(self.request("POST", "assets", {"dataUrl": image})[0], 400)
        self.assertEqual(self.request("POST", "chat", {"images": [image]})[0], 400)

    def test_disabled_or_unknown_models_and_invalid_effort_rejected(self):
        for key in ("public::disabled", "public::unknown", "missing::chat", "public::image"):
            self.assertEqual(self.request("POST", "chat", {"text": "x", "modelKey": key})[0], 400)
        self.assertEqual(self.request("POST", "chat", {"text": "x", "reasoningEffort": "ultra"})[0], 400)
        self.assertEqual(self.post.call_count, 0)

    def test_polish_uses_real_client(self):
        self.post.side_effect = [final("光影中的猫")]
        self.assertEqual(self.request("POST", "polish", {"text": "猫"})[1]["text"], "光影中的猫")
        self.assertIn("猫", self.post.call_args.args[2]["input"][-1]["content"][0]["text"])

    def test_channels_public_admin_and_personal_isolation(self):
        for method, path, data in [("POST", "channels", self.channel), ("PUT", "channels/public", self.channel), ("DELETE", "channels/public", None)]:
            self.assertEqual(self.request(method, path, data)[0], 403)
        personal = {**self.channel, "scope": "personal", "id": "mine"}
        status, body = self.request("POST", "channels", personal)
        self.assertEqual(status, 200)
        self.assertNotIn("fixture-only", json.dumps(body))
        self.assertNotIn("mine", [ch["id"] for ch in self.request("GET", "channels", user="u2")[1]["channels"]])
        self.assertEqual(self.request("PUT", "channels/mine", personal, user="u2")[0], 403)
        self.assertEqual(self.request("POST", "channels", self.channel, user="admin")[0], 200)

    def test_channel_test_and_fetch_never_forward_saved_secret_to_supplied_url(self):
        with patch("server.fetch_models", return_value=([{"id": "chat"}], 10)) as fetch:
            for endpoint in ("channels/test", "channels/fetch-models"):
                self.assertEqual(self.request("POST", endpoint, {"channelId": "public"})[0], 403)
                status, body = self.request("POST", endpoint, {"channelId": "public", "baseUrl": "https://attacker.invalid"}, user="admin")
                self.assertEqual(status, 200)
                self.assertEqual(fetch.call_args.args[0], "https://example.invalid")
                self.assertNotIn("fixture-only", json.dumps(body))

    def test_channel_test_error_is_safe(self):
        with patch("server.fetch_models", side_effect=RuntimeError("fixture-only")):
            body = self.request("POST", "channels/test", {"channelId": "public"}, user="admin")[1]
            self.assertFalse(body["ok"])
            self.assertNotIn("fixture-only", json.dumps(body))

    def test_unsaved_probe_cannot_echo_submitted_credential(self):
        with patch("server.fetch_models", return_value=([{"id": "incoming-fixture-only"}], 10)):
            status, body = self.request("POST", "channels/fetch-models", {"baseUrl": "https://example.invalid", "apiKey": "incoming-fixture-only"})
            self.assertEqual(status, 200)
            self.assertNotIn("incoming-fixture-only", json.dumps(body))

    def test_canvas_asset_work_and_job_isolation(self):
        self.assertEqual(self.request("GET", "canvases/other")[0], 404)
        for method, path in (("PUT", "canvases/other"), ("POST", "canvases")):
            self.assertEqual(self.request(method, path, {"id": "other", "nodes": []})[0], 403)
        self.assertEqual(self.request("DELETE", "canvases/other")[0], 404)
        asset = self.request("POST", "assets", {"dataUrl": IMAGE})[1]["asset"]
        self.assertEqual(self.request("GET", asset["url"].removeprefix("/_studio/"), user="u2")[0], 404)
        work = server.DB.create_work("u2", {"relpath": "hidden.png"})
        job = server.DB.create_job("u2", {"source": "external"})
        self.assertEqual(self.request("GET", f"works/{work['id']}/file")[0], 404)
        self.assertEqual(self.request("GET", "works")[1]["works"], [])
        self.assertEqual(self.request("GET", "jobs")[1]["jobs"], [])
        self.assertEqual(self.request("POST", f"jobs/{job['id']}/cancel", {})[0], 404)

    def test_gpu_reads_live_status_without_waking(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, json.dumps({"state": "ready", "idle_remaining_sec": 123, "token": "fixture-only"}).encode(), "application/json")
        status, body = self.request("GET", "gpu")
        self.assertEqual(status, 200)
        self.assertEqual(body["gpu"], {"kind": "idle", "sleepInSec": 123, "readyInSec": None, "offInSec": None})
        self.assertEqual(self.comfy.call_args.args[:2], ("GET", "/_gate/live"))
        self.assertNotIn("fixture-only", json.dumps(body))
        status, body = self.request("GET", "gpu", user="u2")
        self.assertEqual((status, body["gpu"]["kind"]), (200, "unavailable"))
        self.assertIn("没有开通", body["gpu"]["reason"])
        self.comfy.side_effect = OSError("offline")
        status, body = self.request("GET", "gpu")
        self.assertEqual((status, body["gpu"]["kind"]), (200, "unavailable"))

    def test_shared_job_builds_graph_and_uses_authenticated_queue_identity(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"prompt-fixture"}', "application/json")
        status, result = self.request("POST", "jobs", {"source": "shared", "canvasId": "own", "nodeId": "n1", "prompt": "猫", "ratio": "3:4", "userId": "u2", "referenceImageSent": True})
        self.assertEqual(status, 202)
        self.assertEqual(self.comfy.call_args.args[:3], ("POST", "/api/prompt", "fixture-only"))
        graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
        self.assertIn("猫", json.dumps(graph, ensure_ascii=False))
        self.assertEqual(result["job"]["comfyPromptId"], "prompt-fixture")
        self.assertIs(result["job"]["referenceImageSent"], False)
        self.assertIsNone(server.DB.get_job("u2", result["job"]["id"]))

    def test_shared_reference_job_upload_and_graph(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="reference.png") as upload:
            for weight, denoise in ((60, 0.75), (100, 0.65)):
                with self.subTest(weight=weight):
                    status, result = self.request("POST", "jobs", {"prompt": "换成黑色修女服", "references": [{"url": IMAGE, "weight": weight}]})
                    self.assertEqual(status, 202)
                    self.assertEqual(upload.call_args.args[-1], red_png())
                    graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
                    self.assertIn({"class_type": "LoadImage", "inputs": {"image": "reference.png"}}, graph.values())
                    self.assertEqual(graph["3"]["inputs"]["denoise"], denoise)
                    self.assertIs(result["job"]["referenceImageSent"], True)
                    saved = StudioDB(Path(self.tmp.name) / "test.db").get_job("u1", result["job"]["id"])
                    self.assertIs(saved["referenceImageSent"], True)
                    self.assertNotIn(IMAGE, json.dumps(saved))
                    self.assertNotIn(base64.b64encode(red_png()).decode(), json.dumps(saved))

    def test_reference_name_does_not_rewrite_canvas(self):
        filename = "a123b456" * 12 + ".png"
        canvas = {"id": "own", "nodes": [{"id": "n1", "name": filename, "referenceName": filename}]}
        server.DB.upsert_canvas("u1", canvas)
        before = server.DB.get_canvas("u1", "own")
        asset = self.request("POST", "assets", {"dataUrl": IMAGE, "filename": filename})[1]["asset"]
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="reference.png"):
            status, _ = self.request("POST", "jobs", {"canvasId": "own", "nodeId": "n1", "prompt": "换装",
                                      "references": [{"url": asset["url"], "name": filename, "weight": 100}]})
        self.assertEqual(status, 202)
        self.assertEqual(server.DB.get_canvas("u1", "own"), before)

    def test_reference_upload_failure_does_not_submit_text_only_job_or_log_image(self):
        with patch("server.upload_ref_to_comfy", side_effect=RuntimeError(IMAGE)), patch.object(server.log, "disabled", False):
            with self.assertLogs(server.log, level="INFO") as logs:
                status, result = self.request("POST", "jobs", {"prompt": "换装", "references": [{"url": IMAGE}]})
        self.assertEqual(status, 400)
        self.assertNotIn(IMAGE, json.dumps(result))
        self.assertNotIn(base64.b64encode(red_png()).decode(), "".join(logs.output))
        self.assertEqual(server.DB.list_jobs("u1"), [])
        self.comfy.assert_not_called()

    def test_reference_queue_rejection_does_not_record_success(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (429, b"{}", "application/json")
        with patch("server.upload_ref_to_comfy", return_value="reference.png"):
            self.assertEqual(self.request("POST", "jobs", {"prompt": "换装", "references": [{"url": IMAGE}]})[0], 429)
        self.assertEqual(server.DB.list_jobs("u1"), [])

    def test_external_job_uses_enabled_model_and_never_calls_gpu(self):
        done = threading.Event()
        captured = []
        def worker(*args, **kwargs):
            captured.append(args)
            done.set()
        with patch("server._run_external_image_job", side_effect=worker):
            status, result = self.request("POST", "jobs", {"source": "public::image", "prompt": "猫", "ratio": "16:9", "references": [{"url": IMAGE}]})
            self.assertEqual(status, 202)
            self.assertIsNone(result["job"]["referenceImageSent"])
            self.assertTrue(done.wait(3))
            args = captured[0]
            self.assertEqual(args[3:6], ("image", "猫", "16:9"))
            self.assertEqual(args[-2], red_png())
            self.assertEqual(self.comfy.call_count, 0)

    def test_external_worker_records_confirmed_reference_without_image_content(self):
        user = {"id": "u1"}
        for ref in (None, red_png()):
            with self.subTest(reference=bool(ref)):
                job = server.DB.create_job("u1", {"source": "public::image", "referenceImageSent": None if ref else False})
                with patch("server.call_external_image", return_value=(red_png(), "image/png")) as call:
                    server._run_external_image_job(user, job["id"], self.channel, "image", "换装", "3:4", "own", "n1", "portrait", ref, "image/png")
                self.assertEqual(call.call_args.kwargs["ref_bytes"], ref)
                saved = server.DB.get_job("u1", job["id"])
                self.assertEqual(saved["status"], "done")
                self.assertIs(saved["referenceImageSent"], bool(ref))
                self.assertNotIn(base64.b64encode(red_png()).decode(), json.dumps(saved))
                self.assertEqual(self.comfy.call_count, 0)

    def test_external_worker_failure_keeps_reference_unconfirmed_and_logs_no_image(self):
        job = server.DB.create_job("u1", {"source": "public::image"})
        with patch("server.call_external_image", side_effect=RuntimeError(IMAGE)), patch.object(server.log, "disabled", False):
            with self.assertLogs(server.log, level="WARNING") as logs:
                server._run_external_image_job({"id": "u1"}, job["id"], self.channel, "image", "换装", "3:4", "own", "n1", "portrait", red_png(), "image/png")
        saved = server.DB.get_job("u1", job["id"])
        self.assertEqual(saved["status"], "failed")
        self.assertIsNone(saved["referenceImageSent"])
        self.assertNotIn(IMAGE, json.dumps(saved) + "".join(logs.output))
        self.assertNotIn(base64.b64encode(red_png()).decode(), "".join(logs.output))

    def test_jobs_reject_unselected_models_foreign_canvas_and_images(self):
        for body, status in [({"source": "public::image-off", "prompt": "猫"}, 400),
                             ({"source": "public::chat", "prompt": "猫"}, 400),
                             ({"canvasId": "other", "prompt": "猫"}, 404),
                             ({"prompt": "猫", "references": [{"url": "/_studio/assets/missing"}]}, 400)]:
            self.assertEqual(self.request("POST", "jobs", body)[0], status)
        self.assertEqual(self.comfy.call_count, 0)

    def test_cancel_does_not_mark_unsynced_shared_job_cancelled(self):
        job = server.DB.create_job("u1", {"source": "shared"})
        self.assertEqual(self.request("POST", f"jobs/{job['id']}/cancel", {})[0], 409)
        self.assertEqual(server.DB.get_job("u1", job["id"])["status"], "queued")

    def second_public(self, model_id="image", label="Image Model"):
        self.channel["models"][2]["label"] = "Image Model"
        server.DB.upsert_channel("admin", True, self.channel)
        second = {**self.channel, "id": "public2", "name": "Private upstream name",
                  "apiKey": "second-fixture-only", "baseUrl": "https://second.invalid",
                  "models": [{"id": model_id, "label": label, "kind": "image", "enabled": True}]}
        server.DB.upsert_channel("admin", True, second)
        return second

    def test_shared_named_models_and_template_routing(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        for source, node, model in (("shared:krea", "10", "krea2"), ("shared:moss", "3", "moss"),
                                    ("shared:anything", "1", "anything")):
            status, body = self.request("POST", "jobs", {"source": source, "prompt": "原始描述", "styleId": "ink"})
            self.assertEqual(status, 202)
            self.assertEqual(body["job"]["source"], source)
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertIn(model, str(graph[node]))
            self.assertIn("原始描述", [n["inputs"].get("text") for n in graph.values()])
        for template in server.KREA_TEMPLATES:
            references = [{"url": IMAGE}] if template == server.REFERENCE_TEMPLATE else []
            with patch("server.upload_ref_to_comfy", return_value="reference.png"):
                status, body = self.request("POST", "jobs", {"source": "shared:anything", "prompt": "原始描述",
                                             "styleId": "ink", "templateId": template, "references": references})
            self.assertEqual(status, 202)
            self.assertEqual(body["job"]["source"], "shared:krea")
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertEqual(graph["6"]["inputs"]["text"], "原始描述")
            self.assertNotIn("15", graph)
        self.assertEqual(self.request("POST", "jobs", {"prompt": "猫", "source": "shared:unknown"})[0], 400)

    def test_reference_template_rejected_before_upload_or_queue(self):
        for refs in ([], [{"url": "data:image/png;base64,"}]):
            with patch("server.upload_ref_to_comfy") as upload:
                self.assertEqual(self.request("POST", "jobs", {"prompt": "猫", "templateId": server.REFERENCE_TEMPLATE,
                                                               "references": refs})[0], 400)
                upload.assert_not_called()
        self.comfy.assert_not_called()
        self.assertEqual(server.DB.list_jobs("u1"), [])

    def test_named_shared_jobs_sync_and_cancel_through_gate(self):
        for source in ("shared:krea", "shared:moss", "shared:anything"):
            job = server.DB.create_job("u1", {"source": source, "comfyPromptId": source})
            self.comfy.side_effect = None
            self.comfy.return_value = (200, json.dumps({"jobs": [{"id": "remote", "client_prompt_id": source,
                                                                            "status": "queued"}]}).encode(), "application/json")
            server.sync_user_comfy_jobs({"id": "u1", "username": "u1"})
            self.assertEqual(server.DB.get_job("u1", job["id"])["comfyJobId"], "remote")
            self.assertEqual(self.request("POST", f"jobs/{job['id']}/cancel", {})[0], 200)
            self.assertEqual(self.comfy.call_args.args[1], "/_gate/jobs/remote/cancel")

    def test_public_catalogue_hides_channels_and_historical_job_work_identity(self):
        self.second_public("different-id")
        for path in ("me", "channels", "image-models"):
            status, body = self.request("GET", path)
            self.assertEqual(status, 200)
            wire = json.dumps(body, ensure_ascii=False)
            for value in ("Private upstream name", "example.invalid", "second.invalid", "fixture-only", "public2", "公益\""):
                self.assertNotIn(value, wire)
            catalogue = body.get("imageModels", body.get("models"))
            public = [m for m in catalogue if m["scope"] == "public"]
            self.assertEqual(len(public), 1)
            self.assertEqual(public[0]["label"], "Image Model")
            self.assertEqual(public[0]["parameters"], {})
            self.assertNotIn("members", wire)
        server.DB.create_job("u1", {"source": "public2::different-id", "modelLabel": "Private upstream name · different-id", "status": "done"})
        server.DB.create_work("u1", {"id": "old", "source": "public2::different-id", "modelLabel": "Private upstream name · different-id",
                                    "relpath": "u1/old.png", "mime": "image/png"})
        for path in ("jobs", "works"):
            wire = json.dumps(self.request("GET", path)[1])
            self.assertNotIn("public2", wire)
            self.assertNotIn("Private upstream name", wire)
        self.assertIn("Private upstream name", json.dumps(self.request("GET", "channels", user="admin")[1]))
        self.post.side_effect = [final("成功")]
        self.assertEqual(self.request("POST", "chat", {"text": "你好", "modelKey": "public-chat::chat"})[0], 200)

    def test_pool_merges_same_id_label_and_transitive_aliases(self):
        self.second_public("different-id")
        bridge = {**self.channel, "id": "third", "baseUrl": "https://third.invalid", "models": [{"id": "different-id", "label": "Third name", "kind": "image", "enabled": True}]}
        server.DB.upsert_channel("admin", True, bridge)
        pools = public_pools(server.DB, "u1")
        self.assertEqual(len(pools), 1)
        self.assertEqual(len(pools[0]["members"]), 3)
        first = rotated_members(pools[0])
        second = rotated_members(pools[0])
        self.assertNotEqual(first[0][0]["id"], second[0][0]["id"])
        self.assertEqual({ch["id"] for ch, _ in first}, {"public", "public2", "third"})

    def test_id_label_cross_collision_does_not_merge_unrelated_models(self):
        self.second_public("unrelated-id", "image")
        self.assertEqual(len(public_pools(server.DB, "u1")), 2)

    def test_duplicate_endpoint_configuration_is_attempted_only_once(self):
        duplicate = self.second_public()
        duplicate["baseUrl"], duplicate["apiKey"] = self.channel["baseUrl"], self.channel["apiKey"]
        server.DB.upsert_channel("admin", True, duplicate)
        self.assertEqual(len(rotated_members(public_pools(server.DB, "u1")[0])), 1)

    def test_pool_source_remains_resolvable_after_alias_merge(self):
        before = public_pools(server.DB, "u1")[0]["source"]
        self.second_public("aaa-image")
        pool = resolve_pool(public_pools(server.DB, "u1"), before)
        self.assertIsNotNone(pool)
        self.assertEqual(len(pool["members"]), 2)

    def test_disabled_public_model_is_omitted_and_historical_identity_still_hidden(self):
        channel = {**self.channel, "enabled": False}
        server.DB.upsert_channel("admin", True, channel)
        self.assertEqual(public_pools(server.DB, "u1"), [])
        server.DB.create_job("u1", {"source": "public::image", "modelLabel": "公益 · image", "status": "done"})
        wire = json.dumps(self.request("GET", "jobs")[1], ensure_ascii=False)
        self.assertNotIn("公益", wire)
        self.assertNotIn("public::image", wire)
        with patch("server.threading.Thread") as thread:
            self.assertEqual(self.request("POST", "jobs", {"source": "public::image", "prompt": "猫"})[0], 400)
            thread.assert_not_called()

    def test_only_common_probed_parameters_are_exposed_and_validated(self):
        self.second_public()
        pool = public_pools(server.DB, "u1")[0]
        for index, (ch, m) in enumerate(pool["members"]):
            server.DB.save_image_capabilities(ch, m["id"], {"size": {"values": ["1:1", "4:3"] if index == 0 else ["1:1"]}})
        self.assertEqual(pool_parameters(server.DB, pool), {"size": {"values": ["1:1"]}})
        with patch("server.threading.Thread") as thread:
            status, result = self.request("POST", "jobs", {"source": pool["source"], "prompt": "猫", "parameters": {"size": "1:1"}})
            self.assertEqual(status, 202)
            self.assertEqual(thread.call_args.kwargs["kwargs"]["parameters"], {"size": "1:1"})
            self.assertEqual(result["job"]["modelLabel"], "Image Model")
        for parameters in ({"size": "4:3"}, {"quality": "high"}, {"model": "injected"}, [], {"size": 1024}):
            self.assertEqual(self.request("POST", "jobs", {"source": pool["source"], "prompt": "猫", "parameters": parameters})[0], 400)
        self.assertEqual(self.request("POST", "jobs", {"source": pool["source"], "prompt": "猫", "parameters": {"size": "1:1"},
                                                       "references": [{"url": IMAGE}]})[0], 400)
        ch, model = pool["members"][0]
        ch["apiKey"] = "changed-key"
        self.assertEqual(server.DB.image_capabilities(ch, model["id"]), {})
        ch["apiKey"] = "fixture-only"
        ch["baseUrl"] = "https://changed.invalid"
        self.assertEqual(server.DB.image_capabilities(ch, model["id"]), {})

    def test_pool_failover_keeps_reference_and_parameters_and_safe_work_identity(self):
        self.second_public("different-id")
        pool = public_pools(server.DB, "u1")[0]
        candidates = [(ch, m["id"]) for ch, m in pool["members"]]
        job = server.DB.create_job("u1", {"source": pool["source"], "modelLabel": pool["label"]})
        with patch("server.call_external_image", side_effect=[RuntimeError("fixture-only"), (red_png(), "image/png")]) as call:
            server._run_external_image_job({"id": "u1"}, job["id"], candidates[0][0], candidates[0][1], "换装", "3:4", "own", "n1", "portrait",
                                           red_png(), "image/png", candidates=candidates, parameters={"size": "1:1"})
        self.assertEqual(call.call_count, 2)
        self.assertEqual([c.kwargs["model"] for c in call.call_args_list], ["image", "different-id"])
        for attempt in call.call_args_list:
            self.assertEqual(attempt.kwargs["ref_bytes"], red_png())
            self.assertEqual(attempt.kwargs["parameters"], {"size": "1:1"})
            self.assertIs(attempt.kwargs["allow_size_fallback"], False)
        self.assertEqual(server.DB.get_job("u1", job["id"])["status"], "done")
        work = server.DB.list_works("u1")[0]
        self.assertEqual((work["source"], work["modelLabel"]), (pool["source"], pool["label"]))
        self.comfy.assert_not_called()

    def test_pool_exhaustion_fails_and_personal_channels_never_join(self):
        self.second_public()
        personal = {**self.channel, "id": "mine", "scope": "personal", "name": "My endpoint"}
        server.DB.upsert_channel("u1", False, personal)
        pool = public_pools(server.DB, "u1")[0]
        self.assertEqual(len(pool["members"]), 2)
        with patch("server.threading.Thread") as thread:
            status, result = self.request("POST", "jobs", {"source": "mine::image", "prompt": "猫"})
            self.assertEqual(status, 202)
            self.assertIsNone(thread.call_args.kwargs["kwargs"]["candidates"])
            self.assertEqual(result["job"]["source"], "mine::image")
        candidates = [(ch, m["id"]) for ch, m in pool["members"]]
        job = server.DB.create_job("u1", {"source": pool["source"]})
        with patch("server.call_external_image", side_effect=RuntimeError("second-fixture-only")) as call:
            server._run_external_image_job({"id": "u1"}, job["id"], candidates[0][0], "image", "猫", "1:1", "", "", "portrait",
                                           red_png(), "image/png", candidates=candidates)
        self.assertEqual(call.call_count, 2)
        saved = server.DB.get_job("u1", job["id"])
        self.assertEqual(saved["status"], "failed")
        self.assertIsNone(saved["referenceImageSent"])
        self.assertNotIn("fixture-only", json.dumps(saved))

    def test_display_name_and_legacy_public_selection_resolve_to_same_pool(self):
        self.second_public()
        sources = []
        with patch("server.threading.Thread"):
            for source in ("Image Model", "image", "public::image", "public2::image"):
                status, body = self.request("POST", "jobs", {"source": source, "prompt": "猫"})
                self.assertEqual(status, 202)
                sources.append(body["job"]["source"])
        self.assertEqual(len(set(sources)), 1)

    def test_capabilities_cannot_be_forged_by_channel_save(self):
        payload = {**self.channel, "models": [{"id": "image", "kind": "image", "enabled": True,
                                               "parameters": {"quality": {"values": ["high"]}}}]}
        server.DB.upsert_channel("admin", True, payload)
        self.assertEqual(pool_parameters(server.DB, public_pools(server.DB, "u1")[0]), {})


class ImageClientTests(unittest.TestCase):
    def test_selected_parameters_reach_generation_and_are_never_replaced(self):
        with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._post_json", return_value=(400, {}, "")) as post:
            with self.assertRaises(RuntimeError):
                ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="猫",
                                               parameters={"size": "4:3", "quality": "high"})
        self.assertEqual(post.call_count, 1)
        self.assertEqual(post.call_args.args[2]["size"], "4:3")
        self.assertEqual(post.call_args.args[2]["quality"], "high")

    def test_selected_parameters_reach_reference_edit_multipart(self):
        reply = io.BytesIO(json.dumps({"data": [{"b64_json": base64.b64encode(red_png()).decode()}]}).encode())
        with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._external_open", return_value=reply) as opened:
            ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="换装",
                                          ref_bytes=red_png(), parameters={"size": "2K", "quality": "high"})
        self.assertIn(b'name="size"\r\n\r\n2K\r\n', opened.call_args.args[0].data)
        self.assertIn(b'name="quality"\r\n\r\nhigh\r\n', opened.call_args.args[0].data)
        self.assertIn(red_png(), opened.call_args.args[0].data)

    def test_public_generation_omits_unverified_default_size(self):
        with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._post_json", return_value=(200, {"data": [{"b64_json": base64.b64encode(red_png()).decode()}]}, "")) as post:
            ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="猫",
                                          use_default_size=False, allow_size_fallback=False)
        self.assertNotIn("size", post.call_args.args[2])

    def test_reference_edit_really_sends_image_to_edit_endpoint(self):
        reply = io.BytesIO(json.dumps({"data": [{"b64_json": base64.b64encode(red_png()).decode()}]}).encode())
        with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._external_open", return_value=reply) as opened, patch("ai_client._post_json") as generated:
            image, mime = ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="换装", ref_bytes=red_png())
        self.assertEqual((image, mime), (red_png(), "image/png"))
        request = opened.call_args.args[0]
        self.assertEqual(request.full_url, "https://example.invalid/v1/images/edits")
        self.assertIn(red_png(), request.data)
        self.assertIn(b'name="image"; filename="ref.png"', request.data)
        generated.assert_not_called()

    def test_failed_reference_edit_never_falls_back_to_text_only_generation(self):
        for failure in (OSError(IMAGE), ValueError(IMAGE)):
            with self.subTest(failure=type(failure).__name__):
                with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._external_open", side_effect=failure), patch("ai_client._post_json") as generated:
                    with self.assertRaises(RuntimeError) as raised:
                        ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="换装", ref_bytes=red_png())
                self.assertNotIn(IMAGE, str(raised.exception))
                generated.assert_not_called()

    def test_authenticated_external_requests_refuse_redirects(self):
        handler = ai_client._NoRedirect()
        self.assertIsNone(handler.redirect_request(None, None, 302, "moved", {}, "https://other.invalid"))

    def test_image_generation_request_and_multipart_edit(self):
        with patch("ai_client.normalize_base_url", return_value="https://example.invalid/v1"), patch("ai_client._post_json", return_value=(200, {"data": [{"b64_json": base64.b64encode(red_png()).decode()}]}, "")) as post:
            image, mime = ai_client.call_external_image(base_url="https://example.invalid", api_key="fixture-only", model="image", prompt="猫", ratio="16:9")
            self.assertEqual(image, red_png())
            self.assertEqual(post.call_args.args[2], {"model": "image", "prompt": "猫", "n": 1, "size": "1536x1024"})
        data, ctype = ai_client._encode_multipart({"model": "image", "prompt": "猫"}, [("image", "ref.png", "image/png", red_png())])
        self.assertIn(b'name="image"; filename="ref.png"', data)
        self.assertIn(red_png(), data)
        self.assertIn("multipart/form-data", ctype)

    def test_invalid_base_url_credentials_and_private_hosts(self):
        for url in ("http://127.0.0.1", "http://localhost", "https://user:password@example.com", "https://example.com?key=value"):
            with self.assertRaises(ValueError):
                ai_client.normalize_base_url(url)


if __name__ == "__main__":
    unittest.main(verbosity=2)
