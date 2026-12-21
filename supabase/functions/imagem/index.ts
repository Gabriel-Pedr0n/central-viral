// Edge Function "imagem": imagem da cena por API (opcional, desligada por padrão, nunca automática).
// - Ações: "status" (sim/não da chave e se está ligado; nunca o valor), "estimar" (sem chamada externa) e "gerar".
// - Sem chave: "OpenAI não configurado: falta a chave", sem chamada externa. Desligado (imagem_ia.openai.ativo ≠ true): recusa.
// - O prompt é EXATAMENTE o "prompt completo da IMAGEM" da cena (o portal envia o mesmo texto do botão Copiar); nada é
//   reescrito nem cortado. Acima do limite: recusa com o motivo.
// - Custo: gpt-image-2 por imagem (api_prices); 2.6-flare estimado pelo gpt-image-2 + margem e cobrado pelos tokens reais.
// - wallet_check('imagem'); falha não é cobrada nem retentada. Imagem no Storage "producoes"; custo em ai_usage.
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.119.2";
import { PROVIDERS } from "./providers.ts";

const ALLOWED_ORIGINS = new Set(["https://gabriel-pedr0n.github.io", "http://127.0.0.1:5500", "http://localhost:5500"]);
const cors = (origin: string | null) => ({
  "Access-Control-Allow-Origin": origin && ALLOWED_ORIGINS.has(origin) ? origin : "https://gabriel-pedr0n.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Vary": "Origin",
});
class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }
const MARGEM_TOKENS = 1.3;   // estimativa dos modelos cobrados por token = preço do gpt-image-2 × 1,3
const NOME = { openai: "OpenAI" } as Record<string, string>;

async function setting(admin: SupabaseClient, userId: string, key: string) {
  const { data } = await admin.from("settings").select("value").eq("user_id", userId).eq("key", key).maybeSingle();
  return data?.value?.value;
}
const keyOf = (provider: string) => Deno.env.get(PROVIDERS[provider]?.secret ?? "")?.trim() || "";

async function price(admin: SupabaseClient, uid: string, provider: string, model: string, unit: string, variant: string) {
  const { data } = await admin.from("api_prices").select("price_usd").eq("user_id", uid).eq("provider", provider)
    .eq("model", model).eq("unit", unit).eq("variant", variant).eq("active", true).maybeSingle();
  const v = Number(data?.price_usd);
  return data?.price_usd != null && Number.isFinite(v) ? v : null;
}

/** Estimativa por imagem (sem chamada externa). */
async function estimar(admin: SupabaseClient, uid: string, provider: string, model: string, quality: string, size: string) {
  const P = PROVIDERS[provider];
  const m = P?.models[model];
  if (!m) throw new HttpError(400, "modelo não disponível neste provedor");
  if (!m.qualities.includes(quality)) throw new HttpError(400, `qualidade ${quality} não disponível`);
  const base = await price(admin, uid, provider, "gpt-image-2", "imagem", `${quality} ${size}`);
  if (base == null) throw new HttpError(400, "sem preço cadastrado para esta qualidade e tamanho: chamada bloqueada");
  return m.perImage ? base : Math.round(base * MARGEM_TOKENS * 10000) / 10000;
}

