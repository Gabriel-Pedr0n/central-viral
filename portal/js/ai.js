// Chamada à Edge Function "ai" (a chave da Anthropic fica só no servidor).
import { supabase } from "./supabase.js";
import { confirmCost } from "./pages/wallet.js";

// Estimativa (US$) por chamada, usada pela Carteira antes de chamar. O custo real é registrado pelo servidor.
export const AI_ESTIMATE = {
  cacar_tema: 0.04, dobra_nicho: 0.04, formula_gerar: 0.03, producao_roteiro: 0.03, producao_publicacao: 0.02,
  producao_roteiro_doc: 0.03, producao_publicacao_doc: 0.02, documental_fatos: 0.08,
  checador_fatos: 0.08, reescrever_afirmacao: 0.01, selo_parecer: 0.02, especialista: 0.05,
};
const LABEL = {
  cacar_tema: "Caçar Tema", dobra_nicho: "Dobra de Nicho", producao_roteiro: "Roteiro", producao_publicacao: "Pacote de publicação",
  producao_roteiro_doc: "Roteiro documental", producao_publicacao_doc: "Pacote de publicação", documental_fatos: "Extração de fatos",
  checador_fatos: "Checador de Fatos", reescrever_afirmacao: "Reescrever afirmação", selo_parecer: "Parecer do Selo de Originalidade", especialista: "Especialista",
};
// Fase 5A: a estimativa aparece SEMPRE antes destas chamadas (mesmo abaixo do valor de confirmação)
const ALWAYS_CONFIRM = new Set(["checador_fatos", "reescrever_afirmacao", "selo_parecer"]);
const guard = (feature) => confirmCost({ label: `IA · ${LABEL[feature] || feature}`, category: "texto", estimateUsd: AI_ESTIMATE[feature] ?? 0.05, always: ALWAYS_CONFIRM.has(feature) });

/**
 * @returns {Promise<{status: "ok"|"recusado", from_cache?: boolean, output?: any, cost_usd: number,
 *   created_at?: string, model?: string, input_tokens?: number, output_tokens?: number, sample_size?: number}>}
 * Lança Error com a mensagem do servidor em caso de falha (limite, poucos dados, etc.).
 */
export async function callAI(feature, params, { force = false } = {}) {
  await guard(feature);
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
  await guard(feature);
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
    .eq("feature", feature).is("deleted_at", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}
