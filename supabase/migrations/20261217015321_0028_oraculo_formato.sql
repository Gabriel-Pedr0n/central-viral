-- Oráculo: formato do vídeo separado do tema (mesma chamada do Haiku) e subtema bloqueado. Só aditiva (ADD COLUMN).
alter table public.video_topics add column if not exists format text
  check (format is null or format in ('animacao_3d', 'imagens_narradas', 'arquivo_real', 'mapas_animados', 'apresentador', 'outro'));
alter table public.topics add column if not exists blocked boolean not null default false;
comment on column public.topics.blocked is 'bloqueado: fica na classificação, mas nunca vira oportunidade, card nem ideia de canal';
