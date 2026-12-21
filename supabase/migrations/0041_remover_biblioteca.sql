-- 0041 (RASCUNHO, NÃO APLICAR sem o ok do usuário): remove a Biblioteca de Conhecimento do banco.
-- Contagem em 21/12/2026: knowledge_books = 2, knowledge_principles = 28, ai_results (biblioteca_extrair) = 2.
-- ai_usage NÃO é tocado: as 2 chamadas (US$ 0,036) continuam na Carteira; ai_usage.result_id dessas linhas vira null.
-- Nenhuma outra tabela, view, função, gatilho ou bucket depende delas (conferido em pg_constraint, pg_views, pg_proc e storage).
-- Os arquivos dos livros no PC (engine/workspace/biblioteca/) NÃO são apagados por isto.
begin;
delete from public.ai_results where feature = 'biblioteca_extrair';   -- 2 linhas (cache da extração)
drop table if exists public.knowledge_principles;                    -- 28 linhas (políticas RLS saem junto)
drop table if exists public.knowledge_books;                         -- 2 linhas
commit;
