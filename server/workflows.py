"""ComfyUI workflow builders for the 9 Studio Chinese presets on the shared L4.

Every workflow uses ONLY models and nodes already installed in the production
`moss-image` profile on the gateway (Krea 2 Turbo INT8, krea2_darkbrush LoRA,
Anything V5, MOSS Image SFT). Supports both text-to-image and reference-image
(img2img) using verified LoadImage + ImageScale + VAEEncode nodes.
"""
from __future__ import annotations

import random
from typing import Any

# Dimensions per aspect ratio
KREA_SIZES: dict[str, tuple[int, int]] = {
    "1:1": (1024, 1024),
    "3:4": (896, 1152),
    "2:3": (832, 1216),
    "9:16": (768, 1344),
    "4:3": (1152, 896),
    "3:2": (1216, 832),
    "16:9": (1344, 768),
}

ANYTHING_SIZES: dict[str, tuple[int, int]] = {
    "1:1": (512, 512),
    "3:4": (512, 680),
    "2:3": (512, 768),
    "9:16": (432, 768),
    "4:3": (680, 512),
    "3:2": (768, 512),
    "16:9": (768, 432),
}

STYLE_META: dict[str, dict[str, Any]] = {
    "portrait": {"engine": "krea", "lora": False, "prefix": "自然光人像摄影，皮肤质感真实，柔和景深，", "suffix": ""},
    "product": {"engine": "krea", "lora": False, "prefix": "商业电商产品精拍，干净纯色影棚布光，高级质感，", "suffix": ""},
    "poster": {"engine": "krea", "lora": False, "prefix": "现代中文平面海报设计，构图平衡，高级排版留白，", "suffix": ""},
    "cinema": {"engine": "krea", "lora": False, "prefix": "电影宽银幕剧照，电影级调色，戏剧化自然光影，", "suffix": ""},
    "character": {"engine": "krea", "lora": False, "prefix": "游戏角色概念设定图，服饰细节精致，清晰全身姿态，", "suffix": ""},
    "ink": {"engine": "krea", "lora": True, "prefix": "传统东方水墨意境，写意笔触，宣纸留白，", "suffix": ", monochrome ink wash style"},
    "anime-avatar": {"engine": "anything", "lora": False, "prefix": "masterpiece, best quality, anime portrait avatar, expressive eyes, clean cel shading, ", "suffix": ""},
    "anime-scene": {"engine": "anything", "lora": False, "prefix": "masterpiece, best quality, scenic anime background illustration, atmospheric lighting, detailed sky, ", "suffix": ""},
    "moss": {"engine": "moss", "lora": False, "prefix": "", "suffix": ""},
}

SHARED_MODELS = {"krea": "Krea 2", "moss": "MOSS", "anything": "Anything V5", "qwen": "Qwen Image 2.1", "klein": "FLUX.2 Klein", "zimage": "Z-Image Turbo", "anima": "Anima 动漫"}
# 不带画风前缀、没有「参考重绘」的模型，画风编号就是模型编号
PLAIN_MODELS = ("qwen", "klein", "zimage", "anima")
# 能照着一句话改图的模型
EDIT_MODELS = ("qwen", "klein", "moss")
# 图生图、改图一次能用几张参考图，没写的只能一张
MAX_REFS = {"qwen": 3, "klein": 3}
ANIMA_PREFIX = "masterpiece, best quality, score_7, safe, "
KREA_TEMPLATES = {
    "image_krea2_turbo_t2i",
    "image_krea2_turbo_t2i_int8",
    "image_krea2_turbo_int8_image_style_reference",
}
REFERENCE_TEMPLATE = "image_krea2_turbo_int8_image_style_reference"


def is_shared_source(source: str) -> bool:
    return source == "shared" or source in {f"shared:{key}" for key in SHARED_MODELS}


def _denoise_from_weight(weight: float) -> float:
    """Map reference weight (0..1, higher = closer) to denoise (0.90..0.65)."""
    w = max(0.0, min(1.0, float(weight)))
    # 保留 60% 时的 0.75；100% 仍留出换装、换场景的改图空间。
    return round(0.90 - w * 0.25, 2)


def _compose_prompt(style_id: str, prompt: str) -> str:
    meta = STYLE_META.get(style_id, STYLE_META["portrait"])
    text = prompt.strip()
    prefix = meta["prefix"]
    suffix = meta["suffix"]
    if prefix and not text.startswith(prefix[:6]):
        text = prefix + text
    if suffix and suffix.strip(", ") not in text:
        text = text + suffix
    return text


