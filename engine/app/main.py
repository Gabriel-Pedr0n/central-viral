"""Motor local do Central Viral (FastAPI) — http://127.0.0.1:8865"""
import importlib.util
import os
import platform
import shutil
import time

from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.responses import FileResponse
from starlette.background import BackgroundTask
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import __version__, biblioteca, breakdown, lab, media, pacote, thumbs, narration, production, render, research, tts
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
        "features": ["desmontar", "producao", "narracao_upload", "previa_muda", "voz_provisoria", "laboratorio"],
        "whisper": narration.whisper_ready(),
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
    except (tts.TTSError, media.MediaError, render.RenderError, research.ResearchError, narration.NarrationError, lab.LabError, thumbs.ThumbError) as e:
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
    allow_placeholders: bool = False  # teste: cartela "imagem pendente" nas cenas sem imagem


@app.post("/producao/{pid}/montar")
def montar(pid: int, body: MontarIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    _errors(lambda: production.start_render(supa, pid, body.music, body.volume_db, body.allow_placeholders))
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


# ---------- Narração plugável: upload de áudio, voz provisória (SAPI) e prévia muda ----------
# Partes recebidas (uma por cena ou o arquivo inteiro) ficam numa pasta temporária por produção até o "processar".
_PARTS: dict[int, dict] = {}


def _bg(supa: UserSupabase, pid: int, fn, stage: str = "narracao"):
    def run():
        try:
            fn()
        except Exception as e:  # noqa: BLE001  (o erro já fica gravado na etapa)
            try:
                if stage == "previa":
                    supa.update_production(pid, {"preview": {"status": "erro", "error": str(e)[:300]}})
                else:
                    pr = supa.get_production(pid)
                    if pr["stage_status"].get(stage) != "erro":
                        supa.set_stage(pid, stage, "erro", str(e)[:300])
            except Exception:  # noqa: BLE001
                pass
    production.EXECUTOR.submit(run)


@app.get("/narracao/status")
def narracao_status():
    model_ok = any((narration.MODEL_DIR).glob("**/model.bin")) if narration.MODEL_DIR.exists() else False
    try:
        voices = [v for v in narration.sapi_voices() if v.endswith("pt-BR")]
    except Exception:  # noqa: BLE001
        voices = []
    return {"whisper": narration.whisper_ready(), "model": narration.MODEL_NAME, "model_downloaded": model_ok,
            "sapi_ptbr": voices, "max_minutes": narration.MAX_SECONDS // 60}


@app.post("/producao/{pid}/audio/parte")
async def audio_parte(pid: int, request: Request, idx: int = Query(0, ge=0, le=500), filename: str = Query(..., max_length=200),
                      authorization: str | None = Header(default=None)):
    """Recebe um arquivo (corpo bruto). idx = posição (0 = arquivo inteiro ou 1ª cena)."""
    supa = UserSupabase(_jwt(authorization))
    _errors(lambda: supa.get_production(pid))  # confere acesso (RLS) antes de aceitar o arquivo
    data = await request.body()
    slot = _PARTS.get(pid)
    if not slot:
        slot = _PARTS[pid] = {"tmp": narration.new_tmp(), "files": {}}
    f = _errors(lambda: narration.save_upload(data, filename, slot["tmp"], idx))
    slot["files"][idx] = f
    return {"ok": True, "parts": len(slot["files"]), "mb": round(len(data) / 1e6, 1)}


@app.post("/producao/{pid}/audio/processar")
def audio_processar(pid: int, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    slot = _PARTS.pop(pid, None)
    if not slot or not slot["files"]:
        raise HTTPException(400, "nenhum áudio recebido")
    files = [slot["files"][k] for k in sorted(slot["files"])]

    def job():
        try:
            narration.process_audio(supa, pid, files, "upload", slot["tmp"])
        finally:
            narration.cleanup(slot["tmp"])
    _errors(lambda: supa.set_stage(pid, "narracao", "gerando"))
    _bg(supa, pid, job)
    return {"ok": True, "parts": len(files)}


@app.post("/producao/{pid}/audio/cancelar")
def audio_cancelar(pid: int, authorization: str | None = Header(default=None)):
    _jwt(authorization)
    slot = _PARTS.pop(pid, None)
    if slot:
        narration.cleanup(slot["tmp"])
    return {"ok": True}


class ProvisoriaIn(BaseModel):
    rate: int = Field(default=0, ge=-5, le=5)


@app.post("/producao/{pid}/voz-provisoria")
def voz_provisoria(pid: int, body: ProvisoriaIn, authorization: str | None = Header(default=None)):
    """Voz do Windows (offline, grátis), só para testar ritmo e montagem. Fica marcada 'provisória, não publicar'."""
    supa = UserSupabase(_jwt(authorization))
    pr = _errors(lambda: supa.get_production(pid))
    text = narration.script_text(pr)
    if not text:
        raise HTTPException(400, "gere o roteiro antes")

    def job():
        tmp = narration.new_tmp()
        try:
            wav = tmp / "in_000.wav"
            narration.sapi_synthesize(text, wav, body.rate)
            narration.process_audio(supa, pid, [wav], "provisoria", tmp)
        finally:
            narration.cleanup(tmp)
    _errors(lambda: supa.set_stage(pid, "narracao", "gerando"))
    _bg(supa, pid, job)
    return {"ok": True}


@app.post("/producao/{pid}/previa")
def previa(pid: int, authorization: str | None = Header(default=None)):
    """Prévia muda: cenas na duração estimada (palavras ÷ wpm), sem voz."""
    supa = UserSupabase(_jwt(authorization))
    _errors(lambda: supa.update_production(pid, {"preview": {"status": "gerando"}}))
    _bg(supa, pid, lambda: narration.preview(supa, pid), stage="previa")
    return {"ok": True}


# ---------- Laboratório de Clonagem (Fase 2) ----------
class LabVideoIn(BaseModel):
    video_id: str = Field(pattern=r"^[A-Za-z0-9_-]{11}$")


class LabCanalIn(BaseModel):
    channel_id: str = Field(pattern=r"^UC[A-Za-z0-9_-]{22}$")


@app.post("/laboratorio/video")
def lab_video(body: LabVideoIn, authorization: str | None = Header(default=None)):
    """Ficha DNA: análise local do vídeo + IA. Vídeo e quadros são apagados; a transcrição fica só no motor."""
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: {"id": lab.start_video(supa, body.video_id)})


@app.post("/laboratorio/canal")
def lab_canal(body: LabCanalIn, authorization: str | None = Header(default=None)):
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: {"id": lab.start_channel(supa, body.channel_id)})


@app.post("/laboratorio/originalidade/{pid}")
def lab_originalidade(pid: int, authorization: str | None = Header(default=None)):
    """Medidor de originalidade: só código (shingles + cosseno), sem custo."""
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: lab.originality(supa, pid))


