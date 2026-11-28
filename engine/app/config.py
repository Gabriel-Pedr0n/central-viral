"""Configuração do motor, lida do ambiente / engine/.env (nunca versionado)."""
import os
from pathlib import Path

from dotenv import load_dotenv

ENGINE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(ENGINE_DIR / ".env")

HOST = "127.0.0.1"  # fixo: o motor nunca escuta na rede externa
PORT = int(os.getenv("ENGINE_PORT", "8865"))

_DEFAULT_ORIGINS = ",".join([
    "https://gabriel-pedr0n.github.io",
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://127.0.0.1:8000",
    "http://localhost:8000",
])
ALLOWED_ORIGINS = [
    o.strip() for o in os.getenv("ENGINE_ALLOWED_ORIGINS", _DEFAULT_ORIGINS).split(",") if o.strip()
]
