-- 0017 · Fase 2 (v2): Laboratório de Clonagem (Ficha DNA do vídeo, Plano de canal PT-BR, medidor de originalidade).
-- Só acréscimos. Transcrição/quadros da referência NÃO entram no banco (ficam só no motor local).

create table if not exists public.dna_sheets (
  id               bigint generated always as identity primary key,
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind             text not null check (kind in ('video', 'canal')),
  video_id         text check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  channel_id       text check (channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  title            text check (char_length(title) <= 500),
  channel_title    text check (char_length(channel_title) <= 300),
  status           text not null default 'pendente' check (status in ('pendente', 'processando', 'pronto', 'erro')),
  step             text,
  error            text,
  sheet            jsonb,            -- Ficha DNA (13 seções) ou Plano de canal; editável
  metrics          jsonb,            -- medido por código: duração, cortes/min, cena média, palavras/min, quadros
  ideas            jsonb,            -- 5 ideias PT-BR (vídeo)
  transcript_sha256 text,            -- a transcrição fica só em engine/workspace/dna/
  transcript_lang  text,
  cost_usd         numeric(10,6) not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint dna_sheets_ref check ((kind = 'video' and video_id is not null) or (kind = 'canal' and channel_id is not null))
);
comment on table public.dna_sheets is 'Laboratório de Clonagem: Ficha DNA (vídeo) e Plano de canal PT-BR (canal). Só a análise; nada da referência.';
create index if not exists dna_sheets_user_idx on public.dna_sheets (user_id, created_at desc);
create index if not exists dna_sheets_video_idx on public.dna_sheets (video_id);
create index if not exists dna_sheets_channel_idx on public.dna_sheets (channel_id);
create trigger trg_dna_sheets_updated_at before update on public.dna_sheets
  for each row execute function public.set_updated_at();
alter table public.dna_sheets enable row level security;
create policy "dna_sheets: dono" on public.dna_sheets for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.dna_sheets from anon, authenticated;
grant select, insert, update, delete on public.dna_sheets to authenticated;

alter table public.my_channels
  add column if not exists status                 text not null default 'ativo' check (status in ('ativo', 'planejado')),
  add column if not exists inspiration_channel_id text check (inspiration_channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  add column if not exists plan                   jsonb,
  add column if not exists visual_style           text check (char_length(visual_style) <= 4000),
  add column if not exists dna_sheet_id           bigint references public.dna_sheets (id) on delete set null;

alter table public.productions
  add column if not exists dna_sheet_id bigint references public.dna_sheets (id) on delete set null,
  add column if not exists originality  jsonb;   -- {pct, limit_pct, blocked, passages[], compared_with, checked_at}
create index if not exists productions_dna_idx on public.productions (dna_sheet_id);
create index if not exists my_channels_dna_idx on public.my_channels (dna_sheet_id);
