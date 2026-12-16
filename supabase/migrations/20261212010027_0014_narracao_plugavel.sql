-- 0014 · Narração plugável (upload de áudio / voz provisória local / ElevenLabs desligado por padrão)
-- Só acréscimos: nenhuma coluna ou dado é apagado.

alter table public.my_channels
  add column if not exists narration_mode     text not null default 'upload'
    check (narration_mode in ('upload', 'elevenlabs', 'provisoria')),
  add column if not exists wpm                numeric(5,1) not null default 140 check (wpm between 60 and 260),
  add column if not exists pronunciation_note text check (char_length(pronunciation_note) <= 2000);

alter table public.productions
  add column if not exists narration_mode     text not null default 'upload'
    check (narration_mode in ('upload', 'elevenlabs', 'provisoria')),
  add column if not exists pronunciation_note text check (char_length(pronunciation_note) <= 2000),
  add column if not exists alignment          jsonb,   -- {scene_times[[s,e]], warnings[], misheard[], wpm, model}
  add column if not exists preview            jsonb;   -- prévia muda {path, duration_s, size_mb, created_at}

comment on column public.productions.narration is
  '{path, duration_s, words:[{w,s,e}], source: upload|elevenlabs|provisoria, provisional, chars, voice_id?}';

-- Estimativa de duração (palavras ÷ wpm do canal; 140 sem canal). security invoker: RLS vale.
create or replace function public.production_estimate(pid bigint)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  with p as (
    select pr.id, pr.script, pr.scenes, coalesce(c.wpm, 140)::numeric as wpm
    from productions pr left join my_channels c on c.id = pr.channel_id
    where pr.id = pid
  ), t as (
    select p.*, trim(coalesce(p.script->>'gancho_escolhido', '') || ' ' || coalesce(p.script->>'narracao', '')) as txt from p
  )
  select jsonb_build_object(
    'wpm', t.wpm,
    'chars', char_length(t.txt),
    'words', coalesce(array_length(regexp_split_to_array(nullif(t.txt, ''), '\s+'), 1), 0),
    'duration_s', round(coalesce(array_length(regexp_split_to_array(nullif(t.txt, ''), '\s+'), 1), 0) / t.wpm * 60, 1),
    'scenes', coalesce((
      select jsonb_agg(jsonb_build_object(
        'idx', s.ord - 1,
        'words', coalesce(array_length(regexp_split_to_array(nullif(trim(s.v->>'frase'), ''), '\s+'), 1), 0),
        'chars', char_length(coalesce(s.v->>'frase', '')),
        'duration_s', round(greatest(coalesce(array_length(regexp_split_to_array(nullif(trim(s.v->>'frase'), ''), '\s+'), 1), 0), 1) / t.wpm * 60, 1)
      ) order by s.ord)
      from jsonb_array_elements(coalesce(t.scenes, '[]'::jsonb)) with ordinality as s(v, ord)
    ), '[]'::jsonb)
  ) from t;
$$;

revoke all on function public.production_estimate(bigint) from public, anon;
grant execute on function public.production_estimate(bigint) to authenticated;
