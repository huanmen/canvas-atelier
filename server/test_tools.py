"""高清放大和抠图。离线检查，不连显卡。"""
import base64
import io
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image

from test_backend import HTTPTests, server  # 由它先设好临时目录
from workflows import build_cutout, build_upscale, upscale_multiplier


def picture(w, h):
    out = io.BytesIO()
    Image.new("RGB", (w, h), "red").save(out, "PNG")
    return "data:image/png;base64," + base64.b64encode(out.getvalue()).decode()


class ToolGraphTests(unittest.TestCase):
    def test_links_all_resolve(self):
        for graph in (build_upscale("a.png", 2, seed=1), build_cutout("a.png")):
            for node in graph.values():
                for value in node["inputs"].values():
                    if isinstance(value, list):
                        self.assertIn(value[0], graph)

    def test_result_never_exceeds_4096(self):
        self.assertEqual(upscale_multiplier(1024, 768, 2), 2)
        self.assertEqual(upscale_multiplier(1024, 768, 4), 4)
        self.assertEqual(upscale_multiplier(2048, 1000, 4), 2)
        for w, h in ((4096, 100), (3900, 3900)):
            with self.assertRaises(ValueError):
                upscale_multiplier(w, h, 2)
        for bad in (3, 0, "2"):
            with self.assertRaises(ValueError):
                upscale_multiplier(100, 100, bad)


class ToolJobTests(HTTPTests):
    def send(self, **extra):
        return self.request("POST", "jobs", {"canvasId": "own", "nodeId": "n1", "styleId": "moss", "source": "shared", "ratio": "1:1", "prompt": "", **extra})

    def test_upscale_and_cutout_need_no_prompt(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="ref.png"):
            status, body = self.send(mode="upscale", factor=4, references=[{"url": picture(1500, 1000)}])
            self.assertEqual((status, body["job"]["modelLabel"], body["job"]["prompt"]), (202, "SeedVR2", "高清放大 4 倍"))
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertAlmostEqual(graph["3"]["inputs"]["resize_type.multiplier"], 4096 / 1500, places=3)
            status, body = self.send(mode="cutout", references=[{"url": picture(64, 64)}])
            self.assertEqual((status, body["job"]["modelLabel"]), (202, "BiRefNet v2"))
            self.assertEqual(self.comfy.call_args.kwargs["json_body"]["prompt"]["3"]["class_type"], "RemoveBackground")

    def test_preview_route_serves_webp_and_download_stays_original(self):
        raw = base64.b64decode(picture(2000, 1000).split(",")[1])
        self.comfy.side_effect = None
        self.comfy.return_value = (200, raw, "image/png")
        with patch("server.DATA_DIR", server.ASSETS_DIR.parent):
            status, small = self.request("GET", "comfy-asset/abc?view=1")
            self.assertEqual((status, Image.open(io.BytesIO(small)).size), (200, (1600, 800)))
            self.assertEqual(self.request("GET", "comfy-asset/abc"), (200, raw))
            self.comfy.return_value = (404, b"", "text/plain")
            self.assertEqual(self.request("GET", "comfy-asset/abc?view=1")[0], 200)  # 已存着
            self.assertEqual(self.request("GET", "comfy-asset/abc?view=1", user="u2")[0], 404)

    def test_bad_requests_never_reach_the_gpu(self):
        one = [{"url": picture(64, 64)}]
        for extra in ({"mode": "upscale"}, {"mode": "cutout", "references": one * 2}, *({"mode": "upscale", "factor": bad, "references": one} for bad in (3, 0, False, "", [], None)),
                      {"mode": "upscale", "references": [{"url": picture(4096, 10)}]}, {"mode": "cutout", "source": "ch::m", "references": one}):
            self.assertEqual(self.send(**extra)[0], 400, extra)
        self.comfy.assert_not_called()
        self.assertIn("4096", self.send(mode="upscale", references=[{"url": picture(4096, 10)}])[1]["error"]["message"])  # 原因要说清楚


class PreviewTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        out = io.BytesIO()
        Image.new("RGBA", (3000, 2000), (255, 0, 0, 90)).save(out, "PNG")
        cls.png = out.getvalue()

    def setUp(self):
        self.enterContext(patch("server.DATA_DIR", Path(self.enterContext(tempfile.TemporaryDirectory()))))

    def test_preview_is_small_transparent_and_fetched_once(self):
        load = Mock(return_value=(self.png, "image/png"))
        with ThreadPoolExecutor(4) as pool:
            got = list(pool.map(lambda _: server.preview_of("u1", "comfy/a", load), range(4)))
        self.assertEqual((load.call_count, len(set(got))), (1, 1))
        im = Image.open(io.BytesIO(got[0][0]))
        self.assertEqual((got[0][1], im.size, im.mode, im.getpixel((5, 5))[3]), ("image/webp", (1600, 1067), "RGBA", 90))
        self.assertEqual(server._view_locks, {})
        # 别的账号不能用这份缓存
        self.assertIsNone(server.preview_of("u2", "comfy/a", lambda: None))

    def test_unreadable_image_falls_back_to_original(self):
        self.assertEqual(server.preview_of("u1", "comfy/b", lambda: (b"not an image", "image/png")), (b"not an image", "image/png"))
        self.assertFalse(list((server.DATA_DIR / "views").glob("*")) if (server.DATA_DIR / "views").exists() else [])

    def test_failed_fetch_is_not_remembered(self):
        self.assertIsNone(server.preview_of("u1", "comfy/c", lambda: None))
        self.assertIsNotNone(server.preview_of("u1", "comfy/c", lambda: (self.png, "image/png")))


if __name__ == "__main__":
    unittest.main()
