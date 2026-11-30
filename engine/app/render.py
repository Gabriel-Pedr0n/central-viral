"""Montagem do Short 9:16 com ffmpeg: cenas (zoom lento nas imagens), legendas queimadas palavra a palavra,
narração e música baixa ao fundo (abaixa sozinha quando há voz)."""
from __future__ import annotations

import subprocess
from pathlib import Path

W, H, FPS = 1080, 1920, 30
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


def _segment(src: Path, kind: str, dur: float, out: Path, cwd: Path) -> None:
    frames = max(1, int(round(dur * FPS)))
    fade = f"fade=t=in:st=0:d={FADE},fade=t=out:st={max(dur - FADE, 0):.3f}:d={FADE}"
    if kind == "video":
        _ff(["-stream_loop", "-1", "-i", src.name, "-t", f"{dur:.3f}", "-an",
             "-vf", f"scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H},fps={FPS},{fade},format=yuv420p",
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", out.name], cwd)
    else:
        sw, sh = int(W * 1.15), int(H * 1.15)
        _ff(["-loop", "1", "-i", src.name, "-t", f"{dur:.3f}",
             "-vf", (f"scale={sw}:{sh}:force_original_aspect_ratio=increase,crop={sw}:{sh},"
                     f"zoompan=z='min(zoom+0.0009,1.15)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d={frames}:s={W}x{H}:fps={FPS},"
                     f"{fade},format=yuv420p"),
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", out.name], cwd)


def _ass_time(t: float) -> str:
    h, m = int(t // 3600), int(t % 3600 // 60)
    return f"{h}:{m:02d}:{t % 60:05.2f}"


def write_ass(words: list[dict], path: Path, per_group: int = 3) -> None:
    """Legenda grande no terço inferior, 2–3 palavras por vez; a palavra falada fica dourada."""
    head = f"""[Script Info]
ScriptType: v4.00+
PlayResX: {W}
PlayResY: {H}
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Main,Arial,86,&H00FFFFFF,&H00FFFFFF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,520,1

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
    path.write_text(head + "\n".join(lines) + "\n", encoding="utf-8")


def assemble(workdir: Path, scenes: list[dict], narration: Path, words: list[dict], duration: float,
             music: Path | None, music_db: float, out: Path) -> dict:
    """scenes: [{file: Path (dentro de workdir), kind}] na ordem."""
    times = scene_times(scenes, words, duration)
    seg_list = []
    for i, (sc, (st, en)) in enumerate(zip(scenes, times)):
        seg = workdir / f"seg_{i:03d}.mp4"
        _segment(sc["file"], sc["kind"], en - st, seg, workdir)
        seg_list.append(f"file '{seg.name}'")
    (workdir / "lista.txt").write_text("\n".join(seg_list) + "\n", encoding="utf-8")
    write_ass(words, workdir / "legenda.ass")

    args = ["-f", "concat", "-safe", "0", "-i", "lista.txt", "-i", narration.name]
    if music:
        args += ["-stream_loop", "-1", "-i", music.name]
        fc = (f"[0:v]subtitles=legenda.ass[v];"
              f"[2:a]volume={music_db}dB[m0];[m0][1:a]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=400[m];"
              f"[1:a][m]amix=inputs=2:duration=first:normalize=0[a]")
    else:
        fc = "[0:v]subtitles=legenda.ass[v];[1:a]anull[a]"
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
