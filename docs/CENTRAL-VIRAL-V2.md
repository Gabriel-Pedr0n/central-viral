# Central Viral v2 — Especificação de melhorias

> Documento de referência para o Claude Code. Salvar em `docs/CENTRAL-VIRAL-V2.md`.
> Objetivo do produto: **monetizar no YouTube** (long form e Shorts), criando canais novos e clonagens bem remodeladas (formato original em PT-BR), produzindo **tudo dentro da Central Viral**. A única etapa fora do sistema é a postagem, que o usuário faz manualmente. Redes Sociais (Reels/TikTok) ficam para depois.

---

## 0. Regras que valem para todas as fases

1. **Uma fase por vez.** Para cada fase: mostrar o plano (telas, tabelas, rotas, custo estimado), esperar aprovação, implementar, testar, commit + push, atualizar o `CLAUDE.md`. Não começar a fase seguinte sem aprovação.
2. **Banco:** migrations só com acréscimos. Qualquer `DROP`, `DELETE` ou `ALTER` destrutivo precisa de aprovação explícita. Toda tabela nova tem `user_id` e RLS (o sistema é multiusuário-ready).
3. **Chaves:** nenhuma chave secreta no portal ou no Git. Chaves de API ficam em secrets da Edge Function ou no `.env` do motor. O portal só usa a chave publicável do Supabase.
4. **Custo:** nenhuma chamada paga sem passar pela Carteira (Fase 0): estimativa antes, confirmação acima do limite, registro depois.
5. **ElevenLabs continua desligado.** Narração via upload ou voz provisória (já implementado).
6. **Originalidade é requisito, não opção** (ver seção "Política de originalidade"). Todo recurso de "clonar" produz conteúdo **novo**: nunca reaproveita trechos de vídeo, áudio, imagens, roteiro traduzido literal, thumbnails ou personagens protegidos de terceiros.
7. **Trabalho longo vira job.** Geração de vídeo, render 3D e montagem rodam como jobs (tabela `jobs`: tipo, status, progresso, custo, erro), com o portal mostrando o progresso e permitindo retomar depois de fechar a página.
8. Português em toda a interface. Prompts para modelos de imagem e vídeo em inglês, com rótulo em português.
10. **Foco principal: vídeo longo 16:9** (long form, 8 a 15 min, 1920×1080). Shorts são secundários. Bíblia Visual, prompts e thumbs nascem em 16:9 (1920×1080 e 1280×720); 9:16 é opção extra. Vídeos longos têm 50 a 75 cenas: permitir reaproveitar uma imagem em várias cenas (enquadramento/zoom diferentes), misturar upload manual e banco livre por cena e mostrar quantas imagens únicas faltam, com o trabalho salvo para continuar em outro dia. Entre a Fase 3 e a Fase 4 entra a etapa do vídeo longo (roteiro em capítulos, montagem 1920×1080, capítulos na descrição, ganchos de retenção entre capítulos).
9. **Foco: YouTube.** Todo o sistema atual e tudo desta especificação fica na área **YouTube**. A área **Redes Sociais** existe só como aba "Em construção" (ver Navegação). Nenhuma ferramenta de Instagram/TikTok é construída agora.

### Navegação nova (primeira coisa da Fase 0)

- Menu lateral dividido em duas áreas principais, com troca no topo do menu:
  - **YouTube** (padrão): Início, Niche Finder, Recentes bombando, Vídeos Virais, Caçar Tema, Dobra de Nicho, Calculadora de Nicho, Canais Derrubados, Laboratório de Clonagem, Fórmulas, Desmontar Vídeo, Produção, Estúdio Visual, Estúdio de Vídeo, Banco de Imagens, Efeitos Sonoros, Publicar, Fila de postagem, Meus Canais, Ideias Salvas, Mural de Resultados, Painel de Especialistas.
  - **Redes Sociais** — selo "Em construção": uma página única explicando que a área virá depois (Reels, TikTok, cortes e legendas), sem nenhuma funcionalidade. Nada de tabelas ou rotas novas para ela agora.
