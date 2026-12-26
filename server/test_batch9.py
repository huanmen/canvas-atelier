"""第 9 批：多张参考图、随时取消、助手的一轮、润色、图片信息。不联网、不碰显卡。"""
import base64
import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch

from test_backend import HTTPTests, IMAGE  # 先导入：它会把数据目录指到临时位置
import ai_client
import server
import workflows

TOOL = {"name": "add_card", "description": "加卡片", "parameters": {"type": "object", "properties": {}}}


def png(w, h, color="red"):
    from PIL import Image
    out = io.BytesIO()
    Image.new("RGB", (w, h), color).save(out, "PNG")
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode()


def linked(graph):
    """每条连线都要指到存在的节点。"""
    for node in graph.values():
        for v in node["inputs"].values():
            if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str):
                assert v[0] in graph, v
    return graph


class GraphTests(unittest.TestCase):
    def test_qwen_takes_three_and_follows_the_first(self):
        g = linked(workflows.build_edit("qwen", "把图2的帽子给图1", "a.png", more=("b.png", "c.png")))
        loads = {n["inputs"]["image"] for n in g.values() if n["class_type"] == "LoadImage"}
        self.assertEqual(loads, {"a.png", "b.png", "c.png"})
        self.assertEqual([k for k in g["10"]["inputs"] if k.startswith("images.")], ["images.image_1", "images.image_2", "images.image_3"])
        size = next(n for n in g.values() if n["class_type"] == "GetImageSize")
        self.assertEqual(g[size["inputs"]["image"][0]]["inputs"]["image"][0], next(k for k, n in g.items() if n["inputs"].get("image") == "a.png"))

    def test_klein_chains_every_reference_on_both_sides(self):
        g = linked(workflows.build_edit("klein", "合到一起", "a.png", more=("b.png", "c.png")))
        for side in ("positive", "negative"):
            seen, node = 0, g["18"]["inputs"][side]
            while g[node[0]]["class_type"] == "ReferenceLatent":
                seen, node = seen + 1, g[node[0]]["inputs"]["conditioning"]
            self.assertEqual(seen, 3)

    def test_one_reference_graph_is_unchanged(self):
        for m in ("qwen", "klein"):
            g = linked(workflows.build_edit(m, "改红", "a.png"))
            self.assertEqual(sum(n["class_type"] == "LoadImage" for n in g.values()), 1)

    def test_limits(self):
        for kw in ({"model": "moss", "more": ("b.png",)}, {"model": "qwen", "more": ("b", "c", "d")}, {"model": "qwen", "more": ("b",), "mask_filename": "m.png"}):
            with self.assertRaises(workflows.ToolError):
                workflows.build_edit(kw.pop("model"), "改", "a.png", **kw)


