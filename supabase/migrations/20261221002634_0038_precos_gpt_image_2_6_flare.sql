-- 0038: preços do gpt-image-2.6-flare (OpenAI), só INSERT. Nada é apagado nem alterado.
-- Fonte: https://developers.openai.com/api/docs/pricing (conferida em 20/12/2026).
-- O 2.6 é cobrado por token (não há preço por imagem publicado). A estimativa por imagem usa o preço do
-- gpt-image-2 mais margem; o custo real vem dos tokens que a API devolve (usage).
insert into public.api_prices (user_id, provider, model, unit, variant, category, price_usd, source_url, checked_at, note)
select u.user_id, v.provider, v.model, v.unit, v.variant, 'imagem', v.price, 'https://developers.openai.com/api/docs/pricing', date '2026-12-20', v.note
from (select distinct user_id from public.api_prices where provider = 'openai' and model = 'gpt-image-2') u
cross join (values
  ('openai', 'gpt-image-2.6-flare', 'mtok_out', 'imagem', 30.00::numeric, 'tokens de saída de imagem'),
  ('openai', 'gpt-image-2.6-flare', 'mtok_in',  'texto',   5.00::numeric, 'tokens de entrada de texto'),
  ('openai', 'gpt-image-2.6-flare', 'mtok_in',  'imagem',  8.00::numeric, 'tokens de entrada de imagem (só edição)')
) as v(provider, model, unit, variant, price, note)
on conflict (user_id, provider, model, unit, variant) do nothing;
