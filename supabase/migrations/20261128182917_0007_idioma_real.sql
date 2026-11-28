-- Idioma real do canal: mais frequente entre os vídeos (defaultAudioLanguage, depois defaultLanguage),
-- caindo para o defaultLanguage do canal e, por último, para o idioma da busca (channels.lang).
-- Sem DROP: só colunas novas e views recriadas com create or replace (mesmas colunas, nova fórmula).

alter table public.videos
  add column if not exists audio_language text,
  add column if not exists default_language text;
comment on column public.videos.audio_language is 'snippet.defaultAudioLanguage do YouTube (ex.: en, hi, pt-BR).';
comment on column public.videos.default_language is 'snippet.defaultLanguage do YouTube (idioma do título/descrição).';

-- "pt-BR" -> "pt", "es_419" -> "es"; ignora códigos sem idioma
create or replace function public.lang_primary(p text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p is null or btrim(p) = '' then null
    when lower(split_part(replace(btrim(p), '_', '-'), '-', 1)) in ('zxx', 'und', 'mul', 'mis') then null
    else lower(split_part(replace(btrim(p), '_', '-'), '-', 1))
  end;
$$;

create or replace view public.channel_languages
with (security_invoker = true) as
select
  c.id as channel_id,
  coalesce(m.top_lang, public.lang_primary(c.default_language), c.lang) as lang,
  case
    when m.top_lang is not null then 'videos'
    when public.lang_primary(c.default_language) is not null then 'canal'
    else 'busca'
  end as lang_source
from public.channels c
left join lateral (
  select mode() within group (order by x.l) as top_lang
  from (
    select coalesce(public.lang_primary(v.audio_language), public.lang_primary(v.default_language)) as l
    from public.videos v
    where v.channel_id = c.id
  ) x
  where x.l is not null
) m on true;
comment on view public.channel_languages is
  'Idioma do canal: mais frequente nos vídeos > defaultLanguage do canal > idioma da busca. lang_source diz de onde veio.';

create or replace view public.video_outliers
with (security_invoker = true) as
with base as (
  select
    v.id, v.title, v.thumbnail_url, v.duration_s, v.is_short, v.published_at,
    v.view_count, v.like_count, v.comment_count, v.channel_id,
    c.title as channel_title, c.thumbnail_url as channel_thumbnail_url,
    c.subscriber_count, c.hidden_subscriber_count, cl.lang,
    c.category as theme, cc.yt_category
  from public.videos v
  join public.channels c on c.id = v.channel_id
  left join public.channel_categories cc on cc.channel_id = c.id
  left join public.channel_languages cl on cl.channel_id = c.id
  where c.excluded_reason is null
    and c.yt_status = 'active'
    and v.view_count is not null
    and v.duration_s > 0
),
med as (
  select channel_id, is_short,
         percentile_cont(0.5) within group (order by view_count) as median_views,
         count(*)::int as sample_size
  from base
  group by channel_id, is_short
)
select
  b.*,
  case when b.is_short then 'shorts' else 'long' end as format,
  round(m.median_views)::bigint as channel_median_views,
  m.sample_size,
  round(b.view_count / nullif(m.median_views, 0)::numeric, 1) as multiplier,
  greatest(0, floor(extract(epoch from now() - b.published_at) / 86400))::int as days_ago,
  round(b.view_count / greatest(1, extract(epoch from now() - b.published_at) / 86400))::bigint as views_per_day,
  exists (
    select 1 from public.saved_ideas s
    where s.video_id = b.id and s.user_id = (select auth.uid())
  ) as is_saved
from base b
join med m on m.channel_id = b.channel_id and m.is_short = b.is_short
where m.sample_size >= 5 and m.median_views > 0;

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
      c.id, c.title, c.handle, c.thumbnail_url, c.country, cl.lang, c.category, cc.yt_category, c.format_summary,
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
    left join public.channel_categories cc on cc.channel_id = c.id
    left join public.channel_languages cl on cl.channel_id = c.id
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
    cross join lateral (
      select
        case
          when s2.t - s7.t >= interval '18 hours'
            then (s2.v - s7.v)::numeric / (extract(epoch from s2.t - s7.t) / 86400)
          else c.view_count::numeric / m.days_posting
        end as vpd,
        case when s2.t - s7.t >= interval '18 hours' then 'historico' else 'media_vida' end as basis
    ) vpd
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
    where c.excluded_reason is null
  ) b
) s;

create or replace view public.niche_finder_summary
with (security_invoker = true) as
select
  count(*) filter (where c.yt_status = 'active')::int as channels,
  count(*) filter (where c.yt_status = 'active' and c.first_seen_at >= now() - interval '7 days')::int as new_this_week,
  max(c.last_checked_at) as updated_at,
  coalesce(jsonb_agg(distinct cc.yt_category) filter (where cc.yt_category is not null), '[]'::jsonb) as categories,
  coalesce(jsonb_agg(distinct cl.lang) filter (where cl.lang is not null), '[]'::jsonb) as languages
from public.channels c
left join public.channel_categories cc on cc.channel_id = c.id
left join public.channel_languages cl on cl.channel_id = c.id
where c.excluded_reason is null;

revoke all on public.channel_languages from anon, authenticated;
grant select on public.channel_languages to authenticated;
revoke all on function public.lang_primary(text) from public, anon;
grant execute on function public.lang_primary(text) to authenticated;
