// Vídeo longo 16:9 (foco principal): roteiro em capítulos (estrutura → capítulo a capítulo, mantendo as cenas),
// checagem de retenção (código), capítulos na descrição, pontos de anúncio (mid-roll) e pacote de publicação do longo.
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, detalhes } from "../dom.js";
import { callAIPayload } from "../ai.js";

const WPM = 140;
const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const words = (t) => (t || "").trim().split(/\s+/).filter(Boolean).length;
const mmss = (s) => { s = Math.max(0, Math.round(s)); const h0 = Math.floor(s / 3600); const m = Math.floor((s % 3600) / 60); const r = String(s % 60).padStart(2, "0"); return h0 ? `${h0}:${String(m).padStart(2, "0")}:${r}` : `${String(m).padStart(2, "0")}:${r}`; };
const copyBtn = (label, getText) => { const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, label); b.addEventListener("click", () => navigator.clipboard.writeText(getText()).then(() => { b.textContent = "Copiado ✓"; setTimeout(() => { b.textContent = label; }, 1500); })); return b; };

async function patch(pr, data) {
  const { data: rows, error } = await supabase.from("productions").update(data).eq("id", pr.id).select("id");
  if (error || !rows?.length) throw new Error(error?.message || "não gravou: recarregue e entre de novo");
  Object.assign(pr, data);
}

/** Tempos de cada cena: do áudio alinhado (real) ou estimados por palavras ÷ ritmo. */
export function sceneTimes(pr, wpm = WPM) {
  const al = pr.alignment?.scene_times;
  if (al?.length === (pr.scenes || []).length) return { times: al, real: true };
  let t = 0;
  const times = (pr.scenes || []).map((s) => { const d = Math.max(1.5, words(s.frase) / wpm * 60); const r = [t, t + d]; t += d; return r; });
  return { times, real: false };
}

/** Capítulos para a descrição (regras do YouTube: 00:00, 3+, cada um ≥ 10 s) e pontos de mid-roll (fim de capítulo). */
export function chaptersFor(pr, wpm) {
  const { times, real } = sceneTimes(pr, wpm);
  const caps = [];
  (pr.scenes || []).forEach((s, i) => {
    const t = s.capitulo || "Capítulo";
    if (!caps.length || caps[caps.length - 1].titulo !== t) caps.push({ titulo: t, start: times[i][0], end: times[i][1] });
    else caps[caps.length - 1].end = times[i][1];
  });
  if (caps.length) caps[0].start = 0;
  const issues = [];
  if (caps.length < 3) issues.push("o YouTube exige pelo menos 3 capítulos");
  caps.forEach((c) => { if (c.end - c.start < 10) issues.push(`“${c.titulo}” tem menos de 10 s`); });
  const total = times.length ? times[times.length - 1][1] : 0;
  const midrolls = caps.slice(0, -1).map((c) => c.end).filter((t) => t >= 120 && total - t >= 120); // nada nos 2 primeiros nem nos 2 últimos minutos
  return { caps, real, total, issues, midrolls, text: caps.map((c) => `${mmss(c.start)} ${c.titulo}`).join("\n") };
}

/** Checagem de retenção (código, sem custo). */
function retentionChecks(est, pr, wpm) {
  const out = [];
  const caps = est?.capitulos || [];
  caps.forEach((c, i) => {
    if (i < caps.length - 1 && !(c.gancho_saida || "").trim()) out.push(`capítulo ${i + 1} sem gancho de saída`);
    if (i > 0 && !(c.paga_gancho_anterior || "").trim()) out.push(`capítulo ${i + 1} não diz como paga o gancho anterior`);
  });
  const scenes = pr.scenes || [];
  caps.forEach((c, i) => {
    const sl = scenes.slice(c.primeira_cena, c.ultima_cena + 1);
    const w = sl.reduce((a, s) => a + words(s.frase), 0);
    const alvo = sl.length * 8;
    const est_s = w / wpm * 60;
    if (sl.length && pr.script?.capitulos_escritos?.includes(i) && Math.abs(est_s - alvo) / alvo > 0.35) out.push(`capítulo ${i + 1}: ~${Math.round(est_s)} s de fala para ~${alvo} s de cenas`);
  });
  const first = scenes[0]?.frase || "";
  if (pr.script?.capitulos_escritos?.includes(0) && words(first) > 0 && words(first) < 8) out.push("o cold open (cena 1) está curto demais para prender");
  return out;
}

