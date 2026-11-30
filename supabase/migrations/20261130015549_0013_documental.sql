-- Modo Documental com Fontes. Único comando destrutivo: troca da REGRA ai_results_feature_check (aprovada).
-- O texto integral das matérias NUNCA é salvo: só metadados da fonte, hash do texto e fatos curtos com a fonte.

alter table public.ai_results drop constraint if exists ai_results_feature_check;
alter table public.ai_results add constraint ai_results_feature_check
  check (feature in ('cacar_tema', 'dobra_nicho', 'desmontar_roteiro', 'desmontar_thumbs', 'desmontar_titulos',
                     'formula_adaptar', 'formula_criar', 'formula_de_desmonte',
                     'producao_roteiro', 'producao_publicacao',
                     'documental_fatos', 'producao_roteiro_doc', 'producao_publicacao_doc'));

alter table public.productions
  add column if not exists documental boolean not null default false,
  add column if not exists disclaimer text check (length(disclaimer) <= 1000),
  add column if not exists facts_approved_at timestamptz;

create table if not exists public.production_sources (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  url            text not null check (url ~ '^https?://' and length(url) <= 1000),
  outlet         text check (length(outlet) <= 200),
  title          text check (length(title) <= 500),
  author         text check (length(author) <= 300),
  published_at   date,
  status         text not null default 'pendente'
                 check (status in ('pendente', 'lido', 'colado', 'paywall', 'bloqueado_robots', 'erro')),
  status_detail  text check (length(status_detail) <= 300),
  word_count     integer,
  text_sha256    text check (text_sha256 ~ '^[0-9a-f]{64}$'),
  fetched_at     timestamptz,
  created_at     timestamptz not null default now(),
  constraint production_sources_unique unique (production_id, url)
);
comment on table public.production_sources is 'Fontes (matérias) de uma produção documental. Sem o texto integral: só metadados e hash.';

create table if not exists public.production_facts (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  source_id      bigint not null references public.production_sources (id) on delete cascade,
  fact           text not null check (length(fact) between 5 and 600),
  kind           text not null default 'fato' check (kind in ('fato', 'alegacao', 'citacao')),
  quote          text check (length(quote) <= 300),
  attribution    text check (length(attribution) <= 200),
  approved       boolean not null default false,
  edited         boolean not null default false,
  manual         boolean not null default false,
  position       integer not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
comment on table public.production_facts is 'Tabela Fato → Fonte. O roteiro documental só usa fatos aprovados.';

create table if not exists public.production_people (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  production_id  bigint not null references public.productions (id) on delete cascade,
  name           text not null check (length(name) between 2 and 200),
  role           text not null default 'outro'
                 check (role in ('vitima', 'suspeito', 'acusado', 'condenado', 'autoridade', 'testemunha', 'outro')),
  alive          boolean,
  legal_status   text check (length(legal_status) <= 300),
  confirmed      boolean not null default false,
  created_at     timestamptz not null default now(),
  constraint production_people_unique unique (production_id, name)
);
comment on table public.production_people is 'Pessoas citadas. Vivas sem condenação exigem confirmação do usuário antes do roteiro.';

create index if not exists production_sources_prod_idx on public.production_sources (production_id);
create index if not exists production_facts_prod_idx on public.production_facts (production_id, position);
create index if not exists production_facts_source_idx on public.production_facts (source_id);
create index if not exists production_people_prod_idx on public.production_people (production_id);
create index if not exists production_sources_user_idx on public.production_sources (user_id);
create index if not exists production_facts_user_idx on public.production_facts (user_id);
create index if not exists production_people_user_idx on public.production_people (user_id);

create trigger trg_production_facts_updated_at before update on public.production_facts
  for each row execute function public.set_updated_at();

alter table public.production_sources enable row level security;
alter table public.production_facts enable row level security;
alter table public.production_people enable row level security;
create policy "production_sources: dono" on public.production_sources for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "production_facts: dono" on public.production_facts for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "production_people: dono" on public.production_people for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

revoke all on public.production_sources, public.production_facts, public.production_people from anon, authenticated;
grant select, insert, update, delete on public.production_sources, public.production_facts, public.production_people to authenticated;
