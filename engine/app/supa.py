"""Supabase com o JWT do próprio usuário (RLS vale). O motor não guarda nenhuma chave secreta."""
from __future__ import annotations

import requests

from .config import SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL


class SupabaseError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


class UserSupabase:
    def __init__(self, jwt: str):
        self.s = requests.Session()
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
