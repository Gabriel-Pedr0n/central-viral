-- 0042 (RASCUNHO, NÃO APLICAR sem o ok do usuário): protege no banco as imagens de IA (pagas) das cenas.
-- Vale para qualquer gravação de productions.scenes (portal, Edge, motor ou tela com cópia antiga). Só imagens de IA
-- (media.source_type = 'ia'); upload e web seguem como hoje. Nenhum dado é apagado.
--  a) a cena chega SEM imagem, sem reaproveitamento e com a MESMA frase, e a imagem de IA não foi para o histórico
--     → a referência volta para a cena (era uma gravação a partir de cópia antiga);
--  b) a cena chega sem imagem mas a FRASE MUDOU (ou passou a reaproveitar outra cena)
--     → a imagem não volta para a cena: vai para publish.imagens_reserva (fundo de thumb ou reaproveitar depois);
--  c) a imagem de IA foi trocada por outra sem ir para o histórico → a antiga entra em media_hist da cena;
--  d) a cena sumiu do roteiro levando imagem de IA → a imagem vai para publish.imagens_reserva.
-- e) inserir/remover cena no meio renumera os idx: imagem que continua em alguma cena (ou no histórico) não é tocada.
-- Remover de propósito continua possível: o portal põe a imagem em media_hist antes (já faz isso desde a B2).
create or replace function public.productions_protege_midia()
returns trigger language plpgsql set search_path = public as $$
declare
  presentes text[];
  n jsonb; o jsonb; novo jsonb := '[]'::jsonb; hist jsonb; p text;
  reserva jsonb := coalesce(new.publish -> 'imagens_reserva', '[]'::jsonb); reserva0 jsonb;
begin
  if old.scenes is null or new.scenes is null then return new; end if;
  reserva0 := reserva;
  -- caminhos que continuam em alguma cena (imagem atual ou histórico): cena só mudou de número, nada a proteger
  select coalesce(array_agg(x), '{}') into presentes from (
    select value -> 'media' ->> 'path' x from jsonb_array_elements(new.scenes) where value -> 'media' ->> 'path' is not null
    union select h ->> 'path' from jsonb_array_elements(new.scenes) c, jsonb_array_elements(coalesce(c.value -> 'media_hist', '[]'::jsonb)) h) q;
  for n in select value from jsonb_array_elements(new.scenes) loop
    o := null;
    select value into o from jsonb_array_elements(old.scenes) where value ->> 'idx' = n ->> 'idx' limit 1;
    p := o -> 'media' ->> 'path';
    if p is not null and o -> 'media' ->> 'source_type' = 'ia' and coalesce(n -> 'media' ->> 'path', '') <> p and not (p = any(presentes)) then
      hist := coalesce(n -> 'media_hist', '[]'::jsonb);
      if not exists (select 1 from jsonb_array_elements(hist) h where h ->> 'path' = p) then
        if coalesce(n -> 'media' ->> 'path', '') = '' then
          if coalesce(n ->> 'reuse_of', '') = '' and coalesce(n ->> 'frase', '') = coalesce(o ->> 'frase', '') then
            n := jsonb_set(n, '{media}', o -> 'media');                                                            -- (a)
          elsif not exists (select 1 from jsonb_array_elements(reserva) r where r ->> 'path' = p) then
            reserva := reserva || jsonb_build_array((o -> 'media') || jsonb_build_object(
              'cena_antiga', o -> 'idx', 'guardada_em', now(),
              'motivo', case when coalesce(n ->> 'reuse_of', '') <> '' then 'a cena passou a reaproveitar outra' else 'a frase da cena mudou' end));  -- (b)
          end if;
        else
          n := jsonb_set(n, '{media_hist}', hist || jsonb_build_array((o -> 'media') || jsonb_build_object('substituida_em', now())));  -- (c)
        end if;
      end if;
    end if;
    novo := novo || jsonb_build_array(n);
  end loop;
  for o in select value from jsonb_array_elements(old.scenes) x
           where value -> 'media' ->> 'source_type' = 'ia' and value -> 'media' ->> 'path' is not null
             and not exists (select 1 from jsonb_array_elements(new.scenes) y where y.value ->> 'idx' = x.value ->> 'idx')
             and not ((value -> 'media' ->> 'path') = any(presentes)) loop
    if not exists (select 1 from jsonb_array_elements(reserva) r where r ->> 'path' = o -> 'media' ->> 'path') then
      reserva := reserva || jsonb_build_array((o -> 'media') || jsonb_build_object(
        'cena_antiga', o -> 'idx', 'guardada_em', now(), 'motivo', 'a cena não existe mais'));            -- (d)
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
