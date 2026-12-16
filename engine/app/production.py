"""Produção de Shorts: narração (ElevenLabs, só com o interruptor ligado; o padrão é upload em narration.py), mídia das cenas (Pixabay/Wikimedia → baixada → Storage), montagem e thumb.
Tudo é feito com o JWT do usuário; os arquivos ficam no bucket privado `producoes/<user_id>/<produção>/`."""
from __future__ import annotations

import mimetypes
import shutil
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import media, render, tts
from .config import ENGINE_DIR, WORKSPACE
from .supa import UserSupabase

EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix="producao")
MUSIC_DIR = ENGINE_DIR / "musicas"
MUSIC_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".flac"}


def _base(supa: UserSupabase, pid: int) -> str:
    return f"{supa.user_id()}/{pid}"


def full_text(pr: dict) -> str:
    s = pr.get("script") or {}
    return f"{(s.get('gancho_escolhido') or '').strip()} {(s.get('narracao') or '').strip()}".strip()


# ---------- narração ----------
def narrate(supa: UserSupabase, pid: int, voice_id: str) -> dict:
    if not supa.elevenlabs_enabled():
        raise ValueError("ElevenLabs desligado (Configurações → Narração). Nenhuma chamada foi feita.")
    pr = supa.get_production(pid)
    text = full_text(pr)
    if not text or (pr["stage_status"].get("roteiro") != "pronto"):
        raise ValueError("aprove o roteiro antes de narrar")
    supa.set_stage(pid, "narracao", "gerando")
    try:
        audio, words, dur = tts.synthesize(text, voice_id)
        path = f"{_base(supa, pid)}/narracao.mp3"
        supa.upload(path, audio, "audio/mpeg")
        nar = {"path": path, "duration_s": dur, "words": words, "voice_id": voice_id, "chars": len(text),
               "source": "elevenlabs", "provisional": False}
        supa.set_stage(pid, "narracao", "pronto",
                       extra={"narration": nar, "tts_chars": (pr.get("tts_chars") or 0) + len(text)})
        return {"duration_s": dur, "chars": len(text), "words": len(words)}
    except Exception as e:
        supa.set_stage(pid, "narracao", "erro", str(e))
        raise


# ---------- jobs (regra 7: trabalho longo vira job com progresso) ----------
def job_start(supa: UserSupabase, kind: str, pid: int, params: dict | None = None) -> int | None:
    try:
        r = supa.s.post(f"{supa.rest}/jobs", json={"kind": kind, "status": "rodando", "production_id": pid, "params": params or {}},
                        headers={"Prefer": "return=representation"}, timeout=30)
        supa._check(r)
        return r.json()[0]["id"]
    except Exception:  # noqa: BLE001  (o job é só acompanhamento; não derruba a montagem)
        return None


def job_update(supa: UserSupabase, jid: int | None, **data) -> None:
    if not jid:
        return
    try:
        if data.get("status") in ("pronto", "erro"):
            from datetime import datetime, timezone
            data["finished_at"] = datetime.now(timezone.utc).isoformat()
        supa.s.patch(f"{supa.rest}/jobs", params={"id": f"eq.{jid}"}, json=data, headers={"Prefer": "return=minimal"}, timeout=30)
    except Exception:  # noqa: BLE001
        pass


def progress_cb(supa: UserSupabase, jid: int | None, start: float = 5, end: float = 85):
    last = {"t": 0.0}

    def cb(i: int, n: int) -> None:
        import time
        if time.time() - last["t"] < 4 and i + 1 < n:
            return
        last["t"] = time.time()
        job_update(supa, jid, progress=round(start + (end - start) * i / max(n, 1), 1), result={"etapa": f"cena {i + 1} de {n}"})
    return cb


def chapter_cards(scenes: list[dict], times) -> list[tuple[float, str]]:
    """Cartela do capítulo (~2 s) sobre a primeira cena de cada capítulo."""
    cards, prev = [], None
    for s, (st, _en) in zip(scenes, times):
        cap = s.get("capitulo")
        if cap and cap != prev:
            cards.append((float(st), cap))
        prev = cap
    return cards


