-- Índices para chaves estrangeiras (sugestão do advisor de performance).
create index if not exists channel_favorites_channel_idx on public.channel_favorites (channel_id);
create index if not exists channels_discovered_by_query_idx on public.channels (discovered_by_query);
create index if not exists api_quota_log_user_idx on public.api_quota_log (user_id);
