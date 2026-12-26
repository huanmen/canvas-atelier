"""局部编辑：只把选区附近交给模型，贴回后选区外不变。"""
import io
import unittest
from PIL import Image, ImageDraw
import mask_composite as mc


def encode(im):
    out = io.BytesIO()
    im.save(out, 'PNG')
    return out.getvalue()


def picture(size=(848, 1232)):
    """每个像素颜色都不同，错位一格就能发现。"""
    im = Image.new('RGB', size)
    im.putdata([(x % 256, y % 256, (x // 256) * 16 + y // 256) for y in range(size[1]) for x in range(size[0])])
    return im


def selection(box, size=(848, 1232)):
    im = Image.new('L', size)
    ImageDraw.Draw(im).rectangle((box[0], box[1], box[2] - 1, box[3] - 1), fill=255)
    return im


class CropBox(unittest.TestCase):
    def test_small_selection_gets_context_inside_image(self):
        for sel in ((216, 176, 413, 346), (50, 590, 342, 894), (0, 0, 20, 20), (840, 1220, 848, 1232), (400, 0, 410, 1000)):
            with self.subTest(sel=sel):
                x0, y0, x1, y1 = mc.crop_box(encode(selection(sel)))
                self.assertTrue(0 <= x0 <= sel[0] and 0 <= y0 <= sel[1] and sel[2] <= x1 <= 848 and sel[3] <= y1 <= 1232)
                self.assertGreaterEqual(min(x1 - x0, y1 - y0), 256)
                self.assertLessEqual(max(x1 - x0, y1 - y0) / min(x1 - x0, y1 - y0), 3.01)

    def test_large_selection_uses_whole_image(self):
        self.assertEqual(mc.crop_box(encode(selection((100, 100, 800, 1100)))), (0, 0, 848, 1232))

    def test_tiny_image_uses_whole_image(self):
        self.assertEqual(mc.crop_box(encode(selection((3, 3, 4, 4), (8, 8)))), (0, 0, 8, 8))


class CropRoundTrip(unittest.TestCase):
    def test_pixels_land_in_place(self):
        im, mask = picture(), selection((216, 176, 413, 346))
        box = mc.crop_box(encode(mask))
        crop = Image.open(io.BytesIO(mc.crop_png(encode(im), box)))
        self.assertEqual(crop.size, (box[2] - box[0], box[3] - box[1]))
        self.assertEqual(crop.convert('RGB').getpixel((0, 0)), im.getpixel(box[:2]))
        # 模型原样返回时，成品必须和原图逐像素一致
        same = Image.open(io.BytesIO(mc.composite_png(encode(im), encode(crop), encode(mask), 0, box))).convert('RGB')
        self.assertEqual(same.tobytes(), im.tobytes())
        red = Image.new('RGB', (1024, 960), (255, 0, 0))
        for feather in (0, 4):
            out = Image.open(io.BytesIO(mc.composite_png(encode(im), encode(red), encode(mask), feather, box))).convert('RGB')
            self.assertEqual(out.getpixel((300, 260)), (255, 0, 0))
            outside = Image.composite(im, out, mask)
            self.assertEqual(outside.tobytes(), im.tobytes())


if __name__ == '__main__':
    unittest.main()
