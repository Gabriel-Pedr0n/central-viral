// Visualização de uma fórmula (receita completa) e gravação após confirmação.
import { supabase } from "./supabase.js";
import { h, fmtUsd, fmtDateTime } from "./dom.js";
import { callAIPayload } from "./ai.js";

export const EFFORT = { baixo: "Consumo baixo", medio: "Consumo médio", alto: "Consumo alto" };
export const KIND = { longo: "Longo", shorts: "Shorts" };

const list = (items) => h("ul", { class: "ai-list" }, (items || []).map((i) => h("li", {}, i)));
const kv = (o) => h("ul", { class: "ai-list" }, Object.entries(o || {}).map(([k, v]) => h("li", {}, h("strong", {}, `${k.replaceAll("_", " ")}: `), String(v))));

/** Receita completa em seções. */
export function recipeView(f) {
  const r = f.recipe || {};
  return h("div", { class: "fm-recipe" },
    h("div", { class: "card-label" }, "Estrutura do roteiro"),
    h("ol", { class: "bd-ladder" }, (r.estrutura_roteiro || []).map((b) =>
      h("li", {}, h("span", { class: "bd-time" }, b.tempo), h("strong", {}, b.bloco), ` — ${b.objetivo}`))),
    h("div", { class: "bd-two" },
      h("div", {}, h("div", { class: "card-label" }, "Tom e voz"), kv(r.tom_voz)),
      h("div", {}, h("div", { class: "card-label" }, "Estilo visual"), kv(r.estilo_visual))),
    h("div", { class: "bd-two" },
      h("div", {}, h("div", { class: "card-label" }, "Regras de thumb"), list(r.regras_thumb)),
      h("div", {}, h("div", { class: "card-label" }, "Regras de título"), list(r.regras_titulo))),
    h("div", { class: "bd-two" },
      h("div", {}, h("div", { class: "card-label" }, "CTA explícito"), h("p", { class: "ai-text" }, r.cta_explicito || "—")),
      h("div", {}, h("div", { class: "card-label" }, "CTA oculto"), h("p", { class: "ai-text" }, r.cta_oculto || "—"))));
}

/** Cabeçalho resumido (nome, selos, descrição). */
export function formulaSummary(f) {
  return [
    h("div", { class: "ai-card-head" },
      h("span", { class: "pill" }, KIND[f.kind] || f.kind),
      f.duration_label && h("span", { class: "pill" }, f.duration_label),
      h("span", { class: `pill fm-effort fm-${f.effort_level}` }, EFFORT[f.effort_level] || f.effort_level)),
    h("h3", { class: "ai-title" }, f.name),
    h("p", { class: "ai-text" }, f.description),
  ];
}

/**
 * Chama a IA e mostra a fórmula gerada com o botão "Salvar fórmula" (só grava se o usuário confirmar).
 * extra: campos de origem (origin, parent_formula_id, breakdown_id, niche).
 */
export async function generateFormula(box, feature, payload, extra, { onSaved } = {}) {
  box.replaceChildren(h("div", { class: "ai-status muted small" }, "Consultando a IA… (pode levar até 1 minuto)"));
  let res;
  try {
    res = await callAIPayload(feature, payload);
  } catch (e) {
    box.replaceChildren(h("div", { class: "ai-status text-bad small" }, e.message));
    return;
  }
  if (res.status === "recusado") {
    box.replaceChildren(h("div", { class: "text-bad small" }, `Recusado pela IA. Custo da tentativa: ${fmtUsd(res.cost_usd)}.`));
    return;
  }
  const f = res.output;
  const meta = res.from_cache
    ? h("span", { class: "text-ok small" }, `Resposta do cache (${fmtDateTime(res.created_at)}) · sem custo`)
    : h("span", { class: "muted small" }, `Custou ${fmtUsd(res.cost_usd)}`);
  const save = h("button", { class: "btn-gold", type: "button" }, "Salvar fórmula");
  const msg = h("span", { class: "small" });
  save.addEventListener("click", async () => {
    save.disabled = true;
    const { data: { session } } = await supabase.auth.getSession();
    const { data, error } = await supabase.from("formulas").insert({
      user_id: session.user.id, name: f.name.slice(0, 120), kind: f.kind,
      target_duration_s: Math.min(Math.max(f.target_duration_s || 60, 5), 14400),
      duration_label: (f.duration_label || "").slice(0, 40), effort_level: f.effort_level,
      description: f.description.slice(0, 2000), recipe: f.recipe, ...extra,
    }).select("id").single();
    if (error) { save.disabled = false; msg.className = "small text-bad"; msg.textContent = error.message; return; }
    save.textContent = "✓ Salva";
    msg.className = "small text-ok";
    msg.textContent = "Fórmula salva em Fórmulas.";
    onSaved?.(data.id);
  });
  box.replaceChildren(h("div", { class: "card fm-preview" },
    h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Fórmula gerada (ainda não salva)"), meta),
    ...formulaSummary(f), recipeView(f),
    h("div", { class: "ai-actions" }, save, msg)));
}