def build_comfy_prompt(
    style_id: str,
    prompt: str,
    ratio: str = "3:4",
    seed: int | None = None,
    ref_filename: str | None = None,
    ref_weight: float = 0.6,
    template_id: str | None = None,
    model_id: str | None = None,
) -> dict[str, Any]:
    """Return an API-format ComfyUI prompt dict ready for POST /api/prompt."""
    if model_id is not None and model_id not in SHARED_MODELS:
        raise ValueError("无效的共享模型")
    if template_id == REFERENCE_TEMPLATE and not ref_filename:
        raise ValueError("此模板必须携带参考图")
    if model_id is None and template_id not in KREA_TEMPLATES and style_id in PLAIN_MODELS:
        model_id = style_id
    meta = STYLE_META.get(style_id, STYLE_META["portrait"])
    engine = "krea" if template_id in KREA_TEMPLATES else (model_id or meta["engine"])
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    # 官方模板用自己的描述，不再套画风前缀。
    full_prompt = prompt.strip() if template_id in KREA_TEMPLATES or model_id else _compose_prompt(style_id, prompt)

    if engine == "anything":
        w, h = ANYTHING_SIZES.get(ratio, (512, 680))
        return _build_anything(full_prompt, w, h, s, ref_filename, ref_weight)
    if engine in PLAIN_MODELS:
        if ref_filename and engine in ("zimage", "anima"):
            raise ToolError(f"{SHARED_MODELS[engine]} 只能用文字生图，请断开参考图，或换成 Qwen Image 2.1")
        if ref_filename:
            return build_edit(engine, full_prompt, ref_filename, s)
        w, h = KREA_SIZES.get(ratio, (1024, 1024))
        return {"qwen": build_qwen, "klein": build_klein, "zimage": build_zimage, "anima": build_anima}[engine](full_prompt, seed=s, size=(w, h))
    if engine == "moss":
        w, h = KREA_SIZES.get(ratio, (1024, 1024))
        return _build_moss(full_prompt, w, h, s, ref_filename, ref_weight)
    w, h = KREA_SIZES.get(ratio, (896, 1152))
    return _build_krea(full_prompt, w, h, s, bool(meta["lora"]) and not model_id and template_id not in KREA_TEMPLATES, ref_filename, ref_weight)


def build_moss_edit(prompt: str, ref_filename: str, seed: int | None = None, mask_filename: str | None = None) -> dict[str, Any]:
    """Verified MOSS Image Edit graph. Keeps the source image aspect ratio."""
    if not ref_filename:
        raise ValueError("智能编辑必须携带一张参考图")
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    text = prompt.strip()
    negative = "nsfw, worst quality, bad anatomy, watermark, jpeg artifact"
    graph = {
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["1", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16}},
        "3": {"class_type": "GetImageSize", "inputs": {"image": ["2", 0]}},
        "4": {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": ["3", 0], "height": ["3", 1], "batch_size": 1}},
        "5": {"class_type": "UNETLoader", "inputs": {"unet_name": "moss_image_sft_bf16.safetensors", "weight_dtype": "default"}},
        "6": {"class_type": "LoraLoaderModelOnly", "inputs": {"model": ["5", 0], "lora_name": "moss_image_edit_lora_rank_64_bf16.safetensors", "strength_model": 1.0}},
        "7": {"class_type": "SkipLayerGuidanceDiTSimple", "inputs": {"model": ["6", 0], "double_layers": "", "single_layers": "22", "start_percent": 0.0, "end_percent": 1.0}},
        "8": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3.5_9b_int8_convrot.safetensors", "type": "moss_image", "device": "default"}},
        "9": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae_small.safetensors"}},
        "10": {"class_type": "TextEncodeMOSSImageEdit", "inputs": {"clip": ["8", 0], "prompt": text, "edit_format": "Moss-Image-Edit", "images.image_0": ["2", 0], "image_strength": 1.0, "vae": ["9", 0]}},
        "11": {"class_type": "TextEncodeMOSSImageEdit", "inputs": {"clip": ["8", 0], "prompt": negative, "edit_format": "Moss-Image-Edit", "images.image_0": ["2", 0], "image_strength": 1.0, "vae": ["9", 0]}},
        "12": {"class_type": "KSampler", "inputs": {"model": ["7", 0], "positive": ["10", 0], "negative": ["11", 0], "latent_image": ["4", 0], "seed": s, "steps": 30, "cfg": 4.0, "sampler_name": "euler", "scheduler": "normal", "denoise": 1.0}},
        "13": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["9", 0]}},
        "14": {"class_type": "SaveImage", "inputs": {"images": ["13", 0], "filename_prefix": "studio/moss-edit"}},
    }
    if mask_filename:
        # 每一步采样都锁住选区外的原图，模型只能在选区内、顺着周围画面补画。
        graph.pop("4")
        graph.update({
            "20": {"class_type": "LoadImage", "inputs": {"image": mask_filename}},
            "21": {"class_type": "ImageScale", "inputs": {"image": ["20", 0], "upscale_method": "bilinear", "width": ["3", 0], "height": ["3", 1], "crop": "disabled"}},
            "22": {"class_type": "ImageToMask", "inputs": {"image": ["21", 0], "channel": "red"}},
            "23": {"class_type": "VAEEncode", "inputs": {"pixels": ["2", 0], "vae": ["9", 0]}},
            "24": {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["23", 0], "mask": ["22", 0]}},
        })
        graph["12"]["inputs"]["latent_image"] = ["24", 0]
    return graph


