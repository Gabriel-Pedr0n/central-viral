-- Meus Canais: arquivar canal sem apagar nada. Só ADD COLUMN IF NOT EXISTS (sem DROP, sem DELETE).
alter table public.my_channels add column if not exists archived_at timestamptz;
comment on column public.my_channels.archived_at is 'arquivado: some da lista de Meus Canais e o coletor deixa de acompanhar; nada é apagado';
