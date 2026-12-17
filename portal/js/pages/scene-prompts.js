// Prompts 100% descritivos por cena (etapa Visual). Campos fixos em PT e EN salvos em scene.prompt_parts.v2;
// o texto final (imagem e vídeo) é montado por código a partir deles. Qualquer chamada por API usa exatamente esse texto.
// "Detalhar" usa a Edge Function "cenas" (IA, Sonnet) e passa pela Carteira com estimativa por lote; quem confirma é você.
// Nunca altera visual_pt.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { confirmCost } from "./wallet.js";

// limites oficiais de caracteres do prompt (conferidos em 17/12/2026)
export const PROMPT_LIMITS = [
  { id: "minimax", nome: "MiniMax H3/H3-Lite (vídeo)", max: 7000, fonte: "https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md" },
  { id: "openai", nome: "OpenAI imagem", max: 32000, fonte: "https://developers.openai.com/api/reference/resources/images" },
  { id: "gemini", nome: "Gemini imagem", max: null, fonte: "https://aistudio.google.com/docs/image-generation" },
];

const IMG_FIELDS = [
  ["sujeito", "Sujeito principal"], ["secundarios", "Elementos secundários"], ["cenario", "Cenário"],
  ["luz_cor", "Luz e cor"], ["camera", "Câmera"], ["negativo", "Restrições (negativo)"], ["continuidade", "Continuidade"],
];
const VID_FIELDS = [
  ["estado_inicial", "Estado inicial"], ["passos", "Ação em passos (um por linha: 0–2 s: …)"], ["parado", "O que fica parado"],
  ["camera_mov", "Movimento de câmera"], ["estado_final", "Estado final"],
];
export const ALL_FIELDS = [...IMG_FIELDS, ...VID_FIELDS];
const LABEL_EN = { sujeito: "Main subject", secundarios: "Secondary elements", cenario: "Setting", luz_cor: "Light and color",
  camera: "Camera", negativo: "Negative", continuidade: "Continuity", estado_inicial: "Start state", parado: "Stays still",
  camera_mov: "Camera motion", estado_final: "End state" };
const LABEL_PT = Object.fromEntries(ALL_FIELDS);
const BANNED = /\b(bonit[oa]s?|épic[oa]s?|natural|incríve(l|is)|dramátic[oa]s?|beautiful|epic|natural|stunning|amazing|dramatic)\b/i;

export const partsOf = (s) => s.prompt_parts?.v2 || { pt: {}, en: {} };
const passosText = (v) => Array.isArray(v) ? v.map((p) => `${p.de}–${p.ate} s: ${p.texto}`).join("\n") : String(v || "");
const passosParse = (t) => String(t || "").split("\n").map((l) => l.trim()).filter(Boolean).map((l) => {
  const m = l.match(/^(\d+(?:[.,]\d+)?)\s*[–-]\s*(\d+(?:[.,]\d+)?)\s*s?\s*:\s*(.+)$/);
  return m ? { de: Number(m[1].replace(",", ".")), ate: Number(m[2].replace(",", ".")), texto: m[3] } : { de: null, ate: null, texto: l };
});
const filled = (v) => Array.isArray(v) ? v.length > 0 : String(v || "").trim().length > 0;

/** Campos que faltam (nomes em PT). */
export function missingFields(f) {
  return ALL_FIELDS.filter(([k]) => !filled(f?.[k])).map(([, l]) => l.replace(/ \(.*\)$/, "").toLowerCase());
}

/** Texto final de IMAGEM, montado por código. */
export function buildImagePrompt(f, { lang = "en", estilo = "", aspect = "16:9" } = {}) {
  const L = lang === "en" ? LABEL_EN : LABEL_PT;
  const head = lang === "en" ? `Style: ${estilo || "(defined by the Visual Bible)"}. Aspect ratio ${aspect}${aspect === "16:9" ? ", 1920×1080" : ", 1080×1920"}.`
    : `Estilo: ${estilo || "(definido pela Bíblia Visual)"}. Proporção ${aspect}.`;
  const body = IMG_FIELDS.filter(([k]) => filled(f?.[k])).map(([k]) => `${L[k]}: ${String(f[k]).trim()}`);
  return [head, ...body].join("\n");
}