def _lock_outside(graph: dict[str, Any], mask_filename: str, image: list[Any], size: str, vae: str) -> list[Any]:
    """选区外的原图在每一步采样都锁住，返回要采样的 latent。"""
    graph.update({
        "40": {"class_type": "LoadImage", "inputs": {"image": mask_filename}},
        "41": {"class_type": "ImageScale", "inputs": {"image": ["40", 0], "upscale_method": "bilinear", "width": [size, 0], "height": [size, 1], "crop": "disabled"}},
        "42": {"class_type": "ImageToMask", "inputs": {"image": ["41", 0], "channel": "red"}},
        "43": {"class_type": "VAEEncode", "inputs": {"pixels": image, "vae": [vae, 0]}},
        "44": {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["43", 0], "mask": ["42", 0]}},
    })
    return ["44", 0]


QWEN_TURBO_SIGMAS = "1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0"


def build_qwen(prompt: str, ref_filename: str | None = None, seed: int | None = None, mask_filename: str | None = None, turbo: bool = True, size: tuple[int, int] | None = None, more: tuple[str, ...] = ()) -> dict[str, Any]:
    """官方 Qwen Image 2.1：有参考图就改图，没有就文生图。改图默认保持第一张图的比例，给了 size 就按 size。

    turbo 是 8 步的快速版。more 是第二、第三张参考图，描述里用「图2」「图3」称呼。"""
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    graph: dict[str, Any] = {
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["1", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 32}},
        "3": {"class_type": "GetImageSize", "inputs": {"image": ["2", 0]}},
        "5": {"class_type": "UNETLoader", "inputs": {"unet_name": f"qwen_image_2.1_{'turbo_' if turbo else ''}int8_convrot.safetensors", "weight_dtype": "default"}},
        "6": {"class_type": "QwenImage21Cache", "inputs": {"model": ["5", 0], "device": "auto", "dtype": "default"}},
        "8": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_8b_int8_convrot.safetensors", "type": "qwen_image", "device": "default"}},
        "9": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_2.1_vae_bf16.safetensors"}},
        "10": {"class_type": "TextEncodeQwenImage21", "inputs": {"clip": ["8", 0], "vae": ["9", 0], "prompt": prompt.strip(), "negative_prompt": "", "resolution": 0, "images.image_1": ["2", 0]}},
        "13": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["9", 0]}},
        "14": {"class_type": "SaveImage", "inputs": {"images": ["13", 0], "filename_prefix": "studio/qwen"}},
    }
    latent = _lock_outside(graph, mask_filename, ["2", 0], "3", "9") if mask_filename else ["10", 2]
    if not mask_filename:
        graph.pop("3")  # 只有对齐蒙版时才要尺寸
        if size or not ref_filename:
            w, h = size or (1024, 1024)
            graph["4"] = {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}}
            latent = ["4", 0]
    for i, name in enumerate(more, 2):
        graph[f"5{i}"] = {"class_type": "LoadImage", "inputs": {"image": name}}
        graph[f"6{i}"] = {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": [f"5{i}", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 32}}
        graph["10"]["inputs"][f"images.image_{i}"] = [f"6{i}", 0]
    if more and not size:  # 有几张参考图时，写明按第一张的大小画
        graph["3"] = {"class_type": "GetImageSize", "inputs": {"image": ["2", 0]}}
        graph["4"] = {"class_type": "EmptyLatentImage", "inputs": {"width": ["3", 0], "height": ["3", 1], "batch_size": 1}}
        latent = ["4", 0]
    if not ref_filename:
        graph.pop("1"), graph.pop("2")
        graph["10"]["inputs"].pop("images.image_1")
    if turbo:
        graph.update({
            "15": {"class_type": "ManualSigmas", "inputs": {"sigmas": QWEN_TURBO_SIGMAS}},
            "16": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
            "17": {"class_type": "RandomNoise", "inputs": {"noise_seed": s}},
            "18": {"class_type": "CFGGuider", "inputs": {"model": ["6", 0], "positive": ["10", 0], "negative": ["10", 1], "cfg": 1.0}},
            "12": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["17", 0], "guider": ["18", 0], "sampler": ["16", 0], "sigmas": ["15", 0], "latent_image": latent}},
        })
    else:
        graph["12"] = {"class_type": "KSampler", "inputs": {"model": ["6", 0], "positive": ["10", 0], "negative": ["10", 1], "latent_image": latent, "seed": s, "steps": 25, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}}
    return graph


