-- 0040: Lixeira para outros itens (aditiva). Nada é apagado por esta migration.
-- Tipos: ficha (dna_sheets), ideia (saved_ideas), formula (formulas suas), biblia (visual_bibles),
--        resultado (ai_results de Caçar Tema/Dobra), fila (post_queue não postado), desmonte (breakdowns).
-- Nunca excluíveis: ai_usage (Carteira), api_prices, settings, backup_runs, oracle_scores, topics/video_topics.
-- Mover para a Lixeira e excluir definitivamente passam pelas MESMAS travas (item em uso fica bloqueado, com o motivo).
-- Item na Lixeira não pode ser usado: gatilhos recusam ligá-lo a produção/canal e recusam alterá-lo (só restaurar).
-- O custo já pago continua em ai_usage (ai_results → ai_usage.result_id vira null; o valor fica).

alter table public.dna_sheets    add column if not exists deleted_at timestamptz;
alter table public.saved_ideas   add column if not exists deleted_at timestamptz;
alter table public.formulas      add column if not exists deleted_at timestamptz;
alter table public.visual_bibles add column if not exists deleted_at timestamptz;
alter table public.ai_results    add column if not exists deleted_at timestamptz;
alter table public.post_queue    add column if not exists deleted_at timestamptz;
alter table public.post_queue    add column if not exists status_antes_lixeira text;
alter table public.breakdowns    add column if not exists deleted_at timestamptz;

-- tabela de cada tipo (só estes 7)
create or replace function public.item_tabela(p_tipo text)
returns text language sql immutable set search_path = public as $$
  select case p_tipo when 'ficha' then 'dna_sheets' when 'ideia' then 'saved_ideas' when 'formula' then 'formulas'
    when 'biblia' then 'visual_bibles' when 'resultado' then 'ai_results' when 'fila' then 'post_queue'
    when 'desmonte' then 'breakdowns' end
$$;

-- o item existe e é de quem chama?
create or replace function public.item_dono(p_tipo text, p_id bigint)
returns boolean language plpgsql stable security definer set search_path = public as $$
declare t text := public.item_tabela(p_tipo); ok boolean;
begin
  if t is null or auth.uid() is null then return false; end if;
  execute format('select exists (select 1 from public.%I where id = $1 and user_id = $2)', t) into ok using p_id, auth.uid();
  return ok;
end $$;

-- Motivo para NÃO mexer no item (null = pode).
create or replace function public.item_bloqueio(p_tipo text, p_id bigint)
returns text language plpgsql stable security definer set search_path = public as $$
declare uid uuid := auth.uid(); n int; r record;
begin
  if uid is null then return 'faça login'; end if;
  if public.item_tabela(p_tipo) is null then return 'tipo inválido'; end if;
  if not public.item_dono(p_tipo, p_id) then return 'item não encontrado'; end if;
  if p_tipo = 'ficha' then
    select status, updated_at into r from dna_sheets where id = p_id;
    select count(*) into n from productions where dna_sheet_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira: a transcrição de referência serve ao medidor de originalidade', n); end if;
    select count(*) into n from my_channels where dna_sheet_id = p_id and user_id = uid;
    if n > 0 then return format('é o Plano de canal de %s canal(is) em Meus Canais', n); end if;
    if r.status = 'processando' and r.updated_at > now() - interval '2 hours' then return 'análise em andamento'; end if;
  elsif p_tipo = 'ideia' then
    select count(*) into n from productions where idea_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
  elsif p_tipo = 'formula' then
    -- as fórmulas de exemplo não têm user_id: item_dono já devolveu "item não encontrado"
    select count(*) into n from productions where formula_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
    select count(*) into n from my_channels where default_formula_id = p_id and user_id = uid;
    if n > 0 then return format('é a fórmula padrão de %s canal(is)', n); end if;
  elsif p_tipo = 'biblia' then
    select production_id into r from visual_bibles where id = p_id;
    if r.production_id is not null then return 'pertence a uma produção: sai junto quando a produção for excluída'; end if;
    select count(*) into n from productions where visual_bible_id = p_id and user_id = uid;
    if n > 0 then return format('usada por %s produção(ões), inclusive na Lixeira', n); end if;
    select count(*) into n from my_channels where visual_bible_id = p_id and user_id = uid;
    if n > 0 then return format('é a Bíblia padrão de %s canal(is)', n); end if;
  elsif p_tipo = 'resultado' then
    select feature into r from ai_results where id = p_id;
    if r.feature not in ('cacar_tema', 'dobra_nicho') then return 'só o histórico de Caçar Tema e Dobra de Nicho pode ser excluído'; end if;
  elsif p_tipo = 'fila' then
    select status into r from post_queue where id = p_id;
    if r.status = 'postado' then return 'vídeo postado: os resultados do Mural ficam (use "Remover do acompanhamento")'; end if;
  elsif p_tipo = 'desmonte' then
    select status, updated_at into r from breakdowns where id = p_id;
    if r.status = 'processando' and r.updated_at > now() - interval '2 hours' then return 'análise em andamento'; end if;
  end if;
  return null;
