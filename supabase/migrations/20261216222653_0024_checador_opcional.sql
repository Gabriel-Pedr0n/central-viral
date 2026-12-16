-- Checador de Fatos opcional por produção. Só aditiva: coluna nova e troca de trechos dentro de originality_seal.
-- fact_check_required: null = padrão (ligado em produção documental, desligado nas demais); true/false = escolha do usuário.
-- Desligado: fatos pendentes não travam o Selo nem o .zip; o Selo devolve aviso ("N afirmações não checadas").
alter table public.productions add column if not exists fact_check_required boolean;

do $$
declare
  def text := pg_get_functiondef('public.originality_seal(bigint)'::regprocedure);
  a1 text := $q$ok boolean; blk boolean; det text;$q$;
  b1 text := $q$ok boolean; blk boolean; det text; avisos text[] := '{}'; obrig boolean;$q$;
  a2 text := $q$  items := items || jsonb_build_object('id', 'fatos', 'nome', 'Fatos com fonte', 'peso', 15, 'ok', ok, 'bloqueia', not ok, 'detalhe', det);$q$;
  b2 text := $q$  obrig := coalesce(p.fact_check_required, p.documental, false);
  if not obrig and not ok then
    motivos := motivos[1:coalesce(array_length(motivos, 1), 1) - 1];
    avisos := array_append(avisos, (replace(replace(det, 'sem fonte', 'não checadas'), 'rode o Checador de Fatos', 'checagem de fatos não feita'))::text);
    det := det || ' (Checador não obrigatório: não trava)';
    ok := true;
  end if;
  items := items || jsonb_build_object('id', 'fatos', 'nome', 'Fatos com fonte', 'peso', 15, 'ok', ok, 'bloqueia', not ok, 'detalhe', det, 'aviso', not obrig and det like '%não trava%');$q$;
  a3 text := $q$'cenas_ia', v_ai,$q$;
  b3 text := $q$'cenas_ia', v_ai, 'avisos', to_jsonb(avisos), 'checador_obrigatorio', coalesce(p.fact_check_required, p.documental, false),$q$;
begin
  if position(a1 in def) = 0 or position(a2 in def) = 0 or position(a3 in def) = 0 then
    raise exception 'originality_seal: trecho esperado não encontrado (função mudou?)';
  end if;
  execute replace(replace(replace(def, a1, b1), a2, b2), a3, b3);
end $$;
