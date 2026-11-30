"""Openverse (api.openverse.org): imagens Creative Commons/domínio público com autor e licença. Sem chave (uso anônimo limitado)."""
from __future__ import annotations

import requests

API = "https://api.openverse.org/v1/images/"


def search(query: str, kind: str) -> dict:
    from . import USER_AGENT, MediaError
    if kind == "video":
        return {"items": [], "cached": False, "attribution": None, "note": "Openverse: só imagens"}
    r = requests.get(API, params={"q": query.strip()[:100], "license": "cc0,pdm,by,by-sa", "page_size": 20,
                                  "mature": "false"}, headers={"User-Agent": USER_AGENT}, timeout=30)
    if r.status_code == 429:
        raise MediaError("Openverse: limite de buscas anônimas atingido; tente mais tarde")
    if r.status_code >= 300:
        raise MediaError(f"Openverse respondeu {r.status_code}")
    items = []
    for x in r.json().get("results", []):
        lic = f"CC {x.get('license', '').upper()} {x.get('license_version') or ''}".strip()
        if x.get("license") in ("cc0", "pdm"):
            lic = "CC0" if x["license"] == "cc0" else "Public Domain Mark"
        author = x.get("creator") or "autor desconhecido"
        items.append({
            "provider": "openverse", "id": x.get("id"), "kind": "image",
            "preview_url": x.get("thumbnail") or x.get("url"), "download_url": x.get("url"),
            "width": x.get("width"), "height": x.get("height"), "duration_s": None,
            "license": lic, "license_url": x.get("license_url"), "author": author,
            "page_url": x.get("foreign_landing_url"), "source": x.get("source") or x.get("provider"),
            "attribution_required": x.get("license") not in ("cc0", "pdm"),
            "credit": f"“{(x.get('title') or 'sem título')[:80]}” — {author} ({lic}), via {x.get('source') or 'Openverse'}",
        })
    return {"items": items, "cached": False, "attribution": "Imagens: Openverse (licença Creative Commons de cada arquivo indicada)"}
