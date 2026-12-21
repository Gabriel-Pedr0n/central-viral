// Etapa Visual da Produção: upload manual (Gemini / clipes próprios), prompts prontos, lote e portão de aprovação.
import { supabase } from "../supabase.js";
import { h, fill, fmtInt, detalhes } from "../dom.js";
import { imagemStatus, escolhaBox, gerarBox } from "./image-ia.js";
import { loteBox } from "./image-batch.js";
import { checagemBar, checkBox, estadoCheck, resumoCheck } from "./image-check.js";
import { googleBlock, googleList, wasSearched, fileFromPaste, fileFromUrl, sceneQueries, googleImagesUrl, markSearched } from "./google-images.js";
import { sceneDetailEditor, detalharTodas, partsOf, buildVideoPrompt, buildImagePrompt } from "./scene-prompts.js";
import { ajustarTodas } from "./video-adjust.js";
import { animarBox } from "./video-ia.js";

export const MODES = { imagens: "Imagens", animacao: "Animação 100% vídeo", misto: "Misto" };
const DEFAULT_WPM = 140;
const FRAMINGS = { normal: "zoom lento", zoom_in: "zoom in", zoom_out: "zoom out", pan_esquerda: "pan ←", pan_direita: "pan →", detalhe: "detalhe" };
const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const ASPECT = 9 / 16;

const words = (t) => (t || "").trim().split(/\s+/).filter(Boolean).length;
export const estSeconds = (frase, wpm) => Math.max(1, (words(frase) / (wpm || DEFAULT_WPM)) * 60);
const fmtS = (s) => `${(Math.round(s * 10) / 10).toString().replace(".", ",")}s`;

function copyBtn(text, label = "Copiar") {
  const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, label);
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(typeof text === "function" ? text() : text); b.textContent = "Copiado ✓"; }
    catch { b.textContent = "Não copiou"; }
    setTimeout(() => { b.textContent = label; }, 1500);
  });
  return b;
}

// ---------- textos para o Gemini / ficha de animação ----------
export function initialMessage(style) {
  return `Vou criar as imagens de um vídeo vertical (formato 9:16, retrato).
Estilo para TODAS as imagens desta conversa:
${(style || "(defina o estilo)").trim()}

Regras para todas as imagens:
- formato vertical 9:16;
- sem nenhum texto, legenda, letreiro, logotipo ou marca d'água na imagem;
- mantenha o mesmo personagem, a mesma paleta e o mesmo estilo em todas.

Vou mandar uma cena por mensagem. Responda só com a imagem.`;
}
const scenePrompt = (s) => `Cena ${s.idx + 1}: ${s.prompt_en || s.visual_pt || "(sem prompt)"}`;

// ---------- prompt de vídeo/movimento (EN), montado por código a partir do enquadramento e da cena ----------
const CAMERA = { zoom_in: "slow push-in toward the subject", zoom_out: "slow pull-back revealing the scene", pan_right: "slow pan to the right",
  pan_left: "slow pan to the left", detalhe: "gentle close-up drift on a detail", normal: "subtle parallax, almost static camera" };
export function videoPromptCode(s, estSec) {
  const dur = Math.max(4, Math.min(10, Math.round(estSec || 5)));
  const acao = s.prompt_parts?.acao || "natural, subtle motion of the elements already in the image";
  return [`Camera: ${CAMERA[s.framing] || CAMERA.normal}.`, `Action: ${acao}.`,
    "Pace: calm, documentary, continuous shot, no cuts.", `Duration: ${dur} s.`,
    "Keep the composition, characters and style of the source image; no text, no logos, no new people."].join(" ");
}
const allPrompts = (scenes) => scenes.map(scenePrompt).join("\n\n");
const sceneSheet = (s, wpm, style) => `Cena ${s.idx + 1} — duração alvo ~${fmtS(estSeconds(s.frase, wpm))} (vertical 9:16)
Narração: "${s.frase}"
Ação/câmera: ${s.prompt_en}${style ? `\nEstilo: ${style.trim().slice(0, 300)}` : ""}`;

// ---------- validação do arquivo (no navegador, sem gastar nada) ----------
export function readMeta(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    if (file.type.startsWith("video/")) {
      const v = document.createElement("video");
      v.preload = "metadata";
      v.onloadedmetadata = () => { resolve({ kind: "video", w: v.videoWidth, h: v.videoHeight, duration: v.duration, url }); };
      v.onerror = () => resolve({ kind: "video", error: "não consegui ler o vídeo", url });
      v.src = url;
    } else {
      const i = new Image();
      i.onload = () => resolve({ kind: "image", w: i.naturalWidth, h: i.naturalHeight, url });
      i.onerror = () => resolve({ kind: "image", error: "não consegui ler a imagem", url });
      i.src = url;
    }
  });
}

