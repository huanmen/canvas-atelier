"""等待时间和提前开机。离线检查，不连显卡。"""
import http.client
import json
import threading
import time
from unittest.mock import patch

from test_backend import HTTPTests, server  # 由它先设好临时目录

LIVE = {"state": "downloading", "stage": "download", "wake_progress": 0.6, "boot_left_sec": 73.4, "idle_left_sec": None, "fetching": None,
        "your_queued": 2, "your_jobs": [{"id": "g1", "client_prompt_id": "p1", "ahead": 1, "eta_s": 130, "late": False},
                                        {"id": "g2", "client_prompt_id": "p2", "ahead": 2, "eta_s": 151, "late": False}]}

REAL_COMFY = server.comfy_request


class WaitingTests(HTTPTests):
    def reply(self, body, status=200):
        self.comfy.side_effect = None
        self.comfy.return_value = (status, json.dumps(body).encode(), "application/json")

    def job(self, id, source="shared", user="u1", **extra):
        return server.DB.create_job(user, {"id": id, "canvasId": "own", "nodeId": "n1", "styleId": "portrait", "source": source, "modelLabel": "Krea 2",
                                           "ratio": "1:1", "prompt": "猫", "status": "queued", "progress": 0.05, **extra})

    def test_waits_are_matched_to_own_unfinished_jobs(self):
        self.job("j1", comfyJobId="g1")
        self.job("j2", comfyPromptId="p2")
        self.job("j3", comfyJobId="g9")
        self.job("other", user="u2", comfyJobId="g1")
        self.reply(LIVE)
        status, body = self.request("GET", "gpu")
        self.assertEqual((status, body["gpu"]["kind"], body["gpu"]["readyInSec"], body["gpu"]["offInSec"]), (200, "waking", 73, None))
        self.assertEqual(body["waits"], {"j1": {"ahead": 1, "etaSec": 130, "late": False}, "j2": {"ahead": 2, "etaSec": 151, "late": False}})
        server.DB.update_active_job("u1", "j1", status="done")
        self.assertEqual(list(self.request("GET", "gpu")[1]["waits"]), ["j2"])

    def test_download_is_told_only_to_the_job_waiting_for_it(self):
        self.job("j1", comfyJobId="g1")
        self.job("j2", comfyJobId="g2")
        rows = [{"id": "g1", "ahead": 0, "eta_s": 60}, {"id": "g2", "ahead": 1, "eta_s": 90}]
        self.reply({"state": "ready", "your_running": True, "boot_left_sec": 0, "fetching": {"done": 4.1, "total": 12.2}, "your_jobs": rows})
        waits = self.request("GET", "gpu")[1]["waits"]
        self.assertEqual(waits["j1"]["download"], {"done": 4.1, "total": 12.2})
        self.assertNotIn("download", waits["j2"])

    def test_older_gateway_without_numbers_still_works(self):
        self.job("j1", comfyJobId="g1")
        self.reply({"state": "ready", "idle_remaining_sec": 500})
        status, body = self.request("GET", "gpu")
        self.assertEqual((status, body), (200, {"gpu": {"kind": "idle", "sleepInSec": 500, "readyInSec": None, "offInSec": None}, "waits": {}}))
        self.reply({"state": "ready", "boot_left_sec": "x", "your_jobs": [None, {"id": "g1", "ahead": True, "eta_s": "soon"}]})
        self.assertEqual(self.request("GET", "gpu")[1]["waits"], {"j1": {"ahead": None, "etaSec": None, "late": False}})

    def test_gpu_that_cannot_start_is_reported_with_the_reason(self):
        self.job("j1", comfyJobId="g1")
        self.reply({**LIVE, "state": "sleeping", "down": {"reason": "no_stock", "retry_in": 240}})
        status, body = self.request("GET", "gpu")
        self.assertEqual((status, body["gpu"]), (200, {"kind": "unavailable", "reason": "谷歌那边暂时没有空闲的显卡", "retryInSec": 240, "canWake": False,
                                                       "readyInSec": None, "offInSec": None}))
        self.assertEqual(body["waits"], {"j1": {"ahead": 1, "etaSec": None, "late": False}})
        for code, words, can in (("monthly_budget", "额度用完", False), ("refused", "管理员", False), ("stuck", "没有开成", True), ("新原因", "暂时开不了", False)):
            self.reply({"state": "sleeping", "down": {"reason": code, "retry_in": None}})
            gpu = self.request("GET", "gpu")[1]["gpu"]
            self.assertIn(words, gpu["reason"])
            self.assertEqual((gpu["kind"], gpu["retryInSec"], gpu["canWake"]), ("unavailable", None, can))
        self.reply({"state": "sleeping", "down": None})
        self.assertEqual(self.request("GET", "gpu")[1]["gpu"]["kind"], "sleeping")

    def test_unreachable_gateway_only_takes_down_the_gpu(self):
        for effect in (OSError("down"), None):
            self.comfy.side_effect = effect
            self.comfy.return_value = (502, b"bad", "text/plain")
            status, body = self.request("GET", "gpu")
            self.assertEqual((status, body["gpu"]["kind"], body["waits"]), (200, "unavailable", {}))
            for path in ("me", "canvases", "jobs", "quota"):
                self.assertEqual(self.request("GET", path)[0], 200, path)

    def test_wake_starts_the_gpu_once(self):
        self.reply({"joined": False, "state": "allocating"}, 202)
        self.assertEqual(self.request("POST", "gpu/wake", {"accelerator": "A100"}), (202, {"started": True, "state": "allocating"}))
        args, kwargs = self.comfy.call_args
        self.assertEqual((args[:2], kwargs["json_body"]), (("POST", "/_gate/wake"), {}))
        self.reply({"joined": True, "state": "installing"})
        self.assertEqual(self.request("POST", "gpu/wake", {})[1]["started"], False)

    def test_unread_body_does_not_leak_into_the_next_request(self):
        self.reply({"joined": False, "state": "allocating"}, 202)
        web = server.ThreadingHTTPServer(("127.0.0.1", 0), server.StudioHandler)
        threading.Thread(target=web.serve_forever, daemon=True).start()
        self.addCleanup(web.server_close)
        self.addCleanup(web.shutdown)
        con = http.client.HTTPConnection(*web.server_address, timeout=10)
        self.addCleanup(con.close)
        head = {"Origin": "https://studio.example.com", "Cookie": "u1", "Content-Type": "application/json"}
        for size in (2, 5000, 200_000):
            for _ in range(2):
                con.request("POST", "/_studio/gpu/wake", body=b"{" + b" " * (size - 2) + b"}", headers=head)
                reply = con.getresponse()
                self.assertEqual((reply.status, json.loads(reply.read())["state"]), (202, "allocating"), size)

    def test_lost_reply_is_sent_again_with_the_same_number(self):
        sent = []

        def gate(method, path, token, **kwargs):
            sent.append(kwargs["json_body"]["prompt_id"])
            if len(sent) in (1, 3, 4):
                raise TimeoutError("slow")
            return 200, json.dumps({"prompt_id": sent[-1]}).encode(), "application/json"
        self.comfy.side_effect = gate
        self.assertEqual(server.submit_graph("t", {}), (200, sent[0]))
        self.assertEqual(sent[0], sent[1])
        with self.assertRaises(TimeoutError):
            server.submit_graph("t", {})
        self.assertEqual((sent[2], sent[2] != sent[0], len(sent)), (sent[3], True, 4))
        self.comfy.side_effect = None
        self.comfy.return_value = (429, b"busy", "text/plain")
        self.assertEqual(server.submit_graph("t", {}), (429, ""))

    def test_gate_calls_carry_no_origin(self):
        """带来源的话，普通成员的取消和开机会被网关当成跨站拒绝（2026-12-25 线上实测）。"""
        with patch.object(server.urllib.request, "urlopen") as opened:
            opened.return_value.__enter__.return_value.status = 200
            REAL_COMFY("POST", "/api/prompt", "t", json_body={})
            for path in ("/_gate/wake", "/_gate/jobs/g1/cancel"):
                REAL_COMFY("POST", path, "t", json_body={})
        self.assertEqual([c.args[0].get_header("Origin") for c in opened.call_args_list], ["https://comfy.example.com", None, None])

    def test_wake_refusals_are_explained(self):
        for reply, status, text in ((({"error": "monthly_budget"}, 409), 409, "这个月"), (({"error": {"code": "monthly_budget", "message": "x"}}, 409), 409, "这个月"),
                                    (({"error": "personal_daily_limit"}, 429), 429, "今天"), (({"error": "forbidden"}, 403), 502, "没有开成"),
                                    (({"joined": True, "state": "stopping"}, 200), 409, "正在关机"), (([], 200), 502, "没有开成")):
            self.reply(*reply)
            got, body = self.request("POST", "gpu/wake", {})
            self.assertEqual(got, status, reply)
            self.assertIn(text, body["error"]["message"])
        self.comfy.side_effect = OSError("down")
        self.assertEqual(self.request("POST", "gpu/wake", {})[0], 502)

    def test_people_without_quota_cannot_wake(self):
        for quota, status in (({"used": 0, "limit": 0}, 403), ({"used": 30, "limit": 30}, 429)):
            with patch.object(server.Members, "quota", return_value={"gpu": quota}):
                self.assertEqual(self.request("POST", "gpu/wake", {})[0], status)
        self.comfy.assert_not_called()

    def test_external_jobs_use_their_own_history(self):
        now = int(time.time() * 1000)
        for i, took in enumerate((20, 30, 90)):
            self.job(f"d{i}", source="ch::m")
            server.DB.update_active_job("u1", f"d{i}", status="done", finishedAt=now)
            with server.DB._conn() as con:
                con.execute("UPDATE jobs SET created_at=?, finished_at=? WHERE id=?", (now - 10**7, now - 10**7 + took * 1000, f"d{i}"))
        for id, source, ago in (("x", "ch::m", 10), ("late", "ch::m", 100), ("new", "ch::other", 5)):
            self.job(id, source=source)
            with server.DB._conn() as con:
                con.execute("UPDATE jobs SET created_at=? WHERE id=?", (now - ago * 1000, id))
        jobs = {j["id"]: j for j in self.request("GET", "jobs")[1]["jobs"]}
        self.assertAlmostEqual(jobs["x"]["etaSec"], 20, delta=2)
        self.assertFalse(jobs["x"]["late"])
        self.assertEqual((jobs["late"]["etaSec"], jobs["late"]["late"]), (3, True))
        self.assertNotIn("etaSec", jobs["new"])
        self.assertNotIn("etaSec", jobs["d0"])
