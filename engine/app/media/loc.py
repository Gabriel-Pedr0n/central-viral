"""Library of Congress (loc.gov). Só itens marcados como sem restrições conhecidas de publicação."""
from __future__ import annotations

import requests

API = "https://www.loc.gov/photos/"


def search(query: str, kind: str) -> dict:
    from . import USER_AGENT, MediaError
    if kind == "video":
        return {"items": [], "cached": False, "attribution": None, "note": "Library of Congress: só imagens"}
    r = requests.get(API, params={"q": query.strip()[:100], "fo": "json", "c": 24, "fa": "online-format:image"},
                     headers={"User-Agent": USER_AGENT}, timeout=40)
    if r.status_code == 403 or "Just a moment" in r.text[:500]:
        # proteção anti-robô do site: não contornamos
        raise MediaError("A Library of Congress está bloqueando buscas automáticas agora (proteção anti-robô). "
                         "Busque em loc.gov no navegador e use o upload manual com a licença indicada no item.")
    if r.status_code >= 300:
        raise MediaError(f"Library of Congress respondeu {r.status_code}")
    items = []
    for x in r.json().get("results", []):
        imgs = [u for u in (x.get("image_url") or []) if u.startswith("http")]
        if not imgs:
            continue
        rights = " ".join(x.get("rights_advisory") or []) if isinstance(x.get("rights_advisory"), list) else (x.get("rights_advisory") or "")
        rights = rights or " ".join(x.get("rights") or []) if isinstance(x.get("rights"), list) else rights or (x.get("rights") or "")
        lic = "No known restrictions on publication (LoC)" if "no known restrictions" in rights.lower() else (rights[:120] or "")
        author = ", ".join((x.get("contributor") or [])[:2]) or "Library of Congress"
        big = imgs[-1].split("#")[0]
        items.append({
            "provider": "loc", "id": x.get("id"), "kind": "image",
            "preview_url": imgs[0].split("#")[0], "download_url": big, "width": None, "height": None, "duration_s": None,
            "license": lic, "license_url": "https://www.loc.gov/legal/", "author": author, "page_url": x.get("url") or x.get("id"),
            "attribution_required": False,
            "credit": f"“{(x.get('title') or 'sem título')[:80]}” — {author}, Library of Congress (sem restrições conhecidas)",
        })
    return {"items": items, "cached": False, "attribution": "Imagens: Library of Congress (direitos de cada item indicados)"}
