-- 0040: Lixeira para outros itens (aditiva). Nada é apagado por esta migration.
-- Tipos: ficha (dna_sheets), ideia (saved_ideas), formula (formulas suas), biblia (visual_bibles), livro (knowledge_books),
--        resultado (ai_results de Caçar Tema/Dobra), fila (post_queue não postado), desmonte (breakdowns).
-- Nunca excluíveis: ai_usage (Carteira), api_prices, settings, backup_runs, oracle_scores (histórico), topics.
-- Regras: mover para a Lixeira e excluir definitivamente passam pelas MESMAS travas (item em uso fica bloqueado com o motivo).
-- O custo já pago continua em ai_usage (ai_results → ai_usage.result_id vira null; o valor fica).

alter table public.dna_sheets      add column if not exists deleted_at timestamptz;
alter table public.saved_ideas     add column if not exists deleted_at timestamptz;
alter table public.formulas        add column if not exists deleted_at timestamptz;
alter table public.visual_bibles   add column if not exists deleted_at timestamptz;
alter table public.knowledge_books add column if not exists deleted_at timestamptz;
alter table public.ai_results      add column if not exists deleted_at timestamptz;
alter table public.post_queue      add column if not exists deleted_at timestamptz;
alter table public.breakdowns      add column if not exists deleted_at timestamptz;

-- Motivo para NÃO mexer no item (null = pode). Lê com os direitos de quem chama (RLS) e confere o dono.
create or replace function public.item_bloqueio(p_tipo text, p_id bigint)
returns text language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int; r record;
begin
  if uid is null then return 'faça login'; end if;
  if p_tipo = 'ficha' then
    select id, user_id, status, updated_at into r from dna_sheets where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    select count(*) into n from productions where dna_sheet_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira: a transcrição de referência serve ao medidor de originalidade', n); end if;
    select count(*) into n from my_channels where dna_sheet_id = p_id and user_id = uid;
    if n > 0 then return format('é o Plano de canal de %s canal(is) em Meus Canais', n); end if;
    if r.status = 'processando' and r.updated_at > now() - interval '2 hours' then return 'análise em andamento'; end if;
  elsif p_tipo = 'ideia' then
    select id, user_id into r from saved_ideas where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    select count(*) into n from productions where idea_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
  elsif p_tipo = 'formula' then
    select id, user_id into r from formulas where id = p_id;
    if r.id is null or r.user_id is distinct from uid then return 'só fórmulas suas podem ser excluídas (as de exemplo não)'; end if;
    select count(*) into n from productions where formula_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
    select count(*) into n from my_channels where default_formula_id = p_id and user_id = uid;
    if n > 0 then return format('é a fórmula padrão de %s canal(is)', n); end if;
  elsif p_tipo = 'biblia' then
    select id, user_id, production_id into r from visual_bibles where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    if r.production_id is not null then return 'pertence a uma produção: sai junto quando a produção for excluída'; end if;
    select count(*) into n from productions where visual_bible_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
    select count(*) into n from my_channels where visual_bible_id = p_id and user_id = uid;
    if n > 0 then return format('é a Bíblia padrão de %s canal(is)', n); end if;
  elsif p_tipo = 'livro' then
    select id, user_id, parts into r from knowledge_books where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    if exists (select 1 from jsonb_array_elements(coalesce(r.parts, '[]'::jsonb)) x where x->>'status' like 'extraindo%') then
      return 'extração em andamento'; end if;
  elsif p_tipo = 'resultado' then
    select id, user_id, feature into r from ai_results where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    if r.feature not in ('cacar_tema', 'dobra_nicho') then return 'só o histórico de Caçar Tema e Dobra de Nicho pode ser excluído'; end if;
  elsif p_tipo = 'fila' then
    select id, user_id, status into r from post_queue where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    if r.status = 'postado' then return 'vídeo postado: os resultados do Mural ficam (use "Remover do acompanhamento")'; end if;
  elsif p_tipo = 'desmonte' then
    select id, user_id, status, updated_at into r from breakdowns where id = p_id;
    if r.id is null or r.user_id <> uid then return 'item não encontrado'; end if;
    if r.status = 'processando' and r.updated_at > now() - interval '2 hours' then return 'análise em andamento'; end if;
  else
    return 'tipo inválido';
  end if;
  return null;
end $$;

