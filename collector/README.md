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

- **Filtro de tutoriais** (`tutorial_filter.py`): descarta canais que ensinam a criar canal, monetizar ou ganhar dinheiro no YouTube.
  1. Nome e descrição com termos fortes, em EN/ES/PT/FR/Hinglish. Já na descoberta, sem gastar mais cota.
  2. Títulos dos vídeos: sai se 30% ou mais parecerem tutorial. Isso roda depois da 1ª leitura de uploads.
  - O canal excluído **fica gravado** com `excluded_reason` e `tracking=false`. Assim a descoberta não o re-adiciona nem gasta cota de novo, e ele some do Niche Finder.
  - Para reaplicar o filtro ao catálogo inteiro (sem gastar cota): `python collector.py --reclassify`.
  - Os testes ficam em `test_tutorial_filter.py` e rodam no workflow antes da coleta.
  - Para desfazer uma exclusão errada: `update channels set excluded_reason = null, excluded_at = null, tracking = true where id = '...'`.
- **Teto:** antes de cada chamada, o coletor confere o gasto do dia (fuso do Pacífico, em `api_quota_daily`) e para em `QUOTA_BUDGET` (padrão 8000). Também reserva a cota que o `videos.list` ainda vai precisar.
- **Registro:** toda chamada, inclusive as que deram erro, vai para `api_quota_log`.

Estimativa: ~1.000 unidades/dia em buscas, mais ~1 unidade por canal que postou e ~1 a cada 50 vídeos recentes.

## Categoria dos vídeos
O `videos.list` grava `category_id`, a categoria do YouTube. Isso não custa nada a mais.
A categoria do canal fica na view `channel_categories` e é a mais frequente entre os vídeos dele.
Canal com "podcast" no nome ou na descrição vira `podcast`.

Para preencher vídeos antigos que ainda estão sem categoria (1 unidade a cada 50 vídeos; ignora canais excluídos):
```powershell
.\.venv\Scripts\python collector.py --backfill-categories
```

## Idioma
O `videos.list` grava `audio_language` (`defaultAudioLanguage`) e `default_language` dos vídeos. Isso não custa nada a mais.
O idioma do canal fica na view `channel_languages`. A prioridade é:
1. o idioma mais frequente entre os vídeos (o áudio vem antes do idioma do título);
2. o `defaultLanguage` do canal;
3. o idioma da busca.

A coluna `lang_source` (`videos` / `canal` / `busca`) diz de onde o idioma veio.

Para reler os vídeos que ainda estão sem idioma (1 unidade a cada 50 vídeos; ignora canais excluídos):
```powershell
.\.venv\Scripts\python collector.py --backfill-languages
```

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