# ---------- Estúdio Visual: 3 thumbs (texto aplicado pelo motor) ----------
class ThumbItem(BaseModel):
    texto: str = Field(min_length=1, max_length=40)
    scene_idx: int | None = Field(default=None, ge=0, le=500)
    path: str | None = Field(default=None, max_length=300)
    conceito: str | None = Field(default=None, max_length=300)


class ThumbsIn(BaseModel):
    items: list[ThumbItem] = Field(min_length=1, max_length=3)


@app.post("/producao/{pid}/thumbs")
def producao_thumbs(pid: int, body: ThumbsIn, authorization: str | None = Header(default=None)):
    """Gera até 3 thumbs em 1280×720 e 1080×1920 a partir das cenas (ou de uploads). Código, sem custo."""
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: {"thumbs": thumbs.make_variants(supa, pid, [i.model_dump() for i in body.items])})


class PacoteIn(BaseModel):
    textos: dict = Field(default_factory=dict)


@app.post("/producao/{pid}/pacote")
def producao_pacote(pid: int, body: PacoteIn, authorization: str | None = Header(default=None)):
    """Pacote "Pronto para postar" (.zip): vídeo final, thumbs, legenda .srt e textos. Só com o Selo aprovado. Código, sem custo."""
    supa = UserSupabase(_jwt(authorization))
    path = _errors(lambda: pacote.build_zip(supa, pid, body.textos))
    return FileResponse(path, media_type="application/zip", filename=path.name,
                        background=BackgroundTask(shutil.rmtree, path.parent, ignore_errors=True))


# ---------------- Biblioteca de Conhecimento (Fase 5B.2): o texto do livro fica só neste motor ----------------
@app.post("/biblioteca/livro")
async def biblioteca_livro(request: Request, filename: str = Query(..., max_length=200), title: str = Query("", max_length=300),
                           authorization: str | None = Header(default=None)):
    """Recebe PDF/EPUB/TXT (corpo bruto), guarda em engine/workspace/biblioteca/ e devolve partes e estimativas. Sem IA."""
    supa = UserSupabase(_jwt(authorization))
    data = await request.body()
    return _errors(lambda: biblioteca.ingest(supa, filename, title, data))


class ParteIn(BaseModel):
    de: int = Field(ge=1)
    ate: int = Field(ge=1)


@app.post("/biblioteca/{book_id}/parte")
def biblioteca_parte(book_id: int, body: ParteIn, authorization: str | None = Header(default=None)):
    """Parte personalizada (até 400 páginas), com estimativa de custo. Sem IA."""
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: biblioteca.add_part(supa, book_id, body.de, body.ate))


@app.post("/biblioteca/{book_id}/parte/{n}/extrair")
def biblioteca_extrair(book_id: int, n: int, authorization: str | None = Header(default=None)):
    """Extrai princípios da parte (IA, um bloco de ~40 páginas por chamada). O portal confirma o custo antes."""
    supa = UserSupabase(_jwt(authorization))
    return _errors(lambda: biblioteca.start_extract(supa, book_id, n))
