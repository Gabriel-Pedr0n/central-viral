-- Fase 5: Fórmulas.
-- Único comando destrutivo: troca da REGRA ai_results_feature_check (aprovada em 29/11/2026). Nenhuma linha é apagada.

alter table public.ai_results drop constraint if exists ai_results_feature_check;
alter table public.ai_results add constraint ai_results_feature_check
  check (feature in ('cacar_tema', 'dobra_nicho', 'desmontar_roteiro', 'desmontar_thumbs', 'desmontar_titulos',
                     'formula_adaptar', 'formula_criar', 'formula_de_desmonte'));

create table if not exists public.formulas (
  id                 bigint generated always as identity primary key,
  user_id            uuid references auth.users (id) on delete cascade,   -- null = fórmula do sistema
  name               text not null check (length(name) between 2 and 120),
  kind               text not null check (kind in ('longo', 'shorts')),
  target_duration_s  integer check (target_duration_s between 5 and 14400),
  duration_label     text check (length(duration_label) <= 40),
  effort_level       text not null check (effort_level in ('baixo', 'medio', 'alto')),
  description        text not null check (length(description) <= 2000),
  recipe             jsonb not null,
  origin             text not null default 'criada_texto'
                     check (origin in ('seed', 'adaptada', 'criada_texto', 'desmonte')),
  parent_formula_id  bigint references public.formulas (id) on delete set null,
  breakdown_id       bigint references public.breakdowns (id) on delete set null,
  niche              text check (length(niche) <= 200),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  constraint formulas_seed_sem_dono check ((origin = 'seed') = (user_id is null))
);
comment on table public.formulas is 'Receitas de canal. user_id null = fórmula do sistema (somente leitura). recipe = estrutura, voz, visual, thumb, título, CTAs.';
create index if not exists formulas_user_idx on public.formulas (user_id, created_at desc);
create index if not exists formulas_parent_idx on public.formulas (parent_formula_id);
create index if not exists formulas_breakdown_idx on public.formulas (breakdown_id);

create trigger trg_formulas_updated_at
  before update on public.formulas
  for each row execute function public.set_updated_at();

alter table public.formulas enable row level security;
create policy "formulas: sistema ou dono lê" on public.formulas
  for select to authenticated using (user_id is null or user_id = (select auth.uid()));
create policy "formulas: dono cria" on public.formulas
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "formulas: dono edita" on public.formulas
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "formulas: dono apaga" on public.formulas
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.formulas from anon, authenticated;
grant select, insert, update, delete on public.formulas to authenticated;

