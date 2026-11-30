"""yt-dlp: só metadados, lista do canal e legendas (o vídeo inteiro nunca é baixado aqui).

Sem cookies, login ou contorno de bloqueio: se o YouTube recusar, o erro é repassado.
"""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from urllib.parse import parse_qs, urlparse

YT_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"}
VIDEO_ID = re.compile(r"^[A-Za-z0-9_-]{11}$")
CHANNEL_ID = re.compile(r"^UC[A-Za-z0-9_-]{22}$")
HANDLE = re.compile(r"^@[A-Za-z0-9._-]{3,100}$")


class YouTubeError(Exception):
    pass


def parse_youtube_url(url: str) -> tuple[str, str]:
    """('video', id) ou ('channel', url_canonica_do_canal). Só aceita links do YouTube."""
    u = urlparse(url.strip())
    if u.scheme not in ("http", "https") or (u.hostname or "").lower() not in YT_HOSTS:
        raise ValueError("só aceito links do YouTube (youtube.com ou youtu.be)")
    host = u.hostname.lower()
    parts = [p for p in u.path.split("/") if p]
    if host == "youtu.be" and parts and VIDEO_ID.match(parts[0]):
        return "video", parts[0]
    if parts[:1] == ["watch"]:
        v = parse_qs(u.query).get("v", [""])[0]
        if VIDEO_ID.match(v):
            return "video", v
    if len(parts) >= 2 and parts[0] in ("shorts", "live", "embed") and VIDEO_ID.match(parts[1]):
        return "video", parts[1]
    if parts and HANDLE.match(parts[0]):
        return "channel", f"https://www.youtube.com/{parts[0]}"
    if len(parts) >= 2 and parts[0] == "channel" and CHANNEL_ID.match(parts[1]):
        return "channel", f"https://www.youtube.com/channel/{parts[1]}"
    if len(parts) >= 2 and parts[0] in ("c", "user") and re.match(r"^[A-Za-z0-9._-]{1,100}$", parts[1]):
        return "channel", f"https://www.youtube.com/{parts[0]}/{parts[1]}"
    raise ValueError("não reconheci esse link como vídeo ou canal do YouTube")


def _ytdlp(args: list[str], timeout: int = 120) -> subprocess.CompletedProcess:
    cmd = [sys.executable, "-m", "yt_dlp", "--ignore-config", "--no-warnings", "--no-progress", *args]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired as e:
        raise YouTubeError("yt-dlp demorou demais e foi interrompido") from e
    if r.returncode != 0:
        msg = (r.stderr or r.stdout).strip().splitlines()
        raise YouTubeError(f"yt-dlp: {msg[-1] if msg else 'falhou'}"[:400])
    return r


def video_info(video_id: str) -> dict:
    r = _ytdlp(["-J", "--skip-download", "--no-playlist", f"https://www.youtube.com/watch?v={video_id}"])
    return json.loads(r.stdout)


def channel_videos(channel_url: str, shorts: bool = False, limit: int = 60) -> list[dict]:
    """Lista rápida (flat) dos vídeos do canal, ordenada por views."""
    tab = "shorts" if shorts else "videos"
    r = _ytdlp(["-J", "--flat-playlist", "--playlist-end", str(limit), f"{channel_url.rstrip('/')}/{tab}"], timeout=180)
    data = json.loads(r.stdout)
    items = []
    for e in data.get("entries") or []:
        vid = e.get("id")
        if not vid or not VIDEO_ID.match(vid):
            continue
        items.append({"video_id": vid, "title": e.get("title") or "", "views": e.get("view_count"),
                      "duration_s": e.get("duration")})
    items.sort(key=lambda x: x["views"] or 0, reverse=True)
    return items


def channel_meta(channel_url: str) -> dict:
    r = _ytdlp(["-J", "--flat-playlist", "--playlist-end", "1", f"{channel_url.rstrip('/')}/videos"])
    d = json.loads(r.stdout)
    return {"channel_id": d.get("channel_id") or d.get("id"), "channel_title": d.get("channel") or d.get("title"),
            "channel_url": d.get("channel_url") or channel_url}


