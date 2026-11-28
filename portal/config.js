// Configuração PÚBLICA do portal. Só entram aqui valores que podem ficar expostos.
// A publishable key é protegida pelo RLS. A secret/service_role NUNCA entra aqui.
export const CONFIG = {
  supabaseUrl: "https://hsfpmimffnwzvnajkxkm.supabase.co",
  supabaseKey: "sb_publishable_yWoZGlSO1VXb65dn5Roqtw_8wJiSBW2",
  engineUrl: "http://127.0.0.1:8865",
  enginePollMs: 15000,
  youtubeDailyQuota: 10000,
};
