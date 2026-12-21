-- 0043 (RASCUNHO, NÃO APLICAR sem o ok do usuário): contador de regerações de imagem de IA por cena (B4).
-- Só aditiva. A cena é identificada pela produção + hash da frase (o mesmo hash do nome do arquivo, Edge imagem v3),
-- então o contador acompanha a cena mesmo se ela mudar de número; frase nova = cena nova = contador novo.
-- Só a Edge "imagem" (service_role) grava; o dono só lê. Máximo de 3 REGERAÇÕES por cena: a primeira geração não conta
-- (a Edge só chama image_regen_take quando a cena já tem ou já teve imagem de IA; se a chamada paga falhar antes de
-- gerar a imagem, a Edge devolve a regeração com image_regen_release).
create table if not exists public.image_regens (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  production_id bigint not null references public.productions(id) on delete cascade,
  frase_hash text not null check (frase_hash ~ '^[0-9a-f]{8}$'),
  regens int not null default 0 check (regens between 0 and 3),
  updated_at timestamptz not null default now(),
  primary key (production_id, frase_hash)
);
alter table public.image_regens enable row level security;
create policy image_regens_read on public.image_regens for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete on public.image_regens from anon, authenticated;

-- Reserva uma regeração (chamada pela Edge ANTES da chamada paga). Trava a linha; recusa a partir da 3ª.
create or replace function public.image_regen_take(p_user uuid, p_production bigint, p_frase_hash text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  insert into image_regens(user_id, production_id, frase_hash) values (p_user, p_production, p_frase_hash)
    on conflict (production_id, frase_hash) do nothing;
  select regens into n from image_regens where production_id = p_production and frase_hash = p_frase_hash and user_id = p_user for update;
  if n is null then raise exception 'cena não encontrada'; end if;
  if n >= 3 then raise exception 'limite de 3 regerações nesta cena: envie uma imagem própria ou altere a frase da cena'; end if;
  update image_regens set regens = n + 1, updated_at = now() where production_id = p_production and frase_hash = p_frase_hash;
  return n + 1;
end $$;
revoke all on function public.image_regen_take(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.image_regen_take(uuid, bigint, text) to service_role;

-- Devolve uma regeração (chamada pela Edge quando a chamada paga falha antes de gerar a imagem). Nunca fica abaixo de 0.
create or replace function public.image_regen_release(p_user uuid, p_production bigint, p_frase_hash text)
returns int language plpgsql security definer set search_path = public as $$
declare n int;
begin
  update image_regens set regens = greatest(regens - 1, 0), updated_at = now()
    where production_id = p_production and frase_hash = p_frase_hash and user_id = p_user
    returning regens into n;
  return coalesce(n, 0);
end $$;
revoke all on function public.image_regen_release(uuid, bigint, text) from public, anon, authenticated;
grant execute on function public.image_regen_release(uuid, bigint, text) to service_role;
