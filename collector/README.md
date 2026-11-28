# Coletor (GitHub Actions)

Roda em `.github/workflows/collector.yml` e grava no Supabase com a secret key.

- **Fase 0:** só confere se os secrets existem e se o Supabase responde. Por enquanto roda apenas no disparo manual.
- **Fase 1:** coleta via YouTube Data API (`channels.list`/`videos.list` em lote, pouco `search.list`), registrando cada gasto em `api_quota_log`. O cron é ligado aqui.

Secrets necessários: `SUPABASE_URL` e `SUPABASE_SECRET_KEY`.

Teste local:
```powershell
$env:SUPABASE_URL="https://hsfpmimffnwzvnajkxkm.supabase.co"; $env:SUPABASE_SECRET_KEY="sb_secret_..."
py -3.12 collector\collector.py
```