def thumb_url(video_id: str) -> str:
    return f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"


# ---------------- legendas ----------------
def _pick_subtitle(info: dict) -> tuple[str, str] | None:
    """(chave_do_idioma, 'manual'|'auto'). Prefere legenda manual; senão a automática no idioma original."""
    lang = (info.get("language") or "").split("-")[0] or None
    manual = {k: v for k, v in (info.get("subtitles") or {}).items() if k != "live_chat"}
    auto = info.get("automatic_captions") or {}
    if manual:
        if lang and lang in manual:
            return lang, "manual"
        if lang:
            for k in manual:
                if k.split("-")[0] == lang:
                    return k, "manual"
        return next(iter(manual)), "manual"
    for k in ([f"{lang}-orig", lang] if lang else []) + [k for k in auto if k.endswith("-orig")] + ["en"]:
        if k and k in auto:
            return k, "auto"
    return None


def download_subtitle(info: dict, workdir: Path) -> tuple[list[tuple[float, str]], dict] | None:
    picked = _pick_subtitle(info)
    if not picked:
        return None
    key, kind = picked
    vid = info["id"]
    flag = "--write-subs" if kind == "manual" else "--write-auto-subs"
    out = workdir / f"{vid}_sub"
    _ytdlp(["--skip-download", flag, "--sub-langs", key, "--sub-format", "json3/vtt/best",
            "-o", str(out), f"https://www.youtube.com/watch?v={vid}"])
    files = sorted(workdir.glob(f"{vid}_sub*"))
    if not files:
        return None
    f = files[0]
    text = f.read_text(encoding="utf-8", errors="replace")
    segs = _parse_json3(text) if f.suffix == ".json3" else _parse_vtt(text)
    return segs, {"lang": key.replace("-orig", ""), "kind": kind, "format": f.suffix.lstrip(".")}


def _parse_json3(text: str) -> list[tuple[float, str]]:
    segs = []
    for ev in json.loads(text).get("events") or []:
        words = "".join(s.get("utf8", "") for s in ev.get("segs") or []).replace("\n", " ").strip()
        if words:
            segs.append((ev.get("tStartMs", 0) / 1000, words))
    return segs


_TS = re.compile(r"(\d+):(\d{2}):(\d{2})[.,](\d{3})\s+-->")
_TAG = re.compile(r"<[^>]+>")


def _parse_vtt(text: str) -> list[tuple[float, str]]:
    segs, t, last = [], 0.0, None
    for line in text.splitlines():
        m = _TS.match(line.strip())
        if m:
            h, mi, s, ms = map(int, m.groups())
            t = h * 3600 + mi * 60 + s + ms / 1000
            continue
        clean = _TAG.sub("", line).strip()
        if not clean or clean == "WEBVTT" or clean.startswith(("Kind:", "Language:")) or clean == last:
            continue  # legendas automáticas repetem a linha anterior
        segs.append((t, clean))
        last = clean
    return segs


def build_transcript(segs: list[tuple[float, str]], duration_s: int | None,
                     max_chars: int = 80_000) -> tuple[str, dict]:
    """Agrupa em blocos de ~15s com [mm:ss]. Se passar do limite, mantém início e fim e avisa."""
    lines, bucket, start = [], [], None
    for t, txt in segs:
        if start is None:
            start = t
        if t - start >= 15 and bucket:
            lines.append(f"[{int(start // 60):02d}:{int(start % 60):02d}] {' '.join(bucket)}")
            bucket, start = [], t
        bucket.append(txt)
    if bucket:
        lines.append(f"[{int(start // 60):02d}:{int(start % 60):02d}] {' '.join(bucket)}")
    full = "\n".join(lines)
    words = len(" ".join(t for _, t in segs).split())
    wpm = round(words / (duration_s / 60), 1) if duration_s else None
    truncated = len(full) > max_chars
    if truncated:
        head, tail = int(max_chars * 0.7), int(max_chars * 0.28)
        full = f"{full[:head]}\n[... trecho do meio omitido por tamanho ...]\n{full[-tail:]}"
    return full, {"chars": len(full), "words": words, "words_per_minute": wpm, "truncated": truncated}