Deno.serve(async (req) => {
  const headers = { ...cors(req.headers.get("origin")), "Content-Type": "application/json" };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers });
  if (req.method !== "POST") return reply(405, { error: "use POST" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.startsWith("Bearer ")) return reply(401, { error: "faça login" });
  const userDb = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: { user } } = await userDb.auth.getUser(auth.slice(7));
  if (!user) return reply(401, { error: "sessão inválida" });
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const provider = typeof body.provider === "string" ? body.provider : "openai";
    const P = PROVIDERS[provider];
    if (!P) throw new HttpError(400, "provedor desconhecido");
    const nome = NOME[provider] ?? provider;
    const ativo = (await setting(admin, user.id, `imagem_ia.${provider}.ativo`)) === true;

    if (body.action === "status") {
      return reply(200, { provider, chave: !!keyOf(provider), ativo, prompt_max: P.promptMax,
        modelos: Object.fromEntries(Object.entries(P.models).map(([k, v]) => [k, { qualidades: v.qualities, por_imagem: v.perImage }])) });
    }

    const model = typeof body.model === "string" ? body.model : "gpt-image-2";
    const quality = typeof body.quality === "string" ? body.quality : "medium";
    const aspect = body.aspect === "9:16" ? "9:16" : "16:9";
    const size = P.models[model]?.sizes[aspect];
    if (!size) throw new HttpError(400, "modelo não disponível neste provedor");

    if (body.action === "estimar") {
      const n = Math.max(1, Math.min(500, Math.round(Number(body.n) || 1)));
      const por = await estimar(admin, user.id, provider, model, quality, size);
      return reply(200, { por_imagem: por, total: Math.round(por * n * 10000) / 10000, n, size, por_token: !P.models[model].perImage });
    }

    if (body.action === "gerar") {
      if (!ativo) throw new HttpError(403, `${nome} desligado (ligue em Carteira → Conexões de IA).`);
      const key = keyOf(provider);
      if (!key) throw new HttpError(409, `${nome} não configurado: falta a chave`);
      const pid = Number(body.production_id), idx = Number(body.scene_idx);
      const prompt = typeof body.prompt === "string" ? body.prompt : "";
      if (!prompt.trim()) throw new HttpError(400, "prompt da imagem vazio: detalhe a cena primeiro");
      if (prompt.length > P.promptMax) throw new HttpError(400, `prompt com ${prompt.length} caracteres passa do limite de ${P.promptMax} (não é cortado sozinho)`);
      const { data: pr } = await userDb.from("productions").select("id,channel_id,scenes").eq("id", pid).maybeSingle();
      if (!pr || !((pr.scenes ?? [])[idx])) throw new HttpError(404, "cena não encontrada");

      const est = await estimar(admin, user.id, provider, model, quality, size);
      const { data: chk, error: chkErr } = await userDb.rpc("wallet_check", { cat: "imagem", estimate_usd: est });
      if (chkErr) throw new HttpError(500, chkErr.message);
      if (!chk?.ok) throw new HttpError(429, `Bloqueado pela Carteira: ${chk?.reason ?? "teto"}`);

      let g;
      try { g = await P.gerar(key, { prompt, model, quality, size }); }
      catch (e) {   // falha: nada é cobrado nem gravado como custo; não tenta de novo
        await admin.from("ai_usage").insert({ user_id: user.id, feature: "imagem_cena", model, provider, category: "imagem",
          unit: "imagem", quantity: 0, cost_usd: 0, status: "erro", input_tokens: 0, output_tokens: 0,
          error: String((e as Error).message ?? e).slice(0, 500), production_id: pid, channel_id: pr.channel_id ?? null });
        throw new HttpError(502, String((e as Error).message ?? e).slice(0, 300));
      }
      // custo real: por imagem (gpt-image-2) ou pelos tokens devolvidos (2.6-flare)
      let custo = est;
      if (!P.models[model].perImage && g.usage) {
        const pOut = await price(admin, user.id, provider, model, "mtok_out", "imagem");
        const pTxt = await price(admin, user.id, provider, model, "mtok_in", "texto");
        const pImg = await price(admin, user.id, provider, model, "mtok_in", "imagem");
        if (pOut != null && pTxt != null) custo = Math.round(((g.usage.output_image * pOut) + (g.usage.input_text * pTxt) + (g.usage.input_image * (pImg ?? 0))) / 1e6 * 1e6) / 1e6;
      }
      // o custo é registrado antes de guardar: a OpenAI já cobrou, mesmo que o Storage falhe
      await admin.from("ai_usage").insert({ user_id: user.id, feature: "imagem_cena", model, provider, category: "imagem", unit: "imagem",
        quantity: 1, cost_usd: custo, status: "ok", production_id: pid, channel_id: pr.channel_id ?? null,
        input_tokens: g.usage ? g.usage.input_text + g.usage.input_image : 0, output_tokens: g.usage?.output_image ?? 0 });
      const path = `${user.id}/${pid}/img_ia_${String(idx).padStart(2, "0")}_${Date.now()}.png`;
      const { error: upErr } = await admin.storage.from("producoes").upload(path, g.bytes, { contentType: g.mime, upsert: false });
      if (upErr) throw new HttpError(500, `imagem gerada, mas não consegui guardar: ${upErr.message}`);
      return reply(200, { path, mime: g.mime, size, model, quality, provider, est_usd: est, cost_usd: custo });
    }

    throw new HttpError(400, "ação inválida");
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: "erro interno" });
  }
});
