-- Fase 3: cache de respostas da IA, registro de uso/custo, RPM estimados e calculadora de nicho.
-- Só cria objetos novos (sem DROP/DELETE/UPDATE/TRUNCATE).

-- ============ ai_results: cache das respostas (não pagar 2x pela mesma pergunta) ============
create table if not exists public.ai_results (
  id              bigint generated always as identity primary key,
  user_id         uuid not null references auth.users (id) on delete cascade,
  feature         text not null check (feature in ('cacar_tema', 'dobra_nicho')),
  input_hash      text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  params          jsonb not null,
  output          jsonb not null,
  model           text not null,
  prompt_version  text not null,
  created_at      timestamptz not null default now(),
  constraint ai_results_unique unique (user_id, feature, input_hash)
);
comment on table public.ai_results is 'Cache das respostas da IA por usuário. Escrita só pela Edge Function ai (service role).';

-- ============ ai_usage: 1 linha por chamada (inclusive cache, recusa e bloqueio por limite) ============
create table if not exists public.ai_usage (
  id             bigint generated always as identity primary key,
  user_id        uuid not null references auth.users (id) on delete cascade,
  feature        text not null,
  model          text,
  status         text not null check (status in ('ok', 'cache', 'recusado', 'erro', 'limite')),
  input_tokens   integer not null default 0,
  output_tokens  integer not null default 0,
  cost_usd       numeric(12, 6) not null default 0,
  result_id      bigint references public.ai_results (id) on delete set null,
  error          text,
  created_at     timestamptz not null default now()
);
comment on table public.ai_usage is 'Uso/custo da IA por chamada. Escrita só pela Edge Function ai (service role).';
create index if not exists ai_usage_user_time_idx on public.ai_usage (user_id, created_at desc);
create index if not exists ai_usage_result_idx on public.ai_usage (result_id);

alter table public.ai_results enable row level security;
alter table public.ai_usage enable row level security;
-- só leitura do próprio; nenhuma policy de escrita (a Edge Function grava com service role)
create policy "ai_results: dono lê" on public.ai_results
  for select to authenticated using (user_id = (select auth.uid()));
create policy "ai_usage: dono lê" on public.ai_usage
  for select to authenticated using (user_id = (select auth.uid()));

-- gasto por mês (fuso de São Paulo)
create or replace view public.ai_usage_monthly
with (security_invoker = true) as
select
  user_id,
  date_trunc('month', created_at at time zone 'America/Sao_Paulo')::date as month,
  count(*) filter (where status in ('ok', 'recusado'))::int as paid_calls,
  count(*) filter (where status = 'cache')::int as cache_hits,
  count(*) filter (where status = 'recusado')::int as refusals,
  coalesce(sum(input_tokens), 0)::bigint as input_tokens,
  coalesce(sum(output_tokens), 0)::bigint as output_tokens,
  coalesce(sum(cost_usd), 0)::numeric(12, 4) as cost_usd
from public.ai_usage
group by user_id, 2;

-- ============ rpm_estimates: referência genérica editável (só admin edita) ============
create table if not exists public.rpm_estimates (
  id          bigint generated always as identity primary key,
  lang        text not null check (lang = '*' or lang ~ '^[a-z]{2,3}$'),
  format      text not null check (format in ('long', 'shorts')),
  category    text not null default '*' check (category = '*' or category ~ '^[a-z_]{2,40}$'),
  rpm_low     numeric(8, 2) not null check (rpm_low >= 0),
  rpm_high    numeric(8, 2) not null check (rpm_high >= rpm_low),
  note        text,
  updated_at  timestamptz not null default now(),
  constraint rpm_estimates_unique unique (lang, format, category)
);
comment on table public.rpm_estimates is
  'RPM estimado (US$ por 1.000 views monetizadas) por idioma/formato/categoria. Valores iniciais são referência genérica, NÃO dados reais.';

create trigger trg_rpm_estimates_updated_at
  before update on public.rpm_estimates
  for each row execute function public.set_updated_at();

alter table public.rpm_estimates enable row level security;
create policy "rpm_estimates: autenticados leem" on public.rpm_estimates
  for select to authenticated using (true);
create policy "rpm_estimates: admin cria" on public.rpm_estimates
  for insert to authenticated with check ((select private.is_admin()));
create policy "rpm_estimates: admin edita" on public.rpm_estimates
  for update to authenticated using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "rpm_estimates: admin apaga" on public.rpm_estimates
  for delete to authenticated using ((select private.is_admin()));

