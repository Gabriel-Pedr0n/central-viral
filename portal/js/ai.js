// Chamada à Edge Function "ai" (a chave da Anthropic fica só no servidor).
import { supabase } from "./supabase.js";

/**
 * @returns {Promise<{status: "ok"|"recusado", from_cache?: boolean, output?: any, cost_usd: number,
 *   created_at?: string, model?: string, input_tokens?: number, output_tokens?: number, sample_size?: number}>}
 * Lança Error com a mensagem do servidor em caso de falha (limite, poucos dados, etc.).
 */
export async function callAI(feature, params, { force = false } = {}) {
  const { data, error } = await supabase.functions.invoke("ai", { body: { feature, params, force } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* sem corpo JSON */ }
    throw new Error(msg);
  }
  return data;
}

/** Ferramentas que recebem `payload` (fórmulas). Mesma trava de gasto e cache. */
export async function callAIPayload(feature, payload, { force = false } = {}) {
  const { data, error } = await supabase.functions.invoke("ai", { body: { feature, payload, force } });
  if (error) {
    let msg = error.message;
    try { msg = (await error.context.json()).error || msg; } catch { /* sem corpo JSON */ }
    throw new Error(msg);
  }
  return data;
}

/** Último resultado salvo dessa ferramenta (para mostrar ao abrir a tela, sem custo). */
export async function lastResult(feature) {
  const { data } = await supabase.from("ai_results").select("output,params,created_at,model")
    .eq("feature", feature).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}
