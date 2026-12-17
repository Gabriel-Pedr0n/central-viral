"""Fase 5B.2: Biblioteca de Conhecimento (motor local).

O livro (PDF/EPUB/TXT) e o texto extraído ficam SÓ aqui, em engine/workspace/biblioteca/<sha256>/ (fora do Git e do
Supabase). No banco vão só metadados (título, páginas, partes, custo) e, depois da extração pela IA, os princípios
reescritos com palavras próprias, que o usuário aprova antes de entrarem em uso.

Partes de até 400 páginas; cada parte é enviada em blocos de ~40 páginas (uma chamada de IA por bloco).
TXT/EPUB não têm páginas: estimamos ~300 palavras por página.
"""
from __future__ import annotations

import hashlib
import html
import io
import json
import re
import threading
import zipfile
from datetime import datetime, timezone
from pathlib import Path

from .config import WORKSPACE
from .supa import SupabaseError, UserSupabase

BIB_DIR = WORKSPACE / "biblioteca"
PART_PAGES = 400
BLOCK_PAGES = 40
WORDS_PER_PAGE = 300
MAX_BYTES = 80 * 1024 * 1024
OUT_TOKENS_PER_BLOCK = 1800   # princípios por bloco (estimativa)
PROMPT_TOKENS = 900           # instruções + esquema
FALLBACK_PRICE = {"in": 2.0, "out": 10.0}   # US$/1M tokens (o valor real vem de api_prices)
# Trava contra cópia (código, sem custo quando passa): mesmo medidor do Laboratório (shingles + cosseno de bigramas).
# Calibrado no TXT de teste: frases visivelmente copiadas tinham >= 30% dos trechos de 4 palavras iguais à origem
# ou >= 50% de cosseno de bigramas contra as 2 frases mais parecidas do bloco.
COPIA_SHINGLES = 0.30
COPIA_COSSENO = 0.50
MAX_REESCRITAS_POR_BLOCO = 12   # passou disso no mesmo bloco: descarta (nunca gasta sem limite)
THEMES = ("gancho", "retencao", "roteiro", "titulo", "thumbnail", "seo", "nicho", "monetizacao", "consistencia")


