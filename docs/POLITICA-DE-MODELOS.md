# Política de modelos da Central Viral (INTERNO)

Documento interno (como CLAUDE.md e a FILA): não é linkado nem exibido no portal e não entra em doc de produto.
Escopo: o modelo de IA que o **PRODUTO** chama pelas Edge functions, por função. NÃO trata do modelo que roda o Claude Code
(essa regra está no CLAUDE.md, teto Sonnet 5.5 esforço médio). Estado: **Fase 1 (auditoria) e Fase 2 (projeto no papel)**.
Nada aqui foi implementado, aplicado ou publicado. Data da auditoria: 21/12/2026.

## 1. Regras do usuário para o produto (21/12/2026)
- Animação 2D/3D gerada por código (etapa D): no máximo Sonnet 5.5 esforço ALTO. Todo o resto: no máximo Sonnet 5.5 esforço MÉDIO.
- Tarefa simples e estruturada: Haiku 5.5 (sem parâmetro de esforço).
- Lista permitida fixa no servidor: `claude-haiku-5-5` e `claude-sonnet-5-5`. Opus, Fable, Mythos e qualquer outro valor: recusado com erro claro.
- Tetos no CÓDIGO, por função; settings, portal ou pedido do cliente não os ultrapassam. O usuário pode escolher nível MENOR ou igual ao teto.
- Ao publicar, o padrão de cada função continua o de hoje. Haiku em uma função só depois de o usuário ver a tela Comparar modelos e decidir, função por função.
- Escolha por usuário (`user_id`, RLS). Rótulo no portal: "Modelo por função". Nas telas e nos docs de produto: só nome do modelo, esforço e a estimativa normal da Carteira.
- Toda chamada paga passa pela Carteira. Para esforço alto a estimativa inclui margem para os tokens de raciocínio (contam como saída).

## 2. Fase 1 · Auditoria (só leitura)

### 2.1 Fatos de base
- Edge `ai` (`supabase/functions/ai/`, 10 arquivos): UMA única chamada ao Claude para todas as features (`index.ts`, `messages.create`, sem stream, `max_tokens` 16000, `output_config.effort = "medium"`), modelo na constante `MODEL = "claude-sonnet-5-5"`. **Não existe `modelo_teste` na `ai`**: a versão publicada (v20) só tem Sonnet. O modo de teste com Haiku existe somente na Edge `cenas` (v5).
- Edge `cenas` (1 arquivo): `detalhar` (Sonnet; Haiku só com `modelo_teste`, sem `effort` no Haiku, `max_tokens` 24000, stream) e `ajustar_video` (Sonnet com visão, effort médio, `max_tokens` 8000, stream).
- Edge `oraculo` (1 arquivo): `claude-haiku-5-5` fixo, sem `effort`, `max_tokens` 16000.
- Edge `imagem` (OpenAI) e `video` (MiniMax): não usam modelo da Anthropic; fora desta política (regras próprias, sob a Carteira).
- O motor local e o coletor NÃO têm chave nem modelo: o motor chama a Edge `ai` (`engine/app/breakdown.py`, `lab.py`).
- Custo: todas gravam em `ai_usage` (`provider = anthropic`, `category = texto`, tokens × preço de `api_prices` do modelo usado). `especialista` também guarda o custo em `expert_reviews`.
- `api_prices` (só leitura, usuário dono): linhas ATIVAS para `claude-sonnet-5-5` (mtok_in 2,00 · mtok_out 10,00 · cache_read 0,10 · cache_write 2,50; fonte e data 15/12/2026) e `claude-haiku-5-5` (mtok_in 0,10 · mtok_out 0,50 · cache_read 0,01 · cache_write 0,125; fonte oficial, 16/12/2026).
- Faixa de tarifa do Haiku acima de 100 mil tokens: **não há faixa cadastrada** em `api_prices` e não foi conferida na fonte oficial nesta tarefa. Os pedidos atuais ficam entre 1 e 12 mil tokens de entrada, então não se aplica hoje; conferir antes de qualquer função com entrada grande.
- Chave de cache: em todas as features da `ai`, da `cenas` e do `oraculo` o hash inclui o modelo (campo `MODEL`). Em `cenas`/`detalhar` já é `MODEL: model` (Sonnet idêntico ao antigo). Exceção: `dna_traducao` não usa cache (`LAB_NO_STORE`, material de terceiros).

