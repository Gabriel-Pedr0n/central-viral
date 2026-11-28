"""Coletor agendado do Central Viral (GitHub Actions).

Fase 0: só confere se os secrets estão configurados e se o Supabase responde.
Fases seguintes: coleta de canais/vídeos via YouTube Data API, registrando a cota
gasta em api_quota_log.

Variáveis de ambiente (GitHub Secrets):
  SUPABASE_URL          https://hsfpmimffnwzvnajkxkm.supabase.co
  SUPABASE_SECRET_KEY   secret / service_role key (ignora RLS — nunca expor)
"""
import os
import sys

import requests


def env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        sys.exit(f"[erro] variável de ambiente ausente: {name}")
    return value


def main() -> None:
    url = env("SUPABASE_URL").rstrip("/")
    key = env("SUPABASE_SECRET_KEY")
    headers = {"apikey": key, "Authorization": f"Bearer {key}"} if key.startswith("eyJ") else {"apikey": key}

    r = requests.get(
        f"{url}/rest/v1/api_quota_daily",
        params={"select": "day,api,units_used", "order": "day.desc", "limit": "1"},
        headers=headers,
        timeout=20,
    )
    if r.status_code != 200:
        sys.exit(f"[erro] Supabase respondeu {r.status_code}: {r.text[:300]}")
    print(f"[ok] Supabase acessível. Último registro de cota: {r.json() or 'nenhum'}")


if __name__ == "__main__":
    main()
