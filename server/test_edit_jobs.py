"""Edit-mode job checks. Reuses the offline HTTP fixture and never contacts a GPU."""
import unittest
from unittest.mock import patch

from test_backend import HTTPTests, IMAGE


class EditJobTests(HTTPTests):
    def test_edit_rejects_empty_prompt_and_foreign_reference(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        status, _ = self.request("POST", "jobs", {
            "canvasId": "own", "nodeId": "n1", "styleId": "moss", "source": "shared",
            "mode": "edit", "prompt": "第1张参考图「少女」",
            "references": [{"url": IMAGE, "weight": 60}],
        })
        self.assertEqual(status, 400)
        self.comfy.assert_not_called()
        asset = self.request("POST", "assets", {"dataUrl": IMAGE}, user="u2")[1]["asset"]
        status, _ = self.request("POST", "jobs", {
            "canvasId": "own", "nodeId": "n1", "styleId": "moss", "source": "shared",
            "mode": "edit", "prompt": "换成黑裙",
            "references": [{"assetId": asset["id"], "weight": 60}],
        })
        self.assertEqual(status, 400)
        self.comfy.assert_not_called()

    def test_edit_and_text_modes_send_different_graphs(self):
        self.comfy.side_effect = None
        self.comfy.return_value = (200, b'{"prompt_id":"p"}', "application/json")
        with patch("server.upload_ref_to_comfy", return_value="reference.png"):
            status, _ = self.request("POST", "jobs", {
                "canvasId": "own", "nodeId": "n1", "styleId": "moss", "source": "shared",
                "mode": "edit", "prompt": "把招牌改成 hello@example.com",
                "references": [{"url": IMAGE, "weight": 60}],
            })
            self.assertEqual(status, 202)
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertEqual(graph["10"]["class_type"], "TextEncodeMOSSImageEdit")
            self.assertEqual(graph["10"]["inputs"]["prompt"], "把招牌改成 hello@example.com")
            status, _ = self.request("POST", "jobs", {
                "canvasId": "own", "nodeId": "n1", "styleId": "moss", "source": "shared",
                "mode": "t2i", "prompt": "一只猫",
                "references": [{"url": IMAGE, "weight": 60}],
            })
            self.assertEqual(status, 202)
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertFalse(any(node["class_type"] == "LoadImage" for node in graph.values()))
            status, _ = self.request("POST", "jobs", {
                "canvasId": "own", "nodeId": "n1", "styleId": "portrait", "source": "shared",
                "mode": "t2i", "prompt": "换成黑裙",
                "references": [{"url": IMAGE, "weight": 60}],
            })
            self.assertEqual(status, 202)
            graph = self.comfy.call_args.kwargs["json_body"]["prompt"]
            self.assertTrue(any(node["class_type"] == "LoadImage" for node in graph.values()))


if __name__ == "__main__":
    unittest.main()