class Batch9Tests(HTTPTests):
    def edit(self, n, source="shared:qwen", **more):
        return self.request("POST", "jobs", {"canvasId": "own", "nodeId": "n1", "styleId": "qwen", "source": source, "mode": "edit",
                                             "prompt": "把图2的帽子戴到图1", "references": [{"url": IMAGE}] * n, **more})

    def test_several_references_are_uploaded_in_order(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", side_effect=lambda tok, name, mime, data: name) as up:
            self.assertEqual(self.edit(3)[0], 202)
            self.assertEqual([c.args[1].split(".")[0] for c in up.call_args_list], ["ref", "ref2", "ref3"])
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertEqual(sum(n["class_type"] == "LoadImage" for n in graph.values()), 3)
            status, body = self.edit(4)
            self.assertEqual(status, 400)
            self.assertIn("3 张", body["error"]["message"])
            status, body = self.edit(2, source="shared:moss")
            self.assertEqual(status, 400)
            self.assertIn("1 张", body["error"]["message"])

    def test_editor_graph_builds_without_submitting(self):
        server.SECRETS["comfy_tokens"]["admin"] = "fixture-only"
        def ask(user="admin", **body):
            return self.request("POST", "admin/editor-graph", {"styleId": "qwen", "source": "shared", "prompt": "一只猫", **body}, user=user)
        self.assertEqual(ask(user="u1")[0], 403)
        # self.comfy 一被叫到就报错：没有图要传时，完全不碰显卡
        status, body = ask()
        self.assertEqual(status, 200)
        linked(body["graph"])
        blank = lambda g: [n["inputs"]["image"] for n in g.values() if n["class_type"] == "LoadImage"]
        for more in ({"mode": "edit"}, {"mode": "pose"}, {"mode": "upscale", "factor": 2}, {"mode": "cutout"}, {"mode": "line", "styleId": "zimage"}):
            status, body = ask(**more)
            self.assertEqual(status, 200, body)
            self.assertEqual(blank(linked(body["graph"])), [server.EDITOR_BLANK], more)
        with patch("server.upload_ref_to_comfy", return_value="mine.png"):
            status, body = ask(mode="edit", references=[{"url": IMAGE}])
            self.assertEqual(blank(body["graph"]), ["mine.png"])
        self.assertEqual(ask(source="public-image::x")[0], 400)
        self.assertEqual(ask(mode="edit", references=[{"url": IMAGE}], maskAssetId="m")[0], 400)
        self.assertEqual(server.DB.list_jobs("admin") if hasattr(server.DB, "list_jobs") else [], [])

    def test_a_reference_of_someone_else_is_refused(self):
        other = self.request("POST", "assets", {"dataUrl": IMAGE}, user="u2")[1]["asset"]["id"]
        with patch("server.upload_ref_to_comfy") as up:
            status, _ = self.edit(1, references=[{"url": IMAGE}, {"assetId": other}])
            self.assertEqual(status, 400)
            up.assert_not_called()

    def test_running_jobs_can_be_cancelled(self):
        for source, extra in (("shared:qwen", {"comfyJobId": "remote"}), ("public::image", {})):
            job = server.DB.create_job("u1", {"id": "j" + source[:3], "canvasId": "own", "nodeId": "n1", "styleId": "qwen", "source": source,
                                              "modelLabel": "x", "ratio": "1:1", "prompt": "猫", "status": "running"})
            server.DB.update_job("u1", job["id"], status="running", **extra)
            self.comfy.side_effect = None
            self.comfy.return_value = (200, b"{}", "application/json")
            status, body = self.request("POST", f"jobs/{job['id']}/cancel", {})
            self.assertEqual((status, body["job"]["status"]), (200, "cancelled"))
            self.assertEqual(self.request("POST", f"jobs/{job['id']}/cancel", {})[0], 409)

    def test_gate_refusal_keeps_the_job(self):
        job = server.DB.create_job("u1", {"id": "jr", "canvasId": "own", "nodeId": "n1", "styleId": "qwen", "source": "shared:qwen",
                                          "modelLabel": "x", "ratio": "1:1", "prompt": "猫", "status": "running"})
        server.DB.update_job("u1", "jr", status="running", comfyJobId="remote")
        self.comfy.side_effect = None
        for gate, ours in ((409, 409), (500, 502)):
            self.comfy.return_value = (gate, b"{}", "application/json")
            self.assertEqual(self.request("POST", "jobs/jr/cancel", {})[0], ours)
            self.assertEqual(server.DB.get_job("u1", "jr")["status"], "running")

    def external(self, during=None):
        job = server.DB.create_job("u1", {"id": "jx", "canvasId": "own", "nodeId": "n1", "styleId": "portrait", "source": "public::image",
                                          "modelLabel": "x", "ratio": "1:1", "prompt": "猫", "status": "queued"})
        user = {"id": "u1", "username": "u1", "isAdmin": False}
        channel = server.DB.get_channel_for_user("u1", False, "public", include_secret=True)

        def paint(**kwargs):
            if during:
                during()
            return base64.b64decode(IMAGE.split(",", 1)[1]), "image/png"
        with patch("server.call_external_image", side_effect=paint) as call:
            server._run_external_image_job(user, job["id"], channel, "image", "猫", "1:1", "own", "n1", "portrait", None, "image/png")
        return call.call_count, server.DB.get_job("u1", "jx")

    def test_cancelled_external_job_leaves_no_picture(self):
        cancel = lambda: server.DB.update_active_job("u1", "jx", status="cancelled")
        calls, job = self.external(cancel)
        self.assertEqual((calls, job["status"], job.get("workId")), (1, "cancelled", None))
        self.assertEqual(list(server.WORKS_DIR.rglob("*.*")), [])

    def test_cancel_while_saving_wins(self):
        create = server.DB.create_work

        def late(*args, **kw):
            server.DB.update_active_job("u1", "jx", status="cancelled")
            return create(*args, **kw)
        with patch.object(server.DB, "create_work", late):
            job = self.external()[1]
        self.assertEqual((job["status"], job.get("workId")), ("cancelled", None))
        self.assertEqual((server.DB.list_works("u1"), list(server.WORKS_DIR.rglob("*.*"))), ([], []))

    def test_external_job_still_finishes(self):
        job = self.external()[1]
        self.assertEqual((job["status"], job["progress"]), ("done", 1.0))
        self.assertEqual(job["imageUrl"], server.DB.list_works("u1")[0]["url"])

    def test_image_info(self):
        asset = self.request("POST", "assets", {"dataUrl": png(37, 21)})[1]["asset"]["id"]
        with patch.object(server, "DATA_DIR", Path(self.tmp.name)):
            status, info = self.request("GET", f"assets/{asset}?info=1")
            self.assertEqual((status, info["width"], info["height"], info["format"]), (200, 37, 21, "PNG"))
            self.assertGreater(info["bytes"], 50)
            with patch("server._resolve_image_data_url", side_effect=AssertionError("该用记下的")):
                self.assertEqual(self.request("GET", f"assets/{asset}?info=1")[1], info)
            self.assertEqual(self.request("GET", f"assets/{asset}?info=1", user="u2")[0], 404)
            self.assertEqual(self.request("GET", "works/none/file?info=1")[0], 404)

    def agent(self, **more):
        return self.request("POST", "agent", {"modelKey": "public::chat", "reasoningEffort": "off", "system": "助手", "tools": [TOOL],
                                              "messages": [{"role": "user", "text": "加一张卡"}], "turns": [], **more})

    def test_agent_turn_goes_round_in_chat_protocol(self):
        msg = {"role": "assistant", "content": None, "reasoning_content": "想", "tool_calls": [{"id": "c1", "type": "function", "function": {"name": "add_card", "arguments": '{"x":1}'}}]}
        self.post.side_effect = [(404, {}, ""), (200, {"choices": [{"message": msg}]}, "")]
        status, out = self.agent()
        self.assertEqual(status, 200)
        self.assertEqual(out["calls"], [{"id": "c1", "name": "add_card", "args": {"x": 1}}])
        self.assertEqual((out["protocol"], out["raw"]), ("openai-chat", [msg]))
        self.post.side_effect = [(200, {"choices": [{"message": {"role": "assistant", "content": "好了"}}]}, "")]
        status, end = self.agent(protocol=out["protocol"], turns=[{"raw": out["raw"], "results": [{"id": "c1", "output": "{}"}]}])
        self.assertEqual((status, end["text"], end["calls"]), (200, "好了", []))
        sent = self.post.call_args.args[2]["messages"]
        self.assertEqual(sent[-2], msg)
        self.assertEqual((sent[-1]["role"], sent[-1]["tool_call_id"]), ("tool", "c1"))

    def test_agent_turn_in_responses_protocol(self):
        out_items = [{"type": "reasoning", "id": "r"}, {"type": "function_call", "call_id": "c1", "name": "add_card", "arguments": "{"}]
        self.post.side_effect = [(200, {"output": out_items}, "")]
        out = self.agent()[1]
        self.assertEqual(out["calls"], [{"id": "c1", "name": "add_card", "args": None}])
        self.post.side_effect = [(200, {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}, "")]
        end = self.agent(protocol=out["protocol"], turns=[{"raw": out["raw"], "results": [{"id": "c1", "output": "参数不对"}]}])[1]
        self.assertEqual(end["text"], "好")
        self.assertEqual(self.post.call_args.args[2]["input"][-3:], out_items + [{"type": "function_call_output", "call_id": "c1", "output": "参数不对"}])

    def test_external_edit_sends_every_reference(self):
        raw = base64.b64decode(IMAGE.split(",", 1)[1])
        for more, field, n in (([(raw, "image/webp")] * 2, b'name="image[]"', 3), (None, b'name="image"', 1)):
            seen = []

            def opened(opener, req, *args, **kwargs):
                seen.append(req)
                raise OSError("stop")
            with patch("urllib.request.OpenerDirector.open", opened), patch("urllib.request.urlopen", side_effect=lambda req, **kw: opened(None, req)):
                with self.assertRaises(Exception):
                    ai_client.call_external_image(base_url="https://example.invalid", api_key="k", model="m",
                                                  prompt="猫", ratio="1:1", ref_bytes=raw, ref_mime="image/png", more_refs=more)
            self.assertEqual(seen[0].data.count(field), n)

    def test_silent_responses_endpoint_is_remembered(self):
        self.post.side_effect = [TimeoutError(), (200, {"choices": [{"message": {"content": "好"}}]}, ""), (200, {"choices": [{"message": {"content": "好"}}]}, "")]
        self.agent(), self.agent()
        self.assertEqual([c.args[0].rsplit("/", 1)[1] for c in self.post.call_args_list], ["responses", "completions", "completions"])

    def test_busy_interface_is_tried_once_more(self):
        good = (200, {"choices": [{"message": {"content": "好"}}]}, "")
        with patch("ai_client.RETRY_AFTER", 0):
            self.post.side_effect = [(503, {}, ""), good]
            self.assertEqual(self.agent(protocol="openai-chat")[1]["text"], "好")
            self.post.side_effect = [(502, {}, ""), (200, {"output": [{"type": "message", "content": [{"type": "output_text", "text": "好"}]}]}, "")]
            turns = [{"raw": [], "results": [{"id": "c1", "output": "{}"}]}]
            self.assertEqual(self.agent(protocol="openai-responses", turns=turns)[1]["text"], "好")
            self.post.reset_mock()
            self.post.side_effect = [(503, {}, ""), (503, {}, "")]
            self.assertEqual(self.agent(protocol="openai-chat")[0], 502)
            self.assertEqual(self.post.call_count, 2)

    def test_agent_errors_are_told_apart(self):
        self.post.side_effect = [(404, {}, ""), (400, {"error": "secret-text"}, "")]
        status, body = self.agent()
        self.assertEqual((status, body["error"]["code"]), (422, "tools_unsupported"))
        self.post.side_effect = [(401, {"error": "secret-text"}, "")]
        ai_client._works_with.clear()
        ai_client._responses_ok.clear()
        ai_client._efforts.clear()
        status, body = self.agent()
        self.assertEqual((status, body["error"]["code"]), (502, "upstream_failed"))
        self.assertIn("密钥", body["error"]["message"])
        self.assertNotIn("secret-text", json.dumps(body))

    def test_agent_input_is_checked(self):
        for bad in ({"tools": [TOOL] * 25}, {"tools": [{**TOOL, "name": "a b"}]}, {"turns": [{"raw": ["x"], "results": []}]}, {"messages": []},
                    {"messages": [{"role": "system", "text": "x"}]}, {"protocol": "x"}, {"turns": [{"raw": [], "results": [{"id": "1"}]}]}):
            self.assertEqual(self.agent(**bad)[0], 400, bad)
        self.assertEqual(self.request("POST", "agent", {}, user="")[0], 401)
        self.post.assert_not_called()

    def test_polish_by_task_keeps_marks_and_pictures(self):
        prompts = {}
        for task in ("draw", "restyle", "edit"):
            ai_client._works_with.clear()
            ai_client._responses_ok.clear()
            ai_client._efforts.clear()
            self.post.side_effect = [(200, {"output": [{"type": "message", "content": [{"type": "output_text", "text": "写好〔图1〕"}]}]}, "")]
            status, _ = self.request("POST", "polish", {"text": "把〔图1〕变成水彩", "styleName": "水墨", "modelKey": "public::chat", "task": task, "images": [IMAGE]})
            self.assertEqual(status, 200)
            sent = self.post.call_args.args[2]["input"]
            prompts[task] = sent[0]["content"]
            self.assertIn("〔图1〕", prompts[task])
            self.assertEqual("水墨" in sent[-1]["content"][0]["text"], task == "draw")
            self.assertEqual(sent[-1]["content"][1]["image_url"], IMAGE)
        self.assertEqual(len(set(prompts.values())), 3)
        self.assertEqual(self.request("POST", "polish", {"text": "x", "modelKey": "public::chat", "task": "bad"})[0], 400)

    def test_session_keeps_steps(self):
        sid = self.session()
        steps = [{"text": "放了一张卡片", "ok": True}]
        self.request("PUT", f"sessions/{sid}", {"messages": [{"id": "m", "role": "assistant", "text": "好", "steps": steps}]})
        got = self.request("GET", f"sessions/{sid}")[1]["session"]
        self.assertEqual(got["messages"][0]["steps"], steps)


if __name__ == "__main__":
    unittest.main()