-- ============ 6 fórmulas iniciais ============
insert into public.formulas (user_id, name, kind, target_duration_s, duration_label, effort_level, description, recipe, origin)
select null, f.name, f.kind, f.dur, f.label, f.effort, f.descr, f.recipe::jsonb, 'seed'
from (values
('Formato Lista', 'longo', 600, '8–12 min', 'baixo',
 'Top 10/Top 7 numerado com contagem regressiva: cada item é um mini-vídeo de 45–70s. Fácil de produzir em série com imagens de banco/IA e narração.',
 '{"estrutura_roteiro":[{"bloco":"Gancho","tempo":"0:00–0:20","objetivo":"Mostrar o item nº1 de relance sem revelar; prometer que o último é o mais chocante"},{"bloco":"Itens 10→4","tempo":"0:20–6:00","objetivo":"Cada item: fato surpreendente em 1 frase, contexto, detalhe que ninguém conhece; micro-gancho para o próximo"},{"bloco":"Virada no meio","tempo":"~5:00","objetivo":"Item que contradiz a expectativa para reter a metade do vídeo"},{"bloco":"Itens 3→1","tempo":"6:00–10:00","objetivo":"Subir intensidade; nº1 paga a promessa do gancho"},{"bloco":"Fechamento","tempo":"últimos 30s","objetivo":"Pergunta para comentários e ponte para outra lista"}],"tom_voz":{"narrador":"curioso e confiante, ritmo rápido","pessoa":"segunda pessoa (você)","palavras_por_minuto":"160–175"},"estilo_visual":{"base":"imagens/IA em tela cheia com zoom lento","cortes":"a cada 3–5s","texto_na_tela":"número grande do item no canto","musica":"tensa, baixa sob a voz"},"regras_thumb":["1 imagem do item nº1 em close","número grande (ex.: 10) ou seta vermelha","no máximo 3 palavras","alto contraste (amarelo/vermelho sobre escuro)"],"regras_titulo":["Número + superlativo: ''10 [coisas] Mais [adjetivo] da História''","prometer o nº1 como o mais extremo","até 60 caracteres"],"cta_explicito":"No meio (após o item 5): ''se inscreva, a parte 2 já está gravada''","cta_oculto":"Terminar com ''qual faltou na lista?'' para puxar comentários e gerar a parte 2"}'),
('Webdoc', 'longo', 1200, '15–25 min', 'medio',
 'Minidocumentário narrado sobre um caso/mistério/personagem, com arco de investigação, imagens de arquivo e reconstruções. Maior retenção e RPM.',
 '{"estrutura_roteiro":[{"bloco":"Cold open","tempo":"0:00–0:45","objetivo":"Cena mais intensa do caso, em presente, sem contexto"},{"bloco":"Título + promessa","tempo":"0:45–1:30","objetivo":"Dizer a pergunta central que o vídeo vai responder"},{"bloco":"Contexto","tempo":"1:30–5:00","objetivo":"Quem, onde, quando; plantar detalhes que voltam depois"},{"bloco":"Escalada em capítulos","tempo":"5:00–18:00","objetivo":"3–5 capítulos, cada um fecha com uma pergunta aberta"},{"bloco":"Revelação","tempo":"18:00–22:00","objetivo":"Responder a pergunta central; amarrar os detalhes plantados"},{"bloco":"Epílogo","tempo":"final","objetivo":"Onde estão hoje / o que ficou sem resposta"}],"tom_voz":{"narrador":"sério, cadenciado, pausas antes das revelações","pessoa":"terceira pessoa, narrativa","palavras_por_minuto":"140–155"},"estilo_visual":{"base":"fotos de arquivo, recortes de jornal, mapas e reconstruções por IA","cortes":"a cada 5–8s","texto_na_tela":"datas e locais como letreiros","musica":"ambiente de suspense, sobe nos fins de capítulo"},"regras_thumb":["um rosto ou objeto-chave com expressão/estado intrigante","fundo escuro e dessaturado com 1 cor de destaque","texto curto que abre uma lacuna (''ele sabia'')"],"regras_titulo":["Mistério + promessa de resposta: ''O Caso de X: o que realmente aconteceu''","evitar spoiler","incluir nome próprio buscável"],"cta_explicito":"Após o primeiro capítulo: pedir inscrição para ''os próximos casos''","cta_oculto":"Deixar uma pergunta em aberto no epílogo e citar o próximo caso da série"}'),
('Documentário de Mapa', 'longo', 720, '10–15 min', 'medio',
 'História ou geopolítica contada com mapas animados: fronteiras mudando, rotas, setas e linhas do tempo. Ótimo para ''por que X existe/onde fica''.',
 '{"estrutura_roteiro":[{"bloco":"Pergunta-gancho","tempo":"0:00–0:15","objetivo":"Pergunta geográfica estranha (''por que esta fronteira é reta?'') com o mapa já na tela"},{"bloco":"Mapa de hoje","tempo":"0:15–1:30","objetivo":"Situar o espectador e mostrar a anomalia"},{"bloco":"Volta no tempo","tempo":"1:30–9:00","objetivo":"Eras em sequência; cada mudança de mapa responde uma parte e abre outra"},{"bloco":"Resposta","tempo":"9:00–12:00","objetivo":"Fechar a pergunta inicial com o mapa final"},{"bloco":"E hoje?","tempo":"final","objetivo":"Consequência atual e pergunta para comentários"}],"tom_voz":{"narrador":"didático e animado, frases curtas","pessoa":"segunda pessoa","palavras_por_minuto":"150–165"},"estilo_visual":{"base":"mapa estilizado 2D com zoom e pan","cortes":"poucos cortes; movimento contínuo de câmera no mapa","texto_na_tela":"anos e nomes de regiões","musica":"épica leve"},"regras_thumb":["mapa com a região destacada em cor forte","seta ou círculo vermelho","pergunta curta (''por quê?'')"],"regras_titulo":["''Por que [lugar] [anomalia]?''","ou ''Como [país] conquistou [região] em [N] anos''","nome do lugar no começo"],"cta_explicito":"No final: ''inscreva-se para o próximo mapa''","cta_oculto":"Terminar mostrando no mapa o lugar do próximo vídeo"}'),
('Animação 2D', 'longo', 540, '7–12 min', 'alto',
 'Explicação ou história com personagens 2D simples (stickman/flat), cenários e expressões exageradas. Alto trabalho de produção, forte retenção e fidelização.',
 '{"estrutura_roteiro":[{"bloco":"Situação absurda","tempo":"0:00–0:10","objetivo":"Personagem em apuros/curiosidade visual imediata"},{"bloco":"Premissa","tempo":"0:10–1:00","objetivo":"''E se...'' ou ''o que acontece quando...'' explicado em 1 frase"},{"bloco":"Etapas","tempo":"1:00–7:00","objetivo":"Escalada em 4–6 etapas, cada uma com uma piada visual e um fato"},{"bloco":"Clímax","tempo":"7:00–9:00","objetivo":"Consequência máxima da premissa"},{"bloco":"Volta à realidade","tempo":"final","objetivo":"Fato real que amarra a história"}],"tom_voz":{"narrador":"bem-humorado e próximo","pessoa":"segunda pessoa (você é o personagem)","palavras_por_minuto":"155–170"},"estilo_visual":{"base":"flat 2D, paleta limitada, personagem recorrente","cortes":"a cada 2–4s ou animação contínua","texto_na_tela":"onomatopeias e números grandes","musica":"leve, com efeitos sonoros em cada ação"},"regras_thumb":["personagem com expressão exagerada","1 elemento absurdo enorme","fundo de cor chapada","até 3 palavras"],"regras_titulo":["''E se você [situação extrema]?''","ou ''O que acontece se [premissa]''","segunda pessoa"],"cta_explicito":"Personagem aponta para o botão de inscrição no meio","cta_oculto":"Final com o personagem entrando na próxima situação (gancho de série)"}'),
('Animação 3D', 'longo', 480, '6–10 min', 'alto',
 'Reconstrução 3D de lugares, máquinas, corpos ou eventos históricos, com câmera cinematográfica. Produção cara, mas visual muito clicável e pouco copiável.',
 '{"estrutura_roteiro":[{"bloco":"Plano impossível","tempo":"0:00–0:10","objetivo":"Câmera mostrando algo que não se vê na vida real (por dentro, de cima, em escala)"},{"bloco":"Escala","tempo":"0:10–1:00","objetivo":"Comparar com algo conhecido para dar dimensão"},{"bloco":"Percurso","tempo":"1:00–6:00","objetivo":"Câmera percorre o objeto/evento em ordem; cada parte com um fato"},{"bloco":"Momento-chave","tempo":"6:00–8:00","objetivo":"Reconstrução do instante mais dramático"},{"bloco":"Fechamento","tempo":"final","objetivo":"Plano aberto final + fato que fica na cabeça"}],"tom_voz":{"narrador":"calmo e maravilhado","pessoa":"segunda pessoa","palavras_por_minuto":"140–150"},"estilo_visual":{"base":"render 3D realista ou estilizado, luz cinematográfica","cortes":"planos longos de 6–10s com movimento de câmera","texto_na_tela":"medidas e datas discretas","musica":"orquestral/ambiente"},"regras_thumb":["render com corte/seção mostrando o interior","escala humana visível","luz dramática","sem texto ou 1–2 palavras"],"regras_titulo":["''Como era [lugar] por dentro''","ou ''[Evento] reconstruído em 3D''","prometer ver o invisível"],"cta_explicito":"Final: pedir sugestão do próximo lugar para reconstruir","cta_oculto":"Mostrar 2s do próximo render no fim"}'),
('Canal de Música', 'shorts', 60, '30–60 s (ou longos de 1–3 h)', 'baixo',
 'Música/ambiente para estudar, dormir ou focar, com visual em loop; ou Shorts de trechos com tema visual forte. Baixíssimo trabalho por vídeo; depende de volume e consistência.',
 '{"estrutura_roteiro":[{"bloco":"Primeiro quadro","tempo":"0:00–0:02","objetivo":"Imagem que define o ''clima'' imediatamente"},{"bloco":"Loop","tempo":"0:02–fim","objetivo":"Faixa contínua sem quebra; no Short, o fim emenda no começo"},{"bloco":"Texto opcional","tempo":"0:00–0:05","objetivo":"Frase de situação (''3 da manhã, chovendo'')"}],"tom_voz":{"narrador":"sem narração","pessoa":"—","palavras_por_minuto":"0"},"estilo_visual":{"base":"cena única em loop (lo-fi, chuva, castelo, espaço)","cortes":"nenhum ou mínimo","texto_na_tela":"no máximo 1 frase de clima","musica":"o próprio produto: faixa autoral ou com licença"},"regras_thumb":["cena acolhedora com 1 ponto de luz","paleta única coerente com a série","sem texto ou o ''uso'' (estudar, dormir)"],"regras_titulo":["Uso + clima + duração: ''Música para estudar 🌧️ 3 horas''","série com nome fixo","emoji de clima"],"cta_explicito":"Na descrição: ''salve na sua playlist''","cta_oculto":"Série numerada (vol. 1, 2, 3) para puxar o próximo"}')
) as f(name, kind, dur, label, effort, descr, recipe)
where not exists (select 1 from public.formulas where origin = 'seed');
