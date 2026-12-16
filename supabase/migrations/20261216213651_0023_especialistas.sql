-- Fase 5B.1: Painel de Especialistas. Uma linha por análise (produção × especialista × versão das instruções).
-- Só aditiva: tabela nova com RLS. Nenhum DROP/DELETE.
create table if not exists public.expert_reviews (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  expert         text not null check (expert in ('monetizacao', 'retencao', 'roteirista', 'titulo_thumb', 'seo', 'canal_nicho')),
  prompt_version text not null,
  result         jsonb not null,                 -- {nota, resumo, pontos_fortes, problemas, correcoes}
  applied        jsonb not null default '[]',    -- [{correcao, alvo, antes, depois, em}]
  cost_usd       numeric(10, 4) not null default 0,
  from_cache     boolean not null default false,
  created_at     timestamptz not null default now()
);
create index if not exists expert_reviews_prod_idx on public.expert_reviews (production_id, expert, created_at desc);
create index if not exists expert_reviews_user_idx on public.expert_reviews (user_id);

alter table public.expert_reviews enable row level security;
create policy "expert_reviews: dono" on public.expert_reviews for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.expert_reviews from anon, authenticated;
grant select, insert, update on public.expert_reviews to authenticated;
