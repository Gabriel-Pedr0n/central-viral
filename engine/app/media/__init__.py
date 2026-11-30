"""Bases de mídia plugáveis. Para adicionar outra (ex.: Pexels), crie um módulo com search()/download() e registre em PROVIDERS.

Contrato de um item normalizado:
  {provider, id, kind: 'image'|'video', preview_url, download_url, width, height, duration_s,
   license, license_url, author, page_url, attribution_required: bool, credit: str}
"""
from __future__ import annotations

from pathlib import Path

import requests

from . import pixabay, wikimedia

PROVIDERS = {"pixabay": pixabay, "wikimedia": wikimedia}
# hosts de onde o motor aceita baixar (o arquivo é baixado ANTES de entrar no vídeo)
DOWNLOAD_HOSTS = ("pixabay.com", "cdn.pixabay.com", "upload.wikimedia.org")
USER_AGENT = "CentralViral/0.1 (motor local de producao; uso pessoal)"


class MediaError(Exception):
    pass


def search(provider: str, query: str, kind: str) -> dict:
    mod = PROVIDERS.get(provider)
    if not mod:
        raise MediaError(f"base de mídia desconhecida: {provider}")
    return mod.search(query, kind)


def download(item: dict, dest: Path, max_mb: int = 45) -> Path:
    """Baixa o arquivo para o motor. Nunca usamos a URL da base direto no vídeo."""
    from urllib.parse import urlparse
    url = item.get("download_url") or ""
    host = (urlparse(url).hostname or "").lower()
    if not any(host == h or host.endswith("." + h) for h in DOWNLOAD_HOSTS):
        raise MediaError("origem de download não permitida")
    with requests.get(url, stream=True, timeout=120, headers={"User-Agent": USER_AGENT}) as r:
        if r.status_code >= 300:
            raise MediaError(f"download falhou ({r.status_code})")
        size = 0
        with open(dest, "wb") as f:
            for chunk in r.iter_content(1 << 16):
                size += len(chunk)
                if size > max_mb * 1_000_000:
                    raise MediaError(f"arquivo maior que {max_mb} MB")
                f.write(chunk)
    return dest
