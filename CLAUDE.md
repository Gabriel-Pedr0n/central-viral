# Central Viral — contexto do projeto

Você é o engenheiro principal do **Central Viral**, um centro de criação de conteúdo viral para YouTube (vídeos longos e Shorts), Instagram e TikTok. Por enquanto o único usuário sou eu (administrador). No futuro ele pode virar produto vendido por assinatura, então tudo precisa nascer **multiusuário-ready** (tabelas com `user_id`, RLS ligado, papéis `admin`/`membro`), mesmo que hoje só exista eu.

### Objetivo do sistema
Uma linha de montagem completa:
1. **Descobrir nichos** em explosão (principalmente gringos, ainda não trazidos pro Brasil).
2. **Achar vídeos outliers** (que fizeram 2x+ a mediana do próprio canal).
3. **Caçar temas** dentro de um nicho escolhido.
4. **Desmontar vídeos de referência** (gancho, retenção, CTA, títulos, thumbs, ritmo de cortes).
5. **Transformar isso em Fórmulas** (receitas reutilizáveis de canal: formato, roteiro, voz, visual, thumb).
6. **Produzir** (roteiro → narração → imagens/cenas → montagem → thumb → título/descrição).
7. **Acompanhar meus canais** (métricas, diagnóstico, próximos passos).
8. Um assistente de IA, o **Oráculo**, que conversa comigo usando todos esses dados.

