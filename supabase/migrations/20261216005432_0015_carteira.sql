-- 0015 · Carteira de custos: preços editáveis, ai_usage por provedor/categoria, teto por categoria e por chamada.
-- Só acréscimos. Único UPDATE: preencher provider/category nas linhas antigas de ai_usage (todas são Anthropic).

-- ---------- preços ----------
create table if not exists public.api_prices (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references auth.users (id) on delete cascade,
  provider       text not null check (provider in ('anthropic', 'google', 'openai', 'elevenlabs')),
  category       text not null check (category in ('texto', 'imagem', 'video', 'voz')),
  model          text not null check (char_length(model) between 1 and 120),
  unit           text not null check (unit in ('mtok_in', 'mtok_out', 'mtok_cache_read', 'mtok_cache_write',
                                               'imagem', 'segundo', 'caractere')),
  variant        text not null default '' check (char_length(variant) <= 80),  -- ex.: '720p', 'low 1024x1024'
  price_usd      numeric(12,6) check (price_usd is null or price_usd >= 0),     -- null = sem preço confirmado (bloqueia)
  source_url     text check (source_url ~ '^https://'),
  checked_at     date,
  note           text check (char_length(note) <= 500),
  active         boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint api_prices_unique unique (user_id, provider, model, unit, variant)
);
comment on table public.api_prices is 'Preços usados nas estimativas da Carteira. Conferir nas páginas oficiais (source_url, checked_at).';
create index if not exists api_prices_user_idx on public.api_prices (user_id);
create trigger trg_api_prices_updated_at before update on public.api_prices
  for each row execute function public.set_updated_at();
alter table public.api_prices enable row level security;
create policy "api_prices: dono" on public.api_prices for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.api_prices from anon, authenticated;
grant select, insert, update, delete on public.api_prices to authenticated;

-- ---------- ai_usage por provedor ----------
alter table public.ai_usage
  add column if not exists provider      text,
  add column if not exists category      text,
  add column if not exists unit          text,
  add column if not exists quantity      numeric(14,3),
  add column if not exists production_id bigint references public.productions (id) on delete set null,
  add column if not exists channel_id    bigint references public.my_channels (id) on delete set null;
update public.ai_usage set provider = 'anthropic' where provider is null;
update public.ai_usage set category = 'texto' where category is null;
alter table public.ai_usage alter column provider set default 'anthropic';
alter table public.ai_usage alter column category set default 'texto';
create index if not exists ai_usage_production_idx on public.ai_usage (production_id);
create index if not exists ai_usage_channel_idx on public.ai_usage (channel_id);

-- ---------- gasto do mês por provedor/categoria ----------
create or replace view public.wallet_monthly with (security_invoker = true) as
  select user_id, coalesce(provider, 'anthropic') as provider, coalesce(category, 'texto') as category,
         (date_trunc('month', created_at at time zone 'America/Sao_Paulo'))::date as month,
         count(*) filter (where status in ('ok', 'recusado'))::int as paid_calls,
         count(*) filter (where status = 'cache')::int as cache_hits,
         coalesce(sum(cost_usd), 0)::numeric(12,4) as cost_usd
  from public.ai_usage
  group by 1, 2, 3, 4;

create or replace view public.production_costs with (security_invoker = true) as
  select p.id as production_id, p.user_id, p.title, p.channel_id,
         coalesce(sum(u.cost_usd), 0)::numeric(12,4) as cost_usd,
         coalesce(sum(u.cost_usd) filter (where u.category = 'texto'), 0)::numeric(12,4) as texto_usd,
         coalesce(sum(u.cost_usd) filter (where u.category = 'imagem'), 0)::numeric(12,4) as imagem_usd,
         coalesce(sum(u.cost_usd) filter (where u.category = 'video'), 0)::numeric(12,4) as video_usd,
         coalesce(sum(u.cost_usd) filter (where u.category = 'voz'), 0)::numeric(12,4) as voz_usd,
         count(u.id) filter (where u.status in ('ok', 'recusado'))::int as paid_calls
  from public.productions p left join public.ai_usage u on u.production_id = p.id
  group by p.id;

