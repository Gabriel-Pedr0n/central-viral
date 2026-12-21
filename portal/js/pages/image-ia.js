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

// ---------- B4: regeração de imagem reprovada (máx. 3 por cena) ----------
// Regeração = a cena já tem ou já teve imagem de IA (a mesma regra do servidor). O contador fica no banco
// (image_regens, por produção + hash da frase; só a Edge grava): duas cenas com a mesma frase no mesmo vídeo dividem os 3.
export const MAX_REGENS = 3;
const ehIa = (m) => m?.source_type === "ia";
export const ehRegeracao = (s) => ehIa(s.media) || (Array.isArray(s.media_hist) && s.media_hist.some(ehIa));
export async function regensDa(pr, s) {
  const fh = await fraseHash(s.frase);
  const { data } = await supabase.from("image_regens").select("regens").eq("production_id", pr.id).eq("frase_hash", fh).maybeSingle();
  return Number(data?.regens || 0);
}
/** Estado da regeração da cena: null (primeira geração), ou {usadas, proxima, bloqueada, motivo}. */
export async function estadoRegeracao(pr, s) {
  if (!ehRegeracao(s)) return null;
  const usadas = await regensDa(pr, s);
  const bloqueada = usadas >= MAX_REGENS;
  let motivo = null;
  if (bloqueada) motivo = "limite de 3 regerações nesta cena: envie uma imagem própria ou altere a frase da cena";
  else if (ehIa(s.media) && s.media.check !== "reprovada") motivo = "para regerar, reprove a imagem na Checagem";
  return { usadas, proxima: Math.min(usadas + 1, MAX_REGENS), bloqueada, motivo };
}
function saidasBloqueio(pr, s) {
  return h("div", { class: "small text-warn", role: "status" },
    `Cena ${s.idx + 1}: limite de 3 regerações atingido. Saídas: `,
    h("strong", {}, "envie uma imagem própria"), " (anexar acima) ou ",
    h("a", { class: "link-gold", href: `#/producao?id=${pr.id}` }, "altere a frase da cena no roteiro"),
    " (frase nova = contador novo).");
}

/** Botão por cena "Gerar com OpenAI (~US$ x)" / "Regerar (regeração N de 3)". Só com o interruptor ligado. */
export function gerarBox(env, s, { approved, saveScenes, status }) {
  const pr = env.pr;
  if (approved) return "";
  const box = h("div", { class: "ai-actions" });
  estadoRegeracao(pr, s).then((rg) => {
    if (rg?.bloqueada) { box.replaceChildren(saidasBloqueio(pr, s)); return; }
    const info = rg ? h("span", { class: "small muted" }, ` regeração ${rg.proxima} de ${MAX_REGENS}`) : "";
    if (!status?.ativo) { if (rg && s.media?.check === "reprovada") box.replaceChildren(h("span", { class: "small muted" }, `Reprovada · próxima seria a regeração ${rg.proxima} de ${MAX_REGENS} (OpenAI desligada)`)); return; }
    const motivo = !status.chave ? "OpenAI não configurado: falta a chave" : (rg?.motivo || motivoBloqueio(pr, s, status));
    const rotulo = rg ? "Regerar com OpenAI" : "Gerar com OpenAI";
    const b = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !!motivo, title: motivo || "" }, `${rotulo} (estimando…)`);
    const msg = h("span", { class: `small ${motivo ? "text-warn" : "muted"}` }, motivo ? ` ${motivo}` : "");
    let est = null;
    if (!motivo) estimar(pr, 1).then((r) => { est = r.por_imagem; b.textContent = `${rotulo} (estimativa ~${fmt(est)})`; })
      .catch((e) => { b.disabled = true; b.textContent = rotulo; msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; });
    else b.textContent = rotulo;
    b.addEventListener("click", async () => {
      if (est == null) return;
      b.disabled = true;
      try {
        const e = escolhaDe(pr);
        const qual = QUALIDADES.find(([v]) => v === e.quality)?.[1] || e.quality;
        await confirmCost({ label: rg ? `Regerar imagem · cena ${s.idx + 1} · regeração ${rg.proxima} de ${MAX_REGENS} (${e.model}, ${qual})`
          : `Imagem · cena ${s.idx + 1} (${e.model}, ${qual})`, category: "imagem", estimateUsd: est, always: true });
        msg.className = "small muted"; msg.textContent = " gerando… (até ~1 min)";
        const trava = await travar(pr.id, `cena ${s.idx + 1}`);
        let r;
        try { r = await gerarUma(env, s, saveScenes); await trava.liberar("pronto"); }
        catch (e) { await trava.liberar("erro", e.message); throw e; }
        msg.className = "small text-ok";
        msg.textContent = ` pronta (${r.custo_medido ? "custo medido" : "custo estimado"} ${fmt(r.cost_usd)})${r.regeracao ? ` · regeração ${r.regens} de ${MAX_REGENS}` : ""} · aguardando checagem`;
        env.reload();
      } catch (e) { msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; b.disabled = false; }
    });
    box.replaceChildren(b, info, msg);
  }).catch((e) => box.replaceChildren(h("span", { class: "small text-bad" }, e.message)));
  return box;
}