def scene_files(supa: UserSupabase, scenes: list[dict], tmp: Path, allow_placeholders: bool) -> tuple[list[dict], int]:
    """Baixa a mídia de cada cena (uma vez por arquivo, para reaproveitamentos); sem mídia → cartela "imagem pendente"."""
    cache: dict[str, Path] = {}
    items, pend = [], 0
    for i, s in enumerate(scenes):
        try:
            m = scene_media(scenes, i)
        except ValueError:
            if not allow_placeholders:
                raise
            f = render.placeholder(tmp / f"pend_{i:03d}.png", i, s.get("rotulo_pt") or s.get("visual_pt") or s.get("frase") or "")
            items.append({"file": f, "kind": "image", "framing": "normal", "fit": "hold", "keep_audio": False})
            pend += 1
            continue
        if m["path"] not in cache:
            f = tmp / f"src_{i:03d}{Path(m['path']).suffix}"
            f.write_bytes(supa.download(m["path"]))
            cache[m["path"]] = f
        items.append({"file": cache[m["path"]], "kind": m["kind"], "frase": s.get("frase"), "framing": s.get("framing") or "normal",
                      "fit": s.get("fit") or "hold", "keep_audio": bool(s.get("keep_audio"))})
    return items, pend


# ---------- mídia das cenas ----------
def scene_media(scenes: list[dict], i: int) -> dict:
    """Mídia da cena; se a cena reaproveita a imagem de outra (reuse_of), usa a mídia daquela."""
    s = scenes[i]
    m = s.get("media") or {}
    if not m.get("path") and s.get("reuse_of") is not None:
        j = int(s["reuse_of"])
        if 0 <= j < len(scenes) and j != i:
            m = scenes[j].get("media") or {}
    if not m.get("path"):
        raise ValueError(f"a cena {i + 1} não tem imagem nem reaproveitamento")
    return m



def _credits(scenes: list[dict]) -> list[dict]:
    out, seen = [], set()
    for s in scenes:
        m = s.get("media") or {}
        if m.get("path") and m.get("credit") and m["credit"] not in seen:
            seen.add(m["credit"])
            out.append({"provider": m.get("provider"), "credit": m["credit"], "license": m.get("license"),
                        "author": m.get("author"), "page_url": m.get("page_url"), "license_url": m.get("license_url"),
                        "attribution_required": m.get("attribution_required", False)})
    return out


def _img_ext(f: Path) -> str:
    head = f.read_bytes()[:12]
    if head.startswith(b"\x89PNG"):
        return ".png"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return ".webp"
    if head.startswith(b"\xff\xd8"):
        return ".jpg"
    raise media.MediaError("o arquivo baixado não é uma imagem JPEG/PNG/WebP")


def use_media(supa: UserSupabase, pid: int, idx: int, item: dict) -> dict:
    """Baixa o arquivo da base (nunca usamos a URL dela no vídeo) e grava no Storage."""
    pr = supa.get_production(pid)
    scenes = pr.get("scenes") or []
    if not (0 <= idx < len(scenes)):
        raise ValueError("cena inválida")
    tmp = Path(tempfile.mkdtemp(dir=WORKSPACE))
    try:
        f = media.download(item, tmp / "m.bin")
        ext = ".mp4" if item.get("kind") == "video" else _img_ext(f)
        f = f.rename(f.with_suffix(ext))
        path = f"{_base(supa, pid)}/cena_{idx:02d}{ext}"
        supa.upload(path, f.read_bytes(), mimetypes.guess_type(f.name)[0] or "application/octet-stream")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    scenes[idx]["media"] = {
        "path": path, "kind": item.get("kind", "image"), "provider": item.get("provider"),
        "license": item.get("license"), "author": item.get("author"), "page_url": item.get("page_url"),
        "credit": item.get("credit"), "attribution_required": item.get("attribution_required", False),
        "license_url": item.get("license_url"), "source_type": "banco",
    }
    done = all((s.get("media") or {}).get("path") for s in scenes)
    st = {**pr["stage_status"], "visual": "pronto" if done else "pendente"}
    supa.update_production(pid, {"scenes": scenes, "credits": _credits(scenes), "stage_status": st})
    return scenes[idx]["media"]


