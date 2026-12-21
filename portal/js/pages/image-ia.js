// Imagem da cena por API (OpenAI; opcional, desligado por padrão, nunca automático).
// - Só aparece com o interruptor imagem_ia.openai.ativo ligado (Carteira → Conexões de IA). Sem chave: botão desabilitado
//   com "OpenAI não configurado: falta a chave" e nenhuma chamada externa.
// - O prompt enviado é EXATAMENTE o "prompt completo da IMAGEM" da cena (imagePromptOf = mesmo texto do botão Copiar).
// - Modelo e qualidade por produção em productions.publish.imagem_ia = {model, quality} (padrão gpt-image-2.6-flare, média).
//   Produções com gpt-image-2 salvo passam a usar o flare (o gpt-image-2 é descontinuado: desligamento em 10/02/2027).
// - Estimativa por imagem marcada como "estimativa"; o custo registrado vem dos tokens medidos.
// - Cada imagem gerada entra na cena como "aguardando checagem" (media.check = "pendente"), marcada como IA
//   (source_type "ia", provider "openai") e com o prompt enviado gravado em prompt_en (o Selo conta como conteúdo de IA).
import { supabase } from "../supabase.js";
import { h } from "../dom.js";
import { confirmCost } from "./wallet.js";
import { imagePromptOf } from "./scene-prompts.js";
import { marcarGerando } from "./production-trash.js";

export const MODELOS = [["gpt-image-2.6-flare", "gpt-image-2.6-flare (padrão)"]];
export const PADRAO = "gpt-image-2.6-flare";
export const QUALIDADES = [["low", "baixa"], ["medium", "média (padrão)"], ["high", "alta"]];
const fmt = (v) => `US$ ${Number(v).toFixed(3).replace(".", ",")}`;

async function invoke(body) {
  const { data, error } = await supabase.functions.invoke("imagem", { body });
  if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch { /* */ } throw new Error(m); }
  return data;
}

let statusCache = null;
/** {provider, chave, ativo, prompt_max, modelos} — sem o valor da chave. */
export async function imagemStatus(force = false) {
  if (statusCache && !force) return statusCache;
  try { statusCache = await invoke({ action: "status", provider: "openai" }); }
  catch (e) { statusCache = { erro: e.message, chave: null, ativo: false, prompt_max: 32000 }; }
  return statusCache;
}

// o gpt-image-2 salvo antes vira o flare (descontinuado); só o flare é oferecido
export const escolhaDe = (pr) => ({ model: PADRAO, quality: pr.publish?.imagem_ia?.quality || "medium" });
export const aspectDe = (pr) => (pr.format === "shorts" ? "9:16" : "16:9");

export const estimar = (pr, n = 1, quality) => {
  const e = escolhaDe(pr);
  return invoke({ action: "estimar", provider: "openai", model: e.model, quality: quality || e.quality, aspect: aspectDe(pr), n });
};

/** Por que esta cena não pode ser gerada (ou null se pode). */
export function motivoBloqueio(pr, s, st) {
  if (s.reuse_of != null) return `reaproveita a imagem da cena ${s.reuse_of + 1}`;
  if (s.media?.check === "aprovada") return "imagem já aprovada";
  const p = imagePromptOf(pr, s);
  if (!p.texto.trim() || p.faltam.length) return `faltam campos: use Detalhar${p.faltam.length ? ` (${p.faltam.join(", ")})` : ""}`;
  if (st?.prompt_max && p.texto.length > st.prompt_max) return `prompt com ${p.texto.length} caracteres passa do limite de ${st.prompt_max}`;
  return null;
}