// ---------- trava: uma geração de imagem por produção (vale entre abas e computadores) ----------
// Usa a tabela jobs (kind "imagem_ia", status "rodando"); a trava é renovada a cada 30 s e vence em 2 min sem
// renovação (aba fechada ou travada). Enquanto ativa, a produção também não pode ser excluída definitivamente.
const TRAVA_S = 120;
export async function travar(pid, tipo) {
  const ativa = async () => (await supabase.from("jobs").select("id,params,updated_at").eq("production_id", pid).eq("kind", "imagem_ia")
    .eq("status", "rodando").gte("updated_at", new Date(Date.now() - TRAVA_S * 1000).toISOString()).order("id")).data || [];
  const antes = await ativa();
  if (antes.length) throw new Error(`já há uma geração de imagem em andamento nesta produção (${antes[0].params?.tipo || "outra aba"}); espere terminar ou pare a outra`);
  const uid = (await supabase.auth.getSession()).data.session.user.id;
  const { data: job, error } = await supabase.from("jobs").insert({ user_id: uid, kind: "imagem_ia", status: "rodando", production_id: pid, params: { tipo } }).select("id").single();
  if (error) throw error;
  const depois = await ativa();
  if (depois.length && depois[0].id !== job.id) {   // duas abas ao mesmo tempo: fica a que entrou primeiro
    await supabase.from("jobs").update({ status: "cancelado", error: "outra geração começou junto" }).eq("id", job.id);
    throw new Error("outra geração de imagem começou ao mesmo tempo nesta produção; espere terminar");
  }
  const timer = setInterval(() => { supabase.from("jobs").update({ progress: 0 }).eq("id", job.id).then(() => {}); }, 30000);
  return {
    id: job.id,
    progresso: (p, etapa) => supabase.from("jobs").update({ progress: Math.max(0, Math.min(100, p)), result: { etapa } }).eq("id", job.id).then(() => {}),
    liberar: async (status = "pronto", erro = null) => { clearInterval(timer); await supabase.from("jobs").update({ status, error: erro, finished_at: new Date().toISOString() }).eq("id", job.id); },
  };
}

// ---------- recuperação: imagem gerada (paga) que ficou fora da cena volta sem pagar de novo ----------
// Arquivos img_ia_NN_<tempo>[_<hash da frase>].png da pasta da produção que nenhuma cena usa (nem no histórico, nem na
// reserva) são religados à cena NN só se a FRASE da cena for a mesma de quando a imagem foi gerada (hash no nome) e a
// cena estiver sem imagem e sem reaproveitamento. Frase mudou (ou arquivo antigo sem hash): a imagem vai para
// publish.imagens_reserva (serve de fundo de thumb ou para reaproveitar). Nada é apagado.
async function fraseHash(frase) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(frase ?? "").trim()));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
}
export async function reconciliar(env, saveScenes) {
  const pr = env.pr;
  const { data: files, error } = await supabase.storage.from("producoes").list(`${env.uid}/${pr.id}`, { limit: 1000 });
  if (error || !files?.length) return 0;
  const { data: fresh } = await supabase.from("productions").select("scenes,publish").eq("id", pr.id).single();
  const scenes = fresh?.scenes || [];
  const reserva = Array.isArray(fresh?.publish?.imagens_reserva) ? fresh.publish.imagens_reserva : [];
  const usados = new Set([
    ...scenes.flatMap((s) => [s.media?.path, ...(Array.isArray(s.media_hist) ? s.media_hist.map((x) => x.path) : [])]),
    ...reserva.map((x) => x?.path)].filter(Boolean));
  const porCena = {};
  for (const f of files) {
    const m = /^img_ia_(\d{2,})_(\d+)(?:_([0-9a-f]{8}))?\.png$/.exec(f.name);
    if (!m) continue;
    const path = `${env.uid}/${pr.id}/${f.name}`;
    if (usados.has(path)) continue;
    const idx = Number(m[1]), t = Number(m[2]);
    (porCena[idx] ||= []).push({ path, t, hash: m[3] || null });
  }
  const updates = {}; const novaReserva = [];
  const [w, hh] = (aspectDe(pr) === "9:16" ? "864x1536" : "1536x864").split("x").map(Number);
  for (const [k, lista] of Object.entries(porCena)) {
    lista.sort((a, b) => b.t - a.t);   // a mais nova primeiro
    const s = scenes.find((x) => x.idx === Number(k));
    const hAtual = s ? await fraseHash(s.frase) : null;
    lista.forEach((achado, i) => {
      const podeReligar = i === 0 && s && !s.media?.path && s.reuse_of == null && achado.hash && achado.hash === hAtual;
      if (podeReligar) {
        updates[s.idx] = { media: { path: achado.path, kind: "image", provider: "openai", source_type: "ia", license: "gerada por IA", w, h: hh,
          check: "pendente", recuperada: true, gerada_em: new Date(achado.t).toISOString() },
          prompt_en: s.prompt_en || imagePromptOf(pr, s).texto };
      } else {
        novaReserva.push({ path: achado.path, kind: "image", source_type: "ia", cena_antiga: Number(k), gerada_em: new Date(achado.t).toISOString(),
          guardada_em: new Date().toISOString(),
          motivo: !s ? "a cena não existe mais" : !achado.hash ? "arquivo antigo sem a frase de origem" : achado.hash !== hAtual ? "a frase da cena mudou" : "a cena já tem imagem" });
      }
    });
  }
  const n = Object.keys(updates).length;
  if (n) await saveScenes(pr.id, updates);
  if (novaReserva.length) {
    const { data: f2 } = await supabase.from("productions").select("publish").eq("id", pr.id).single();
    const atual = Array.isArray(f2?.publish?.imagens_reserva) ? f2.publish.imagens_reserva : [];
    const add = novaReserva.filter((r) => !atual.some((a) => a?.path === r.path));
    if (add.length) await supabase.from("productions").update({ publish: { ...(f2?.publish || {}), imagens_reserva: [...atual, ...add] } }).eq("id", pr.id);
  }
  return n + novaReserva.length;
}
