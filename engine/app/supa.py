"""Supabase com o JWT do próprio usuário (RLS vale). O motor não guarda nenhuma chave secreta."""
from __future__ import annotations

import time

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from .config import SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL


class SupabaseError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class UserSupabase:
    def __init__(self, jwt: str):
        self.s = requests.Session()
        # conexão parada por minutos (ex.: durante a transcrição) pode cair: repete só o que é seguro repetir
        # (GET/PATCH); POST de IA (pago) e inserts nunca são repetidos automaticamente
        retry = Retry(total=3, connect=3, read=2, status=0, backoff_factor=0.5,
                      allowed_methods=frozenset({"GET", "HEAD", "PATCH"}))
        self.s.mount("https://", HTTPAdapter(max_retries=retry))
        self.s.headers.update({
            "apikey": SUPABASE_PUBLISHABLE_KEY,
            "Authorization": f"Bearer {jwt}",
            "Content-Type": "application/json",
        })
        self.rest = f"{SUPABASE_URL}/rest/v1"

    @staticmethod
    def _check(r: requests.Response) -> None:
        if r.status_code >= 300:
            try:
                msg = r.json().get("message") or r.json().get("error") or r.text
            except ValueError:
                msg = r.text
            raise SupabaseError(r.status_code, str(msg)[:400])

    def insert_breakdown(self, row: dict) -> int:
        r = self.s.post(f"{self.rest}/breakdowns", json=row, headers={"Prefer": "return=representation"}, timeout=30)
        self._check(r)
        return r.json()[0]["id"]

    def update_breakdown(self, bid: int, data: dict) -> None:
        r = self.s.patch(f"{self.rest}/breakdowns", params={"id": f"eq.{bid}"}, json=data,
                         headers={"Prefer": "return=minimal"}, timeout=30)
        self._check(r)

    # ---------- usuário / produções ----------
    def user_id(self) -> str:
        r = self.s.get(f"{SUPABASE_URL}/auth/v1/user", timeout=30)
        self._check(r)
        return r.json()["id"]

    def get_production(self, pid: int) -> dict:
        r = self.s.get(f"{self.rest}/productions", params={"id": f"eq.{pid}", "select": "*"}, timeout=30)
        self._check(r)
        rows = r.json()
        if not rows:
            raise SupabaseError(404, "produção não encontrada")
        if rows[0].get("deleted_at"):   # produção na Lixeira: o motor não monta, não narra, não gera nada
            raise SupabaseError(409, "produção na Lixeira: restaure antes de usar o motor")
        return rows[0]

    def rpc(self, fn: str, args: dict):
        """Função Postgres com o JWT do usuário (RLS vale). Só leitura: pode repetir com segurança."""
        r = self.s.post(f"{self.rest}/rpc/{fn}", json=args, timeout=30)
        self._check(r)
        return r.json()

    def update_production(self, pid: int, data: dict) -> None:
        r = self.s.patch(f"{self.rest}/productions", params={"id": f"eq.{pid}"}, json=data,
                         headers={"Prefer": "return=minimal"}, timeout=30)
        self._check(r)

    def set_stage(self, pid: int, stage: str, status: str, error: str | None = None, extra: dict | None = None) -> None:
        pr = self.get_production(pid)
        st = {**pr["stage_status"], stage: status}
        er = {**pr["stage_error"]}
        if error:
            er[stage] = error[:400]
        else:
            er.pop(stage, None)
        self.update_production(pid, {"stage_status": st, "stage_error": er, **(extra or {})})

    def elevenlabs_enabled(self) -> bool:
        """Interruptor em settings (narracao.elevenlabs = {"enabled": true}). Sem linha = desligado."""
        r = self.s.get(f"{self.rest}/settings", params={"key": "eq.narracao.elevenlabs", "select": "value"}, timeout=30)
        self._check(r)
        rows = r.json()
        return bool(rows and (rows[0].get("value") or {}).get("enabled") is True)

    # ---------- Storage (bucket privado producoes, pasta do usuário) ----------
    def upload(self, path: str, data: bytes, content_type: str) -> None:
        # upsert: repetir é seguro (sobrescreve o mesmo arquivo)
        for attempt in range(3):
            try:
                r = self.s.post(f"{SUPABASE_URL}/storage/v1/object/producoes/{path}", data=data,
                                headers={"Content-Type": content_type, "x-upsert": "true"}, timeout=300)
                break
            except requests.ConnectionError:
                if attempt == 2:
                    raise
                time.sleep(1 + attempt)
        self._check(r)

    def download(self, path: str) -> bytes:
        r = self.s.get(f"{SUPABASE_URL}/storage/v1/object/authenticated/producoes/{path}", timeout=300)
        self._check(r)
        return r.content

    def call_ai(self, feature: str, payload: dict) -> dict:
        """Edge Function ai: mesma trava de gasto, cache e registro de custo do portal."""
        r = self.s.post(f"{SUPABASE_URL}/functions/v1/ai", json={"feature": feature, "payload": payload}, timeout=300)
        try:
            data = r.json()
        except ValueError:
            data = {"error": r.text[:300]}
        if r.status_code >= 300:
            raise SupabaseError(r.status_code, data.get("error") or f"HTTP {r.status_code}")
        return data
