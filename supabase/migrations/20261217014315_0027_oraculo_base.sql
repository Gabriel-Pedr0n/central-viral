-- Oráculo O1 (parte 1): temas canônicos, classificação dos vídeos, notas, oportunidades e previsões. Só aditiva.
-- Tudo por usuário (RLS). Os vídeos/outliers coletados são públicos; a classificação e as notas são de cada usuário.

create table if not exists public.topics (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  slug        text not null check (slug ~ '^[a-z0-9_]{2,60}$'),
  name_pt     text not null check (length(name_pt) between 2 and 120),
  parent      text not null check (parent in ('curiosidades', 'historia', 'animacao_3d', 'documentario', 'mapas', 'desenvolvimento_pessoal')),
  description text check (description is null or length(description) <= 500),
  keywords    jsonb not null default '{}',     -- {"en": [...], "es": [...], "pt": [...], ...} reforço por código
  risk_flags  jsonb not null default '[]',     -- riscos típicos do tema (ex.: pessoa_real_viva, anunciantes)
  status      text not null default 'proposto' check (status in ('proposto', 'aprovado', 'arquivado')),
  created_at  timestamptz not null default now(),
  unique (user_id, slug)
);

create table if not exists public.video_topics (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  video_id    text not null,
  topic_id    bigint references public.topics (id) on delete set null,   -- null = nenhum tema serve
  source      text not null check (source in ('codigo', 'ia', 'manual')),
  confidence  numeric(4, 3) check (confidence is null or confidence between 0 and 1),
  real_person boolean,                         -- pessoa real viva no centro do vídeo (IA + palavras-chave)
  model       text,
  created_at  timestamptz not null default now(),
  primary key (user_id, video_id)              -- nunca reclassificar o que já foi classificado
);
create index if not exists video_topics_topic_idx on public.video_topics (user_id, topic_id);

create table if not exists public.oracle_scores (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  topic_id     bigint not null references public.topics (id) on delete cascade,
  computed_at  timestamptz not null default now(),
  score        numeric(5, 1),                  -- null = dado insuficiente
  confidence   text check (confidence in ('alta', 'media', 'baixa', 'insuficiente')),
  sample       jsonb not null default '{}',    -- outliers, canais novos, vídeos PT
  items        jsonb not null default '{}',    -- a..g com valor bruto, nota 0-100 e peso
  weights      jsonb not null default '{}',
  scenarios    jsonb,                          -- conservador/medio/otimista (estimativa)
  langs        jsonb
);
create index if not exists oracle_scores_topic_idx on public.oracle_scores (user_id, topic_id, computed_at desc);

create table if not exists public.oracle_opportunities (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  topic_id    bigint not null references public.topics (id) on delete cascade,
  status      text not null default 'nova' check (status in ('nova', 'acompanhando', 'descartada', 'laboratorio', 'virou_canal')),
  channel_id  bigint references public.my_channels (id) on delete set null,
  note        text check (note is null or length(note) <= 1000),
  updated_at  timestamptz not null default now(),
  unique (user_id, topic_id)
);

create table if not exists public.oracle_predictions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  topic_id    bigint references public.topics (id) on delete set null,
  channel_id  bigint references public.my_channels (id) on delete set null,
  score_id    bigint references public.oracle_scores (id) on delete set null,
  snapshot    jsonb not null,                  -- nota, confiança, cenários e pesos congelados
  created_at  timestamptz not null default now()
);

alter table public.topics enable row level security;
alter table public.video_topics enable row level security;
alter table public.oracle_scores enable row level security;
alter table public.oracle_opportunities enable row level security;
alter table public.oracle_predictions enable row level security;
create policy "topics: dono" on public.topics for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "video_topics: dono" on public.video_topics for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "oracle_scores: dono" on public.oracle_scores for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "oracle_opportunities: dono" on public.oracle_opportunities for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "oracle_predictions: dono" on public.oracle_predictions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.topics, public.video_topics, public.oracle_scores, public.oracle_opportunities, public.oracle_predictions from anon, authenticated;
grant select, insert, update on public.topics, public.video_topics, public.oracle_scores, public.oracle_opportunities, public.oracle_predictions to authenticated;