end $$;

-- Mover para a Lixeira (p_lixeira = true) ou Restaurar (false). Itens bloqueados são recusados, com o motivo.
create or replace function public.item_lixeira(p_tipo text, p_ids bigint[], p_lixeira boolean)
returns jsonb language plpgsql security definer set search_path = public as $$
declare i bigint; mot text; feitos bigint[] := '{}'; recusados jsonb := '[]'::jsonb; t text := public.item_tabela(p_tipo); r record;
begin
  if t is null then raise exception 'tipo inválido'; end if;
  foreach i in array coalesce(p_ids, '{}') loop
    if not public.item_dono(p_tipo, i) then recusados := recusados || jsonb_build_object('id', i, 'motivo', 'item não encontrado'); continue; end if;
    if p_lixeira then
      mot := public.item_bloqueio(p_tipo, i);
      if mot is not null then recusados := recusados || jsonb_build_object('id', i, 'motivo', mot); continue; end if;
      if p_tipo = 'fila' then
        -- na Lixeira a entrada vira "cancelado" (libera a produção para outra entrada); o status anterior fica guardado
        update post_queue set status_antes_lixeira = status, status = 'cancelado', deleted_at = now() where id = i and user_id = auth.uid();
      else
        execute format('update public.%I set deleted_at = now() where id = $1 and user_id = $2', t) using i, auth.uid();
      end if;
    else
      if p_tipo = 'fila' then
        select production_id, status_antes_lixeira into r from post_queue where id = i;
        update post_queue set deleted_at = null,
          status = case when r.status_antes_lixeira in ('pronto', 'agendado')
                         and not exists (select 1 from post_queue q where q.production_id = r.production_id and q.status <> 'cancelado' and q.id <> i)
                        then r.status_antes_lixeira else 'cancelado' end,
          status_antes_lixeira = null
        where id = i and user_id = auth.uid();
      else
        execute format('update public.%I set deleted_at = null where id = $1 and user_id = $2', t) using i, auth.uid();
      end if;
    end if;
    feitos := feitos || i;
  end loop;
  return jsonb_build_object('feitos', to_jsonb(feitos), 'recusados', recusados);
end $$;

