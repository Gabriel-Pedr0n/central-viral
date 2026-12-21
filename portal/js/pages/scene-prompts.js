// Prompts 100% descritivos por cena (etapa Visual). Campos fixos em PT e EN salvos em scene.prompt_parts.v2;
// o texto final (imagem e vídeo) é montado por código a partir deles. Qualquer chamada por API usa exatamente esse texto.
// "Detalhar" usa a Edge Function "cenas" (IA, Sonnet) e passa pela Carteira com estimativa por lote; quem confirma é você.
// Nunca altera visual_pt.
import { supabase } from "../supabase.js";
import { h, fill, detalhes } from "../dom.js";
import { confirmCost } from "./wallet.js";
import { ajustar, comparePanel, getPending, aspectWarning, EST_AJUSTE } from "./video-adjust.js";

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

// ---------- prompt completo ÚNICO, em texto corrido (montado por código a partir dos campos) ----------
// Os campos são só para edição. Aqui eles viram 2 a 4 parágrafos sem rótulos. Nenhum detalhe é resumido:
// só tiramos marcadores internos (#LOCAL:, @PERSONAGEM:) e frases que não cabem no tipo de prompt.
const tidy = (t) => String(t || "")
  .replace(/(^|\s)[#@][A-Z0-9_]{2,}:\s*/g, "$1")          // "#HORIZONTE: open field" → "open field"
  .replace(/(^|\s)[#@]([A-Z0-9_]{2,})\b/g, "$1")          // código solto
  .replace(/\s+/g, " ").trim();
const sentence = (t) => { let x = tidy(t); if (!x) return ""; x = x[0].toUpperCase() + x.slice(1); return /[.!?]$/.test(x) ? x : `${x}.`; };
// "no text, no logo, sem pessoas" → "text, logo, pessoas"
const negList = (t) => tidy(t).replace(/[.]$/, "").split(/\s*[,;]\s*/).map((x) => x.replace(/^(no|not|without|sem|nada de|nenhum[a]?)\s+/i, "").trim()).filter(Boolean).join(", ");
// frases da câmera que só fazem sentido em vídeo não entram no prompt de imagem
const imageCamera = (t) => tidy(t).split(/(?<=[.!?])\s+/)
  .filter((x) => !/\b(dolly|zoom|pan|tilt|orbit|travelling|tracking)\b/i.test(x) && !/camera is still|still in the image|câmera (é |fica )?parada/i.test(x)).join(" ");
// "NOT present: a, b." / "NÃO aparece: a, b." dentro dos secundários vai para a frase final de exclusão
const NOT_PRESENT = /\b(?:NOT present|Not present|NÃO aparecem?|Não aparecem?)\s*:\s*([^.]*)\.?/;
const splitNotPresent = (t) => { const x = tidy(t); const m = x.match(NOT_PRESENT); return m ? [x.replace(m[0], "").trim(), m[1]] : [x, ""]; };
const lowerFirst = (t) => (t ? t[0].toLowerCase() + t.slice(1) : t);

// ---------- checagens por código (só avisam, em amarelo; nunca mudam o texto) ----------
const num = (s) => Number(String(s).replace(",", "."));
/** Zoom × estado final: zoom de X% deixa tudo X% maior; "fica parado" = não muda de lugar (o tamanho muda com o zoom). */
export function checkVideo(f) {
  const out = [];
  const cam = tidy(f?.camera_mov), fim = tidy(f?.estado_final), par = tidy(f?.parado);
  const mz = cam.match(/(\d+(?:[.,]\d+)?)\s*%\s*(?:zoom|dolly|push)/i) || cam.match(/(?:zoom|dolly|push)[^.%]{0,40}?(\d+(?:[.,]\d+)?)\s*%/i);
  const zoom = mz ? num(mz[1]) : null;
  const grows = [...fim.matchAll(/(\d+(?:[.,]\d+)?)\s*%\s*(?:larger|bigger|maior|menor|smaller)/gi)].map((m) => num(m[1]));
  if (zoom != null && grows.some((g) => Math.abs(g - zoom) > 0.5)) {
    out.push(`Câmera com zoom de ${zoom}%, mas o estado final fala em ${grows.join("% / ")}%: com zoom de ${zoom}% tudo fica ${zoom}% maior. Ajuste um dos dois.`);
  }
  if (zoom == null && grows.length && /\b(still|parad[oa])\b/i.test(par)) {
    out.push(`O estado final diz que algo fica ${grows.join("% / ")}% maior, mas não há zoom de câmera e o campo "parado" diz que fica parado. Sem zoom, nada muda de tamanho.`);
  }
  if (zoom != null && grows.length && grows.every((g) => Math.abs(g - zoom) <= 0.5) && /\b(still|parad[oa])\b/i.test(par)) {
    out.push(`Ok: o aumento de ${zoom}% vem do zoom da câmera; "fica parado" quer dizer que não muda de lugar no quadro.`);
  }
  return out;
}
/** Geometria: faixas de altura que se sobrepõem (ex.: sol a 68% com 18% de diâmetro e horizonte a 75%). */
export function checkGeometry(f) {
  const out = [];
  const suj = tidy(f?.sujeito), cen = tidy(f?.cenario), sec = tidy(f?.secundarios);
  const all = `${cen} ${sec}`;
  const centro = suj.match(/at\s+(\d+(?:[.,]\d+)?)\s*%\s*of the (?:frame )?height|a\s+(\d+(?:[.,]\d+)?)\s*%\s*da altura/i);
  const diam = suj.match(/(\d+(?:[.,]\d+)?)\s*%\s*of the (?:frame )?height in diameter|diâmetro de\s+(\d+(?:[.,]\d+)?)\s*%|(\d+(?:[.,]\d+)?)\s*%\s*da altura (?:do quadro )?de diâmetro/i);
  if (!centro || !diam) return out;
  const c = num(centro[1] ?? centro[2]), d = num(diam[1] ?? diam[2] ?? diam[3]);
  const top = c - d / 2, bot = c + d / 2;
  const hz = all.match(/horizon(?:te)?(?: line)?[^.%]{0,30}?(\d+(?:[.,]\d+)?)\s*%/i);
  if (hz) {
    const h = num(hz[1]);
    const acima = /(just )?above the horizon|acima (da linha )?do horizonte/i.test(suj);
    if (acima && bot > h) out.push(`Geometria: o sujeito vai de ${top}% a ${bot}% da altura, mas o horizonte está a ${h}%: ele não fica "acima do horizonte" (passa ${Math.round((bot - h) * 10) / 10} pontos).`);
    else if (top < h && bot > h && !acima) out.push(`Geometria: o sujeito (${top}%–${bot}% da altura) cruza a linha do horizonte (${h}%). Confirme se é isso mesmo.`);
  }
  for (const m of all.matchAll(/from\s+(\d+(?:[.,]\d+)?)\s*%\s*to\s+(\d+(?:[.,]\d+)?)\s*%\s*of the height|de\s+(\d+(?:[.,]\d+)?)\s*%\s*a\s+(\d+(?:[.,]\d+)?)\s*%\s*da altura/gi)) {
    const a = num(m[1] ?? m[3]), b = num(m[2] ?? m[4]);
    if (top < b && bot > a) out.push(`Geometria: o sujeito (${top}%–${bot}% da altura) se sobrepõe à faixa de ${a}%–${b}% descrita nos outros elementos. Confirme qual fica na frente.`);
  }
  return out;
}

/** Prompt completo de IMAGEM (texto corrido, sem rótulos e sem continuidade ou instruções de vídeo). */
export function buildImagePrompt(f, { lang = "en", estilo = "", aspect = "16:9" } = {}) {
  const res = aspect === "16:9" ? "1920×1080" : "1080×1920";
  const en = lang === "en";
  // formato só é acrescentado se o estilo (Bíblia) ainda não disser a proporção
  const temFormato = /\b(16:9|9:16)\b/.test(estilo || "");
  const fmt = temFormato ? "" : (en ? ` Format ${aspect}, ${res}.` : ` Formato ${aspect}, ${res}.`);
  const p1 = en
    ? `${sentence(estilo || "Style defined by the Visual Bible")}${fmt}`
    : `${sentence(estilo || "Estilo definido pela Bíblia Visual")}${fmt}`;
  const [secs, ausentes] = splitNotPresent(f?.secundarios);
  const p2 = [sentence(f?.cenario), sentence(f?.sujeito), sentence(secs)].filter(Boolean).join(" ");
  const p3 = [sentence(f?.luz_cor), sentence(imageCamera(f?.camera))].filter(Boolean).join(" ");
  const itens = [...negList(f?.negativo).split(", "), ...negList(ausentes).split(", ")].map((x) => x.trim()).filter(Boolean);
  const neg = [...new Map(itens.map((x) => [x.toLowerCase(), x])).values()].join(", ");
  const p4 = neg ? (en ? `Do not include: ${neg}.` : `Não incluir: ${neg}.`) : "";
  return [p1, p2, p3, p4].filter(Boolean).join("\n\n");
}

/** Prompt completo de VÍDEO (texto corrido): início → o que se move → o que fica parado → câmera → fim → não incluir. */
export function buildVideoPrompt(f, { lang = "en", dur = 6, aspect = "16:9", cena = null } = {}) {
  const en = lang === "en";
  // sempre começa referenciando a imagem anexada (no envio por API ela vai como primeiro quadro)
  const ref = en
    ? `Attached image: the Scene ${cena ?? "N"} image I generated for this video. Use the attached image as the exact first frame and visual reference. Keep its composition, colors, style, characters and positions identical, and animate only what is described below.`
    : `Imagem anexada: a imagem da cena ${cena ?? "N"} que gerei para este vídeo. Use a imagem anexada como o primeiro quadro exato e como referência visual. Mantenha composição, cores, estilo, personagens e posições idênticos e anime só o que está descrito abaixo.`;
  const head = en ? `${dur}-second clip, ${aspect}, no audio.` : `Clipe de ${dur} segundos, ${aspect}, sem áudio.`;
  const p1 = [ref, head, sentence(f?.estado_inicial)].filter(Boolean).join(" ");
  const passos = Array.isArray(f?.passos) ? f.passos.filter((p) => filled(p?.texto)) : passosParse(f?.passos);
  let mov = "";
  if (passos.length) {
    const textos = [...new Set(passos.map((p) => tidy(p.texto)))];
    if (textos.length === 1) {                      // o mesmo movimento o tempo todo: uma frase só, sem repetir
      const ini = passos[0].de ?? 0, fim = passos[passos.length - 1].ate ?? dur;
      mov = en ? `From ${ini} to ${fim} s, at constant speed, ${lowerFirst(sentence(textos[0]))}` : `De ${ini} a ${fim} s, com velocidade constante, ${lowerFirst(sentence(textos[0]))}`;
    } else {
      mov = passos.map((p) => (p.de != null ? (en ? `From ${p.de} to ${p.ate} s, ${lowerFirst(sentence(p.texto))}` : `De ${p.de} a ${p.ate} s, ${lowerFirst(sentence(p.texto))}`) : sentence(p.texto))).join(" ");
    }
  }
  const p2 = [mov, sentence(f?.parado)].filter(Boolean).join(" ");
  const p3 = [f?.camera_mov ? (en ? `Camera, separate from the subject: ${sentence(f.camera_mov)}` : `Câmera, separada do sujeito: ${sentence(f.camera_mov)}`) : "",
    f?.estado_final ? (en ? `End of the clip: ${sentence(f.estado_final)}` : `Fim do clipe: ${sentence(f.estado_final)}`) : ""].filter(Boolean).join(" ");
  const neg = negList(f?.negativo);
  const p4 = neg ? (en ? `Do not include: ${neg}, cuts.` : `Não incluir: ${neg}, cortes.`) : "";
  return [p1, p2, p3, p4].filter(Boolean).join("\n\n");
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
/** O "prompt completo da IMAGEM" da cena: o MESMO texto do botão Copiar e o que vai para a API (nada é reescrito).
 *  Devolve { texto, legado, faltam } — legado = cena antiga sem campos (usa o prompt_en antigo). */
export function imagePromptOf(pr, s) {
  const fEn = partsOf(s).en || {};
  const legado = missingFields(fEn).length === ALL_FIELDS.length && !!s.prompt_en;
  const aspect = pr.format === "shorts" ? "9:16" : "16:9";
  const texto = legado ? tidy(s.prompt_en) : buildImagePrompt(fEn, { lang: "en", estilo: pr.style_block || "", aspect });
  // campos sem os quais a imagem não pode ir para a API (o resto é opcional)
  const obrig = legado ? [] : IMG_FIELDS.filter(([k]) => ["sujeito", "cenario", "luz_cor", "camera"].includes(k) && !filled(fEn[k])).map(([, l]) => l.replace(/ \(.*\)$/, "").toLowerCase());
  return { texto, legado, faltam: obrig };
}

export function sceneDetailEditor(env, s, { est, approved, saveScenes, msg, copyBtn, between = null }) {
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
  const overLimit = (txt) => {
    const over = PROMPT_LIMITS.filter((l) => l.max != null && txt.length > l.max);
    return over.length ? h("div", { class: "pd-gate small text-bad" }, `⚠ ${txt.length} caracteres: passa de ${over.map((l) => `${l.max} (${l.nome})`).join(" e ")}. Não corto sozinho.`) : "";
  };
  const renderFinal = () => {
    const fEn = parts.en || {}; const fPt = parts.pt || {};
    const miss = missingFields(fEn);
    status.className = `small ${miss.length ? "text-warn" : "text-ok"}`;
    status.textContent = miss.length ? `faltam (EN): ${miss.join(", ")}` : "todos os campos preenchidos (EN)";
    const n = s.idx + 1;
    // produções antigas (#1, #8…) sem campos detalhados: mostra o prompt antigo (prompt_en) em vez de um texto vazio
    const legado = miss.length === ALL_FIELDS.length && s.prompt_en;
    const img = imagePromptOf(pr, s).texto;   // mesmo texto do botão Copiar e da API
    const vid = buildVideoPrompt(fEn, { lang: "en", dur, aspect, cena: n });
    const quadro = (t) => h("div", { class: "pd-prompt-final", tabindex: 0 }, t);
    const big = (fn, label) => { const b = copyBtn(fn, label); b.className = "btn-gold"; return b; };
    // "Ajustar prompt de vídeo pela imagem": só com imagem anexada; IA com visão via Carteira; nada salvo até "Aplicar"
    const ajusteBox = (imgTxt, vidTxt) => {
      const temImg = s.media?.path && s.media.kind === "image";
      const pend = getPending(pr.id, s.idx);
      if (pend) {
        return comparePanel(env, s, { pending: pend, current: parts, build: (f) => buildVideoPrompt(f, { lang: "en", dur, aspect, cena: n }),
          onApply: async (novo) => {
            try {
              const cur = partsOf((await supabase.from("productions").select("scenes").eq("id", pr.id).single()).data.scenes[s.idx]);
              const next = { ...cur, en: { ...cur.en, ...novo.en }, pt: { ...cur.pt, ...novo.pt }, fonte: "ajuste_imagem", at: new Date().toISOString() };
              await saveScenes(pr.id, { [s.idx]: { prompt_parts: { ...(s.prompt_parts || {}), v2: next } } });
              parts.en = next.en; parts.pt = next.pt; s.prompt_parts = { ...(s.prompt_parts || {}), v2: next };
              say("prompt de vídeo ajustado ✓"); renderFinal();
            } catch (e) { say(e.message, true); }
          },
          onDiscard: () => { say("sugestão descartada"); renderFinal(); } });
      }
      const warnAspect = temImg ? aspectWarning(s, pr.format === "shorts") : null;
      const b = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: approved || !temImg, title: temImg ? "" : "anexe a imagem da cena primeiro" },
        `Ajustar prompt de vídeo pela imagem (IA ~US$ ${EST_AJUSTE.toFixed(2).replace(".", ",")})`);
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await confirmCost({ label: `IA · Ajustar o vídeo da cena ${n} pela imagem (Sonnet com imagem)`, category: "texto", estimateUsd: EST_AJUSTE, always: true });
          say("Comparando a imagem com o prompt…");
          await ajustar(env, s, { dur, promptImagem: imgTxt, promptVideo: vidTxt });
          say("Sugestão pronta: confira e clique em Aplicar ou Descartar."); renderFinal();
        } catch (e) { say(e.message, true); b.disabled = false; }
      });
      // com imagem anexada o botão fica à vista (com o custo); sem imagem vai para "Detalhes"
      return temImg && !approved
        ? h("div", {}, warnAspect ? h("div", { class: "pd-gate small text-warn" }, `⚠ ${warnAspect}`) : "", h("div", { class: "ai-actions" }, b))
        : detalhes("Ajustar o vídeo pela imagem (precisa da imagem anexada)", h("div", { class: "ai-actions" }, b));
    };
    fill(finalBox,
      h("div", { class: "card-label" }, `1 · Prompt completo da IMAGEM da cena ${n} (EN) — é exatamente o que vai para a API`),
      legado ? h("div", { class: "small muted" }, "Prompt antigo desta cena (sem campos detalhados). Use “Detalhar esta cena” para o formato novo.") : "",
      quadro(img), overLimit(img),
      h("div", { class: "ai-actions" }, big(() => img, "Copiar prompt completo da IMAGEM")),
      detalhes("Versão em PT e contador de caracteres (imagem)", counter(img),
        legado ? "" : h("div", { class: "ai-actions" }, copyBtn(() => buildImagePrompt(fPt, { lang: "pt", estilo, aspect }), "Copiar versão em PT"))),
      between ? h("div", { class: "card-label" }, `2 · Anexe aqui a imagem gerada`) : "", between || "",
      h("div", { class: "card-label" }, `3 · Prompt completo do VÍDEO da cena ${n} (EN, ${dur} s, sem áudio)`), quadro(vid), overLimit(vid),
      h("div", { class: "ai-actions" }, big(() => vid, "Copiar prompt completo do VÍDEO"),
        h("span", { class: "small text-warn" }, `Anexe a imagem da cena ${n} junto com este prompt na IA de vídeo`)),
      detalhes("Versão em PT e contador de caracteres (vídeo)", counter(vid),
        h("div", { class: "ai-actions" }, copyBtn(() => buildVideoPrompt(fPt, { lang: "pt", dur, aspect, cena: n }), "Copiar versão em PT"))),
      ajusteBox(img, vid, fEn),
      parts.observacao ? h("div", { class: "pd-gate small text-warn" }, `Aviso da IA (a descrição visual não foi alterada): ${parts.observacao}`) : "",
      ...[...checkGeometry(fEn), ...checkVideo(fEn)].map((t) => h("div", { class: `pd-gate small ${t.startsWith("Ok:") ? "text-ok" : "text-warn"}` }, `${t.startsWith("Ok:") ? "✓" : "⚠"} ${t} `, h("span", { class: "who who-code" }, "Código"))));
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
  const semCampos = missingFields(parts.en).length === ALL_FIELDS.length;
  const box = h("div", { class: "pd-prompts" },
    status,
    !approved && semCampos ? h("div", { class: "ai-actions" }, one) : "",
    finalBox,
    detalhes("Editar os campos, Detalhar e Detalhar mais",
      h("div", { class: "ai-actions" }, h("span", { class: "small muted" }, "Editar campos em: "), tabPt, tabEn),
      fieldsBox,
      !approved && h("div", { class: "ai-actions" }, semCampos ? "" : one, campoSel, more)));
  return box;
}
