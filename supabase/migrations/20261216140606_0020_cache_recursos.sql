-- 0020 · Cache da IA aceita todos os recursos (Fases 2 e 3). Troca aprovada: ai_results_feature_check
-- deixa de ser uma lista fixa e passa a validar só o formato do nome (letras minúsculas e _). Nenhum dado muda.
alter table public.ai_results drop constraint if exists ai_results_feature_check;
alter table public.ai_results add constraint ai_results_feature_check check (feature ~ '^[a-z_]{2,40}$');