export function stageRoteiroLongo(env) {
  const { pr } = env;
  const sc = pr.script || {};
  const est = sc.estrutura;
  const m = msgBox();
  const wpm = Number(env.channel?.wpm) || WPM;
  const scenes = pr.scenes || [];

  if (!scenes.length) return h("section", { class: "card bd-section pd-stage" }, h("h2", { class: "ai-group-title" }, "1 · Roteiro em capítulos"),
    h("p", { class: "small muted" }, "Primeiro faça o esboço das cenas no Estúdio Visual (abaixo)."));

  const genEst = h("button", { class: "btn-gold", type: "button" }, est ? "Gerar a estrutura de novo (IA)" : `Gerar estrutura em capítulos (IA ~${fmtUsd(0.03)})`);
  genEst.addEventListener("click", async () => {
    genEst.disabled = true; say(m, "Montando a estrutura (3 aberturas, capítulos e ganchos)…");
    try {
      const res = await callAIPayload("roteiro_longo_estrutura", { production_id: pr.id }, { force: !!est });
      const o = res.output;
      // se a IA mudou os intervalos de cenas de algum capítulo, avisa (o usuário pediu: refazer só as cenas dele, com custo)
      const cur = []; scenes.forEach((s, i) => { const t = s.capitulo; if (!cur.length || cur[cur.length - 1].t !== t) cur.push({ t, a: i, b: i }); else cur[cur.length - 1].b = i; });
      const changed = o.capitulos.filter((c, i) => !cur[i] || cur[i].a !== c.primeira_cena || cur[i].b !== c.ultima_cena).map((c) => c.numero);
      await patch(pr, { script: { ...sc, estrutura: o, estrutura_aprovada_at: null, abertura_escolhida: o.aberturas[0]?.texto, intervalos_mudaram: changed } });
      env.reload();
    } catch (e) { say(m, e.message, true); genEst.disabled = false; }
  });

  if (!est) return h("section", { class: "card bd-section pd-stage" },
    h("h2", { class: "ai-group-title" }, "1 · Roteiro em capítulos ", who("ai")),
    h("p", { class: "small muted" }, `Mantém as ${scenes.length} cenas (e os prompts e imagens delas) e reescreve só a narração, capítulo a capítulo.`),
    h("div", { class: "ai-actions" }, genEst), m);

  const approved = !!sc.estrutura_aprovada_at;
  const openings = h("div", { class: "pd-hooks" }, est.aberturas.map((a) => {
    const b = h("button", { class: `pd-hook ${a.texto === sc.abertura_escolhida ? "on" : ""}`, type: "button", title: a.por_que, disabled: approved }, a.texto);
    b.addEventListener("click", async () => { await patch(pr, { script: { ...pr.script, abertura_escolhida: a.texto } }); env.reload(); });
    return b;
  }));
  const capsList = h("ol", { class: "ai-list small" }, est.capitulos.map((c, i) => h("li", {},
    h("strong", {}, c.titulo), h("span", { class: "muted" }, ` · cenas ${c.primeira_cena + 1}–${c.ultima_cena + 1}`),
    sc.capitulos_escritos?.includes(i) ? h("span", { class: "text-ok" }, " · escrito ✓") : "",
    h("div", {}, h("em", {}, "Objetivo: "), c.objetivo),
    c.paga_gancho_anterior ? h("div", {}, h("em", {}, "Abre pagando: "), c.paga_gancho_anterior) : null,
    c.gancho_saida ? h("div", {}, h("em", {}, "Gancho de saída: "), `“${c.gancho_saida}”`) : h("div", { class: "muted" }, "Último capítulo: entrega final e CTA"))));
  const warn = (sc.intervalos_mudaram || []).length ? h("div", { class: "pd-gate small text-bad" },
    `A IA mudou os intervalos de cenas dos capítulos ${sc.intervalos_mudaram.join(", ")}. Para manter as imagens, o sistema usa os intervalos atuais; refazer as cenas desses capítulos custa ~US$ 0,03 por capítulo (prompts) — peça antes.`) : null;

  const approve = h("button", { class: "btn-gold", type: "button", disabled: approved }, approved ? "Estrutura aprovada ✓" : "Aprovar estrutura");
  approve.addEventListener("click", async () => {
    // garante os intervalos atuais das cenas (mantém imagens e prompts)
    const cur = []; scenes.forEach((s, i) => { const t = s.capitulo; if (!cur.length || cur[cur.length - 1].t !== t) cur.push({ t, a: i, b: i }); else cur[cur.length - 1].b = i; });
    const capitulos = est.capitulos.map((c, i) => ({ ...c, primeira_cena: cur[i]?.a ?? c.primeira_cena, ultima_cena: cur[i]?.b ?? c.ultima_cena }));
    const next = scenes.map((s) => { const k = capitulos.findIndex((c, i) => cur[i] && cur[i].t === s.capitulo); return k >= 0 ? { ...s, capitulo: capitulos[k].titulo } : s; });
    await patch(pr, { scenes: next, script: { ...pr.script, estrutura: { ...est, capitulos }, estrutura_aprovada_at: new Date().toISOString(), capitulos_escritos: [] } });
    env.reload();
  });

  const writeAll = approved && h("button", { class: "btn-gold", type: "button" },
    (sc.capitulos_escritos || []).length === est.capitulos.length ? "Reescrever todos os capítulos (IA)" : `Escrever os capítulos que faltam (IA ~${fmtUsd(0.025 * (est.capitulos.length - (sc.capitulos_escritos || []).length))})`);
  writeAll && writeAll.addEventListener("click", async () => {
    writeAll.disabled = true;
    try {
      const done = new Set(pr.script.capitulos_escritos || []);
      const all = done.size === est.capitulos.length;
      for (let i = 0; i < est.capitulos.length; i++) {
        if (done.has(i) && !all) continue;
        say(m, `Escrevendo o capítulo ${i + 1} de ${est.capitulos.length}: ${est.capitulos[i].titulo}…`);
        const res = await callAIPayload("roteiro_longo_capitulo", { production_id: pr.id, capitulo: i }, { force: all });
        // limpa sobras de formatação que às vezes vêm no fim da frase (ex.: "praga.}"), para a voz não ler
        const clean = (t) => String(t || "").replace(/[{}[\]<>]+/g, "").replace(/\s{2,}/g, " ").trim();
        const byIdx = Object.fromEntries(res.output.cenas.map((c) => [c.idx, clean(c.frase)]));
        const next = pr.scenes.map((s, k) => (byIdx[k] ? { ...s, frase: byIdx[k] } : s));
        done.add(i);
        await patch(pr, { scenes: next, script: { ...pr.script, narracao: next.map((s) => s.frase).join(" "), capitulos_escritos: [...done].sort((a, b) => a - b) } });
      }
      env.reload();
    } catch (e) { say(m, e.message, true); writeAll.disabled = false; }
  });

  const checks = retentionChecks(est, pr, wpm);
  const allDone = (sc.capitulos_escritos || []).length === est.capitulos.length;
  const approveScript = allDone && h("button", { class: "btn-gold", type: "button" }, pr.stage_status.roteiro === "pronto" ? "Roteiro aprovado ✓" : "Aprovar roteiro");
  approveScript && approveScript.addEventListener("click", async () => {
    await patch(pr, { stage_status: { ...pr.stage_status, roteiro: "pronto" } }); env.reload();
  });
  const total = scenes.reduce((a, s) => a + words(s.frase), 0);

  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "1 · Roteiro em capítulos ", who("ai"), " ", who("you")),
      h("span", { class: "small muted" }, `${scenes.length} cenas · ${total} palavras · ~${mmss(total / wpm * 60)} de fala`)),
    h("div", { class: "card-label" }, "Abertura (cold open, 0–30 s): escolha uma"), openings,
    warn,
    // avisos da checagem ficam à vista; a lista de capítulos, os CTAs e o "tudo certo" vão para "Detalhes"
    checks.length ? h("div", { class: "pd-gate small text-warn" }, h("strong", {}, "⚠ Checagem de retenção "), who("code"), " ", h("ul", { class: "ai-list" }, checks.map((c) => h("li", {}, c)))) : "",
    detalhes(`Capítulos (${est.capitulos.length}), CTAs e checagem de retenção`,
      h("div", { class: "card-label" }, "Capítulos e ganchos de retenção"), capsList,
      h("p", { class: "small" }, h("em", {}, "CTA do meio: "), est.cta_meio, h("br"), h("em", {}, "CTA do fim: "), est.cta_fim),
      checks.length ? "" : h("div", { class: "pd-gate ok small" }, h("strong", {}, "Checagem de retenção "), who("code"), " ✓ todo capítulo tem gancho de saída e paga o anterior.")),
    h("div", { class: "ai-actions" }, genEst, approve, writeAll, approveScript), m);
}