### Arquitetura obrigatória (3 camadas)
1. **Portal web** (frontend) — HTML/CSS/JS puro ou Vite + JS sem framework pesado, publicado no **GitHub Pages**. Tema escuro, dourado (#C9A54C) sobre preto/grafite, títulos em fonte serifada (ex.: Cinzel), corpo em Inter. Layout: barra lateral fixa com seções + área principal com cards.
2. **Nuvem** — **Supabase**: Auth (e-mail/senha, só eu cadastrado; cadastro público desligado), Postgres com **RLS em todas as tabelas**, Storage (thumbs, áudios, arquivos de fórmula), Edge Functions (chamadas a APIs com chave secreta).
3. **Motor local** (no meu PC Windows) — app Python (FastAPI) rodando em `http://127.0.0.1:8865`, que faz o trabalho pesado: `yt-dlp`, `ffmpeg`, transcrição, chamadas ao Claude, ElevenLabs, renderização de vídeo. O portal detecta se o motor local está online (`/health`) e mostra um selo "Motor conectado / desconectado".

**Coleta agendada**: um coletor em Python rodando via **GitHub Actions (cron)**, que grava no Supabase usando a `service_role` key guardada em *GitHub Secrets*. Assim os dados atualizam mesmo com o PC desligado.

### Regras de segurança (inegociáveis)
- O repositório do GitHub Pages pode ser público: **nenhuma chave secreta no frontend**. No navegador só vai a `anon key` do Supabase, protegida por RLS.
- Chaves (YouTube Data API, Anthropic, ElevenLabs, Pexels, service_role) ficam em: GitHub Secrets (coletor), Supabase Secrets (Edge Functions) ou `.env` local do motor (que está no `.gitignore`).
- Nenhuma senha de conta Google é pedida ou guardada pelo sistema; upload pro YouTube usa OAuth oficial.
- O sistema **não** implementa navegador antidetect, troca de fingerprint, rede de contas/AdSense em nome de terceiros nem nada para burlar detecção do YouTube.

### Narração
- **ElevenLabs desligado por padrão; narração via upload; todo o resto funciona sem ele.**
- Modos por produção (padrão por canal): "Upload de áudio" (padrão), "Voz provisória local" (Windows SAPI, marcada "provisória, não publicar") e "API ElevenLabs" (só com o interruptor `settings.narracao.elevenlabs = {enabled:true}`; desligado, o motor recusa a chamada).
- O motor transcreve o áudio enviado localmente com faster-whisper (modelo `small` em `engine/models`, fora do Git), alinha com o roteiro (tempo das cenas, legenda palavra a palavra, avisos) e atualiza `my_channels.measured_wpm`.
- Sem áudio, as durações são estimadas por palavras ÷ `my_channels.wpm` (padrão 140) e há a "Prévia muda".

### Foco principal: vídeo longo 16:9
- **O foco é vídeo longo (long form, 8 a 15 min, 16:9, 1920×1080). Shorts são secundários.** Toda fase nasce pensando no longo: Bíblia Visual, prompts e thumbs em 16:9 (1920×1080 e 1280×720); 9:16 é opção extra.
- Vídeo longo tem 50 a 75 cenas: uma imagem pode ser reaproveitada em várias cenas (enquadramento/zoom diferentes), cada cena escolhe seu provedor (upload manual ou banco livre) e o sistema mostra quantas imagens únicas faltam, para terminar em mais de um dia sem perder nada.
- **Etapa do vídeo longo 16:9 (feita, entre a Fase 3 e a Fase 4):** `supabase/functions/ai/longo.ts` (Edge v14: `roteiro_longo_estrutura` → 3 aberturas + capítulos com `gancho_saida`/`paga_gancho_anterior`, mantendo os intervalos de cenas; `roteiro_longo_capitulo` escreve um capítulo por vez, só depois de `script.estrutura_aprovada_at`; `publicacao_longo`) e `portal/js/pages/production-long.js` (checagem de retenção por código, capítulos da descrição pelas regras do YouTube, mid-roll nos fins de capítulo só entre 2 min do início e 2 min do fim, lembrete para o YouTube Studio). Mantém as cenas e reescreve só a narração; se um capítulo mudar de intervalo, avisar com custo antes de refazer cenas. Motor: `render.use_format()` 1920×1080, cartela de capítulo ~2 s (estilo ASS `Cap`), prévia muda e montagem aceitam "imagem pendente" (só teste), progresso na tabela `jobs`. Imagens tiradas de uma cena vão para `publish.imagens_reserva` (servem de fundo de thumb). Thumbs: no máximo 4 palavras (portal e motor). Transcrição: o motor decodifica com ffmpeg (`narration.load_pcm`) porque o PyAV 19 quebrou o `av.open` do faster-whisper.

### Central Viral v2 (especificação em `docs/CENTRAL-VIRAL-V2.md`)
- Trabalhar **uma fase por vez** (plano → aprovação → implementar → testar → commit/push → atualizar este arquivo). Seguir sempre a seção 0 (originalidade, foco YouTube, "quem faz cada análise", Carteira).
- **Fase 0 (feita):** menu em duas áreas (YouTube | Redes Sociais "Em construção") + rodapé (Plugins/Skills, Links Úteis, Carteira, Configurações); ids de rota antigos mantidos.
- **Fase 1 (feita):** filtro "Criação do canal" (`channel_metrics.age_days`, `video_outliers.channel_age_days`) no Niche Finder e em Vídeos Virais; página **Recentes bombando** (`renderRecentes` em `niche-finder.js`; `is_recent` = até 90 dias e 3+ vídeos, `lifetime_views_per_day`, `recent_views_per_day`, selos `exploding_recent` (≥1,5×) e `reuse_warning` (só aviso)); selo "Recente" no Niche Finder; botões Clonar canal/vídeo → `#/laboratorio-de-clonagem?canal=|video=` (página de espera até a Fase 2, `lab.js`).
- Coletor: 3 blocos por coleta — padrão en/es/pt (`--max-searches`, 5), idiomas novos de/fr/it/ja 1 por idioma (`--max-lang`, 4) e recentes (`--max-recent`, 4 desde 16/12/2026 — o dia 15/12 bateu o teto de 8.000; mesmas linhas de `discovery_queries` com `recent_*`, janela de 90 dias). Cota por tipo em `api_quota_log.kind` e na view `api_quota_by_kind`. ~3.400–3.900 unidades/dia.
- **Fase 2 (feita):** Laboratório de Clonagem (`portal/js/pages/lab.js`, `engine/app/lab.py`, `supabase/functions/ai/laboratorio.ts`). Ficha DNA: o motor baixa o vídeo ≤480p sem áudio só para análise, mede cortes/ritmo (código), escolhe até 32 quadros (12 nas resumidas) e manda para `dna_video`; vídeo e quadros são apagados; a transcrição (e a tradução `dna_traducao`, que NÃO vai para `ai_results`) fica só em `engine/workspace/dna/`. Tabela `dna_sheets` (ficha, métricas, ideias, hash). 5 ideias (`dna_ideias`) → "Criar produção" (`dna_formula` + ideia + produção com `dna_sheet_id`). Plano de canal (`plano_canal`, yt-dlp sem cota, 3 fichas resumidas, concorrência em PT pelo Niche Finder) salva em `my_channels` com `status = 'planejado'`. Medidor de originalidade (código: shingles de 5 palavras + cosseno de bigramas, contra transcrição e tradução) em `POST /laboratorio/originalidade/{id}`; acima de `originalidade.limite_pct` (30) o roteiro não é aprovado; "Reescrever trechos" (`reescrever_trechos`). Teto de texto: US$ 5/mês.
- **Fase 3 (feita):** Estúdio Visual (`portal/js/pages/production-bible.js`, `supabase/functions/ai/visual.ts`, `engine/app/thumbs.py`). Bíblia Visual em `visual_bibles` (estilo + `linha_estilo_en`, personagens `@CODIGO`, locais `#CODIGO`, tipografia, negativas; da Ficha DNA quando houver, sempre estilo próprio). Prompts de todas as cenas (`prompts_cenas`) **em lotes de 14** (vídeo longo), salvos a cada lote; cenas ganham `prompt_en`, `prompt_parts`, `provider` (upload|banco; OpenAI/Gemini desligados sem chave), `reuse_of` (reaproveita a imagem de outra cena) e `framing` (zoom/pan/detalhe no motor). "Copiar" troca @/# pela descrição completa; "Copiar p/ Flow" mantém o @. Validação de coerência por código (ignora cores hex). Contador de imagens únicas (`imageCounter`). 3 thumbs: conceitos pela IA (`thumbs_conceitos`) e texto aplicado pelo motor (Pillow) em 1280×720 e 1080×1920 (`POST /producao/{id}/thumbs`, `publish.thumbs`). `esboco_cenas` é só esboço de teste do longo (o roteiro em capítulos vem na etapa do vídeo longo). Tabela `jobs` criada (regra 7). `productions.format` aceita `long`. Cache: `ai_results.feature` aceita qualquer nome `^[a-z_]{2,40}$` (antes os recursos novos não iam para o cache).
- **Fase 5A (feita):** migration 0021 (`productions.originality_seal`, `productions.fact_checks`, funções `text_jaccard`, `production_fingerprint`, `originality_seal(p_id)`); Edge v15 `supabase/functions/ai/fatos.ts` (`checador_fatos`, `reescrever_afirmacao`, `selo_parecer`); portal `portal/js/pages/production-selo.js`; motor `engine/app/pacote.py` (`POST /producao/{pid}/pacote` → .zip com vídeo, thumbs, `.srt` e textos; só com o Selo aprovado, conferido de novo no motor). **Selo** calculado no banco (código): roteiro 25 (medidor da Fase 2; sem referência = ok), visual 20 (imagens únicas faltando ou cartelas "imagem pendente" no render), narração 20 (voz provisória reprova), variação 10 (últimos 5 vídeos do canal, aviso ≥ 60%), créditos 10, fatos 15; aprovado = nota ≥ `originalidade.selo_min` (70) e nenhum item que bloqueia; motivos em português ("Faltam 48 imagens. A voz é provisória."). **Checador de Fatos** obrigatório fora do modo documental: IA marca, você anexa fonte (https), reescreve (IA) ou remove (código); números, datas e pessoas reais têm risco mínimo médio e nunca vão em lote (o banco ignora lote nesses); `fact_checks.base` = narração checada (roteiro mudou → rodar de novo). Caixa "conteúdo sintético" marcada por padrão quando há cenas de IA realistas. Plano de canal ganhou `riscos_monetizacao`. Estimativa aparece sempre antes de `checador_fatos` (~US$ 0,08), `reescrever_afirmacao` (~0,01) e `selo_parecer` (~0,02). O seletor "Reaproveitar cena" lista todas as cenas (antes só as anteriores, e apagava o `reuse_of` da abertura).
- **Ajustes 5A:** uma fonte (https) para várias afirmações do mesmo capítulo (não vale para número/data/pessoa); afirmação de "opinião" só sinalizada, sem travar o Selo, exceto número/data (migration 0022, troca só a condição na função); Edge v16 classifica `opiniao`. Frases do roteiro longo são limpas de `{ } [ ] < >`.
- **Fase 5B.1 (feita):** Painel de Especialistas. Migration 0023 (`expert_reviews`: produção, especialista, versão, resultado, correções aplicadas com antes/depois, custo; RLS). Edge v17 `supabase/functions/ai/especialistas.ts` (feature `especialista`; 6 papéis com critérios versionados no próprio arquivo — mude `v` ao editar: monetizacao, retencao, roteirista, titulo_thumb, seo, canal_nicho). Portal `portal/js/pages/production-experts.js`: rodar um (~US$ 0,05) ou "Revisão completa" (~US$ 0,30, uma confirmação com o total); "Aplicar" é código (cena, título ≤100, thumb ≤4 palavras, resumo, tags, hashtags, comentário, título de capítulo), recusa se o texto mudou desde a análise, mantém o Checador em dia (resolvidas continuam resolvidas) e grava antes/depois. Atenção: o teto `ai.daily_calls` (30/dia) conta cada especialista como 1 chamada.
- **Checador opcional (migration 0024):** `productions.fact_check_required` (null = padrão: ligado só em documental; true/false = escolha do usuário, chave no Checador). Desligado: fatos pendentes não travam o Selo nem o .zip; o Selo devolve `avisos` ("N afirmações não checadas", amarelo) e `checador_obrigatorio`; o pacote e o `lembretes.txt` levam "publicado sem checagem de fatos". Não há detecção automática de "história": produções de história não documentais começam desligadas.
- Migrações locais 0014–0024 renomeadas para a versão registrada no Supabase (`list_migrations`); manter esse padrão ao criar novas (renomear o arquivo depois do apply).
- `ai.daily_calls` = 60 (settings). 
- **Fase 5B.2 (feita e testada com TXT):** Biblioteca de Conhecimento. Migration 0025 (`knowledge_books`: título, sha256 do arquivo, tipo, páginas, `parts` com estimativa/status/custo/`liberado_usd`, `enabled`; `knowledge_principles`: tema, tipo, texto, status pendente/aprovado/rejeitado; RLS por usuário). Motor `engine/app/biblioteca.py` (PDF via `pypdf==5.1.0`, EPUB via zip, TXT; arquivo e texto só em `engine/workspace/biblioteca/<sha>/`; partes de até 400 páginas, blocos de ~40; parte personalizada; extração em segundo plano; repetidos descartados por código). Edge v18 `biblioteca.ts` (`biblioteca_extrair`; o texto não vai para `ai_results.params`). "Liberar só esta parte": `parts[n].liberado_usd` deixa a Edge passar do teto mensal só para aquela parte (até 1,5× a estimativa); o teto geral não muda. Portal `portal/js/pages/library.js` (`#/biblioteca`): envio, partes, aprovação por item ou por tema. Especialistas recebem até 15 princípios aprovados de livros ligados, por tema.
  - **Trava contra cópia (código):** cada princípio é medido contra o bloco de origem com o medidor do Laboratório (`lab._norm_words/_shingles/_cosine`): cópia = ≥ 30% dos trechos de 4 palavras iguais OU ≥ 50% de cosseno de bigramas contra as 2 frases mais parecidas (`COPIA_SHINGLES`, `COPIA_COSSENO` em `biblioteca.py`, calibrados no TXT de teste: 5 de 14 marcados). Os marcados (só eles, nunca o livro) vão numa chamada barata por bloco (`biblioteca_extrair` com `bloco = 1000 + i`, sem deploy novo da Edge); cada resultado é medido de novo e descartado se ainda parecer cópia; no máximo 12 por bloco. Bloco sem marcados não gasta nada a mais. `parts[n].refeitos/descartados` aparecem na tela.
  - A tela confere o andamento a cada 4 s enquanto alguma parte estiver "extraindo" (e 60 s depois de pedir).
  - Livro de teste "Teste: anotações sobre vídeos longos" fica DESLIGADO, com 14 princípios pendentes (não aprovar).
- **Fase 5B.3 (a fazer):** Fila de postagem (coletor acompanha 90 dias). Migrações só aditivas, com o arquivo nomeado pela versão do `list_migrations`.
- **Pendência para a Fase 5 (Painel de Especialistas):** "Checador de Fatos" para vídeos de curiosidade — marcar no roteiro as afirmações que precisam de fonte (ver item 8 do Painel em `docs/CENTRAL-VIRAL-V2.md`). Também: nota de "risco de monetização" (conteúdo reutilizado/Content ID) por nicho no Plano de canal, preferindo material 100% próprio (item 9). E a **Biblioteca de Conhecimento** (item 10): livros/ebooks/anotações lidos localmente; a IA extrai uma vez princípios por tema com palavras próprias (sem citações); o texto original fica só no motor; no banco só os princípios, com etiqueta interna do livro (desligável) e aprovação do usuário antes do uso; peso: métricas reais > políticas do YouTube > biblioteca; custo da extração na Carteira.
- **Carteira** (`#/carteira`): nenhuma chamada paga sem passar por ela. Portal: `confirmCost()` em `portal/js/pages/wallet.js` (estimativa → `wallet_check` → confirmação). Banco: `api_prices` (preço, URL oficial, data de conferência; preço nulo = bloqueado), `wallet_limits(cat)`, `wallet_check(cat, est)`, views `wallet_monthly`, `production_costs`, `channel_costs`. `ai_usage` tem `provider`, `category` (texto|imagem|video|voz), `unit`, `quantity`, `production_id`, `channel_id`.
- Tetos em `settings`: texto = `ai.monthly_budget_usd` (US$ 5); `wallet.video.monthly_usd` (10) e `wallet.video.per_call_usd` (2); `wallet.imagem.monthly_usd` (5); confirmação de texto acima de `wallet.confirm_above_usd` (0,10).
- Edge Function `ai` lê o preço da Anthropic em `api_prices` e responde `{action:"carteira_status"}` só com sim/não das chaves (ANTHROPIC/OPENAI/GEMINI). Novas chaves vão para Supabase Secrets.
- Rótulos "quem calculou": classes `.who-code` (Código), `.who-ai` (IA), `.who-you` (Você).

### Limites técnicos a respeitar
- **YouTube Data API v3**: cota de 10.000 unidades/dia. `search.list` custa 100; `channels.list` e `videos.list` custam 1 (até 50 IDs por chamada). Estratégia: usar `search` pouco (descoberta), e acompanhar canais já conhecidos só com `channels.list`/`videos.list` em lote. Registrar a cota gasta por dia numa tabela `api_quota_log`.
- Tudo que puder ser calculado no banco (mediana, multiplicador, views/dia, crescimento) vira **view SQL ou função Postgres**, não cálculo no navegador.

### Padrões de código
- Português nas interfaces, inglês nos nomes de tabelas/colunas.
- Migrações SQL numeradas em `/supabase/migrations`.
- Estrutura de repositório:
  ```
  /portal        → frontend (GitHub Pages)
  /collector     → coletor Python (GitHub Actions)
  /engine        → motor local FastAPI (meu PC)
  /extension     → extensão de navegador "Radar"
  /skills        → skills do Claude (.md) exportáveis
  /supabase      → migrations, edge functions, seed
  /.github/workflows
  ```
- Ao terminar cada fase: liste o que foi feito, como testar, e o que eu preciso configurar manualmente (chaves, secrets, deploy).


### Estado atual do Supabase (já pronto — não recriar)
- Projeto: `hsfpmimffnwzvnajkxkm` (região São Paulo)
- URL: `https://hsfpmimffnwzvnajkxkm.supabase.co`
- Publishable key (pode ir no frontend): `sb_publishable_yWoZGlSO1VXb65dn5Roqtw_8wJiSBW2`
- Tabelas existentes com RLS: `profiles` (role admin/membro; meu usuário já é admin), `settings`, `api_quota_log`
- Cadastro público desligado. A secret key NUNCA vai para o código.
