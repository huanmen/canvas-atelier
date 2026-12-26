"""Public image model pools; endpoint details stay on the server."""
from __future__ import annotations

import hashlib
import threading
import unicodedata
from typing import Any

from db import StudioDB
from workflows import SHARED_MODELS


def normalized(value: str) -> str:
    return unicodedata.normalize("NFKC", value).strip().casefold()


def public_pools(db: StudioDB, user_id: str) -> list[dict[str, Any]]:
    members = [(ch, m) for ch in db.list_channels_for_user(user_id, include_secret=True)
               if ch["scope"] == "public" and ch["enabled"]
               for m in ch["models"] if m.get("enabled") and m.get("kind") == "image"]
    # Merge connected components: aliases can bridge several IDs and labels.
    groups: list[list[tuple[dict[str, Any], dict[str, Any]]]] = []
    for member in sorted(members, key=lambda pair: (pair[0]["id"], pair[1]["id"])):
        keys = {("id", normalized(member[1]["id"])), ("label", normalized(member[1].get("label") or member[1]["id"]))}
        matches = [g for g in groups if any(keys & {
            ("id", normalized(m["id"])), ("label", normalized(m.get("label") or m["id"]))} for _, m in g)]
        merged = [member]
        for group in matches:
            merged.extend(group)
            groups.remove(group)
        groups.append(merged)
    result = []
    for group in groups:
        group.sort(key=lambda pair: (pair[0]["id"], pair[1]["id"]))
        identity = min(normalized(m["id"]) for _, m in group)
        source = "public:image:" + hashlib.sha256(identity.encode()).hexdigest()[:24]
        label = min((str(m.get("label") or m["id"]) for _, m in group), key=normalized)
        result.append({"source": source, "label": label, "members": group})
    return sorted(result, key=lambda pool: normalized(pool["label"]))


def pool_parameters(db: StudioDB, pool: dict[str, Any], operation: str = "generations") -> dict[str, Any]:
    capabilities = [db.image_capabilities(ch, m["id"], operation) for ch, m in pool["members"]]
    result = {}
    for name in ("size", "quality"):
        options = capabilities[0].get(name, {}).get("values", [])
        common = [value for value in options if all(value in c.get(name, {}).get("values", []) for c in capabilities)]
        if common:
            result[name] = {"values": common}
    return result


def image_catalogue(db: StudioDB, user_id: str) -> list[dict[str, Any]]:
    models = [{"id": f"shared:{key}", "source": f"shared:{key}", "label": label,
               "kind": "image", "scope": "shared", "parameters": {}}
              for key, label in SHARED_MODELS.items()]
    models.extend({"id": p["source"], "source": p["source"], "label": p["label"],
                   "kind": "image", "scope": "public", "parameters": pool_parameters(db, p),
                   "editParameters": pool_parameters(db, p, "edits")}
                  for p in public_pools(db, user_id))
    models.extend({"id": f"{ch['id']}::{m['id']}", "source": f"{ch['id']}::{m['id']}",
                   "label": f"{ch['name']} · {m.get('label') or m['id']}", "kind": "image",
                   "scope": "personal", "parameters": {}}
                  for ch in db.list_channels_for_user(user_id) if ch["scope"] == "personal" and ch["enabled"]
                  for m in ch["models"] if m.get("enabled") and m.get("kind") == "image")
    return models


def browser_channels(db: StudioDB, user: dict[str, Any]) -> list[dict[str, Any]]:
    channels = db.list_channels_for_user(user["id"])
    if user["isAdmin"]:
        return channels
    chat = {}
    for ch in channels:
        if ch["scope"] == "public" and ch["enabled"]:
            for model in ch["models"]:
                if model.get("enabled") and model.get("kind") == "chat":
                    chat.setdefault(model["id"], model)
    visible = [{"id": "public-chat", "scope": "public", "name": "公益对话", "enabled": True,
                "hasApiKey": True, "apiKeyStatus": "已配置", "models": list(chat.values())}] if chat else []
    return visible + [ch for ch in channels if ch["scope"] == "personal"]


def resolve_pool(pools: list[dict[str, Any]], source: str) -> dict[str, Any] | None:
    for pool in pools:
        if source == pool["source"] or any(source in (
                f"{ch['id']}::{m['id']}", "public:image:" + hashlib.sha256(normalized(m["id"]).encode()).hexdigest()[:24])
                for ch, m in pool["members"]):
            return pool
    # A plain model ID or display name is accepted only when unambiguous.
    matches = [p for p in pools if any(normalized(source) in
               {normalized(m["id"]), normalized(m.get("label") or m["id"])} for _, m in p["members"])]
    return matches[0] if len(matches) == 1 else None


def validate_parameters(value: Any, available: dict[str, Any]) -> dict[str, str]:
    if not isinstance(value, dict) or any(k not in available or not isinstance(v, str)
                                         or v not in available[k]["values"] for k, v in value.items()):
        raise ValueError("请选择已验证的生图参数")
    return dict(value)


_rotation_lock = threading.Lock()
_rotation: dict[str, int] = {}


def rotated_members(pool: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    # Several aliases on one channel still count as a single interface attempt.
    members = []
    seen = set()
    for ch, model in pool["members"]:
        endpoint = (ch["baseUrl"].rstrip("/"), ch.get("apiKey", ""))
        if endpoint not in seen:
            members.append((ch, model))
            seen.add(endpoint)
    with _rotation_lock:
        offset = _rotation.get(pool["source"], 0) % len(members)
        _rotation[pool["source"]] = offset + 1
    return members[offset:] + members[:offset]
