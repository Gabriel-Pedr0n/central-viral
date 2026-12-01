"""Motor local do Central Viral (FastAPI) — http://127.0.0.1:8865"""
import importlib.util
import os
import platform
import shutil
import time

from typing import Literal

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import __version__, breakdown, media, production, render, research, tts
from .config import ALLOWED_ORIGINS
from .supa import SupabaseError, UserSupabase

STARTED_AT = time.time()

app = FastAPI(title="Central Viral — Motor local", version=__version__)

# allow_private_network: o Chrome (Private/Local Network Access) só deixa um site
# público (GitHub Pages) chamar 127.0.0.1 se o preflight responder
# Access-Control-Allow-Private-Network: true. Vale só para as origens da lista.
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["authorization", "content-type"],
    allow_private_network=True,
    max_age=600,
)


def _tool_available(binary: str, module: str | None = None) -> bool:
    if shutil.which(binary):
        return True
    return bool(module and importlib.util.find_spec(module))


@app.get("/health")
def health():
    return {
        "status": "ok",
        "service": "central-viral-engine",
        "version": __version__,
        "uptime_s": int(time.time() - STARTED_AT),
        "python": platform.python_version(),
        "tools": {
            "ffmpeg": _tool_available("ffmpeg"),
            "yt_dlp": _tool_available("yt-dlp", "yt_dlp"),
        },
        "features": ["desmontar", "producao"],
        "keys": {"elevenlabs": bool(os.getenv("ELEVENLABS_API_KEY", "").strip()),
                 "pixabay": bool(os.getenv("PIXABAY_API_KEY", "").strip())},
    }


class DesmontarIn(BaseModel):
    url: str = Field(min_length=10, max_length=300)
    parts: list[Literal["thumbs", "titulos", "roteiro", "ritmo"]] = Field(min_length=1, max_length=4)
    niche: str | None = Field(default=None, max_length=200)


def _jwt(authorization: str | None) -> str:
    token = (authorization or "").removeprefix("Bearer ").strip()
    if not token:
        raise HTTPException(401, "faça login no portal")
    return token


@app.post("/desmontar")
def desmontar(body: DesmontarIn, authorization: str | None = Header(default=None)):
    """Cria o desmonte em breakdowns (com o JWT do usuário) e processa em segundo plano."""
    try:
        bid = breakdown.start(body.url, body.parts, body.niche, _jwt(authorization))
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except SupabaseError as e:
        raise HTTPException(401 if e.status in (401, 403) else 502, f"Supabase: {e}") from e
    return {"id": bid}


@app.get("/desmontar/{bid}")
def desmontar_status(bid: int):
    """Progresso em memória (só deste motor). O portal lê o resultado completo no banco."""
    job = breakdown.JOBS.get(bid)
    if not job:
        raise HTTPException(404, "desmonte não encontrado neste motor")
    return job


# ======================= Produção (Shorts) =======================
def _errors(fn):
    """Converte erros conhecidos em HTTP com mensagem em português."""
    try:
        return fn()
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except SupabaseError as e:
        raise HTTPException(401 if e.status in (401, 403) else 502, f"Supabase: {e}") from e
    except (tts.TTSError, media.MediaError, render.RenderError, research.ResearchError) as e:
        raise HTTPException(502, str(e)) from e
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001  (sem isso o navegador vê só "Failed to fetch", sem CORS)
        raise HTTPException(500, f"erro no motor: {e.__class__.__name__}: {e}"[:300]) from e


@app.get("/vozes")
def vozes(authorization: str | None = Header(default=None)):
    _jwt(authorization)
    return _errors(lambda: {"voices": tts.list_voices()})


class NarracaoIn(BaseModel):
    voice_id: str = Field(pattern=r"^[A-Za-z0-9]{10,40}$")


@app.post("/producao/{pid}/narracao")
def narracao(pid: int, body: NarracaoIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: production.narrate(supa, pid, body.voice_id))


@app.get("/midia/buscar")
def midia_buscar(provider: Literal["pixabay", "wikimedia", "openverse", "loc", "archive"], q: str, kind: Literal["image", "video"] = "image",
                 authorization: str | None = Header(default=None)):
    _jwt(authorization)
    if not 2 <= len(q.strip()) <= 100:
        raise HTTPException(400, "busca de 2 a 100 caracteres")
    return _errors(lambda: media.search(provider, q, kind))


class MidiaIn(BaseModel):
    item: dict


@app.post("/producao/{pid}/cena/{idx}/midia")
def cena_midia(pid: int, idx: int, body: MidiaIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    if body.item.get("provider") not in media.PROVIDERS:
        raise HTTPException(400, "base de mídia inválida")
    return _errors(lambda: production.use_media(supa, pid, idx, body.item))


@app.get("/musicas")
def musicas():
    return {"files": production.list_music()}


class MontarIn(BaseModel):
    music: dict | None = None
    volume_db: float = Field(default=-18, ge=-40, le=0)


@app.post("/producao/{pid}/montar")
def montar(pid: int, body: MontarIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    _errors(lambda: production.start_render(supa, pid, body.music, body.volume_db))
    return {"ok": True}


class ThumbIn(BaseModel):
    scene_idx: int = Field(ge=0, le=200)
    text: str = Field(min_length=1, max_length=60)


@app.post("/producao/{pid}/thumb")
def thumb(pid: int, body: ThumbIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: {"path": production.make_thumb(supa, pid, body.scene_idx, body.text)})


class AprovarIn(BaseModel):
    voice_id: str = Field(pattern=r"^[A-Za-z0-9]{10,40}$")
    music: dict | None = None
    volume_db: float = Field(default=-18, ge=-40, le=0)


@app.post("/producao/{pid}/aprovar")
def aprovar(pid: int, body: AprovarIn, authorization: str | None = Header(default=None)):
    """Portão de aprovação: só aqui a narração (créditos do ElevenLabs) é gerada; depois monta."""
    supa = UserSupabase(_jwt(authorization))
    _errors(lambda: production.start_approve(supa, pid, body.voice_id, body.music, body.volume_db))
    return {"ok": True}


# ---------- Modo Documental: pesquisa de fontes ----------
class FontesIn(BaseModel):
    urls: list[str] = Field(min_length=1, max_length=8)
    pasted: dict[str, str] = Field(default_factory=dict)  # url -> texto colado à mão (não é salvo)
    append: bool = False  # acrescenta fatos sem apagar a tabela revisada


@app.post("/documental/{pid}/fontes")
def documental_fontes(pid: int, body: FontesIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    pasted = {k: v[:40000] for k, v in body.pasted.items()}
    return _errors(lambda: research.research(supa, pid, [u.strip() for u in body.urls if u.strip()], pasted, body.append))
