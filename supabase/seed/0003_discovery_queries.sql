-- Buscas iniciais de descoberta (formatos faceless). Idempotente.
-- Dono: o primeiro usuário admin.
insert into public.discovery_queries (user_id, query, lang, region, category)
select p.id, q.query, q.lang, q.region, q.category
from (values
  -- EN
  ('faceless history documentary',          'en', null, 'historia'),
  ('dark history explained',                'en', null, 'historia'),
  ('ancient civilizations documentary',     'en', null, 'documentario'),
  ('true story documentary narrated',       'en', null, 'documentario'),
  ('unsolved mysteries documentary',        'en', null, 'documentario'),
  ('facts you didn''t know',                'en', null, 'curiosidades'),
  ('what if scenario explained',            'en', null, 'curiosidades'),
  ('3d animation explained',                'en', null, 'animacao_3d'),
  ('3d animated history',                   'en', null, 'animacao_3d'),
  ('geography explained with maps',         'en', null, 'mapas'),
  -- ES
  ('documental historia narrado',           'es', null, 'documentario'),
  ('historia oscura explicada',             'es', null, 'historia'),
  ('civilizaciones antiguas documental',    'es', null, 'historia'),
  ('misterios sin resolver documental',     'es', null, 'documentario'),
  ('curiosidades que no sabías',            'es', null, 'curiosidades'),
  ('qué pasaría si explicado',              'es', null, 'curiosidades'),
  ('animación 3d explicación',              'es', null, 'animacao_3d'),
  ('historia animada en 3d',                'es', null, 'animacao_3d'),
  ('mapas explicados geografía',            'es', null, 'mapas'),
  ('geopolítica explicada con mapas',       'es', null, 'mapas'),
  -- PT
  ('documentário história narrado',         'pt', 'BR', 'documentario'),
  ('história sombria explicada',            'pt', 'BR', 'historia'),
  ('civilizações antigas documentário',     'pt', 'BR', 'historia'),
  ('mistérios não resolvidos documentário', 'pt', 'BR', 'documentario'),
  ('curiosidades que você não sabia',       'pt', 'BR', 'curiosidades'),
  ('o que aconteceria se',                  'pt', 'BR', 'curiosidades'),
  ('animação 3d explicação',                'pt', 'BR', 'animacao_3d'),
  ('história em animação 3d',               'pt', 'BR', 'animacao_3d'),
  ('mapas explicados geografia',            'pt', 'BR', 'mapas'),
  ('geopolítica explicada mapa',            'pt', 'BR', 'mapas')
) as q(query, lang, region, category)
cross join (
  select id from public.profiles where role = 'admin' order by created_at limit 1
) p
on conflict (user_id, query, lang) do nothing;