-- O que a exclusão definitiva apaga (só leitura). Para logo se o item não for de quem chama.
create or replace function public.item_purge_preview(p_tipo text, p_id bigint)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare arquivos jsonb := '[]'::jsonb; apaga jsonb; r record;
begin
  if not public.item_dono(p_tipo, p_id) then return jsonb_build_object('bloqueio', 'item não encontrado'); end if;
  if p_tipo = 'ficha' then
    select video_id into r from dna_sheets where id = p_id;
    apaga := jsonb_build_object('dna_sheets', 1);
    -- a transcrição local só sai se nenhuma outra ficha usar o mesmo vídeo
    if r.video_id is not null and not exists (select 1 from dna_sheets where video_id = r.video_id and id <> p_id) then
      arquivos := jsonb_build_array('engine/workspace/dna/' || r.video_id || '.txt', 'engine/workspace/dna/' || r.video_id || '.pt.txt'); end if;
  elsif p_tipo = 'fila' then
    apaga := jsonb_build_object('post_queue', 1, 'post_snapshots', (select count(*) from post_snapshots where queue_id = p_id));
  elsif p_tipo = 'formula' then
    apaga := jsonb_build_object('formulas', 1, 'formulas_derivadas_perdem_a_origem', (select count(*) from formulas where parent_formula_id = p_id));
  else
    apaga := jsonb_build_object(public.item_tabela(p_tipo), 1);
  end if;
  return jsonb_build_object('bloqueio', public.item_bloqueio(p_tipo, p_id), 'apaga', apaga, 'arquivos_no_motor', arquivos,
    'mantem', 'o custo já pago continua na Carteira (ai_usage)');
end $$;

