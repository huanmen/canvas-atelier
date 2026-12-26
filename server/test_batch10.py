"""第 10 批：管理员在网页上管理公益接口。不联网、不碰显卡。"""
import json
import unittest

from test_backend import HTTPTests  # 先导入：它会把数据目录指到临时位置
import server

NEW = {"scope": "public", "name": "公益生图", "protocol": "openai-images", "baseUrl": "https://img.example.com/v1", "apiKey": "fixture-secret",
       "enabled": True, "models": [{"id": "draw-1", "label": "画图一号", "kind": "image", "enabled": True}, {"id": "draw-2", "kind": "image", "enabled": False}]}


class PublicChannels(HTTPTests):
    def add(self, body=NEW):
        status, got = self.request("POST", "channels", body, user="admin")
        self.assertEqual(status, 200)
        self.assertNotIn("fixture-secret", json.dumps(got))
        return got["channel"]

    def seen(self, user="u1"):
        body = self.request("GET", "channels", user=user)[1]
        return body, {m["label"]: m for m in body["imageModels"] if m["scope"] == "public"}

    def test_admin_adds_and_members_only_see_models(self):
        ch = self.add()
        self.assertEqual((ch["scope"], ch["hasApiKey"], ch["baseUrl"]), ("public", True, NEW["baseUrl"]))
        body, models = self.seen()
        self.assertIn("画图一号", models)
        self.assertNotIn("draw-2", models)
        for secret in ("img.example.com", "公益生图", "fixture-secret"):
            self.assertNotIn(secret, json.dumps(body, ensure_ascii=False))
        self.assertEqual(self.request("POST", "channels", NEW)[0], 403)

    def test_uncheck_hides_model_and_keeps_key(self):
        ch = self.add()
        body = {k: v for k, v in ch.items() if k in ("name", "protocol", "enabled", "baseUrl")}
        self.assertEqual(self.request("PUT", f"channels/{ch['id']}", {**body, "models": [{**m, "enabled": False} for m in ch["models"]]}, user="admin")[0], 200)
        self.assertNotIn("画图一号", self.seen()[1])
        saved = server.DB.get_channel_for_user("admin", True, ch["id"], include_secret=True)
        self.assertEqual((saved["scope"], saved["apiKey"]), ("public", "fixture-secret"))

    def test_new_address_needs_new_key(self):
        ch = self.add()
        body = {**NEW, "baseUrl": "https://other.example.com/v1", "apiKey": ""}
        saved = lambda: server.DB.get_channel_for_user("admin", True, ch["id"], include_secret=True)
        self.assertEqual(self.request("PUT", f"channels/{ch['id']}", body, user="admin")[0], 400)
        self.assertEqual((saved()["baseUrl"], saved()["apiKey"]), (NEW["baseUrl"], "fixture-secret"))
        self.assertEqual(self.request("PUT", f"channels/{ch['id']}", {**body, "apiKey": "fixture-other"}, user="admin")[0], 200)
        self.assertEqual((saved()["baseUrl"], saved()["apiKey"]), ("https://other.example.com/v1", "fixture-other"))
        self.assertEqual(self.request("PUT", f"channels/{ch['id']}", {**body, "baseUrl": body["baseUrl"] + "/", "name": "改名"}, user="admin")[0], 200)

    def test_tool_support_is_saved(self):
        ch = self.add({**NEW, "protocol": "openai-chat", "models": [{"id": "talk", "kind": "chat", "enabled": True, "supportsTools": True}, {"id": "plain", "kind": "chat"}]})
        self.assertEqual([m["supportsTools"] for m in ch["models"]], [True, False])

    def test_deleted_seed_does_not_come_back(self):
        seed = [{"id": "seeded", "name": "初始接口", "protocol": "openai-images", "baseUrl": "https://seed.example.com", "apiKey": "k", "models": NEW["models"]}]
        server.DB.seed_public_channels(seed)
        self.assertIn("画图一号", self.seen()[1])
        self.assertEqual(self.request("DELETE", "channels/seeded")[0], 403)
        self.assertEqual(self.request("DELETE", "channels/seeded", user="admin")[0], 200)
        server.DB.seed_public_channels(seed)
        self.assertNotIn("画图一号", self.seen()[1])


def load_tests(loader, _tests, _pattern):
    return loader.loadTestsFromTestCase(type("Only", (PublicChannels,), {n: None for n in dir(HTTPTests) if n.startswith("test_")}))


if __name__ == "__main__":
    unittest.main()
