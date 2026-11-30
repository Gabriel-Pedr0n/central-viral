"""Desmontar Vídeo: coleta (yt-dlp/ffmpeg) + análise (Edge Function ai) + gravação em breakdowns."""
from __future__ import annotations

import shutil
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .config import WORKSPACE
from .rhythm import measure_cuts
from .supa import SupabaseError, UserSupabase
from .youtube import (YouTubeError, build_transcript, channel_meta, channel_videos, download_subtitle,
                      parse_youtube_url, thumb_url, video_info)

EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="desmontar")
JOBS: dict[int, dict] = {}  # progresso em memória (o portal acompanha pelo banco)
_lock = threading.Lock()
PARTS_ORDER = ["ritmo", "roteiro", "titulos", "thumbs"]


def start(url: str, parts: list[str], niche: str | None, jwt: str) -> int:
    kind, ref = parse_youtube_url(url)  # ValueError -> 400
    parts = [p for p in PARTS_ORDER if p in set(parts)]
    supa = UserSupabase(jwt)
    bid = supa.insert_breakdown({
        "source_url": url.strip()[:300], "target_type": kind, "video_id": ref if kind == "video" else None,
        "parts": parts, "niche": (niche or "").strip() or None, "status": "processando", "step": "na fila",
    })
    with _lock:
        JOBS[bid] = {"status": "processando", "step": "na fila"}
    EXECUTOR.submit(_run, bid, kind, ref, parts, (niche or "").strip(), supa)
    return bid


def _ai_part(supa: UserSupabase, feature: str, payload: dict) -> dict:
    try:
        res = supa.call_ai(feature, payload)
    except SupabaseError as e:
        return {"error": str(e)}
    if res.get("status") == "recusado":
        return {"error": "recusado pela IA", "cost_usd": res.get("cost_usd", 0)}
    return {k: res.get(k) for k in ("output", "cost_usd", "from_cache", "created_at", "model", "sample_size")}


