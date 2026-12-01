"""Pesquisa do Modo Documental: lê matérias SÓ para extrair fatos.

- Respeita robots.txt (se o site proíbe, não lê).
- Não contorna paywall: se a matéria parece fechada, marca 'paywall' (o usuário pode colar trechos à mão).
- O texto integral nunca é gravado: fica só em memória, vai para a Edge Function e é descartado.
  No banco ficam só metadados, contagem de palavras e o hash do texto.
"""
from __future__ import annotations

import hashlib
import ipaddress
import re
import socket
from datetime import datetime, timezone
from urllib import robotparser
from urllib.parse import urlparse

import requests
import trafilatura

from .supa import UserSupabase

UA = "CentralViralBot/0.1 (pesquisa pessoal; respeita robots.txt)"
MAX_BYTES = 3_000_000
MIN_WORDS = 150
PAYWALL_HINTS = re.compile(r"(assine|assinante|exclusivo para assinantes|subscribe to (continue|read)|"
                           r"já é assinante|create a free account|sign in to continue|paywall)", re.I)


class ResearchError(Exception):
    pass


def _safe_url(url: str) -> str:
    u = urlparse(url.strip())
    if u.scheme not in ("http", "https") or not u.hostname:
        raise ResearchError("URL inválida")
    try:
        for info in socket.getaddrinfo(u.hostname, None):
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
                raise ResearchError("endereço interno não permitido")
    except socket.gaierror as e:
        raise ResearchError("domínio não encontrado") from e
    return url.strip()


def _robots_allows(url: str) -> bool:
    u = urlparse(url)
    rp = robotparser.RobotFileParser()
    try:
        r = requests.get(f"{u.scheme}://{u.netloc}/robots.txt", headers={"User-Agent": UA}, timeout=15)
        if r.status_code >= 400:
            return True  # sem robots.txt = sem restrição declarada
        rp.parse(r.text.splitlines())
        return rp.can_fetch(UA, url)
    except requests.RequestException:
        return True


def _paywalled(html: str, text: str | None) -> bool:
    if '"isAccessibleForFree":false' in html.replace(" ", "") or '"isAccessibleForFree":"False"' in html.replace(" ", ""):
        return True
    words = len((text or "").split())
    return words < MIN_WORDS and bool(PAYWALL_HINTS.search(html))


