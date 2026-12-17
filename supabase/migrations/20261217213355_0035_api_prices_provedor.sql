-- Carteira: regra de provedor aceita qualquer nome simples (minimax e futuros), sem novo DROP no futuro.
-- RASCUNHO (não aplicado). Uma transação; só troca a REGRA (constraint); nenhum dado é alterado ou apagado.
begin;
alter table public.api_prices drop constraint api_prices_provider_check;                        -- << DROP (só a regra)
alter table public.api_prices add constraint api_prices_provider_check
  check (provider ~ '^[a-z0-9_]{2,30}$');                                                       -- todos os atuais passam
commit;
