"""Laboratório de Clonagem (Fase 2).

- Ficha DNA do vídeo: baixa o vídeo SÓ para análise local (≤480p, sem áudio), mede cortes e ritmo (código),
  escolhe até 32 quadros (12 na versão resumida) e manda transcrição + números + quadros para a IA.
  Vídeo e quadros são apagados ao terminar; a transcrição fica só em engine/workspace/dna/ (fora do Git),
  para o medidor de originalidade. No banco ficam só a Ficha, as métricas e o hash da transcrição.
- Plano de canal PT-BR: lista os vídeos do canal com yt-dlp (sem cota da API), faz 3 fichas resumidas,
  cruza com o Niche Finder (concorrência em PT) e pede o plano à IA.
- Medidor de originalidade: só código (shingles de palavras + cosseno), sem IA e sem custo.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import re
import shutil
import subprocess
import tempfile
import threading
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

from . import narration
from .config import WORKSPACE
from .supa import SupabaseError, UserSupabase
from .youtube import VIDEO_ID, YouTubeError, _ytdlp, build_transcript, download_subtitle, video_info

EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="laboratorio")
DNA_DIR = WORKSPACE / "dna"
DNA_DIR.mkdir(exist_ok=True)
FRAME_STEP = 2.5           # 1 quadro a cada 2,5 s
MAX_FRAMES = {"completa": 32, "resumida": 12}
MAX_VIDEO_S = 1800         # analisa no máximo os primeiros 30 min
SCENE_THRESHOLD = 0.30
_PTS = re.compile(r"pts_time:([0-9.]+)")
_lock = threading.Lock()
JOBS: dict[int, dict] = {}


class LabError(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


# ---------- banco (com o JWT do usuário: RLS vale) ----------
def _insert(supa: UserSupabase, table: str, row: dict) -> dict:
    r = supa.s.post(f"{supa.rest}/{table}", json=row, headers={"Prefer": "return=representation"}, timeout=30)
    supa._check(r)
    return r.json()[0]


def _update(supa: UserSupabase, table: str, rid: int, data: dict) -> None:
    r = supa.s.patch(f"{supa.rest}/{table}", params={"id": f"eq.{rid}"}, json=data, headers={"Prefer": "return=minimal"}, timeout=30)
    supa._check(r)


def _select(supa: UserSupabase, table: str, **params) -> list[dict]:
    r = supa.s.get(f"{supa.rest}/{table}", params=params, timeout=30)
    supa._check(r)
    return r.json()


def _ai(supa: UserSupabase, feature: str, payload: dict) -> dict:
    res = supa.call_ai(feature, payload)
    if res.get("status") == "recusado":
        raise LabError("a IA recusou esta análise")
    return res


# ---------- mídia ----------
def _run(cmd: list[str], timeout: int) -> subprocess.CompletedProcess:
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def _download_video(video_id: str, workdir: Path) -> Path:
    out = workdir / "ref.%(ext)s"
    _ytdlp(["-f", "bv*[height<=480][ext=mp4]/bv*[height<=480]/wv*", "--download-sections", f"*0-{MAX_VIDEO_S}",
            "--no-part", "-o", str(out), f"https://www.youtube.com/watch?v={video_id}"], timeout=900)
    files = sorted(workdir.glob("ref.*"))
    if not files:
        raise LabError("o vídeo não foi baixado")
    return files[0]


def _duration(f: Path) -> float:
    r = _run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)], 60)
    try:
        return float(r.stdout.strip())
    except ValueError:
        return 0.0


def _cuts(f: Path) -> list[float]:
    r = _run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(f), "-vf", f"select='gt(scene,{SCENE_THRESHOLD})',showinfo",
              "-an", "-f", "null", "-"], 1800)
    return sorted({round(float(m.group(1)), 2) for m in _PTS.finditer(r.stderr)})


def _frames(f: Path, workdir: Path) -> list[tuple[float, Path]]:
    d = workdir / "q"
    d.mkdir(exist_ok=True)
    r = _run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(f), "-vf", f"fps=1/{FRAME_STEP},scale=512:-2",
              "-q:v", "5", str(d / "q_%05d.jpg")], 1800)
    if r.returncode != 0:
        raise LabError("ffmpeg não extraiu os quadros")
    files = sorted(d.glob("q_*.jpg"))
    return [(round(i * FRAME_STEP, 1), p) for i, p in enumerate(files)]


def pick_frames(all_frames: list[tuple[float, Path]], cuts: list[float], n: int) -> list[tuple[float, Path]]:
    """Prioriza o gancho (primeiros 30 s), depois os quadros logo após cada corte, e completa de forma uniforme."""
    if len(all_frames) <= n:
        return all_frames
    chosen: dict[int, tuple[float, Path]] = {}
    hook = [fr for fr in all_frames if fr[0] < 30][: max(4, n // 3)]
    for fr in hook:
        chosen[int(fr[0] * 10)] = fr
    times = [fr[0] for fr in all_frames]
    for c in cuts:
        if len(chosen) >= int(n * 0.7):
            break
        i = min(range(len(times)), key=lambda k: abs(times[k] - (c + 0.5)))
        chosen.setdefault(int(times[i] * 10), all_frames[i])
    step = len(all_frames) / max(1, n - len(chosen))
    k = 0.0
    while len(chosen) < n and k < len(all_frames):
        fr = all_frames[int(k)]
        chosen.setdefault(int(fr[0] * 10), fr)
        k += step
    return sorted(chosen.values())[:n]


def _transcript(info: dict, workdir: Path, duration: float) -> tuple[str, dict]:
    """Legenda do YouTube; sem legenda, Whisper local sobre o áudio (apagado depois)."""
    try:
        sub = download_subtitle(info, workdir)
    except YouTubeError:
        sub = None
    if sub:
        segs, sinfo = sub
        text, tinfo = build_transcript(segs, int(duration) or info.get("duration"))
        return text, {**tinfo, **sinfo, "source": "legenda"}
    if not narration.whisper_ready():
        return "", {"source": "nenhuma", "words": 0}
    out = workdir / "aud.%(ext)s"
    _ytdlp(["-f", "ba/bestaudio", "--download-sections", f"*0-{MAX_VIDEO_S}", "--no-part", "-o", str(out),
            f"https://www.youtube.com/watch?v={info['id']}"], timeout=900)
    files = sorted(workdir.glob("aud.*"))
    if not files:
        return "", {"source": "nenhuma", "words": 0}
    model = narration._whisper()
    segs_iter, meta = model.transcribe(narration.load_pcm(files[0]), language=None, vad_filter=True, beam_size=5)
    segs = [(s.start, s.text.strip()) for s in segs_iter if s.text.strip()]
    files[0].unlink(missing_ok=True)
    text, tinfo = build_transcript(segs, int(duration) or info.get("duration"))
    return text, {**tinfo, "lang": getattr(meta, "language", None), "source": "whisper"}


# ---------- Ficha DNA ----------
def analyze_video(supa: UserSupabase, video_id: str, mode: str = "completa", sheet_id: int | None = None,
                  translate: bool = True) -> dict:
    """Roda a análise completa e devolve {sheet, metrics, cost, transcript_lang}. Atualiza a linha se sheet_id."""
    if not VIDEO_ID.match(video_id):
        raise ValueError("vídeo inválido")
    workdir = Path(tempfile.mkdtemp(prefix="dna_", dir=WORKSPACE))
    step = (lambda t: _update(supa, "dna_sheets", sheet_id, {"step": t})) if sheet_id else (lambda t: None)
    cost = 0.0
    try:
        step("lendo metadados")
        info = video_info(video_id)
        step("baixando o vídeo só para análise (≤480p, sem áudio)")
        f = _download_video(video_id, workdir)
        dur = _duration(f)
        step("medindo cortes e ritmo (código)")
        cuts = _cuts(f)
        step("extraindo quadros")
        frames = pick_frames(_frames(f, workdir), cuts, MAX_FRAMES[mode])
        f.unlink(missing_ok=True)
        step("lendo a fala (legenda ou Whisper local)")
        transcript, tinfo = _transcript(info, workdir, dur)
        minutes = dur / 60 if dur else 0
        first = sum(1 for c in cuts if c < 30)
        metrics = {
            "duracao_s": round(info.get("duration") or dur), "analisado_s": round(dur), "cortes": len(cuts),
            "cortes_por_minuto": round(len(cuts) / minutes, 1) if minutes else None,
            "duracao_media_cena_s": round(dur / (len(cuts) + 1), 2) if dur else None,
            "cortes_por_minuto_0_30s": round(first * 2, 1),
            "palavras_por_minuto": tinfo.get("words_per_minute"), "palavras": tinfo.get("words"),
            "transcricao": tinfo.get("source"), "quadros_enviados": len(frames), "quadro_a_cada_s": FRAME_STEP,
        }
        step("montando a Ficha DNA com IA")
        res = _ai(supa, "dna_video", {
            "mode": mode,
            "video": {"id": video_id, "title": info.get("title"), "channel_title": info.get("channel"),
                      "duration_s": info.get("duration"), "views": info.get("view_count"),
                      "description": (info.get("description") or "")[:1500]},
            "metrics": metrics, "transcript": transcript, "transcript_lang": tinfo.get("lang") or info.get("language"),
            "frames": [{"t": t, "b64": base64.b64encode(p.read_bytes()).decode()} for t, p in frames],
        })
        cost += float(res.get("cost_usd") or 0)
        lang = (tinfo.get("lang") or info.get("language") or "").split("-")[0] or None
        sha = None
        if transcript:
            (DNA_DIR / f"{video_id}.txt").write_text(transcript, encoding="utf-8")
            sha = hashlib.sha256(transcript.encode("utf-8")).hexdigest()
            if translate and lang and lang != "pt":
                step("traduzindo a transcrição só para o medidor (fica no motor)")
                tr = _ai(supa, "dna_traducao", {"video_id": video_id, "transcript": transcript[:30_000]})
                cost += float(tr.get("cost_usd") or 0)
                (DNA_DIR / f"{video_id}.pt.txt").write_text(tr["output"]["traducao"], encoding="utf-8")
        return {"info": info, "sheet": res["output"], "metrics": metrics, "cost": cost, "lang": lang, "sha": sha,
                "from_cache": res.get("from_cache")}
    finally:
        shutil.rmtree(workdir, ignore_errors=True)  # vídeo, áudio e quadros nunca ficam


def start_video(supa: UserSupabase, video_id: str) -> int:
    if not VIDEO_ID.match(video_id):
        raise ValueError("vídeo inválido")
    row = _insert(supa, "dna_sheets", {"kind": "video", "video_id": video_id, "status": "processando", "step": "na fila"})
    EXECUTOR.submit(_video_job, supa, row["id"], video_id)
    return row["id"]


def _video_job(supa: UserSupabase, sid: int, video_id: str) -> None:
    try:
        r = analyze_video(supa, video_id, "completa", sid)
        _update(supa, "dna_sheets", sid, {
            "status": "pronto", "step": None, "error": None, "sheet": r["sheet"], "metrics": r["metrics"],
            "title": (r["info"].get("title") or "")[:500], "channel_title": (r["info"].get("channel") or "")[:300],
            "channel_id": r["info"].get("channel_id") if re.match(r"^UC[A-Za-z0-9_-]{22}$", r["info"].get("channel_id") or "") else None,
            "transcript_sha256": r["sha"], "transcript_lang": r["lang"], "cost_usd": round(r["cost"], 6),
        })
    except Exception as e:  # noqa: BLE001
        try:
            _update(supa, "dna_sheets", sid, {"status": "erro", "step": None, "error": (str(e) or e.__class__.__name__)[:500]})
        except SupabaseError:
            pass


# ---------- Plano de canal PT-BR ----------
def _flat(channel_id: str, tab: str, limit: int) -> list[dict]:
    try:
        r = _ytdlp(["-J", "--flat-playlist", "--playlist-end", str(limit), f"https://www.youtube.com/channel/{channel_id}/{tab}"], timeout=180)
    except YouTubeError:
        return []
    out = []
    for e in json.loads(r.stdout).get("entries") or []:
        if e.get("id") and VIDEO_ID.match(e["id"]):
            out.append({"video_id": e["id"], "title": e.get("title") or "", "views": e.get("view_count"), "duration_s": e.get("duration")})
    return out


def start_channel(supa: UserSupabase, channel_id: str) -> int:
    if not re.match(r"^UC[A-Za-z0-9_-]{22}$", channel_id):
        raise ValueError("canal inválido")
    row = _insert(supa, "dna_sheets", {"kind": "canal", "channel_id": channel_id, "status": "processando", "step": "na fila"})
    EXECUTOR.submit(_channel_job, supa, row["id"], channel_id)
    return row["id"]


def _channel_job(supa: UserSupabase, sid: int, channel_id: str) -> None:
    cost = 0.0
    try:
        step = lambda t: _update(supa, "dna_sheets", sid, {"step": t})  # noqa: E731
        step("lendo o canal")
        meta = (_select(supa, "channel_metrics", id=f"eq.{channel_id}",
                        select="id,title,lang,yt_category,category,subscriber_count,views_per_day,age_days,format") or [{}])[0]
        vids = _flat(channel_id, "videos", 60)
        shorts = _flat(channel_id, "shorts", 60)
        base = shorts if (meta.get("format") == "shorts" or len(shorts) > len(vids)) else vids
        if not base:
            raise LabError("não encontrei vídeos nesse canal")
        # yt-dlp costuma devolver Shorts sem contagem de views: completa com as views que o coletor já guardou
        missing = [v["video_id"] for v in base if not v.get("views")]
        if missing:
            known = {}
            for i in range(0, len(missing), 50):
                rows = _select(supa, "videos", select="id,view_count", id=f"in.({','.join(missing[i:i + 50])})")
                known.update({r["id"]: r["view_count"] for r in rows})
            for v in base:
                if not v.get("views") and known.get(v["video_id"]):
                    v["views"], v["views_source"] = known[v["video_id"]], "banco"
            if not any(v.get("views") for v in base):
                # nenhum dos listados está no banco: usa os mais vistos do canal que o coletor conhece
                rows = _select(supa, "videos", select="id,title,view_count,duration_s", channel_id=f"eq.{channel_id}",
                               order="view_count.desc.nullslast", limit="15")
                base = [{"video_id": r["id"], "title": r["title"] or "", "views": r["view_count"], "duration_s": r["duration_s"],
                         "views_source": "banco"} for r in rows] + base
        recent = base[:15]
        top = sorted(base, key=lambda v: v["views"] or 0, reverse=True)[:15]
        resumos = []
        for i, v in enumerate(top[:3], start=1):
            step(f"ficha resumida {i}/3: {v['title'][:60]}")
            try:
                r = analyze_video(supa, v["video_id"], "resumida", None, translate=False)
                cost += r["cost"]
                resumos.append({"titulo": v["title"], "views": v["views"], "medido": r["metrics"], "ficha": r["sheet"]})
            except Exception as e:  # noqa: BLE001  (segue com as fichas que deram certo)
                resumos.append({"titulo": v["title"], "erro": str(e)[:200]})
        step("medindo a concorrência no Brasil (Niche Finder)")
        comp = {}
        for key, col in (("mesma_categoria", "yt_category"), ("mesmo_tema", "category")):
            val = meta.get(col)
            if not val:
                continue
            rows = _select(supa, "channel_metrics", select="title,views_per_day,subscriber_count", lang="eq.pt",
                           yt_status="eq.active", **{col: f"eq.{val}"}, order="views_per_day.desc.nullslast", limit="200")
            vpd = [float(x["views_per_day"] or 0) for x in rows]
            comp[key] = {"valor": val, "canais_pt": len(rows), "views_dia_media": round(sum(vpd) / len(vpd)) if vpd else 0,
                         "top3": [x["title"] for x in rows[:3]]}
        step("montando o plano com IA")
        res = _ai(supa, "plano_canal", {
            "channel": {"id": channel_id, "title": meta.get("title"), "lang": meta.get("lang"), "subscribers": meta.get("subscriber_count"),
                        "views_per_day": meta.get("views_per_day"), "age_days": meta.get("age_days"), "category": meta.get("yt_category")},
            "top": top, "recent": recent, "resumos": resumos, "competition": comp,
        })
        cost += float(res.get("cost_usd") or 0)
        plan = res["output"]
        _update(supa, "dna_sheets", sid, {
            "status": "pronto", "step": None, "sheet": plan, "title": (meta.get("title") or channel_id)[:500],
            "channel_title": (meta.get("title") or "")[:300], "cost_usd": round(cost, 6),
            "metrics": {"videos_lidos": len(base), "top3": [{"titulo": v["title"], "views": v["views"]} for v in top[:3]], "fichas_resumidas": len([r for r in resumos if "ficha" in r]), "concorrencia_pt": comp},
        })
        ev = plan.get("estilo_visual") or ""
        style = (ev if isinstance(ev, str) else "; ".join(f"{k}: {v}" for k, v in ev.items() if v))[:4000]
        _insert(supa, "my_channels", {
            "name": (plan["proposta_ptbr"]["nomes"] or ["Canal planejado"])[0][:120], "status": "planejado",
            "inspiration_channel_id": channel_id, "plan": plan, "visual_style": style, "dna_sheet_id": sid,
            "default_style_block": style[:3000] or None, "lang": "pt",
        })
    except Exception as e:  # noqa: BLE001
        try:
            _update(supa, "dna_sheets", sid, {"status": "erro", "step": None, "error": (str(e) or e.__class__.__name__)[:500], "cost_usd": round(cost, 6)})
        except SupabaseError:
            pass


# ---------- Medidor de originalidade (código) ----------
_SENT = re.compile(r"(?<=[.!?…])\s+")


def _norm_words(text: str) -> list[str]:
    text = re.sub(r"\[\d{1,2}:\d{2}\]", " ", text or "")
    t = unicodedata.normalize("NFKD", text.lower())
    t = "".join(c for c in t if not unicodedata.combining(c))
    return re.findall(r"[a-z0-9]+", t)


def _shingles(words: list[str], n: int) -> set[tuple[str, ...]]:
    return {tuple(words[i:i + n]) for i in range(max(0, len(words) - n + 1))}


def _cosine(a: list[str], b: list[str]) -> float:
    """Cosseno entre vetores de bigramas (mais sensível a frases parecidas do que a palavras soltas do mesmo tema)."""
    def vec(w):
        v: dict[tuple[str, str], int] = {}
        for i in range(len(w) - 1):
            k = (w[i], w[i + 1])
            v[k] = v.get(k, 0) + 1
        return v
    va, vb = vec(a), vec(b)
    dot = sum(c * vb.get(k, 0) for k, c in va.items())
    na = math.sqrt(sum(c * c for c in va.values()))
    nb = math.sqrt(sum(c * c for c in vb.values()))
    return dot / (na * nb) if na and nb else 0.0


def similarity(new_text: str, ref_text: str, n: int = 5) -> dict:
    a, b = _norm_words(new_text), _norm_words(ref_text)
    sa, sb = _shingles(a, n), _shingles(b, n)
    contain = len(sa & sb) / len(sa) if sa else 0.0
    cos = _cosine(a, b)
    ref4 = _shingles(b, 4)
    passages = []
    for sent in _SENT.split(new_text.strip()):
        w = _norm_words(sent)
        s4 = _shingles(w, 4)
        if len(w) >= 6 and s4:
            share = len(s4 & ref4) / len(s4)
            if share >= 0.3:
                passages.append({"trecho": sent.strip()[:500], "pct": round(share * 100)})
    return {"pct": round(max(contain, cos) * 100, 1), "shingles_pct": round(contain * 100, 1), "cosseno_pct": round(cos * 100, 1),
            "passages": sorted(passages, key=lambda x: -x["pct"])[:20]}


def originality(supa: UserSupabase, pid: int) -> dict:
    pr = supa.get_production(pid)
    if not pr.get("dna_sheet_id"):
        raise ValueError("esta produção não veio do Laboratório (sem referência para comparar)")
    sh = (_select(supa, "dna_sheets", id=f"eq.{pr['dna_sheet_id']}", select="video_id,transcript_sha256") or [{}])[0]
    vid = sh.get("video_id")
    sc = pr.get("script") or {}
    text = f"{sc.get('gancho_escolhido') or ''} {sc.get('narracao') or ''}".strip()
    if not text:
        raise ValueError("gere o roteiro antes de medir a originalidade")
    refs = {"original": DNA_DIR / f"{vid}.txt", "traducao_pt": DNA_DIR / f"{vid}.pt.txt"}
    results = {k: similarity(text, p.read_text(encoding="utf-8")) for k, p in refs.items() if vid and p.exists()}
    if not results:
        raise ValueError("a transcrição da referência não está neste motor (gere a Ficha DNA aqui de novo)")
    worst_key = max(results, key=lambda k: results[k]["pct"])
    worst = results[worst_key]
    lim = 30.0
    rows = _select(supa, "settings", key="eq.originalidade.limite_pct", select="value")
    if rows:
        try:
            lim = float(rows[0]["value"]["value"])
        except (KeyError, TypeError, ValueError):
            pass
    out = {"pct": worst["pct"], "limit_pct": lim, "blocked": worst["pct"] > lim, "compared_with": worst_key,
           "detail": {k: {x: v[x] for x in ("pct", "shingles_pct", "cosseno_pct")} for k, v in results.items()},
           "passages": worst["passages"], "checked_at": _now(), "method": "shingles de 5 palavras + cosseno de bigramas (código)"}
    supa.update_production(pid, {"originality": out})
    return out
