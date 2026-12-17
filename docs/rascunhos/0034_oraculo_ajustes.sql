-- Oráculo: correções 1, 2 e 3 + risco "público regional". RASCUNHO (não aplicado).
-- Operações: UPDATE em 2 linhas de topics (só risk_flags, com WHERE) e troca de 2 trechos dentro de oracle_recompute
-- (CREATE OR REPLACE via replace do texto da função). Nenhum DROP, nenhum DELETE.

-- 3) riscos novos nos subtemas (UPDATE com WHERE; muda exatamente 2 linhas)
update public.topics set risk_flags = risk_flags || '["feito_para_criancas"]'::jsonb
 where slug = 'infantil_3d' and not (risk_flags ? 'feito_para_criancas');                       -- << UPDATE (1 linha)
update public.topics set risk_flags = risk_flags || '["publico_regional"]'::jsonb
 where slug = 'historia_india' and not (risk_flags ? 'publico_regional');                       -- << UPDATE (1 linha)

do $$
declare
  def text := pg_get_functiondef('public.oracle_recompute(uuid)'::regprocedure);
  -- 1) monetização: percentil 25 das views dos vídeos do tema em canais novos (com e sem outlier: todos os vídeos
  --    coletados desses canais), e no máximo 50 mil views por vídeo na conta
  a1 text := $q$      percentile_cont(0.5) within group (order by b.channel_median_views) filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))) mediana_canal_novos,$q$;
  b1 text := $q$      (select least(50000, percentile_cont(0.25) within group (order by v.view_count))
         from public.videos v
        where v.channel_id in (select distinct b2.channel_id from base b2
                                where b2.topic_id = tp.id and b2.fora
                                  and b2.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180)))
          and v.view_count is not null and v.duration_s >= 480) mediana_canal_novos,$q$;
  -- 2) vídeo longo: premia 8 a 60 min; só penaliza acima de 60 min
  a2 text := $q$      avg(case when b.duration_s between 480 and 1200 then 1.0 else 0.0 end) filter (where b.fora) pct_8_20,$q$;
  b2 text := $q$      avg(case when b.duration_s between 480 and 3600 then 1.0 else 0.0 end) filter (where b.fora) pct_8_20,$q$;
  a3 text := $q$           else 100 * coalesce(r.pct_8_20, 0) * case when r.dur_med between 480 and 1200 then 1 else 0.7 end end d_val,$q$;
  b3 text := $q$           else 100 * coalesce(r.pct_8_20, 0) * case when r.dur_med between 480 and 3600 then 1 else 0.7 end end d_val,$q$;
  -- 3) os riscos novos contam no desconto
  a4 text := $q$                      where f in ('pessoa_real_viva', 'anunciantes', 'conteudo_reutilizado', 'direitos_autorais', 'moda_passageira'))$q$;
  b4 text := $q$                      where f in ('pessoa_real_viva', 'anunciantes', 'conteudo_reutilizado', 'direitos_autorais', 'moda_passageira',
                                  'feito_para_criancas', 'publico_regional'))$q$;
begin
  if position(a1 in def) = 0 or position(a2 in def) = 0 or position(a3 in def) = 0 or position(a4 in def) = 0 then
    raise exception 'oracle_recompute: trecho esperado não encontrado (função mudou?)';
  end if;
  execute replace(replace(replace(replace(def, a1, b1), a2, b2), a3, b3), a4, b4);
end $$;
-- o nome do campo pct_8_20 continua por compatibilidade; no JSON o rótulo passa a ser "pct_8_60min" (troca abaixo)
do $$
declare def text := pg_get_functiondef('public.oracle_recompute(uuid)'::regprocedure);
begin
  execute replace(def, $q$'pct_8_20min'$q$, $q$'pct_8_60min'$q$);
end $$;