def build_klein(prompt: str, ref_filename: str | None = None, seed: int | None = None, mask_filename: str | None = None, size: tuple[int, int] | None = None, more: tuple[str, ...] = ()) -> dict[str, Any]:
    """官方 FLUX.2 Klein 4B（4 步）：有参考图就改图，没有就文生图。改图默认保持第一张图的比例，给了 size 就按 size。"""
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    graph: dict[str, Any] = {
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["1", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16}},
        "3": {"class_type": "GetImageSize", "inputs": {"image": ["2", 0]}},
        "5": {"class_type": "UNETLoader", "inputs": {"unet_name": "flux-2-klein-4b-fp8.safetensors", "weight_dtype": "default"}},
        "8": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b_fp8_mixed.safetensors", "type": "flux2", "device": "default"}},
        "9": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
        "10": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["8", 0], "text": prompt.strip()}},
        "11": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["10", 0]}},
        "20": {"class_type": "VAEEncode", "inputs": {"pixels": ["2", 0], "vae": ["9", 0]}},
        "21": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["10", 0], "latent": ["20", 0]}},
        "22": {"class_type": "ReferenceLatent", "inputs": {"conditioning": ["11", 0], "latent": ["20", 0]}},
        "15": {"class_type": "Flux2Scheduler", "inputs": {"steps": 4, "width": ["3", 0], "height": ["3", 1]}},
        "16": {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "euler"}},
        "17": {"class_type": "RandomNoise", "inputs": {"noise_seed": s}},
        "18": {"class_type": "CFGGuider", "inputs": {"model": ["5", 0], "positive": ["21", 0], "negative": ["22", 0], "cfg": 1.0}},
        "12": {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["17", 0], "guider": ["18", 0], "sampler": ["16", 0], "sigmas": ["15", 0], "latent_image": ["4", 0]}},
        "13": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["9", 0]}},
        "14": {"class_type": "SaveImage", "inputs": {"images": ["13", 0], "filename_prefix": "studio/klein"}},
    }
    if ref_filename and mask_filename:
        graph["12"]["inputs"]["latent_image"] = _lock_outside(graph, mask_filename, ["2", 0], "3", "9")
        return graph
    for i, name in enumerate(more, 2):  # 每多一张，就在正反两路条件后面再接一段
        graph[f"5{i}"] = {"class_type": "LoadImage", "inputs": {"image": name}}
        graph[f"6{i}"] = {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": [f"5{i}", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16}}
        graph[f"7{i}"] = {"class_type": "VAEEncode", "inputs": {"pixels": [f"6{i}", 0], "vae": ["9", 0]}}
        for side, node in (("positive", f"8{i}"), ("negative", f"9{i}")):
            graph[node] = {"class_type": "ReferenceLatent", "inputs": {"conditioning": graph["18"]["inputs"][side], "latent": [f"7{i}", 0]}}
            graph["18"]["inputs"][side] = [node, 0]
    if not ref_filename:
        for key in ("1", "2", "20", "21", "22"):
            graph.pop(key)
        graph["18"]["inputs"].update(positive=["10", 0], negative=["11", 0])
        size = size or (1024, 1024)
    if size:
        graph.pop("3")
    w, h = size or (["3", 0], ["3", 1])
    graph["4"] = {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}}
    graph["15"]["inputs"].update(width=w, height=h)
    return graph


