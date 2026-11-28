-- JÁ APLICADA no projeto hsfpmimffnwzvnajkxkm em 2026-11-27.
-- Arquivo apenas para registro/versionamento. NÃO reaplicar.

do $$ begin
  create type public.app_role as enum ('admin', 'membro');
exception when duplicate_object then null; end $$;

create or replace function public.set_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create table if not exists public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  email         text,
  display_name  text,
  role          public.app_role not null default 'membro',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
comment on table public.profiles is 'Perfil de cada usuário (papel admin/membro).';

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;
revoke all on function public.is_admin() from public;
grant execute on function public.is_admin() to authenticated;

create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_role public.app_role;
begin
  if exists (select 1 from public.profiles) then
    v_role := 'membro';
  else
    v_role := 'admin';
  end if;
  insert into public.profiles (id, email, display_name, role)
  values (
    new.id, new.email,
    coalesce(new.raw_user_meta_data ->> 'display_name', split_part(new.email, '@', 1)),
    v_role
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role
     and auth.uid() is not null
     and not public.is_admin() then
    raise exception 'Apenas administradores podem alterar papéis.';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_protect_role on public.profiles;
create trigger trg_profiles_protect_role
  before update on public.profiles
  for each row execute function public.protect_profile_role();

alter table public.profiles enable row level security;

drop policy if exists "profiles: ler o próprio ou admin lê todos" on public.profiles;
create policy "profiles: ler o próprio ou admin lê todos"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

drop policy if exists "profiles: editar o próprio ou admin edita todos" on public.profiles;
create policy "profiles: editar o próprio ou admin edita todos"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()))
  with check (id = (select auth.uid()) or (select public.is_admin()));

create table if not exists public.settings (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  key         text not null,
  value       jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint settings_user_key_unique unique (user_id, key),
  constraint settings_key_format check (key ~ '^[a-z0-9_.]{2,64}$')
);
comment on table public.settings is 'Preferências por usuário (sem segredos).';

drop trigger if exists trg_settings_updated_at on public.settings;
create trigger trg_settings_updated_at
  before update on public.settings
  for each row execute function public.set_updated_at();

alter table public.settings enable row level security;

drop policy if exists "settings: dono lê" on public.settings;
create policy "settings: dono lê" on public.settings for select to authenticated
  using (user_id = (select auth.uid()));
drop policy if exists "settings: dono cria" on public.settings;
create policy "settings: dono cria" on public.settings for insert to authenticated
  with check (user_id = (select auth.uid()));
drop policy if exists "settings: dono edita" on public.settings;
create policy "settings: dono edita" on public.settings for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
drop policy if exists "settings: dono apaga" on public.settings;
create policy "settings: dono apaga" on public.settings for delete to authenticated
  using (user_id = (select auth.uid()));

create table if not exists public.api_quota_log (
  id          bigint generated always as identity primary key,
  user_id     uuid references auth.users (id) on delete set null,
  day         date not null default ((now() at time zone 'America/Los_Angeles')::date),
  api         text not null default 'youtube_data_v3',
  operation   text not null,
  units       integer not null check (units >= 0),
  source      text not null default 'collector'
              check (source in ('collector', 'engine', 'edge', 'portal', 'manual')),
  meta        jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
comment on table public.api_quota_log is
  'Log de cota. O dia segue o fuso do Pacífico porque a cota do YouTube zera à meia-noite PT.';
create index if not exists api_quota_log_day_api_idx on public.api_quota_log (day, api);

alter table public.api_quota_log enable row level security;

drop policy if exists "quota: admin lê" on public.api_quota_log;
create policy "quota: admin lê" on public.api_quota_log for select to authenticated
  using ((select public.is_admin()));
drop policy if exists "quota: admin registra" on public.api_quota_log;
create policy "quota: admin registra" on public.api_quota_log for insert to authenticated
  with check ((select public.is_admin()));

create or replace view public.api_quota_daily
with (security_invoker = true) as
select
  day, api,
  sum(units)::int as units_used,
  case when api = 'youtube_data_v3' then 10000 end as daily_limit,
  case when api = 'youtube_data_v3' then round(100.0 * sum(units) / 10000, 1) end as pct_used,
  count(*)::int as calls
from public.api_quota_log
group by day, api;
comment on view public.api_quota_daily is 'Gasto de cota por dia/API (respeita o RLS da tabela base).';

revoke all on public.profiles, public.settings, public.api_quota_log from anon;
revoke all on public.api_quota_daily from anon;
grant select, update on public.profiles to authenticated;
grant select, insert, update, delete on public.settings to authenticated;
grant select, insert on public.api_quota_log to authenticated;
grant select on public.api_quota_daily to authenticated;

revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.protect_profile_role() from public, anon, authenticated;
revoke all on function public.set_updated_at() from public, anon, authenticated;
revoke execute on function public.is_admin() from anon;
