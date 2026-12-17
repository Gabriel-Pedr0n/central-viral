-- Fase 5B.3: Fila de postagem e Mural de Resultados. Só aditiva.
-- A fila só aceita produções com o Selo aprovado (conferido no banco por gatilho). Postagem é manual: o usuário cola o
-- endereço do vídeo e o banco valida o id (11 caracteres). O coletor (GitHub Actions) lê os postados por 90 dias.

create table if not exists public.post_queue (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id bigint not null references public.productions (id) on delete cascade,
  channel_id    bigint references public.my_channels (id) on delete set null,
  platform      text not null default 'youtube' check (platform in ('youtube')),
  format        text not null default 'long' check (format in ('long', 'shorts')),
  status        text not null default 'pronto' check (status in ('pronto', 'agendado', 'postado', 'cancelado')),
  title         text check (title is null or length(title) <= 100),
  sem_checagem  boolean not null default false,       -- entrou com o Checador desligado e afirmações não checadas
  suggested_at  timestamptz,
  suggested_why jsonb,                                -- {origem: canal|nicho|padrao, forca, amostra, texto}
  scheduled_at  timestamptz,
  posted_at     timestamptz,
  post_url      text check (post_url is null or length(post_url) <= 300),
  video_id      text check (video_id is null or video_id ~ '^[A-Za-z0-9_-]{11}$'),
  track_until   timestamptz,                          -- postado + 90 dias: depois disso o coletor para
  notes         text check (notes is null or length(notes) <= 1000),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  check (status <> 'postado' or (video_id is not null and posted_at is not null))
);
create unique index if not exists post_queue_one_active on public.post_queue (production_id) where status <> 'cancelado';
create index if not exists post_queue_user_idx on public.post_queue (user_id, status);
create index if not exists post_queue_track_idx on public.post_queue (track_until) where status = 'postado';

create table if not exists public.post_snapshots (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  queue_id   bigint not null references public.post_queue (id) on delete cascade,
  video_id   text not null,
  taken_at   timestamptz not null default now(),
  day        int not null check (day >= 0),           -- dias desde a postagem
  views      bigint,
  likes      bigint,
  comments   bigint
);
create index if not exists post_snapshots_queue_idx on public.post_snapshots (queue_id, taken_at);
create index if not exists post_snapshots_user_idx on public.post_snapshots (user_id);

alter table public.post_queue enable row level security;
alter table public.post_snapshots enable row level security;
create policy "post_queue: dono" on public.post_queue for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "post_snapshots: dono lê" on public.post_snapshots for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.post_queue from anon, authenticated;
revoke all on public.post_snapshots from anon, authenticated;
grant select, insert, update on public.post_queue to authenticated;
grant select on public.post_snapshots to authenticated;   -- quem grava as leituras é o coletor (service_role)

-- Endereço do YouTube -> id do vídeo (código; null se não reconhecer)
create or replace function public.youtube_video_id(p_url text) returns text
language sql immutable set search_path = '' as $$
  select coalesce(
    substring(p_url from '(?:youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|live/|embed/)|youtu\.be/)([A-Za-z0-9_-]{11})(?:[^A-Za-z0-9_-]|$)'),
    case when p_url ~ '^[A-Za-z0-9_-]{11}$' then p_url end)
$$;

-- Gatilho: Selo obrigatório para entrar; validação do endereço ao marcar como postado
create or replace function public.post_queue_guard() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  seal jsonb;
begin
  if tg_op = 'INSERT' then
    seal := public.originality_seal(new.production_id);
    if seal is null then raise exception 'produção não encontrada'; end if;
    if coalesce((seal->>'aprovado')::boolean, false) is not true then
      raise exception 'só entra na fila com o Selo aprovado: %', coalesce(seal->>'resumo', '');
    end if;
    new.sem_checagem := not coalesce((seal->>'checador_obrigatorio')::boolean, true)
                        and jsonb_array_length(coalesce(seal->'avisos', '[]'::jsonb)) > 0;
    select p.channel_id, case when p.format = 'shorts' then 'shorts' else 'long' end
      into new.channel_id, new.format from public.productions p where p.id = new.production_id;
  end if;
  if new.status = 'postado' and (tg_op = 'INSERT' or old.status is distinct from 'postado' or new.post_url is distinct from old.post_url) then
    new.video_id := public.youtube_video_id(new.post_url);
    if new.video_id is null then raise exception 'endereço do YouTube inválido: cole o link do vídeo (watch, shorts ou youtu.be)'; end if;
    new.posted_at := coalesce(new.posted_at, now());
    new.track_until := new.posted_at + interval '90 days';
  end if;
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists post_queue_guard on public.post_queue;
create trigger post_queue_guard before insert or update on public.post_queue
  for each row execute function public.post_queue_guard();

