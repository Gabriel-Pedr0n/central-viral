"""Motor local do Central Viral (FastAPI) — http://127.0.0.1:8865"""
import importlib.util
import platform
import shutil
import time

from typing import Literal

from fastapi import FastAPI, Header, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import __version__, breakdown
from .config import ALLOWED_ORIGINS
from .supa import SupabaseError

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
        "features": ["desmontar"],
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
