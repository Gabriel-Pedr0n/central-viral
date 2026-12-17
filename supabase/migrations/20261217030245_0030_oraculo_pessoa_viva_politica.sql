-- Oráculo: subtemas "Política e eleições" e "E se… geopolítica" sempre marcam pessoa real viva (código no banco).
-- Sem DROP: função com CREATE OR REPLACE e gatilho criado só se ainda não existir.
create or replace function public.video_topics_force_person() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.topic_id is not null and exists (select 1 from public.topics t where t.id = new.topic_id and t.slug in ('politica_eleicoes', 'e_se_geopolitica')) then
    new.real_person := true;
  end if;
  return new;
end $$;
do $$ begin
  if not exists (select 1 from pg_trigger where tgname = 'video_topics_force_person' and tgrelid = 'public.video_topics'::regclass) then
    create trigger video_topics_force_person before insert or update on public.video_topics
      for each row execute function public.video_topics_force_person();
  end if;
end $$;
-- linhas já classificadas (mudou 2 linhas em 17/12/2026)
update public.video_topics v set real_person = true
  from public.topics t where t.id = v.topic_id and t.slug in ('politica_eleicoes', 'e_se_geopolitica') and v.real_person is distinct from true;