insert into public.rpm_estimates (lang, format, category, rpm_low, rpm_high, note) values
  ('*',  'long',   '*',                  0.50, 2.00, 'genérico (qualquer idioma)'),
  ('en', 'long',   '*',                  2.00, 5.00, 'genérico'),
  ('en', 'long',   'educacao',           3.00, 7.00, 'genérico'),
  ('en', 'long',   'ciencia_tecnologia', 3.00, 7.00, 'genérico'),
  ('en', 'long',   'noticias',           2.00, 5.00, 'genérico'),
  ('en', 'long',   'podcast',            2.00, 5.00, 'genérico'),
  ('en', 'long',   'entretenimento',     1.50, 4.00, 'genérico'),
  ('en', 'long',   'filmes_animacao',    1.50, 4.00, 'genérico'),
  ('en', 'long',   'pessoas_blogs',      1.50, 4.00, 'genérico'),
  ('en', 'long',   'jogos',              1.00, 3.00, 'genérico'),
  ('es', 'long',   '*',                  0.60, 2.00, 'genérico'),
  ('pt', 'long',   '*',                  0.50, 1.80, 'genérico'),
  ('fr', 'long',   '*',                  1.50, 4.00, 'genérico'),
  ('de', 'long',   '*',                  2.00, 5.00, 'genérico'),
  ('hi', 'long',   '*',                  0.20, 0.80, 'genérico'),
  ('ur', 'long',   '*',                  0.20, 0.80, 'genérico'),
  ('bn', 'long',   '*',                  0.20, 0.80, 'genérico'),
  ('ta', 'long',   '*',                  0.20, 0.80, 'genérico'),
  ('*',  'shorts', '*',                  0.02, 0.08, 'genérico'),
  ('en', 'shorts', '*',                  0.04, 0.10, 'genérico')
on conflict (lang, format, category) do nothing;

-- RPM mais específico disponível: (idioma, categoria) > (idioma, *) > (*, categoria) > (*, *)
create or replace function public.rpm_for(p_lang text, p_format text, p_category text)
returns table (rpm_low numeric, rpm_high numeric, matched text)
language sql stable set search_path = '' as $$
  select r.rpm_low, r.rpm_high, r.lang || '/' || r.format || '/' || r.category
  from public.rpm_estimates r
  where r.format = p_format
    and r.lang in (coalesce(p_lang, '*'), '*')
    and r.category in (coalesce(p_category, '*'), '*')
  order by (r.lang <> '*') desc, (r.category <> '*') desc
  limit 1;
$$;

-- ============ niche_calculator: views/mês por nicho × idioma × formato + receita estimada ============
create or replace view public.niche_calculator
with (security_invoker = true) as
with base as (
  select
    coalesce(m.yt_category, 'sem_categoria') as category,
    m.lang,
    case when m.format = 'shorts' then 'shorts' else 'long' end as format,
    m.views_per_day * 30 as views_month
  from public.channel_metrics m
  where m.yt_status = 'active' and m.views_per_day is not null and m.format is not null
),
agg as (
  select
    category, lang, format,
    count(*)::int as channels,
    round(percentile_cont(0.5) within group (order by views_month))::bigint as views_month_median,
    round(percentile_cont(0.75) within group (order by views_month))::bigint as views_month_p75
  from base
  group by category, lang, format
)
select
  a.*,
  r.rpm_low, r.rpm_high, r.matched as rpm_source,
  round(a.views_month_median * r.rpm_low / 1000, 2) as revenue_median_low,
  round(a.views_month_median * r.rpm_high / 1000, 2) as revenue_median_high,
  round(a.views_month_p75 * r.rpm_low / 1000, 2) as revenue_p75_low,
  round(a.views_month_p75 * r.rpm_high / 1000, 2) as revenue_p75_high
from agg a
left join lateral public.rpm_for(a.lang, a.format, a.category) r on true;
comment on view public.niche_calculator is
  'ESTIMATIVA: views/mês (views/dia × 30) dos canais do catálogo × RPM genérico de rpm_estimates.';

-- ============ grants ============
revoke all on public.ai_results, public.ai_usage, public.ai_usage_monthly,
  public.rpm_estimates, public.niche_calculator from anon, authenticated;
grant select on public.ai_results, public.ai_usage, public.ai_usage_monthly, public.niche_calculator to authenticated;
grant select, insert, update, delete on public.rpm_estimates to authenticated;
revoke all on function public.rpm_for(text, text, text) from public, anon;
grant execute on function public.rpm_for(text, text, text) to authenticated;
