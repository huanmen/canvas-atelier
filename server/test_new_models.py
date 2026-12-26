"""Qwen Image 2.1、FLUX.2 Klein、Z-Image Turbo。离线检查，不连显卡。"""
import base64
import io
import unittest
from unittest.mock import patch

from PIL import Image, ImageDraw

from test_backend import HTTPTests, IMAGE
from workflows import ANIMA_PREFIX, EDIT_MODELS, SHARED_MODELS, ToolError, build_comfy_prompt, build_control, build_edit, build_zimage


def kinds(graph):
    return [n["class_type"] for n in graph.values()]


class NewModelGraphTests(unittest.TestCase):
    def graphs(self):
        for m in ("qwen", "klein", "zimage", "anima"):
            yield m, build_comfy_prompt(m, "一只猫", "16:9", seed=1)
        for m in EDIT_MODELS:
            if m != "moss":
                yield m + " 换比例", build_edit(m, "换成红色", "ref.png", 1, ratio="16:9")
            yield m + " 改图", build_edit(m, "换成红色", "ref.png", 1)
            yield m + " 局部", build_edit(m, "换成红色", "ref.png", 1, "mask.png")
        yield "qwen 姿势", build_control("qwen", "一只猫", "ref.png", "pose", 1)
        for c in ("pose", "edge", "line"):
            yield c, build_zimage("一只猫", 1, c, "ref.png")

    def test_every_link_resolves_and_no_node_is_left_over(self):
        for name, graph in self.graphs():
            with self.subTest(name):
                used = {v[0] for n in graph.values() for v in n["inputs"].values() if isinstance(v, list)}
                self.assertLessEqual(used, set(graph))
                self.assertEqual({k for k, n in graph.items() if n["class_type"] == "SaveImage"}, set(graph) - used)

    def test_text_to_image_uses_the_chosen_ratio(self):
        for m in ("qwen", "klein", "zimage", "anima"):
            size = next(n["inputs"] for n in build_comfy_prompt(m, "一只猫", "16:9", seed=1).values() if "Empty" in n["class_type"])
            self.assertEqual((size["width"], size["height"]), (1344, 768))

    def test_reference_means_edit_and_mask_locks_the_outside(self):
        for m in ("qwen", "klein"):
            self.assertIn("LoadImage", kinds(build_comfy_prompt(m, "换成红色", ref_filename="ref.png")))
            self.assertNotIn("SetLatentNoiseMask", kinds(build_edit(m, "换成红色", "ref.png")))
            graph = build_edit(m, "换成红色", "ref.png", mask_filename="mask.png")
            self.assertEqual(graph[graph["12"]["inputs"]["latent_image"][0]]["class_type"], "SetLatentNoiseMask")

    def test_zimage_rejects_a_plain_reference_with_a_readable_reason(self):
        with self.assertRaisesRegex(ToolError, "只能用文字生图"):
            build_comfy_prompt("zimage", "一只猫", ref_filename="ref.png")
        for control, ref in (("pose", None), (None, "ref.png"), ("bad", "ref.png")):
            with self.assertRaises(ValueError):
                build_zimage("一只猫", 1, control, ref)

    def test_anima_is_text_only_and_always_asks_for_safe_pictures(self):
        with self.assertRaisesRegex(ToolError, "Anima 动漫 只能用文字生图"):
            build_comfy_prompt("anima", "一只猫", ref_filename="ref.png")
        for text in ("a cat", ANIMA_PREFIX + "a cat"):
            got = [n["inputs"]["text"] for n in build_comfy_prompt("anima", text, seed=1).values() if n["class_type"] == "CLIPTextEncode"]
            self.assertEqual(got, [ANIMA_PREFIX + "a cat"])


class NewModelJobTests(HTTPTests):
    def send(self, style, **extra):
        return self.request("POST", "jobs", {"canvasId": "own", "nodeId": "n1", "styleId": style, "source": "shared", "ratio": "1:1", "prompt": "换成红色", **extra})

    def test_each_edit_model_gets_its_own_graph_and_label(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="ref.png"):
            for style, node in (("qwen", "TextEncodeQwenImage21"), ("klein", "Flux2Scheduler"), ("moss", "TextEncodeMOSSImageEdit")):
                status, body = self.send(style, mode="edit", references=[{"url": IMAGE}])
                self.assertEqual((status, body["job"]["modelLabel"]), (202, SHARED_MODELS[style]))
                self.assertIn(node, kinds(self.comfy.call_args.kwargs["json_body"]["prompt"]))
            status, _ = self.send("qwen", mode="t2i", references=[{"url": IMAGE}])
            self.assertEqual(status, 202)
            self.assertNotIn("LoadImage", kinds(self.comfy.call_args.kwargs["json_body"]["prompt"]))

    def test_edit_can_change_the_ratio(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="ref.png"):
            for style, status in (("qwen", 202), ("klein", 202), ("moss", 400)):
                self.assertEqual(self.send(style, mode="edit", outRatio="16:9", references=[{"url": IMAGE}])[0], status)
                if status == 202:
                    graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
                    self.assertEqual((graph["4"]["inputs"]["width"], graph["4"]["inputs"]["height"]), (1344, 768))
            self.assertEqual(self.send("qwen", mode="edit", outRatio="5:1", references=[{"url": IMAGE}])[0], 400)

    def test_zimage_cannot_edit_and_says_why(self):
        with patch("server.upload_ref_to_comfy", return_value="ref.png"):
            status, body = self.send("zimage", mode="edit", references=[{"url": IMAGE}])
        self.assertEqual(status, 400)
        self.assertIn("Qwen Image 2.1", body["error"]["message"])
        self.comfy.assert_not_called()

    def test_pose_and_line_follow_one_picture(self):
        def data(im):
            b = io.BytesIO()
            im.save(b, "PNG")
            return "data:image/png;base64," + base64.b64encode(b.getvalue()).decode()
        drawing = Image.new("RGB", (400, 300), "white")
        ImageDraw.Draw(drawing).ellipse((60, 40, 340, 260), outline="black", width=5)
        photo = Image.radial_gradient("L").resize((400, 300)).convert("RGB")
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="ref.png"):
            for mode, image, node in (("pose", photo, "SDPoseDrawKeypoints"), ("line", photo, "Canny"), ("line", drawing, "ImageInvert")):
                status, body = self.send("zimage", mode=mode, references=[{"url": data(image)}])
                self.assertEqual((status, body["job"]["modelLabel"]), (202, "Z-Image Turbo"))
                self.assertIn(node, kinds(self.comfy.call_args.kwargs["json_body"]["prompt"]))
            self.send("qwen", mode="pose", references=[{"url": data(photo)}])
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertEqual(graph[graph["10"]["inputs"]["images.image_1"][0]]["class_type"], "SDPoseDrawKeypoints")
            self.comfy.reset_mock()
            one = [{"url": IMAGE}]
            for extra in ({"references": []}, {"references": one * 2}, {"references": one, "maskAssetId": "m"}, {"references": one, "prompt": "第1张参考图「a」"}):
                self.assertEqual(self.send("zimage", mode="pose", **extra)[0], 400)
            self.assertEqual(self.send("qwen", mode="line", references=one)[0], 400)
            self.assertEqual(self.send("klein", mode="pose", references=one)[0], 400)
            blank = self.send("zimage", mode="line", references=[{"url": data(Image.new("RGB", (400, 300), "white"))}])
            self.assertEqual(blank[0], 400)
            self.assertIn("空白", blank[1]["error"]["message"])
        self.comfy.assert_not_called()


if __name__ == "__main__":
    unittest.main()