### 2.2 Tabela por função (34 funções de texto da Anthropic)
Legenda: M = esforço médio e `max_tokens` 16000 (padrão da `ai`). Cache inclui modelo: sim em todas, salvo indicado. "Haiku?" = candidata a teste com Haiku (padrão continua Sonnet até decisão do usuário). Classificação 5.2: confere / corrigido / não existe.

| # | Função (feature) | Arquivo | Modelo hoje | Esforço / max_tokens | Haiku? | Classificação 5.2 |
|---|---|---|---|---|---|---|
| 1 | cacar_tema | ai/index.ts | Sonnet | M | não | confere |
| 2 | dobra_nicho | ai/index.ts | Sonnet | M | não | confere |
| 3 | desmontar_roteiro | ai/desmontar.ts | Sonnet | M | não | confere |
| 4 | desmontar_thumbs | ai/desmontar.ts | Sonnet | M | não | confere |
| 5 | desmontar_titulos | ai/desmontar.ts | Sonnet | M | candidata | confere |
| 6 | documental_fatos | ai/documental.ts | Sonnet | M | não | confere (modo documental) |
| 7 | producao_roteiro_doc | ai/documental.ts | Sonnet | M | não | confere |
| 8 | producao_publicacao_doc | ai/documental.ts | Sonnet | M | talvez | corrigido: tags e descrição curta existem só aqui e em publicacao_*; são Sonnet |
| 9 | especialista (6 papéis) | ai/especialistas.ts | Sonnet | M | não | confere |
| 10 | checador_fatos | ai/fatos.ts | Sonnet | M | candidata, só após teste e decisão | confere (nunca pode omitir afirmação) |
| 11 | reescrever_afirmacao | ai/fatos.ts | Sonnet | M | candidata | confere |
| 12 | selo_parecer | ai/fatos.ts | Sonnet | M | candidata | confere |
| 13 | formula_adaptar | ai/formulas.ts | Sonnet | M | talvez | confere |
| 14 | formula_criar | ai/formulas.ts | Sonnet | M | talvez | confere |
| 15 | formula_de_desmonte | ai/formulas.ts | Sonnet | M | não | confere |
| 16 | dna_video (visão) | ai/laboratorio.ts | Sonnet | M | não | confere |
| 17 | dna_traducao | ai/laboratorio.ts | Sonnet | M, sem cache | candidata | confere |
| 18 | dna_ideias | ai/laboratorio.ts | Sonnet | M | não | confere |
| 19 | dna_formula | ai/laboratorio.ts | Sonnet | M | não | confere |
| 20 | plano_canal | ai/laboratorio.ts | Sonnet | M | não | confere |
| 21 | reescrever_trechos | ai/laboratorio.ts | Sonnet | M | não | confere (não estava na lista) |
| 22 | roteiro_longo_estrutura | ai/longo.ts | Sonnet | M | não | confere |
| 23 | roteiro_longo_capitulo | ai/longo.ts | Sonnet | M | não | confere |
| 24 | publicacao_longo | ai/longo.ts | Sonnet | M | candidata | confere |
| 25 | producao_roteiro | ai/producao.ts | Sonnet | M | não | confere |
| 26 | producao_publicacao | ai/producao.ts | Sonnet | M | talvez | confere |
| 27 | biblia_visual | ai/visual.ts | Sonnet | M | não | confere |
| 28 | prompts_cenas (antigo) | ai/visual.ts | Sonnet | M | não | confere (tela antiga fora da etapa Visual) |
| 29 | editar_prompt | ai/visual.ts | Sonnet | M | não | confere |
| 30 | thumbs_conceitos | ai/visual.ts | Sonnet | M | candidata | confere (a colagem do texto da thumb, engine/thumbs.py, é Pillow: T0) |
| 31 | esboco_cenas | ai/visual.ts | Sonnet | M | não | confere |
| 32 | cenas_detalhar | cenas/index.ts | Sonnet (Haiku só em teste) | M (Sonnet) / sem esforço (Haiku), 24000, stream | candidata | corrigido: o teste com Haiku já rodou (US$ 0,0119 em 21/12); decisão pendente |
| 33 | cenas_ajustar_video (visão) | cenas/index.ts | Sonnet | M, 8000, stream | não | confere |
| 34 | oraculo_classificar | oraculo/index.ts | Haiku | sem esforço, 16000 | já é Haiku | confere (hoje só classifica; não há resposta de conversa do Oráculo) |

