"""Narração plugável: upload de áudio (padrão), voz provisória local (Windows SAPI) e alinhamento com o roteiro.

- Nada aqui chama o ElevenLabs. O ElevenLabs continua em tts.py, atrás do interruptor em settings.
- O áudio enviado é validado (formato e duração ≤ 30 min), normalizado (loudnorm −14 LUFS) e convertido para MP3.
- faster-whisper (modelo small, local, grátis) transcreve com tempo por palavra; o alinhamento com o roteiro
  dá o tempo de cada palavra DO ROTEIRO (legenda com a grafia certa), o tempo de cada cena e os avisos.
"""
from __future__ import annotations

import difflib
import json
import re
import shutil
import subprocess
import tempfile
import threading
import unicodedata
from pathlib import Path

from . import render
from .config import ENGINE_DIR, WORKSPACE
from .supa import UserSupabase

MAX_SECONDS = 30 * 60
MIN_SECONDS = 2.0
AUDIO_EXT = {".mp3", ".wav", ".m4a", ".ogg", ".flac", ".aac", ".webm"}
MODEL_DIR = ENGINE_DIR / "models"
MODEL_NAME = "small"
SAPI_VOICE = "Microsoft Maria Desktop"

_model = None
_model_lock = threading.Lock()


class NarrationError(Exception):
    pass


# ---------- texto ----------
def script_text(pr: dict) -> str:
    s = pr.get("script") or {}
    return f"{(s.get('gancho_escolhido') or '').strip()} {(s.get('narracao') or '').strip()}".strip()