- Configurações e Carteira ficam fora das duas áreas (rodapé do menu), porque valem para tudo.
- A troca de área não pode quebrar links existentes (`#/producao?id=3` etc. continuam funcionando).

### Quem faz cada análise (transparência obrigatória na interface)

Toda nota, bloqueio ou recomendação mostra **quem calculou**:

| Tipo | Quem faz | Exemplos |
|---|---|---|
| **Código (determinístico)** | o próprio sistema, sem IA, sem custo, sempre igual | % de semelhança de texto entre roteiro e transcrição (n-gramas/shingles + similaridade de cosseno), comparação de frames por hash perceptual, origem da narração, créditos e licenças preenchidos, contagem de caracteres, métricas do YouTube |
| **IA — Painel de Especialistas** | Claude, pela Edge Function `ai`, com instruções de cada especialista | avaliação de gancho, retenção, título, thumbnail, risco de política, variação entre vídeos |
| **Você** | aprovação final | aceitar, editar ou ignorar cada recomendação |

- A interface deixa claro que o Painel é **IA com papéis de especialista**, não pessoas, e que nenhuma nota garante aprovação do YouTube: é uma revisão preventiva baseada nas políticas públicas.
- Cada análise de IA mostra o custo e fica em cache (mesma entrada = mesmo resultado, sem cobrar de novo).

### Painel de Especialistas (IA) — monetização e viralização no YouTube

Um conjunto de "especialistas" de IA, cada um com instruções próprias, critérios objetivos e saída padronizada (nota 0–100, pontos fortes, problemas, correções sugeridas em texto pronto para aplicar). Aparecem como cartões na Produção, no Laboratório e no Pacote de Publicação, e podem ser chamados um a um ou todos juntos ("Revisão completa", com custo estimado antes).

1. **Estrategista de Monetização (YPP)** — confere as políticas do Programa de Parcerias: conteúdo reutilizado, conteúdo inautêntico/repetitivo, adequação para anunciantes (palavras e temas que limitam anúncios), divulgação de conteúdo sintético, direitos autorais de música e imagem. Diz o que pode derrubar a monetização e como corrigir.
2. **Especialista em Gancho e Retenção** — avalia os primeiros 5, 15 e 30 segundos, loops abertos, ritmo de cortes, pontos prováveis de abandono e "recompensas" ao longo do vídeo. Sugere reescrita de trechos.
3. **Roteirista Viral** — estrutura narrativa, clareza, emoção, frases fracas, repetição, CTA. Compara com a Ficha DNA da referência sem copiar.
4. **Especialista em Título e Thumbnail (CTR)** — gera e ranqueia títulos, avalia as 3 thumbnails (legibilidade no celular, contraste, curiosidade, coerência com o título), aponta clickbait que gera abandono.
5. **Especialista em SEO e Descoberta** — palavras-chave, descrição, capítulos, tags, hashtags e idioma; sugere termos com base no Niche Finder.
6. **Estrategista de Canal e Nicho** — posicionamento, frequência, séries, variação entre vídeos do canal (evitar "cara de modelo"), RPM estimado do nicho, próximos vídeos.
8. **Checador de Fatos (curiosidades)** — *pendência anotada em 16/12/2026 para a Fase 5*: em vídeos de curiosidade (sem fontes como o Modo Documental), marca no roteiro cada afirmação factual que precisa de fonte (números, datas, nomes técnicos, "estudos mostram"), diz o grau de risco e sugere onde conferir (ex.: Embrapa, órgãos oficiais). O roteiro só vai para o pacote com as afirmações marcadas resolvidas (fonte anexada, reescrita ou removida).
9. **Risco de monetização no Plano de canal** — *pendência anotada em 16/12/2026 para a Fase 5*: o Plano de canal PT-BR traz, para cada nicho sugerido, uma nota de "risco de monetização" (conteúdo reutilizado e Content ID, com o motivo) e dá preferência a nichos com material 100% próprio (sem trechos de trailers, filmes, jogos ou músicas de terceiros).
10. ~~**Biblioteca de Conhecimento**~~ — **REMOVIDA da Central Viral em 21/12/2026 (decisão do usuário); não reimplementar.** Texto original: *anotada em 16/12/2026 para a Fase 5*: o usuário envia livros/ebooks (PDF/EPUB) comprados ou gratuitos sobre retenção, viralização e monetização no YouTube, e suas próprias anotações. O motor lê o arquivo localmente e a IA extrai UMA vez o conhecimento aplicável — princípios, táticas e checklists práticos, reescritos com palavras próprias e organizados por tema (gancho, retenção, roteiro, título, thumbnail, SEO, nicho, monetização, consistência do canal), sem citações nem trechos. O texto original fica só no motor local (fora do Git e do Supabase); no banco ficam só os princípios, com uma etiqueta interna do livro de origem (não aparece nas análises) para poder desligar um livro inteiro. O usuário revisa e aprova os princípios antes de entrarem em uso. Os especialistas aplicam só os princípios relevantes a cada análise, sem citar fonte. Peso na decisão: métricas reais dos vídeos do usuário > políticas oficiais do YouTube > princípios da biblioteca. Custo da extração mostrado antes, na Carteira.
7. **Revisor de Originalidade** — junta os resultados do código (semelhança, frames, origem da narração, créditos) com uma leitura da IA e emite o **Selo de Originalidade**.

