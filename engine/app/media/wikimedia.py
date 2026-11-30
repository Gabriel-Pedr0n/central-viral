"""Wikimedia Commons (sem chave). Mostra licença e autor de cada arquivo; créditos vão para a descrição."""
from __future__ import annotations

import re

import requests

API = "https://commons.wikimedia.org/w/api.php"
_TAG = re.compile(r"<[^>]+>")


def _clean(html: str | None) -> str:
    return re.sub(r"\s+", " ", _TAG.sub("", html or "")).strip()[:200]


def search(query: str, kind: str) -> dict:
    from . import USER_AGENT
    if kind == "video":
        return {"items": [], "cached": False, "attribution": None, "note": "vídeos da Wikimedia ainda não suportados"}
    params = {
        "action": "query", "format": "json", "generator": "search", "gsrnamespace": 6, "gsrlimit": 24,
        "gsrsearch": f"{query.strip()[:100]} filetype:bitmap", "prop": "imageinfo",
        "iiprop": "url|size|extmetadata|mime", "iiurlwidth": 1080,
    }
    r = requests.get(API, params=params, timeout=30, headers={"User-Agent": USER_AGENT})
    if r.status_code >= 300:
        from . import MediaError
        raise MediaError(f"Wikimedia respondeu {r.status_code}")
    pages = (r.json().get("query") or {}).get("pages") or {}
    items = []
    for p in sorted(pages.values(), key=lambda x: x.get("index", 0)):
        ii = (p.get("imageinfo") or [{}])[0]
        if not ii.get("thumburl") or ii.get("mime") not in ("image/jpeg", "image/png", "image/webp"):
            continue
        md = ii.get("extmetadata") or {}
        lic = _clean((md.get("LicenseShortName") or {}).get("value")) or "licença não informada"
        author = _clean((md.get("Artist") or {}).get("value")) or "autor desconhecido"
        attr_req = str((md.get("AttributionRequired") or {}).get("value", "true")).lower() != "false"
        items.append({
            "provider": "wikimedia", "id": str(p.get("pageid")), "kind": "image",
            "preview_url": ii["thumburl"], "download_url": ii["thumburl"],
            "width": ii.get("thumbwidth"), "height": ii.get("thumbheight"), "duration_s": None,
            "license": lic, "license_url": _clean((md.get("LicenseUrl") or {}).get("value")) or None,
            "author": author, "page_url": ii.get("descriptionurl"),
            "attribution_required": attr_req,
            "credit": f"{p.get('title', '').removeprefix('File:')} — {author} ({lic}), via Wikimedia Commons",
        })
    return {"items": items, "cached": False, "attribution": "Imagens: Wikimedia Commons (licença de cada arquivo indicada)"}
