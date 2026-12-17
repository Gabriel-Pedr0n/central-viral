-- Selo: conta as imagens da web (busca no Google Imagens, origem "web", sem licença conferida) num campo próprio,
-- `web_sem_licenca`. Não trava o Selo: o portal só mostra o aviso amarelo. Separado de `avisos` (que é só de fatos e
-- alimenta o "publicado sem checagem" do pacote e da Fila). Só troca um trecho dentro da função (sem DROP).
do $$
declare
  def text := pg_get_functiondef('public.originality_seal(bigint)'::regprocedure);
  a1 text := $q$'checador_obrigatorio', coalesce(p.fact_check_required, p.documental, false),$q$;
  b1 text := $q$'checador_obrigatorio', coalesce(p.fact_check_required, p.documental, false),
    'web_sem_licenca', (select count(*) from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s
                         where coalesce(s->'media'->>'path', '') <> '' and s->'media'->>'source_type' = 'web'),$q$;
begin
  if position(a1 in def) = 0 then raise exception 'originality_seal: trecho esperado não encontrado (função mudou?)'; end if;
  execute replace(def, a1, b1);
end $$;