def _norm(w: str) -> str:
    w = unicodedata.normalize("NFKD", w.lower())
    w = "".join(c for c in w if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", w)


def _tokens(text: str) -> list[str]:
    return [t for t in re.split(r"\s+", text.strip()) if t]


def _scene_word_counts(pr: dict, n_script: int) -> list[int]:
    """Nº de palavras do roteiro coberto por cada cena (pela 'frase'); o gancho entra na 1ª cena."""
    scenes = pr.get("scenes") or []
    if not scenes:
        return []
    counts = [max(1, len(_tokens(s.get("frase") or ""))) for s in scenes]
    hook = len(_tokens((pr.get("script") or {}).get("gancho_escolhido") or ""))
    counts[0] += hook
    tot = sum(counts)
    if tot != n_script and tot:  # frases editadas à parte: reescala para cobrir o texto inteiro
        scaled = [c * n_script / tot for c in counts]
        acc, out = 0.0, []
        for c in scaled:
            nxt = acc + c
            out.append(max(1, round(nxt) - round(acc)))
            acc = nxt
        out[-1] = max(1, n_script - sum(out[:-1]))
        counts = out
    return counts


# ---------- ffmpeg ----------
def _probe_audio(path: Path) -> float:
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_type:format=duration,format_name",
                        "-of", "json", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace")
    d = json.loads(r.stdout or "{}")
    if not any(s.get("codec_type") == "audio" for s in d.get("streams", [])):
        raise NarrationError("o arquivo não tem áudio (envie MP3 ou WAV)")
    return float((d.get("format") or {}).get("duration") or 0)


def _ff(args: list[str], cwd: Path) -> None:
    r = subprocess.run(["ffmpeg", "-hide_banner", "-y", "-loglevel", "error", *args], cwd=cwd,
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
    if r.returncode != 0:
        raise NarrationError(f"ffmpeg: {(r.stderr or 'falhou').strip().splitlines()[-1]}"[:300])


def normalize(srcs: list[Path], out: Path, cwd: Path) -> float:
    """Junta (se forem várias cenas), normaliza para −14 LUFS e grava MP3 mono 44,1 kHz 128k."""
    if len(srcs) == 1:
        inp = ["-i", srcs[0].name]
        fc = "[0:a]loudnorm=I=-14:TP=-1.5:LRA=11[a]"
    else:
        inp = sum((["-i", s.name] for s in srcs), [])
        fc = "".join(f"[{i}:a]" for i in range(len(srcs))) + f"concat=n={len(srcs)}:v=0:a=1[c];[c]loudnorm=I=-14:TP=-1.5:LRA=11[a]"
    _ff([*inp, "-filter_complex", fc, "-map", "[a]", "-ar", "44100", "-ac", "1", "-b:a", "128k", out.name], cwd)
    return _probe_audio(out)


# ---------- transcrição ----------
def _whisper():
    global _model
    with _model_lock:
        if _model is None:
            from faster_whisper import WhisperModel  # import tardio: o motor sobe mesmo sem o pacote
            MODEL_DIR.mkdir(exist_ok=True)
            _model = WhisperModel(MODEL_NAME, device="cpu", compute_type="int8", download_root=str(MODEL_DIR))
        return _model


def whisper_ready() -> bool:
    import importlib.util
    return importlib.util.find_spec("faster_whisper") is not None


def load_pcm(path: Path):
    """Decodifica com o ffmpeg do sistema para PCM float32 16 kHz mono (o faster-whisper aceita o array direto).
    Evita o av.open() do faster-whisper, que quebra com PyAV 19+ (argumento metadata_errors removido)."""
    import numpy as np
    r = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                       capture_output=True, timeout=1800)
    if r.returncode != 0:
        raise NarrationError(f"ffmpeg: {(r.stderr.decode('utf-8', 'replace') or 'falhou').strip().splitlines()[-1]}"[:300])
    return np.frombuffer(r.stdout, dtype=np.float32).copy()


def transcribe(path: Path, lang: str = "pt", prompt: str | None = None) -> list[dict]:
    segs, _ = _whisper().transcribe(load_pcm(path), language=lang, word_timestamps=True, vad_filter=False,
                                    initial_prompt=(prompt or None) and prompt[:800], beam_size=5)
    words = []
    for seg in segs:
        for w in seg.words or []:
            t = w.word.strip()
            if t:
                words.append({"w": t, "s": round(w.start, 3), "e": round(w.end, 3), "p": round(w.probability, 2)})
    return words


# ---------- alinhamento ----------
def align(script: str, heard: list[dict], duration: float) -> dict:
    """Casa as palavras do roteiro com as ouvidas. Retorna words (do roteiro, com tempo), warnings e misheard."""
    sw = _tokens(script)
    a = [_norm(w) for w in sw]
    b = [_norm(w["w"]) for w in heard]
    times: list[tuple[float, float] | None] = [None] * len(sw)
    warnings, misheard = [], []
    sm = difflib.SequenceMatcher(a=a, b=b, autojunk=False)
    for op, i1, i2, j1, j2 in sm.get_opcodes():
        if op == "equal":
            for k in range(i2 - i1):
                h = heard[j1 + k]
                times[i1 + k] = (h["s"], h["e"])
        elif op == "replace":
            hs, he = heard[j1]["s"], heard[j2 - 1]["e"]
            n = i2 - i1
            for k in range(n):  # espalha as palavras do roteiro pelo trecho ouvido
                times[i1 + k] = (hs + (he - hs) * k / n, hs + (he - hs) * (k + 1) / n)
            esperado, ouvido = " ".join(sw[i1:i2]), " ".join(h["w"] for h in heard[j1:j2])
            if "".join(a[i1:i2]) == "".join(b[j1:j2]):
                continue  # só a separação mudou ("Ala Moana" × "Alamoana")
            item = {"s": round(hs, 2), "e": round(he, 2), "esperado": esperado, "ouvido": ouvido}
            if n <= 3 and (j2 - j1) <= 4:
                # palavra trocada: típico de nome próprio/estrangeiro, sigla ou número → ouvir antes de montar
                item["tipo"] = ("número" if re.search(r"\d", esperado) else
                                "sigla" if re.search(r"[A-Z]{2,}", esperado) else
                                "nome" if any(w[:1].isupper() for w in sw[i1:i2]) else "palavra")
                misheard.append(item)
            else:
                warnings.append({"tipo": "lido diferente", **item})
        elif op == "delete":
            warnings.append({"tipo": "trecho faltando", "esperado": " ".join(sw[i1:i2]),
                             "s": round(heard[j1 - 1]["e"] if j1 else 0.0, 2)})
        elif op == "insert":
            ouvido = " ".join(h["w"] for h in heard[j1:j2])
            if j2 - j1 >= 3:
                warnings.append({"tipo": "fala fora do roteiro", "ouvido": ouvido,
                                 "s": round(heard[j1]["s"], 2), "e": round(heard[j2 - 1]["e"], 2)})
    # palavras faltando ganham tempo interpolado entre as vizinhas (sem tempo próprio)
    for i, t in enumerate(times):
        if t is None:
            prev = next((times[k][1] for k in range(i - 1, -1, -1) if times[k]), 0.0)
            nxt = next((times[k][0] for k in range(i + 1, len(times)) if times[k]), duration)
            times[i] = (prev, max(prev + 0.05, min(nxt, prev + 0.3)))
    words = [{"w": w, "s": round(t[0], 3), "e": round(max(t[1], t[0] + 0.05), 3)} for w, t in zip(sw, times)]
    matched = sum(i2 - i1 for op, i1, i2, *_ in sm.get_opcodes() if op == "equal")
    return {"words": words, "warnings": warnings, "misheard": misheard,
            "match_pct": round(100 * matched / max(len(sw), 1), 1)}


def scene_times_from_words(counts: list[int], words: list[dict], duration: float) -> list[list[float]]:
    out, k = [], 0
    for i, c in enumerate(counts):
        st = 0.0 if i == 0 else words[min(k, len(words) - 1)]["s"]
        out.append(st)
        k += c
    res = []
    for i, st in enumerate(out):
        en = out[i + 1] if i + 1 < len(out) else duration
        res.append([round(st, 3), round(max(en, st + 0.5), 3)])
    return res


def estimate_words(text: str, wpm: float) -> tuple[list[dict], float]:
    """Tempos estimados (sem áudio): cada palavra dura 60/wpm s, ajustada pelo tamanho."""
    toks = _tokens(text)
    total = len(toks) / wpm * 60
    weights = [0.6 + len(_norm(t)) / 8 for t in toks]
    unit = total / (sum(weights) or 1)
    t, words = 0.0, []
    for w, wt in zip(toks, weights):
        words.append({"w": w, "s": round(t, 3), "e": round(t + wt * unit, 3)})
        t += wt * unit
    return words, round(total, 3)


# ---------- jobs ----------
def _base(supa: UserSupabase, pid: int) -> str:
    return f"{supa.user_id()}/{pid}"


def _channel(supa: UserSupabase, cid) -> dict:
    if not cid:
        return {}
    r = supa.s.get(f"{supa.rest}/my_channels", params={"id": f"eq.{cid}", "select": "id,wpm,lang,pronunciation_note"}, timeout=30)
    supa._check(r)
    return (r.json() or [{}])[0]


def process_audio(supa: UserSupabase, pid: int, files: list[Path], source: str, tmp: Path) -> dict:
    """files: áudio(s) já gravados em tmp, na ordem das cenas. Valida, normaliza, transcreve, alinha e grava."""
    pr = supa.get_production(pid)
    text = script_text(pr)
    if not text:
        raise ValueError("gere e aprove o roteiro antes da narração")
    total = 0.0
    for f in files:
        d = _probe_audio(f)
        if d < 0.3:
            raise NarrationError(f"{f.name}: áudio vazio ou ilegível")
        total += d
    if total > MAX_SECONDS:
        raise NarrationError(f"áudio com {total / 60:.1f} min; o limite é 30 min")
    if total < MIN_SECONDS:
        raise NarrationError("áudio curto demais")
    supa.set_stage(pid, "narracao", "gerando")
    try:
        out = tmp / "narracao.mp3"
        dur = normalize(files, out, tmp)
        ch = _channel(supa, pr.get("channel_id"))
        note = (pr.get("pronunciation_note") or ch.get("pronunciation_note") or "").strip()
        heard = transcribe(out, (ch.get("lang") or "pt")[:2], prompt=note or None)
        al = align(text, heard, dur)
        counts = _scene_word_counts(pr, len(al["words"]))
        st = scene_times_from_words(counts, al["words"], dur) if counts else []
        spoken = sum(1 for _ in heard)
        wpm = round(spoken / (dur / 60), 1) if dur else None
        path = f"{_base(supa, pid)}/narracao.mp3"
        supa.upload(path, out.read_bytes(), "audio/mpeg")
        provisional = source == "provisoria"
        nar = {"path": path, "duration_s": round(dur, 3), "words": al["words"], "source": source,
               "provisional": provisional, "chars": len(text)}
        alignment = {"scene_times": st, "warnings": al["warnings"], "misheard": al["misheard"],
                     "match_pct": al["match_pct"], "wpm": wpm, "model": f"faster-whisper {MODEL_NAME}",
                     "heard_words": spoken}
        status = "revisar" if (al["warnings"] or al["misheard"]) else "pronto"
        supa.set_stage(pid, "narracao", status, extra={"narration": nar, "alignment": alignment})
        # ritmo real (só de voz humana enviada) → melhora as próximas estimativas do canal
        if source == "upload" and pr.get("channel_id") and wpm and 60 <= wpm <= 260:
            supa.s.patch(f"{supa.rest}/my_channels", params={"id": f"eq.{pr['channel_id']}"},
                         json={"measured_wpm": wpm}, headers={"Prefer": "return=minimal"}, timeout=30)
        return {"duration_s": round(dur, 1), "wpm": wpm, "match_pct": al["match_pct"],
                "warnings": len(al["warnings"]), "misheard": len(al["misheard"]), "status": status}
    except Exception as e:
        supa.set_stage(pid, "narracao", "erro", str(e) or e.__class__.__name__)
        raise


def save_upload(data: bytes, filename: str, tmp: Path, idx: int) -> Path:
    ext = Path(filename or "").suffix.lower()
    if ext not in AUDIO_EXT:
        raise NarrationError("formato não aceito: envie MP3, WAV, M4A, OGG ou FLAC")
    if len(data) > 700_000_000:
        raise NarrationError("arquivo grande demais")
    f = tmp / f"in_{idx:03d}{ext}"
    f.write_bytes(data)
    return f


def new_tmp() -> Path:
    return Path(tempfile.mkdtemp(dir=WORKSPACE))


def cleanup(tmp: Path) -> None:
    shutil.rmtree(tmp, ignore_errors=True)


# ---------- voz provisória (Windows SAPI, offline) ----------
def sapi_voices() -> list[str]:
    ps = ("Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer)"
          ".GetInstalledVoices() | % { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture }")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=60)
    return [l.strip() for l in r.stdout.splitlines() if l.strip()]


