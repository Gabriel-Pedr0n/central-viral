// Estrutura comum das telas de IA (Caçar Tema, Dobra de Nicho).
import { supabase } from "./supabase.js";
import { h, fill, fmtUsd, fmtInt, fmtDateTime, detalhes } from "./dom.js";
import { callAI, lastResult } from "./ai.js";
import { createNichePicker } from "./niche-picker.js";

/**
 * @param {HTMLElement} main
 * @param {{feature: string, storeKey: string, intro: string, buttonLabel: string,
 *          renderOutput: (output: any, ctx: {saveIdea: Function}) => Node[]}} cfg
 */
export function renderAIPage(main, cfg) {
  const pickerBox = h("div", { class: "nf-controls" });
  const runBtn = h("button", { class: "btn-gold btn-primary ai-run", type: "button" }, cfg.buttonLabel);
  const status = h("div", { class: "ai-status muted small" });
  const meta = h("div", { class: "ai-meta" });
  const out = h("div", { class: "ai-output" });

  fill(main,
    detalhes("Como funciona", h("div", { class: "nf-summary muted" }, cfg.intro)),
    pickerBox,
    h("div", { class: "ai-actions" }, runBtn,
      h("span", { class: "muted small" },
        "Custo típico: US$ 0,05 a 0,10 por geração (leva ~1 min). A mesma pergunta repetida sai do cache, sem custo.")),
    status, meta, out);

  const picker = createNichePicker(pickerBox, cfg.storeKey);

  // títulos já salvos por esta ferramenta (para o botão já nascer "✓ Salva" e evitar duplicata)
  const savedTitles = new Set();
  const savedReady = supabase.from("saved_ideas").select("title").eq("source", cfg.feature).is("deleted_at", null).limit(1000)
    .then(({ data }) => (data || []).forEach((r) => savedTitles.add(r.title)));

  async function saveIdea(idea) {
    const { error } = await supabase.from("saved_ideas").insert({ status: "nova", ...idea });
    if (error) throw error;
    savedTitles.add(idea.title);
  }
  saveIdea.isSaved = (title) => savedTitles.has(title);

  async function showResult(res, { fromHistory = false } = {}) {
    await savedReady;
    const bits = [];
    if (fromHistory) bits.push(h("span", {}, `Último resultado salvo (${fmtDateTime(res.created_at)}) · sem custo`));
    else if (res.from_cache) bits.push(h("span", { class: "text-ok" }, `Resposta do cache (gerada em ${fmtDateTime(res.created_at)}) · sem custo`));
    else bits.push(h("span", {}, `Custou ${fmtUsd(res.cost_usd)} · ${fmtInt(res.input_tokens)} tokens de entrada, ${fmtInt(res.output_tokens)} de saída`));
    if (res.sample_size) bits.push(h("span", { class: "muted" }, ` · baseado em ${res.sample_size} outliers`));
    if (res.model) bits.push(h("span", { class: "muted" }, ` · ${res.model}`));
    const again = !fromHistory && h("button", { class: "btn-ghost ai-again", type: "button", title: "Faz uma chamada nova e paga" },
      "Gerar de novo (pago)");
    if (again) again.addEventListener("click", () => run(true));
    fill(meta, h("div", { class: "ai-meta-line" }, bits), again);
    fill(out, cfg.renderOutput(res.output, { saveIdea }));
  }

  async function run(force = false) {
    const params = picker.getParams();
    if (params.mode === "canal" && !params.channel_id) {
      status.textContent = "Escolha um canal de referência.";
      return;
    }
    runBtn.disabled = true;
    status.className = "ai-status muted small";
    status.textContent = force ? "Gerando de novo… (pode levar até 1 minuto)" : "Consultando a IA… (pode levar até 1 minuto)";
    try {
      const res = await callAI(cfg.feature, params, { force });
      if (res.status === "recusado") {
        fill(meta);
        fill(out, h("div", { class: "nf-empty text-bad" }, `Recusado pela IA. Custo da tentativa: ${fmtUsd(res.cost_usd)}.`));
        status.textContent = "";
        return;
      }
      status.textContent = "";
      showResult(res);
    } catch (e) {
      status.className = "ai-status text-bad small";
      status.textContent = e.message;
    } finally {
      runBtn.disabled = false;
    }
  }

  runBtn.addEventListener("click", () => run(false));

  // ao abrir: mostra o último resultado salvo (sem chamar a IA)
  lastResult(cfg.feature).then((r) => { if (r && !out.childNodes.length) showResult(r, { fromHistory: true }); });
}

/** Botão "Salvar como ideia" que vira "✓ Salva". */
export function saveIdeaButton(saveIdea, idea) {
  const already = saveIdea.isSaved?.(idea.title);
  const btn = h("button", { class: `btn-gold ai-save ${already ? "saved" : ""}`, type: "button",
    title: already ? "Ver em Ideias Salvas" : null }, already ? "✓ Salva" : "Salvar como ideia");
  btn.addEventListener("click", async () => {
    if (btn.classList.contains("saved")) { location.hash = "#/ideias-salvas"; return; }
    btn.disabled = true;
    btn.textContent = "Salvando…";
    try {
      await saveIdea(idea);
      btn.textContent = "✓ Salva";
      btn.classList.add("saved");
      btn.title = "Ver em Ideias Salvas";
    } catch (e) {
      console.error(e);
      btn.textContent = "Erro — tentar de novo";
    } finally {
      btn.disabled = false;
    }
  });
  return btn;
}