/** Gera UMA imagem (sem confirmação: quem chama já passou pela Carteira). Grava na cena como "aguardando checagem". */
export async function gerarUma(env, s, saveScenes, { quality } = {}) {
  const pr = env.pr;
  const e = { ...escolhaDe(pr), ...(quality ? { quality } : {}) };
  const prompt = imagePromptOf(pr, s).texto;
  marcarGerando(pr.id, true);   // trava a exclusão desta produção enquanto gera
  let r;
  try {
    r = await invoke({ action: "gerar", provider: "openai", model: e.model, quality: e.quality, aspect: aspectDe(pr),
      production_id: pr.id, scene_idx: s.idx, prompt });
  } finally { marcarGerando(pr.id, false); }
  const [w, hh] = r.size.split("x").map(Number);
  const { data: fresh } = await supabase.from("productions").select("scenes").eq("id", pr.id).single();
  const cur = fresh.scenes.find((x) => x.idx === s.idx) || s;
  const hist = Array.isArray(cur.media_hist) ? cur.media_hist : [];
  await saveScenes(pr.id, { [s.idx]: {
    // a versão anterior (se houver) vai para o histórico; nada é apagado
    media_hist: cur.media?.path ? [...hist, { ...cur.media, substituida_em: new Date().toISOString() }] : hist,
    media: { path: r.path, kind: "image", provider: r.provider, source_type: "ia", license: "gerada por IA", model: r.model, quality: r.quality,
      w, h: hh, check: "pendente", cost_usd: r.cost_usd, gerada_em: new Date().toISOString(), tentativa: (cur.media_tries || 0) + 1 },
    media_tries: (cur.media_tries || 0) + 1,
    prompt_en: prompt,   // o texto exato enviado (o Selo conta a cena como conteúdo de IA)
  } });
  return r;
}

/** Seletor de modelo e qualidade da produção (salvo em publish.imagem_ia). */
export function escolhaBox(env, { onChange } = {}) {
  const pr = env.pr;
  const e = escolhaDe(pr);
  const mSel = h("select", { "aria-label": "Modelo de imagem" }, MODELOS.map(([v, l]) => h("option", { value: v }, l)));
  const qSel = h("select", { "aria-label": "Qualidade da imagem" }, QUALIDADES.map(([v, l]) => h("option", { value: v }, l)));
  mSel.value = e.model; qSel.value = e.quality;
  const st = h("span", { class: "small" });
  const save = async () => {
    const { data } = await supabase.from("productions").select("publish").eq("id", pr.id).single();
    const publish = { ...(data.publish || {}), imagem_ia: { model: mSel.value, quality: qSel.value } };
    const { error } = await supabase.from("productions").update({ publish }).eq("id", pr.id);
    st.className = `small ${error ? "text-bad" : "text-ok"}`; st.textContent = error ? error.message : "salvo ✓";
    if (!error) { pr.publish = publish; onChange?.(); }
  };
  mSel.addEventListener("change", save); qSel.addEventListener("change", save);
  return h("div", { class: "nf-filters small" }, "Imagem por API (OpenAI): modelo ", mSel, " · qualidade ", qSel, " ", st,
    h("span", { class: "muted" }, " · preços por imagem são estimativa até a primeira medição"));
}

/** Botão por cena "Gerar com OpenAI (~US$ x)". Só com o interruptor ligado. */
export function gerarBox(env, s, { approved, saveScenes, status }) {
  const pr = env.pr;
  if (!status?.ativo || approved) return "";
  const motivo = !status.chave ? "OpenAI não configurado: falta a chave" : motivoBloqueio(pr, s, status);
  const b = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !!motivo, title: motivo || "" }, "Gerar com OpenAI (estimando…)");
  const msg = h("span", { class: `small ${motivo ? "text-warn" : "muted"}` }, motivo ? ` ${motivo}` : "");
  let est = null;
  if (!motivo) estimar(pr, 1).then((r) => { est = r.por_imagem; b.textContent = `Gerar com OpenAI (estimativa ~${fmt(est)})`; })
    .catch((e) => { b.disabled = true; b.textContent = "Gerar com OpenAI"; msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; });
  else b.textContent = "Gerar com OpenAI";
  b.addEventListener("click", async () => {
    if (est == null) return;
    b.disabled = true;
    try {
      const e = escolhaDe(pr);
      await confirmCost({ label: `Imagem · cena ${s.idx + 1} (${e.model}, ${QUALIDADES.find(([v]) => v === e.quality)?.[1] || e.quality})`, category: "imagem", estimateUsd: est, always: true });
      msg.className = "small muted"; msg.textContent = " gerando… (até ~1 min)";
      const r = await gerarUma(env, s, saveScenes);
      msg.className = "small text-ok"; msg.textContent = ` pronta (${r.custo_medido ? "custo medido" : "custo estimado"} ${fmt(r.cost_usd)}) · aguardando checagem`;
      env.reload();
    } catch (e) { msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; b.disabled = false; }
  });
  return h("div", { class: "ai-actions" }, b, msg);
}
