-- Fase 5A: Selo de Originalidade (calculado no banco) e Checador de Fatos.
-- Só aditiva: colunas novas e funções. Nenhum DROP/DELETE.

alter table public.productions add column if not exists originality_seal jsonb;  -- último parecer da IA + foto do selo
alter table public.productions add column if not exists fact_checks jsonb;       -- {base, checked_at, items:[...]}

-- Semelhança de Jaccard entre os conjuntos de palavras (3+ letras) de dois textos, 0..1.
create or replace function public.text_jaccard(a text, b text)
returns numeric language sql immutable set search_path = '' as $$
  with wa as (select distinct w from regexp_split_to_table(lower(coalesce(a, '')), '[^[:alnum:]]+') w where length(w) > 2),
       wb as (select distinct w from regexp_split_to_table(lower(coalesce(b, '')), '[^[:alnum:]]+') w where length(w) > 2),
       i as (select count(*)::numeric n from wa join wb using (w)),
       u as (select count(*)::numeric n from (select w from wa union select w from wb) x)
  select case when (select n from u) = 0 then 0 else round((select n from i) / (select n from u), 3) end;
$$;

-- Primeiras ~60 palavras da narração (a abertura), títulos dos capítulos e texto da thumb principal.
create or replace function public.production_fingerprint(p public.productions)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'titulo', coalesce(p.title, ''),
    'abertura', array_to_string((regexp_split_to_array(coalesce(p.script->>'narracao', ''), '\s+'))[1:60], ' '),
    'estrutura', coalesce((select string_agg(c->>'titulo', ' ') from jsonb_array_elements(coalesce(p.script#>'{estrutura,capitulos}', '[]'::jsonb)) c), ''),
    'thumb', coalesce(p.publish#>>'{thumbs,0,texto}', p.publish#>>'{thumb_concepts,0,texto}', ''));
$$;

-- Selo de Originalidade: checklist por código, nota 0–100 e motivos em português.
-- security invoker: lê só o que o RLS do usuário permite.
create or replace function public.originality_seal(p_id bigint)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  p public.productions;
  items jsonb := '[]'::jsonb;
  motivos text[] := '{}';
  score int := 0;
  minimo int := 70;
  lim numeric := 30;
  v_missing int; v_pend int; v_nocredit int; v_ai int;
  sim_max numeric := 0; sim_with text;
  r record; fp jsonb; ofp jsonb; sim numeric; n int;
  fc jsonb; v_open int; v_lote_bad int;
  ok boolean; blk boolean; det text;
begin
  select * into p from public.productions where id = p_id;
  if not found then raise exception 'produção não encontrada'; end if;
  select coalesce((value->>'value')::int, 70) into minimo from public.settings where key = 'originalidade.selo_min';
  minimo := coalesce(minimo, 70);
  select coalesce((value->>'value')::numeric, 30) into lim from public.settings where key = 'originalidade.limite_pct';
  lim := coalesce(lim, 30);

  -- 1) roteiro original (25)
  if p.dna_sheet_id is null then
    ok := true; blk := false; det := 'sem vídeo de referência (não veio do Laboratório)';
  elsif p.originality is null then
    ok := false; blk := true; det := 'meça a originalidade do roteiro contra a referência';
    motivos := array_append(motivos, ('Falta medir a originalidade do roteiro.')::text);
  elsif (p.originality->>'pct')::numeric > lim then
    ok := false; blk := true; det := format('%s%% parecido com a referência (limite %s%%)', p.originality->>'pct', lim);
    motivos := array_append(motivos, (format('O roteiro está %s%% parecido com a referência (limite %s%%).', p.originality->>'pct', lim))::text);
  else
    ok := true; blk := false; det := format('%s%% parecido com a referência (limite %s%%)', p.originality->>'pct', lim);
  end if;
  items := items || jsonb_build_object('id', 'roteiro', 'nome', 'Roteiro original', 'peso', 25, 'ok', ok, 'bloqueia', blk, 'detalhe', det);
  if ok then score := score + 25; end if;

  -- 2) visual próprio (20): imagens únicas que faltam (cena sem imagem e sem reaproveitamento)
  select count(*) filter (where coalesce(s->'media'->>'path', '') = '' and (s->>'reuse_of') is null),
         count(*) filter (where coalesce(s->'media'->>'path', '') = '')
    into v_missing, v_pend
    from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s;
  -- reaproveitamento de uma cena que também está sem imagem não conta duas vezes (já entrou acima)
  if jsonb_array_length(coalesce(p.scenes, '[]'::jsonb)) = 0 then
    ok := false; det := 'a produção ainda não tem cenas'; motivos := array_append(motivos, ('A produção ainda não tem cenas.')::text);
  elsif v_missing > 0 then
    ok := false; det := format('faltam %s imagens únicas', v_missing);
    motivos := array_append(motivos, (format('Faltam %s %s.', v_missing, case when v_missing = 1 then 'imagem' else 'imagens' end))::text);
  elsif coalesce((p.render->>'placeholders')::int, 0) > 0 then
    ok := false; det := 'o vídeo montado ainda tem cartelas "imagem pendente": monte de novo';
    motivos := array_append(motivos, ('O vídeo montado ainda tem cartelas "imagem pendente": monte de novo.')::text);
  else
    ok := true; det := 'todas as cenas têm imagem própria ou de banco livre';
  end if;
  items := items || jsonb_build_object('id', 'visual', 'nome', 'Visual próprio', 'peso', 20, 'ok', ok, 'bloqueia', not ok, 'detalhe', det);
  if ok then score := score + 20; end if;

  -- 3) narração própria (20): voz provisória reprova
  if coalesce(p.narration->>'path', '') = '' then
    ok := false; det := 'sem narração'; motivos := array_append(motivos, ('Falta a narração.')::text);
  elsif p.narration_mode = 'provisoria' then
    ok := false; det := 'voz provisória do Windows (não publicar)'; motivos := array_append(motivos, ('A voz é provisória.')::text);
  else
    ok := true; det := case p.narration_mode when 'elevenlabs' then 'voz ElevenLabs' else 'áudio enviado por você' end;
  end if;
  items := items || jsonb_build_object('id', 'narracao', 'nome', 'Narração própria', 'peso', 20, 'ok', ok, 'bloqueia', not ok, 'detalhe', det);
  if ok then score := score + 20; end if;

  -- 4) variação no canal (10): últimos 5 vídeos do mesmo canal; aviso a partir de 60%
  if p.channel_id is null then
    ok := true; det := 'produção sem canal: nada para comparar';
  else
    fp := public.production_fingerprint(p); n := 0;
    for r in select * from public.productions o where o.channel_id = p.channel_id and o.id <> p.id
             order by o.created_at desc limit 5 loop
      ofp := public.production_fingerprint(r); n := n + 1;
      select avg(x) into sim from (values
        (case when fp->>'titulo' <> '' and ofp->>'titulo' <> '' then public.text_jaccard(fp->>'titulo', ofp->>'titulo') end),
        (case when fp->>'abertura' <> '' and ofp->>'abertura' <> '' then public.text_jaccard(fp->>'abertura', ofp->>'abertura') end),
        (case when fp->>'estrutura' <> '' and ofp->>'estrutura' <> '' then public.text_jaccard(fp->>'estrutura', ofp->>'estrutura') end),
        (case when fp->>'thumb' <> '' and ofp->>'thumb' <> '' then public.text_jaccard(fp->>'thumb', ofp->>'thumb') end)) v(x);
      if coalesce(sim, 0) > sim_max then sim_max := sim; sim_with := r.title; end if;
    end loop;
    if n = 0 then ok := true; det := 'primeiro vídeo do canal';
    elsif sim_max >= 0.6 then
      ok := false; det := format('%s%% parecido com "%s"', round(sim_max * 100), sim_with);
      motivos := array_append(motivos, (format('O vídeo está %s%% parecido com "%s" do mesmo canal (aviso a partir de 60%%).', round(sim_max * 100), sim_with))::text);
    else ok := true; det := format('no máximo %s%% parecido com os últimos %s vídeos', round(sim_max * 100), n);
    end if;
  end if;
  items := items || jsonb_build_object('id', 'variacao', 'nome', 'Variação no canal', 'peso', 10, 'ok', ok, 'bloqueia', false, 'detalhe', det);
  if ok then score := score + 10; end if;

  -- 5) créditos e licenças (10): imagem de banco sem crédito ou sem licença
  select count(*) into v_nocredit from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s
   where coalesce(s->'media'->>'path', '') <> '' and s->'media'->>'source_type' = 'banco'
     and (coalesce(s->'media'->>'credit', '') = '' or coalesce(s->'media'->>'license', '') = '');
  if v_nocredit > 0 then
    ok := false; det := format('%s imagens de banco sem crédito ou licença', v_nocredit);
    motivos := array_append(motivos, (format('%s %s de banco sem crédito ou licença.', v_nocredit, case when v_nocredit = 1 then 'imagem' else 'imagens' end))::text);
  else ok := true; det := 'créditos completos';
  end if;
  items := items || jsonb_build_object('id', 'creditos', 'nome', 'Créditos e licenças', 'peso', 10, 'ok', ok, 'bloqueia', not ok, 'detalhe', det);
  if ok then score := score + 10; end if;

  -- 6) fatos (15): documental = tabela de fatos aprovada; senão Checador de Fatos resolvido
  if p.documental then
    ok := p.facts_approved_at is not null;
    det := case when ok then 'tabela de fatos aprovada (modo documental)' else 'aprove a tabela de fatos' end;
    if not ok then motivos := array_append(motivos, ('Falta aprovar a tabela de fatos.')::text); end if;
  else
    fc := p.fact_checks;
    if fc is null then
      ok := false; det := 'rode o Checador de Fatos'; motivos := array_append(motivos, ('Falta rodar o Checador de Fatos.')::text);
    elsif coalesce(fc->>'base', '') <> coalesce(p.script->>'narracao', '') then
      ok := false; det := 'o roteiro mudou depois do Checador'; motivos := array_append(motivos, ('O roteiro mudou depois do Checador de Fatos: rode de novo.')::text);
    else
      -- lote não vale para números, datas e pessoas reais (nem para risco médio/alto)
      select count(*) filter (where coalesce(i->>'status', 'pendente') = 'pendente'),
             count(*) filter (where i->>'status' = 'lote' and (i->>'tipo' in ('numero', 'data', 'pessoa') or i->>'risco' <> 'baixo'))
        into v_open, v_lote_bad
        from jsonb_array_elements(coalesce(fc->'items', '[]'::jsonb)) i;
      v_open := v_open + v_lote_bad;
      ok := v_open = 0;
      det := case when ok then format('%s afirmações resolvidas', jsonb_array_length(coalesce(fc->'items', '[]'::jsonb)))
                  else format('%s afirmações sem fonte', v_open) end;
      if not ok then motivos := array_append(motivos, (format('%s %s sem fonte no Checador de Fatos.', v_open, case when v_open = 1 then 'afirmação' else 'afirmações' end))::text); end if;
    end if;
  end if;
  items := items || jsonb_build_object('id', 'fatos', 'nome', 'Fatos com fonte', 'peso', 15, 'ok', ok, 'bloqueia', not ok, 'detalhe', det);
  if ok then score := score + 15; end if;

  -- conteúdo sintético: imagens de IA (prompt) com estilo realista
  select count(*) into v_ai from jsonb_array_elements(coalesce(p.scenes, '[]'::jsonb)) s
   where coalesce(s->'media'->>'path', '') <> '' and coalesce(s->>'prompt_en', '') <> ''
     and coalesce(s->'media'->>'source_type', 'upload') in ('upload', 'ia');

  return jsonb_build_object(
    'nota', score, 'minimo', minimo,
    'aprovado', score >= minimo and not exists (select 1 from jsonb_array_elements(items) i where (i->>'bloqueia')::boolean and not (i->>'ok')::boolean),
    'itens', items, 'motivos', to_jsonb(motivos), 'resumo', array_to_string(motivos, ' '),
    'cenas_ia', v_ai, 'calculado_em', now(), 'quem', 'codigo');
end $$;

grant execute on function public.originality_seal(bigint) to authenticated;
grant execute on function public.text_jaccard(text, text) to authenticated;
grant execute on function public.production_fingerprint(public.productions) to authenticated;
revoke execute on function public.originality_seal(bigint) from anon;
