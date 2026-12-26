"""Composite an edit back onto the original image. Pixels outside the mask stay unchanged."""
from __future__ import annotations

import io

from PIL import Image, ImageChops, ImageFilter, ImageOps

MAX_MASK_PIXELS = 16_000_000
CROP_CONTEXT = 0.6      # 选区四周各留出长边的 60%，让模型看得到周围
CROP_MIN_SIDE = 256
CROP_MAX_ASPECT = 3
CROP_FULL_SHARE = 0.7   # 裁剪框已占全图七成以上时直接用整图


def decode_image(data: bytes, mode: str):
    with Image.open(io.BytesIO(data)) as image:
        if image.width * image.height > MAX_MASK_PIXELS:
            raise ValueError("图片像素总数不能超过 1600 万")
        return ImageOps.exif_transpose(image).convert(mode)


def validate_mask(original: bytes, mask: bytes, feather=0) -> int:
    if isinstance(feather, bool) or not isinstance(feather, (int, str)) or not str(feather).isascii() or not str(feather).isdigit():
        raise ValueError("羽化值必须是 0..24 的整数")
    radius = int(feather)
    if not 0 <= radius <= 24:
        raise ValueError("羽化值必须是 0..24 的整数")
    try:
        base = decode_image(original, "RGBA")
        alpha = decode_image(mask, "L")
    except Exception as exc:
        raise ValueError("原图或蒙版无法解码，或图片像素超过 1600 万上限") from exc
    if base.size != alpha.size:
        raise ValueError("蒙版尺寸必须与原图一致")
    if not alpha.getbbox():
        raise ValueError("蒙版为空，请先选择需要编辑的区域")
    return radius


def crop_box(mask: bytes) -> tuple[int, int, int, int]:
    """选区加上周围上下文的范围。模型只看这一块，改动的大小才和选区相称。"""
    alpha = decode_image(mask, "L")
    width, height = alpha.size
    left, top, right, bottom = alpha.getbbox()
    margin = 2 * CROP_CONTEXT * max(right - left, bottom - top)
    w = max(right - left + margin, CROP_MIN_SIDE)
    h = max(bottom - top + margin, CROP_MIN_SIDE)
    w, h = max(w, h / CROP_MAX_ASPECT), max(h, w / CROP_MAX_ASPECT)
    w, h = min(width, round(w)), min(height, round(h))
    if w * h >= CROP_FULL_SHARE * width * height:
        return 0, 0, width, height
    x = min(max(0, round((left + right - w) / 2)), width - w)
    y = min(max(0, round((top + bottom - h) / 2)), height - h)
    return x, y, x + w, y + h


def crop_png(original: bytes, box) -> bytes:
    out = io.BytesIO()
    decode_image(original, "RGBA").crop(tuple(box)).save(out, format="PNG")
    return out.getvalue()


def point_on_image(client_x, client_y, box, width, height):
    x = ((client_x - box["left"]) / box["width"]) * width
    y = ((client_y - box["top"]) / box["height"]) * height
    return (round(x), round(y))


def composite_outside(original, edited, mask):
    out = bytearray(original)
    for i, value in enumerate(mask):
        if value:
            start = i * 4
            out[start:start + 4] = edited[start:start + 4]
    return bytes(out)


def composite_png(original: bytes, edited: bytes, mask: bytes, feather: int = 0, box=None) -> bytes:
    radius = validate_mask(original, mask, feather)
    base = decode_image(original, "RGBA")
    x0, y0, x1, y1 = box or (0, 0, *base.size)
    patch = decode_image(edited, "RGBA")
    if patch.size != (x1 - x0, y1 - y0):
        patch = patch.resize((x1 - x0, y1 - y0), Image.Resampling.LANCZOS)
    result = base.copy()
    result.paste(patch, (x0, y0))
    alpha = decode_image(mask, "L")
    if radius:
        blurred = alpha.filter(ImageFilter.GaussianBlur(radius))
        # 羽化只发生在选区内部，选区外保持 0。
        alpha = ImageChops.darker(alpha, blurred)
    mixed = Image.composite(result, base, alpha)
    out = io.BytesIO()
    mixed.save(out, format="PNG")
    return out.getvalue()