/** Alertas de um arquivo para uma cena (modo, proporção, duração estimada). */
export function checkFile(meta, mode, estDur) {
  const alerts = [];
  let bad = false;
  if (meta.error) { alerts.push(meta.error); bad = true; }
  if (mode === "imagens" && meta.kind !== "image") { alerts.push("modo Imagens: anexe uma imagem"); bad = true; }
  if (mode === "animacao" && meta.kind !== "video") { alerts.push("modo Animação: anexe um MP4"); bad = true; }
  if (meta.w && meta.h && Math.abs(meta.w / meta.h - ASPECT) > 0.03) alerts.push(`proporção ${meta.w}×${meta.h}: será recortada no centro (nunca esticada)`);
  if (meta.kind === "video" && meta.duration) {
    if (meta.duration + 0.05 < estDur) alerts.push(`clipe de ${fmtS(meta.duration)} para ~${fmtS(estDur)} de fala: escolha segurar o último quadro ou repetir`);
    else if (meta.duration > estDur + 0.5) alerts.push(`clipe de ${fmtS(meta.duration)}: a sobra (~${fmtS(meta.duration - estDur)}) será cortada`);
  }
  return { alerts, bad, short: meta.kind === "video" && meta.duration + 0.05 < estDur };
}

async function uploadFile(uid, pid, idx, file) {
  const ext = (file.name.split(".").pop() || "bin").toLowerCase().replace(/[^a-z0-9]/g, "");
  const path = `${uid}/${pid}/cena_${String(idx).padStart(2, "0")}_${Date.now()}.${ext}`;
  const { error } = await supabase.storage.from("producoes").upload(path, file, { upsert: true, contentType: file.type });
  if (error) throw error;
  return path;
}

/** Grava a mídia de várias cenas relendo as cenas na hora (evita sobrescrever o que mudou em paralelo). */
// Grava só se ninguém mudou a produção desde a leitura (updated_at igual); senão relê e tenta de novo.
// Assim uma edição feita durante o lote de imagens não apaga a imagem que o lote acabou de gravar.
export async function saveScenes(pid, updates) {
  for (let tent = 0; tent < 6; tent++) {
    const { data: fresh, error } = await supabase.from("productions").select("scenes,stage_status,updated_at").eq("id", pid).single();
    if (error) throw error;
    const scenes = fresh.scenes.map((s) => (updates[s.idx] !== undefined ? { ...s, ...updates[s.idx] } : s));
    const done = scenes.every((s) => s.media?.path || s.reuse_of != null);
    const { data: ok, error: e2 } = await supabase.from("productions").update({
      scenes, stage_status: { ...fresh.stage_status, visual: done ? "revisar" : "pendente" },
    }).eq("id", pid).eq("updated_at", fresh.updated_at).select("id");
    if (e2) throw e2;
    if (ok?.length) return;
    await new Promise((r) => setTimeout(r, 150 + Math.random() * 300));   // outra gravação no meio: relê
  }
  throw new Error("a produção está sendo alterada em outro lugar; tente de novo");
}

// ======================= etapa Visual =======================
/**
 * env: { pr, channel, uid, signed(path), reload(), engine(path, opts), online, stageCard(key,title,pr,...body), searchRow(pr,s) }
 */
