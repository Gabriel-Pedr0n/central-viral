-- 0019 · Vídeo longo 16:9 (foco principal). Troca aprovada: productions_format_check passa a aceitar 'long'.
-- DROP + ADD da regra; nenhum dado muda (as produções existentes continuam 'shorts').
alter table public.productions drop constraint if exists productions_format_check;
alter table public.productions add constraint productions_format_check check (format in ('shorts', 'long'));