Regras do Painel:
- Instruções de cada especialista guardadas em arquivo versionado (`supabase/functions/ai/especialistas/*.ts`) e editáveis.
- Cada especialista cita o critério usado ("política de conteúdo reutilizado", "retenção nos primeiros 30 s") e nunca inventa número de desempenho: métricas reais só vêm do YouTube (Mural de Resultados).
- Quando houver vídeos já postados, os especialistas recebem as métricas reais do canal para calibrar as recomendações.

### Política de originalidade (base do selo da Fase 5)

O YouTube remove a monetização do canal inteiro quando o conteúdo é **reutilizado** (conteúdo de terceiros com mudanças mínimas, mesmo com permissão) ou **inautêntico** (produzido em massa, com modelo fixo e pouca variação entre vídeos). Por isso:

- "Clonar" = extrair o **formato** (ideia, estrutura, ritmo, estética, técnica) e produzir uma versão **original em PT-BR**: roteiro novo escrito com palavras próprias e adaptado ao público brasileiro, visual gerado ou feito por nós, narração própria.
- Tradução ou dublagem de um vídeo de terceiros **não** é um modo do sistema.
- Frames e transcrições de vídeos de referência ficam só no motor local, para análise. Nunca entram na montagem final.
- Não reproduzir personagens, marcas, logotipos ou designs protegidos. A IA descreve o **estilo** (ex.: "3D estilizado, cores saturadas, contorno suave"), não a cópia.
- Variação obrigatória entre vídeos do mesmo canal (o sistema alerta quando dois vídeos ficam parecidos demais).

---

## FASE 0 — Carteira de custos e chaves

Antes de qualquer API paga nova.

- Tela **Configurações → Carteira**: um cartão por provedor (Anthropic, Google Gemini/Omni, OpenAI, ElevenLabs desligado), com: chave configurada (sim/não, sem mostrar a chave), gasto do mês, teto mensal editável, teto por chamada e preço unitário usado na estimativa.
- Tetos padrão: Anthropic US$ 3/mês (já existe), Vídeo IA US$ 10/mês, Imagem IA US$ 5/mês. Teto por geração de vídeo: US$ 2.
- **Antes de cada chamada paga:** mostrar a estimativa ("Gerar 3 clipes de 8 s ≈ US$ 1,68") e pedir confirmação. Se passar do teto, bloquear com explicação.
- **Depois:** registrar o custo real em `ai_usage` (estender para `provider`, `model`, `unit`, `quantity`, `cost_usd`, `production_id`).
- Painel com gasto por produção ("este vídeo custou US$ X") e por canal.
- Os preços de cada modelo ficam numa tabela editável (`api_prices`), porque mudam com frequência. Na implementação, conferir os preços atuais nas páginas oficiais de preço do Google e da OpenAI e preencher.

---

## FASE 1 — Niche Finder: idade do canal, Recentes bombando, idiomas e botão Clonar

