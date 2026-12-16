-- Fase 5A (ajuste): afirmações marcadas como "opinião" ficam só sinalizadas e não travam o Selo,
-- exceto números e datas (fato verificável: "opinião" nesses conta como pendente).
-- Só troca a condição dentro da função originality_seal (sem DROP/DELETE).
do $$
declare
  def text := pg_get_functiondef('public.originality_seal(bigint)'::regprocedure);
  old_txt text := $q$count(*) filter (where i->>'status' = 'lote' and (i->>'tipo' in ('numero', 'data', 'pessoa') or i->>'risco' <> 'baixo'))$q$;
  new_txt text := $q$count(*) filter (where (i->>'status' = 'lote' and (i->>'tipo' in ('numero', 'data', 'pessoa') or i->>'risco' <> 'baixo'))
                                   or (i->>'status' = 'opiniao' and i->>'tipo' in ('numero', 'data')))$q$;
begin
  if position(old_txt in def) = 0 then
    raise exception 'originality_seal: trecho esperado não encontrado (função mudou?)';
  end if;
  execute replace(def, old_txt, new_txt);
end $$;
