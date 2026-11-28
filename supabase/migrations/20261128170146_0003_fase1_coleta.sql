-- Fase 1: coleta (catálogo de canais/vídeos), buscas de descoberta, favoritos e métricas.
--
-- Modelo:
--   * channels / videos / *_snapshots = CATÁLOGO COMUM (dados públicos do YouTube).
--     Leitura: qualquer usuário autenticado. Escrita: só o coletor (service_role, ignora RLS).
--   * discovery_queries / channel_favorites = dados DO USUÁRIO (user_id + RLS de dono).

-- ============ discovery_queries ============
create table if not exists public.discovery_queries (
  id                     bigint generated always as identity primary key,
  user_id                uuid not null default auth.uid() references auth.users (id) on delete cascade,
  query                  text not null check (length(query) between 2 and 200),
  lang                   text not null check (lang in ('en', 'es', 'pt')),
  region                 text check (region ~ '^[A-Z]{2}$'),
  category               text not null check (category ~ '^[a-z0-9_]{2,40}$'),
  active                 boolean not null default true,
  run_every_hours        integer not null default 72 check (run_every_hours between 6 and 720),
  published_within_days  integer not null default 30 check (published_within_days between 1 and 365),
  last_run_at            timestamptz,
  last_result_count      integer,
  last_new_channels      integer,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now(),
  constraint discovery_queries_unique unique (user_id, query, lang)
);
comment on table public.discovery_queries is 'Buscas de descoberta (search.list, 100 unidades cada) rodadas pelo coletor em rodízio.';

create trigger trg_discovery_queries_updated_at
  before update on public.discovery_queries
  for each row execute function public.set_updated_at();

-- ============ channels ============
create table if not exists public.channels (
  id                           text primary key check (id ~ '^UC[A-Za-z0-9_-]{22}$'),
  title                        text not null,
  handle                       text,
  description                  text,
  thumbnail_url                text,
  country                      text,
  default_language             text,
  lang                         text,
  category                     text,
  format_summary               text,
  published_at                 timestamptz,
  uploads_playlist_id          text,
  subscriber_count             bigint,
  view_count                   bigint,
  video_count                  integer,
  hidden_subscriber_count      boolean not null default false,
  discovered_by_query          bigint references public.discovery_queries (id) on delete set null,
  yt_status                    text not null default 'active' check (yt_status in ('active', 'terminated')),
  terminated_at                timestamptz,
  tracking                     boolean not null default true,
  uploads_checked_video_count  integer,
  uploads_checked_at           timestamptz,
  first_seen_at                timestamptz not null default now(),
  last_checked_at              timestamptz,
  updated_at                   timestamptz not null default now()
);
comment on table public.channels is 'Catálogo comum de canais do YouTube. Escrita só pelo coletor.';
comment on column public.channels.format_summary is 'Descrição curta do formato (preenchida por IA em fase futura).';
comment on column public.channels.yt_status is 'terminated = sumiu do channels.list (derrubado/apagado).';
create index if not exists channels_first_seen_idx on public.channels (first_seen_at desc);

create trigger trg_channels_updated_at
  before update on public.channels
  for each row execute function public.set_updated_at();

-- ============ channel_snapshots ============
create table if not exists public.channel_snapshots (
  id                bigint generated always as identity primary key,
  channel_id        text not null references public.channels (id) on delete cascade,
  captured_at       timestamptz not null default now(),
  subscriber_count  bigint,
  view_count        bigint,
  video_count       integer
);
create index if not exists channel_snapshots_channel_time_idx
  on public.channel_snapshots (channel_id, captured_at desc);