/** Texto final de VÍDEO, montado por código (sem áudio). */
export function buildVideoPrompt(f, { lang = "en", dur = 6, aspect = "16:9" } = {}) {
  const L = lang === "en" ? LABEL_EN : LABEL_PT;
  const head = lang === "en" ? `Duration: ${dur} seconds. Aspect ratio ${aspect}. No audio.` : `Duração: ${dur} segundos. Proporção ${aspect}. Sem áudio.`;
  const passos = passosText(f?.passos);
  const lines = [head];
  if (filled(f?.estado_inicial)) lines.push(`${L.estado_inicial}: ${f.estado_inicial}`);
  if (passos) lines.push(lang === "en" ? `Subject motion, in steps:\n${passos}` : `Movimento do sujeito, em passos:\n${passos}`);
  if (filled(f?.parado)) lines.push(`${L.parado}: ${f.parado}`);
  if (filled(f?.camera_mov)) lines.push(`${L.camera_mov} (${lang === "en" ? "separate from the subject" : "separado do sujeito"}): ${f.camera_mov}`);
  if (filled(f?.estado_final)) lines.push(`${L.estado_final}: ${f.estado_final}`);
  if (filled(f?.negativo)) lines.push(`${L.negativo}: ${f.negativo}`);
  return lines.join("\n");
}

const clipDur = (est) => Math.max(4, Math.min(10, Math.round(est || 6)));
const EST_POR_CENA = 0.011;      // US$ estimado por cena (Sonnet, PT + EN); o custo real vai para a Carteira
const LOTE = 8;

/** Chama a função "cenas" e grava os campos na cena (nunca mexe em visual_pt). */
async function detalhar(env, idxs, { campo = null, saveScenes, est }) {
  const pr = env.pr;
  const duracoes = Object.fromEntries(idxs.map((i) => [i, clipDur(est(pr.scenes[i]))]));
  const { data, error } = await supabase.functions.invoke("cenas", { body: { action: "detalhar", production_id: pr.id, idxs, campo, duracoes } });
  if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch { /* */ } throw new Error(m); }
  const byIdx = Object.fromEntries((data.output?.cenas || []).map((c) => [c.idx, c]));
  const { data: fresh } = await supabase.from("productions").select("scenes").eq("id", pr.id).single();
  const updates = {};
  for (const i of idxs) {
    const c = byIdx[i]; if (!c) continue;
    const cur = partsOf(fresh.scenes[i]);
    const pt = campo ? { ...cur.pt, [campo]: c.pt?.[campo] } : c.pt;
    const en = campo ? { ...cur.en, [campo]: c.en?.[campo] } : c.en;
    updates[i] = { prompt_parts: { ...(fresh.scenes[i].prompt_parts || {}), v2: { pt, en, observacao: c.observacao || "", fonte: "ia", at: new Date().toISOString() } } };
  }
  await saveScenes(pr.id, updates);
  return data;
}

