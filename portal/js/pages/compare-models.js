// Teste comparativo Sonnet × Haiku no "Detalhar cenas" (pedido do usuário, 21/12/2026).
// O Sonnet continua o padrão. Aqui o Haiku roda só com clique + Carteira (o usuário confirma) e o resultado
// fica lado a lado com o do Sonnet já salvo. NADA é gravado nas cenas; a escolha do modelo é do usuário.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { confirmCost } from "./wallet.js";

const PID = 8;
const IDXS = [0, 1, 2, 3, 4, 5, 6, 7];
const EST = 0.01; // Haiku: ~8,4 mil tokens de entrada × US$ 0,10/M + ~14,5 mil de saída × US$ 0,50/M ≈ US$ 0,008
const CAMPOS = [["sujeito", "Sujeito"], ["secundarios", "Secundários"], ["cenario", "Cenário"], ["luz_cor", "Luz e cor"],
  ["camera", "Câmera"], ["negativo", "Não incluir"], ["continuidade", "Continuidade"], ["estado_inicial", "Vídeo: início"],
  ["passos", "Vídeo: passos"], ["parado", "Vídeo: fica parado"], ["camera_mov", "Vídeo: câmera"], ["estado_final", "Vídeo: fim"]];
const sameIdxs = (a) => Array.isArray(a) && a.length === IDXS.length && a.every((v, i) => Number(v) === IDXS[i]);

async function resultado(prefixo) {
  const { data } = await supabase.from("ai_results").select("output,params,created_at,model")
    .eq("feature", "cenas_detalhar").like("model", `${prefixo}%`).order("created_at", { ascending: false }).limit(50);
  return (data || []).find((r) => Number(r.params?.production_id) === PID && sameIdxs(r.params?.idxs) && !r.params?.campo) || null;
}

const valor = (v) => Array.isArray(v) ? v.map((p) => `${p.de}–${p.ate} s: ${p.texto}`).join("\n") : (v || "—");

function tabela(sonnet, haiku) {
  const by = (r) => Object.fromEntries((r?.output?.cenas || []).map((c) => [c.idx, c]));
  const s = by(sonnet), k = by(haiku);
  return IDXS.map((i) => h("details", { class: "neo-details card cm-cena", open: i === 0 },
    h("summary", {}, `Cena ${i + 1}`),
    h("div", { class: "cm-grid" },
      h("div", { class: "cm-head" }, "Campo"), h("div", { class: "cm-head" }, "Sonnet (atual)"), h("div", { class: "cm-head" }, "Haiku (teste)"),
      CAMPOS.flatMap(([c, l]) => [h("div", { class: "small muted" }, l),
        h("div", { class: "cm-cell" }, valor(s[i]?.pt?.[c])), h("div", { class: "cm-cell" }, valor(k[i]?.pt?.[c]))]),
      h("div", { class: "small muted" }, "Aviso"), h("div", { class: "cm-cell" }, s[i]?.observacao || "—"), h("div", { class: "cm-cell" }, k[i]?.observacao || "—"))));
}

async function custos() {
  const { data } = await supabase.from("ai_usage").select("model,cost_usd,input_tokens,output_tokens,created_at")
    .eq("feature", "cenas_detalhar").eq("production_id", PID).eq("status", "ok").order("created_at", { ascending: false }).limit(20);
  const ult = (m) => (data || []).find((r) => r.model?.startsWith(m));
  return [ult("claude-sonnet"), ult("claude-haiku")];
}

export async function renderCompareModels(main) {
  const out = h("div"), status = h("div", { class: "small" });
  const btn = h("button", { class: "btn-gold btn-primary", type: "button" }, `Rodar no Haiku (estimativa ~US$ ${EST.toFixed(2)})`);
  const desenhar = async () => {
    const [sonnet, haiku] = await Promise.all([resultado("claude-sonnet"), resultado("claude-haiku")]);
    const [cs, ch] = await custos();
    const linha = (nome, c) => c ? `${nome}: US$ ${Number(c.cost_usd).toFixed(4)} (${c.input_tokens} entrada / ${c.output_tokens} saída)` : `${nome}: sem registro`;
    fill(out,
      h("p", { class: "small" }, linha("Sonnet", cs), h("br"), linha("Haiku", ch)),
      !sonnet ? h("p", { class: "text-bad small" }, "Não achei o resultado do Sonnet dessas cenas.") : "",
      !haiku ? h("p", { class: "muted small" }, "O Haiku ainda não rodou.") : "",
      tabela(sonnet, haiku));
  };
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      await confirmCost({ label: "Teste comparativo: Haiku detalha as cenas 1–8 da produção 8", category: "texto", estimateUsd: EST, always: true });
      status.textContent = "Rodando no Haiku… (pode levar 1–2 min)";
      const { data, error } = await supabase.functions.invoke("cenas", { body: { action: "detalhar", production_id: PID, idxs: IDXS, modelo_teste: "claude-haiku-5-5" } });
      if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch { /* */ } throw new Error(m); }
      status.textContent = data.from_cache ? "Veio do cache (sem custo)." : `Pronto. Custo real: US$ ${Number(data.cost_usd).toFixed(4)}.`;
      await desenhar();
    } catch (e) { status.className = "small text-bad"; status.textContent = e.message; }
    finally { btn.disabled = false; }
  });
  fill(main,
    h("div", { class: "nf-summary muted" }, "Compara o Sonnet (padrão) com o Haiku no “Detalhar cenas” da produção 8 (cenas 1 a 8). O Haiku recebe só a fala e a descrição, sem a resposta do Sonnet. Nada é gravado nas cenas e o padrão não muda: você escolhe depois."),
    h("div", { class: "ai-actions" }, btn, status), out);
  desenhar();
}