def fetch_article(url: str) -> dict:
    """Retorna {status, text?, meta} — text só em memória."""
    url = _safe_url(url)
    if not _robots_allows(url):
        return {"status": "bloqueado_robots", "detail": "o robots.txt do site não permite leitura automática"}
    try:
        r = requests.get(url, headers={"User-Agent": UA, "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.7"}, timeout=30, stream=True)
        raw = r.raw.read(MAX_BYTES + 1, decode_content=True)
    except requests.RequestException as e:
        return {"status": "erro", "detail": f"falha ao baixar: {e.__class__.__name__}"}
    if r.status_code in (401, 402, 403):
        return {"status": "paywall", "detail": f"o site respondeu {r.status_code} (acesso restrito)"}
    if r.status_code >= 400:
        return {"status": "erro", "detail": f"o site respondeu {r.status_code}"}
    html = raw[:MAX_BYTES].decode(r.encoding or "utf-8", errors="replace")
    text = trafilatura.extract(html, url=url, include_comments=False, include_tables=False, favor_precision=True)
    meta_doc = trafilatura.extract_metadata(html, default_url=url)
    meta = {
        "outlet": (meta_doc.sitename if meta_doc else None) or urlparse(url).hostname,
        "title": meta_doc.title if meta_doc else None,
        "author": meta_doc.author if meta_doc else None,
        "date": meta_doc.date if meta_doc else None,
    }
    if _paywalled(html, text):
        return {"status": "paywall", "detail": "a matéria parece exclusiva para assinantes", "meta": meta}
    if not text or len(text.split()) < MIN_WORDS:
        return {"status": "erro", "detail": "não encontrei o texto da matéria", "meta": meta}
    return {"status": "lido", "text": text, "meta": meta}


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def research(supa: UserSupabase, pid: int, urls: list[str], pasted: dict[str, str], append: bool = False) -> dict:
    """Lê as URLs (ou usa o texto colado), extrai fatos pela IA e grava fontes/fatos/pessoas. Não salva o texto."""
    uid = supa.user_id()
    pr = supa.get_production(pid)
    if not pr.get("documental"):
        raise ValueError("esta produção não é documental")
    articles, summary = [], []
    for ref, url in enumerate(urls[:8], start=1):
        if url in pasted and len(pasted[url].split()) >= 50:
            res = {"status": "colado", "text": pasted[url], "meta": {"outlet": urlparse(url).hostname}}
        else:
            try:
                res = fetch_article(url)
            except ResearchError as e:
                res = {"status": "erro", "detail": str(e)}
        meta = res.get("meta") or {}
        row = {
            "user_id": uid, "production_id": pid, "url": url[:1000], "status": res["status"],
            "status_detail": (res.get("detail") or "")[:300] or None,
            "outlet": (meta.get("outlet") or "")[:200] or None, "title": (meta.get("title") or "")[:500] or None,
            "author": (meta.get("author") or "")[:300] or None,
            "published_at": (meta.get("date") or None) and str(meta["date"])[:10],
            "word_count": len(res["text"].split()) if res.get("text") else None,
            "text_sha256": _sha(res["text"]) if res.get("text") else None,
            "fetched_at": datetime.now(timezone.utc).isoformat(),
        }
        r = supa.s.post(f"{supa.rest}/production_sources", params={"on_conflict": "production_id,url"}, json=row,
                        headers={"Prefer": "resolution=merge-duplicates,return=representation"}, timeout=30)
        supa._check(r)
        src = r.json()[0]
        summary.append({"url": url, "status": res["status"], "detail": res.get("detail")})
        if res.get("text"):
            articles.append({"ref": ref, "source_id": src["id"], "url": url, "outlet": row["outlet"], "title": row["title"],
                             "date": row["published_at"], "text": res["text"]})
        res.pop("text", None)  # descarta o texto
    if not articles:
        return {"sources": summary, "facts": 0, "people": 0}

    ai = supa.call_ai("documental_fatos", {"articles": [{k: a[k] for k in ("ref", "url", "outlet", "title", "date", "text")} for a in articles]})
    for a in articles:
        a.pop("text", None)
    if ai.get("status") == "recusado":
        raise ValueError("a IA recusou extrair fatos destas matérias")
    out = ai["output"]
    ref_to_src = {a["ref"]: a["source_id"] for a in articles}

    start = 0
    if append:
        # acrescenta: mantém a tabela revisada e continua a numeração
        r = supa.s.get(f"{supa.rest}/production_facts", params={"production_id": f"eq.{pid}", "select": "position", "order": "position.desc", "limit": 1}, timeout=30)
        supa._check(r)
        start = (r.json()[0]["position"] + 1) if r.json() else 0
    else:
        # substitui os fatos não-manuais e não-editados anteriores
        supa.s.delete(f"{supa.rest}/production_facts", params={"production_id": f"eq.{pid}", "manual": "eq.false", "edited": "eq.false"}, timeout=30)
    facts = []
    for i, f in enumerate(out.get("fatos", []), start=start):
        sid = ref_to_src.get(int(f.get("fonte") or 0))
        if not sid:
            continue  # fato sem fonte válida é descartado
        q = (f.get("citacao") or "").strip()
        if len(q.split()) > 25:
            q = ""  # citação longa demais não entra
        facts.append({"user_id": uid, "production_id": pid, "source_id": sid, "fact": f["fato"][:600], "kind": f.get("tipo", "fato"),
                      "quote": q[:300] or None, "attribution": (f.get("atribuicao") or "")[:200] or None, "position": i})
    if facts:
        r = supa.s.post(f"{supa.rest}/production_facts", json=facts, headers={"Prefer": "return=minimal"}, timeout=30)
        supa._check(r)
    people = [{"user_id": uid, "production_id": pid, "name": p["nome"][:200], "role": p.get("papel", "outro"),
               "alive": {"sim": True, "nao": False}.get(p.get("viva")), "legal_status": (p.get("situacao") or "")[:300] or None}
              for p in out.get("pessoas", []) if p.get("nome")]
    if people:
        # em modo acrescentar, pessoa já existente não é sobrescrita (a revisão do usuário vale)
        r = supa.s.post(f"{supa.rest}/production_people", params={"on_conflict": "production_id,name"}, json=people,
                        headers={"Prefer": f"resolution={'ignore' if append else 'merge'}-duplicates,return=minimal"}, timeout=30)
        supa._check(r)
    supa.update_production(pid, {"facts_approved_at": None})
    return {"sources": summary, "facts": len(facts), "people": len(people), "contradicoes": out.get("contradicoes", []),
            "cost_usd": ai.get("cost_usd"), "from_cache": ai.get("from_cache")}