def list_music() -> list[str]:
    MUSIC_DIR.mkdir(exist_ok=True)
    return sorted(p.name for p in MUSIC_DIR.iterdir() if p.suffix.lower() in MUSIC_EXT)


# ---------- montagem ----------
def start_render(supa: UserSupabase, pid: int, music: dict | None, volume_db: float, allow_placeholders: bool = False) -> None:
    pr = supa.get_production(pid)
    st = pr["stage_status"]
    if st.get("narracao") not in ("pronto", "revisar") or not (pr.get("narration") or {}).get("path"):
        raise ValueError("envie o áudio da narração antes de montar (sem áudio, use a Prévia muda)")
    if st.get("visual") != "pronto" and not allow_placeholders:
        raise ValueError("o visual precisa estar pronto (ou monte com cartelas nas cenas sem imagem, só para teste)")
    if music and music.get("source") == "pasta" and music.get("name") not in list_music():
        raise ValueError("música não encontrada em engine/musicas")
    supa.set_stage(pid, "montagem", "gerando")
    EXECUTOR.submit(_render_job, supa, pid, music, volume_db, allow_placeholders)


def _render_job(supa: UserSupabase, pid: int, music: dict | None, volume_db: float, allow_placeholders: bool = False) -> None:
    tmp = Path(tempfile.mkdtemp(dir=WORKSPACE))
    jid = job_start(supa, "montagem", pid, {"placeholders": allow_placeholders})
    try:
        pr = supa.get_production(pid)
        render.use_format(pr.get("format"))
        nar = pr["narration"]
        (tmp / "narracao.mp3").write_bytes(supa.download(nar["path"]))
        job_update(supa, jid, progress=2, result={"etapa": "baixando as imagens"})
        scenes, pend = scene_files(supa, pr["scenes"], tmp, allow_placeholders)
        mfile = None
        if music and music.get("source") == "pasta":
            mfile = tmp / ("musica" + Path(music["name"]).suffix)
            shutil.copy(MUSIC_DIR / music["name"], mfile)
        elif music and music.get("source") == "upload":
            mfile = tmp / ("musica" + Path(music["path"]).suffix)
            mfile.write_bytes(supa.download(music["path"]))
        out = tmp / "final.mp4"
        times = (pr.get("alignment") or {}).get("scene_times") if nar.get("source") != "elevenlabs" else None
        if times and len(times) != len(scenes):
            times = None
        times = times or render.scene_times(scenes, nar["words"], nar["duration_s"])
        info = render.assemble(tmp, scenes, tmp / "narracao.mp3", nar["words"], nar["duration_s"], mfile, volume_db, out, times,
                               cards=chapter_cards(pr["scenes"], times), progress=progress_cb(supa, jid))
        job_update(supa, jid, progress=92, result={"etapa": "enviando o vídeo"})
        path = f"{_base(supa, pid)}/final.mp4"
        supa.upload(path, out.read_bytes(), "video/mp4")
        info["placeholders"] = pend
        job_update(supa, jid, status="pronto", progress=100, result={"path": path, "duracao_s": info["duration_s"], "cartelas": pend})
        supa.set_stage(pid, "montagem", "pronto", extra={
            "render": {"path": path, **info},
            "music": music and {**music, "volume_db": volume_db},
            "publish": {**(pr.get("publish") or {}), "provisional_voice": bool(nar.get("provisional"))},
        })
    except Exception as e:  # noqa: BLE001
        job_update(supa, jid, status="erro", error=(str(e) or e.__class__.__name__)[:500])
        try:
            supa.set_stage(pid, "montagem", "erro", str(e) or e.__class__.__name__)
        except Exception:  # noqa: BLE001
            pass
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ---------- thumb ----------
def make_thumb(supa: UserSupabase, pid: int, scene_idx: int, text: str) -> str:
    pr = supa.get_production(pid)
    rd = pr.get("render") or {}
    if not rd.get("path"):
        raise ValueError("monte o vídeo antes da thumb")
    scenes = pr.get("scenes") or []
    sc = scenes[min(max(scene_idx, 0), len(scenes) - 1)]
    media_path = (sc.get("media") or {}).get("path")
    if not media_path:
        raise ValueError("essa cena não tem mídia")
    tmp = Path(tempfile.mkdtemp(dir=WORKSPACE))
    try:
        src = tmp / f"capa_src{Path(media_path).suffix}"
        src.write_bytes(supa.download(media_path))
        at = 1.0 if sc["media"].get("kind") == "video" else 0.0
        render.thumbnail(src, at, text, tmp / "thumb.jpg", tmp)
        path = f"{_base(supa, pid)}/thumb.jpg"
        supa.upload(path, (tmp / "thumb.jpg").read_bytes(), "image/jpeg")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    pub = {**(pr.get("publish") or {}), "thumb_path": path, "texto_thumb": text}
    supa.update_production(pid, {"publish": pub})
    return path