export function stageVisual(env) {
  const { pr, channel } = env;
  const scenes = pr.scenes || [];
  if (!scenes.length) return env.stageCard("visual", "2 · Visual", pr, h("p", { class: "muted small" }, "As cenas aparecem quando o roteiro for aprovado."));
  const approved = !!pr.visual_approved_at;
  const mode = pr.visual_mode || "imagens";
  const wpm = Number(channel?.wpm) || DEFAULT_WPM;
  const style = pr.style_block ?? channel?.default_style_block ?? "";

  // ---- topo: modo + bloco de estilo ----
  const modeSel = h("select", { "aria-label": "Modo visual", disabled: approved },
    Object.entries(MODES).map(([k, l]) => h("option", { value: k }, l)));
  modeSel.value = mode;
  modeSel.addEventListener("change", async () => {
    await supabase.from("productions").update({ visual_mode: modeSel.value }).eq("id", pr.id);
    env.reload();
  });
  const styleTa = h("textarea", { class: "si-note", rows: 3, maxlength: 3000, disabled: approved,
    placeholder: "Estilo visual, personagem fixo… ex.: pintura digital épica, tons escuros com dourado; personagem: Sauron de armadura negra" });
  styleTa.value = style;
  let t;
  // o query builder do supabase-js só envia ao ser aguardado (.then/await)
  styleTa.addEventListener("input", () => {
    clearTimeout(t);
    t = setTimeout(async () => { await supabase.from("productions").update({ style_block: styleTa.value }).eq("id", pr.id); }, 700);
  });
  const saveDefault = channel && h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar como padrão do canal");
  saveDefault && saveDefault.addEventListener("click", async () => {
    await supabase.from("my_channels").update({ default_style_block: styleTa.value, default_visual_mode: modeSel.value }).eq("id", channel.id);
    saveDefault.textContent = "Salvo ✓";
  });

  const ready = scenes.filter((s) => s.media?.path);
  const help = mode === "animacao"
    ? "Passo a passo: copie a ficha de cada cena para o seu gerador 3D → gere o clipe (vertical) → renomeie 01, 02, 03… → anexe aqui (ou use Subir em lote)."
    : "Passo a passo: no Gemini, cole a mensagem inicial UMA vez → cole cada cena (ou todas, numeradas) → baixe as imagens → renomeie 01, 02, 03… → anexe aqui (ou use Subir em lote).";

  // imagem por API (OpenAI): só com o interruptor ligado; escolha de modelo e qualidade desta produção
  const iaTop = h("div");
  if (!approved && mode !== "animacao") imagemStatus().then((st) => { if (st.ativo) fill(iaTop, escolhaBox(env, { onChange: () => env.reload() })); });
  const top = h("div", { class: "pd-visual-top" },
    h("div", { class: "nf-banner small" }, help),
    h("div", { class: "nf-filters" },
      h("label", { class: "nf-select" }, h("span", {}, "Modo visual"), modeSel),
      h("span", { class: "muted small" }, `Ritmo da voz usado na estimativa: ${fmtInt(wpm)} palavras/min (ritmo do canal; ajuste em Meus canais)`)),
    h("div", { class: "card-label" }, "Bloco de estilo (vai na mensagem inicial)"), styleTa,
    h("div", { class: "ai-actions" },
      mode !== "animacao" && copyBtn(() => initialMessage(styleTa.value), "Copiar mensagem inicial"),
      mode !== "animacao" && copyBtn(() => allPrompts(scenes), "Copiar todos os prompts"),
      mode === "animacao" && copyBtn(() => scenes.map((s) => sceneSheet(s, wpm, styleTa.value)).join("\n\n"), "Copiar todas as fichas"),
      saveDefault),
    !approved && batchUpload(env, mode, wpm),
    !approved && mode !== "animacao" && googleAll(pr),
    !approved && detalharTodas(env, { saveScenes, est: (sc) => estSeconds(sc.frase, wpm) }),
    iaTop,
    mode !== "animacao" && loteBox(env, { saveScenes, wpm, approved }),
    !approved && ajustarTodas(env, {
      est: (sc) => Math.max(4, Math.min(10, Math.round(estSeconds(sc.frase, wpm)))), partsOf,
      build: (f, sc) => buildVideoPrompt(f, { lang: "en", dur: Math.max(4, Math.min(10, Math.round(estSeconds(sc.frase, wpm)))), aspect: pr.format === "shorts" ? "9:16" : "16:9", cena: sc.idx + 1 }),
      buildImg: (sc) => buildImagePrompt(partsOf(sc).en || {}, { lang: "en", estilo: pr.style_block || "", aspect: pr.format === "shorts" ? "9:16" : "16:9" }) }));

  // ---- portão ----
  const uniq = scenes.filter((s) => s.reuse_of == null);
  const uniqDone = uniq.filter((s) => s.media?.path).length;
  const covered = scenes.filter((s) => s.media?.path || (s.reuse_of != null && scenes[s.reuse_of]?.media?.path)).length;
  const gate = h("div", { class: `pd-gate ${uniqDone === uniq.length ? "ok" : ""}` },
    h("strong", {}, `Imagens únicas: ${uniqDone} de ${uniq.length} prontas`),
    h("span", { class: "small muted" }, ` · ${covered} de ${scenes.length} cenas cobertas (${scenes.length - uniq.length} reaproveitam outra cena)`),
    h("span", { class: "small muted" }, " · ", scenes.map((s) =>
      s.media?.path
        ? h("span", { class: "pd-chip ok", title: `Cena ${s.idx + 1}` }, s.media.kind === "video" ? "🎞" : "🖼")
        : s.reuse_of != null ? h("span", { class: "pd-chip ok", title: `Cena ${s.idx + 1} reaproveita a cena ${Number(s.reuse_of) + 1}` }, "↺")
        : h("a", { class: "pd-chip empty", href: `#cena-${s.idx}`, onclick: (e) => { e.preventDefault(); document.getElementById(`cena-${s.idx}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); } }, String(s.idx + 1)))));

  return env.stageCard("visual", "2 · Visual", pr, top, gate, checagemBar(env, { saveScenes, approved }),
    scenes.map((s) => sceneRow(env, s, mode, wpm, styleTa, approved)),
    pr.credits?.length && h("details", { class: "ai-why" }, h("summary", {}, `Créditos de busca automática (${pr.credits.length}) — vão para a descrição`),
      h("ul", { class: "ai-list" }, pr.credits.map((c) => h("li", {}, c.credit)))));
}

function sceneRow(env, s, mode, wpm, styleTa, approved) {
  const { pr } = env;
  const est = estSeconds(s.frase, wpm);
  const m = s.media;
  const preview = h("div", { class: `pd-scene-media ${m?.path ? "" : "empty"}` });
  if (m?.path) env.signed(m.path).then((u) => u && fill(preview, m.kind === "video"
    ? h("video", { src: u, muted: true, loop: true, autoplay: true, playsinline: true })
    : h("img", { src: u, alt: "" })));
  else fill(preview, h("span", {}, "vazia"));
  const msg = h("div", { class: "ai-status small" });

  const accept = mode === "imagens" ? "image/jpeg,image/png,image/webp" : mode === "animacao" ? "video/mp4" : "image/jpeg,image/png,image/webp,video/mp4";
  const input = h("input", { type: "file", accept, hidden: true });
  const attach = async (file, fromWeb = false) => {
    if (!file) return;
    const web = fromWeb || wasSearched(pr.id, s.idx);
    if (file.size > 45e6) { msg.className = "ai-status small text-bad"; msg.textContent = "Arquivo maior que 45 MB."; return; }
    const meta = await readMeta(file);
    const chk = checkFile(meta, mode, est);
    if (chk.bad) { msg.className = "ai-status small text-bad"; msg.textContent = chk.alerts.join(" · "); return; }
    msg.className = "ai-status small muted"; msg.textContent = "Enviando…";
    try {
      const path = await uploadFile(env.uid, pr.id, s.idx, file);
      await saveScenes(pr.id, { [s.idx]: {
        ...(m?.source_type === "ia" ? { media_hist: [...(Array.isArray(s.media_hist) ? s.media_hist : []), { ...m, substituida_em: new Date().toISOString() }] } : {}),
        media: web
          // imagem achada na web (Google Imagens): origem "web", licença não conferida; o Selo só avisa (não trava)
          ? { path, kind: meta.kind, provider: "web", source_type: "web", license: null, name: file.name, w: meta.w, h: meta.h, duration: meta.duration ?? null }
          : { path, kind: meta.kind, provider: "upload", license: "upload próprio", name: file.name, w: meta.w, h: meta.h, duration: meta.duration ?? null },
        dur_est: Math.round(est * 10) / 10, fit: s.fit || "hold", keep_audio: false,
      } });
      if (m?.path && (m.provider === "upload" || m.provider === "web")) supabase.storage.from("producoes").remove([m.path]);
      env.reload();
    } catch (e) { msg.className = "ai-status small text-bad"; msg.textContent = e.message; }
  };
  input.addEventListener("change", () => attach(input.files[0]));
  const drop = h("div", { class: "pd-drop", tabindex: 0, role: "button", "aria-label": `Anexar arquivo na cena ${s.idx + 1}` },
    m?.path ? "Trocar (clique ou arraste)" : "Anexar imagem ou MP4 (clique ou arraste)");
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter") input.click(); });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); attach(e.dataTransfer.files[0]); });

  // colar imagem (Ctrl+V) ou link de imagem: origem "web"
  const paste = mode !== "animacao" && h("input", { class: "nf-search small", placeholder: "Cole aqui a imagem (Ctrl+V) ou o link dela e tecle Enter", "aria-label": `Colar imagem na cena ${s.idx + 1}`, style: "min-width:18em" });
  const fail = (e) => { msg.className = "ai-status small text-bad"; msg.textContent = e.message; };
  paste && paste.addEventListener("paste", async (e) => {
    const hasFile = [...(e.clipboardData?.items || [])].some((i) => i.kind === "file");
    if (!hasFile) return;   // texto: deixa colar no campo e o Enter busca o link
    e.preventDefault();
    try { const f = await fileFromPaste(e); if (f) attach(f, true); } catch (err) { fail(err); }
  });
  paste && paste.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || !paste.value.trim()) return;
    if (!/^https?:\/\//i.test(paste.value.trim())) { fail(new Error("cole um link que comece com http")); return; }
    msg.className = "ai-status small muted"; msg.textContent = "Baixando a imagem do link…";
    try { attach(await fileFromUrl(paste.value.trim()), true); } catch (err) { fail(err); }
  });
  drop.addEventListener("paste", async (e) => { try { const f = await fileFromPaste(e); if (f) { e.preventDefault(); attach(f, true); } } catch (err) { fail(err); } });

  const remove = m?.path && h("button", { class: "btn-ghost bd-copy", type: "button" }, "Remover");
  remove && remove.addEventListener("click", async () => {
    const hist = Array.isArray(s.media_hist) ? s.media_hist : [];
    await saveScenes(pr.id, { [s.idx]: { media: null, ...(m.source_type === "ia" ? { media_hist: [...hist, { ...m, removida_em: new Date().toISOString() }] } : {}) } });
    if (m.provider === "upload" || m.provider === "web") supabase.storage.from("producoes").remove([m.path]);
    env.reload();
  });

  // opções do clipe
  let clipOpts = null;
  if (m?.kind === "video") {
    const chk = checkFile({ kind: "video", w: m.w, h: m.h, duration: m.duration }, mode, est);
    const fit = h("select", { "aria-label": "Clipe curto", disabled: approved },
      h("option", { value: "hold" }, "Se faltar tempo: segurar o último quadro"),
      h("option", { value: "loop" }, "Se faltar tempo: repetir o clipe"));
    fit.value = s.fit || "hold";
    fit.addEventListener("change", () => saveScenes(pr.id, { [s.idx]: { fit: fit.value } }));
    const keep = h("input", { type: "checkbox", checked: !!s.keep_audio, disabled: approved });
    keep.addEventListener("change", () => saveScenes(pr.id, { [s.idx]: { keep_audio: keep.checked } }));
    clipOpts = h("div", { class: "pd-clip-opts" },
      chk.alerts.length ? h("div", { class: "small pd-warn" }, chk.alerts.join(" · ")) : h("div", { class: "small text-ok" }, "Duração e proporção ok."),
      h("div", { class: "nf-filters" }, fit, h("label", { class: "small" }, keep, " manter o áudio do clipe")),
      h("div", { class: "small muted" }, "O ajuste exato (segurar, repetir ou cortar) é feito na montagem, com a narração real."));
  } else if (m?.kind === "image" && m.w && m.h && Math.abs(m.w / m.h - ASPECT) > 0.03) {
    clipOpts = h("div", { class: "small pd-warn" }, `Imagem ${m.w}×${m.h}: será recortada no centro.`);
  }

  // reaproveitar imagem de outra cena e enquadramento (vinham da lista antiga "Prompts das cenas")
  const reuseSel = h("select", { "aria-label": `Imagem da cena ${s.idx + 1}`, disabled: approved },
    h("option", { value: "" }, "Imagem nova"),
    pr.scenes.filter((x) => x.idx !== s.idx).map((x) => h("option", { value: x.idx }, `Reaproveitar a imagem da cena ${x.idx + 1}`)));
  reuseSel.value = s.reuse_of != null ? String(s.reuse_of) : "";
  const frameSel = h("select", { "aria-label": `Enquadramento da cena ${s.idx + 1}`, disabled: approved }, Object.entries(FRAMINGS).map(([k, l]) => h("option", { value: k }, l)));
  frameSel.value = s.framing || "normal";
  const saveOpt = async () => {
    try { await saveScenes(pr.id, { [s.idx]: { reuse_of: reuseSel.value === "" ? null : Number(reuseSel.value), framing: frameSel.value } }); env.reload(); }
    catch (e) { msg.className = "ai-status small text-bad"; msg.textContent = e.message; }
  };
  reuseSel.addEventListener("change", saveOpt); frameSel.addEventListener("change", saveOpt);
  const attachArea = h("div", { class: "pd-attach-area" },
    h("div", { class: "card-label" }, `Imagem da cena ${s.idx + 1}`),
    h("div", { class: "nf-filters small" }, reuseSel, " Movimento no motor: ", frameSel),
    s.reuse_of != null ? h("div", { class: "small muted" }, `↺ esta cena usa a imagem da cena ${Number(s.reuse_of) + 1} (com o enquadramento escolhido)`) : "",
    !approved && s.reuse_of == null && h("div", { class: "pd-attach" }, drop, input, remove),
    !approved && s.reuse_of == null && paste && h("div", { class: "nf-filters small" }, paste),
    !approved && mode !== "animacao" && s.reuse_of == null && (() => {
      const slot = h("div");
      imagemStatus().then((st) => fill(slot, gerarBox(env, s, { approved, saveScenes, status: st })));
      return slot;
    })(),
    !approved && mode !== "animacao" && s.reuse_of == null && (() => {
      // atalho visível ao lado do anexo; os campos de busca PT/EN ficam em "Detalhes"
      const q = sceneQueries(s);
      const go = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !q.pt }, "Buscar no Google Imagens");
      go.addEventListener("click", () => { markSearched(pr.id, s.idx); window.open(googleImagesUrl(q.pt, pr.format === "shorts"), "_blank", "noopener"); });
      return h("div", {}, h("div", { class: "ai-actions" }, go), detalhes("Buscas do Google Imagens (PT e EN, editáveis)", googleBlock(pr, s)));
    })(),
    clipOpts,
    !approved && s.reuse_of == null && h("details", { class: "ai-why" }, h("summary", {}, "Buscar automático (Pixabay, Wikimedia, Openverse, Internet Archive, LoC)"), env.searchRow(pr, s)));

  // descrição visual (PT, sua) + prompt detalhado em campos (PT/EN) montado por código; qualquer API usa o texto final
  const imgPt = h("textarea", { class: "si-note small", rows: 2, maxlength: 2000, "aria-label": `Descrição visual da cena ${s.idx + 1}`, disabled: approved });
  imgPt.value = s.visual_pt || "";
  imgPt.addEventListener("change", async () => {
    try { await saveScenes(pr.id, { [s.idx]: { visual_pt: imgPt.value.trim() || null } }); msg.className = "ai-status small text-ok"; msg.textContent = "descrição salva ✓"; }
    catch (e) { msg.className = "ai-status small text-bad"; msg.textContent = e.message; }
  });
  const promptBlock = h("div", { class: "pd-prompt-box" },
    h("div", { class: "card-label" }, "Descrição visual da cena (PT, assunto da imagem)"), imgPt,
    sceneDetailEditor(env, s, { est, approved, saveScenes, msg, copyBtn, between: attachArea }),
    mode !== "imagens" ? h("details", { class: "ai-why" }, h("summary", {}, "Ficha de animação"), h("pre", { class: "bd-pre" }, sceneSheet(s, wpm, styleTa.value)), copyBtn(() => sceneSheet(s, wpm, styleTa.value), "Copiar ficha")) : "");

  return h("div", { class: `pd-scene ${m?.path ? "" : "pd-missing"}`, id: `cena-${s.idx}`, "data-check": estadoCheck(pr.scenes || [], s).estado },
    preview,
    h("div", { class: "pd-scene-body" },
      h("div", { class: "small" }, h("strong", {}, `Cena ${s.idx + 1} `), h("span", { class: "muted" }, `· ~${fmtS(est)} · `),
        m?.path ? h("span", { class: "text-ok" }, `✓ ${m.kind === "video" ? "clipe" : "imagem"} (${m.name || m.provider})`) : h("span", { class: "text-bad" }, "sem arquivo"),
        m?.source_type === "web" ? h("span", { class: "text-warn" }, " · da web, licença não conferida") : "",
        m?.source_type === "ia" && m?.provider === "openai" ? h("span", { class: m.check === "aprovada" ? "text-ok" : m.check === "reprovada" ? "text-bad" : "text-warn" },
          ` · gerada por IA (${m.model || "OpenAI"}) · ${m.check === "aprovada" ? "✓ aprovada" : m.check === "reprovada" ? "✗ reprovada" : "⏳ aguardando checagem"}`) : ""),
      h("div", { class: "small" }, `“${s.frase}”`),
      checkBox(env, s, { saveScenes, approved }),
      promptBlock,
      env.sceneExtra?.(s, approved), msg,
      animarBox(env, s, { mode, est, approved, saveScenes })));
}

// ---------- Subir em lote ----------
function batchUpload(env, mode, wpm) {
  const { pr } = env;
  const scenes = pr.scenes;
  const input = h("input", { type: "file", multiple: true, hidden: true,
    accept: mode === "imagens" ? "image/jpeg,image/png,image/webp" : mode === "animacao" ? "video/mp4" : "image/jpeg,image/png,image/webp,video/mp4" });
  const order = h("select", { "aria-label": "Ordem do lote" },
    h("option", { value: "nome" }, "Distribuir pela ordem do nome (01, 02…)"),
    h("option", { value: "selecao" }, "Distribuir pela ordem de seleção"));
  const btn = h("button", { class: "btn-ghost", type: "button" }, "Subir em lote");
  const box = h("div");
  btn.addEventListener("click", () => input.click());
  let files = [];
  const preview = async () => {
    const list = order.value === "nome"
      ? [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      : [...files];
    const rows = await Promise.all(list.slice(0, scenes.length).map(async (f, i) => {
      const meta = await readMeta(f);
      return { f, meta, s: scenes[i], chk: checkFile(meta, mode, estSeconds(scenes[i].frase, wpm)) };
    }));
    const extra = list.length - scenes.length;
    const confirm = h("button", { class: "btn-gold", type: "button", disabled: rows.some((r) => r.chk.bad) }, `Confirmar e enviar ${rows.length} arquivo(s)`);
    const cancel = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const status = h("div", { class: "ai-status small" });
    cancel.addEventListener("click", () => { fill(box); files = []; });
    confirm.addEventListener("click", async () => {
      confirm.disabled = true; cancel.disabled = true;
      const updates = {};
      try {
        for (const [n, r] of rows.entries()) {
          status.textContent = `Enviando ${n + 1} de ${rows.length}: ${r.f.name}…`;
          const path = await uploadFile(env.uid, pr.id, r.s.idx, r.f);
          updates[r.s.idx] = {
            media: { path, kind: r.meta.kind, provider: "upload", license: "upload próprio", name: r.f.name, w: r.meta.w, h: r.meta.h, duration: r.meta.duration ?? null },
            dur_est: Math.round(estSeconds(r.s.frase, wpm) * 10) / 10, fit: r.s.fit || "hold", keep_audio: false,
          };
        }
        status.textContent = "Gravando…";
        await saveScenes(pr.id, updates);
        env.reload();
      } catch (e) { status.className = "ai-status small text-bad"; status.textContent = e.message; confirm.disabled = false; cancel.disabled = false; }
    });
    fill(box, h("div", { class: "pd-batch" },
      h("div", { class: "card-label" }, "Pré-visualização do lote (nada foi gravado ainda)"),
      extra > 0 && h("div", { class: "small pd-warn" }, `${extra} arquivo(s) a mais que cenas serão ignorados.`),
      rows.map((r) => h("div", { class: "pd-batch-row" },
        h("div", { class: "small" }, h("strong", {}, `Cena ${r.s.idx + 1}`), ` · “${r.s.frase.slice(0, 80)}${r.s.frase.length > 80 ? "…" : ""}”`),
        r.meta.kind === "video" ? h("video", { src: r.meta.url, muted: true }) : h("img", { src: r.meta.url, alt: "" }),
        h("div", { class: "small" }, r.f.name, r.chk.alerts.length ? h("div", { class: r.chk.bad ? "text-bad" : "pd-warn" }, r.chk.alerts.join(" · ")) : h("div", { class: "text-ok" }, "ok")))),
      h("div", { class: "ai-actions" }, confirm, cancel), status));
  };
  input.addEventListener("change", () => { files = [...input.files]; if (files.length) preview(); });
  order.addEventListener("change", () => { if (files.length) preview(); });
  return h("div", { class: "pd-batch-wrap" }, h("div", { class: "nf-filters" }, btn, order, input), box);
}

// ======================= portão de aprovação =======================
/** Botão "Aprovar e montar vídeo" + resumo com confirmação. env igual a stageVisual + {voices?} */
export function approvalGate(env) {
  const { pr, channel } = env;
  const scenes = pr.scenes || [];
  const all = scenes.length && scenes.every((s) => s.media?.path || s.reuse_of != null) && (!env.sceneOk || scenes.filter((s) => s.media?.path).every(env.sceneOk));
  const noCredit = env.sceneOk ? scenes.filter((s) => s.media?.path && !env.sceneOk(s)).map((s) => s.idx + 1) : [];
  const chk = resumoCheck(scenes);   // imagens de IA pendentes ou reprovadas travam a aprovação
  const travaCheck = chk.travam.length > 0;
  const wpm = Number(channel?.wpm) || DEFAULT_WPM;
  const s = pr.script || {};
  const chars = `${s.gancho_escolhido || ""} ${s.narracao || ""}`.trim().length;
  const totalEst = words(`${s.gancho_escolhido || ""} ${s.narracao || ""}`) / wpm * 60;
  const box = h("div");
  const btn = h("button", { class: "btn-gold", type: "button", disabled: !all || travaCheck || (env.eleven && !env.online) || !!pr.visual_approved_at },
    pr.visual_approved_at ? "Aprovado ✓" : env.eleven ? "Aprovar e montar vídeo" : "Aprovar visual");
  btn.addEventListener("click", async () => {
    {
      const { data: f0 } = await supabase.from("productions").select("scenes").eq("id", pr.id).single();
      const r0 = resumoCheck(f0.scenes || []);
      if (r0.travam.length) { fill(box, h("div", { class: "small text-bad" }, `Ainda há imagens de IA pendentes ou reprovadas (cenas ${r0.travam.map((i) => i + 1).join(", ")}).`)); return; }
    }
    if (!env.eleven) {
      // modo upload/provisória: só trava as cenas com a duração estimada; nada é chamado no motor
      btn.disabled = true;
      const { data: fresh } = await supabase.from("productions").select("scenes,stage_status").eq("id", pr.id).single();
      const withEst = fresh.scenes.map((x) => ({ ...x, dur_est: Math.round(estSeconds(x.frase, wpm) * 10) / 10 }));
      const { data: ok, error } = await supabase.from("productions").update({ scenes: withEst, visual_approved_at: new Date().toISOString(),
        stage_status: { ...fresh.stage_status, visual: "pronto" } }).eq("id", pr.id).select("id");
      if (error || !ok?.length) { fill(box, h("div", { class: "small text-bad" }, error?.message || "não gravou: recarregue e entre de novo")); btn.disabled = false; return; }
      env.reload();
      return;
    }
    let files = [];
    try { files = (await env.engine("/musicas")).files; } catch { /* sem motor */ }
    const voice = h("input", { class: "nf-search pd-voice", value: channel?.eleven_voice_id || "", placeholder: "voice_id do ElevenLabs" });
    const music = h("select", { "aria-label": "Música" }, h("option", { value: "" }, "Sem música"), files.map((f) => h("option", { value: f }, f)));
    const vol = h("input", { type: "range", min: -30, max: -6, step: 1, value: -18 });
    const go = h("button", { class: "btn-gold", type: "button" }, "Confirmar: narrar e montar");
    const cancel = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const msg = h("div", { class: "ai-status small" });
    cancel.addEventListener("click", () => fill(box));
    go.addEventListener("click", async () => {
      if (!/^[A-Za-z0-9]{10,40}$/.test(voice.value.trim())) { msg.className = "ai-status small text-bad"; msg.textContent = "Informe a voz."; return; }
      go.disabled = true; msg.className = "ai-status small muted"; msg.textContent = "Enviando para o motor…";
      try {
        const { data: fresh } = await supabase.from("productions").select("scenes,stage_status").eq("id", pr.id).single();
        const withEst = fresh.scenes.map((x) => ({ ...x, dur_est: Math.round(estSeconds(x.frase, wpm) * 10) / 10 }));
        await supabase.from("productions").update({ scenes: withEst, visual_approved_at: new Date().toISOString(),
          stage_status: { ...fresh.stage_status, visual: "pronto" } }).eq("id", pr.id);
        await env.engine(`/producao/${pr.id}/aprovar`, { method: "POST",
          body: { voice_id: voice.value.trim(), music: music.value ? { source: "pasta", name: music.value } : null, volume_db: Number(vol.value) } });
        env.reload();
      } catch (e) {
        await supabase.from("productions").update({ visual_approved_at: null }).eq("id", pr.id);
        msg.className = "ai-status small text-bad"; msg.textContent = e.message; go.disabled = false;
      }
    });
    const kinds = scenes.reduce((a, x) => { a[x.media.kind] = (a[x.media.kind] || 0) + 1; return a; }, {});
    fill(box, h("div", { class: "card pd-confirm" },
      h("div", { class: "card-label" }, "Resumo antes de gastar créditos"),
      h("ul", { class: "ai-list" },
        h("li", {}, `${scenes.length} cenas (${kinds.image || 0} imagens, ${kinds.video || 0} clipes) · modo ${MODES[pr.visual_mode || "imagens"]}`),
        h("li", {}, `Duração estimada: ~${fmtS(totalEst)} (a ${fmtInt(wpm)} palavras/min)`),
        h("li", {}, h("strong", {}, `ElevenLabs: ~${fmtInt(chars)} créditos`), " (1 por caractere, eleven_multilingual_v2)")),
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select" }, h("span", {}, "Voz"), voice),
        h("label", { class: "nf-select" }, h("span", {}, "Música (engine/musicas)"), music),
        h("label", { class: "nf-select" }, h("span", {}, "Volume da música"), vol)),
      h("div", { class: "ai-actions" }, go, cancel), msg));
  });
  return h("div", { class: "pd-approve" },
    btn,
    noCredit.length > 0 && h("div", { class: "small text-bad" }, `Falta crédito/licença nas cenas: ${noCredit.join(", ")}`),
    !all && h("span", { class: "small muted" }, " Preencha todas as cenas para liberar."),
    travaCheck && !pr.visual_approved_at && h("span", { class: "small text-warn" }, ` Checagem: ${chk.pendente} pendentes e ${chk.reprovada} reprovadas (cenas ${chk.travam.map((i) => i + 1).join(", ")}). Aprove ou troque essas imagens para liberar.`),
    env.eleven && !env.online && h("span", { class: "small text-bad" }, " Motor desconectado."),
    !pr.visual_approved_at && h("span", { class: "small muted" }, ` Duração estimada: ~${Math.round(totalEst)}s a ${fmtInt(wpm)} palavras/min.`),
    box);
}

// ---------- Google Imagens: lista de buscas das cenas sem imagem ----------
function googleAll(pr) {
  const box = h("div", {});
  const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Buscar todas as cenas sem imagem (Google Imagens)");
  b.addEventListener("click", () => { fill(box, h("div", { class: "card-label" }, "Uma busca por cena (abra uma de cada vez)"), googleList(pr)); });
  return h("div", { class: "ai-actions" }, b, box);
}