class BibliotecaError(ValueError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------------- leitura do arquivo (só local) ----------------
def _pages_pdf(data: bytes) -> tuple[list[str], bool]:
    from pypdf import PdfReader
    reader = PdfReader(io.BytesIO(data))
    pages = [(p.extract_text() or "").strip() for p in reader.pages]
    if not any(len(p) > 50 for p in pages):
        raise BibliotecaError("o PDF não tem texto selecionável (é imagem escaneada); envie uma versão com texto")
    return pages, False


def _split_words(text: str) -> list[str]:
    words = text.split()
    if len(words) < 50:
        raise BibliotecaError("o arquivo tem texto de menos para extrair princípios")
    return [" ".join(words[i:i + WORDS_PER_PAGE]) for i in range(0, len(words), WORDS_PER_PAGE)]


def _pages_txt(data: bytes) -> tuple[list[str], bool]:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        text = data.decode("latin-1")
    return _split_words(text), True


def _pages_epub(data: bytes) -> tuple[list[str], bool]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [n for n in z.namelist() if re.search(r"\.x?html?$", n, re.I)]
        # ordem do livro: a lista "spine" do content.opf, quando existir
        opf = next((n for n in z.namelist() if n.endswith(".opf")), None)
        if opf:
            o = z.read(opf).decode("utf-8", "replace")
            manifest = dict(re.findall(r'<item[^>]*id="([^"]+)"[^>]*href="([^"]+)"', o))
            base = opf.rsplit("/", 1)[0] + "/" if "/" in opf else ""
            spine = [base + manifest[i] for i in re.findall(r'<itemref[^>]*idref="([^"]+)"', o) if i in manifest]
            names = [n for n in spine if n in z.namelist()] or names
        parts = []
        for n in names:
            raw = z.read(n).decode("utf-8", "replace")
            raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
            parts.append(html.unescape(re.sub(r"<[^>]+>", " ", raw)))
    return _split_words(" ".join(parts)), True


def read_pages(filename: str, data: bytes) -> tuple[str, list[str], bool]:
    ext = filename.lower().rsplit(".", 1)[-1] if "." in filename else ""
    if ext not in ("pdf", "epub", "txt"):
        raise BibliotecaError("formato não aceito: envie PDF, EPUB ou TXT")
    if len(data) > MAX_BYTES:
        raise BibliotecaError("arquivo grande demais (máximo 80 MB)")
    reader = {"pdf": _pages_pdf, "epub": _pages_epub, "txt": _pages_txt}[ext]
    pages, estimated = reader(data)
    return ext, pages, estimated


# ---------------- custo ----------------
def _prices(supa: UserSupabase) -> dict:
    try:
        r = supa.s.get(f"{supa.rest}/api_prices", params={"provider": "eq.anthropic", "model": "eq.claude-sonnet-5-5", "active": "eq.true",
                                                          "select": "unit,price_usd"}, timeout=30)
        supa._check(r)
        rows = {x["unit"]: float(x["price_usd"]) for x in r.json() if x.get("price_usd") is not None}
        return {"in": rows.get("mtok_in", FALLBACK_PRICE["in"]), "out": rows.get("mtok_out", FALLBACK_PRICE["out"])}
    except Exception:  # noqa: BLE001
        return dict(FALLBACK_PRICE)


def _tokens(text: str) -> int:
    return int(len(text) / 3.5) + 1


def plan_part(pages: list[str], de: int, ate: int, price: dict, n: int, label: str = "") -> dict:
    """Uma parte (páginas de..ate, 1-based) com blocos de ~40 páginas e a estimativa de custo."""
    blocks = []
    for b0 in range(de, ate + 1, BLOCK_PAGES):
        b1 = min(ate, b0 + BLOCK_PAGES - 1)
        tin = _tokens(" ".join(pages[b0 - 1:b1])) + PROMPT_TOKENS
        blocks.append({"de": b0, "ate": b1, "tokens_in": tin})
    tin = sum(b["tokens_in"] for b in blocks)
    tout = OUT_TOKENS_PER_BLOCK * len(blocks)
    est = (tin * price["in"] + tout * price["out"]) / 1e6
    return {"n": n, "de": de, "ate": ate, "rotulo": label or f"páginas {de}–{ate}", "blocos": len(blocks),
            "tokens_in": tin, "tokens_out_est": tout, "est_usd": round(est, 4), "status": "aguardando", "custo_usd": 0}


def _book_dir(sha: str) -> Path:
    return BIB_DIR / sha


def _load_pages(sha: str) -> list[str]:
    p = _book_dir(sha) / "paginas.json"
    if not p.exists():
        raise BibliotecaError("o texto deste livro não está neste motor (envie o arquivo de novo aqui)")
    return json.loads(p.read_text(encoding="utf-8"))


# ---------------- banco (só metadados e princípios) ----------------
def _get_book(supa: UserSupabase, book_id: int) -> dict:
    r = supa.s.get(f"{supa.rest}/knowledge_books", params={"id": f"eq.{book_id}", "select": "*"}, timeout=30)
    supa._check(r)
    rows = r.json()
    if not rows:
        raise BibliotecaError("livro não encontrado")
    return rows[0]


def _patch_book(supa: UserSupabase, book_id: int, data: dict) -> None:
    r = supa.s.patch(f"{supa.rest}/knowledge_books", params={"id": f"eq.{book_id}"}, json=data,
                     headers={"Prefer": "return=minimal"}, timeout=30)
    supa._check(r)


def ingest(supa: UserSupabase, filename: str, title: str, data: bytes) -> dict:
    kind, pages, estimated = read_pages(filename, data)
    sha = hashlib.sha256(data).hexdigest()
    d = _book_dir(sha)
    d.mkdir(parents=True, exist_ok=True)
    (d / f"original.{kind}").write_bytes(data)
    (d / "paginas.json").write_text(json.dumps(pages, ensure_ascii=False), encoding="utf-8")
    price = _prices(supa)
    parts = [plan_part(pages, de, min(len(pages), de + PART_PAGES - 1), price, i + 1)
             for i, de in enumerate(range(1, len(pages) + 1, PART_PAGES))]
    r = supa.s.get(f"{supa.rest}/knowledge_books", params={"file_sha256": f"eq.{sha}", "select": "*"}, timeout=30)
    supa._check(r)
    if r.json():
        return {**r.json()[0], "ja_existia": True}
    row = {"title": (title or filename)[:300], "file_sha256": sha, "file_kind": kind, "pages": len(pages),
           "pages_estimated": estimated, "parts": parts}
    r = supa.s.post(f"{supa.rest}/knowledge_books", json=row, headers={"Prefer": "return=representation"}, timeout=30)
    supa._check(r)
    return r.json()[0]


def add_part(supa: UserSupabase, book_id: int, de: int, ate: int) -> dict:
    """Parte personalizada (ex.: 50 a 100 páginas para testar), no máximo 400 páginas."""
    book = _get_book(supa, book_id)
    pages = _load_pages(book["file_sha256"])
    de, ate = max(1, int(de)), min(len(pages), int(ate))
    if ate < de:
        raise BibliotecaError("intervalo de páginas inválido")
    if ate - de + 1 > PART_PAGES:
        raise BibliotecaError(f"uma parte tem no máximo {PART_PAGES} páginas")
    parts = book.get("parts") or []
    part = plan_part(pages, de, ate, _prices(supa), max([p["n"] for p in parts] or [0]) + 1, f"páginas {de}–{ate} (personalizada)")
    _patch_book(supa, book_id, {"parts": [*parts, part]})
    return part


def _words(t: str) -> set[str]:
    return {w for w in re.findall(r"[a-zà-ú0-9]+", t.lower()) if len(w) > 3}


def _is_dup(text: str, existing: list[set[str]]) -> bool:
    w = _words(text)
    for e in existing:
        if w and e and len(w & e) / len(w | e) >= 0.6:
            return True
    return False


def _existing(supa: UserSupabase) -> dict[str, list[set[str]]]:
    r = supa.s.get(f"{supa.rest}/knowledge_principles", params={"status": "neq.rejeitado", "select": "theme,text"}, timeout=30)
    supa._check(r)
    out: dict[str, list[set[str]]] = {}
    for x in r.json():
        out.setdefault(x["theme"], []).append(_words(x["text"]))
    return out


_SENT = re.compile(r"(?<=[.!?:;])\s+")


class _Fonte:
    """Bloco de origem pré-processado para medir cópia de cada princípio."""

    def __init__(self, texto: str):
        from .lab import _norm_words, _shingles
        self.sents = [x for x in _SENT.split(texto) if x.strip()]
        self.win = [" ".join(self.sents[i:i + 2]) for i in range(len(self.sents))]
        self.win_words = [_norm_words(w) for w in self.win]
        self.sh4 = _shingles(_norm_words(texto), 4)

    def medir(self, t: str) -> dict:
        from .lab import _cosine, _norm_words, _shingles
        a = _norm_words(t)
        a4 = _shingles(a, 4)
        c4 = len(a4 & self.sh4) / len(a4) if a4 else 0.0
        best, cos = "", 0.0
        for w, ww in zip(self.win, self.win_words):
            c = _cosine(a, ww)
            if c > cos:
                best, cos = w, c
        return {"copia": c4 >= COPIA_SHINGLES or cos >= COPIA_COSSENO, "shingles": round(c4, 3), "cosseno": round(cos, 3),
                "origem": best[:2000]}


def _set_part(supa: UserSupabase, book_id: int, n: int, **data) -> None:
    book = _get_book(supa, book_id)
    parts = [({**p, **data} if p["n"] == n else p) for p in (book.get("parts") or [])]
    extra = {}
    if "custo_usd" in data:
        extra["cost_usd"] = round(sum(float(p.get("custo_usd") or 0) for p in parts), 4)
    _patch_book(supa, book_id, {"parts": parts, **extra})


def _run(supa: UserSupabase, book_id: int, n: int) -> None:
    book = _get_book(supa, book_id)
    part = next(p for p in book["parts"] if p["n"] == n)
    pages = _load_pages(book["file_sha256"])
    existing = _existing(supa)
    cost, saved, dups, refeitos, descartados = 0.0, 0, 0, 0, 0
    blocks = list(range(part["de"], part["ate"] + 1, BLOCK_PAGES))
    for i, b0 in enumerate(blocks):
        b1 = min(part["ate"], b0 + BLOCK_PAGES - 1)
        texto = " ".join(pages[b0 - 1:b1])
        _set_part(supa, book_id, n, status=f"extraindo bloco {i + 1} de {len(blocks)}", principios=saved,
                  refeitos=refeitos, descartados=descartados)
        try:
            res = supa.call_ai("biblioteca_extrair", {"book_id": book_id, "part": n, "bloco": i, "texto": texto})
        except SupabaseError as e:
            st = "bloqueado pelo teto (use “liberar só esta parte”)" if e.status == 429 else f"erro: {e}"[:200]
            _set_part(supa, book_id, n, status=st, custo_usd=round(cost, 4), blocos_feitos=i,
                      principios=saved, repetidos=dups, refeitos=refeitos, descartados=descartados)
            return
        cost += float(res.get("cost_usd") or 0)
        fonte = _Fonte(texto)
        marcados: list[tuple[str, str, str]] = []
        rows = []
        for pr in (res.get("output") or {}).get("principios", []):
            t, theme = str(pr.get("texto", "")).strip(), pr.get("tema")
            if theme not in THEMES or not (10 <= len(t) <= 600):
                continue
            if fonte.medir(t)["copia"]:
                marcados.append((theme, pr.get("tipo") or "principio", t))
                continue
            if _is_dup(t, existing.get(theme, [])):
                dups += 1
                continue
            existing.setdefault(theme, []).append(_words(t))
            rows.append({"book_id": book_id, "part": n, "theme": theme, "kind": pr.get("tipo") or "principio", "text": t})
        # trava contra cópia: os marcados vão (só eles, nunca o livro) numa chamada barata por bloco para serem
        # reescritos; cada resultado é medido de novo contra o bloco e, se ainda parecer cópia, é descartado.
        if marcados:
            lote = marcados[:MAX_REESCRITAS_POR_BLOCO]
            descartados += len(marcados) - len(lote)
            novos: list[dict] = []
            pedido = "\n".join(f"- ({th}) {tx}" for th, _k, tx in lote)
            if len(pedido) >= 200:
                try:
                    rr = supa.call_ai("biblioteca_extrair", {"book_id": book_id, "part": n, "bloco": 1000 + i, "texto": pedido})
                    cost += float(rr.get("cost_usd") or 0)
                    novos = (rr.get("output") or {}).get("principios", [])
                except SupabaseError:
                    novos = []
            ok = 0
            for pr in novos:
                t, theme = str(pr.get("texto", "")).strip(), pr.get("tema")
                if theme not in THEMES or not (10 <= len(t) <= 600) or fonte.medir(t)["copia"] or _is_dup(t, existing.get(theme, [])):
                    continue
                if ok >= len(lote):
                    break
                ok += 1
                existing.setdefault(theme, []).append(_words(t))
                rows.append({"book_id": book_id, "part": n, "theme": theme, "kind": pr.get("tipo") or "principio", "text": t})
            refeitos += ok
            descartados += len(lote) - ok
        if rows:
            r = supa.s.post(f"{supa.rest}/knowledge_principles", json=rows, headers={"Prefer": "return=minimal"}, timeout=30)
            supa._check(r)
            saved += len(rows)
    _set_part(supa, book_id, n, status="pronto", custo_usd=round(cost, 4), blocos_feitos=len(blocks),
              principios=saved, repetidos=dups, refeitos=refeitos, descartados=descartados, extraido_em=_now())


def start_extract(supa: UserSupabase, book_id: int, n: int) -> dict:
    book = _get_book(supa, book_id)
    part = next((p for p in (book.get("parts") or []) if p["n"] == n), None)
    if not part:
        raise BibliotecaError("parte inválida")
    if str(part.get("status", "")).startswith("extraindo"):
        raise BibliotecaError("esta parte já está sendo extraída")
    _load_pages(book["file_sha256"])   # confere que o texto está neste motor

    def job():
        try:
            _run(supa, book_id, n)
        except Exception as e:  # noqa: BLE001
            try:
                _set_part(supa, book_id, n, status=f"erro: {e}"[:200])
            except Exception:  # noqa: BLE001
                pass

    threading.Thread(target=job, daemon=True).start()
    return {"ok": True, "blocos": part["blocos"], "est_usd": part["est_usd"]}