def _pose_map(image: list[Any]) -> dict[str, Any]:
    """从图里找出人物骨架，画成黑底的骨架图，输出在 32 号节点。"""
    return {
        "33": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "sdpose_wholebody_fp16.safetensors"}},
        "34": {"class_type": "SDPoseKeypointExtractor", "inputs": {"model": ["33", 0], "vae": ["33", 2], "image": image, "batch_size": 16}},
        "32": {"class_type": "SDPoseDrawKeypoints", "inputs": {"keypoints": ["34", 0], "draw_body": True, "draw_hands": True, "draw_face": True, "draw_feet": True, "stick_width": 4, "face_point_size": 2, "score_threshold": 0.5, "draw_head": True}},
    }


def build_control(model: str, prompt: str, ref_filename: str, control: str, seed: int | None = None) -> dict[str, Any]:
    """照着参考图的姿势或线条出图。Qwen 看的是骨架图，不会带上原图里的人。"""
    if model != "qwen":
        return build_zimage(prompt, seed, control, ref_filename)
    graph = build_qwen(f"照着这张骨架图里人物的姿势、位置和大小画：{prompt.strip().rstrip('。.')}。画面里不要出现骨架线条。", ref_filename, seed)
    graph.update(_pose_map(["2", 0]))
    graph["10"]["inputs"]["images.image_1"] = ["32", 0]
    return graph


def build_zimage(prompt: str, seed: int | None = None, control: str | None = None, ref_filename: str | None = None, size: tuple[int, int] = (1024, 1024)) -> dict[str, Any]:
    """官方 Z-Image Turbo（8 步）。control：pose 照着参考图的姿势，edge 照着照片的轮廓，line 照着白底线稿。"""
    if control not in (None, "pose", "edge", "line") or bool(control) != bool(ref_filename):
        raise ValueError("控制方式和参考图要一起给")
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    graph: dict[str, Any] = {
        "5": {"class_type": "UNETLoader", "inputs": {"unet_name": "z_image_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "7": {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": ["5", 0], "shift": 3.0}},
        "8": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_4b_fp8_mixed.safetensors", "type": "lumina2", "device": "default"}},
        "9": {"class_type": "VAELoader", "inputs": {"vae_name": "ae.safetensors"}},
        "10": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["8", 0], "text": prompt.strip()}},
        "11": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["10", 0]}},
        "4": {"class_type": "EmptySD3LatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}},
        "12": {"class_type": "KSampler", "inputs": {"model": ["7", 0], "positive": ["10", 0], "negative": ["11", 0], "latent_image": ["4", 0], "seed": s, "steps": 8, "cfg": 1.0, "sampler_name": "res_multistep", "scheduler": "simple", "denoise": 1.0}},
        "13": {"class_type": "VAEDecode", "inputs": {"samples": ["12", 0], "vae": ["9", 0]}},
        "14": {"class_type": "SaveImage", "inputs": {"images": ["13", 0], "filename_prefix": "studio/zimage"}},
    }
    if not control:
        return graph
    # 出图跟参考图同样的宽高比，构图才对得上
    graph.update({
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "ImageScaleToTotalPixels", "inputs": {"image": ["1", 0], "upscale_method": "lanczos", "megapixels": 1.0, "resolution_steps": 16}},
        "3": {"class_type": "GetImageSize", "inputs": {"image": ["2", 0]}},
        "30": {"class_type": "ModelPatchLoader", "inputs": {"name": "Z-Image-Turbo-Fun-Controlnet-Union-2.1-2602-8steps.safetensors"}},
        "31": {"class_type": "QwenImageDiffsynthControlnet", "inputs": {"model": ["5", 0], "model_patch": ["30", 0], "vae": ["9", 0], "image": ["32", 0], "strength": 1.0 if control == "pose" else 0.8}},
    })
    graph["4"]["inputs"].update(width=["3", 0], height=["3", 1])
    graph["7"]["inputs"]["model"] = ["31", 0]
    if control == "edge":
        graph["32"] = {"class_type": "Canny", "inputs": {"image": ["2", 0], "low_threshold": 0.1, "high_threshold": 0.32}}
    elif control == "line":
        graph["32"] = {"class_type": "ImageInvert", "inputs": {"image": ["2", 0]}}
    else:
        graph.update(_pose_map(["2", 0]))
    return graph


