"""Thumbnails (Fase 3): o texto é aplicado pelo motor (nítido), nunca pela IA de imagem.

Cada variação sai em 1280×720 (YouTube, vídeo longo — o principal) e 1080×1920 (Shorts/Reels, extra).
Fundo: a imagem de uma cena (ou um upload). Corte central sem deformar, escurecimento suave atrás do texto.
"""
from __future__ import annotations

import io
from datetime import datetime, timezone
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

from .supa import UserSupabase

SIZES = {"16x9": (1280, 720), "9x16": (1080, 1920)}
FONTS = [Path("C:/Windows/Fonts/impact.ttf"), Path("C:/Windows/Fonts/ariblk.ttf"), Path("C:/Windows/Fonts/arialbd.ttf")]
GOLD = (201, 165, 76)


class ThumbError(Exception):
    pass


def _font(size: int) -> ImageFont.FreeTypeFont:
    for f in FONTS:
        if f.exists():
            return ImageFont.truetype(str(f), size)
    return ImageFont.load_default(size)


def _cover(img: Image.Image, w: int, h: int) -> Image.Image:
    sw, sh = img.size
    scale = max(w / sw, h / sh)
    img = img.resize((max(w, round(sw * scale)), max(h, round(sh * scale))), Image.LANCZOS)
    x, y = (img.width - w) // 2, (img.height - h) // 2
    return img.crop((x, y, x + w, y + h))


def _wrap(text: str, draw: ImageDraw.ImageDraw, font, max_w: int) -> list[str]:
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = f"{cur} {w}".strip()
        if draw.textlength(t, font=font) <= max_w or not cur:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines[:3]


def compose(bg: bytes, text: str, kind: str) -> bytes:
    w, h = SIZES[kind]
    img = _cover(Image.open(io.BytesIO(bg)).convert("RGB"), w, h)
    text = text.upper().strip()[:40]
    draw = ImageDraw.Draw(img)
    # tamanho da fonte: maior possível que caiba em até 3 linhas
    max_w = int(w * (0.62 if kind == "16x9" else 0.86))
    size = int(h * (0.20 if kind == "16x9" else 0.085))
    while size > 24:
        font = _font(size)
        lines = _wrap(text, draw, font, max_w)
        if all(draw.textlength(l, font=font) <= max_w for l in lines) and len(lines) <= 3:
            break
        size -= 4
    line_h = int(size * 1.08)
    block_h = line_h * len(lines)
    # 16:9: texto à esquerda, centrado na vertical; 9:16: terço superior
    x0 = int(w * 0.05)
    y0 = (h - block_h) // 2 if kind == "16x9" else int(h * 0.14)
    shade = Image.new("L", (w, h), 0)
    sd = ImageDraw.Draw(shade)
    sd.rectangle([0, y0 - int(size * 0.4), x0 + max_w + int(size * 0.5), y0 + block_h + int(size * 0.4)], fill=150)
    shade = shade.filter(ImageFilter.GaussianBlur(size // 2))
    img = Image.composite(Image.new("RGB", (w, h), (0, 0, 0)), img, shade)
    draw = ImageDraw.Draw(img)
    stroke = max(3, size // 14)
    for i, line in enumerate(lines):
        fill = GOLD if i == len(lines) - 1 and len(lines) > 1 else (255, 255, 255)
        draw.text((x0, y0 + i * line_h), line, font=font, fill=fill, stroke_width=stroke, stroke_fill=(0, 0, 0))
    out = io.BytesIO()
    img.save(out, "JPEG", quality=90, optimize=True)
    return out.getvalue()


def make_variants(supa: UserSupabase, pid: int, items: list[dict]) -> list[dict]:
    """items: [{texto, scene_idx?|path?, conceito?}] → grava 16x9 e 9x16 de cada um e atualiza publish.thumbs."""
    pr = supa.get_production(pid)
    scenes = pr.get("scenes") or []
    uid = supa.user_id()
    out = []
    for i, it in enumerate(items[:3]):
        if len((it.get("texto") or "").split()) > 4:
            raise ThumbError(f"thumb {i + 1}: o texto tem mais de 4 palavras (\"{it.get('texto')}\")")
        path = it.get("path")
        if not path:
            idx = int(it.get("scene_idx", -1))
            if not (0 <= idx < len(scenes)):
                raise ThumbError(f"thumb {i + 1}: escolha a cena de fundo ou envie uma imagem")
            sc = scenes[idx]
            if sc.get("reuse_of") is not None and not (sc.get("media") or {}).get("path"):
                sc = scenes[int(sc["reuse_of"])]
            path = (sc.get("media") or {}).get("path")
            if not path or (sc.get("media") or {}).get("kind") == "video":
                raise ThumbError(f"thumb {i + 1}: a cena {idx + 1} não tem imagem")
        bg = supa.download(path)
        files = {}
        for kind in SIZES:
            dest = f"{uid}/{pid}/thumb_{i + 1}_{kind}.jpg"
            supa.upload(dest, compose(bg, it.get("texto") or "…", kind), "image/jpeg")
            files[kind] = dest
        out.append({"texto": (it.get("texto") or "")[:40], "conceito": (it.get("conceito") or "")[:300], "bg_path": path, "files": files})
    pub = {**(pr.get("publish") or {}), "thumbs": out, "thumbs_at": datetime.now(timezone.utc).isoformat()}
    if out:
        pub["thumb_path"] = out[0]["files"]["16x9"]
    supa.update_production(pid, {"publish": pub})
    return out
