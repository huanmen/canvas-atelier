import unittest

from workflows import build_comfy_prompt, build_moss_edit, clean_edit_prompt


class TestMossEdit(unittest.TestCase):
    def test_edit_graph_uses_verified_nodes_and_keeps_source_size(self):
        graph = build_moss_edit("只把头巾换成白色亚麻", "ref.png", seed=7)
        self.assertEqual(graph["6"]["inputs"]["lora_name"], "moss_image_edit_lora_rank_64_bf16.safetensors")
        self.assertEqual(graph["9"]["inputs"]["vae_name"], "flux2-vae_small.safetensors")
        self.assertEqual(graph["10"]["class_type"], "TextEncodeMOSSImageEdit")
        self.assertEqual(graph["10"]["inputs"]["prompt"], "只把头巾换成白色亚麻")
        self.assertEqual(graph["4"]["inputs"]["width"], ["3", 0])
        self.assertEqual(graph["12"]["inputs"]["steps"], 30)
        self.assertEqual(graph["12"]["inputs"]["cfg"], 4.0)
        self.assertEqual(graph["12"]["inputs"]["denoise"], 1.0)

    def test_mask_pins_everything_outside_the_selection(self):
        plain, graph = build_moss_edit("换成藤篮", "ref.png", seed=7), build_moss_edit("换成藤篮", "ref.png", seed=7, mask_filename="mask.png")
        latent = graph[graph["12"]["inputs"]["latent_image"][0]]
        self.assertEqual(latent["class_type"], "SetLatentNoiseMask")
        source = graph[latent["inputs"]["samples"][0]]
        self.assertEqual((source["class_type"], source["inputs"]["pixels"]), ("VAEEncode", ["2", 0]))
        mask = graph[latent["inputs"]["mask"][0]]
        self.assertEqual(mask["class_type"], "ImageToMask")
        scaled = graph[mask["inputs"]["image"][0]]
        self.assertEqual((scaled["inputs"]["width"], scaled["inputs"]["height"]), (["3", 0], ["3", 1]))
        self.assertEqual(graph[scaled["inputs"]["image"][0]]["inputs"]["image"], "mask.png")
        self.assertNotIn("EmptyFlux2LatentImage", [n["class_type"] for n in graph.values()])
        for node in graph.values():
            for value in node["inputs"].values():
                if isinstance(value, list):
                    self.assertIn(value[0], graph)
        same = {k: v for k, v in graph["12"]["inputs"].items() if k != "latent_image"}
        self.assertEqual(same, {k: v for k, v in plain["12"]["inputs"].items() if k != "latent_image"})
        self.assertIn("EmptyFlux2LatentImage", [n["class_type"] for n in plain.values()])

    def test_labels_are_removed_before_the_model_sees_the_prompt(self):
        text = clean_edit_prompt("把第1张参考图「少女」的衣服换成黑裙\n第1张参考图是「少女」，参考强度 60%")
        self.assertEqual(text, "把的衣服换成黑裙")
        self.assertNotIn("参考强度", text)
        self.assertNotIn("第1张", text)

    def test_glued_chinese_mention_is_a_real_reference(self):
        # 前端 splitPrompt 会去掉 @参考图1，后端不再用正则误删邮箱。
        self.assertEqual(clean_edit_prompt("把的衣服换成黑裙"), "把的衣服换成黑裙")

    def test_plain_at_signs_and_email_stay(self):
        self.assertEqual(clean_edit_prompt("把@参考图1的衣服换成黑裙"), "把@参考图1的衣服换成黑裙")
        self.assertEqual(clean_edit_prompt("把招牌改成 hello@example.com"), "把招牌改成 hello@example.com")
        self.assertEqual(clean_edit_prompt("@参考图1"), "@参考图1")

    def test_legacy_reference_still_uses_redraw(self):
        graph = build_comfy_prompt("moss", "换成黑裙", ref_filename="ref.png", ref_weight=0.6)
        self.assertTrue(any(node["class_type"] == "VAEEncode" for node in graph.values()))
        self.assertFalse(any(node["class_type"] == "TextEncodeMOSSImageEdit" for node in graph.values()))


if __name__ == "__main__":
    unittest.main()
