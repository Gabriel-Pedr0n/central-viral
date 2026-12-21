-- 0042 (RASCUNHO, NÃO APLICAR sem o ok do usuário): protege no banco as imagens de IA (pagas) das cenas.
-- Qualquer gravação de productions.scenes (portal, Edge, motor, tela com cópia antiga) passa por aqui:
--  a) cena que tinha imagem de IA e chega SEM imagem e sem reaproveitamento, sem a imagem no histórico
--     → a referência volta (era uma gravação a partir de cópia antiga);
--  b) cena cuja imagem de IA foi trocada por outra sem ir para o histórico → a antiga entra em media_hist;
--  c) cena que sumiu do roteiro levando imagem de IA → a imagem vai para publish.imagens_reserva (nada se perde).
-- Remover de propósito continua possível: o portal põe a imagem em media_hist antes (já faz isso desde a B2).
-- Só imagens de IA (media.source_type = 'ia'); upload/web seguem como hoje. Nenhum dado é apagado.
create or replace function public.productions_protege_midia()
returns trigger language plpgsql set search_path = public as $$
declare
  n jsonb; o jsonb; novo jsonb := '[]'::jsonb; hist jsonb; p text;
  reserva jsonb := coalesce(new.publish -> 'imagens_reserva', '[]'::jsonb); reserva0 jsonb;
begin
  if old.scenes is null or new.scenes is null then return new; end if;
  reserva0 := reserva;
  for n in select value from jsonb_array_elements(new.scenes) loop
    select value into o from jsonb_array_elements(old.scenes) where value ->> 'idx' = n ->> 'idx' limit 1;
    p := o -> 'media' ->> 'path';
    if p is not null and o -> 'media' ->> 'source_type' = 'ia' and coalesce(n -> 'media' ->> 'path', '') <> p then
      hist := coalesce(n -> 'media_hist', '[]'::jsonb);
      if not exists (select 1 from jsonb_array_elements(hist) h where h ->> 'path' = p) then
        if coalesce(n -> 'media' ->> 'path', '') = '' and n -> 'reuse_of' is null or n -> 'reuse_of' = 'null'::jsonb and coalesce(n -> 'media' ->> 'path', '') = '' then
          n := jsonb_set(n, '{media}', o -> 'media');                                                  -- (a)
        else
          n := jsonb_set(n, '{media_hist}', hist || jsonb_build_array((o -> 'media') || jsonb_build_object('substituida_em', now())));  -- (b)
        end if;
      end if;
    end if;
    novo := novo || jsonb_build_array(n);
  end loop;
  for o in select value from jsonb_array_elements(old.scenes) x
           where value -> 'media' ->> 'source_type' = 'ia' and value -> 'media' ->> 'path' is not null
             and not exists (select 1 from jsonb_array_elements(new.scenes) y where y.value ->> 'idx' = x.value ->> 'idx') loop
    if not exists (select 1 from jsonb_array_elements(reserva) r where r ->> 'path' = o -> 'media' ->> 'path') then
      reserva := reserva || jsonb_build_array((o -> 'media') || jsonb_build_object('cena_antiga', o -> 'idx', 'guardada_em', now()));   -- (c)
    end if;
  end loop;
  new.scenes := novo;
  if reserva <> reserva0 then new.publish := jsonb_set(coalesce(new.publish, '{}'::jsonb), '{imagens_reserva}', reserva); end if;
  return new;
end $$;

revoke all on function public.productions_protege_midia() from public, anon, authenticated;

do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'productions_protege_midia') then
    create trigger productions_protege_midia before update of scenes on public.productions
      for each row execute function public.productions_protege_midia();
  end if;
end $$;
