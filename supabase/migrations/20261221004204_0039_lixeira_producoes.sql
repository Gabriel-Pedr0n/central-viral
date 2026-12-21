-- 0039: Lixeira de produções (aditiva). Nada é apagado por esta migration.
-- 1) productions.deleted_at: na lixeira = some da lista, pode ser restaurada.
-- 2) ai_usage.production_title: guarda o título como texto antes da exclusão definitiva. A FK já é ON DELETE SET NULL,
--    então o custo continua em ai_usage e somando no mês; só o vínculo vira o título em texto.
-- 3) production_purge_preview(id): o que será apagado, por tabela (só leitura).
-- 4) production_purge(id): exclusão definitiva, chamada só pelo botão da Lixeira (confirmação digitada no portal).
--    Recusa: produção de outro usuário, fora da lixeira, com geração em andamento ou com vídeo postado em acompanhamento.
--    Os arquivos do Storage são apagados pelo portal (pasta <user>/<produção>/) DEPOIS que esta função der certo.

alter table public.productions add column if not exists deleted_at timestamptz;
create index if not exists productions_user_deleted_idx on public.productions (user_id, deleted_at);

alter table public.ai_usage add column if not exists production_title text;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'ai_usage_production_title_len') then
    alter table public.ai_usage add constraint ai_usage_production_title_len check (production_title is null or char_length(production_title) <= 300);
  end if;
end $$;

create or replace function public.production_purge_preview(p_id bigint)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare p record;
begin
  select id, title, user_id, deleted_at into p from public.productions where id = p_id;   -- RLS: só o dono enxerga
  if p.id is null then raise exception 'produção não encontrada'; end if;
  return jsonb_build_object(
    'id', p.id, 'titulo', p.title, 'na_lixeira', p.deleted_at is not null,
    'apaga', jsonb_build_object(
      'productions', 1,
      'production_sources', (select count(*) from public.production_sources where production_id = p_id),
      'production_facts', (select count(*) from public.production_facts where production_id = p_id),
      'production_people', (select count(*) from public.production_people where production_id = p_id),
      'visual_bibles', (select count(*) from public.visual_bibles where production_id = p_id),
      'jobs', (select count(*) from public.jobs where production_id = p_id),
      'expert_reviews', (select count(*) from public.expert_reviews where production_id = p_id),
      'video_jobs', (select count(*) from public.video_jobs where production_id = p_id),
      'post_queue', (select count(*) from public.post_queue where production_id = p_id),
      'post_snapshots', (select count(*) from public.post_snapshots s join public.post_queue q on q.id = s.queue_id where q.production_id = p_id)),
    'mantem', jsonb_build_object('ai_usage', (select count(*) from public.ai_usage where production_id = p_id)),
    'em_andamento', (select count(*) from public.jobs where production_id = p_id and status in ('pendente', 'rodando') and updated_at > now() - interval '2 hours')
                  + (select count(*) from public.video_jobs where production_id = p_id and status in ('enviando', 'na_fila', 'gerando', 'baixando') and updated_at > now() - interval '2 hours'),
    'postado', exists (select 1 from public.post_queue where production_id = p_id and status = 'postado'));
end $$;

create or replace function public.production_purge(p_id bigint)
returns jsonb language plpgsql security definer set search_path = public as $$
declare p record; prev jsonb;
begin
  select id, title, user_id, deleted_at into p from public.productions where id = p_id for update;
  if p.id is null or p.user_id is distinct from auth.uid() then raise exception 'produção não encontrada'; end if;
  if p.deleted_at is null then raise exception 'só dá para excluir definitivamente o que está na Lixeira'; end if;
  -- ativo = status de andamento E mexido nas últimas 2 h (um trabalho travado há mais tempo não bloqueia para sempre)
  if exists (select 1 from public.jobs where production_id = p_id and status in ('pendente', 'rodando') and updated_at > now() - interval '2 hours')
     or exists (select 1 from public.video_jobs where production_id = p_id and status in ('enviando', 'na_fila', 'gerando', 'baixando') and updated_at > now() - interval '2 hours') then
    raise exception 'há geração em andamento nesta produção';
  end if;
  if exists (select 1 from public.post_queue where production_id = p_id and status = 'postado') then
    raise exception 'esta produção tem vídeo postado com resultados no Mural; remova do acompanhamento antes';
  end if;
  prev := public.production_purge_preview(p_id);
  -- custo continua: guarda o título em texto (a FK põe production_id = null)
  update public.ai_usage set production_title = left(coalesce(p.title, 'produção #' || p_id), 300)
   where production_id = p_id and user_id = p.user_id;
  delete from public.productions where id = p_id and user_id = p.user_id;   -- filhos saem pelo ON DELETE CASCADE
  return prev || jsonb_build_object('excluida_em', now());
end $$;

revoke all on function public.production_purge(bigint) from public, anon;
grant execute on function public.production_purge(bigint) to authenticated;
revoke all on function public.production_purge_preview(bigint) from public, anon;
grant execute on function public.production_purge_preview(bigint) to authenticated;