def sapi_synthesize(text: str, out: Path, rate: int = 0) -> None:
    voices = [v.split("|")[0] for v in sapi_voices() if v.endswith("pt-BR")]
    if not voices:
        raise NarrationError("nenhuma voz PT-BR do Windows instalada (Configurações → Hora e idioma → Fala → Adicionar vozes → Português (Brasil))")
    voice = SAPI_VOICE if SAPI_VOICE in voices else voices[0]
    txt = out.with_suffix(".txt")
    txt.write_text(text, encoding="utf-8")
    ps = ("Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
          f"$s.SelectVoice('{voice}'); $s.Rate = {int(rate)}; $s.SetOutputToWaveFile('{out}'); "
          f"$s.Speak([IO.File]::ReadAllText('{txt}', [Text.Encoding]::UTF8)); $s.Dispose()")
    r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, timeout=900)
    if r.returncode != 0 or not out.exists():
        raise NarrationError(f"SAPI falhou: {(r.stderr or '').strip()[:200]}")


# ---------- prévia muda ----------
def preview(supa: UserSupabase, pid: int) -> dict:
    """Vídeo das cenas na duração estimada, sem voz, legenda com tempos estimados e selo PRÉVIA."""
    pr = supa.get_production(pid)
    text = script_text(pr)
    scenes = pr.get("scenes") or []
    if not text or not scenes:
        raise ValueError("a produção precisa de roteiro e cenas")
    from . import production as prod
    render.use_format(pr.get("format"))
    allow = pr.get("format") == "long"  # vídeo longo em andamento: cartela "imagem pendente" nas cenas sem imagem
    if not allow:
        missing = [i + 1 for i, s in enumerate(scenes) if not (s.get("media") or {}).get("path") and s.get("reuse_of") is None]
        if missing:
            raise ValueError(f"cenas sem imagem/clipe: {missing}")
    ch = _channel(supa, pr.get("channel_id"))
    wpm = float(ch.get("wpm") or 140)
    words, dur = estimate_words(text, wpm)
    counts = _scene_word_counts(pr, len(words))
    times = scene_times_from_words(counts, words, dur)
    tmp = new_tmp()
    jid = prod.job_start(supa, "previa_muda", pid)
    try:
        items, pend = prod.scene_files(supa, scenes, tmp, allow)
        out = tmp / "previa.mp4"
        info = render.assemble_silent(tmp, items, times, words, dur, out, cards=prod.chapter_cards(scenes, times),
                                      progress=prod.progress_cb(supa, jid))
        info["placeholders"] = pend
        path = f"{_base(supa, pid)}/previa_muda.mp4"
        supa.upload(path, out.read_bytes(), "video/mp4")
        from datetime import datetime, timezone
        prev = {"status": "pronto", "path": path, **info, "wpm": wpm, "created_at": datetime.now(timezone.utc).isoformat()}
        supa.update_production(pid, {"preview": prev})
        prod.job_update(supa, jid, status="pronto", progress=100, result={"path": path, "cartelas": pend})
        return prev
    except Exception as e:
        prod.job_update(supa, jid, status="erro", error=str(e)[:500])
        raise
    finally:
        cleanup(tmp)
