# Coletor (GitHub Actions)

Roda em `.github/workflows/collector.yml` **2x por dia (09h e 21h de Brasília)** e também por disparo manual.
Grava no Supabase com a secret key.

## O que faz (em ordem de custo)
| Etapa | Chamada | Custo | Quando |
|---|---|---|---|
| Descoberta | `search.list` | 100/busca | até 5 buscas por execução, em rodízio pelas `discovery_queries` vencidas (padrão: cada busca a cada 72 h) |
| Canais | `channels.list` | 1 por lote de 50 | canais novos (até 2 mi de inscritos) + todos os acompanhados. Grava `channel_snapshots`. Canal que some vira `terminated` (derrubado) |
| Uploads | `playlistItems.list` | 1 por canal | só canais cujo `video_count` mudou |
| Vídeos | `videos.list` | 1 por lote de 50 | vídeos novos + publicados nos últimos 45 dias. 1 `video_snapshot` por dia |

- **Teto:** antes de cada chamada, o coletor confere o gasto do dia (fuso do Pacífico, em `api_quota_daily`) e para em `QUOTA_BUDGET` (padrão 8000). Também reserva a cota que o `videos.list` ainda vai precisar.
- **Registro:** toda chamada, inclusive as que deram erro, vai para `api_quota_log`.

Estimativa: ~1.000 unidades/dia em buscas, mais ~1 unidade por canal que postou e ~1 a cada 50 vídeos recentes.

## Rodar localmente
1. Preencha `collector/.env` (modelo em `.env.example`).
2. Rode:
```powershell
cd collector
py -3.12 -m venv .venv; .\.venv\Scripts\pip install -r requirements.txt
.\.venv\Scripts\python collector.py --max-searches 1     # teste barato (~100 unidades + lotes)
```

## Secrets no GitHub
`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `YOUTUBE_API_KEY`.

> O GitHub pausa workflows agendados depois de 60 dias sem atividade no repositório. Se isso acontecer, reative em Actions.
