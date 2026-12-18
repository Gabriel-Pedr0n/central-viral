// "Ajustar prompt de vídeo pela imagem" (opcional, sempre com confirmação na Carteira).
// A IA (Claude com visão) compara a imagem anexada da cena com os prompts e devolve SÓ os campos de vídeo ajustados.
// Nada é salvo até "Aplicar"; a sugestão fica só neste navegador (sessionStorage) até você aplicar ou descartar.
// A imagem é reduzida por código antes do envio e não é guardada fora do Storage da produção.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { confirmCost } from "./wallet.js";

export const EST_AJUSTE = 0.02;   // US$ por cena (imagem reduzida ~800 px + texto, Sonnet); o real vai para a Carteira
const MAX_W = 800;
const key = (pid, idx) => `cv.ajuste.${pid}.${idx}`;
export const getPending = (pid, idx) => { try { return JSON.parse(sessionStorage.getItem(key(pid, idx)) || "null"); } catch { return null; } };
const setPending = (pid, idx, v) => { try { v ? sessionStorage.setItem(key(pid, idx), JSON.stringify(v)) : sessionStorage.removeItem(key(pid, idx)); } catch { /* */ } };

/** Aviso por código antes de gastar: imagem fora da proporção do vídeo. */
export function aspectWarning(s, vertical) {
  const m = s.media;
  if (!m?.w || !m?.h) return null;
  const want = vertical ? 9 / 16 : 16 / 9, got = m.w / m.h;
  return Math.abs(got - want) / want > 0.03 ? `A imagem é ${m.w}×${m.h} (proporção ${got.toFixed(2)}), não ${vertical ? "9:16" : "16:9"}: considere gerar de novo antes de ajustar.` : null;
}

async function smallImage(env, path) {
  const url = await env.signed(path);
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = () => rej(new Error("não consegui ler a imagem da cena")); i.src = url; });
  const sc = Math.min(1, MAX_W / img.width);
  const c = document.createElement("canvas"); c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85).split(",")[1];
}

/** Chama a IA para uma cena (sem confirmação: quem chama já passou pela Carteira). */
export async function ajustar(env, s, { dur, promptImagem, promptVideo }) {
  const image_b64 = await smallImage(env, s.media.path);
  const { data, error } = await supabase.functions.invoke("cenas", { body: {
    action: "ajustar_video", production_id: env.pr.id, idx: s.idx, image_b64, image_mime: "image/jpeg", duracao: dur,
    prompt_imagem: promptImagem, prompt_video: promptVideo } });
  if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch { /* */ } throw new Error(m); }
  setPending(env.pr.id, s.idx, { ...data.output, cost_usd: data.cost_usd, from_cache: data.from_cache, at: new Date().toISOString() });
  return data;
}

// diff de palavras (LCS) para destacar o que mudou
function diffWords(a, b) {
  const A = a.split(/(\s+)/), B = b.split(/(\s+)/);
  const n = A.length, m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const left = [], right = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { left.push(A[i]); right.push(B[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { left.push(h("del", {}, A[i])); i++; }
    else { right.push(h("ins", {}, B[j])); j++; }
  }
  while (i < n) left.push(h("del", {}, A[i++]));
  while (j < m) right.push(h("ins", {}, B[j++]));
  return [left, right];
}

/** Painel antes/depois com Aplicar/Descartar. `build(fields)` monta o texto final a partir dos campos EN. */
export function comparePanel(env, s, { pending, current, build, onApply, onDiscard }) {
  const novoEn = { ...current.en, ...pending.en };
  const antes = build(current.en || {});
  const depois = build(novoEn);
  const [l, r] = diffWords(antes, depois);
  const aplicar = h("button", { class: "btn-gold", type: "button" }, "Aplicar");
  const descartar = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Descartar");
  aplicar.addEventListener("click", async () => {
    aplicar.disabled = true;
    await onApply({ en: novoEn, pt: { ...current.pt, ...pending.pt } });
    setPending(env.pr.id, s.idx, null);
  });
  descartar.addEventListener("click", () => { setPending(env.pr.id, s.idx, null); onDiscard(); });
  return h("div", { class: "pd-ajuste" },
    h("div", { class: "card-label" }, `Ajuste pela imagem (sugestão da IA${pending.from_cache ? ", do cache, sem custo" : ""}) — nada foi salvo ainda`),
    pending.alerta ? h("div", { class: "pd-gate small text-warn" }, `⚠ ${pending.alerta}`) : "",
    (pending.diferencas || []).length ? h("ul", { class: "ai-list small" }, pending.diferencas.map((d) => h("li", {}, d))) : h("p", { class: "small muted" }, "A IA não achou diferenças entre a imagem e o prompt."),
    h("div", { class: "pd-diff" },
      h("div", {}, h("div", { class: "small muted" }, "Antes"), h("div", { class: "pd-prompt-final" }, ...l)),
      h("div", {}, h("div", { class: "small muted" }, "Depois"), h("div", { class: "pd-prompt-final" }, ...r))),
    h("div", { class: "ai-actions" }, aplicar, descartar));
}

/** Botão de lote: "Ajustar as N cenas com imagem", lotes de 8, uma confirmação por lote. */
export function ajustarTodas(env, { est, build, partsOf, buildImg }) {
  const pr = env.pr;
  const box = h("div", { class: "ai-status small" });
  const todo = (pr.scenes || []).filter((s) => s.media?.path && s.media.kind === "image" && s.reuse_of == null);
  const lotes = []; for (let i = 0; i < todo.length; i += 8) lotes.push(todo.slice(i, i + 8));
  const b = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !todo.length },
    todo.length ? `Ajustar o vídeo pela imagem nas ${todo.length} cenas com imagem (IA, ~US$ ${(todo.length * EST_AJUSTE).toFixed(2).replace(".", ",")}, ${lotes.length} lote${lotes.length > 1 ? "s" : ""})` : "Ajustar pela imagem: nenhuma cena com imagem ainda");
  b.addEventListener("click", async () => {
    b.disabled = true;
    for (let k = 0; k < lotes.length; k++) {
      const l = lotes[k];
      try { await confirmCost({ label: `IA · Ajustar o vídeo pela imagem, cenas ${l[0].idx + 1}–${l[l.length - 1].idx + 1} (lote ${k + 1} de ${lotes.length})`, category: "texto", estimateUsd: l.length * EST_AJUSTE, always: true }); }
      catch (e) { box.textContent = `Parado no lote ${k + 1}: ${e.message}`; b.disabled = false; return; }
      for (const s of l) {
        box.className = "ai-status small muted"; box.textContent = `Comparando a cena ${s.idx + 1}…`;
        const f = partsOf(s);
        try { await ajustar(env, s, { dur: est(s), promptImagem: buildImg(s), promptVideo: build(f.en || {}, s) }); }
        catch (e) { box.className = "ai-status small text-bad"; box.textContent = `Cena ${s.idx + 1}: ${e.message}`; b.disabled = false; return; }
      }
    }
    env.reload();   // as sugestões aparecem em cada cena, para Aplicar ou Descartar
  });
  return h("div", { class: "ai-actions" }, b, box);
}
