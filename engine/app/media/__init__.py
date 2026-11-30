"""Bases de mídia plugáveis. Para adicionar outra (ex.: Pexels), crie um módulo com search() e registre em PROVIDERS.

Contrato de um item normalizado:
  {provider, id, kind: 'image'|'video', preview_url, download_url, width, height, duration_s,
   license, license_url, author, page_url, attribution_required: bool, credit: str,
   allowed: bool, block_reason: str|None}   # allowed/block_reason vêm da regra única de licença (license.py)
"""
from __future__ import annotations

import ipaddress
import socket
from pathlib import Path
from urllib.parse import urlparse

import requests

from . import archive, license, loc, openverse, pixabay, wikimedia

PROVIDERS = {"pixabay": pixabay, "wikimedia": wikimedia, "openverse": openverse, "loc": loc, "archive": archive}
# Pixabay e Wikimedia: só os servidores deles. Openverse/LoC/Archive agregam vários hosts: qualquer https público.
STRICT_HOSTS = {"pixabay": ("pixabay.com", "cdn.pixabay.com"), "wikimedia": ("upload.wikimedia.org",)}
USER_AGENT = "CentralViral/0.1 (motor local de producao; uso pessoal)"


class MediaError(Exception):
    pass


def search(provider: str, query: str, kind: str) -> dict:
    mod = PROVIDERS.get(provider)
    if not mod:
        raise MediaError(f"base de mídia desconhecida: {provider}")
    res = mod.search(query, kind)
    license.apply(res.get("items", []))
    return res


def _public_https(url: str) -> bool:
    u = urlparse(url)
    if u.scheme != "https" or not u.hostname:
        return False
    try:
        return all(not (ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved)
                   for ip in (ipaddress.ip_address(i[4][0]) for i in socket.getaddrinfo(u.hostname, None)))
    except (socket.gaierror, ValueError):
        return False


def download(item: dict, dest: Path, max_mb: int = 45) -> Path:
    """Baixa o arquivo para o motor (nunca usamos a URL da base direto no vídeo). Recusa licença bloqueada."""
    ok, why = license.check(item.get("license"))
    if not ok:
        raise MediaError(f"imagem bloqueada: {why}")
    provider = item.get("provider")
    url = item.get("download_url") or ""
    if not url and hasattr(PROVIDERS.get(provider), "resolve"):
        url = PROVIDERS[provider].resolve(item)
    host = (urlparse(url).hostname or "").lower()
    if provider in STRICT_HOSTS:
        if not any(host == h or host.endswith("." + h) for h in STRICT_HOSTS[provider]):
            raise MediaError("origem de download não permitida")
    elif not _public_https(url):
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
