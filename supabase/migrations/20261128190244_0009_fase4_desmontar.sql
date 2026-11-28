-- Fase 4: Desmontar Vídeo.
-- Único comando destrutivo: troca da REGRA de validação ai_results_feature_check
-- (aprovado pelo usuário em 28/11/2026). Nenhuma linha é apagada ou alterada.

-- ============ ai_results: aceita as ferramentas novas ============
alter table public.ai_results drop constraint if exists ai_results_feature_check;
alter table public.ai_results add constraint ai_results_feature_check
  check (feature in ('cacar_tema', 'dobra_nicho', 'desmontar_roteiro', 'desmontar_thumbs', 'desmontar_titulos'));

-- ============ breakdowns ============
create table if not exists public.breakdowns (
  id               bigint generated always as identity primary key,
  user_id          uuid not null default auth.uid() references auth.users (id) on delete cascade,
  source_url       text not null check (length(source_url) <= 300),
  target_type      text not null check (target_type in ('video', 'channel')),
  video_id         text check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  channel_id       text,
  title            text,
  channel_title    text,
  thumbnail_url    text,
  parts            text[] not null
                   check (cardinality(parts) >= 1 and parts <@ array['thumbs', 'titulos', 'roteiro', 'ritmo']),
  niche            text check (length(niche) <= 200),
  status           text not null default 'pendente'
                   check (status in ('pendente', 'processando', 'pronto', 'erro')),
  step             text,
  metadata         jsonb not null default '{}'::jsonb,
  transcript       text,
  transcript_info  jsonb,
  cuts             jsonb,
  result           jsonb not null default '{}'::jsonb,
  cost_usd         numeric(12, 6) not null default 0,
  error            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
comment on table public.breakdowns is
  'Desmontes de vídeo/canal feitos pelo motor local (gravados com o JWT do usuário). result = {roteiro, thumbs, titulos, ritmo}.';
create index if not exists breakdowns_user_time_idx on public.breakdowns (user_id, created_at desc);

create trigger trg_breakdowns_updated_at
  before update on public.breakdowns
  for each row execute function public.set_updated_at();

alter table public.breakdowns enable row level security;
create policy "breakdowns: dono lê" on public.breakdowns
  for select to authenticated using (user_id = (select auth.uid()));
create policy "breakdowns: dono cria" on public.breakdowns
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "breakdowns: dono edita" on public.breakdowns
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "breakdowns: dono apaga" on public.breakdowns
  for delete to authenticated using (user_id = (select auth.uid()));

revoke all on public.breakdowns from anon, authenticated;
grant select, insert, update, delete on public.breakdowns to authenticated;