### 1.1 Filtro "Tempo desde a criação do canal"
- Usar a data de criação do canal do YouTube (`snippet.publishedAt` do canal), não a data de entrada na lista.
- Opções: **1 mês ou menos, até 3 meses, até 6 meses, até 1 ano, até 3 anos, até 5 anos, mais de 5 anos, Todos**.
- Mostrar em cada card: "Canal criado há X dias/meses/anos".
- Disponível no Niche Finder, em Vídeos Virais e em Recentes bombando.

### 1.2 Seção "Recentes bombando"
- Implementar o plano já apresentado, com as respostas: **migration 0014b/0015 só com acréscimos: sim; 6 buscas a mais por coleta (~1.300–1.700 unidades/dia): sim, respeitando o teto de 8.000; aviso de reaproveitamento (canal novo com vídeos muito antigos): sim, como aviso, sem excluir.**
- Critério: canal com até 90 dias, pelo menos 3 vídeos, views/dia = views totais ÷ dias desde a criação (mostrar também o crescimento real quando houver snapshots). Faixa padrão: mínimo 1.000 views/dia; mínimo e máximo ajustáveis de 0 a 500 mil.
- Selo "Recente" também no Niche Finder normal.

### 1.3 Idiomas novos
- Buscas de descoberta em alemão, francês, italiano e japonês (3 a 5 termos por idioma nos nichos: história, desenvolvimento pessoal, documentário, curiosidades, crime real, finanças), com `relevanceLanguage` e `regionCode`.
- Traduzir rótulos que aparecem como código (AM, NE…) e mostrar idiomas sem canais como "0 canais" desabilitados.
- Distribuir a cota entre as duas coletas diárias e mostrar o custo em unidades.

### 1.4 Botões de clonagem nos cards
- Card de canal: **"Clonar canal"** (abre o Laboratório, Fase 2.2).
- Card/linha de vídeo: **"Clonar vídeo"** (abre o Laboratório, Fase 2.1).
- Também em Vídeos Virais, Favoritos e Desmontar Vídeo.

---

## FASE 2 — Laboratório de Clonagem (DNA do vídeo e do canal)

Aproveita o módulo Desmontar Vídeo existente e o amplia.

### 2.1 Clonar vídeo → "Ficha DNA"
O motor baixa o vídeo de referência só para análise local (yt-dlp), extrai a transcrição (legendas ou faster-whisper), 1 quadro a cada 2–3 s e os pontos de corte de cena (ffmpeg scene detect). A IA (Claude, com visão) analisa e gera a **Ficha DNA**, editável, com estas seções:

| Seção | O que registra |
|---|---|
| Ideia e ângulo | tema, promessa, por que viraliza, emoção principal |
| Estrutura | gancho (0–5 s), desenvolvimento, viradas, pagamento, CTA, com tempos |
| Ritmo | duração média de cena, cortes por minuto, velocidade da narração (palavras/min) |
| Roteiro | estilo de narração, pessoa (1ª/2ª/3ª), frases-padrão, "loops abertos" |
| Estética | estilo visual (3D, 2D, foto, stock, colagem), paleta, contraste, granulação |
| Modelos 3D e objetos | como os objetos são construídos (low poly, estilizado, realista), materiais, iluminação, escala, câmera |
| Personagens | design (proporção, cores, roupa, expressões), sem copiar personagem protegido |
| Ambiente e atmosfera | cenários, hora do dia, clima, névoa, profundidade |
| Tipografia | tipo de fonte, peso, cor, contorno, animação de texto, posição das legendas |
| Efeitos visuais | transições, zoom, shake, partículas, overlays, glitch |
| Áudio | tipo de trilha (descrição, sem identificar faixa protegida), efeitos sonoros e quando entram, volume relativo voz × música |
| Thumbnail | composição, texto, cores, expressão, elementos |
| Título | fórmula do título e palavras de gatilho |