def _run(bid: int, kind: str, ref: str, parts: list[str], niche: str, supa: UserSupabase) -> None:
    workdir = Path(tempfile.mkdtemp(prefix=f"b{bid}_", dir=WORKSPACE))
    result: dict = {}

    def step(text: str, **extra) -> None:
        with _lock:
            JOBS[bid] = {"status": "processando", "step": text}
        supa.update_breakdown(bid, {"step": text, **extra})

    try:
        # ---------- coleta ----------
        step("lendo metadados")
        if kind == "video":
            info = video_info(ref)
            main_id = info["id"]
            channel = {"channel_id": info.get("channel_id"), "channel_title": info.get("channel"),
                       "channel_url": info.get("channel_url")}
        else:
            channel = channel_meta(ref)
            info, main_id = None, None

        need_list = kind == "channel" or "titulos" in parts or "thumbs" in parts
        videos: list[dict] = []
        if need_list and channel.get("channel_url"):
            step("listando vídeos do canal")
            is_short = bool(info and (info.get("duration") or 0) <= 180)
            videos = channel_videos(channel["channel_url"], shorts=is_short)
            if not videos and is_short:
                videos = channel_videos(channel["channel_url"], shorts=False)
        if kind == "channel":
            if not videos:
                raise YouTubeError("não encontrei vídeos nesse canal")
            main_id = videos[0]["video_id"]
            if "roteiro" in parts or "ritmo" in parts:
                info = video_info(main_id)

        duration = int(info.get("duration") or 0) if info else None
        meta = {
            "video": info and {
                "id": info["id"], "title": info.get("title"), "duration_s": duration, "views": info.get("view_count"),
                "likes": info.get("like_count"), "upload_date": info.get("upload_date"),
                "language": info.get("language"), "chapters": [
                    {"start": c.get("start_time"), "title": c.get("title")} for c in (info.get("chapters") or [])][:50],
            },
            "channel": channel,
            "top_videos": videos[:30],
        }
        supa.update_breakdown(bid, {
            "metadata": meta, "video_id": main_id,
            "title": (info or {}).get("title") or channel.get("channel_title"),
            "channel_id": channel.get("channel_id"), "channel_title": channel.get("channel_title"),
            "thumbnail_url": thumb_url(main_id) if main_id else None,
        })

        # ---------- ritmo (sem IA) ----------
        cuts = None
        if "ritmo" in parts:
            step("medindo cortes (baixando 10 min em 360p, sem áudio)")
            try:
                cuts = measure_cuts(main_id, duration, workdir)
                result["ritmo"] = {"output": cuts, "cost_usd": 0}
                supa.update_breakdown(bid, {"cuts": cuts, "result": result})
            except YouTubeError as e:
                result["ritmo"] = {"error": str(e)}

        # ---------- roteiro ----------
        if "roteiro" in parts:
            step("baixando legendas")
            try:
                sub = download_subtitle(info, workdir)
            except YouTubeError as e:
                sub, result["roteiro"] = None, {"error": str(e)}
            if sub is None and "roteiro" not in result:
                result["roteiro"] = {"error": "o vídeo não tem legenda (nem automática); roteiro não analisado"}
            elif sub:
                segs, sub_info = sub
                transcript, tinfo = build_transcript(segs, duration)
                tinfo.update(sub_info)
                supa.update_breakdown(bid, {"transcript": transcript, "transcript_info": tinfo})
                step("analisando roteiro com IA")
                result["roteiro"] = _ai_part(supa, "desmontar_roteiro", {
                    "niche": niche,
                    "video": {"id": info["id"], "title": info.get("title"), "channel_title": info.get("channel"),
                              "duration_s": duration, "description": (info.get("description") or "")[:3000],
                              "chapters": meta["video"]["chapters"]},
                    "transcript": transcript, "transcript_truncated": tinfo["truncated"],
                    "words_per_minute": tinfo["words_per_minute"],
                    "cuts": cuts and {k: cuts[k] for k in ("analyzed_s", "cuts_per_min", "avg_shot_s",
                                                            "first30_cuts_per_min", "rest_cuts_per_min")},
                })
            supa.update_breakdown(bid, {"result": result})

        # ---------- títulos ----------
        if "titulos" in parts:
            step("analisando títulos com IA")
            items = videos[:30]
            if info and not any(v["video_id"] == info["id"] for v in items):
                items = [{"video_id": info["id"], "title": info.get("title"), "views": info.get("view_count")}] + items
            result["titulos"] = _ai_part(supa, "desmontar_titulos", {
                "niche": niche, "items": [{"video_id": v["video_id"], "title": v["title"], "views": v["views"]} for v in items],
            })
            supa.update_breakdown(bid, {"result": result})

        # ---------- thumbs ----------
        if "thumbs" in parts:
            step("analisando thumbs com IA")
            ids = ([main_id] if kind == "video" else []) + [v["video_id"] for v in videos if v["video_id"] != main_id]
            ids = ids[:6]
            by_id = {v["video_id"]: v for v in videos}
            items = []
            for vid in ids:
                v = by_id.get(vid) or {"title": (info or {}).get("title"), "views": (info or {}).get("view_count")}
                items.append({"video_id": vid, "title": v.get("title"), "views": v.get("views"), "thumb_url": thumb_url(vid)})
            result["thumbs"] = _ai_part(supa, "desmontar_thumbs", {
                "niche": niche, "target_video_id": main_id if kind == "video" else None, "items": items,
            })
            supa.update_breakdown(bid, {"result": result})

        total = round(sum(float(r.get("cost_usd") or 0) for r in result.values()), 6)
        supa.update_breakdown(bid, {"status": "pronto", "step": None, "result": result, "cost_usd": total})
        with _lock:
            JOBS[bid] = {"status": "pronto", "step": None}
    except Exception as e:  # noqa: BLE001  (registra qualquer falha no próprio desmonte)
        msg = str(e)[:500] or e.__class__.__name__
        with _lock:
            JOBS[bid] = {"status": "erro", "step": None, "error": msg}
        try:
            supa.update_breakdown(bid, {"status": "erro", "step": None, "error": msg, "result": result})
        except SupabaseError:
            pass
    finally:
        shutil.rmtree(workdir, ignore_errors=True)
