"""Regra única de licença para todas as bases de mídia.

Permitidas: domínio público / CC0 / PDM, CC BY, CC BY-SA, Pixabay Content License, LoC "sem restrições conhecidas".
Bloqueadas: NC (canal monetizado = uso comercial), ND (zoom/recorte modificam a obra), fair use,
"todos os direitos reservados", licença ausente ou não reconhecida.
"""
from __future__ import annotations

import re

_ALLOW = [
    (re.compile(r"\b(cc0|pdm|public\s*domain|dom[ií]nio\s*p[uú]blico|no known restrictions)\b", re.I), "domínio público / CC0"),
    (re.compile(r"pixabay content license", re.I), "Pixabay Content License"),
    (re.compile(r"\bcc[\s-]*by[\s-]*sa\b", re.I), "CC BY-SA"),
    (re.compile(r"\bcc[\s-]*by\b", re.I), "CC BY"),
]
_BLOCK = [
    (re.compile(r"\bnc\b|non[\s-]*commercial|n[aã]o[\s-]*comercial", re.I), "licença não comercial (NC)"),
    (re.compile(r"\bnd\b|no[\s-]*deriv|sem deriva", re.I), "licença sem derivados (ND)"),
    (re.compile(r"fair\s*use|uso\s*justo", re.I), "fair use (exige avaliação caso a caso)"),
    (re.compile(r"all rights reserved|todos os direitos|copyright", re.I), "todos os direitos reservados"),
    (re.compile(r"permission|permiss[aã]o", re.I), "exige permissão"),
]


def check(license_text: str | None) -> tuple[bool, str]:
    """(permitida, motivo/rotulo)."""
    t = (license_text or "").strip()
    if not t or t.lower() in ("unknown", "desconhecida", "licença não informada"):
        return False, "licença ausente ou não clara"
    for rx, why in _BLOCK:
        if rx.search(t):
            return False, why
    for rx, label in _ALLOW:
        if rx.search(t):
            return True, label
    return False, f"licença não reconhecida: {t[:60]}"


def apply(items: list[dict]) -> list[dict]:
    """Marca cada item com allowed/block_reason (itens bloqueados continuam na lista, desabilitados)."""
    for it in items:
        ok, why = check(it.get("license"))
        it["allowed"] = ok
        it["block_reason"] = None if ok else why
    return items