-- Horário sugerido (código): canal -> nicho ("fraca") -> 18h. Sempre diz a origem.
create or replace function public.post_suggest_time(p_channel bigint) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  yt text; insp text; cat text; v_lang text;
  h int; n int; origem text := 'padrao'; forca text := 'padrão'; texto text;
  quando timestamptz;
begin
  if p_channel is not null then
    select mc.yt_channel_id, mc.inspiration_channel_id, coalesce(mc.lang, 'pt') into yt, insp, v_lang
      from public.my_channels mc where mc.id = p_channel;
  end if;
  -- 1) canal: hora (Brasília) em que os vídeos do próprio canal renderam mais em relação à mediana dele
  if yt is not null then
    with v as (
      select extract(hour from v.published_at at time zone 'America/Sao_Paulo')::int hr, v.view_count::numeric vc
        from public.videos v where v.channel_id = yt and v.published_at > now() - interval '365 days' and v.view_count is not null),
    med as (select percentile_cont(0.5) within group (order by vc) m, count(*) c from v),
    best as (select hr, avg(vc / nullif((select m from med), 0)) r, count(*) k from v group by hr having count(*) >= 2 order by 2 desc nulls last limit 1)
    select best.hr, (select c from med) into h, n from best;
    if h is not null and n >= 5 then
      origem := 'canal'; forca := case when n >= 10 then 'boa' else 'média' end;
      texto := format('do seu canal: %s vídeos do último ano; às %sh eles renderam mais que a mediana', n, h);
    else h := null; end if;
  end if;
  -- 2) nicho: vídeos em português que estouraram (2x+) no tema do canal de inspiração, últimos 90 dias
  if h is null and insp is not null then
    select c.category into cat from public.channels c where c.id = insp;
    if cat is not null then
      select hr, k into h, n from (
        select extract(hour from o.published_at at time zone 'America/Sao_Paulo')::int hr, count(*) k, sum(o.multiplier) s
          from public.video_outliers o
         where o.theme = cat and o.lang = v_lang and o.multiplier >= 2 and o.published_at > now() - interval '90 days'
         group by 1 order by s desc limit 1) z;
      select count(*) into n from public.video_outliers o
       where o.theme = cat and o.lang = v_lang and o.multiplier >= 2 and o.published_at > now() - interval '90 days';
      if h is not null and n >= 5 then
        origem := 'nicho'; forca := 'fraca';
        texto := format('do nicho (fraca): %s vídeos que estouraram no tema "%s"; a hora mais comum foi %sh', n, cat, h);
      else h := null; end if;
    end if;
  end if;
  -- 3) padrão
  if h is null then
    h := 18; n := 0;
    texto := 'padrão: 18h (sem histórico do canal nem do nicho)';
  end if;
  quando := (date_trunc('day', now() at time zone 'America/Sao_Paulo') + make_interval(hours => h)) at time zone 'America/Sao_Paulo';
  if quando < now() + interval '1 hour' then quando := quando + interval '1 day'; end if;
  return jsonb_build_object('quando', quando, 'hora', h, 'origem', origem, 'forca', forca, 'amostra', n, 'texto', texto);
end $$;

-- Mural de Resultados: views no dia 1, 7, 30 e 90 (primeira leitura no dia N, até 3 dias depois) e a mediana do canal
create or replace view public.post_results with (security_invoker = true) as
select q.id, q.user_id, q.production_id, q.channel_id, q.format, q.title, q.video_id, q.post_url, q.posted_at, q.track_until,
       q.sem_checagem, mc.name channel_name,
       (select s.views from public.post_snapshots s where s.queue_id = q.id and s.day between 1 and 3 order by s.day, s.taken_at limit 1) views_d1,
       (select s.views from public.post_snapshots s where s.queue_id = q.id and s.day between 7 and 9 order by s.day, s.taken_at limit 1) views_d7,
       (select s.views from public.post_snapshots s where s.queue_id = q.id and s.day between 30 and 32 order by s.day, s.taken_at limit 1) views_d30,
       (select s.views from public.post_snapshots s where s.queue_id = q.id and s.day between 90 and 92 order by s.day, s.taken_at limit 1) views_d90,
       (select s.views from public.post_snapshots s where s.queue_id = q.id order by s.taken_at desc limit 1) views_last,
       (select max(s.taken_at) from public.post_snapshots s where s.queue_id = q.id) last_at,
       -- mediana do canal: views totais dos vídeos do canal no YouTube (sem contar este)
       (select percentile_cont(0.5) within group (order by v.view_count) from public.videos v
         where v.channel_id = mc.yt_channel_id and v.id is distinct from q.video_id and v.view_count is not null) channel_median
  from public.post_queue q
  left join public.my_channels mc on mc.id = q.channel_id
 where q.status = 'postado';
grant select on public.post_results to authenticated;
