# Central Viral

Centro de criação de conteúdo viral para YouTube, Shorts, Instagram e TikTok.
O contexto completo está no `CLAUDE.md`.

## Arquitetura
| Camada | Pasta | Onde roda |
|---|---|---|
| Portal web | `portal/` | GitHub Pages (HTML/CSS/JS puro, sem build) |
| Nuvem | `supabase/` | Supabase (Auth, Postgres + RLS, Storage, Edge Functions) |
| Motor local | `engine/` | Seu PC, FastAPI em `http://127.0.0.1:8865` |
| Coletor | `collector/` | GitHub Actions (cron) |
| Radar | `extension/` | Extensão do navegador (futuro) |
| Skills | `skills/` | Skills do Claude exportáveis (futuro) |

## Rodar localmente
```powershell
# Motor
powershell -ExecutionPolicy Bypass -File engine\run.ps1

# Portal (outro terminal) → http://127.0.0.1:5500
py -3.12 -m http.server 5500 --bind 127.0.0.1 --directory portal
```

## Segurança
- No frontend vai só a publishable key do Supabase, protegida por RLS.
- Segredos ficam em GitHub Secrets, Supabase Secrets ou `engine/.env`, que o git ignora.
