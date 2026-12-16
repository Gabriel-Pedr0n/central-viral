-- 0018 · Fase 3 (v2): Estúdio Visual — Bíblia Visual (canal/produção) e tabela de jobs. Só acréscimos.

create table if not exists public.visual_bibles (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  channel_id    bigint references public.my_channels (id) on delete cascade,
  production_id bigint references public.productions (id) on delete cascade,
  name          text not null check (char_length(name) between 2 and 120),
  style         jsonb not null default '{}'::jsonb,  -- {tecnica, paleta[], luz, lente, textura, proporcao, linha_estilo_en}
  characters    jsonb not null default '[]'::jsonb,  -- [{codigo:"@NOME", descricao_pt, descricao_en, ref_paths[]}]
  locations     jsonb not null default '[]'::jsonb,  -- [{codigo:"#LOCAL", descricao_pt, descricao_en, ref_paths[]}]
  typography    text check (char_length(typography) <= 2000),
  negatives     jsonb not null default '[]'::jsonb,  -- regras negativas (em inglês, para os prompts)
  ref_paths     jsonb not null default '[]'::jsonb,  -- imagens de referência aprovadas no bucket producoes
  source        text check (source in ('manual', 'ficha_dna', 'plano_canal', 'canal')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint visual_bibles_owner check (channel_id is not null or production_id is not null)
);
comment on table public.visual_bibles is 'Bíblia Visual: estilo fixo, personagens (@CODIGO), locais (#CODIGO), tipografia e regras negativas.';
create index if not exists visual_bibles_user_idx on public.visual_bibles (user_id);
create index if not exists visual_bibles_channel_idx on public.visual_bibles (channel_id);
create index if not exists visual_bibles_production_idx on public.visual_bibles (production_id);
create trigger trg_visual_bibles_updated_at before update on public.visual_bibles
  for each row execute function public.set_updated_at();
alter table public.visual_bibles enable row level security;
create policy "visual_bibles: dono" on public.visual_bibles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.visual_bibles from anon, authenticated;
grant select, insert, update, delete on public.visual_bibles to authenticated;

alter table public.productions add column if not exists visual_bible_id bigint references public.visual_bibles (id) on delete set null;
alter table public.my_channels add column if not exists visual_bible_id bigint references public.visual_bibles (id) on delete set null;
create index if not exists productions_bible_idx on public.productions (visual_bible_id);
create index if not exists my_channels_bible_idx on public.my_channels (visual_bible_id);

-- Trabalho longo vira job (regra 7 da v2): geração de imagem/vídeo, render 3D, montagem, thumbs.
create table if not exists public.jobs (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind          text not null check (kind ~ '^[a-z_]{2,40}$'),
  status        text not null default 'pendente' check (status in ('pendente', 'rodando', 'pronto', 'erro', 'cancelado')),
  progress      numeric(5,2) not null default 0 check (progress between 0 and 100),
  production_id bigint references public.productions (id) on delete cascade,
  params        jsonb not null default '{}'::jsonb,
  result        jsonb,
  cost_usd      numeric(10,6) not null default 0,
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  finished_at   timestamptz
);
comment on table public.jobs is 'Trabalhos longos (geração, render, montagem, thumbs) com progresso e custo; o portal retoma depois de fechar.';
create index if not exists jobs_user_idx on public.jobs (user_id, created_at desc);
create index if not exists jobs_production_idx on public.jobs (production_id);
create trigger trg_jobs_updated_at before update on public.jobs
  for each row execute function public.set_updated_at();
alter table public.jobs enable row level security;
create policy "jobs: dono" on public.jobs for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.jobs from anon, authenticated;
grant select, insert, update, delete on public.jobs to authenticated;