# ---------- aprovação: narra (agora sim gasta créditos) e monta ----------
DIVERGENCE = 0.30  # cena de clipe com duração real >30% diferente da estimada pausa a montagem


def start_approve(supa: UserSupabase, pid: int, voice_id: str, music: dict | None, volume_db: float) -> None:
    """Só usado no modo API ElevenLabs (interruptor ligado). Nos outros modos o portal aprova sem chamar o motor."""
    if not supa.elevenlabs_enabled():
        raise ValueError("ElevenLabs desligado: use o upload de áudio na etapa Narração")
    pr = supa.get_production(pid)
    if pr["stage_status"].get("roteiro") != "pronto":
        raise ValueError("aprove o roteiro antes")
    scenes = pr.get("scenes") or []
    missing = [i + 1 for i, s in enumerate(scenes) if not (s.get("media") or {}).get("path") and s.get("reuse_of") is None]
    if not scenes or missing:
        raise ValueError(f"cenas sem arquivo: {missing}")
    supa.set_stage(pid, "montagem", "gerando")
    EXECUTOR.submit(_approve_job, supa, pid, voice_id, music, volume_db)


def _approve_job(supa: UserSupabase, pid: int, voice_id: str, music: dict | None, volume_db: float) -> None:
    try:
        info = narrate(supa, pid, voice_id)
        pr = supa.get_production(pid)
        # ritmo real desta voz → próximas estimativas de duração ficam melhores
        if pr.get("channel_id") and info["duration_s"]:
            wpm = round(info["words"] / (info["duration_s"] / 60), 1)
            if 60 <= wpm <= 260:
                supa.s.patch(f"{supa.rest}/my_channels", params={"id": f"eq.{pr['channel_id']}"},
                             json={"measured_wpm": wpm}, headers={"Prefer": "return=minimal"}, timeout=30)
        nar = pr["narration"]
        times = render.scene_times(pr["scenes"], nar["words"], nar["duration_s"])
        off = []
        for s, (st, en) in zip(pr["scenes"], times):
            est = s.get("dur_est")
            if (s.get("media") or {}).get("kind") == "video" and est:
                real = en - st
                if abs(real - est) / est > DIVERGENCE:
                    off.append(f"cena {s['idx'] + 1}: estimada {est:.1f}s, real {real:.1f}s")
        if off:
            supa.set_stage(pid, "montagem", "revisar",
                           "a narração ficou bem diferente do estimado em cenas de clipe; revise e clique em Montar: " + "; ".join(off))
            return
    except Exception as e:  # noqa: BLE001
        try:
            supa.set_stage(pid, "montagem", "erro", f"narração falhou: {e}")
        except Exception:  # noqa: BLE001
            pass
        return
    _render_job(supa, pid, music, volume_db)
