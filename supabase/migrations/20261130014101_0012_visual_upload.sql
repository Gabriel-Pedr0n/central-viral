-- Visual por upload (Gemini / clipes próprios), modo visual por produção e padrões por canal.
-- Só adiciona colunas (sem DROP).

alter table public.productions
  add column if not exists visual_mode text not null default 'imagens'
    check (visual_mode in ('imagens', 'animacao', 'misto')),
  add column if not exists style_block text check (length(style_block) <= 3000),
  add column if not exists visual_approved_at timestamptz;
comment on column public.productions.visual_mode is 'imagens = 1 imagem por cena (zoom/pan); animacao = 1 clipe MP4 por cena; misto = imagem ou clipe por cena.';

alter table public.my_channels
  add column if not exists default_visual_mode text not null default 'imagens'
    check (default_visual_mode in ('imagens', 'animacao', 'misto')),
  add column if not exists default_style_block text check (length(default_style_block) <= 3000),
  add column if not exists measured_wpm numeric(6, 1) check (measured_wpm between 60 and 260);
comment on column public.my_channels.measured_wpm is 'Palavras por minuto medidas na última narração desta voz (estima a duração das cenas antes de narrar).';
