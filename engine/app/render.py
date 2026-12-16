"""Montagem do Short 9:16 com ffmpeg: cenas (zoom lento nas imagens), legendas queimadas palavra a palavra,
narração e música baixa ao fundo (abaixa sozinha quando há voz)."""
from __future__ import annotations

import subprocess
from pathlib import Path

W, H, FPS = 1080, 1920, 30
LONG = False


def use_format(fmt):
    """Vídeo longo (foco principal) = 1920x1080; Short = 1080x1920. O executor do motor roda um job por vez."""
    global W, H, LONG
    LONG = fmt == "long"
    W, H = (1920, 1080) if LONG else (1080, 1920)


def placeholder(path, idx, label):
    """Cartela "imagem pendente" para cenas ainda sem imagem (prévia e testes do vídeo longo)."""
    from PIL import Image, ImageDraw, ImageFont
    img = Image.new("RGB", (W, H), (22, 22, 26))
    d = ImageDraw.Draw(img)
    try:
        f1 = ImageFont.truetype("C:/Windows/Fonts/arialbd.ttf", int(H * 0.07))
        f2 = ImageFont.truetype("C:/Windows/Fonts/arial.ttf", int(H * 0.035))
    except OSError:
        f1 = f2 = ImageFont.load_default()
    d.rectangle([int(W * 0.04), int(H * 0.06), int(W * 0.96), int(H * 0.94)], outline=(201, 165, 76), width=4)
    d.text((W // 2, int(H * 0.38)), f"IMAGEM PENDENTE · CENA {idx + 1}", font=f1, fill=(201, 165, 76), anchor="mm")
    words, lines, cur = (label or "").split(), [], ""
    for w in words:
        if len(cur) + len(w) > (60 if LONG else 32):
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    if cur:
        lines.append(cur)
    for k, line in enumerate(lines[:4]):
        d.text((W // 2, int(H * 0.52) + k * int(H * 0.05)), line, font=f2, fill=(210, 210, 210), anchor="mm")
    img.save(path, "PNG")
    return path
FADE = 0.15


class RenderError(Exception):
    pass


def _ff(args: list[str], cwd: Path, timeout: int = 900) -> None:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-y", "-loglevel", "error", *args], cwd=cwd,
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode != 0:
        raise RenderError(f"ffmpeg: {(r.stderr or '').strip().splitlines()[-1:] or ['falhou']}"[:400])


def scene_times(scenes: list[dict], words: list[dict], total: float) -> list[tuple[float, float]]:
    """Distribui as cenas pelo tempo real das palavras: cada cena cobre a fatia proporcional ao nº de palavras da sua frase."""
    counts = [max(1, len((s.get("frase") or "").split())) for s in scenes]
    tot = sum(counts)
    n = len(words)
    times, acc = [], 0
    for i, c in enumerate(counts):
        wi = min(int(round(acc / tot * n)), n - 1) if n else 0
        start = 0.0 if i == 0 else (words[wi]["s"] if n else total * acc / tot)
        times.append(start)
        acc += c
    out = []
    for i, st in enumerate(times):
        en = times[i + 1] if i + 1 < len(times) else total
        out.append((round(st, 3), round(max(en, st + 0.5), 3)))
    return out


def probe(path: Path) -> dict:
    """Duração, tamanho e se tem áudio (ffprobe)."""
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration",
                        "-of", "json", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    import json
    d = json.loads(r.stdout or "{}")
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"), {})
    return {"duration": float((d.get("format") or {}).get("duration") or 0), "width": v.get("width"), "height": v.get("height"),
            "has_audio": any(s.get("codec_type") == "audio" for s in d.get("streams", []))}


AUDIO_OUT = ["-c:a", "aac", "-b:a", "128k", "-ar", "48000", "-ac", "2"]


def _zoompan(framing: str, frames: int) -> str:
    """Movimento da imagem na cena (reaproveitar a mesma imagem em cenas diferentes sem parecer repetida)."""
    mid_x, mid_y = "iw/2-(iw/zoom/2)", "ih/2-(ih/zoom/2)"
    if framing == "zoom_out":
        return f"zoompan=z='max(1.15-0.0009*on,1.0)':x='{mid_x}':y='{mid_y}'"
    if framing == "pan_esquerda":
        return f"zoompan=z=1.15:x='(iw-iw/zoom)*(1-on/{frames})':y='{mid_y}'"
    if framing == "pan_direita":
        return f"zoompan=z=1.15:x='(iw-iw/zoom)*on/{frames}':y='{mid_y}'"
    if framing == "detalhe":
        return f"zoompan=z='min(1.35+0.0006*on,1.5)':x='{mid_x}':y='{mid_y}'"
    return f"zoompan=z='min(zoom+0.0009,1.15)':x='{mid_x}':y='{mid_y}'"


def _segment(src: Path, kind: str, dur: float, out: Path, cwd: Path, fit: str = "hold", keep_audio: bool = False,
             framing: str = "normal") -> None:
    """Gera um trecho 1080×1920 com áudio (silêncio, ou o do clipe se keep_audio).
    Clipes: recorte no centro (nunca deformar); mais curto que a fala → 'hold' (segura o último quadro) ou 'loop';
    mais longo → corta no tempo da fala."""
    frames = max(1, int(round(dur * FPS)))
    fade = f"fade=t=in:st=0:d={FADE},fade=t=out:st={max(dur - FADE, 0):.3f}:d={FADE}"
    cover = f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
    silence = ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    if kind == "video":
        info = probe(cwd / src.name)
        short = info["duration"] + 0.05 < dur
        inp = (["-stream_loop", "-1"] if short and fit == "loop" else []) + ["-i", src.name]
        vf = f"{cover},fps={FPS}"
        if short and fit != "loop":
            vf += f",tpad=stop_mode=clone:stop_duration={dur - info['duration'] + 0.1:.3f}"
        vf += f",{fade},format=yuv420p"
        if keep_audio and info["has_audio"]:
            audio = ["-af", f"apad,atrim=0:{dur:.3f}", "-map", "0:v", "-map", "0:a"]
            _ff([*inp, "-t", f"{dur:.3f}", "-vf", vf, *audio,
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", *AUDIO_OUT, out.name], cwd)
        else:
            _ff([*inp, *silence, "-t", f"{dur:.3f}", "-vf", vf, "-map", "0:v", "-map", "1:a",
                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", *AUDIO_OUT, "-shortest", out.name], cwd)
    else:
        sw, sh = int(W * 1.15), int(H * 1.15)
        _ff(["-loop", "1", "-i", src.name, *silence, "-t", f"{dur:.3f}",
             "-vf", (f"scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},"
                     f"{_zoompan(framing, frames)}:d={frames}:s={W}x{H}:fps={FPS},"
                     f"{fade},format=yuv420p"),
             "-map", "0:v", "-map", "1:a",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", *AUDIO_OUT, out.name], cwd)


def _ass_time(t: float) -> str:
    h, m = int(t // 3600), int(t % 3600 // 60)
    return f"{h}:{m:02d}:{t % 60:05.2f}"


def write_ass(words: list[dict], path: Path, per_group: int = 3, badge: str | None = None, total: float = 0,
              cards=None) -> None:
    """Legenda grande no terço inferior, 2–3 palavras por vez; a palavra falada fica dourada."""
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
{"Style: Main,Arial,62,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,5,2,2,120,120,70,1" if LONG else "Style: Main,Arial,86,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,520,1"}
Style: Cap,Georgia,{70 if LONG else 78},&H00DDEBF2,&H00DDEBF2,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,3,14,0,8,80,80,{150 if LONG else 260},1
Style: Badge,Arial,46,&H004CA5C9,&H004CA5C9,&H00000000,&H96000000,-1,0,0,0,100,100,2,0,3,10,0,7,50,50,70,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""
    gold = r"{\c&H4CA5C9&}"  # #C9A54C em BGR
    white = r"{\c&HFFFFFF&}"
    lines = []
    for g in range(0, len(words), per_group):
        grp = words[g:g + per_group]
        for i, w in enumerate(grp):
            start = w["s"]
            end = grp[i + 1]["s"] if i + 1 < len(grp) else w["e"]
            if end <= start:
                end = start + 0.05
            txt = " ".join((gold if j == i else white) + x["w"].upper().replace("{", "").replace("}", "")
                           for j, x in enumerate(grp))
            lines.append(f"Dialogue: 0,{_ass_time(start)},{_ass_time(end)},Main,,0,0,0,,{txt}")
    for st, title in cards or []:
        t = title.upper().replace("{", "").replace("}", "")
        fade = "{" + "\\" + "fad(250,300)}"
        lines.append(f"Dialogue: 2,{_ass_time(st + 0.15)},{_ass_time(st + 2.3)},Cap,,0,0,0,,{fade}{t}")
    if badge:
        lines.insert(0, f"Dialogue: 1,{_ass_time(0)},{_ass_time(max(total, 1))},Badge,,0,0,0,,{badge}")
    path.write_text(head + "\n".join(lines) + "\n", encoding="utf-8")


def _segments(workdir: Path, scenes: list[dict], times, progress=None) -> None:
    seg_list = []
    for i, (sc, (st, en)) in enumerate(zip(scenes, times)):
        if progress:
            progress(i, len(scenes))
        seg = workdir / f"seg_{i:03d}.mp4"
        _segment(sc["file"], sc["kind"], en - st, seg, workdir, sc.get("fit", "hold"), sc.get("keep_audio", False),
                 sc.get("framing", "normal"))
        seg_list.append(f"file '{seg.name}'")
    (workdir / "lista.txt").write_text("\n".join(seg_list) + "\n", encoding="utf-8")


def assemble_silent(workdir: Path, scenes: list[dict], times, words: list[dict], duration: float, out: Path,
                    cards=None, progress=None) -> dict:
    """Prévia muda: cenas na duração estimada, legenda com tempos estimados, selo PRÉVIA, só o som dos clipes."""
    _segments(workdir, scenes, times, progress)
    write_ass(words, workdir / "legenda.ass", badge="PRÉVIA MUDA · SEM VOZ", total=duration, cards=cards)
    _ff(["-f", "concat", "-safe", "0", "-i", "lista.txt", "-filter_complex",
         f"[0:v]subtitles=legenda.ass[v];[0:a]volume=0.35[a]", "-map", "[v]", "-map", "[a]",
         "-t", f"{duration:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p",
         "-r", str(FPS), "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", out.name], workdir, timeout=1800)
    return {"duration_s": round(duration, 2), "size_mb": round(out.stat().st_size / 1e6, 1), "width": W, "height": H,
            "scene_times": [list(t) for t in times]}


def assemble(workdir: Path, scenes: list[dict], narration: Path, words: list[dict], duration: float,
             music: Path | None, music_db: float, out: Path, times=None, cards=None, progress=None) -> dict:
    """scenes: [{file: Path (dentro de workdir), kind}] na ordem. times: [[s,e]] do alinhamento (senão, proporcional)."""
    times = times or scene_times(scenes, words, duration)
    _segments(workdir, scenes, times, progress)
    write_ass(words, workdir / "legenda.ass", cards=cards)

    # [0:a] = áudio dos trechos (silêncio, ou o som dos clipes com "manter áudio"), mixado baixo sob a narração
    args = ["-f", "concat", "-safe", "0", "-i", "lista.txt", "-i", narration.name]
    beds = "[0:a]volume=0.35[c]"
    if music:
        args += ["-stream_loop", "-1", "-i", music.name]
        fc = (f"[0:v]subtitles=legenda.ass[v];{beds};"
              f"[2:a]volume={music_db}dB[m0];[m0][1:a]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[m];"
              f"[1:a][c][m]amix=inputs=3:duration=first:normalize=0[a]")
    else:
        fc = f"[0:v]subtitles=legenda.ass[v];{beds};[1:a][c]amix=inputs=2:duration=first:normalize=0[a]"
    args += ["-filter_complex", fc, "-map", "[v]", "-map", "[a]", "-t", f"{duration:.3f}",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-r", str(FPS),
             "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", out.name]
    _ff(args, workdir, timeout=1800)
    return {"duration_s": round(duration, 2), "size_mb": round(out.stat().st_size / 1e6, 1), "width": W, "height": H,
            "scene_times": times}


def thumbnail(src: Path, at: float, text: str, out: Path, workdir: Path) -> None:
    """Capa 1080×1920 a partir da MÍDIA ORIGINAL da cena (sem a legenda queimada) + texto centralizado no terço superior."""
    # quebra em até 2 linhas e ajusta a fonte para caber em 1080 px de largura
    words = text.upper()[:60].split()
    mid = (len(words) + 1) // 2
    lines = [" ".join(words[:mid]), " ".join(words[mid:])] if len(" ".join(words)) > 14 and len(words) > 1 else [" ".join(words)]
    longest = max(len(l) for l in lines) or 1
    size = int(min(130, 1650 / longest))
    (workdir / "thumb.txt").write_text("\n".join(l for l in lines if l), encoding="utf-8")
    font = "C\\:/Windows/Fonts/arialbd.ttf"
    seek = ["-ss", f"{max(at, 0):.2f}"] if at > 0 else []  # -ss antes de imagem estática descarta o único quadro
    _ff([*seek, "-i", src.name, "-frames:v", "1", "-update", "1",
         "-vf", (f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},"
                 f"drawtext=fontfile='{font}':textfile=thumb.txt:fontsize={size}:fontcolor=white:borderw=10:bordercolor=black:"
                 f"text_align=C:x=(w-text_w)/2:y=h*0.14:line_spacing=-10"),
         "-q:v", "2", out.name], workdir)
    if not out.exists() or out.stat().st_size == 0:
        raise RenderError("o ffmpeg não gerou a thumb")
