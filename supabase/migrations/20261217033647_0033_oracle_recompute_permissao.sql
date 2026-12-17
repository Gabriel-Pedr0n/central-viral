-- Oráculo: fecha a chamada sem login (anon) no oracle_recompute e restringe quem pode executar.
-- CREATE OR REPLACE da função + REVOKE/GRANT de permissão. Nenhum DROP, DELETE ou UPDATE.
create or replace function public.oracle_recompute(p_user uuid default auth.uid())
returns integer
language plpgsql security invoker set search_path = '' as $$
declare
  uid uuid := coalesce(p_user, auth.uid());
  w jsonb; amin jsonb; ret jsonb; cn jsonb; ypp jsonb; langs text[]; vmes numeric;
  n_ins integer;
begin
  -- sem login (anon): auth.uid() é nulo; só a service_role (coletor) pode chamar sem usuário logado
  if auth.uid() is null and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'sem permissão';
  end if;
  if uid is null then raise exception 'sem usuário'; end if;
  -- usuário logado só recalcula o próprio Oráculo
  if auth.uid() is not null and uid <> auth.uid() then
    raise exception 'sem permissão';
  end if;

  select s.value->'value' into w    from public.settings s where s.user_id = uid and s.key = 'oraculo.pesos';
  select s.value->'value' into amin from public.settings s where s.user_id = uid and s.key = 'oraculo.amostra_min';
  select s.value->'value' into ret  from public.settings s where s.user_id = uid and s.key = 'oraculo.retencao_suposta';
  select s.value->'value' into cn   from public.settings s where s.user_id = uid and s.key = 'oraculo.canal_novo';
  select s.value->'value' into ypp  from public.settings s where s.user_id = uid and s.key = 'ypp.requisitos';
  select coalesce((s.value->>'value')::numeric, 8) into vmes from public.settings s where s.user_id = uid and s.key = 'oraculo.videos_mes';
  vmes := coalesce(vmes, 8);
  select array(select jsonb_array_elements_text(s.value->'value')) into langs
    from public.settings s where s.user_id = uid and s.key = 'oraculo.idiomas_origem';

  with base as (   -- vídeo classificado + métricas públicas + canal
    select vt.topic_id, o.id, o.lang, o.multiplier, o.view_count, o.duration_s, o.published_at, o.channel_id,
           o.channel_median_views, o.subscriber_count, o.channel_published_at, vt.format, vt.real_person,
           c.video_count, (o.lang = any(langs)) as fora, (o.lang = 'pt') as pt
      from public.video_topics vt
      join public.video_outliers o on o.id = vt.video_id
      left join public.channels c on c.id = o.channel_id
     where vt.user_id = uid and vt.topic_id is not null
  ),
  t as (
    select tp.id topic_id, tp.risk_flags,
      -- a) demanda lá fora
      count(b.id) filter (where b.fora) n_out,
      percentile_cont(0.5) within group (order by b.multiplier) filter (where b.fora) mult_med,
      count(distinct b.lang) filter (where b.fora) n_langs,
      jsonb_agg(distinct b.lang) filter (where b.fora) langs,
      count(b.id) filter (where b.fora and b.published_at > now() - interval '30 days') n30,
      count(b.id) filter (where b.fora and b.published_at <= now() - interval '30 days') n60,
      -- b) prova de canal novo (< idade_max_dias e <= videos_max; "derivado" = muitos inscritos com poucos vídeos)
      count(distinct b.channel_id) filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))
            and coalesce(b.video_count, 0) <= coalesce((cn->>'videos_max')::int, 60)
            and not (coalesce(b.subscriber_count, 0) >= coalesce((cn->>'derivado_inscritos_min')::int, 50000) and coalesce(b.video_count, 0) <= coalesce((cn->>'derivado_videos_max')::int, 10))) n_new,
      count(distinct b.channel_id) filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))
            and coalesce(b.subscriber_count, 0) >= coalesce((cn->>'derivado_inscritos_min')::int, 50000) and coalesce(b.video_count, 0) <= coalesce((cn->>'derivado_videos_max')::int, 10)) n_derivado,
      percentile_cont(0.5) within group (order by extract(epoch from (b.published_at - b.channel_published_at)) / 86400)
        filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))) dias_ate_outlier,
      percentile_cont(0.5) within group (order by b.view_count) filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))) views_novos,
      percentile_cont(0.5) within group (order by b.channel_median_views) filter (where b.fora and b.channel_published_at > now() - make_interval(days => coalesce((cn->>'idade_max_dias')::int, 180))) mediana_canal_novos,
      -- c) oferta em português
      count(b.id) filter (where b.pt) n_pt,
      count(distinct b.channel_id) filter (where b.pt) canais_pt,
      count(b.id) filter (where b.pt and b.published_at > now() - interval '30 days') pt30,
      count(b.id) filter (where b.pt and b.published_at <= now() - interval '30 days') pt60,
      -- d) vídeo longo
      percentile_cont(0.5) within group (order by b.duration_s) filter (where b.fora) dur_med,
      avg(case when b.duration_s between 480 and 1200 then 1.0 else 0.0 end) filter (where b.fora) pct_8_20,
      -- f) formato dominante e g) pessoa viva
      mode() within group (order by b.format) filter (where b.fora) fmt,
      avg(case when b.real_person then 1.0 else 0.0 end) filter (where b.fora) pct_pessoa
    from public.topics tp
    left join base b on b.topic_id = tp.id
    where tp.user_id = uid and tp.status = 'aprovado' and not tp.blocked
    group by tp.id, tp.risk_flags
  ),
  raw as (
    select t.*,
      -- tendência: ritmo dos últimos 30 dias / ritmo dos 60 anteriores
      case when t.n60 > 0 then (t.n30 / 30.0) / (t.n60 / 60.0) end tendencia,
      case when t.pt60 > 0 then (t.pt30 / 30.0) / (t.pt60 / 60.0) end tendencia_pt,
      -- e) projeção (estimativa): vídeos/mês (settings oraculo.videos_mes) × views típicas de canal novo (mediana do canal) × duração × retenção
      case when coalesce(t.mediana_canal_novos, 0) > 0 and t.dur_med > 0 then
        vmes * t.mediana_canal_novos * (t.dur_med / 3600.0) end horas_mes_base
    from t
  ),
  sc as (
    select r.*,
      r.n_out * coalesce(r.mult_med, 0) * (1 + 0.2 * r.n_langs) * least(greatest(coalesce(r.tendencia, 1), 0.5), 2) a_raw,
      r.n_new / (1 + coalesce(r.dias_ate_outlier, 180) / 60.0) b_raw,
      r.n_out::numeric / (1 + r.n_pt + r.canais_pt) * case when coalesce(r.tendencia_pt, 0) > 1.5 and r.n_pt >= 5 then 0.7 else 1 end c_raw,
      case when r.dur_med is null then null
           else 100 * coalesce(r.pct_8_20, 0) * case when r.dur_med between 480 and 1200 then 1 else 0.7 end end d_val,
      case when r.horas_mes_base is null then null
           else (coalesce((ypp->>'horas_longo_12m')::numeric, 4000)) / nullif(r.horas_mes_base * coalesce((ret->>'medio')::numeric, 0.35), 0) end meses_medio,
      case r.fmt when 'imagens_narradas' then 100 when 'mapas_animados' then 80 when 'animacao_3d' then 70
                 when 'outro' then 50 when 'arquivo_real' then 40 when 'apresentador' then 30 else 50 end f_val,
      least(25, 8 * (select count(*) from jsonb_array_elements_text(r.risk_flags) f
                      where f in ('pessoa_real_viva', 'anunciantes', 'conteudo_reutilizado', 'direitos_autorais', 'moda_passageira'))
                 + 10 * coalesce(r.pct_pessoa, 0)) g_val
    from raw r
  ),
  pr as (   -- itens a, b, c viram 0–100 pela posição entre os temas
    select s.*,
      100 * percent_rank() over (order by s.a_raw) a_val,
      100 * percent_rank() over (order by s.b_raw) b_val,
      100 * percent_rank() over (order by s.c_raw) c_val,
      case when s.meses_medio is null then null else greatest(0, least(100, 100 * (12 - s.meses_medio) / 9)) end e_val
    from sc s
  ),
  fin as (
    select p.*,
      case when p.n_out >= coalesce((amin->>'alta')::int, 30) and p.n_new >= coalesce((amin->>'canais_novos_alta')::int, 3) then 'alta'
           when p.n_out >= coalesce((amin->>'media')::int, 15) and p.n_new >= coalesce((amin->>'canais_novos_min')::int, 1) then 'media'
           when p.n_out >= coalesce((amin->>'baixa')::int, 8) and p.n_new >= coalesce((amin->>'canais_novos_min')::int, 1) then 'baixa'
           else 'insuficiente' end conf,
      -- soma ponderada; sem dado em "e", o peso dele é dividido entre os outros (a soma é só dos itens com valor)
      (coalesce((w->>'canal_novo')::numeric, 25) * p.b_val + coalesce((w->>'demanda')::numeric, 20) * p.a_val
       + coalesce((w->>'lacuna')::numeric, 20) * p.c_val + coalesce((w->>'longo')::numeric, 10) * coalesce(p.d_val, 0)
       + coalesce((w->>'monetizacao')::numeric, 10) * coalesce(p.e_val, 0) + coalesce((w->>'viabilidade')::numeric, 10) * p.f_val)
      / nullif(coalesce((w->>'canal_novo')::numeric, 25) + coalesce((w->>'demanda')::numeric, 20) + coalesce((w->>'lacuna')::numeric, 20)
       + case when p.d_val is null then 0 else coalesce((w->>'longo')::numeric, 10) end
       + case when p.e_val is null then 0 else coalesce((w->>'monetizacao')::numeric, 10) end
       + coalesce((w->>'viabilidade')::numeric, 10), 0) bruto
    from pr p
  )
  insert into public.oracle_scores (user_id, topic_id, score, confidence, sample, items, weights, scenarios, langs)
  select uid, f.topic_id,
    case when f.conf = 'insuficiente' then null else round(greatest(0, f.bruto - least(f.g_val, coalesce((w->>'risco_max')::numeric, 25)))::numeric, 1) end,
    f.conf,
    jsonb_build_object('outliers_fora', f.n_out, 'canais_novos', f.n_new, 'canais_derivados', f.n_derivado, 'videos_pt', f.n_pt, 'canais_pt', f.canais_pt),
    jsonb_build_object(
      'a_demanda',      jsonb_build_object('nota', round(f.a_val::numeric, 1), 'outliers', f.n_out, 'mult_mediano', round(f.mult_med::numeric, 1), 'idiomas', f.n_langs, 'tendencia', round(f.tendencia::numeric, 2)),
      'b_canal_novo',   jsonb_build_object('nota', round(f.b_val::numeric, 1), 'canais', f.n_new, 'derivados', f.n_derivado, 'dias_ate_1o_outlier', round(f.dias_ate_outlier::numeric)),
      'c_lacuna_br',    jsonb_build_object('nota', round(f.c_val::numeric, 1), 'videos_pt', f.n_pt, 'canais_pt', f.canais_pt, 'janela_fechando', coalesce(f.tendencia_pt, 0) > 1.5 and f.n_pt >= 5),
      'd_longo',        jsonb_build_object('nota', round(f.d_val::numeric, 1), 'duracao_mediana_min', round((f.dur_med / 60)::numeric, 1), 'pct_8_20min', round((100 * f.pct_8_20)::numeric)),
      'e_monetizacao',  jsonb_build_object('nota', round(f.e_val::numeric, 1), 'meses_ate_4000h_medio', round(f.meses_medio::numeric, 1), 'rotulo', 'estimativa'),
      'f_viabilidade',  jsonb_build_object('nota', f.f_val, 'formato_dominante', f.fmt),
      'g_risco',        jsonb_build_object('desconto', round(f.g_val::numeric, 1), 'flags', f.risk_flags, 'pct_pessoa_viva', round((100 * coalesce(f.pct_pessoa, 0))::numeric))),
    w,
    case when f.horas_mes_base is null then null else jsonb_build_object(
      'rotulo', 'estimativa: ' || vmes || ' vídeos/mês × mediana de views de canais novos × duração × retenção suposta',
      'conservador', jsonb_build_object('retencao', ret->'conservador', 'horas_mes', round((f.horas_mes_base * (ret->>'conservador')::numeric)::numeric)),
      'medio',       jsonb_build_object('retencao', ret->'medio',       'horas_mes', round((f.horas_mes_base * (ret->>'medio')::numeric)::numeric)),
      'otimista',    jsonb_build_object('retencao', ret->'otimista',    'horas_mes', round((f.horas_mes_base * (ret->>'otimista')::numeric)::numeric))) end,
    f.langs
  from fin f;
  get diagnostics n_ins = row_count;
  return n_ins;
end $$;
revoke execute on function public.oracle_recompute(uuid) from public, anon;
grant execute on function public.oracle_recompute(uuid) to authenticated, service_role;
