"""Pixabay (https://pixabay.com/api/ e /api/videos/). Chave só em engine/.env (PIXABAY_API_KEY).

Regras da API respeitadas aqui:
- cache de 24 h de cada busca (em disco, no motor);
- no máximo 100 chamadas a cada 60 s (limitador local);
- a URL do Pixabay nunca vai para o vídeo: o arquivo é baixado pelo motor (media.download) antes.
"""
from __future__ import annotations

import hashlib
import json
import os
import threading
import time
from collections import deque

import requests

from ..config import WORKSPACE

API = "https://pixabay.com/api/"
CACHE_DIR = WORKSPACE / "cache" / "pixabay"
CACHE_TTL_S = 24 * 3600
RATE_MAX, RATE_WINDOW_S = 100, 60
_calls: deque[float] = deque()
_lock = threading.Lock()
LICENSE = "Pixabay Content License"
LICENSE_URL = "https://pixabay.com/service/license-summary/"


def _key() -> str:
    k = os.getenv("PIXABAY_API_KEY", "").strip()
    if not k:
        from . import MediaError
        raise MediaError("PIXABAY_API_KEY não configurada no engine/.env")
    return k


def _rate_limit() -> None:
    with _lock:
        now = time.time()
        while _calls and now - _calls[0] > RATE_WINDOW_S:
            _calls.popleft()
        if len(_calls) >= RATE_MAX:
            from . import MediaError
            wait = int(RATE_WINDOW_S - (now - _calls[0])) + 1
            raise MediaError(f"limite do Pixabay (100 buscas/min) atingido; tente em {wait}s")
        _calls.append(now)


def _cached_get(url: str, params: dict) -> tuple[dict, bool]:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    public = {k: v for k, v in params.items() if k != "key"}
    f = CACHE_DIR / (hashlib.sha256((url + json.dumps(public, sort_keys=True)).encode()).hexdigest() + ".json")
    if f.exists() and time.time() - f.stat().st_mtime < CACHE_TTL_S:
        return json.loads(f.read_text(encoding="utf-8")), True
    _rate_limit()
    r = requests.get(url, params=params, timeout=30)
    if r.status_code == 429:
        from . import MediaError
        raise MediaError("Pixabay recusou por excesso de chamadas (429)")
    if r.status_code >= 300:
        from . import MediaError
        raise MediaError(f"Pixabay respondeu {r.status_code}")  # nunca imprime a URL (tem a chave)
    data = r.json()
    f.write_text(json.dumps(data), encoding="utf-8")
    return data, False


def search(query: str, kind: str) -> dict:
    q = query.strip()[:100]
    if kind == "video":
        data, cached = _cached_get(API + "videos/", {"key": _key(), "q": q, "safesearch": "true", "per_page": 50})
        items = []
        for h in data.get("hits", []):
            vids = h.get("videos") or {}
            # menor arquivo vertical com pelo menos 720 de largura; senão o maior vertical
            cands = [v for v in vids.values() if v.get("url") and (v.get("height") or 0) > (v.get("width") or 0)]
            if not cands:
                continue
            good = sorted([v for v in cands if v["width"] >= 720], key=lambda v: v["width"]) or sorted(cands, key=lambda v: -v["width"])
            v = good[0]
            items.append({
                "provider": "pixabay", "id": str(h["id"]), "kind": "video",
                "preview_url": (vids.get("small") or v).get("thumbnail") or v.get("thumbnail"),
                "download_url": v["url"], "width": v["width"], "height": v["height"], "duration_s": h.get("duration"),
                "license": LICENSE, "license_url": LICENSE_URL, "author": h.get("user"), "page_url": h.get("pageURL"),
                "attribution_required": False, "credit": f"Vídeo de {h.get('user')} no Pixabay",
            })
        return {"items": items[:30], "cached": cached, "attribution": "Imagens e vídeos: Pixabay"}

    data, cached = _cached_get(API, {"key": _key(), "q": q, "image_type": "photo", "orientation": "vertical",
                                     "safesearch": "true", "per_page": 30})
    items = [{
        "provider": "pixabay", "id": str(h["id"]), "kind": "image",
        "preview_url": h.get("webformatURL"), "download_url": h.get("largeImageURL"),
        "width": h.get("imageWidth"), "height": h.get("imageHeight"), "duration_s": None,
        "license": LICENSE, "license_url": LICENSE_URL, "author": h.get("user"), "page_url": h.get("pageURL"),
        "attribution_required": False, "credit": f"Imagem de {h.get('user')} no Pixabay",
    } for h in data.get("hits", []) if h.get("largeImageURL")]
    return {"items": items, "cached": cached, "attribution": "Imagens e vídeos: Pixabay"}
