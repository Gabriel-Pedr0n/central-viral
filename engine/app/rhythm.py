"""Ritmo de cortes: baixa só os primeiros 10 min em 360p, sem áudio, mede as trocas de cena com ffmpeg e apaga o arquivo."""
from __future__ import annotations

import re
import subprocess
from pathlib import Path

from .youtube import YouTubeError, _ytdlp

MAX_SECONDS = 600
SCENE_THRESHOLD = 0.30
BUCKET_S = 30
_PTS = re.compile(r"pts_time:([0-9.]+)")


def _run(cmd: list[str], timeout: int) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)
    except FileNotFoundError as e:
        raise YouTubeError(f"{cmd[0]} não encontrado no PATH") from e
    except subprocess.TimeoutExpired as e:
        raise YouTubeError(f"{cmd[0]} demorou demais") from e


def measure_cuts(video_id: str, duration_s: int | None, workdir: Path) -> dict:
    out = workdir / f"{video_id}_ritmo.%(ext)s"
    files: list[Path] = []
    try:
        _ytdlp([
            "-f", "bv*[height<=360][ext=mp4]/bv*[height<=360]/wv*",
            "--download-sections", f"*0-{MAX_SECONDS}",
            "--no-part", "-o", str(out), f"https://www.youtube.com/watch?v={video_id}",
        ], timeout=600)
        files = sorted(workdir.glob(f"{video_id}_ritmo.*"))
        if not files:
            raise YouTubeError("o trecho do vídeo não foi baixado")
        f = files[0]
        size_mb = round(f.stat().st_size / 1e6, 1)

        probe = _run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)], 60)
        try:
            analyzed = float(probe.stdout.strip())
        except ValueError:
            analyzed = float(min(duration_s or MAX_SECONDS, MAX_SECONDS))

        r = _run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(f),
                  "-vf", f"select='gt(scene,{SCENE_THRESHOLD})',showinfo", "-an", "-f", "null", "-"], 900)
        cuts = sorted({round(float(m.group(1)), 2) for m in _PTS.finditer(r.stderr)})
    finally:
        for p in files or workdir.glob(f"{video_id}_ritmo.*"):
            p.unlink(missing_ok=True)

    minutes = analyzed / 60 if analyzed else 0
    n_buckets = max(1, int(-(-analyzed // BUCKET_S)))
    buckets = [0] * n_buckets
    for c in cuts:
        buckets[min(int(c // BUCKET_S), n_buckets - 1)] += 1
    first = sum(1 for c in cuts if c < 30)
    rest_min = max(analyzed - 30, 1) / 60
    return {
        "analyzed_s": round(analyzed),
        "video_duration_s": duration_s,
        "cuts": len(cuts),
        "cut_times": cuts[:2000],
        "cuts_per_min": round(len(cuts) / minutes, 1) if minutes else None,
        "avg_shot_s": round(analyzed / (len(cuts) + 1), 2) if analyzed else None,
        "first30_cuts_per_min": round(first * 2, 1),
        "rest_cuts_per_min": round((len(cuts) - first) / rest_min, 1),
        "bucket_s": BUCKET_S,
        "buckets": buckets,
        "scene_threshold": SCENE_THRESHOLD,
        "downloaded_mb": size_mb,
    }