/** Publicação do longo: pacote (IA), capítulos na descrição e lembrete de mid-roll (código). */
export function publicacaoLonga(env) {
  const { pr } = env;
  const p = pr.publish || {};
  const wpm = Number(env.channel?.wpm) || WPM;
  const ch = chaptersFor(pr, wpm);
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, p.longo ? "Gerar de novo (IA)" : `Gerar pacote do vídeo longo (IA ~${fmtUsd(0.03)})`);
  gen.addEventListener("click", async () => {
    gen.disabled = true; say(m, "Escrevendo títulos, resumo, tags e comentário fixado…");
    try {
      const res = await callAIPayload("publicacao_longo", { production_id: pr.id }, { force: !!p.longo });
      await patch(pr, { publish: { ...p, longo: res.output } }); env.reload();
    } catch (e) { say(m, e.message, true); gen.disabled = false; }
  });
  const credits = (pr.credits || []).map((c) => c.credit);
  const desc = p.longo ? [
    p.longo.resumo, "", "Capítulos:", ch.text, "",
    credits.length ? `Imagens e créditos:\n${credits.join("\n")}\n` : "",
    p.longo.hashtags.join(" "),
  ].filter((x) => x !== null).join("\n").replace(/\n{3,}/g, "\n\n") : "";
  // textos que vão no .zip do pacote (o motor só junta; não reescreve)
  env.packageTexts = () => (p.longo ? { titulos: p.longo.titulos, descricao: desc, tags: p.longo.tags, comentario_fixado: p.longo.comentario_fixado,
    categoria: p.longo.categoria_sugerida, capitulos: ch.text, midrolls: ch.midrolls.map(mmss), sintetico: !!p.sintetico_marcar,
    sem_checagem: env.seal?.checador_obrigatorio === false && (env.seal?.avisos || []).length ? env.seal.avisos.join(" · ") : "" } : {});
  const seal = env.seal;
  const blocked = seal && !seal.erro && !seal.aprovado
    ? h("div", { class: "pd-gate small text-bad" }, h("strong", {}, "Pacote bloqueado pelo Selo: "), seal.resumo || "veja o Selo de Originalidade abaixo.") : null;
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Publicação do vídeo longo ", who("ai"), " ", who("code")),
      h("span", { class: "small muted" }, ch.real ? "tempos do áudio" : "tempos estimados (sem áudio)")),
    blocked,
    seal && !seal.erro && seal.checador_obrigatorio === false && (seal.avisos || []).length
      ? h("div", { class: "pd-gate small text-warn" }, h("strong", {}, "Publicado sem checagem de fatos: "), seal.avisos.join(" · ")) : null,
    // avisos à vista; capítulos e anúncios (mid-roll) em "Detalhes"
    ch.issues.length ? h("div", { class: "pd-gate small text-bad" }, `⚠ Capítulos: ${ch.issues.join("; ")}`) : "",
    ch.total < 480 ? h("div", { class: "pd-gate small text-bad" }, `⚠ O vídeo tem ~${mmss(ch.total)}; anúncios no meio só valem a partir de 8 min.`) : "",
    detalhes("Capítulos da descrição e pontos de anúncio (mid-roll)",
      h("div", { class: "card-label" }, "Capítulos (vão na descrição) ", who("code")),
      h("pre", { class: "bd-pre" }, ch.text), copyBtn("Copiar capítulos", () => ch.text),
      ch.issues.length ? "" : h("div", { class: "small text-ok" }, "✓ dentro das regras do YouTube (00:00, 3+ capítulos, cada um ≥ 10 s)"),
      h("div", { class: "card-label" }, "Pontos sugeridos de anúncio (mid-roll) ", who("code")),
      h("div", { class: "pd-gate small" },
        h("strong", {}, "Lembrete para o YouTube Studio: "), "em Monetização → Intervalos de anúncio, desative a colocação automática (ou revise) e adicione os intervalos nos fins de capítulo: ",
        h("strong", {}, ch.midrolls.map(mmss).join(" · ") || "—"),
        copyBtn("Copiar tempos", () => ch.midrolls.map(mmss).join("\n")))),
    h("div", { class: "ai-actions" }, gen), m,
    p.longo && [
      h("div", { class: "card-label" }, "3 títulos (até 100 caracteres)"),
      h("ul", { class: "bd-titles" }, p.longo.titulos.map((t) => h("li", {}, h("span", {}, `${t} `), h("span", { class: `small ${t.length > 100 ? "text-bad" : "muted"}` }, `(${t.length})`), copyBtn("Copiar", () => t)))),
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Descrição (resumo + capítulos + créditos + hashtags)"), copyBtn("Copiar", () => desc)),
      h("pre", { class: "bd-pre" }, desc),
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Tags"), copyBtn("Copiar", () => p.longo.tags.join(", "))),
      h("p", { class: "small" }, p.longo.tags.join(", ")),
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Comentário fixado"), copyBtn("Copiar", () => p.longo.comentario_fixado)),
      h("p", { class: "small" }, p.longo.comentario_fixado),
      h("p", { class: "small muted" }, `Categoria sugerida: ${p.longo.categoria_sugerida}`),
    ]);
}

/** Progresso da montagem/prévia (tabela jobs): o portal retoma depois de fechar a página. */
export async function jobProgress(pr) {
  const { data } = await supabase.from("jobs").select("kind,status,progress,result,error,created_at").eq("production_id", pr.id)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (!data || data.status !== "rodando") return null;
  return h("div", { class: "small" }, h("strong", {}, `${data.kind === "montagem" ? "Montando" : "Gerando a prévia"}: ${Math.round(data.progress)}%`),
    data.result?.etapa ? ` · ${data.result.etapa}` : "",
    h("div", { class: "wl-bar" }, h("span", { style: `width:${data.progress}%` })));
}
