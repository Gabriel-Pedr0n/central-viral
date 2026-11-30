"""ElevenLabs (chave só em engine/.env: ELEVENLABS_API_KEY). Modelo eleven_multilingual_v2."""
from __future__ import annotations

import base64
import os

import requests

API = "https://api.elevenlabs.io/v1"
MODEL = "eleven_multilingual_v2"


class TTSError(Exception):
    pass


def _headers() -> dict:
    k = os.getenv("ELEVENLABS_API_KEY", "").strip()
    if not k:
        raise TTSError("ELEVENLABS_API_KEY não configurada no engine/.env")
    return {"xi-api-key": k}


def list_voices() -> list[dict]:
    r = requests.get(f"{API}/voices", headers=_headers(), timeout=30)
    if r.status_code >= 300:
        raise TTSError(f"ElevenLabs respondeu {r.status_code} ao listar vozes")
    return [{"voice_id": v["voice_id"], "name": v.get("name"), "category": v.get("category"),
             "labels": v.get("labels") or {}, "preview_url": v.get("preview_url")} for v in r.json().get("voices", [])]


def synthesize(text: str, voice_id: str) -> tuple[bytes, list[dict], float]:
    """Retorna (mp3, palavras [{w,s,e}], duração). Usa o endpoint with-timestamps."""
    r = requests.post(f"{API}/text-to-speech/{voice_id}/with-timestamps",
                      params={"output_format": "mp3_44100_128"}, headers=_headers(), timeout=300,
                      json={"text": text, "model_id": MODEL,
                            "voice_settings": {"stability": 0.45, "similarity_boost": 0.8, "style": 0.15}})
    if r.status_code >= 300:
        try:
            msg = r.json().get("detail", {})
            msg = msg.get("message") if isinstance(msg, dict) else str(msg)
        except ValueError:
            msg = r.text[:200]
        raise TTSError(f"ElevenLabs {r.status_code}: {msg}"[:300])
    d = r.json()
    audio = base64.b64decode(d["audio_base64"])
    al = d.get("alignment") or d.get("normalized_alignment") or {}
    chars, starts, ends = al.get("characters", []), al.get("character_start_times_seconds", []), al.get("character_end_times_seconds", [])
    words, cur, s = [], "", None
    for ch, st, en in zip(chars, starts, ends):
        if ch.isspace():
            if cur:
                words.append({"w": cur, "s": round(s, 3), "e": round(prev_e, 3)})
            cur, s = "", None
            continue
        if s is None:
            s = st
        cur += ch
        prev_e = en
    if cur:
        words.append({"w": cur, "s": round(s, 3), "e": round(prev_e, 3)})
    duration = ends[-1] if ends else 0.0
    return audio, words, round(duration, 3)
