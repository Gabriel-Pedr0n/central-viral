"""Internet Archive (archive.org): só imagens com licença declarada (domínio público, CC0, CC BY, CC BY-SA)."""
from __future__ import annotations

import requests

SEARCH = "https://archive.org/advancedsearch.php"


def _license_label(url: str) -> str:
    u = (url or "").lower()
    if "publicdomain/zero" in u:
        return "CC0"
    if "publicdomain/mark" in u or "publicdomain" in u:
        return "Public Domain Mark"
    for code in ("by-nc-nd", "by-nc-sa", "by-nc", "by-nd", "by-sa", "by"):
        if f"/licenses/{code}/" in u:
            return f"CC {code.upper()}"
    return url or ""


def search(query: str, kind: str) -> dict:
    from . import USER_AGENT, MediaError
    if kind == "video":
        return {"items": [], "cached": False, "attribution": None, "note": "Internet Archive: só imagens"}
    q = f"({query.strip()[:100]}) AND mediatype:image AND licenseurl:*"
    r = requests.get(SEARCH, params={"q": q, "fl[]": ["identifier", "title", "creator", "licenseurl"], "rows": 24,
                                     "output": "json"}, headers={"User-Agent": USER_AGENT}, timeout=40)
    if r.status_code >= 300:
        raise MediaError(f"Internet Archive respondeu {r.status_code}")
    items = []
    for x in r.json().get("response", {}).get("docs", []):
        ident = x.get("identifier")
        if not ident:
            continue
        creator = x.get("creator")
        author = (", ".join(creator) if isinstance(creator, list) else creator) or "autor desconhecido"
        lic = _license_label(x.get("licenseurl") if isinstance(x.get("licenseurl"), str) else (x.get("licenseurl") or [""])[0])
        items.append({
            "provider": "archive", "id": ident, "kind": "image",
            "preview_url": f"https://archive.org/services/img/{ident}", "download_url": None, "resolve_id": ident,
            "width": None, "height": None, "duration_s": None,
            "license": lic, "license_url": x.get("licenseurl"), "author": author,
            "page_url": f"https://archive.org/details/{ident}", "attribution_required": not lic.startswith(("CC0", "Public")),
            "credit": f"“{(x.get('title') or ident)[:80]}” — {author} ({lic}), via Internet Archive",
        })
    return {"items": items, "cached": False, "attribution": "Imagens: Internet Archive (licença de cada item indicada)"}


def resolve(item: dict) -> str:
    """Acha o arquivo de imagem original do item (na hora do download)."""
    from . import USER_AGENT, MediaError
    ident = item.get("resolve_id")
    r = requests.get(f"https://archive.org/metadata/{ident}", headers={"User-Agent": USER_AGENT}, timeout=30)
    if r.status_code >= 300:
        raise MediaError("Internet Archive: não achei o arquivo")
    files = [f for f in r.json().get("files", []) if (f.get("format") or "").lower() in ("jpeg", "png", "jpg")
             and f.get("source") == "original"]
    if not files:
        raise MediaError("Internet Archive: item sem imagem original em JPEG/PNG")
    best = max(files, key=lambda f: int(f.get("size") or 0) if int(f.get("size") or 0) < 40_000_000 else 0)
    return f"https://archive.org/download/{ident}/{best['name']}"
