-- Fase 5B.2: Biblioteca de Conhecimento. Só metadados e princípios com palavras próprias (o texto do livro fica no motor local).
create table if not exists public.knowledge_books (
  id           bigint generated always as identity primary key,
  user_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  title        text not null check (length(title) between 1 and 300),
  file_sha256  text not null,                    -- só para reconhecer o mesmo arquivo; nada do conteúdo
  file_kind    text not null check (file_kind in ('pdf', 'epub', 'txt')),
  pages        int not null check (pages > 0),
  pages_estimated boolean not null default false, -- TXT/EPUB: páginas estimadas por palavras (~300/página)
  parts        jsonb not null default '[]',      -- [{n, de, ate, blocos, est_usd, status, liberado_usd, custo_usd}]
  enabled      boolean not null default true,    -- etiqueta interna: desligar o livro inteiro
  cost_usd     numeric(10, 4) not null default 0,
  created_at   timestamptz not null default now(),
  unique (user_id, file_sha256)
);
create table if not exists public.knowledge_principles (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  book_id     bigint not null references public.knowledge_books (id) on delete cascade,
  part        int not null default 1,
  theme       text not null check (theme in ('gancho', 'retencao', 'roteiro', 'titulo', 'thumbnail', 'seo', 'nicho', 'monetizacao', 'consistencia')),
  kind        text not null default 'principio' check (kind in ('principio', 'tatica', 'checklist')),
  text        text not null check (length(text) between 10 and 600),
  status      text not null default 'pendente' check (status in ('pendente', 'aprovado', 'rejeitado')),
  reviewed_at timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists knowledge_books_user_idx on public.knowledge_books (user_id);
create index if not exists knowledge_principles_book_idx on public.knowledge_principles (book_id, status);
create index if not exists knowledge_principles_user_theme_idx on public.knowledge_principles (user_id, theme, status);

alter table public.knowledge_books enable row level security;
alter table public.knowledge_principles enable row level security;
create policy "knowledge_books: dono" on public.knowledge_books for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "knowledge_principles: dono" on public.knowledge_principles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.knowledge_books from anon, authenticated;
revoke all on public.knowledge_principles from anon, authenticated;
grant select, insert, update on public.knowledge_books to authenticated;
grant select, insert, update on public.knowledge_principles to authenticated;
