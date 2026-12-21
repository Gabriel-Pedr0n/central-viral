// Edge Function "imagem": imagem da cena por API (opcional, desligada por padrão, nunca automática).
// - Ações: "status" (sim/não da chave e se está ligado; nunca o valor), "estimar" (sem chamada externa) e "gerar".
// - Sem chave: "OpenAI não configurado: falta a chave", sem chamada externa. Desligado (imagem_ia.openai.ativo ≠ true): recusa.
// - O prompt é EXATAMENTE o "prompt completo da IMAGEM" da cena (o portal envia o mesmo texto do botão Copiar); nada é
//   reescrito nem cortado. Acima do limite: recusa com o motivo.
// - Padrão gpt-image-2.6-flare. Estimativa por imagem fixa por modelo/qualidade (providers.ts, marcada "estimativa");
//   o custo REGISTRADO é sempre pelos tokens medidos que a API devolve × preços do api_prices.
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
const PADRAO = "gpt-image-2.6-flare";
const NOME = { openai: "OpenAI" } as Record<string, string>;

async function setting(admin: SupabaseClient, userId: string, key: string) {
  const { data } = await admin.from("settings").select("value").eq("user_id", userId).eq("key", key).maybeSingle();
  return data?.value?.value;
}
// 8 primeiros caracteres do sha256 da frase da cena: vão no nome do arquivo para a recuperação saber se a frase mudou
async function fraseHash(frase: unknown) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(frase ?? "").trim()));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
}
const keyOf = (provider: string) => Deno.env.get(PROVIDERS[provider]?.secret ?? "")?.trim() || "";

async function price(admin: SupabaseClient, uid: string, provider: string, model: string, unit: string, variant: string) {
  const { data } = await admin.from("api_prices").select("price_usd").eq("user_id", uid).eq("provider", provider)
    .eq("model", model).eq("unit", unit).eq("variant", variant).eq("active", true).maybeSingle();
  const v = Number(data?.price_usd);
  return data?.price_usd != null && Number.isFinite(v) ? v : null;
}