-- ============ videos ============
create table if not exists public.videos (
  id               text primary key check (id ~ '^[A-Za-z0-9_-]{11}$'),
  channel_id       text not null references public.channels (id) on delete cascade,
  title            text not null,
  published_at     timestamptz,
  duration_s       integer check (duration_s >= 0),
  is_short         boolean generated always as (duration_s <= 180) stored,
  thumbnail_url    text,
  view_count       bigint,
  like_count       bigint,
  comment_count    bigint,
  first_seen_at    timestamptz not null default now(),
  last_checked_at  timestamptz
);
comment on column public.videos.is_short is 'Heurística: duração <= 3 min.';
create index if not exists videos_channel_published_idx on public.videos (channel_id, published_at desc);
create index if not exists videos_channel_views_idx on public.videos (channel_id, view_count desc);
create index if not exists videos_published_idx on public.videos (published_at desc);

-- ============ video_snapshots (1 por vídeo por dia UTC) ============
create table if not exists public.video_snapshots (
  video_id       text not null references public.videos (id) on delete cascade,
  captured_on    date not null default ((now() at time zone 'utc')::date),
  captured_at    timestamptz not null default now(),
  view_count     bigint,
  like_count     bigint,
  comment_count  bigint,
  primary key (video_id, captured_on)
);

-- ============ channel_favorites (por usuário) ============
create table if not exists public.channel_favorites (
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  channel_id  text not null references public.channels (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, channel_id)
);

-- ============ RLS ============
alter table public.discovery_queries enable row level security;
alter table public.channels          enable row level security;
alter table public.channel_snapshots enable row level security;
alter table public.videos            enable row level security;
alter table public.video_snapshots   enable row level security;
alter table public.channel_favorites enable row level security;

create policy "discovery_queries: dono ou admin lê" on public.discovery_queries
  for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
create policy "discovery_queries: dono cria" on public.discovery_queries
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "discovery_queries: dono edita" on public.discovery_queries
  for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "discovery_queries: dono apaga" on public.discovery_queries
  for delete to authenticated using (user_id = (select auth.uid()));

create policy "channels: autenticados leem" on public.channels
  for select to authenticated using (true);
create policy "channel_snapshots: autenticados leem" on public.channel_snapshots
  for select to authenticated using (true);
create policy "videos: autenticados leem" on public.videos
  for select to authenticated using (true);
create policy "video_snapshots: autenticados leem" on public.video_snapshots
  for select to authenticated using (true);

create policy "channel_favorites: dono lê" on public.channel_favorites
  for select to authenticated using (user_id = (select auth.uid()));
create policy "channel_favorites: dono cria" on public.channel_favorites
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "channel_favorites: dono apaga" on public.channel_favorites
  for delete to authenticated using (user_id = (select auth.uid()));

-- ============ Status ============
-- Limites aprovados na Fase 1. growth_pct = variação das views/dia (janela recente vs anterior).
create or replace function public.channel_status(
  p_growth_pct    numeric,
  p_views_per_day numeric,
  p_days_posting  integer,
  p_last_upload   timestamptz,
  p_yt_status     text
) returns text
language sql stable set search_path = '' as $$
  select case
    when p_yt_status = 'terminated' then 'Caindo'
    when p_last_upload is not null and p_last_upload < now() - interval '60 days' then 'Caindo'
    when p_growth_pct >= 30
      or (p_days_posting <= 180 and p_views_per_day >= 20000) then 'Explodindo'
    when p_growth_pct >= 10 then 'Subindo'
    when p_growth_pct is null or p_growth_pct >= -2 then 'Estável'
    else 'Caindo'
  end;
$$;
comment on function public.channel_status is
  'Explodindo: views/dia +30% ou (<6 meses postando e >=20k views/dia). Subindo: +10% a +30%. Estável: -2% a +10% (ou sem histórico). Caindo: < -2% ou sem vídeo há 60 dias.';