Depois da Ficha DNA, botão **"Criar versão original PT-BR"**:
- A IA propõe 5 ideias novas no mesmo formato, adaptadas ao público brasileiro (exemplos, moedas, referências culturais locais).
- Escolhida a ideia, cria uma Produção nova com: fórmula preenchida pela Ficha DNA, roteiro original, **Bíblia Visual** derivada da estética (Fase 3) e prompts de cena.
- **Medidor de originalidade**: compara o roteiro novo com a transcrição da referência (similaridade de texto) e bloqueia acima de um limite configurável (padrão 30%), sugerindo reescrita.

### 2.2 Clonar canal → "Plano de canal PT-BR"
- Lê os vídeos mais vistos e os mais recentes do canal (cota mínima: `playlistItems` + `videos.list`) e gera: posicionamento, público, formatos recorrentes, frequência, duração, títulos-padrão, estilo de thumbnail, e a Ficha DNA resumida dos 3 vídeos mais fortes.
- Saída: proposta de canal brasileiro **original** (3 opções de nome, descrição do canal, nicho e ângulo de diferenciação), Bíblia Visual do canal, 20 ideias de vídeo e um calendário inicial de 4 semanas.
- Salva como canal em "Meus Canais" (status "planejado"), com a referência guardada como inspiração.
- Se o canal de origem for estrangeiro, a análise considera o idioma original e entrega tudo em PT-BR, sinalizando onde o mercado brasileiro tem menos concorrência (cruzando com o Niche Finder).

---

## FASE 3 — Estúdio Visual (imagens)

