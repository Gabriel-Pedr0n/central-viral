"""Fase 5A: pacote "Pronto para postar" (.zip) e legenda .srt.

Só junta o que já existe (vídeo final, thumbs, narração alinhada e os textos do pacote); não chama IA.
O pacote só sai com o Selo de Originalidade aprovado (função originality_seal no banco, calculada por código).
"""
from __future__ import annotations

import tempfile
import zipfile
from pathlib import Path

from .config import WORKSPACE
from .supa import UserSupabase


class PacoteError(ValueError):
    pass


def _ts(t: float) -> str:
    ms = max(0, int(round(t * 1000)))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def srt_from_words(words: list[dict], max_words: int = 8, max_s: float = 3.5) -> str:
    """Legenda .srt a partir das palavras alinhadas (tempo real do áudio): blocos curtos que cabem na tela."""
    cues, cur = [], []
    for w in words:
        if not str(w.get("w", "")).strip():
            continue
        cur.append(w)
        text = str(w["w"])
        if len(cur) >= max_words or (cur[-1]["e"] - cur[0]["s"]) >= max_s or text.endswith((".", "!", "?")):
            cues.append(cur)
            cur = []
    if cur:
        cues.append(cur)
    out = []
    for i, c in enumerate(cues, 1):
        out.append(f"{i}\n{_ts(c[0]['s'])} --> {_ts(c[-1]['e'])}\n{' '.join(str(x['w']) for x in c)}\n")
    return "\n".join(out)


def _lines(v) -> str:
    if isinstance(v, list):
        return "\n".join(str(x) for x in v)
    return str(v or "")


def build_zip(supa: UserSupabase, pid: int, textos: dict) -> Path:
    seal = supa.rpc("originality_seal", {"p_id": pid})
    if not seal.get("aprovado"):
        raise PacoteError(f"Pacote bloqueado pelo Selo (nota {seal.get('nota')} de {seal.get('minimo')}): {seal.get('resumo') or 'corrija os itens do Selo.'}")
    pr = supa.get_production(pid)
    render = pr.get("render") or {}
    if not render.get("path"):
        raise PacoteError("monte o vídeo final antes de baixar o pacote")
    words = (pr.get("narration") or {}).get("words") or []

    tmp = Path(tempfile.mkdtemp(dir=WORKSPACE))
    out = tmp / f"producao-{pid}-pacote.zip"
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as z:
        z.writestr("video_final.mp4", supa.download(render["path"]), compress_type=zipfile.ZIP_STORED)
        for i, t in enumerate((pr.get("publish") or {}).get("thumbs") or [], 1):
            for kind, path in (t.get("files") or {}).items():
                z.writestr(f"thumbs/thumb_{i}_{kind}.jpg", supa.download(path), compress_type=zipfile.ZIP_STORED)
        if words:
            z.writestr("legenda_pt-BR.srt", srt_from_words(words))
        t = textos or {}
        z.writestr("titulos.txt", _lines(t.get("titulos")))
        z.writestr("descricao.txt", _lines(t.get("descricao")))
        z.writestr("tags.txt", ", ".join(t.get("tags") or []))
        z.writestr("comentario_fixado.txt", _lines(t.get("comentario_fixado")))
        lemb = [
            f"Categoria sugerida: {t.get('categoria') or '-'}",
            "",
            "Capítulos (já estão na descrição):",
            _lines(t.get("capitulos")),
            "",
            "Intervalos de anúncio (YouTube Studio > Monetização > Intervalos de anúncio): " + (" · ".join(t.get("midrolls") or []) or "-"),
            "",
            "Conteúdo alterado ou sintético: " + ("MARCAR no YouTube Studio" if t.get("sintetico") else "não marcar (sem cenas de IA realistas)"),
            f"Selo de Originalidade: {seal.get('nota')}/100 (mínimo {seal.get('minimo')}), calculado por código.",
        ]
        if seal.get("checador_obrigatorio") is False and seal.get("avisos"):
            lemb += ["", "ATENÇÃO: publicado sem checagem de fatos (" + "; ".join(seal["avisos"]) + ")."]
        z.writestr("lembretes.txt", "\n".join(lemb))
    return out