-- ============ channel_metrics ============
create or replace view public.channel_metrics
with (security_invoker = true) as
select
  s.*,
  (s.status in ('Explodindo', 'Subindo')
     and s.yt_status = 'active'
     and coalesce(s.subscriber_count, 0) < 100000
     and coalesce(s.days_posting, 9999) <= 365) as is_opportunity,
  case
    when s.hidden_subscriber_count then 'incerto'
    when coalesce(s.subscriber_count, 0) < 1000 then 'nao_elegivel'
    when (s.format is distinct from 'shorts'
            and s.view_count * coalesce(s.avg_duration_s, 0) * 0.35 / 3600 >= 4000)
      or (coalesce(s.views_per_day, 0) * 90 >= 10000000) then 'provavel'
    else 'incerto'
  end as monetization
from (
  select
    b.*,
    public.channel_status(b.growth_pct, b.views_per_day, b.days_posting, b.last_upload_at, b.yt_status) as status
  from (
    select
      c.id, c.title, c.handle, c.thumbnail_url, c.country, c.lang, c.category, c.format_summary,
      c.published_at, c.subscriber_count, c.view_count, c.video_count, c.hidden_subscriber_count,
      c.yt_status, c.terminated_at, c.first_seen_at, c.last_checked_at, c.discovered_by_query,
      vid.last_upload_at,
      vid.videos_30d,
      vid.avg_duration_s,
      round(vid.shorts_ratio, 2) as shorts_ratio,
      case
        when vid.n_fetched = 0 then null
        when vid.shorts_ratio >= 0.7 then 'shorts'
        when vid.shorts_ratio <= 0.3 then 'long'
        else 'misto'
      end as format,
      m.posting_since,
      m.days_posting,
      round(vid.videos_30d * 30.0 / least(30, m.days_posting), 1) as videos_per_month,
      round(greatest(vpd.vpd, 0)) as views_per_day,
      vpd.basis as views_per_day_basis,
      round(g.growth_pct, 1) as growth_pct,
      round(100.0 * (c.view_count - sf.v) / nullif(sf.v, 0), 1) as growth_since_listed_pct,
      sf.t as first_snapshot_at,
      coalesce(tv.top_videos, '[]'::jsonb) as top_videos,
      coalesce(sp.sparkline, '[]'::jsonb) as sparkline,
      exists (
        select 1 from public.channel_favorites f
        where f.channel_id = c.id and f.user_id = (select auth.uid())
      ) as is_favorite,
      concat_ws(' ', c.title, c.handle, c.category, c.format_summary, left(c.description, 500), tt.titles) as search_text
    from public.channels c
    -- vídeos coletados do canal
    cross join lateral (
      select
        count(*)::int as n_fetched,
        count(*) filter (where v.published_at >= now() - interval '30 days')::int as videos_30d,
        max(v.published_at) as last_upload_at,
        min(v.published_at) as min_pub,
        round(avg(v.duration_s))::int as avg_duration_s,
        avg(case when v.is_short then 1.0 else 0.0 end) as shorts_ratio
      from public.videos v
      where v.channel_id = c.id
    ) vid
    -- desde quando posta (1º vídeo se temos todos; senão criação do canal)
    cross join lateral (
      select
        x.posting_since,
        greatest(1, ceil(extract(epoch from now() - x.posting_since) / 86400))::int as days_posting
      from (
        select case
          when vid.n_fetched > 0 and vid.n_fetched >= coalesce(c.video_count, 0) then vid.min_pub
          else coalesce(c.published_at, vid.min_pub)
        end as posting_since
      ) x
    ) m
    -- snapshots: último, primeiro, ~7d e janelas para crescimento
    left join lateral (
      select s.captured_at as t, s.view_count as v from public.channel_snapshots s
      where s.channel_id = c.id order by s.captured_at desc limit 1
    ) s2 on true
    left join lateral (
      select s.captured_at as t, s.view_count as v from public.channel_snapshots s
      where s.channel_id = c.id order by s.captured_at asc limit 1
    ) sf on true
    left join lateral (
      select s.captured_at as t, s.view_count as v from public.channel_snapshots s
      where s.channel_id = c.id and s.captured_at >= s2.t - interval '7 days'
      order by s.captured_at asc limit 1
    ) s7 on true
    left join lateral (
      select s.captured_at as t, s.view_count as v from public.channel_snapshots s
      where s.channel_id = c.id and s.captured_at >= greatest(sf.t, s2.t - interval '14 days')
      order by s.captured_at asc limit 1
    ) so on true
    left join lateral (
      select s.captured_at as t, s.view_count as v from public.channel_snapshots s
      where s.channel_id = c.id and s.captured_at >= so.t + (s2.t - so.t) / 2
      order by s.captured_at asc limit 1
    ) sm on true
    -- views/dia: janela de até 7d; sem histórico, média de vida
    cross join lateral (
      select
        case
          when s2.t - s7.t >= interval '18 hours'
            then (s2.v - s7.v)::numeric / (extract(epoch from s2.t - s7.t) / 86400)
          else c.view_count::numeric / m.days_posting
        end as vpd,
        case when s2.t - s7.t >= interval '18 hours' then 'historico' else 'media_vida' end as basis
    ) vpd
    -- crescimento: views/dia da metade recente vs metade anterior (até 14d)
    cross join lateral (
      select case
        when sm.t - so.t >= interval '18 hours'
         and s2.t - sm.t >= interval '18 hours'
         and sm.v > so.v
        then 100.0 * (
          ((s2.v - sm.v)::numeric / (extract(epoch from s2.t - sm.t) / 86400))
          / ((sm.v - so.v)::numeric / (extract(epoch from sm.t - so.t) / 86400))
          - 1)
      end as growth_pct
    ) g
    left join lateral (
      select jsonb_agg(jsonb_build_object(
               'id', t.id, 'title', t.title, 'thumb', t.thumbnail_url,
               'views', t.view_count, 'published_at', t.published_at)
             order by t.view_count desc nulls last) as top_videos
      from (
        select v.id, v.title, v.thumbnail_url, v.view_count, v.published_at
        from public.videos v where v.channel_id = c.id
        order by v.view_count desc nulls last limit 3
      ) t
    ) tv on true
    left join lateral (
      select jsonb_agg(d.v order by d.day) as sparkline
      from (
        select date_trunc('day', s.captured_at) as day, max(s.view_count) as v
        from public.channel_snapshots s
        where s.channel_id = c.id and s.captured_at >= now() - interval '30 days'
        group by 1
      ) d
    ) sp on true
    left join lateral (
      select string_agg(x.title, ' ') as titles
      from (
        select v.title from public.videos v where v.channel_id = c.id
        order by v.published_at desc nulls last limit 15
      ) x
    ) tt on true
  ) b
) s;
comment on view public.channel_metrics is
  'Métricas por canal: views/dia, crescimento %, vídeos/mês, formato, status, oportunidade, monetização (estimada).';

-- ============ niche_finder_summary ============
create or replace view public.niche_finder_summary
with (security_invoker = true) as
select
  count(*) filter (where yt_status = 'active')::int as channels,
  count(*) filter (where yt_status = 'active' and first_seen_at >= now() - interval '7 days')::int as new_this_week,
  max(last_checked_at) as updated_at,
  coalesce(jsonb_agg(distinct category) filter (where category is not null), '[]'::jsonb) as categories
from public.channels;

-- ============ Grants ============
revoke all on public.discovery_queries, public.channels, public.channel_snapshots,
  public.videos, public.video_snapshots, public.channel_favorites,
  public.channel_metrics, public.niche_finder_summary
  from anon, authenticated;

grant select on public.channels, public.channel_snapshots, public.videos, public.video_snapshots,
  public.channel_metrics, public.niche_finder_summary to authenticated;
grant select, insert, update, delete on public.discovery_queries to authenticated;
grant select, insert, delete on public.channel_favorites to authenticated;

revoke all on function public.channel_status(numeric, numeric, integer, timestamptz, text) from public, anon;
grant execute on function public.channel_status(numeric, numeric, integer, timestamptz, text) to authenticated;