-- Mover para a Lixeira (p_lixeira = true) ou Restaurar (false). Recusa itens bloqueados, com o motivo.
create or replace function public.item_lixeira(p_tipo text, p_ids bigint[], p_lixeira boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare i bigint; mot text; feitos bigint[] := '{}'; recusados jsonb := '[]'::jsonb; quando timestamptz := case when p_lixeira then now() end;
begin
  foreach i in array coalesce(p_ids, '{}') loop
    mot := public.item_bloqueio(p_tipo, i);
    if p_lixeira and mot is not null then recusados := recusados || jsonb_build_object('id', i, 'motivo', mot); continue; end if;
    if not p_lixeira and mot in ('item não encontrado', 'tipo inválido', 'faça login') then recusados := recusados || jsonb_build_object('id', i, 'motivo', mot); continue; end if;
    case p_tipo
      when 'ficha'     then update dna_sheets      set deleted_at = quando where id = i and user_id = auth.uid();
      when 'ideia'     then update saved_ideas     set deleted_at = quando where id = i and user_id = auth.uid();
      when 'formula'   then update formulas        set deleted_at = quando where id = i and user_id = auth.uid();
      when 'biblia'    then update visual_bibles   set deleted_at = quando where id = i and user_id = auth.uid();
      when 'livro'     then update knowledge_books set deleted_at = quando, enabled = case when p_lixeira then false else enabled end where id = i and user_id = auth.uid();
      when 'resultado' then update ai_results      set deleted_at = quando where id = i and user_id = auth.uid();
      when 'fila'      then update post_queue      set deleted_at = quando where id = i and user_id = auth.uid();
      when 'desmonte'  then update breakdowns      set deleted_at = quando where id = i and user_id = auth.uid();
    end case;
    feitos := feitos || i;
  end loop;
  return jsonb_build_object('feitos', to_jsonb(feitos), 'recusados', recusados);
end $$;

-- O que a exclusão definitiva apaga (só leitura).
create or replace function public.item_purge_preview(p_tipo text, p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare mot text := public.item_bloqueio(p_tipo, p_id); arquivos jsonb := '[]'::jsonb; apaga jsonb; r record;
begin
  if p_tipo = 'livro' then
    select file_sha256 as sha256 into r from knowledge_books where id = p_id and user_id = auth.uid();
    apaga := jsonb_build_object('knowledge_books', 1, 'knowledge_principles', (select count(*) from knowledge_principles where book_id = p_id));
    if r.sha256 is not null then arquivos := jsonb_build_array('engine/workspace/biblioteca/' || r.sha256 || '/'); end if;
  elsif p_tipo = 'ficha' then
    select video_id into r from dna_sheets where id = p_id and user_id = auth.uid();
    apaga := jsonb_build_object('dna_sheets', 1);
    -- a transcrição local só sai se nenhuma outra ficha usar o mesmo vídeo
    if r.video_id is not null and not exists (select 1 from dna_sheets where video_id = r.video_id and id <> p_id) then
      arquivos := jsonb_build_array('engine/workspace/dna/' || r.video_id || '.txt', 'engine/workspace/dna/' || r.video_id || '.pt.txt'); end if;
  elsif p_tipo = 'fila' then
    apaga := jsonb_build_object('post_queue', 1, 'post_snapshots', (select count(*) from post_snapshots where queue_id = p_id));
  elsif p_tipo = 'resultado' then
    apaga := jsonb_build_object('ai_results', 1);
  else
    apaga := jsonb_build_object(p_tipo, 1);
  end if;
  return jsonb_build_object('bloqueio', mot, 'apaga', apaga, 'arquivos_no_motor', arquivos,
    'mantem', 'o custo já pago continua na Carteira (ai_usage)');
end $$;

-- Exclusão definitiva: só pela Lixeira, só do dono, com as mesmas travas.
create or replace function public.item_purge(p_tipo text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare mot text := public.item_bloqueio(p_tipo, p_id); prev jsonb := public.item_purge_preview(p_tipo, p_id); na_lixeira boolean;
begin
  if mot is not null then raise exception '%', mot; end if;
  execute format('select deleted_at is not null from public.%I where id = $1 and user_id = $2',
    case p_tipo when 'ficha' then 'dna_sheets' when 'ideia' then 'saved_ideas' when 'formula' then 'formulas' when 'biblia' then 'visual_bibles'
      when 'livro' then 'knowledge_books' when 'resultado' then 'ai_results' when 'fila' then 'post_queue' when 'desmonte' then 'breakdowns' end)
    into na_lixeira using p_id, auth.uid();
  if not coalesce(na_lixeira, false) then raise exception 'só dá para excluir definitivamente o que está na Lixeira'; end if;
  case p_tipo
    when 'ficha'     then delete from dna_sheets      where id = p_id and user_id = auth.uid();
    when 'ideia'     then delete from saved_ideas     where id = p_id and user_id = auth.uid();
    when 'formula'   then delete from formulas        where id = p_id and user_id = auth.uid();
    when 'biblia'    then delete from visual_bibles   where id = p_id and user_id = auth.uid();
    when 'livro'     then delete from knowledge_books where id = p_id and user_id = auth.uid();   -- princípios saem em cascata
    when 'resultado' then delete from ai_results      where id = p_id and user_id = auth.uid();   -- ai_usage.result_id vira null; o custo fica
    when 'fila'      then delete from post_queue      where id = p_id and user_id = auth.uid();   -- leituras saem em cascata
    when 'desmonte'  then delete from breakdowns      where id = p_id and user_id = auth.uid();   -- formulas.breakdown_id vira null
  end case;
  return prev || jsonb_build_object('excluido_em', now());
end $$;

revoke all on function public.item_bloqueio(text, bigint) from public, anon;
revoke all on function public.item_lixeira(text, bigint[], boolean) from public, anon;
revoke all on function public.item_purge_preview(text, bigint) from public, anon;
revoke all on function public.item_purge(text, bigint) from public, anon;
grant execute on function public.item_bloqueio(text, bigint) to authenticated;
grant execute on function public.item_lixeira(text, bigint[], boolean) to authenticated;
grant execute on function public.item_purge_preview(text, bigint) to authenticated;
grant execute on function public.item_purge(text, bigint) to authenticated;
