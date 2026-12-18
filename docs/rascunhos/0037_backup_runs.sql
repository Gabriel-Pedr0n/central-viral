-- Backup diário: registro de cada execução (gravado pelo workflow do GitHub Actions; só leitura no portal).
-- RASCUNHO (não aplicado). Só CREATE TABLE/INDEX, ENABLE RLS, CREATE POLICY (só se não existir) e REVOKE/GRANT.
-- Nenhum DROP, DELETE ou UPDATE. Não guarda dados das tabelas: só tamanho, contagem de linhas e situação.
create table if not exists public.backup_runs (
  id            bigint generated always as identity primary key,
  kind          text not null check (kind in ('essencial', 'completo', 'teste_restauracao')),
  ok            boolean not null,
  started_at    timestamptz not null default now(),
  finished_at   timestamptz,
  size_bytes    bigint check (size_bytes is null or size_bytes >= 0),   -- tamanho do arquivo criptografado
  table_counts  jsonb not null default '{}',                             -- {"productions": 10, ...} (só contagens)
  artifact      text check (artifact is null or length(artifact) <= 200),
  run_url       text check (run_url is null or run_url ~ '^https://github\.com/'),
  message       text check (message is null or length(message) <= 2000)
);
create index if not exists backup_runs_started_idx on public.backup_runs (started_at desc);
alter table public.backup_runs enable row level security;
do $$ begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'backup_runs' and policyname = 'backup_runs: admin lê') then
    create policy "backup_runs: admin lê" on public.backup_runs for select to authenticated using ((select private.is_admin()));
  end if;
end $$;
revoke all on public.backup_runs from anon, authenticated;
grant select on public.backup_runs to authenticated;   -- quem grava é o workflow (conexão do banco, fora do portal)
