"""Motor local do Central Viral (FastAPI) — http://127.0.0.1:8865"""
import importlib.util
import platform
import shutil
import time

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import __version__
from .config import ALLOWED_ORIGINS

STARTED_AT = time.time()

app = FastAPI(title="Central Viral — Motor local", version=__version__)

# allow_private_network: o Chrome (Private/Local Network Access) só deixa um site
# público (GitHub Pages) chamar 127.0.0.1 se o preflight responder
# Access-Control-Allow-Private-Network: true. Vale só para as origens da lista.
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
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
    }