/** Botão do topo: "Detalhar todas as cenas" em lotes de 8, com estimativa e confirmação POR LOTE. */
export function detalharTodas(env, { saveScenes, est }) {
  const pr = env.pr;
  const box = h("div", { class: "ai-status small" });
  const todo = (pr.scenes || []).filter((s) => missingFields(partsOf(s).pt).length > 0).map((s) => s.idx);
  const lotes = [];
  for (let i = 0; i < todo.length; i += LOTE) lotes.push(todo.slice(i, i + LOTE));
  const total = Math.round(todo.length * EST_POR_CENA * 1000) / 1000;
  const b = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !todo.length },
    todo.length ? `Detalhar as ${todo.length} cenas incompletas (IA, ${lotes.length} lote${lotes.length > 1 ? "s" : ""} de até ${LOTE}, ~US$ ${total.toFixed(2).replace(".", ",")} no total)` : "Todas as cenas já estão detalhadas");
  b.addEventListener("click", async () => {
    b.disabled = true;
    for (let k = 0; k < lotes.length; k++) {
      const l = lotes[k];
      const custo = Math.round(l.length * EST_POR_CENA * 1000) / 1000;
      try {
        await confirmCost({ label: `IA · Detalhar cenas ${l[0] + 1}–${l[l.length - 1] + 1} (lote ${k + 1} de ${lotes.length}, ${l.length} cenas)`, category: "texto", estimateUsd: custo, always: true });
      } catch (e) { box.textContent = `Parado no lote ${k + 1}: ${e.message}`; b.disabled = false; return; }
      box.className = "ai-status small muted"; box.textContent = `Detalhando o lote ${k + 1} de ${lotes.length}…`;
      try { await detalhar(env, l, { saveScenes, est }); }
      catch (e) { box.className = "ai-status small text-bad"; box.textContent = `Lote ${k + 1}: ${e.message}`; b.disabled = false; return; }
    }
    env.reload();
  });
  return h("div", { class: "ai-actions" }, b, box);
}