create or replace view public.channel_costs with (security_invoker = true) as
  select c.id as channel_id, c.user_id, c.name,
         coalesce(sum(u.cost_usd), 0)::numeric(12,4) as cost_usd,
         count(distinct u.production_id)::int as productions
  from public.my_channels c
  left join public.ai_usage u on u.channel_id = c.id
     or (u.channel_id is null and u.production_id in (select id from public.productions where channel_id = c.id))
  group by c.id;

grant select on public.wallet_monthly, public.production_costs, public.channel_costs to authenticated;
revoke all on public.wallet_monthly, public.production_costs, public.channel_costs from anon;

-- ---------- tetos e checagem ----------
-- Tetos em settings: wallet.<categoria>.monthly_usd e wallet.<categoria>.per_call_usd.
-- Texto (Anthropic) continua em ai.monthly_budget_usd. Padrões: texto 3/mês; video 10/mês e 2/chamada; imagem 5/mês.
create or replace function public.wallet_limits(cat text)
returns jsonb language sql stable security invoker set search_path = public as $$
  select jsonb_build_object(
    'monthly_usd', coalesce(
      (select (value->>'value')::numeric from settings where user_id = (select auth.uid())
         and key = case when cat = 'texto' then 'ai.monthly_budget_usd' else 'wallet.' || cat || '.monthly_usd' end),
      case cat when 'texto' then 3 when 'video' then 10 when 'imagem' then 5 else 0 end),
    'per_call_usd', coalesce(
      (select (value->>'value')::numeric from settings where user_id = (select auth.uid()) and key = 'wallet.' || cat || '.per_call_usd'),
      case cat when 'video' then 2 else null end),
    'spent_usd', coalesce((select sum(cost_usd) from ai_usage where user_id = (select auth.uid())
         and coalesce(category, 'texto') = cat
         and created_at >= (date_trunc('month', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo')), 0)
  );
$$;

create or replace function public.wallet_check(cat text, estimate_usd numeric)
returns jsonb language plpgsql stable security invoker set search_path = public as $$
declare
  l jsonb := public.wallet_limits(cat);
  m numeric := (l->>'monthly_usd')::numeric;
  pc numeric := (l->>'per_call_usd')::numeric;
  s numeric := (l->>'spent_usd')::numeric;
begin
  if cat not in ('texto', 'imagem', 'video', 'voz') then
    return jsonb_build_object('ok', false, 'reason', 'categoria inválida');
  end if;
  if estimate_usd is null then
    return l || jsonb_build_object('ok', false, 'reason', 'sem preço cadastrado para este modelo: preencha na Carteira');
  end if;
  if pc is not null and estimate_usd > pc then
    return l || jsonb_build_object('ok', false, 'reason',
      format('estimativa US$ %s passa do teto por chamada (US$ %s)', round(estimate_usd, 2), round(pc, 2)));
  end if;
  if s + estimate_usd > m then
    return l || jsonb_build_object('ok', false, 'reason',
      format('o teto do mês (US$ %s) seria ultrapassado: já gastos US$ %s + estimativa US$ %s', round(m, 2), round(s, 2), round(estimate_usd, 2)));
  end if;
  return l || jsonb_build_object('ok', true, 'remaining_usd', round(m - s - estimate_usd, 4));
end $$;

revoke all on function public.wallet_limits(text), public.wallet_check(text, numeric) from public, anon;
grant execute on function public.wallet_limits(text), public.wallet_check(text, numeric) to authenticated;

-- ---------- preços iniciais (conferidos em 2026-12-15 nas páginas oficiais) ----------
insert into public.api_prices (user_id, provider, category, model, unit, variant, price_usd, source_url, checked_at, note)
select p.id, v.provider, v.category, v.model, v.unit, v.variant, v.price, v.url, date '2026-12-15', v.note
from public.profiles p
cross join (values
  ('anthropic','texto','claude-sonnet-5-5','mtok_in','',2.00,'https://platform.claude.com/docs/en/models/sonnet-5-5/overview',null),
  ('anthropic','texto','claude-sonnet-5-5','mtok_out','',10.00,'https://platform.claude.com/docs/en/models/sonnet-5-5/overview',null),
  ('anthropic','texto','claude-sonnet-5-5','mtok_cache_read','',0.10,'https://platform.claude.com/docs/en/models/sonnet-5-5/overview',null),
  ('anthropic','texto','claude-sonnet-5-5','mtok_cache_write','',2.50,'https://platform.claude.com/docs/en/models/sonnet-5-5/overview','cache de 5 min'),
  ('google','video','gemini-omni-1.2-flash','segundo','360p',0.023,'https://aistudio.google.com/docs/pricing','US$ 12/MTok de vídeo; 1.931 tokens/s'),
  ('google','video','gemini-omni-1.2-flash','segundo','720p',0.07,'https://aistudio.google.com/docs/pricing','US$ 12/MTok de vídeo; 5.792 tokens/s (padrão do sistema)'),
  ('google','video','gemini-omni-1.2-flash','segundo','1080p',0.104,'https://aistudio.google.com/docs/pricing','com upsampling; 8.688 tokens/s'),
  ('google','video','gemini-omni-1.2-flash','mtok_in','',1.50,'https://aistudio.google.com/docs/pricing','texto/imagem/vídeo de entrada'),
  ('google','imagem','gemini-nano-banana-3','imagem','1K',0.0336,'https://aistudio.google.com/docs/pricing','US$ 30/MTok de imagem'),
  ('google','imagem','gemini-nano-banana-3','imagem','2K',0.0504,'https://aistudio.google.com/docs/pricing',null),
  ('google','imagem','gemini-3.1-flash-image','imagem','1K',0.067,'https://aistudio.google.com/docs/pricing','US$ 60/MTok de imagem'),
  ('google','imagem','gemini-3.1-flash-image','imagem','2K',0.101,'https://aistudio.google.com/docs/pricing',null),
  ('google','imagem','gemini-3-pro-image','imagem','1K',null,'https://aistudio.google.com/docs/pricing','não confirmado na leitura da página'),
  ('google','texto','gemini-3.8-flash','mtok_in','',0.75,'https://aistudio.google.com/docs/pricing','até 31/12/2026; US$ 1,50 a partir de 01/01/2027'),
  ('google','texto','gemini-3.8-flash','mtok_out','',3.75,'https://aistudio.google.com/docs/pricing','até 31/12/2026; US$ 7,50 a partir de 01/01/2027'),
  ('openai','imagem','gpt-image-2','imagem','low 1024x1024',0.006,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','low 1024x1536',0.005,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','low 1536x1024',0.005,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','medium 1024x1024',0.053,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','medium 1024x1536',0.041,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','medium 1536x1024',0.041,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','high 1024x1024',0.211,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','high 1024x1536',0.165,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','imagem','high 1536x1024',0.165,'https://developers.openai.com/api/docs/guides/image-generation',null),
  ('openai','imagem','gpt-image-2','mtok_out','imagem',30.00,'https://developers.openai.com/api/docs/pricing','tokens de saída de imagem'),
  ('openai','imagem','gpt-image-2','mtok_in','texto',5.00,'https://developers.openai.com/api/docs/pricing','tokens de entrada de texto'),
  ('openai','video','sora','segundo','',null,'https://developers.openai.com/api/docs/pricing','sem preço de vídeo nas páginas lidas'),
  ('elevenlabs','voz','eleven_multilingual_v2','caractere','',null,'https://elevenlabs.io/pricing','desligado; preço depende do plano (créditos)')
) as v(provider, category, model, unit, variant, price, url, note)
on conflict (user_id, provider, model, unit, variant) do nothing;
