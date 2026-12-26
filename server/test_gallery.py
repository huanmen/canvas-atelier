"""作品库、我的模板、一次出几张和新比例。显卡网关是本机假的，不连外网。"""
import json
import re
import time
import unittest
from unittest.mock import patch
from urllib.parse import quote

from test_backend import HTTPTests, IMAGE, red_png, server  # 由它先设好临时目录
import gallery
import members
import workflows

DAY = 24 * 3600 * 1000


class FakeGate:
    """只应答作品库和提交任务用到的接口。"""
    def __init__(self):
        self.who = {"fixture-only": "u1@x", "u2-token": "u2@x", "admin-token": "admin@x"}
        self.jobs, self.deleted, self.graphs, self.calls = [], [], [], []
        self.down, self.accept, self.refuse_delete = False, 99, False

    def add(self, email, prompt="网关里的旧图", **extra):
        n = len(self.jobs)
        job = {"id": f"gj{n}", "client_prompt_id": f"p{n}", "submitted_by": email, "status": "completed", "prompt_text": prompt,
               "created_at": 1000 + n, "finished_at": 1000 + n, "outputs": [{"id": f"img{n}", "mime": "image/png"}], **extra}
        self.jobs.insert(0, job)
        return job

    def __call__(self, method, path, token, *, json_body=None, **_):
        self.calls.append((method, path))
        if self.down:
            raise OSError("down")
        email = self.who[token]
        ok = lambda data: (200, json.dumps(data).encode(), "application/json")
        if path == "/_gate/live":
            return ok({"you": {"email": email}})
        if path == "/upload/image":
            return ok({"name": "up.png"})
        if path == "/api/prompt":
            if len(self.graphs) >= self.accept:
                return 429, b"{}", ""
            self.graphs.append(json_body["prompt"])
            job = self.add(email, status="queued", outputs=[])
            return ok({"prompt_id": job["client_prompt_id"]})
        if path.startswith("/_gate/archive/assets/"):
            return 200, red_png(), "image/png"
        if method == "DELETE":
            if self.refuse_delete:
                return 409, b"{}", ""
            jid = re.fullmatch(r"/_gate/jobs/(\w+)\?delete_files=1", path)[1]
            self.deleted.append(jid)
            self.jobs = [j for j in self.jobs if j["id"] != jid]
            return ok({})
        limit, offset = (int(re.search(k + r"=(\d+)", path)[1]) if k + "=" in path else 0 for k in ("limit", "offset"))
        seen = self.jobs if token == "admin-token" else [j for j in self.jobs if j["submitted_by"] == email]
        return ok({"jobs": seen[offset:offset + limit]})

    def finish(self):
        for j in self.jobs:
            if j["status"] == "queued":
                j.update(status="completed", finished_at=time.time(), outputs=[{"id": "out_" + j["id"], "mime": "image/png"}])