-- Exclusão definitiva: só pela Lixeira, só do dono; trava a linha antes de conferir as travas.
create or replace function public.item_purge(p_tipo text, p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare t text := public.item_tabela(p_tipo); na_lixeira boolean; mot text; prev jsonb;
begin
  if t is null then raise exception 'tipo inválido'; end if;
  execute format('select deleted_at is not null from public.%I where id = $1 and user_id = $2 for update', t)
    into na_lixeira using p_id, auth.uid();
  if na_lixeira is null then raise exception 'item não encontrado'; end if;
  if not na_lixeira then raise exception 'só dá para excluir definitivamente o que está na Lixeira'; end if;
  mot := public.item_bloqueio(p_tipo, p_id);
  if mot is not null then raise exception '%', mot; end if;
  prev := public.item_purge_preview(p_tipo, p_id);
  -- ficha: princípios/planos não dependem dela (bloqueio garante); resultado: ai_usage.result_id vira null (o custo fica);
  -- fila: leituras saem em cascata; desmonte: formulas.breakdown_id vira null; formula: derivadas ficam, sem a origem
  execute format('delete from public.%I where id = $1 and user_id = $2', t) using p_id, auth.uid();
  return prev || jsonb_build_object('excluido_em', now());
end $$;

-- Item na Lixeira não pode ser ligado a produção nem a canal.
create or replace function public.lixeira_bloqueia_uso()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_table_name = 'productions' then
    if new.idea_id is distinct from coalesce(old.idea_id, -1) and exists (select 1 from saved_ideas where id = new.idea_id and deleted_at is not null) then raise exception 'a ideia está na Lixeira: restaure antes de usar'; end if;
    if new.formula_id is distinct from coalesce(old.formula_id, -1) and exists (select 1 from formulas where id = new.formula_id and deleted_at is not null) then raise exception 'a fórmula está na Lixeira: restaure antes de usar'; end if;
    if new.dna_sheet_id is distinct from coalesce(old.dna_sheet_id, -1) and exists (select 1 from dna_sheets where id = new.dna_sheet_id and deleted_at is not null) then raise exception 'a Ficha DNA está na Lixeira: restaure antes de usar'; end if;
    if new.visual_bible_id is distinct from coalesce(old.visual_bible_id, -1) and exists (select 1 from visual_bibles where id = new.visual_bible_id and deleted_at is not null) then raise exception 'a Bíblia Visual está na Lixeira: restaure antes de usar'; end if;
  else -- my_channels
    if new.default_formula_id is distinct from coalesce(old.default_formula_id, -1) and exists (select 1 from formulas where id = new.default_formula_id and deleted_at is not null) then raise exception 'a fórmula está na Lixeira: restaure antes de usar'; end if;
    if new.dna_sheet_id is distinct from coalesce(old.dna_sheet_id, -1) and exists (select 1 from dna_sheets where id = new.dna_sheet_id and deleted_at is not null) then raise exception 'a Ficha DNA está na Lixeira: restaure antes de usar'; end if;
    if new.visual_bible_id is distinct from coalesce(old.visual_bible_id, -1) and exists (select 1 from visual_bibles where id = new.visual_bible_id and deleted_at is not null) then raise exception 'a Bíblia Visual está na Lixeira: restaure antes de usar'; end if;
  end if;
  return new;
end $$;

-- Item na Lixeira fica congelado: só dá para restaurar (ou excluir definitivamente pela função).
-- Exceção: a limpeza automática de ligação (ON DELETE SET NULL) quando o item ligado é excluído. As colunas que podem
-- virar null vêm nos argumentos do gatilho; qualquer outra mudança (ou ligação para um valor que não seja null) é recusada.
create or replace function public.lixeira_congela()
returns trigger language plpgsql set search_path = public as $$
declare c text; o jsonb := to_jsonb(old); n jsonb := to_jsonb(new);
begin
  if old.deleted_at is null or new.deleted_at is null then return new; end if;   -- entrar ou sair da Lixeira
  foreach c in array coalesce(tg_argv::text[], '{}'::text[]) loop
    if (n -> c) is distinct from (o -> c) and (n -> c) <> 'null'::jsonb then
      raise exception 'item na Lixeira: restaure antes de alterar ou usar';
    end if;
    o := o - c; n := n - c;
  end loop;
  if (o - 'updated_at') = (n - 'updated_at') then return new; end if;
  raise exception 'item na Lixeira: restaure antes de alterar ou usar';
end $$;

do $$
declare t text;
begin
  if not exists (select 1 from pg_trigger where tgname = 'productions_lixeira_uso') then
    create trigger productions_lixeira_uso before insert or update of idea_id, formula_id, dna_sheet_id, visual_bible_id
      on public.productions for each row execute function public.lixeira_bloqueia_uso();
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'my_channels_lixeira_uso') then
    create trigger my_channels_lixeira_uso before insert or update of default_formula_id, dna_sheet_id, visual_bible_id
      on public.my_channels for each row execute function public.lixeira_bloqueia_uso();
  end if;
  -- colunas de ligação ON DELETE SET NULL de cada tabela (conferidas em pg_constraint em 21/12/2026)
  foreach t in array array['dna_sheets|', 'saved_ideas|video_id,channel_id', 'formulas|parent_formula_id,breakdown_id', 'visual_bibles|',
                           'ai_results|', 'post_queue|channel_id', 'breakdowns|'] loop
    if not exists (select 1 from pg_trigger where tgname = split_part(t, '|', 1) || '_lixeira_congela') then
      execute format('create trigger %I before update on public.%I for each row execute function public.lixeira_congela(%s)',
        split_part(t, '|', 1) || '_lixeira_congela', split_part(t, '|', 1),
        coalesce((select string_agg(quote_literal(x), ', ') from unnest(string_to_array(nullif(split_part(t, '|', 2), ''), ',')) x), ''));
    end if;
  end loop;
end $$;

revoke all on function public.item_tabela(text) from public, anon;
revoke all on function public.item_dono(text, bigint) from public, anon;
revoke all on function public.item_bloqueio(text, bigint) from public, anon;
revoke all on function public.item_lixeira(text, bigint[], boolean) from public, anon;
revoke all on function public.item_purge_preview(text, bigint) from public, anon;
revoke all on function public.item_purge(text, bigint) from public, anon;
revoke all on function public.lixeira_bloqueia_uso() from public, anon, authenticated;
revoke all on function public.lixeira_congela() from public, anon, authenticated;
grant execute on function public.item_tabela(text) to authenticated;
grant execute on function public.item_dono(text, bigint) to authenticated;
grant execute on function public.item_bloqueio(text, bigint) to authenticated;
grant execute on function public.item_lixeira(text, bigint[], boolean) to authenticated;
grant execute on function public.item_purge_preview(text, bigint) to authenticated;
grant execute on function public.item_purge(text, bigint) to authenticated;
