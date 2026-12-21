// Edge Function "video": clipes por IA (imagem da cena → vídeo). Opção extra, desligada por padrão.
// - Ações: "status" (só sim/não da chave e se está ligado; nunca o valor), "criar" e "consultar".
// - Sem a chave nos Secrets: responde "MiniMax não configurado: falta a chave" e não chama nada externo.
// - Desligado (settings video_ia.ativo = false): recusa "criar". Nada é chamado sozinho: só pelo botão, depois da
//   Carteira (estimativa + confirmação do usuário).
// - Tetos: preço por segundo ≤ wallet.video.max_usd_por_segundo; wallet_check('video', estimativa) (por clipe e mensal).
// - Falha não reenvia sozinha. O clipe é baixado para o Storage "producoes"; o custo vai para ai_usage (categoria vídeo).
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
async function setting(admin: SupabaseClient, userId: string, key: string) {
  const { data } = await admin.from("settings").select("value").eq("user_id", userId).eq("key", key).maybeSingle();
  return data?.value?.value;
}
const keyOf = (provider: string) => Deno.env.get(PROVIDERS[provider]?.secret ?? "")?.trim() || "";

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
    const provider = typeof body.provider === "string" ? body.provider : "minimax";
    const P = PROVIDERS[provider];
    if (!P) throw new HttpError(400, "provedor desconhecido");

    if (body.action === "status") {
      return reply(200, { provider, chave: !!keyOf(provider), ativo: (await setting(admin, user.id, "video_ia.ativo")) === true,
        modelos: Object.keys(P.models), prompt_max: P.promptMax });
    }

    if (body.action === "criar") {
      if ((await setting(admin, user.id, "video_ia.ativo")) !== true) throw new HttpError(403, "Vídeo por IA desligado (ligue em Carteira → Conexões de IA).");
      const key = keyOf(provider);
      if (!key) throw new HttpError(409, "MiniMax não configurado: falta a chave");
      const pid = Number(body.production_id), idx = Number(body.scene_idx);
      const model = typeof body.model === "string" ? body.model : String((await setting(admin, user.id, "video_ia.modelo_padrao")) ?? "MiniMax-H3-Lite");
      const resolution = typeof body.resolution === "string" ? body.resolution : "768P";
      const duration = Math.round(Number(body.duration));
      const prompt = typeof body.prompt === "string" ? body.prompt : "";
      const sourcePath = typeof body.source_path === "string" ? body.source_path : "";
      const m = P.models[model];
      if (!m) throw new HttpError(400, "modelo não disponível neste provedor");
      if (!m.resolutions.includes(resolution)) throw new HttpError(400, `resolução ${resolution} não existe no ${model}`);
      if (!(duration >= m.minS && duration <= m.maxS)) throw new HttpError(400, `duração deve ser de ${m.minS} a ${m.maxS} s`);
      if (!prompt.trim()) throw new HttpError(400, "prompt de vídeo vazio");
      if (prompt.length > P.promptMax) throw new HttpError(400, `prompt com ${prompt.length} caracteres passa do limite de ${P.promptMax} (não é cortado sozinho)`);
      if (!sourcePath.startsWith(`${user.id}/`)) throw new HttpError(400, "imagem inválida");
      const { data: pr } = await userDb.from("productions").select("id,channel_id,scenes,deleted_at").eq("id", pid).maybeSingle();
      if (!pr || !((pr.scenes ?? [])[idx])) throw new HttpError(404, "cena não encontrada");
      if (pr.deleted_at) throw new HttpError(409, "produção na Lixeira: restaure antes de gerar");

      const { data: preco } = await admin.from("api_prices").select("price_usd").eq("user_id", user.id).eq("provider", provider)
        .eq("model", model).eq("unit", "segundo").eq("variant", resolution).eq("active", true).maybeSingle();
      const porSeg = Number(preco?.price_usd);
      if (!Number.isFinite(porSeg)) throw new HttpError(400, "sem preço cadastrado para este modelo e resolução: chamada bloqueada");
      const tetoSeg = Number((await setting(admin, user.id, "wallet.video.max_usd_por_segundo")) ?? 0.05);
      if (porSeg > tetoSeg) throw new HttpError(400, `US$ ${porSeg}/s passa do teto de US$ ${tetoSeg}/s`);
      const est = Math.round(porSeg * duration * 10000) / 10000;
      const { data: chk, error: chkErr } = await userDb.rpc("wallet_check", { cat: "video", estimate_usd: est });
      if (chkErr) throw new HttpError(500, chkErr.message);
      if (!chk?.ok) throw new HttpError(429, `Bloqueado pela Carteira: ${chk?.reason ?? "teto"}`);

      const { data: signed, error: sErr } = await admin.storage.from("producoes").createSignedUrl(sourcePath, 900);
      if (sErr || !signed?.signedUrl) throw new HttpError(400, "não consegui ler a imagem da cena");
      const { data: job, error: jErr } = await admin.from("video_jobs").insert({
        user_id: user.id, production_id: pid, scene_idx: idx, provider, model, source_path: sourcePath,
        params: { prompt, duration, resolution, audio: body.audio === true }, status: "enviando", est_usd: est,
      }).select("id").single();
      if (jErr) throw new HttpError(500, jErr.message);
      try {
        const taskId = await P.criar(key, { imageUrl: signed.signedUrl, prompt, duration, resolution, audio: body.audio === true, model });
        await admin.from("video_jobs").update({ task_id: taskId, status: "na_fila", updated_at: new Date().toISOString() }).eq("id", job.id);
      } catch (e) {
        await admin.from("video_jobs").update({ status: "falhou", error: String(e).slice(0, 1000), updated_at: new Date().toISOString() }).eq("id", job.id);
        throw new HttpError(502, String(e).slice(0, 300));
      }
      return reply(200, { job_id: job.id, est_usd: est });
    }

    if (body.action === "consultar") {
      const { data: job } = await userDb.from("video_jobs").select("*").eq("id", Number(body.job_id)).maybeSingle();
      if (!job) throw new HttpError(404, "trabalho não encontrado");
      if (["pronto", "falhou", "cancelado"].includes(job.status) || !job.task_id) return reply(200, job);
      const key = keyOf(job.provider);
      if (!key) throw new HttpError(409, "MiniMax não configurado: falta a chave");
      const q = await PROVIDERS[job.provider].consultar(key, job.task_id);
      const now = new Date().toISOString();
      if (q.status === "falhou") {
        const { data } = await admin.from("video_jobs").update({ status: "falhou", error: q.error ?? "falhou", updated_at: now }).eq("id", job.id).select("*").single();
        return reply(200, data);
      }
      if (q.status === "pronto" && q.url) {
        await admin.from("video_jobs").update({ status: "baixando", updated_at: now }).eq("id", job.id);
        const r = await fetch(q.url);
        if (!r.ok) throw new HttpError(502, `não consegui baixar o clipe (${r.status}); tente consultar de novo`);
        const bytes = new Uint8Array(await r.arrayBuffer());
        const path = `${job.user_id}/${job.production_id}/clipe_ia_${String(job.scene_idx).padStart(2, "0")}_${job.id}.mp4`;
        const { error: upErr } = await admin.storage.from("producoes").upload(path, bytes, { contentType: "video/mp4", upsert: true });
        if (upErr) throw new HttpError(500, upErr.message);
        const { data } = await admin.from("video_jobs").update({ status: "pronto", result_path: path, cost_usd: job.est_usd, updated_at: new Date().toISOString() })
          .eq("id", job.id).select("*").single();
        const { data: pr } = await admin.from("productions").select("channel_id").eq("id", job.production_id).maybeSingle();
        await admin.from("ai_usage").insert({ user_id: job.user_id, feature: "video_clipe", model: job.model, provider: job.provider,
          category: "video", unit: "segundo", quantity: Number(job.params?.duration ?? 0), cost_usd: job.est_usd, status: "ok",
          production_id: job.production_id, channel_id: pr?.channel_id ?? null });
        return reply(200, data);
      }
      const { data } = await admin.from("video_jobs").update({ status: q.status, updated_at: now }).eq("id", job.id).select("*").single();
      return reply(200, data);
    }

    throw new HttpError(400, "ação inválida");
  } catch (e) {
    if (e instanceof HttpError) return reply(e.status, { error: e.message });
    console.error(e);
    return reply(500, { error: "erro interno" });
  }
});
