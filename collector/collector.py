"""Coletor do Central Viral (GitHub Actions, 2x por dia).

Fluxo de cada execução, do mais caro para o mais barato:
  1. Descoberta: até N buscas `search.list` (100 unidades cada), em rodízio pelas
     discovery_queries que estão "vencidas" (last_run_at + run_every_hours).
  2. Canais: `channels.list` em lotes de 50 (1 unidade/lote) para os canais novos
     e para todos os acompanhados. Grava um channel_snapshot por canal.
  3. Uploads: `playlistItems.list` (1 unidade/canal), só para canais cujo
     video_count mudou desde a última leitura.
  4. Vídeos: `videos.list` em lotes de 50 (1 unidade/lote) para vídeos novos e
     para os publicados nos últimos 45 dias. Grava 1 video_snapshot por dia.
  0. Fila de postagem (roda primeiro, é barato): vídeos marcados como "postado" na Fila,
     por 90 dias, `videos.list` em grupos de 50 (1 unidade/grupo), cota com tipo "fila".
     Grava um post_snapshot por leitura (2 por dia).

Cota: antes de cada chamada, confere o gasto do dia (fuso do Pacífico) e para ao
chegar no teto (QUOTA_BUDGET, padrão 8000). Toda chamada vai para api_quota_log.

Variáveis de ambiente (GitHub Secrets ou collector/.env):
  SUPABASE_URL, SUPABASE_SECRET_KEY, YOUTUBE_API_KEY
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import requests
from dotenv import load_dotenv

import tutorial_filter

load_dotenv(Path(__file__).resolve().parent / ".env")

YT_BASE = "https://www.googleapis.com/youtube/v3"
DEFAULT_BUDGET = int(os.getenv("QUOTA_BUDGET", "8000"))
DEFAULT_MAX_SEARCHES = 5
DEFAULT_MAX_RECENT = 4     # buscas 'recentes' (canais de até 90 dias) por coleta
DEFAULT_MAX_LANG = 4       # buscas nos idiomas novos (1 por idioma) por coleta
BASE_LANGS = {"en", "es", "pt"}
MAX_SUBS_NEW = 2_000_000          # descoberta ignora canais já gigantes
VIDEO_REFRESH_DAYS = 45
UPLOADS_OVERLAP = timedelta(days=2)
PT = ZoneInfo("America/Los_Angeles")


# ---------------- utilidades ----------------
def utcnow() -> datetime:
    return datetime.now(timezone.utc)


def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def parse_ts(value: str | None) -> datetime | None:
    if not value:
        return None
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def chunks(items: list, size: int):
    for i in range(0, len(items), size):
        yield items[i:i + size]


def to_int(value) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


_DURATION = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$")


def parse_duration(value: str | None) -> int | None:
    m = _DURATION.match(value or "")
    if not m:
        return None
    d, h, mi, s = (int(x or 0) for x in m.groups())
    return d * 86400 + h * 3600 + mi * 60 + s


def best_thumb(thumbs: dict, *prefs: str) -> str | None:
    for key in prefs:
        if thumbs.get(key, {}).get("url"):
            return thumbs[key]["url"]
    return None


_ENV_FORMATS = {
    "SUPABASE_URL": (lambda v: v.startswith("https://") and ".supabase.co" in v,
                     "deve ser a URL do projeto (https://<id>.supabase.co)"),
    "SUPABASE_SECRET_KEY": (lambda v: v.startswith(("sb_secret_", "eyJ")),
                            "deve ser a secret key (sb_secret_...) ou a service_role (eyJ...)"),
    "YOUTUBE_API_KEY": (lambda v: v.startswith("AIza"), "deve ser a chave da YouTube Data API (AIza...)"),
}


def env(name: str) -> str:
    """Lê e valida o formato da variável, sem nunca imprimir o valor."""
    value = os.environ.get(name, "").strip()
    if not value:
        sys.exit(f"[erro] variável de ambiente ausente: {name}")
    ok, hint = _ENV_FORMATS.get(name, (lambda v: True, ""))
    if not ok(value):
        sys.exit(f"[erro] {name} com formato inválido: {hint}")
    return value


# ---------------- Supabase (PostgREST) ----------------
class DB:
    PAGE = 1000

    def __init__(self, url: str, key: str):
        self.base = f"{url.rstrip('/')}/rest/v1"
        self.s = requests.Session()
        self.s.headers.update({"apikey": key, "Content-Type": "application/json"})
        if key.startswith("eyJ"):  # service_role JWT legado
            self.s.headers["Authorization"] = f"Bearer {key}"

    @staticmethod
    def _check(r: requests.Response) -> None:
        if r.status_code >= 300:
            path = r.request.url.split("?")[0].rsplit("/", 1)[-1]
            raise RuntimeError(f"Supabase {r.request.method} {path} -> {r.status_code}: {r.text[:500]}")

    def select(self, table: str, **params) -> list[dict]:
        rows, offset = [], 0
        while True:
            r = self.s.get(f"{self.base}/{table}",
                           params={**params, "limit": self.PAGE, "offset": offset}, timeout=60)
            self._check(r)
            page = r.json()
            rows.extend(page)
            if len(page) < self.PAGE:
                return rows
            offset += self.PAGE

    def insert(self, table: str, rows: list[dict]) -> None:
        for part in chunks(rows, 500):
            r = self.s.post(f"{self.base}/{table}", json=part,
                            headers={"Prefer": "return=minimal"}, timeout=60)
            self._check(r)

    def upsert(self, table: str, rows: list[dict], on_conflict: str) -> None:
        for part in chunks(rows, 500):
            r = self.s.post(f"{self.base}/{table}", json=part, params={"on_conflict": on_conflict},
                            headers={"Prefer": "resolution=merge-duplicates,return=minimal"}, timeout=60)
            self._check(r)

    def update(self, table: str, data: dict, **filters) -> None:
        r = self.s.patch(f"{self.base}/{table}", json=data, params=filters,
                         headers={"Prefer": "return=minimal"}, timeout=60)
        self._check(r)


# ---------------- YouTube Data API com controle de cota ----------------
class QuotaExhausted(Exception):
    pass


class YouTube:
    def __init__(self, key: str, spent_today: int, budget: int):
        self.key = key
        self.spent = spent_today
        self.budget = budget
        self.used_now = 0
        self.log: list[dict] = []
        self.kind = "atualizacao"  # tipo da cota: padrao | idiomas | recentes | atualizacao
        self.s = requests.Session()

    def get(self, endpoint: str, cost: int, operation: str, meta: dict | None = None, **params):
        if self.spent + cost > self.budget:
            raise QuotaExhausted(f"teto de {self.budget} unidades atingido (gasto hoje: {self.spent})")
        r = self.s.get(f"{YT_BASE}/{endpoint}", params={**params, "key": self.key}, timeout=30)
        # chamada feita = cota gasta, mesmo com erro
        self.spent += cost
        self.used_now += cost
        self.log.append({"api": "youtube_data_v3", "operation": operation, "units": cost,
                         "source": "collector", "meta": meta or {}, "kind": self.kind})
        if r.status_code == 403 and ("quotaExceeded" in r.text or "dailyLimitExceeded" in r.text):
            raise QuotaExhausted("YouTube respondeu quotaExceeded")
        if r.status_code == 404:
            return None
        if r.status_code >= 300:
            # nunca imprimir r.url: contém a chave
            raise RuntimeError(f"YouTube {endpoint} -> {r.status_code}: {r.text[:300]}")
        return r.json()


def quota_spent_today(db: DB) -> int:
    today = datetime.now(PT).date().isoformat()
    rows = db.select("api_quota_daily", select="units_used",
                     day=f"eq.{today}", api="eq.youtube_data_v3")
    return sum(r["units_used"] or 0 for r in rows)


# ---------------- etapas ----------------
def _search(db: DB, yt: YouTube, q: dict, within_days: int, mode: str, known: dict, candidates: dict, stats: dict) -> None:
    now = utcnow()
    params = dict(part="snippet", type="video", order="viewCount", maxResults=50,
                  q=q["query"], relevanceLanguage=q["lang"], safeSearch="none",
                  publishedAfter=iso(now - timedelta(days=within_days)))
    if q["region"]:
        params["regionCode"] = q["region"]
    data = yt.get("search", 100, "search.list", {"query_id": q["id"], "q": q["query"], "mode": mode}, **params) or {}
    items = data.get("items", [])
    found = {it["snippet"]["channelId"] for it in items if it.get("snippet", {}).get("channelId")}
    new = [cid for cid in found if cid not in known and cid not in candidates]
    for cid in new:
        candidates[cid] = {"query_id": q["id"], "lang": q["lang"], "category": q["category"]}
    if mode == "recentes":
        db.update("discovery_queries", {"recent_last_run_at": iso(now), "recent_last_new": len(new)}, id=f"eq.{q['id']}")
    else:
        db.update("discovery_queries",
                  {"last_run_at": iso(now), "last_result_count": len(items), "last_new_channels": len(new)},
                  id=f"eq.{q['id']}")
    stats["searches"] += 1
    stats[f"searches_{mode}"] = stats.get(f"searches_{mode}", 0) + 1
    print(f"  busca {mode} [{q['lang']}] {q['query']!r}: {len(items)} vídeos, {len(new)} canais novos")


def discover(db: DB, yt: YouTube, known: dict, max_searches: int, stats: dict,
             max_recent: int = DEFAULT_MAX_RECENT, max_lang: int = DEFAULT_MAX_LANG) -> dict:
    """Buscas vencidas, em 3 blocos: padrão (en/es/pt), idiomas novos (1 por idioma) e recentes (janela de 90 dias).
    Devolve {channel_id: meta} de canais ainda não catalogados."""
    now = utcnow()
    queries = db.select("discovery_queries", active="eq.true",
                        select="id,query,lang,region,category,run_every_hours,published_within_days,last_run_at,"
                               "recent_enabled,recent_within_days,recent_every_hours,recent_last_run_at")
    due = lambda last, hours: not last or parse_ts(last) + timedelta(hours=hours) <= now  # noqa: E731
    candidates: dict[str, dict] = {}

    # 1) padrão: idiomas de sempre
    yt.kind = "padrao"
    base = sorted([q for q in queries if q["lang"] in BASE_LANGS and due(q["last_run_at"], q["run_every_hours"])],
                  key=lambda q: q["last_run_at"] or "")
    for q in base[:max_searches]:
        _search(db, yt, q, q["published_within_days"], "padrao", known, candidates, stats)

    # 2) idiomas novos: no máximo 1 por idioma por coleta (rodízio)
    yt.kind = "idiomas"
    extra = sorted([q for q in queries if q["lang"] not in BASE_LANGS and due(q["last_run_at"], q["run_every_hours"])],
                   key=lambda q: q["last_run_at"] or "")
    picked, langs = [], set()
    for q in extra:
        if q["lang"] not in langs and len(picked) < max_lang:
            picked.append(q)
            langs.add(q["lang"])
    for q in picked:
        _search(db, yt, q, q["published_within_days"], "idiomas", known, candidates, stats)

    # 3) recentes: a mesma busca com janela de 90 dias (canais novos que estão bombando)
    yt.kind = "recentes"
    rec = sorted([q for q in queries if q.get("recent_enabled") and due(q["recent_last_run_at"], q["recent_every_hours"])],
                 key=lambda q: q["recent_last_run_at"] or "")
    for q in rec[:max_recent]:
        _search(db, yt, q, q["recent_within_days"], "recentes", known, candidates, stats)

    yt.kind = "atualizacao"
    stats["candidates"] = len(candidates)
    return candidates


def channel_row(item: dict, now_iso: str) -> dict:
    sn, st, cd = item.get("snippet", {}), item.get("statistics", {}), item.get("contentDetails", {})
    hidden = bool(st.get("hiddenSubscriberCount"))
    return {
        "id": item["id"],
        "title": sn.get("title") or item["id"],
        "handle": sn.get("customUrl"),
        "description": (sn.get("description") or "")[:1000],
        "thumbnail_url": best_thumb(sn.get("thumbnails", {}), "medium", "high", "default"),
        "country": sn.get("country"),
        "default_language": sn.get("defaultLanguage"),
        "published_at": sn.get("publishedAt"),
        "uploads_playlist_id": cd.get("relatedPlaylists", {}).get("uploads"),
        "subscriber_count": None if hidden else to_int(st.get("subscriberCount")),
        "view_count": to_int(st.get("viewCount")),
        "video_count": to_int(st.get("videoCount")),
        "hidden_subscriber_count": hidden,
        "yt_status": "active",
        "terminated_at": None,
        "last_checked_at": now_iso,
    }


def refresh_channels(db: DB, yt: YouTube, known: dict, candidates: dict, stats: dict) -> None:
    now_iso = iso(utcnow())
    tracked = [cid for cid, r in known.items() if r["tracking"]]
    ids = list(candidates) + tracked
    requested: set[str] = set()
    returned: dict[str, dict] = {}
    exhausted = None
    try:
        for batch in chunks(ids, 50):
            data = yt.get("channels", 1, "channels.list", {"n": len(batch)},
                          part="snippet,statistics,contentDetails", id=",".join(batch), maxResults=50) or {}
            requested.update(batch)
            for it in data.get("items", []):
                returned[it["id"]] = it
    except QuotaExhausted as e:
        exhausted = e

    new_rows, upd_rows, excluded_rows = [], [], []
    for cid, it in returned.items():
        row = channel_row(it, now_iso)
        if cid in candidates:
            if row["subscriber_count"] is not None and row["subscriber_count"] > MAX_SUBS_NEW:
                stats["skipped_big"] += 1
                continue
            meta = candidates[cid]
            dl = (row["default_language"] or "")[:2].lower()
            row.update({"lang": dl if dl in ("en", "es", "pt", "de", "fr", "it", "ja") else meta["lang"],
                        "category": meta["category"], "discovered_by_query": meta["query_id"]})
            reason = tutorial_filter.channel_reason(row["title"], row["description"])
            if reason:
                # fica gravado como bloqueio: a descoberta não re-adiciona nem gasta cota de novo
                row.update({"excluded_reason": reason, "excluded_at": now_iso, "tracking": False})
                excluded_rows.append(row)
                print(f"  [filtro] {row['title']!r}: {reason}")
                continue
            new_rows.append(row)
        else:
            upd_rows.append(row)

    db.upsert("channels", new_rows, "id")
    db.upsert("channels", excluded_rows, "id")
    db.upsert("channels", upd_rows, "id")
    stats["excluded_tutorial"] += len(excluded_rows)
    db.insert("channel_snapshots", [
        {"channel_id": r["id"], "subscriber_count": r["subscriber_count"],
         "view_count": r["view_count"], "video_count": r["video_count"]}
        for r in new_rows + upd_rows
    ])
    stats["new_channels"] = len(new_rows)
    stats["channels_refreshed"] = len(upd_rows)

    # sumiu do channels.list => derrubado/apagado (só entre os que foram de fato consultados)
    missing = [cid for cid in tracked
               if cid in requested and cid not in returned and known[cid]["yt_status"] != "terminated"]
    for batch in chunks(missing, 100):
        db.update("channels", {"yt_status": "terminated", "terminated_at": now_iso},
                  id=f"in.({','.join(batch)})")
    stats["terminated"] = len(missing)
    if exhausted:
        raise exhausted


def recent_video_ids(db: DB) -> list[str]:
    since = iso(utcnow() - timedelta(days=VIDEO_REFRESH_DAYS))
    return [r["id"] for r in db.select("videos", select="id", published_at=f"gte.{since}")]


def fetch_uploads(db: DB, yt: YouTube, n_recent: int, stats: dict) -> tuple[list[str], list[dict]]:
    """Lê a playlist de uploads dos canais cujo video_count mudou.

    Devolve (ids de vídeos novos, canais lidos). Os canais só são marcados como lidos
    depois que os vídeos forem gravados (mark_uploads_checked), e a leitura para antes
    de comer a cota que o videos.list vai precisar.
    """
    chans = db.select("channels", yt_status="eq.active", tracking="eq.true",
                      uploads_playlist_id="not.is.null", order="uploads_checked_at.asc.nullsfirst",
                      select="id,uploads_playlist_id,video_count,uploads_checked_video_count,uploads_checked_at")
    todo = [c for c in chans if c["uploads_checked_video_count"] != c["video_count"]]
    new_ids: list[str] = []
    checked: list[dict] = []
    for c in todo:
        reserve = -(-(len(new_ids) + n_recent + 50) // 50)  # lotes de videos.list ainda necessários
        if yt.spent + 1 + reserve > yt.budget:
            print(f"  [aviso] parando leitura de uploads para reservar {reserve} unidades ao videos.list")
            break
        data = yt.get("playlistItems", 1, "playlistItems.list", {"channel": c["id"]},
                      part="contentDetails", playlistId=c["uploads_playlist_id"], maxResults=50) or {}
        last = parse_ts(c["uploads_checked_at"])
        cutoff = last - UPLOADS_OVERLAP if last else None
        for it in data.get("items", []):
            cd = it.get("contentDetails", {})
            pub = parse_ts(cd.get("videoPublishedAt"))
            if cd.get("videoId") and (cutoff is None or (pub and pub >= cutoff)):
                new_ids.append(cd["videoId"])
        checked.append(c)
        stats["playlists"] += 1
    return new_ids, checked


def exclude_tutorial_channels(db: DB, channel_ids: list[str], stats: dict, verbose: bool = True) -> None:
    """Estágio 2 do filtro: nome/descrição + proporção de títulos de tutorial (sem gastar cota)."""
    if not channel_ids:
        return
    now_iso = iso(utcnow())
    for batch in chunks(channel_ids, 100):
        ids = ",".join(batch)
        chans = db.select("channels", select="id,title,description", id=f"in.({ids})")
        titles: dict[str, list[str]] = {cid: [] for cid in batch}
        for v in db.select("videos", select="channel_id,title", channel_id=f"in.({ids})"):
            titles[v["channel_id"]].append(v["title"])
        for ch in chans:
            reason = (tutorial_filter.channel_reason(ch["title"], ch["description"])
                      or tutorial_filter.titles_reason(titles.get(ch["id"], [])))
            if reason:
                db.update("channels", {"excluded_reason": reason, "excluded_at": now_iso, "tracking": False},
                          id=f"eq.{ch['id']}")
                stats["excluded_tutorial"] += 1
                if verbose:
                    print(f"  [filtro] {ch['title']!r}: {reason}")


BACKFILLS = {
    # nome: (descrição, filtros PostgREST dos vídeos a reler)
    "categories": ("sem categoria", {"category_id": "is.null"}),
    "languages": ("sem idioma", {"audio_language": "is.null", "default_language": "is.null"}),
}


def backfill_videos(db: DB, yt: YouTube, kind: str, stats: dict) -> None:
    """Relê (videos.list, 1 unidade/50) vídeos com campos faltando. Grava o vídeo inteiro (views, categoria, idioma)."""
    label, filters = BACKFILLS[kind]
    # só vídeos de canais que estão no catálogo (ignora os excluídos, ex.: tutoriais)
    ids = [r["id"] for r in db.select("videos", select="id,channels!inner(excluded_reason)",
                                      **filters, **{"channels.excluded_reason": "is.null"})]
    print(f"{len(ids)} vídeos {label} (~{-(-len(ids) // 50)} unidades)")
    now_iso = iso(utcnow())
    try:
        for batch in chunks(ids, 50):
            data = yt.get("videos", 1, "videos.list", {"n": len(batch), "backfill": kind},
                          part="snippet,contentDetails,statistics", id=",".join(batch), maxResults=50) or {}
            rows = [video_row(it, now_iso) for it in data.get("items", [])]
            db.upsert("videos", rows, "id")
            stats["videos"] += len(rows)
    finally:
        print(f"  vídeos relidos: {stats['videos']}")


def reclassify(db: DB, stats: dict) -> None:
    """Reaplica o filtro a todo o catálogo ainda não excluído. Não chama o YouTube."""
    ids = [r["id"] for r in db.select("channels", select="id", excluded_reason="is.null")]
    print(f"Reclassificando {len(ids)} canais…")
    exclude_tutorial_channels(db, ids, stats)


def mark_uploads_checked(db: DB, checked: list[dict]) -> None:
    now_iso = iso(utcnow())
    for c in checked:
        db.update("channels", {"uploads_checked_video_count": c["video_count"], "uploads_checked_at": now_iso},
                  id=f"eq.{c['id']}")


def video_row(item: dict, now_iso: str) -> dict:
    sn, st, cd = item.get("snippet", {}), item.get("statistics", {}), item.get("contentDetails", {})
    return {
        "id": item["id"],
        "channel_id": sn.get("channelId"),
        "title": sn.get("title") or item["id"],
        "published_at": sn.get("publishedAt"),
        "category_id": sn.get("categoryId"),
        "audio_language": sn.get("defaultAudioLanguage"),
        "default_language": sn.get("defaultLanguage"),
        "duration_s": parse_duration(cd.get("duration")),
        "thumbnail_url": best_thumb(sn.get("thumbnails", {}), "medium", "high", "default"),
        "view_count": to_int(st.get("viewCount")),
        "like_count": to_int(st.get("likeCount")),
        "comment_count": to_int(st.get("commentCount")),
        "last_checked_at": now_iso,
    }


def refresh_videos(db: DB, yt: YouTube, new_ids: list[str], recent: list[str], stats: dict) -> None:
    ids = list(dict.fromkeys(new_ids + recent))  # novos primeiro
    now = utcnow()
    now_iso, today = iso(now), now.date().isoformat()
    known_channels = {r["id"] for r in db.select("channels", select="id")}
    rows: list[dict] = []
    exhausted = None
    try:
        for batch in chunks(ids, 50):
            data = yt.get("videos", 1, "videos.list", {"n": len(batch)},
                          part="snippet,contentDetails,statistics", id=",".join(batch), maxResults=50) or {}
            rows.extend(video_row(it, now_iso) for it in data.get("items", []))
    except QuotaExhausted as e:
        exhausted = e

    rows = [r for r in rows if r["channel_id"] in known_channels]
    db.upsert("videos", rows, "id")
    db.upsert("video_snapshots", [
        {"video_id": r["id"], "captured_on": today, "captured_at": now_iso,
         "view_count": r["view_count"], "like_count": r["like_count"], "comment_count": r["comment_count"]}
        for r in rows
    ], "video_id,captured_on")
    stats["videos"] = len(rows)
    if exhausted:
        raise exhausted


# ---------------- main ----------------
def track_my_channels(db: DB, yt: YouTube, known: dict, stats: dict) -> None:
    """Meus Canais: garante que os canais do usuário (my_channels com id do YouTube, não arquivados) estejam
    entre os acompanhados. Só o canal novo custa 1 unidade (channels.list, tipo "meus_canais"); depois ele é
    atualizado junto com os outros acompanhados. Não passa pelos filtros de descoberta (inscritos, tutorial)."""
    rows = db.select("my_channels", select="*")
    ids = sorted({r["yt_channel_id"] for r in rows if r.get("yt_channel_id") and not r.get("archived_at")})
    stats["meus_canais"] = len(ids)
    if not ids:
        return
    novos = [cid for cid in ids if cid not in known]
    parados = [cid for cid in ids if cid in known and not known[cid].get("tracking")]
    for batch in chunks(parados, 100):
        db.update("channels", {"tracking": True}, id=f"in.({','.join(batch)})")
        for cid in batch:
            known[cid]["tracking"] = True
    if not novos:
        return
    prev, yt.kind = yt.kind, "meus_canais"
    try:
        now_iso = iso(utcnow())
        new_rows = []
        for batch in chunks(novos, 50):
            data = yt.get("channels", 1, "channels.list", {"n": len(batch), "meus_canais": True},
                          part="snippet,statistics,contentDetails", id=",".join(batch), maxResults=50) or {}
            for it in data.get("items", []):
                row = channel_row(it, now_iso)
                dl = (row["default_language"] or "")[:2].lower()
                row.update({"lang": dl or "pt", "tracking": True})
                new_rows.append(row)
        if new_rows:
            db.upsert("channels", new_rows, "id")
            db.insert("channel_snapshots", [{"channel_id": r["id"], "subscriber_count": r["subscriber_count"],
                                             "view_count": r["view_count"], "video_count": r["video_count"]} for r in new_rows])
            for r in new_rows:
                known[r["id"]] = {"id": r["id"], "tracking": True, "yt_status": "active"}
        stats["meus_canais_novos"] = len(new_rows)
    finally:
        yt.kind = prev


def track_posts(db: DB, yt: YouTube, stats: dict) -> None:
    """Fila de postagem: lê views/curtidas/comentários dos vídeos postados nos últimos 90 dias."""
    now = utcnow()
    # produção na Lixeira não gasta cota: o acompanhamento para (volta sozinho se ela for restaurada)
    rows = db.select("post_queue", select="id,user_id,video_id,posted_at,productions!inner(deleted_at)", status="eq.postado",
                     track_until=f"gte.{iso(now)}", **{"productions.deleted_at": "is.null"})
    rows = [r for r in rows if r.get("video_id")]
    stats["fila"] = len(rows)
    if not rows:
        return
    prev, yt.kind = yt.kind, "fila"
    try:
        by_vid: dict[str, list[dict]] = {}
        for r in rows:
            by_vid.setdefault(r["video_id"], []).append(r)
        snaps = []
        for batch in chunks(list(by_vid), 50):
            data = yt.get("videos", 1, "videos.list", {"n": len(batch), "fila": True},
                          part="statistics", id=",".join(batch), maxResults=50)
            for item in (data or {}).get("items", []):
                st = item.get("statistics", {})
                for r in by_vid.get(item["id"], []):
                    posted = parse_ts(r["posted_at"]) or now
                    snaps.append({"user_id": r["user_id"], "queue_id": r["id"], "video_id": item["id"],
                                  "taken_at": iso(now), "day": max(0, (now - posted).days),
                                  "views": to_int(st.get("viewCount")), "likes": to_int(st.get("likeCount")),
                                  "comments": to_int(st.get("commentCount"))})
        if snaps:
            db.insert("post_snapshots", snaps)
        stats["fila_leituras"] = len(snaps)
    finally:
        yt.kind = prev


def main() -> int:
    ap = argparse.ArgumentParser(description="Coletor do Central Viral")
    ap.add_argument("--max-searches", type=int, default=DEFAULT_MAX_SEARCHES,
                    help="buscas search.list por execução (100 unidades cada)")
    ap.add_argument("--max-recent", type=int, default=DEFAULT_MAX_RECENT,
                    help="buscas 'recentes' (janela de 90 dias) por execução")
    ap.add_argument("--max-lang", type=int, default=DEFAULT_MAX_LANG,
                    help="buscas nos idiomas novos (1 por idioma) por execução")
    ap.add_argument("--budget", type=int, default=DEFAULT_BUDGET,
                    help="teto de unidades do dia (fuso do Pacífico)")
    ap.add_argument("--reclassify", action="store_true",
                    help="só reaplica o filtro de tutoriais ao catálogo (não usa cota do YouTube)")
    ap.add_argument("--backfill-categories", action="store_true",
                    help="só relê vídeos sem category_id (1 unidade por 50 vídeos)")
    ap.add_argument("--backfill-languages", action="store_true",
                    help="só relê vídeos sem idioma (audio_language/default_language) (1 unidade por 50 vídeos)")
    args = ap.parse_args()

    db = DB(env("SUPABASE_URL"), env("SUPABASE_SECRET_KEY"))
    if args.reclassify:
        stats = {"excluded_tutorial": 0}
        reclassify(db, stats)
        print(f"Resumo: {stats}")
        return 0

    spent = quota_spent_today(db)
    yt = YouTube(env("YOUTUBE_API_KEY"), spent, args.budget)
    print(f"Cota gasta hoje antes de começar: {spent}/{args.budget}")

    if args.backfill_categories or args.backfill_languages:
        stats = {"videos": 0}
        status = 0
        try:
            backfill_videos(db, yt, "categories" if args.backfill_categories else "languages", stats)
        except QuotaExhausted as e:
            print(f"[aviso] parando: {e}")
        except Exception as e:  # noqa: BLE001
            print(f"[erro] {e}")
            status = 1
        finally:
            if yt.log:
                db.insert("api_quota_log", yt.log)
            print(f"Resumo: {stats} | unidades: {yt.used_now} | total hoje: {yt.spent}")
        return status

    stats = dict(searches=0, candidates=0, new_channels=0, skipped_big=0, excluded_tutorial=0,
                 channels_refreshed=0, terminated=0, playlists=0, videos=0)
    status = 0
    try:
        print("0) Fila de postagem")
        try:
            track_posts(db, yt, stats)
        except QuotaExhausted:
            raise
        except Exception as e:  # noqa: BLE001  (a fila nunca derruba a coleta principal)
            print(f"[erro] fila de postagem: {e}")
            status = 1
        known = {r["id"]: r for r in db.select("channels", select="id,tracking,yt_status")}
        print("0b) Meus canais")
        try:
            track_my_channels(db, yt, known, stats)
        except QuotaExhausted:
            raise
        except Exception as e:  # noqa: BLE001  (não derruba a coleta principal)
            print(f"[erro] meus canais: {e}")
            status = 1
        print("1) Descoberta")
        candidates = discover(db, yt, known, args.max_searches, stats, args.max_recent, args.max_lang)
        print("2) Canais")
        refresh_channels(db, yt, known, candidates, stats)
        print("3) Uploads")
        recent = recent_video_ids(db)
        new_ids, checked = fetch_uploads(db, yt, len(recent), stats)
        print("4) Vídeos")
        refresh_videos(db, yt, new_ids, recent, stats)
        mark_uploads_checked(db, checked)
        print("5) Filtro de tutoriais (canais lidos pela 1ª vez)")
        exclude_tutorial_channels(db, [c["id"] for c in checked if not c["uploads_checked_at"]], stats)
    except QuotaExhausted as e:
        print(f"[aviso] parando: {e}")
    except Exception as e:  # noqa: BLE001
        print(f"[erro] {e}")
        status = 1
    finally:
        if yt.log:
            try:
                db.insert("api_quota_log", yt.log)
            except Exception as e:  # noqa: BLE001
                print(f"[erro] falha ao gravar api_quota_log: {e}")
                status = 1
        by_kind: dict[str, int] = {}
        for row in yt.log:
            by_kind[row["kind"]] = by_kind.get(row["kind"], 0) + row["units"]
        print(f"Resumo: {stats} | unidades nesta execução: {yt.used_now} {by_kind} | total hoje: {yt.spent}")
    return status


if __name__ == "__main__":
    sys.exit(main())