### 3.1 Bíblia Visual (por canal e por produção)
- Estilo fixo (técnica, paleta, luz, lente, textura, proporção), personagens com nome-código e descrição fixa, locais recorrentes, tipografia, regras negativas (sem texto/logotipo/marca d'água na imagem).
- Imagens de referência aprovadas (personagem de frente/perfil, cenário principal) guardadas no bucket e reutilizadas como referência em todas as gerações.

### 3.2 Provedores de imagem (selecionável por cena)
1. **OpenAI (GPT Image, versão atual da API)** — principal para imagens novas e edições com referência. Qualidade baixa para rascunho, média/alta para o final.
2. **Upload manual** (Gemini Plus/Nano Banana, ChatGPT, qualquer ferramenta), com o fluxo já existente de prompts prontos e upload em lote.
3. **Bancos livres** (Pixabay, Wikimedia, Openverse) com crédito automático.
4. **Gemini API (Nano Banana)** como alternativa opcional, desligada por padrão.

### 3.3 Coerência entre cenas
- A IA gera todos os prompts de uma vez, com a Bíblia Visual e a lista completa de cenas.
- Cada prompt: estilo (linha fixa), sujeito/personagem, ação, cenário e luz, câmera/enquadramento, linha de continuidade com a cena anterior, regras negativas.
- Validação antes de gerar: alerta se a descrição de personagem/local divergir da Bíblia ou se faltar continuidade.
- Botão "Gerar todas" (com estimativa de custo), "Regerar esta" e "Editar com instrução" (ex.: "mais escuro, personagem de costas") usando a imagem atual como referência.
- Thumbnails: 3 variações por vídeo, no tamanho do YouTube (1280×720) e versão vertical para Shorts/Reels, com o texto aplicado pelo motor (não pela IA de imagem) para ficar nítido.

---

## FASE 4 — Estúdio de Vídeo (IA e 3D)

### 4.1 Vídeo por IA — Gemini Omni (API do Gemini)
- O Google Flow é um aplicativo sem API pública. O acesso programático é pela **API do Gemini com o modelo Gemini Omni Flash (versão atual, 1.2 no momento)**. O Veo 3.1 saiu da API do Gemini e ficou só na plataforma corporativa do Google Cloud, então não usar Veo.
- Modos: texto→vídeo, imagem→vídeo (primeiro quadro = imagem da cena, garante coerência) e referência→vídeo (personagem/estilo da Bíblia Visual).
- Padrão: **imagem→vídeo a 720p**, sem áudio gerado (a narração é nossa), duração da cena até o limite do modelo.
- Uso econômico: vídeo IA só nas cenas marcadas como "chave" (gancho, clímax). As demais cenas usam imagem com movimento (zoom/pan/parallax feitos pelo motor, sem custo).
- Geração como job assíncrono com status, prévia, aceitar/regerar e custo registrado.

### 4.2 Estúdio 3D por código (custo zero)
- Para canais 3D (Billy Constrói, arrancadão, batalhas, curiosidades 3D): a IA escreve a cena em **Three.js** (render no navegador headless do motor) ou **Blender via script Python** (se instalado), a partir da Ficha DNA e da Bíblia Visual.
- Cenas como código versionado: objetos, materiais, luz, câmera, animação por keyframes. Render local em MP4 1080×1920 ou 1920×1080.
- Biblioteca de objetos/personagens reutilizáveis (cada um com parâmetros: cores, proporção, acessórios), para manter o mesmo personagem entre vídeos.
- Fluxo: Ficha da cena → IA gera o código → prévia rápida em baixa resolução → ajuste por instrução ("câmera mais baixa", "luz de pôr do sol") → render final.

### 4.3 Efeitos e áudio
- Biblioteca de efeitos visuais do motor: transições, shake, flash, partículas, zoom de impacto, texto animado, com presets por canal.
- Biblioteca de efeitos sonoros e músicas **com licença registrada** (arquivo, origem, licença, exige crédito?), para uso comercial. Sugestão automática de SFX por cena, a partir da Ficha DNA.

---

## FASE 5 — Pacote de Publicação, Selo de Originalidade e Fila de Postagem

### 5.1 Pacote gerado junto com o vídeo
Assim que a montagem termina, a produção mostra um painel **"Pronto para postar"** com botões "Copiar" em cada campo:

- **YouTube (long form):** 3 títulos (até 100 caracteres, mostrar contagem; recomendar o mais forte), descrição com resumo, capítulos com tempos, fontes/créditos (quando houver), CTA e hashtags (3 a 5), tags, sugestão de categoria e idioma, texto do comentário fixado.
- **YouTube Shorts:** título curto, descrição curta com hashtags.
- Legendas de Reels e TikTok **não** entram agora: ficam planejadas para a área Redes Sociais (em construção).
- Revisão do Painel de Especialistas (títulos, thumbnail, SEO, monetização) disponível no próprio pacote.
- Lembrete de **divulgação de conteúdo sintético/alterado** quando houver cenas realistas geradas por IA (checkbox "marcar no YouTube Studio").
- Arquivos para baixar: vídeo final, versão 9:16 (corte automático do longo, quando aplicável), 3 thumbnails, legendas `.srt` e um `.zip` com tudo.

### 5.2 Selo de Originalidade (checagem antes de liberar o pacote)
Feito pelo **Revisor de Originalidade**: a parte mensurável é calculada por código e a leitura de contexto é da IA. A tela mostra a origem de cada item. Checklist com nota de 0 a 100 e motivos:
- roteiro original (similaridade com a referência abaixo do limite);
- visual próprio (nenhum frame da referência na montagem);
- narração própria (upload ou voz definida, não provisória);
- variação no canal (comparação com os últimos vídeos do mesmo canal: estrutura, abertura, thumbnail, título);
- créditos e licenças completos;
- fatos com fonte (modo documental).
Abaixo da nota mínima (padrão 70), o pacote mostra o que corrigir.

### 5.3 Fila de postagem
- Tela "Fila": vídeos prontos, com plataforma, horário sugerido (a partir do histórico do canal, quando houver) e status "pronto / postado".
- Ao marcar "postado", o usuário cola a URL do post; o sistema passa a acompanhar views/inscritos daquele vídeo (YouTube via API pública) e alimenta o Mural de Resultados.

---

## FASE 6 — Ajustes finais e documentação
- Atualizar o `CLAUDE.md` com a arquitetura nova (provedores, Carteira, jobs, Laboratório, Estúdios, Selo).
- Rodar os advisors de segurança do Supabase.
- Guia curto no portal ("Como produzir um vídeo do zero"), com o fluxo: Niche Finder → Clonar → Ficha DNA → Produção → Visual → Vídeo → Narração → Montagem → Pacote → Fila.
