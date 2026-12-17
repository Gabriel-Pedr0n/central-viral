-- Fase 4 parte 1: clipes de vídeo por IA (MiniMax, API oficial). Opção extra, nunca padrão. RASCUNHO (não aplicado).
-- Operações: CREATE TABLE/INDEX, ENABLE RLS, CREATE POLICY (só se não existir), REVOKE/GRANT, INSERT de preços e
-- settings (só se não existirem) e troca de 1 trecho dentro de originality_seal. Nenhum DROP, DELETE ou UPDATE.

-- 1) trabalhos de vídeo (genérico por provedor)
create table if not exists public.video_jobs (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  scene_idx      int not null check (scene_idx >= 0),
  provider       text not null check (provider ~ '^[a-z0-9_]{2,30}$'),
  model          text not null check (length(model) <= 80),
  source_path    text not null,
  params         jsonb not null default '{}',
  status         text not null default 'enviando'
                 check (status in ('enviando', 'na_fila', 'gerando', 'baixando', 'pronto', 'falhou', 'cancelado')),
  task_id        text,
  est_usd        numeric(10, 4) not null check (est_usd >= 0),
  cost_usd       numeric(10, 4),
  result_path    text,
  error          text check (error is null or length(error) <= 1000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists video_jobs_prod_idx on public.video_jobs (production_id, scene_idx);
create index if not exists video_jobs_user_status_idx on public.video_jobs (user_id, status);
alter table public.video_jobs enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'video_jobs' and policyname = 'video_jobs: dono lê') then
    create policy "video_jobs: dono lê" on public.video_jobs
      for select to authenticated
      using (user_id = (select auth.uid()));
  end if;
end $$;
revoke all on public.video_jobs from anon, authenticated;
grant select on public.video_jobs to authenticated;

-- 2) preços oficiais (https://platform.minimax.io/docs/guides/pricing, conferido em 17/12/2026), por segundo de vídeo
insert into public.api_prices (user_id, provider, category, model, unit, variant, price_usd, source_url, checked_at, note, active)
select p.user_id, 'minimax', 'video', v.model, 'segundo', v.variant, v.price,
       'https://platform.minimax.io/docs/guides/pricing', date '2026-12-17', v.note, true
  from (select distinct user_id from public.api_prices where provider = 'anthropic') p,
       (values ('MiniMax-H3-Lite', '768P', 0.04::numeric, 'padrão; imagem→vídeo = texto→vídeo; 1ª imagem grátis; 4 a 15 s; sem 2K'),
               ('MiniMax-H3',      '768P', 0.08::numeric, 'para comparar; 4 a 15 s'),
               ('MiniMax-H3',      '2K',   0.13::numeric, 'para comparar; acima do teto de US$ 0,05/s: recusado enquanto o teto valer'))
         as v(model, variant, price, note)
 where not exists (select 1 from public.api_prices a
                    where a.user_id = p.user_id and a.provider = 'minimax' and a.model = v.model
                      and a.unit = 'segundo' and a.variant = v.variant);

-- 3) configurações: modelo padrão e teto por segundo
insert into public.settings (user_id, key, value)
select p.user_id, s.k, s.v
  from (select distinct user_id from public.api_prices where provider = 'anthropic') p,
       (values ('video_ia.modelo_padrao',           '{"value":"MiniMax-H3-Lite"}'::jsonb),
               ('wallet.video.max_usd_por_segundo', '{"value":0.05}'::jsonb))
         as s(k, v)
 where not exists (select 1 from public.settings x where x.user_id = p.user_id and x.key = s.k);

-- 4) Selo: clipe de IA (source_type 'ia_video') conta como conteúdo sintético
--    texto antigo:
--      select count(*) into v_ai from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s
--       where coalesce(s->'media'->>'path', '') <> '' and coalesce(s->>'prompt_en', '') <> ''
--         and coalesce(s->'media'->>'source_type', 'upload') in ('upload', 'ia');
--    texto novo:
--      select count(*) into v_ai from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s
--       where coalesce(s->'media'->>'path', '') <> '' and coalesce(s->>'prompt_en', '') <> ''
--         and coalesce(s->'media'->>'source_type', 'upload') in ('upload', 'ia')
--         or coalesce(s->'media'->>'path', '') <> '' and s->'media'->>'source_type' = 'ia_video';
do $$
declare
  def text := pg_get_functiondef('public.originality_seal(bigint)'::regprocedure);
  a1 text := $q$     and coalesce(s->'media'->>'source_type', 'upload') in ('upload', 'ia');$q$;
  b1 text := $q$     and coalesce(s->'media'->>'source_type', 'upload') in ('upload', 'ia')
     or coalesce(s->'media'->>'path', '') <> '' and s->'media'->>'source_type' = 'ia_video';$q$;
begin
  if position(a1 in def) = 0 then raise exception 'originality_seal: trecho esperado não encontrado (função mudou?)'; end if;
  execute replace(def, a1, b1);
end $$;