class GalleryTests(HTTPTests):
    def setUp(self):
        super().setUp()
        server.SECRETS = {"comfy_tokens": {"u1": "fixture-only", "u2": "u2-token", "admin": "admin-token"}}
        self.fake = FakeGate()
        self.comfy.side_effect = self.fake

    def draw(self, user="u1", **extra):
        return self.request("POST", "jobs", {"styleId": "portrait", "ratio": "3:4", "prompt": "一只猫", **extra}, user=user)

    def works(self, query="", user="u1"):
        status, body = self.request("GET", "works" + query, user=user)
        self.assertEqual(status, 200, body)
        return body

    def update(self, ids, user="u1", **what):
        return self.request("POST", "works/update", {"ids": ids, **what}, user=user)

    def age(self, days):
        with server.DB._conn() as con:
            con.execute("UPDATE gallery SET deleted_at = deleted_at - ?", (days * DAY,))

    # ---------- 作品库 ----------
    def test_every_old_work_is_listed_once_and_paged(self):
        for i in range(230):
            self.fake.add("u1@x", f"第 {i} 张")
        page, seen = self.works(), []
        self.assertEqual((page["total"], len(page["works"])), (230, 60))
        while True:
            seen += [w["id"] for w in page["works"]]
            if not page["next"]:
                break
            page = self.works("?cursor=" + page["next"])
        self.assertEqual((len(seen), len(set(seen))), (230, 230))
        self.assertEqual(seen[0], "l4_img229")
        self.fake.calls.clear()
        self.works()
        self.assertEqual(sum("/_gate/jobs?" in p for _, p in self.fake.calls), 1)  # 第二次只看最近的

    def test_admin_only_sees_own_works(self):
        self.fake.add("u1@x", "朋友的图")
        self.fake.add("admin@x", "管理员的图")
        self.assertEqual([w["prompt"] for w in self.works(user="admin")["works"]], ["管理员的图"])
        self.assertEqual([w["prompt"] for w in self.works()["works"]], ["朋友的图"])

    def test_own_job_keeps_its_settings_even_if_works_is_read_first(self):
        self.draw(templateId="image_krea2_turbo_t2i", ratio="9:16")
        self.fake.finish()
        work = self.works()["works"][0]  # 这时任务表还没同步
        job = self.request("GET", "jobs")[1]["jobs"][0]
        self.assertEqual((work["jobId"], work["ratio"], work["templateId"], work["prompt"]), (job["id"], "9:16", "image_krea2_turbo_t2i", "一只猫"))
        self.assertEqual((job["templateId"], self.works()["total"]), ("image_krea2_turbo_t2i", 1))

    def test_masked_raw_result_is_hidden(self):
        job = self.fake.add("u1@x")
        server.DB.create_job("u1", {"id": "j_mask", "isMask": True, "comfyJobId": job["id"], "comfyPromptId": job["client_prompt_id"], "status": "done"})
        self.assertEqual(self.works()["works"], [])

    def test_search_star_and_filters(self):
        for text in ("雨后的江南 100% 石桥", "戴 斗笠 的旅人", "A Red Fox"):
            self.fake.add("u1@x", text)
        self.works()
        find = lambda q: [w["prompt"] for w in self.works("?q=" + quote(q))["works"]]
        self.assertEqual(find("江南 石桥"), ["雨后的江南 100% 石桥"])
        self.assertEqual(find("red fox"), ["A Red Fox"])
        self.assertEqual(find("100%"), ["雨后的江南 100% 石桥"])
        self.assertEqual(find("%"), ["雨后的江南 100% 石桥"])
        self.assertEqual(find("没有的词"), [])
        self.assertEqual(self.update(["l4_img0"], starred=True)[1], {"changed": 1})
        self.assertEqual([w["id"] for w in self.works("?view=starred")["works"]], ["l4_img0"])
        self.assertTrue(next(w for w in self.works()["works"] if w["id"] == "l4_img0")["starred"])
        self.update(["l4_img0"], starred=False)
        self.assertEqual(self.works("?view=starred")["total"], 0)
        self.assertEqual(self.request("GET", "works?view=other")[0], 400)

    def test_works_survive_gate_outage(self):
        self.fake.add("u1@x")
        self.works()
        self.fake.down = True
        self.assertEqual(self.works()["total"], 1)

    def test_others_cannot_touch_my_works(self):
        self.fake.add("u1@x")
        self.works()
        self.assertEqual(self.update(["l4_img0"], user="u2", deleted=True)[0], 404)
        self.assertEqual(self.works()["total"], 1)
        self.assertEqual(self.works(user="u2")["total"], 0)

    def test_bad_update_is_refused(self):
        for body in ({}, {"ids": []}, {"ids": ["a"]}, {"ids": [1], "starred": True}, {"ids": ["a"] * 501, "deleted": True}, {"ids": "a", "deleted": True}):
            self.assertEqual(self.request("POST", "works/update", body)[0], 400, body)

    # ---------- 回收站 ----------
    def test_trash_restore_and_expiry(self):
        self.fake.add("u1@x", "要删的")
        self.fake.add("u1@x", "留着的")
        self.works()
        self.assertEqual(self.update(["l4_img0"], deleted=True)[0], 200)
        self.assertEqual([w["prompt"] for w in self.works()["works"]], ["留着的"])
        [gone] = self.works("?view=trash")["works"]
        self.assertAlmostEqual(gone["expiresAt"] / 1000, time.time() + 3 * 86400, delta=30)
        self.assertEqual(server.gallery().sweep(), 0)  # 没到期不清
        self.assertEqual(self.update(["l4_img0"], deleted=False)[0], 200)
        self.assertEqual(self.works()["total"], 2)
        self.update(["l4_img0"], deleted=True)
        self.age(3)
        self.assertEqual(self.works("?view=trash")["works"], [])
        self.assertEqual(self.update(["l4_img0"], deleted=False)[0], 404)  # 过期不能恢复
        self.assertEqual(server.gallery().sweep(), 1)
        self.assertEqual(self.fake.deleted, ["gj0"])
        self.assertEqual([w["prompt"] for w in self.works()["works"]], ["留着的"])

    def test_deleting_again_does_not_extend_the_time(self):
        self.fake.add("u1@x")
        self.works()
        self.update(["l4_img0"], deleted=True)
        self.age(2)
        self.update(["l4_img0"], deleted=True)
        self.assertLess(self.works("?view=trash")["works"][0]["expiresAt"] / 1000, time.time() + 86400 + 30)

    def test_local_file_and_job_are_cleaned(self):
        (server.WORKS_DIR / "u1").mkdir()
        file = server.WORKS_DIR / "u1" / "w1.png"
        file.write_bytes(red_png())
        server.DB.create_work("u1", {"id": "w1", "relpath": "u1/w1.png", "prompt": "外部接口画的"})
        server.DB.create_job("u1", {"id": "j1", "source": "mine::draw", "status": "done", "workId": "w1", "imageUrl": "/_studio/works/w1/file"})
        [work] = self.works()["works"]
        self.assertEqual((work["id"], work["jobId"]), ("w1", "j1"))
        self.assertEqual(self.request_raw("works/w1/file?view=1")[0], 200)
        self.update(["w1"], deleted=True)
        self.age(4)
        self.assertEqual(server.gallery().sweep(), 1)
        self.assertFalse(file.exists())
        self.assertEqual(self.works()["total"], 0)
        self.assertEqual((self.fake.deleted, server.DB.get_job("u1", "j1")["url"]), ([], None))

    def request_raw(self, path):
        import http.client
        if not self.http:
            self.skipTest("需要本机端口")
        conn = http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=10)
        conn.request("GET", "/_studio/" + path, headers={"Cookie": "u1", "Connection": "close"})
        r = conn.getresponse()
        return r.status, r.read()

    def test_image_still_on_a_canvas_is_kept(self):
        self.fake.add("u1@x")
        self.works()
        url = "/_studio/comfy-asset/img0"
        server.DB.upsert_canvas("u1", {"id": "own", "nodes": [{"id": "n", "result": {"url": url}}]})
        self.update(["l4_img0"], deleted=True)
        self.age(4)
        self.assertEqual((server.gallery().sweep(), self.fake.deleted), (0, []))
        self.assertEqual(self.works()["total"] + self.works("?view=trash")["total"], 0)  # 作品里已经看不到
        server.DB.upsert_canvas("u1", {"id": "own", "nodes": []})
        self.assertEqual((server.gallery().sweep(), self.fake.deleted), (1, ["gj0"]))

    def test_one_of_several_images_in_a_job_waits_for_the_rest(self):
        """节点编辑器里一个任务可以出好几张，网关那边只能一起删。"""
        self.fake.add("u1@x", outputs=[{"id": f"m{i}", "mime": "image/png"} for i in range(3)])
        self.request("GET", "works")
        month = int(time.time() * 1000) + 30 * DAY
        self.request("POST", "works/update", {"ids": ["l4_m0", "l4_m1"], "deleted": True})
        with patch.object(gallery.time, "time", return_value=month / 1000):
            self.assertEqual((server.gallery().sweep(), self.fake.deleted), (2, []))
        self.assertEqual([w["id"] for w in self.request("GET", "works")[1]["works"]], ["l4_m2"])
        self.request("POST", "works/update", {"ids": ["l4_m2"], "deleted": True})
        with patch.object(gallery.time, "time", return_value=month / 1000):
            self.assertEqual((server.gallery().sweep(), self.fake.deleted), (1, ["gj0"]))

    def test_many_new_images_since_last_visit_are_all_found(self):
        self.fake.add("u1@x")
        self.request("GET", "works")
        for _ in range(230):
            self.fake.add("u1@x")
        self.assertEqual(self.request("GET", "works")[1]["total"], 231)

    def test_failed_purge_is_retried(self):
        self.fake.add("u1@x")
        self.works()
        self.update(["l4_img0"], deleted=True)
        self.age(4)
        self.fake.refuse_delete = True
        self.assertEqual(server.gallery().sweep(), 0)
        self.fake.down, self.fake.refuse_delete = True, False
        self.assertEqual(server.gallery().sweep(), 0)
        self.fake.down = False
        self.assertEqual(server.gallery().sweep(), 1)

    # ---------- 一次出几张 ----------
    def test_four_images_are_four_jobs_with_different_seeds(self):
        status, body = self.draw(count=4)
        self.assertEqual((status, len(body["jobs"]), body["warning"]), (202, 4, None))
        self.assertEqual(len({j["id"] for j in body["jobs"]}), 4)
        seeds = {json.dumps([n["inputs"].get("seed", n["inputs"].get("noise_seed")) for n in g.values()]) for g in self.fake.graphs}
        self.assertEqual(len(seeds), 4)
        for bad in (0, 5, "2", True, 1.5):
            self.assertEqual(self.draw(count=bad)[0], 400, bad)
        self.assertEqual(self.draw()[1]["job"]["status"], "queued")

    def test_partial_submit_is_reported_and_quota_released(self):
        self.fake.accept = 2
        status, body = self.draw(count=4)
        self.assertEqual((status, len(body["jobs"])), (202, 2))
        self.assertIn("只排上了 2 张", body["warning"])
        self.assertEqual(self.draw(count=2)[0], 429)
        self.assertFalse(any(members._pending.values()))
        self.assertEqual(members.Members.used_today(server.members(), "u1")["gpu"], 2)

    def test_quota_counts_every_image(self):
        server.members()._save({"id": "u1", "username": "u1"}, gpu_daily=5)
        self.assertEqual(self.draw(count=4)[0], 202)
        status, body = self.draw(count=2)
        self.assertEqual((status, body["error"]["code"]), (429, "quota_short"))
        self.assertIn("还能画 1 张", body["error"]["message"])
        self.assertEqual([self.draw()[0], self.draw()[0]], [202, 429])
        self.assertFalse(any(members._pending.values()))

    def test_tool_ignores_count(self):
        asset = self.request("POST", "assets", {"dataUrl": IMAGE})[1]["asset"]
        self.assertEqual(len(self.draw(mode="upscale", count=4, references=[{"assetId": asset["id"]}])[1]["jobs"]), 1)

    def test_external_count(self):
        server.DB.upsert_channel("u1", False, {**self.channel, "id": "mine", "scope": "personal", "protocol": "openai-images", "models": [{"id": "draw", "kind": "image", "enabled": True}]})
        with patch("server.call_external_image", return_value=(red_png(), "image/png")):
            _, body = self.draw(source="mine::draw", count=2, ratio="2:3")
            self.assertEqual(len(body["jobs"]), 2)
            for _ in range(100):
                if self.works()["total"] == 2:
                    break
                time.sleep(0.02)
        self.assertEqual({w["jobId"] for w in self.works()["works"]}, {j["id"] for j in body["jobs"]})

    def test_new_ratios(self):
        for sizes in (workflows.KREA_SIZES, workflows.ANYTHING_SIZES):
            for ratio, (w, h) in sizes.items():
                a, b = map(int, ratio.split(":"))
                self.assertLess(abs(w / h / (a / b) - 1), 0.05, ratio)
                self.assertEqual((w % 8, h % 8), (0, 0))
        for style in ("portrait", "anime-avatar", "moss", "qwen", "klein", "zimage", "anima"):
            tall = json.dumps(workflows.build_comfy_prompt(style, "猫", ratio="9:16"))
            w, h = (workflows.ANYTHING_SIZES if style == "anime-avatar" else workflows.KREA_SIZES)["9:16"]
            self.assertIn(f'"width": {w}, "height": {h}', tall, style)

    # ---------- 我的模板 ----------
    CARD = {"styleId": "qwen", "source": "shared", "mode": "edit", "ratio": "3:4", "outRatio": "9:16", "prompt": "参考 @参考图 换成雪景", "needsRef": True, "secret": "x"}

    def save(self, user="u1", **extra):
        self.fake.add(f"{user}@x")
        self.works(user=user)
        return self.request("POST", "my-templates", {"name": "雪景", "image": f"/_studio/comfy-asset/{self.fake.jobs[0]['outputs'][0]['id']}", "card": self.CARD, **extra}, user=user)

    def test_template_is_private_by_default(self):
        status, body = self.save()
        self.assertEqual(status, 200, body)
        [t] = body["templates"]
        self.assertEqual((t["name"], t["mine"], t["shared"], t["card"]["outRatio"], t["card"]["needsRef"]), ("雪景", True, False, "9:16", True))
        self.assertNotIn("secret", t["card"])
        self.assertEqual(self.request("GET", "my-templates", user="u2")[1]["templates"], [])
        self.assertEqual(self.request("GET", f"my-templates/{t['id']}/preview", user="u2")[0], 404)
        for method, data in (("PUT", {"name": "改"}), ("DELETE", None)):
            self.assertEqual(self.request(method, f"my-templates/{t['id']}", data, user="u2")[0], 404)
        self.assertEqual(self.request_raw(f"my-templates/{t['id']}/preview")[1][8:12], b"WEBP")
        self.assertEqual(self.request("PUT", f"my-templates/{t['id']}", {"name": "大雪"})[1]["templates"][0]["name"], "大雪")
        self.assertEqual(self.request("DELETE", f"my-templates/{t['id']}")[1]["templates"], [])
        self.assertEqual(list((server.DATA_DIR / "templates").glob(t["id"] + "*")), [])

    def test_only_admin_can_share(self):
        self.assertEqual(self.save(shared=True)[0], 403)
        t = self.save()[1]["templates"][0]
        self.assertEqual(self.request("PUT", f"my-templates/{t['id']}", {"shared": True})[0], 403)
        t = self.save("admin", shared=True, card={**self.CARD, "source": "boss::draw", "mode": "", "params": {"quality": "high"}})[1]["templates"][0]
        [seen] = [x for x in self.request("GET", "my-templates", user="u2")[1]["templates"]]
        self.assertEqual((seen["id"], seen["mine"], seen["card"]["source"], seen["card"]["params"]), (t["id"], False, "shared", {}))  # 管理员自己的接口别人用不了
        self.assertEqual(self.request("PUT", f"my-templates/{t['id']}", {"name": "改"}, user="u2")[0], 404)
        self.request("PUT", f"my-templates/{t['id']}", {"shared": False}, user="admin")
        self.assertEqual(self.request("GET", "my-templates", user="u2")[1]["templates"], [])

    def test_bad_template_is_refused(self):
        for extra in ({"name": " "}, {"image": "/_studio/comfy-asset/../x"}, {"image": "https://example.com/a.png"}, {"card": {**self.CARD, "styleId": "nope"}},
                      {"card": {**self.CARD, "ratio": "5:1"}}, {"card": {**self.CARD, "prompt": ""}}, {"card": None}):
            self.assertEqual(self.save(**extra)[0], 400, extra)

    def test_stars_are_personal(self):
        self.assertEqual(self.request("PUT", "template-stars", {"id": "civ-1", "on": True})[1]["stars"], ["civ-1"])
        self.request("PUT", "template-stars", {"id": "civ-1", "on": True})
        self.assertEqual(self.request("GET", "my-templates", user="u2")[1]["stars"], [])
        self.assertEqual(self.request("PUT", "template-stars", {"id": "civ-1", "on": False})[1]["stars"], [])
        self.assertEqual(self.request("PUT", "template-stars", {"id": "civ-1"})[0], 400)

    def test_purging_a_member_clears_library(self):
        self.save()
        self.request("PUT", "template-stars", {"id": "civ-1", "on": True})
        server.members()._purge_local("u1")
        with server.DB._conn() as con:
            for table in ("gallery", "gallery_users", "my_templates", "template_stars"):
                self.assertEqual(con.execute(f"SELECT COUNT(*) FROM {table} WHERE user_id = 'u1'").fetchone()[0], 0, table)
        self.assertEqual(self.request("GET", "my-templates")[1]["templates"], [])


for name in dir(HTTPTests):  # 只借用搭好的环境，不重跑它的用例
    if name.startswith("test_"):
        setattr(GalleryTests, name, None)

if __name__ == "__main__":
    unittest.main()
