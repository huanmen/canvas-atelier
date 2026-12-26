import unittest

import io

from PIL import Image

from mask_composite import composite_outside, composite_png, point_on_image


class TestMask(unittest.TestCase):
    def test_zoom_keeps_the_same_pixel(self):
        box = {"left": 10, "top": 20, "width": 200, "height": 100}
        self.assertEqual(point_on_image(110, 70, box, 400, 200), (200, 100))

    def test_outside_pixels_stay_original(self):
        original = bytes([1, 2, 3, 255, 4, 5, 6, 255])
        edited = bytes([9, 9, 9, 255, 8, 8, 8, 255])
        mask = bytes([0, 255])
        out = composite_outside(original, edited, mask)
        self.assertEqual(out[:4], original[:4])
        self.assertEqual(out[4:], edited[4:])

    def test_png_composite_keeps_outside_pixels(self):
        original = Image.new("RGBA", (4, 2), (10, 20, 30, 255))
        edited = Image.new("RGBA", (4, 2), (200, 10, 10, 255))
        mask = Image.new("L", (4, 2), 0)
        mask.putpixel((1, 0), 255)
        def blob(image, fmt):
            buf = io.BytesIO()
            image.save(buf, format=fmt)
            return buf.getvalue()
        out = Image.open(io.BytesIO(composite_png(blob(original, "PNG"), blob(edited, "PNG"), blob(mask, "PNG"), feather=2))).convert("RGBA")
        self.assertEqual(out.getpixel((0, 0)), (10, 20, 30, 255))
        self.assertEqual(out.getpixel((3, 1)), (10, 20, 30, 255))
        self.assertNotEqual(out.getpixel((1, 0)), (10, 20, 30, 255))


if __name__ == "__main__":
    unittest.main()
