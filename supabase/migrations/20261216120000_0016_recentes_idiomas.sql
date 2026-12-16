-- 0016 · Fase 1 (v2): idade do canal, Recentes bombando, idiomas novos (de/fr/it/ja), cota por tipo.
-- Só acréscimos. Única troca aprovada: a regra de idioma de discovery_queries passa a aceitar de/fr/it/ja
-- (DROP + ADD da CHECK; nenhum dado muda).

-- ---------- buscas ----------
alter table public.discovery_queries drop constraint if exists discovery_queries_lang_check;
alter table public.discovery_queries add constraint discovery_queries_lang_check
  check (lang in ('en', 'es', 'pt', 'de', 'fr', 'it', 'ja'));

-- modo "recentes": a mesma busca roda também com janela de 90 dias, com controle próprio
alter table public.discovery_queries
  add column if not exists recent_enabled       boolean not null default true,
  add column if not exists recent_within_days   int not null default 90 check (recent_within_days between 7 and 365),
  add column if not exists recent_every_hours   int not null default 60 check (recent_every_hours between 6 and 720),
  add column if not exists recent_last_run_at   timestamptz,
  add column if not exists recent_last_new      int;

-- cota por tipo (padrao | idiomas | recentes | atualizacao)
alter table public.api_quota_log add column if not exists kind text;

-- 20 buscas nos idiomas novos (5 por idioma), com idioma e região
insert into public.discovery_queries (user_id, query, lang, region, category, run_every_hours, published_within_days)
select p.id, v.q, v.l, v.r, v.c, 60, 30
from public.profiles p
cross join (values
  ('Geschichte Dokumentation', 'de', 'DE', 'historia'),
  ('Persönlichkeitsentwicklung', 'de', 'DE', 'desenvolvimento_pessoal'),
  ('unglaubliche Fakten', 'de', 'DE', 'curiosidades'),
  ('True Crime Fall', 'de', 'DE', 'crime_real'),
  ('Finanzen einfach erklärt', 'de', 'DE', 'financas'),
  ('histoire documentaire', 'fr', 'FR', 'historia'),
  ('développement personnel', 'fr', 'FR', 'desenvolvimento_pessoal'),
  ('faits incroyables', 'fr', 'FR', 'curiosidades'),
  ('affaire criminelle', 'fr', 'FR', 'crime_real'),
  ('finances personnelles', 'fr', 'FR', 'financas'),
  ('storia documentario', 'it', 'IT', 'historia'),
  ('crescita personale', 'it', 'IT', 'desenvolvimento_pessoal'),
  ('curiosità incredibili', 'it', 'IT', 'curiosidades'),
  ('caso di cronaca nera', 'it', 'IT', 'crime_real'),
  ('finanza personale', 'it', 'IT', 'financas'),
  ('歴史 ミステリー', 'ja', 'JP', 'historia'),
  ('自己啓発', 'ja', 'JP', 'desenvolvimento_pessoal'),
  ('雑学', 'ja', 'JP', 'curiosidades'),
  ('未解決事件', 'ja', 'JP', 'crime_real'),
  ('お金の勉強', 'ja', 'JP', 'financas')
) as v(q, l, r, c)
where p.role = 'admin'
on conflict (user_id, query, lang) do nothing;

-- ---------- channel_metrics: colunas novas no fim (mesma definição + acréscimos) ----------
do $$
declare d text := pg_get_viewdef('public.channel_metrics'::regclass);
begin
  if position('age_days' in d) = 0 then
    d := replace(d, 'END AS monetization', $c$END AS monetization,
    (GREATEST((0)::numeric, floor((EXTRACT(epoch FROM (now() - published_at)) / (86400)::numeric))))::integer AS age_days,
    round(((view_count)::numeric / GREATEST((1)::numeric, (EXTRACT(epoch FROM (now() - published_at)) / (86400)::numeric)))) AS lifetime_views_per_day,
    CASE WHEN (views_per_day_basis = 'historico'::text) THEN views_per_day ELSE NULL::numeric END AS recent_views_per_day,
    ((published_at >= (now() - '90 days'::interval)) AND (COALESCE(video_count, (0)::bigint) >= 3)) AS is_recent,
    COALESCE(((published_at >= (now() - '90 days'::interval)) AND (views_per_day_basis = 'historico'::text)
      AND (views_per_day >= (1.5 * ((view_count)::numeric / GREATEST((1)::numeric, (EXTRACT(epoch FROM (now() - published_at)) / (86400)::numeric)))))), false) AS exploding_recent,
    COALESCE(((published_at >= (now() - '90 days'::interval)) AND (
      (((COALESCE(video_count, (0)::bigint))::numeric / GREATEST((1)::numeric, (EXTRACT(epoch FROM (now() - published_at)) / (86400)::numeric))) > (3)::numeric)
      OR ((SELECT count(*) FROM videos rv WHERE ((rv.channel_id = s.id) AND (rv.published_at < (s.published_at + '3 days'::interval))))) >= 20)), false) AS reuse_warning$c$);
    execute 'create or replace view public.channel_metrics with (security_invoker = true) as ' || d;
  end if;
end $$;

-- ---------- video_outliers: data de criação do canal (para o filtro de idade em Vídeos Virais) ----------
do $$
declare d text := pg_get_viewdef('public.video_outliers'::regclass);
begin
  if position('channel_age_days' in d) = 0 then
    d := replace(d, 'AS is_saved', $c$AS is_saved,
    ( SELECT ch.published_at FROM channels ch WHERE (ch.id = b.channel_id)) AS channel_published_at,
    ( SELECT (GREATEST((0)::numeric, floor((EXTRACT(epoch FROM (now() - ch.published_at)) / (86400)::numeric))))::integer
        FROM channels ch WHERE (ch.id = b.channel_id)) AS channel_age_days$c$);
    execute 'create or replace view public.video_outliers with (security_invoker = true) as ' || d;
  end if;
end $$;

-- ---------- cota por dia e tipo ----------
create or replace view public.api_quota_by_kind with (security_invoker = true) as
  select (created_at at time zone 'America/Los_Angeles')::date as day, coalesce(kind, 'outros') as kind,
         sum(units)::int as units, count(*)::int as calls
  from public.api_quota_log where api = 'youtube_data_v3'
  group by 1, 2;
grant select on public.api_quota_by_kind to authenticated;
revoke all on public.api_quota_by_kind from anon;