/** Estimativa por imagem (sem chamada externa). */
function estimar(provider: string, model: string, quality: string) {
  const m = PROVIDERS[provider]?.models[model];
  if (!m) throw new HttpError(400, "modelo não disponível neste provedor");
  if (!m.qualities.includes(quality) || m.est[quality] == null) throw new HttpError(400, `qualidade ${quality} não disponível`);
  return m.est[quality];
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
        padrao: PADRAO, modelos: Object.fromEntries(Object.entries(P.models).map(([k, v]) => [k, { qualidades: v.qualities, estimativa: v.est, fonte: v.estFonte }])) });
    }

    const model = typeof body.model === "string" ? body.model : PADRAO;
    const quality = typeof body.quality === "string" ? body.quality : "medium";
    const aspect = body.aspect === "9:16" ? "9:16" : "16:9";
    const size = P.models[model]?.sizes[aspect];
    if (!size) throw new HttpError(400, "modelo não disponível neste provedor");

    if (body.action === "estimar") {
      const n = Math.max(1, Math.min(500, Math.round(Number(body.n) || 1)));
      const por = estimar(provider, model, quality);
      return reply(200, { por_imagem: por, total: Math.round(por * n * 10000) / 10000, n, size, estimativa: true, fonte: P.models[model].estFonte });
    }

    if (body.action === "gerar") {
      if (!ativo) throw new HttpError(403, `${nome} desligado (ligue em Carteira → Conexões de IA).`);
      const key = keyOf(provider);
      if (!key) throw new HttpError(409, `${nome} não configurado: falta a chave`);
      const pid = Number(body.production_id), idx = Number(body.scene_idx);
      const prompt = typeof body.prompt === "string" ? body.prompt : "";
      if (!prompt.trim()) throw new HttpError(400, "prompt da imagem vazio: detalhe a cena primeiro");
      if (prompt.length > P.promptMax) throw new HttpError(400, `prompt com ${prompt.length} caracteres passa do limite de ${P.promptMax} (não é cortado sozinho)`);
      const { data: pr } = await userDb.from("productions").select("id,channel_id,scenes,deleted_at").eq("id", pid).maybeSingle();
      if (!pr || !((pr.scenes ?? [])[idx])) throw new HttpError(404, "cena não encontrada");
      if (pr.deleted_at) throw new HttpError(409, "produção na Lixeira: restaure antes de gerar");

      const est = estimar(provider, model, quality);
      const { data: chk, error: chkErr } = await userDb.rpc("wallet_check", { cat: "imagem", estimate_usd: est });
      if (chkErr) throw new HttpError(500, chkErr.message);
      if (!chk?.ok) throw new HttpError(429, `Bloqueado pela Carteira: ${chk?.reason ?? "teto"}`);

      // B4: regeração = a cena já tem ou já teve imagem de IA (decidido aqui, não pelo portal). Só a regeração
      // consome do limite de 3 por cena (produção + hash da frase); a primeira geração não chama image_regen_take.
      const cena = (pr.scenes ?? [])[idx] as Record<string, unknown>;
      const ehIa = (m: unknown) => (m as Record<string, unknown> | null)?.source_type === "ia";
      const regeracao = ehIa(cena.media) || ((cena.media_hist ?? []) as unknown[]).some(ehIa);
      const fh = await fraseHash(cena.frase);
      let regens: number | null = null;
      if (regeracao) {
        const { data: n, error: rErr } = await admin.rpc("image_regen_take", { p_user: user.id, p_production: pid, p_frase_hash: fh });
        if (rErr) throw new HttpError(409, rErr.message);
        regens = Number(n);
      }

      let g;
      try { g = await P.gerar(key, { prompt, model, quality, size }); }
      catch (e) {   // falha: nada é cobrado nem gravado como custo; não tenta de novo; a regeração é devolvida
        if (regeracao) await admin.rpc("image_regen_release", { p_user: user.id, p_production: pid, p_frase_hash: fh });
        await admin.from("ai_usage").insert({ user_id: user.id, feature: "imagem_cena", model, provider, category: "imagem",
          unit: "imagem", quantity: 0, cost_usd: 0, status: "erro", input_tokens: 0, output_tokens: 0,
          error: String((e as Error).message ?? e).slice(0, 500), production_id: pid, channel_id: pr.channel_id ?? null });
        throw new HttpError(502, String((e as Error).message ?? e).slice(0, 300));
      }
      // custo REAL pelos tokens medidos (os dois modelos devolvem usage); sem usage, fica a estimativa e isso é anotado
      let custo = est, medido = false;
      if (g.usage) {
        const pOut = await price(admin, user.id, provider, model, "mtok_out", "imagem");
        const pTxt = await price(admin, user.id, provider, model, "mtok_in", "texto");
        const pImg = await price(admin, user.id, provider, model, "mtok_in", "imagem");
        if (pOut != null && pTxt != null) {
          custo = Math.round(((g.usage.output_image * pOut) + (g.usage.input_text * pTxt) + (g.usage.input_image * (pImg ?? 0))) / 1e6 * 1e6) / 1e6;
          medido = true;
        }
      }
      // o custo é registrado antes de guardar: a OpenAI já cobrou. Se o insert falhar (ex.: a produção foi excluída
      // durante a geração), grava de novo sem production_id: custo pago nunca some.
      const row = { user_id: user.id, feature: "imagem_cena", model, provider, category: "imagem", unit: "imagem",
        quantity: 1, cost_usd: custo, status: "ok", production_id: pid, channel_id: pr.channel_id ?? null,
        input_tokens: g.usage ? g.usage.input_text + g.usage.input_image : 0, output_tokens: g.usage?.output_image ?? 0,
        error: medido ? null : "custo estimado: a API não devolveu os tokens" };
      const { error: insErr } = await admin.from("ai_usage").insert(row);
      if (insErr) {
        const { error: ins2 } = await admin.from("ai_usage").insert({ ...row, production_id: null, channel_id: null,
          production_title: `produção #${pid} (excluída durante a geração)` });
        if (ins2) console.error("ai_usage não gravou", insErr.message, ins2.message);
      }
      const path = `${user.id}/${pid}/img_ia_${String(idx).padStart(2, "0")}_${Date.now()}_${fh}.png`;
      const { error: upErr } = await admin.storage.from("producoes").upload(path, g.bytes, { contentType: g.mime, upsert: false });
      if (upErr) throw new HttpError(500, `imagem gerada, mas não consegui guardar: ${upErr.message}`);
      return reply(200, { path, mime: g.mime, size, model, quality, provider, est_usd: est, cost_usd: custo, custo_medido: medido, usage: g.usage, regeracao, regens });
    }

    throw new HttpError(400, "ação inválida");
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: "erro interno" });
  }
});
