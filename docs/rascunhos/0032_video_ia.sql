-- Fase 4 parte 1: clipes de vídeo por IA (MiniMax H3, API oficial). Opção extra, nunca padrão.
-- Só aditiva: CREATE TABLE, INSERT de preços, CREATE OR REPLACE de trecho da função do Selo. Nenhum DROP/DELETE/UPDATE.

-- 1) trabalhos de vídeo (genérico por provedor)
create table if not exists public.video_jobs (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  scene_idx      int not null check (scene_idx >= 0),
  provider       text not null check (provider ~ '^[a-z0-9_]{2,40}$'),       -- ex.: minimax
  model          text not null check (length(model) <= 80),                   -- ex.: MiniMax-H3
  source_path    text not null,                                               -- imagem da cena usada (Storage)
  params         jsonb not null default '{}',                                 -- duração, resolução, proporção, áudio, movimento
  status         text not null default 'enviando' check (status in ('enviando', 'na_fila', 'gerando', 'baixando', 'pronto', 'falhou', 'cancelado')),
  task_id        text,
  est_usd        numeric(10, 4) not null check (est_usd >= 0),
  cost_usd       numeric(10, 4),
  result_path    text,                                                        -- clipe salvo no Storage producoes
  error          text check (error is null or length(error) <= 1000),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists video_jobs_prod_idx on public.video_jobs (production_id, scene_idx);
create index if not exists video_jobs_user_status_idx on public.video_jobs (user_id, status);
alter table public.video_jobs enable row level security;
create policy "video_jobs: dono lê" on public.video_jobs for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.video_jobs from anon, authenticated;
grant select on public.video_jobs to authenticated;   -- quem cria e atualiza é a Edge Function "video" (service_role)

-- 2a) PRECISA DA SUA DECISÃO: api_prices só aceita provider anthropic/google/openai/elevenlabs (CHECK).
--     Para aceitar 'minimax' é preciso trocar a regra, o que exige DROP CONSTRAINT (destrutivo só na regra, não nos dados):
--   alter table public.api_prices drop constraint api_prices_provider_check;                                   -- << DROP
--   alter table public.api_prices add constraint api_prices_provider_check
--     check (provider = any (array['anthropic', 'google', 'openai', 'elevenlabs', 'minimax']));
--     Sem essa troca, o INSERT abaixo falha. (Alternativa sem DROP: tabela própria de preços de vídeo.)
-- 2) preços oficiais (platform.minimax.io/docs/guides/pricing, conferido em 17/12/2026): por segundo de vídeo gerado
insert into public.api_prices (user_id, provider, category, model, unit, variant, price_usd, source_url, checked_at, note, active)
select p.user_id, 'minimax', 'video', 'MiniMax-H3', 'segundo', v.variant, v.price, 'https://platform.minimax.io/docs/guides/pricing',
       '2026-12-17', v.note, true
  from (select distinct user_id from public.api_prices where provider = 'anthropic') p,
       (values ('768P', 0.08, 'imagem→vídeo = texto→vídeo; 1ª imagem grátis; 4 a 15 s'),
               ('2K',   0.13, 'imagem→vídeo = texto→vídeo; 1ª imagem grátis; 4 a 15 s')) v(variant, price, note)
 where not exists (select 1 from public.api_prices a where a.user_id = p.user_id and a.provider = 'minimax'
                     and a.model = 'MiniMax-H3' and a.unit = 'segundo' and a.variant = v.variant);

-- 3) Selo: clipe de IA (source_type 'ia_video') conta como conteúdo sintético (caixa "marcar no YouTube Studio")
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