/** Editor da cena: campos PT/EN, completude, texto final com contador e Copiar, "Detalhar esta cena" e "Detalhar mais". */
export function sceneDetailEditor(env, s, { est, approved, saveScenes, msg, copyBtn }) {
  const pr = env.pr;
  const aspect = pr.format === "shorts" ? "9:16" : "16:9";
  const estilo = pr.style_block || "";
  const dur = clipDur(est);
  const parts = partsOf(s);
  let lang = "pt";
  const say = (t, bad = false) => { msg.className = `ai-status small ${bad ? "text-bad" : "muted"}`; msg.textContent = t; };

  const fieldsBox = h("div", {});
  const finalBox = h("div", {});
  const status = h("div", { class: "small" });
  const save = async (k, val) => {
    const cur = partsOf((await supabase.from("productions").select("scenes").eq("id", pr.id).single()).data.scenes[s.idx]);
    const next = { ...cur, [lang]: { ...cur[lang], [k]: k === "passos" ? passosParse(val) : val.trim() }, fonte: "editado", at: new Date().toISOString() };
    await saveScenes(pr.id, { [s.idx]: { prompt_parts: { ...(s.prompt_parts || {}), v2: next } } });
    parts[lang] = next[lang]; s.prompt_parts = { ...(s.prompt_parts || {}), v2: next };
    renderFinal(); say("campo salvo ✓");
  };
  const renderFields = () => {
    const f = parts[lang] || {};
    fill(fieldsBox, ALL_FIELDS.map(([k, label]) => {
      const t = h("textarea", { class: "si-note small", rows: k === "passos" ? 3 : 2, maxlength: 3000, disabled: approved, "aria-label": `${label} (${lang.toUpperCase()}), cena ${s.idx + 1}` });
      t.value = k === "passos" ? passosText(f[k]) : (f[k] || "");
      t.addEventListener("change", () => save(k, t.value).catch((e) => say(e.message, true)));
      const warn = BANNED.test(t.value) ? h("span", { class: "small text-warn" }, " · palavra vaga (troque por cor, posição ou número)") : "";
      return h("div", {}, h("div", { class: "card-label" }, label, warn), t);
    }));
  };
  const counter = (txt) => h("div", { class: "small" }, `${txt.length} caracteres · `,
    PROMPT_LIMITS.map((l) => l.max == null ? h("span", { class: "muted" }, `${l.nome}: sem limite publicado `)
      : txt.length > l.max ? h("span", { class: "text-bad" }, `${l.nome}: passa de ${l.max} (não corto sozinho) `) : h("span", { class: "text-ok" }, `${l.nome}: ok (máx. ${l.max}) `)));
  const renderFinal = () => {
    const fEn = parts.en || {}; const fPt = parts.pt || {};
    const miss = missingFields(fEn);
    status.className = `small ${miss.length ? "text-warn" : "text-ok"}`;
    status.textContent = miss.length ? `faltam (EN): ${miss.join(", ")}` : "todos os campos preenchidos (EN)";
    const img = buildImagePrompt(fEn, { lang: "en", estilo, aspect });
    const vid = buildVideoPrompt(fEn, { lang: "en", dur, aspect });
    const pre = (t) => h("pre", { class: "bd-pre small" }, t);
    fill(finalBox,
      h("div", { class: "card-label" }, "Texto final de IMAGEM (EN) — é exatamente o que vai para a API"), pre(img), counter(img),
      h("div", { class: "ai-actions" }, copyBtn(() => img, "Copiar imagem EN"), copyBtn(() => buildImagePrompt(fPt, { lang: "pt", estilo, aspect }), "Copiar imagem PT")),
      h("div", { class: "card-label" }, `Texto final de VÍDEO (EN, ${dur} s, sem áudio)`), pre(vid), counter(vid),
      h("div", { class: "ai-actions" }, copyBtn(() => vid, "Copiar vídeo EN"), copyBtn(() => buildVideoPrompt(fPt, { lang: "pt", dur, aspect }), "Copiar vídeo PT")),
      parts.observacao ? h("div", { class: "pd-gate small text-warn" }, `Aviso da IA (a descrição visual não foi alterada): ${parts.observacao}`) : "");
  };
  const tabPt = h("button", { class: "btn-ghost bd-copy", type: "button" }, "PT");
  const tabEn = h("button", { class: "btn-ghost bd-copy", type: "button" }, "EN");
  const setLang = (l) => { lang = l; tabPt.classList.toggle("on", l === "pt"); tabEn.classList.toggle("on", l === "en"); renderFields(); };
  tabPt.addEventListener("click", () => setLang("pt")); tabEn.addEventListener("click", () => setLang("en"));

  const one = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: approved }, `Detalhar esta cena (IA ~US$ ${EST_POR_CENA.toFixed(3).replace(".", ",")})`);
  one.addEventListener("click", async () => {
    one.disabled = true;
    try {
      await confirmCost({ label: `IA · Detalhar a cena ${s.idx + 1}`, category: "texto", estimateUsd: EST_POR_CENA, always: true });
      say("Detalhando…"); await detalhar(env, [s.idx], { saveScenes, est: () => est }); env.reload();
    } catch (e) { say(e.message, true); one.disabled = false; }
  });
  const campoSel = h("select", { "aria-label": "Campo para detalhar mais", disabled: approved }, ALL_FIELDS.map(([k, l]) => h("option", { value: k }, l)));
  const more = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: approved }, "Detalhar mais este campo (IA ~US$ 0,012)");
  more.addEventListener("click", async () => {
    more.disabled = true;
    try {
      await confirmCost({ label: `IA · Detalhar mais "${LABEL_PT[campoSel.value]}" da cena ${s.idx + 1}`, category: "texto", estimateUsd: 0.012, always: true });
      say("Detalhando o campo…"); await detalhar(env, [s.idx], { campo: campoSel.value, saveScenes, est: () => est }); env.reload();
    } catch (e) { say(e.message, true); more.disabled = false; }
  });

  setLang("pt"); renderFinal();
  const box = h("details", { class: "ai-why" },
    h("summary", {}, "Prompt detalhado (imagem e vídeo) ", status),
    h("div", { class: "ai-actions" }, h("span", { class: "small muted" }, "Editar campos em: "), tabPt, tabEn),
    fieldsBox, finalBox,
    !approved && h("div", { class: "ai-actions" }, one, campoSel, more));
  return box;
}