### 2.3 Itens da lista 5.2 que não são IA ou não existem
- T0 confirmados no código (nenhuma chamada de modelo): calculadora-de-nicho, niche-finder e coletor, fila-de-postagem, mural-de-resultados, publicar, meus-canais, carteira (só `carteira_status`, que não chama modelo), lixeira, ideias-salvas, recentes-bombando e videos-virais (`niche-finder.js` não chama IA), checagem de imagem B3 (`image-check.js`: manual), Selo de originalidade e `text_jaccard` (banco).
- Motor local: confere, sem modelo próprio; só dispara a Edge `ai`.
- Seções "em breve" sem tela: banco-de-imagens, efeitos-sonoros, estudio-de-video, canais-derrubados → **não existe**.
- Haiku hipotético: limpeza e resumo de transcrição, extração de campos, etiquetas/classificação de ideias → **não existe**. `BIBLIO_FEATURES` → **não existe** (Biblioteca removida na 0041). Respostas do Oráculo além de classificar → **não existe**.
- A tela comparar-modelos NÃO é T0: chama a Edge `cenas` com `modelo_teste` (Carteira, o usuário confirma).
- Correções à lista do usuário: (1) a Edge `ai` NÃO aceita `modelo_teste` (só a `cenas`); (2) tags e descrição curta só existem dentro de `producao_publicacao*` e `publicacao_longo`; (3) `thumbs.*` do motor é Pillow (T0), só `thumbs_conceitos` é IA; (4) `reescrever_trechos` e `editar_prompt` existem e ficam em Sonnet; (5) o comentário de `oraculo/index.ts` usa uma palavra que as telas e docs de produto não podem usar: trocar só o comentário na Fase 3.
- Fora da política (regras próprias): imagens OpenAI `gpt-image-2.6-flare` (qualidade média padrão), vídeo MiniMax (opcional, desligado), Antigravity CLI, Gemini API, Tripo 3D, ElevenLabs, Whisper local.

## 3. Fase 2 · Projeto no papel (NÃO implementado)

### (a) Mapa central no servidor
Um arquivo compartilhado `supabase/functions/_shared/modelos.ts` (cada Edge que usa Claude copia ou importa o mesmo mapa):
```
FUNCOES = {
  <feature>: { padrao: "claude-sonnet-5-5", teto: "claude-sonnet-5-5", esforco_padrao: "medium", esforco_teto: "medium", aceita_haiku: true|false },
  animacao_codigo: { teto: "claude-sonnet-5-5", esforco_teto: "high" },   // só etapa D
  oraculo_classificar: { padrao: "claude-haiku-5-5", teto: "claude-haiku-5-5", aceita_haiku: true },
}
PERMITIDOS = ["claude-haiku-5-5", "claude-sonnet-5-5"]
```
Regras de validação (sempre no servidor, antes de gastar): modelo fora de `PERMITIDOS` → 400 "modelo não permitido"; modelo acima do teto da função → 400; esforço acima de `esforco_teto` → 400; Haiku nunca recebe `effort`; Haiku só se `aceita_haiku`. A escolha do usuário só vale se for ≤ teto; o padrão (hoje) fica igual ao atual.

