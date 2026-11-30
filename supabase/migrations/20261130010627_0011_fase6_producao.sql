-- Fase 6 (etapa 1): Produção de Shorts 9:16.
-- Único comando destrutivo: troca da REGRA ai_results_feature_check (aprovada em 30/11/2026). Nenhuma linha é apagada.

alter table public.ai_results drop constraint if exists ai_results_feature_check;
alter table public.ai_results add constraint ai_results_feature_check
  check (feature in ('cacar_tema', 'dobra_nicho', 'desmontar_roteiro', 'desmontar_thumbs', 'desmontar_titulos',
                     'formula_adaptar', 'formula_criar', 'formula_de_desmonte',
                     'producao_roteiro', 'producao_publicacao'));

-- ============ my_channels ============
create table if not exists public.my_channels (
  id                  bigint generated always as identity primary key,
  user_id             uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name                text not null check (length(name) between 2 and 120),
  yt_channel_id       text check (yt_channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  eleven_voice_id     text check (eleven_voice_id ~ '^[A-Za-z0-9]{10,40}$'),
  eleven_voice_name   text check (length(eleven_voice_name) <= 120),
  default_formula_id  bigint references public.formulas (id) on delete set null,
  lang                text not null default 'pt' check (lang ~ '^[a-z]{2,3}$'),
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now()
);
comment on table public.my_channels is 'Canais do usuário (base de Meus Canais). eleven_voice_id = voz padrão da narração.';
create index if not exists my_channels_user_idx on public.my_channels (user_id);
create index if not exists my_channels_formula_idx on public.my_channels (default_formula_id);
create trigger trg_my_channels_updated_at before update on public.my_channels
  for each row execute function public.set_updated_at();

-- ============ productions ============
create table if not exists public.productions (
  id              bigint generated always as identity primary key,
  user_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  idea_id         bigint references public.saved_ideas (id) on delete set null,
  formula_id      bigint references public.formulas (id) on delete set null,
  channel_id      bigint references public.my_channels (id) on delete set null,
  format          text not null default 'shorts' check (format in ('shorts')),
  title           text not null check (length(title) <= 300),
  stage_status    jsonb not null default
    '{"roteiro":"pendente","narracao":"pendente","visual":"pendente","montagem":"pendente","publicacao":"pendente"}'::jsonb,
  stage_error     jsonb not null default '{}'::jsonb,
  script          jsonb,          -- {ganchos[], gancho_escolhido, narracao, cenas[]}
  narration       jsonb,          -- {path, duration_s, words:[{w,s,e}], voice_id, chars}
  scenes          jsonb,          -- [{idx, inicio, fim, frase, prompt_en, busca, media:{path,kind,provider,license,author,source_url}}]
  music           jsonb,          -- {path, name, source, volume_db}
  render          jsonb,          -- {path, duration_s, size_mb, width, height}
  publish         jsonb,          -- {titulos[], descricao, tags[], texto_thumb, thumb_path}
  credits         jsonb not null default '[]'::jsonb,
  ai_cost_usd     numeric(12, 6) not null default 0,
  tts_chars       integer not null default 0,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
comment on table public.productions is 'Produções (Shorts 9:16 por enquanto). Status por etapa em stage_status; arquivos no bucket producoes.';
create index if not exists productions_user_idx on public.productions (user_id, created_at desc);
create index if not exists productions_idea_idx on public.productions (idea_id);
create index if not exists productions_formula_idx on public.productions (formula_id);
create index if not exists productions_channel_idx on public.productions (channel_id);
create trigger trg_productions_updated_at before update on public.productions
  for each row execute function public.set_updated_at();

alter table public.my_channels enable row level security;
alter table public.productions enable row level security;
create policy "my_channels: dono" on public.my_channels for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "productions: dono" on public.productions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.my_channels, public.productions from anon, authenticated;
grant select, insert, update, delete on public.my_channels, public.productions to authenticated;

-- ============ Storage: bucket privado, uma pasta por usuário ============
insert into storage.buckets (id, name, public, file_size_limit)
values ('producoes', 'producoes', false, 52428800)
on conflict (id) do nothing;

create policy "producoes: dono lê" on storage.objects for select to authenticated
  using (bucket_id = 'producoes' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "producoes: dono grava" on storage.objects for insert to authenticated
  with check (bucket_id = 'producoes' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "producoes: dono atualiza" on storage.objects for update to authenticated
  using (bucket_id = 'producoes' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "producoes: dono apaga" on storage.objects for delete to authenticated
  using (bucket_id = 'producoes' and (storage.foldername(name))[1] = (select auth.uid())::text);