def build_anima(prompt: str, seed: int | None = None, size: tuple[int, int] = (1024, 1024)) -> dict[str, Any]:
    """官方 Anima Turbo（动漫插画，10 步，不用反向描述）。标签和整句描述都认。"""
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    text = prompt.strip()
    # 这个模型没有内容把关，safe 是它自带的分级词，一定带上
    if not text.startswith(ANIMA_PREFIX):
        text = ANIMA_PREFIX + text
    return {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": "anima-turbo-v1.2b.safetensors", "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen_3_06b_base.safetensors", "type": "stable_diffusion", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["2", 0], "text": text}},
        "5": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["4", 0]}},
        "6": {"class_type": "EmptyLatentImage", "inputs": {"width": size[0], "height": size[1], "batch_size": 1}},
        "7": {"class_type": "KSampler", "inputs": {"model": ["1", 0], "positive": ["4", 0], "negative": ["5", 0], "latent_image": ["6", 0], "seed": s, "steps": 10, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "studio/anima"}},
    }


def build_edit(model: str, prompt: str, ref_filename: str, seed: int | None = None, mask_filename: str | None = None, ratio: str | None = None, more: tuple[str, ...] = ()) -> dict[str, Any]:
    """照着一句话改图或重画，默认保持第一张参考图的比例。ratio 是另选的出图比例，more 是另外几张参考图。"""
    if not ref_filename:
        raise ValueError("改图和图生图必须带参考图")
    if more and (mask_filename or 1 + len(more) > MAX_REFS.get(model, 1)):
        raise ToolError("涂抹过的图一次只能单独改" if mask_filename else f"{SHARED_MODELS[model]} 一次最多用 {MAX_REFS.get(model, 1)} 张参考图")
    if ratio:
        if ratio not in KREA_SIZES:
            raise ToolError("不支持这个出图比例")
        if model == "moss" or mask_filename:
            raise ToolError("涂抹改图和 MOSS 只能保持原图比例")
        return {"qwen": build_qwen, "klein": build_klein}[model](prompt, ref_filename, seed=seed, size=KREA_SIZES[ratio], more=more)
    if model == "moss":
        return build_moss_edit(prompt, ref_filename, seed=seed, mask_filename=mask_filename)
    return {"qwen": build_qwen, "klein": build_klein}[model](prompt, ref_filename, seed=seed, mask_filename=mask_filename, more=more)


# 照着参考图的姿势或线条出图：方式 -> 哪些模型会
CONTROLS = {"pose": ("qwen", "zimage"), "line": ("zimage",)}

# 不写描述、只处理一张图的工作流：模式 -> 任务里显示的模型名
TOOLS = {"upscale": "SeedVR2", "cutout": "BiRefNet v2"}
UPSCALE_MAX_SIDE = 4096


class ToolError(ValueError):
    """放大和抠图的使用问题，原因可以直接给用户看。"""


def upscale_multiplier(width: int, height: int, factor: int) -> float:
    """要放大几倍。结果最长边不超过 4096；本来就到顶的图不再处理。"""
    if isinstance(factor, bool) or factor not in (2, 4):
        raise ToolError("放大倍数只能选 2 倍或 4 倍")
    scale = min(float(factor), UPSCALE_MAX_SIDE / max(width, height))
    if scale < 1.1:
        raise ToolError(f"这张图最长边已经有 {max(width, height)} 像素，放大上限是 {UPSCALE_MAX_SIDE}，不用再放大")
    return round(scale, 4)


def build_upscale(ref_filename: str, multiplier: float, seed: int | None = None) -> dict[str, Any]:
    """官方 SeedVR2 7B int8 放大图。照原图补细节，不改内容。"""
    s = int(seed) if seed is not None else random.randint(1, 2**48 - 1)
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "JoinImageWithAlpha", "inputs": {"image": ["1", 0], "alpha": ["1", 1]}},
        "3": {"class_type": "ResizeImageMaskNode", "inputs": {"input": ["2", 0], "resize_type": "scale by multiplier", "resize_type.multiplier": multiplier, "scale_method": "lanczos"}},
        "4": {"class_type": "SeedVR2Preprocess", "inputs": {"resized_images": ["3", 0]}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": "seedvr2_ema_vae_fp16.safetensors"}},
        "6": {"class_type": "VAEEncode", "inputs": {"pixels": ["4", 0], "vae": ["5", 0]}},
        "7": {"class_type": "UNETLoader", "inputs": {"unet_name": "seedvr2_7b_int8_convrot.safetensors", "weight_dtype": "default"}},
        "8": {"class_type": "SeedVR2Conditioning", "inputs": {"model": ["7", 0], "vae_conditioning": ["6", 0]}},
        "9": {"class_type": "KSampler", "inputs": {"model": ["7", 0], "positive": ["8", 0], "negative": ["8", 1], "latent_image": ["6", 0], "seed": s, "steps": 1, "cfg": 1.0, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["5", 0]}},
        "11": {"class_type": "SeedVR2PostProcessing", "inputs": {"images": ["10", 0], "original_resized_images": ["3", 0], "color_correction_method": "lab"}},
        "12": {"class_type": "SaveImage", "inputs": {"images": ["11", 0], "filename_prefix": "studio/upscale"}},
    }