### (b) Onde guardar a escolha (SQL proposto, NÃO aplicado, só aditivo)
Tabela própria com RLS (settings é chave/valor sem validação e mistura interruptores):
```sql
create table if not exists public.model_choices (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  funcao text not null check (funcao ~ '^[a-z_]{2,40}$'),
  modelo text not null check (modelo in ('claude-haiku-5-5', 'claude-sonnet-5-5')),
  esforco text check (esforco in ('low', 'medium', 'high')),
  updated_at timestamptz not null default now(),
  primary key (user_id, funcao),
  check (modelo <> 'claude-haiku-5-5' or esforco is null)   -- Haiku não recebe esforço
);
alter table public.model_choices enable row level security;
create policy model_choices_select on public.model_choices for select to authenticated using (user_id = auth.uid());
create policy model_choices_insert on public.model_choices for insert to authenticated with check (user_id = auth.uid());
create policy model_choices_update on public.model_choices for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy model_choices_delete on public.model_choices for delete to authenticated using (user_id = auth.uid());
```
O banco só barra valores fora da lista; o TETO por função fica no servidor (a Edge lê a escolha com o JWT do usuário e aplica `min(escolha, teto)`; escolha acima do teto é ignorada com aviso, nunca executada). Sem escolha gravada = padrão atual.

### (c) Chave de cache
Hoje o hash usa o campo `MODEL`. Passar a usar `MODEL: modeloEfetivo`: para Sonnet a string é a mesma, então a chave é IDÊNTICA à atual e nada é pago de novo (já feito assim na `cenas` v5). Para Haiku a chave é outra (resultado novo). O esforço só entra na chave quando difere do padrão da função (`effort` incluído apenas se ≠ `esforco_padrao`), mantendo as chaves atuais intactas.

### (d) Edge a republicar (Fase 3)
- `ai`: 10 arquivos enviados em bloco (index, desmontar, documental, especialistas, fatos, formulas, laboratorio, longo, producao, visual) + o arquivo do mapa.
- `cenas`: 1 arquivo (+ mapa). `oraculo`: 1 arquivo (+ mapa). `imagem` e `video`: nada.

### (e) Tela "Modelo por função"
Lista simples em Sistema (rótulo "Modelo por função"): função, modelo atual, esforço, teto da função e a estimativa normal da Carteira. Começa só leitura; depois um seletor limitado ao teto. Nenhuma das palavras proibidas nas telas.

### (f) Comparar modelos como portão
Nenhuma função muda para Haiku sem o usuário ter visto o lado a lado da tela Comparar modelos daquela função. A tela (hoje só `cenas_detalhar`) ganha, uma função por vez, o modo de teste; o resultado do teste não grava nada na produção. O seletor da função só habilita Haiku depois de o usuário marcar aquela função como "decidida" depois da comparação.

### (g) Testes futuros
- Sem gasto: produção fictícia criada para o teste, interruptor correspondente conferido DESLIGADO antes (nunca produção real 8/10), chamadas devem ser recusadas pelo servidor ("modelo não permitido", "acima do teto", Haiku com esforço, escolha acima do teto); RLS de `model_choices` (outro usuário não lê nem grava); cache: hash do Sonnet idêntico ao atual (comparar os hashes calculados em teste local, sem chamar o modelo).
- Só o usuário testa (com gasto, pela Carteira): uma chamada real em Haiku por função antes de ela mudar; esforço alto da etapa D; qualquer geração paga.

### (h) Riscos e o que fica fora
- Risco: mapa duplicado entre Edge (cada Edge é um deploy separado) → mitigar com um único arquivo copiado no deploy e conferido por teste.
- Risco: `checador_fatos` em Haiku deixar afirmação de fora → só após teste e decisão do usuário.
- Risco: esforço alto na etapa D gera tokens de raciocínio (contam como saída) → estimativa com margem.
- Fica fora: imagem (OpenAI), vídeo (MiniMax), voz, Whisper, Tripo, Gemini, Antigravity; mudança de padrão de qualquer função; qualquer troca automática de modelo.

## 4. Fases futuras (só registradas na FILA)
- Fase 3: implementar mapa central, escolha por função e tela (depois da aprovação desta Fase 2 e do SQL). Nível 3.
- Fase 4: ligar o teto "alto" apenas ao gerador de animação por código (junto da etapa D).
