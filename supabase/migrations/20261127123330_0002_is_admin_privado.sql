-- JÁ APLICADA no projeto hsfpmimffnwzvnajkxkm em 2026-11-27.
-- Arquivo apenas para registro/versionamento. NÃO reaplicar.

create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

create or replace function private.is_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role = 'admin'
  );
$$;
revoke all on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

create or replace function public.protect_profile_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role
     and auth.uid() is not null
     and not private.is_admin() then
    raise exception 'Apenas administradores podem alterar papéis.';
  end if;
  return new;
end;
$$;
revoke all on function public.protect_profile_role() from public, anon, authenticated;

drop policy if exists "profiles: ler o próprio ou admin lê todos" on public.profiles;
create policy "profiles: ler o próprio ou admin lê todos"
  on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists "profiles: editar o próprio ou admin edita todos" on public.profiles;
create policy "profiles: editar o próprio ou admin edita todos"
  on public.profiles for update to authenticated
  using (id = (select auth.uid()) or (select private.is_admin()))
  with check (id = (select auth.uid()) or (select private.is_admin()));

drop policy if exists "quota: admin lê" on public.api_quota_log;
create policy "quota: admin lê" on public.api_quota_log for select to authenticated
  using ((select private.is_admin()));
drop policy if exists "quota: admin registra" on public.api_quota_log;
create policy "quota: admin registra" on public.api_quota_log for insert to authenticated
  with check ((select private.is_admin()));

drop function if exists public.is_admin();