def build_cutout(ref_filename: str) -> dict[str, Any]:
    """官方 BiRefNet v2 抠图图，输出带透明底的 PNG。"""
    return {
        "1": {"class_type": "LoadImage", "inputs": {"image": ref_filename}},
        "2": {"class_type": "LoadBackgroundRemovalModel", "inputs": {"bg_removal_name": "birefnet_v2_dis5k_bf16.safetensors"}},
        "3": {"class_type": "RemoveBackground", "inputs": {"bg_removal_model": ["2", 0], "image": ["1", 0], "resolution": 1024}},
        "4": {"class_type": "InvertMask", "inputs": {"mask": ["3", 0]}},
        "5": {"class_type": "JoinImageWithAlpha", "inputs": {"image": ["1", 0], "alpha": ["4", 0]}},
        "6": {"class_type": "SaveImage", "inputs": {"images": ["5", 0], "filename_prefix": "studio/cutout"}},
    }


def clean_edit_prompt(prompt: str) -> str:
    """Remove only canvas reference notes. Keep ordinary @ text such as email addresses."""
    import re
    text = re.sub(r"第\d+张参考图「[^」]*」", "", prompt)
    text = re.sub(r"第\d+张参考图是「[^」]*」，参考强度\s*\d+%", "", text)
    return re.sub(r"[ \t]+", " ", text).strip(" ；\n")


def _build_anything(
    prompt: str, w: int, h: int, seed: int, ref_filename: str | None, ref_weight: float
) -> dict[str, Any]:
    graph: dict[str, Any] = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": "anything-v5-PrtRE.safetensors"}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
        "3": {
            "class_type": "CLIPTextEncode",
            "inputs": {"text": "lowres, bad anatomy, bad hands, worst quality, low quality, blurry, watermark, text", "clip": ["1", 1]},
        },
        "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
        "7": {"class_type": "SaveImage", "inputs": {"filename_prefix": "studio/AnythingV5", "images": ["6", 0]}},
    }
    if ref_filename:
        denoise = _denoise_from_weight(ref_weight)
        graph["10"] = {"class_type": "LoadImage", "inputs": {"image": ref_filename}}
        graph["11"] = {
            "class_type": "ImageScale",
            "inputs": {"image": ["10", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "center"},
        }
        graph["4"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["11", 0], "vae": ["1", 2]}}
    else:
        denoise = 1.0
        graph["4"] = {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}}

    graph["5"] = {
        "class_type": "KSampler",
        "inputs": {
            "seed": seed,
            "steps": 22,
            "cfg": 7,
            "sampler_name": "euler",
            "scheduler": "normal",
            "denoise": denoise,
            "model": ["1", 0],
            "positive": ["2", 0],
            "negative": ["3", 0],
            "latent_image": ["4", 0],
        },
    }
    return graph


def _build_krea(
    prompt: str, w: int, h: int, seed: int, enable_lora: bool, ref_filename: str | None, ref_weight: float
) -> dict[str, Any]:
    graph: dict[str, Any] = {
        "10": {"class_type": "UNETLoader", "inputs": {"unet_name": "krea2_turbo_int8_convrot.safetensors", "weight_dtype": "default"}},
        "11": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3vl_4b_fp8_scaled.safetensors", "type": "krea2", "device": "default"}},
        "12": {"class_type": "VAELoader", "inputs": {"vae_name": "qwen_image_vae.safetensors"}},
        "6": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["11", 0]}},
        "13": {"class_type": "ConditioningZeroOut", "inputs": {"conditioning": ["6", 0]}},
        "8": {"class_type": "VAEDecode", "inputs": {"samples": ["3", 0], "vae": ["12", 0]}},
        "29": {"class_type": "SaveImage", "inputs": {"filename_prefix": "studio/Krea2_turbo", "images": ["8", 0]}},
    }
    model_ref: list[Any] = ["10", 0]
    if enable_lora:
        graph["15"] = {
            "class_type": "LoraLoaderModelOnly",
            "inputs": {"lora_name": "krea2_darkbrush.safetensors", "strength_model": 0.85, "model": ["10", 0]},
        }
        model_ref = ["15", 0]

    if ref_filename:
        denoise = _denoise_from_weight(ref_weight)
        graph["20"] = {"class_type": "LoadImage", "inputs": {"image": ref_filename}}
        graph["21"] = {
            "class_type": "ImageScale",
            "inputs": {"image": ["20", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "center"},
        }
        graph["5"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["21", 0], "vae": ["12", 0]}}
    else:
        denoise = 1.0
        graph["5"] = {"class_type": "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}}

    graph["3"] = {
        "class_type": "KSampler",
        "inputs": {
            "seed": seed,
            "steps": 8,
            "cfg": 1,
            "sampler_name": "euler",
            "scheduler": "simple",
            "denoise": denoise,
            "model": model_ref,
            "positive": ["6", 0],
            "negative": ["13", 0],
            "latent_image": ["5", 0],
        },
    }
    return graph


def _build_moss(
    prompt: str, w: int, h: int, seed: int, ref_filename: str | None, ref_weight: float
) -> dict[str, Any]:
    denoise = _denoise_from_weight(ref_weight) if ref_filename else 1.0
    graph: dict[str, Any] = {
        "3": {"class_type": "UNETLoader", "inputs": {"unet_name": "moss_image_sft_bf16.safetensors", "weight_dtype": "default"}},
        "4": {"class_type": "CLIPLoader", "inputs": {"clip_name": "qwen3.5_9b_int8_convrot.safetensors", "type": "moss_image", "device": "default"}},
        "5": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
        "7": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["4", 0], "text": prompt}},
        "8": {"class_type": "CLIPTextEncode", "inputs": {"clip": ["4", 0], "text": "worst quality, bad anatomy, watermark, jpeg artifact"}},
        "14": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": "moss_image_sft_banding_fix_L37-41_bf16.safetensors", "model": ["3", 0], "strength_model": 1.0}},
        "17": {"class_type": "LoraLoaderModelOnly", "inputs": {"lora_name": "moss_image_sft_4step_v2.0.safetensors", "model": ["14", 0], "strength_model": 0.35}},
        "18": {"class_type": "TemporalScoreRescaling", "inputs": {"tsr_k": 0.95, "tsr_sigma": 1.0, "model": ["17", 0]}},
        "19": {"class_type": "SkipLayerGuidanceDiTSimple", "inputs": {"double_layers": "", "single_layers": "22, 24", "start_percent": 0.1, "end_percent": 0.7, "model": ["18", 0]}},
        "20": {"class_type": "BasicScheduler", "inputs": {"scheduler": "simple", "denoise": denoise, "model": ["19", 0], "steps": 12}},
        "21": {"class_type": "SamplerER_SDE", "inputs": {"solver_type": "ER-SDE", "max_stage": 3, "eta": 1.0, "s_noise": 1.05}},
        "24": {
            "class_type": "SamplerCustom",
            "inputs": {
                "add_noise": True,
                "cfg": 3.0,
                "model": ["19", 0],
                "positive": ["7", 0],
                "negative": ["8", 0],
                "sampler": ["21", 0],
                "sigmas": ["20", 0],
                "latent_image": ["23", 0],
                "noise_seed": seed,
            },
        },
        "25": {"class_type": "VAEDecode", "inputs": {"samples": ["24", 0], "vae": ["5", 0]}},
        "26": {"class_type": "SaveImage", "inputs": {"filename_prefix": "studio/moss", "images": ["25", 0]}},
    }
    if ref_filename:
        graph["30"] = {"class_type": "LoadImage", "inputs": {"image": ref_filename}}
        graph["31"] = {
            "class_type": "ImageScale",
            "inputs": {"image": ["30", 0], "upscale_method": "lanczos", "width": w, "height": h, "crop": "center"},
        }
        graph["23"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["31", 0], "vae": ["5", 0]}}
    else:
        graph["23"] = {"class_type": "EmptyFlux2LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}}
    return graph
