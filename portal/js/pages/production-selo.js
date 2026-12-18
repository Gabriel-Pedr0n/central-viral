// Fase 5A: Checador de Fatos (IA marca, você resolve, código trava), Selo de Originalidade (nota calculada no banco,
// parecer da IA) e "Pronto para postar" (downloads só com o Selo aprovado; lembrete de conteúdo sintético).
import { supabase } from "../supabase.js";
import { h, detalhes } from "../dom.js";
import { callAIPayload } from "../ai.js";
import { engineDownload } from "../engine.js";
import { addToQueue } from "./queue.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const RISCO = { baixo: "baixo", medio: "médio", alto: "alto" };
const TIPO = { numero: "número", data: "data", pessoa: "pessoa real", tecnico: "termo técnico", estudo: "estudo", outro: "outro", opiniao: "opinião/interpretação" };
const STATUS = { pendente: "pendente", fonte: "fonte anexada", reescrita: "reescrita", removida: "removida", lote: "aprovada em lote", opiniao: "opinião (só sinalizada, não trava o Selo)" };
/** Pode virar "opinião"? Números e datas nunca (são fato verificável). */
const opiniaoOk = (it) => !["numero", "data"].includes(it.tipo);
/** Capítulo da cena (estrutura do longo ou campo capitulo da cena). */
function chapterOf(pr, idx) {
  const caps = pr.script?.estrutura?.capitulos;
  if (caps?.length) { const c = caps.find((x) => idx >= x.primeira_cena && idx <= x.ultima_cena); if (c) return c.titulo; }
  return pr.scenes[idx]?.capitulo || "Sem capítulo";
}
/** Números, datas e pessoas reais: risco mínimo médio e nunca em lote. */
const PROTEGIDO = (it) => ["numero", "data", "pessoa"].includes(it.tipo);
const loteOk = (it) => it.risco === "baixo" && !PROTEGIDO(it);

async function patch(pr, data) {
  const { data: rows, error } = await supabase.from("productions").update(data).eq("id", pr.id).select("id");
  if (error || !rows?.length) throw new Error(error?.message || "não gravou: recarregue e entre de novo");
  Object.assign(pr, data);
}

export async function loadSeal(pr) {
  const { data, error } = await supabase.rpc("originality_seal", { p_id: pr.id });
  if (error) return { erro: error.message };
  return data;
}

/** Normaliza a saída da IA (código): risco mínimo médio para protegidos, trecho conferido na cena. */
function normalize(pr, out) {
  return (out.afirmacoes || []).map((a, k) => {
    const frase = pr.scenes[a.cena]?.frase || "";
    const risco = PROTEGIDO(a) && a.risco === "baixo" ? "medio" : a.risco;
    return { id: k + 1, cena: a.cena, trecho: a.trecho, tipo: a.tipo, risco, motivo: a.motivo, onde_conferir: a.onde_conferir,
      achado: frase.includes(a.trecho), status: a.tipo === "opiniao" ? "opiniao" : "pendente" };
  });
}

function replaceScene(pr, idx, frase) {
  const scenes = pr.scenes.map((s, i) => (i === idx ? { ...s, frase } : s));
  const narracao = scenes.map((s) => (s.frase || "").trim()).join(" ");
  return { scenes, script: { ...pr.script, narracao } };
}

/** Remove o trecho da frase por código (sem IA) e arruma espaços/pontuação. */
function cut(frase, trecho) {
  return frase.replace(trecho, "").replace(/\s+([,.;:!?])/g, "$1").replace(/([,;:])\s*([.!?])/g, "$2").replace(/\s{2,}/g, " ").replace(/^[,;:\s]+/, "").trim();
}

/** Chave "Checador obrigatório": null = padrão (ligado em documental, desligado nas demais). */
function requiredSwitch(env) {
  const { pr } = env;
  const effective = pr.fact_check_required ?? !!pr.documental;
  const box = h("input", { type: "checkbox" });
  box.checked = effective;
  const sm = h("span", { class: "small muted" });
  box.addEventListener("change", async () => {
    try { await patch(pr, { fact_check_required: box.checked }); env.reload(); } catch (e) { sm.textContent = e.message; }
  });
  return h("label", { class: "small fc-switch" }, box, " Checador obrigatório ", who("you"),
    h("span", { class: "muted" }, effective
      ? " — ligado: afirmações pendentes travam o Selo e o pacote."
      : " — desligado: a lista continua aqui, mas não trava; o pacote leva o lembrete “publicado sem checagem de fatos”."),
    pr.fact_check_required == null ? h("span", { class: "muted" }, ` (padrão: ${pr.documental ? "ligado em documental" : "desligado"})`) : "", sm);
}

export function stageChecador(env) {
  const { pr } = env;
  const fc = pr.fact_checks;
  const m = msgBox();
  const narr = pr.script?.narracao || "";
  const stale = fc && fc.base !== narr;
  const run = h("button", { class: fc ? "btn-ghost" : "btn-gold", type: "button", disabled: !narr },
    fc ? "Rodar o Checador de novo (IA ~US$ 0,08)" : "Rodar o Checador de Fatos (IA ~US$ 0,08)");
  run.addEventListener("click", async () => {
    run.disabled = true; say(m, "Lendo o roteiro e marcando o que precisa de fonte…");
    try {
      const res = await callAIPayload("checador_fatos", { production_id: pr.id }, { force: !!fc });
      await patch(pr, { fact_checks: { base: narr, checked_at: new Date().toISOString(), items: normalize(pr, res.output), cost_usd: res.cost_usd ?? 0 } });
      env.reload();
    } catch (e) { say(m, e.message, true); run.disabled = false; }
  });

  const save = async (items, extra = {}) => { await patch(pr, { fact_checks: { ...pr.fact_checks, items }, ...extra }); env.reload(); };
  const setItem = (id, data, extra) => save(pr.fact_checks.items.map((x) => (x.id === id ? { ...x, ...data } : x)), extra);

  const picks = [];
  const rows = (fc?.items || []).map((it) => {
    const im = msgBox();
    const url = h("input", { class: "nf-search", type: "url", placeholder: "https://… (onde você conferiu)", value: it.fonte_url || "", maxlength: 500 });
    const attach = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Anexar fonte");
    attach.addEventListener("click", async () => {
      const v = url.value.trim();
      if (!/^https:\/\/[^\s]+\.[^\s]+/.test(v)) { say(im, "cole o link https da fonte que você conferiu", true); return; }
      try { await setItem(it.id, { status: "fonte", fonte_url: v, resolvido_em: new Date().toISOString() }); } catch (e) { say(im, e.message, true); }
    });
    const rewrite = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Reescrever sem o dado (IA ~US$ 0,01)");
    rewrite.addEventListener("click", async () => {
      rewrite.disabled = true; say(im, "Reescrevendo a frase…");
      try {
        const res = await callAIPayload("reescrever_afirmacao", { production_id: pr.id, cena: it.cena, trecho: it.trecho });
        const upd = replaceScene(pr, it.cena, res.output.frase);
        await setItem(it.id, { status: "reescrita", frase_antiga: pr.scenes[it.cena].frase, frase_nova: res.output.frase, resolvido_em: new Date().toISOString() },
          { ...upd, fact_checks: { ...pr.fact_checks, base: upd.script.narracao, items: pr.fact_checks.items.map((x) => (x.id === it.id ? { ...x, status: "reescrita", frase_nova: res.output.frase } : x)) } });
      } catch (e) { say(im, e.message, true); rewrite.disabled = false; }
    });
    const remove = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !it.achado }, "Remover o trecho");
    remove.addEventListener("click", async () => {
      const frase = pr.scenes[it.cena]?.frase || "";
      const nova = cut(frase, it.trecho);
      if (!nova || nova === frase) { say(im, "não achei o trecho na frase: use Reescrever", true); return; }
      const upd = replaceScene(pr, it.cena, nova);
      try {
        await patch(pr, { ...upd, fact_checks: { ...pr.fact_checks, base: upd.script.narracao,
          items: pr.fact_checks.items.map((x) => (x.id === it.id ? { ...x, status: "removida", frase_antiga: frase, frase_nova: nova, resolvido_em: new Date().toISOString() } : x)) } });
        env.reload();
      } catch (e) { say(im, e.message, true); }
    });
    const asOpinion = h("button", { class: "btn-ghost bd-copy", type: "button" }, "É opinião (só sinalizar)");
    asOpinion.addEventListener("click", () => setItem(it.id, { status: "opiniao", opiniao_por: "voce" }).catch((e) => say(im, e.message, true)));
    const pick = h("input", { type: "checkbox", "aria-label": `Usar a mesma fonte na afirmação ${it.id}` });
    pick.dataset.fcId = String(it.id);
    if (!PROTEGIDO(it)) picks.push({ it, pick });
    const reopen = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Reabrir");
    reopen.addEventListener("click", () => setItem(it.id, { status: "pendente" }).catch((e) => say(im, e.message, true)));
    const open = it.status === "pendente";
    return h("li", { class: `fc-item ${open ? "" : "fc-done"}` },
      h("div", { class: "small" },
        h("strong", {}, `Cena ${it.cena + 1} · `),
        h("span", { class: `fc-risk fc-${it.risco}` }, `risco ${RISCO[it.risco]}`), ` · ${TIPO[it.tipo] || it.tipo}`,
        PROTEGIDO(it) ? h("span", { class: "muted" }, " · nunca em lote") : "",
        h("span", { class: open ? "text-bad" : "text-ok" }, ` · ${STATUS[it.status]}`)),
      h("blockquote", { class: "fc-quote" }, `“${it.trecho}”`, it.achado ? "" : h("span", { class: "small muted" }, " (trecho aproximado)")),
      h("div", { class: "small muted" }, `${it.motivo} Onde conferir: ${it.onde_conferir}.`),
      it.fonte_url ? h("div", { class: "small" }, "Fonte: ", h("a", { class: "link-gold", href: it.fonte_url, target: "_blank", rel: "noopener noreferrer" }, it.fonte_url)) : "",
      it.frase_nova ? h("div", { class: "small" }, "Nova frase: ", h("em", {}, it.frase_nova)) : "",
      open ? h("div", { class: "nf-filters" }, url, attach, rewrite, remove, opiniaoOk(it) ? asOpinion : "",
        PROTEGIDO(it) ? h("span", { class: "small muted" }, " fonte própria (não vale a mesma fonte em lote)") : h("label", { class: "small" }, pick, " marcar para a mesma fonte")) : h("div", { class: "nf-filters" }, reopen),
      im);
  });

  const lote = (fc?.items || []).filter((x) => x.status === "pendente" && loteOk(x));
  const loteBtn = lote.length && h("button", { class: "btn-ghost", type: "button" }, `Aprovar em lote os ${lote.length} de risco baixo`);
  loteBtn && loteBtn.addEventListener("click", () =>
    save(pr.fact_checks.items.map((x) => (x.status === "pendente" && loteOk(x) ? { ...x, status: "lote", resolvido_em: new Date().toISOString() } : x))).catch((e) => say(m, e.message, true)));
  const pend = (fc?.items || []).filter((x) => x.status === "pendente").length;

  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Checador de Fatos ", who("ai"), " ", who("you"), " ", who("code")),
      h("span", { class: "small muted" }, fc ? `${fc.items.length} afirmações · ${pend} pendentes` : "")),
    requiredSwitch(env),
    h("p", { class: "small muted" }, "A IA marca o que precisa de fonte e diz onde conferir; ela não confirma fatos. Você anexa a fonte, reescreve ou remove. Números, datas e pessoas reais têm risco mínimo médio e nunca entram no lote."),
    stale ? h("div", { class: "pd-gate small text-bad" }, "O roteiro mudou depois do Checador: rode de novo para o Selo aceitar.") : "",
    h("div", { class: "ai-actions" }, run, loteBtn || ""), m,
    rows.length ? detalhes(`Lista de afirmações (${fc.items.length}, ${pend} pendentes)`, groupByChapter(pr, fc.items, rows, picks, save)) : "");
}

/** Selo + "Pronto para postar". */
export async function stageSelo(env) {
  const { pr } = env;
  const seal = env.seal || await loadSeal(pr);
  const m = msgBox();
  if (seal.erro) return h("section", { class: "card bd-section pd-stage" }, h("p", { class: "text-bad small" }, `Selo: ${seal.erro}`));
  const par = pr.originality_seal?.parecer;
  const parBtn = h("button", { class: "btn-ghost", type: "button" }, par ? "Parecer de novo (IA ~US$ 0,02)" : "Parecer da IA (~US$ 0,02)");
  parBtn.addEventListener("click", async () => {
    parBtn.disabled = true; say(m, "Lendo o selo…");
    try {
      const res = await callAIPayload("selo_parecer", { production_id: pr.id }, { force: !!par });
      await patch(pr, { originality_seal: { nota: seal.nota, aprovado: seal.aprovado, itens: seal.itens, parecer: res.output.parecer,
        sinteticas_realistas: res.output.sinteticas_realistas, at: new Date().toISOString() } });
      env.reload();
    } catch (e) { say(m, e.message, true); parBtn.disabled = false; }
  });

  // conteúdo sintético: marcado por padrão quando há cenas de IA realistas (parecer da IA; sem parecer, pelo estilo da Bíblia)
  let realistic = pr.originality_seal?.sinteticas_realistas;
  if (realistic == null && seal.cenas_ia > 0 && pr.visual_bible_id) {
    const { data: b } = await supabase.from("visual_bibles").select("style").eq("id", pr.visual_bible_id).maybeSingle();
    realistic = !/ilustra|gravura|cartoon|2d|desenho|aquarela|pintura|anima|low.?poly|estilizad|xilogravura|quadrinho/i.test(JSON.stringify(b?.style || {}));
  }
  const pub = pr.publish || {};
  const synthDefault = seal.cenas_ia > 0 && !!realistic;
  const synth = h("input", { type: "checkbox" });
  synth.checked = pub.sintetico_marcar ?? synthDefault;
  synth.addEventListener("change", () => patch(pr, { publish: { ...pub, sintetico_marcar: synth.checked } }).catch((e) => say(m, e.message, true)));

  const zip = h("button", { class: "btn-gold", type: "button", disabled: !seal.aprovado || !env.online }, "Baixar pacote (.zip)");
  zip.addEventListener("click", async () => {
    zip.disabled = true; say(m, "Juntando vídeo, thumbs, legenda e textos no motor…");
    try {
      await engineDownload(`/producao/${pr.id}/pacote`, `producao-${pr.id}-pacote.zip`, { method: "POST", token: await env.token(), body: { textos: env.packageTexts?.() || {} } });
      say(m, "Pacote baixado.");
    } catch (e) { say(m, e.message, true); }
    zip.disabled = false;
  });

  // Fila de postagem (5B.3): só com o Selo aprovado (o banco confere de novo)
  const { data: inQ } = await supabase.from("post_queue").select("id,status").eq("production_id", pr.id).neq("status", "cancelado").maybeSingle();
  const queueBtn = inQ
    ? h("a", { class: "btn-ghost bd-copy", href: "#/fila-de-postagem" }, `Na fila (${inQ.status}) →`)
    : h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !seal.aprovado }, "Adicionar à fila de postagem");
  if (!inQ) queueBtn.addEventListener("click", async () => {
    queueBtn.disabled = true;
    try { await addToQueue(pr); say(m, "Na fila, com horário sugerido."); env.reload(); }
    catch (e) { say(m, e.message, true); queueBtn.disabled = false; }
  });

  const status = seal.aprovado
    ? h("div", { class: "pd-gate small text-ok" }, `✓ Selo aprovado: nota ${seal.nota} (mínimo ${seal.minimo}).`)
    : h("div", { class: "pd-gate small text-bad" }, h("strong", {}, `Pacote bloqueado · nota ${seal.nota} de ${seal.minimo}. `), seal.resumo || "Corrija os itens marcados.");
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Selo de Originalidade ", who("code"), " ", who("ai")),
      h("span", { class: `pd-seal ${seal.aprovado ? "pd-seal-ok" : "pd-seal-bad"}` }, `${seal.nota}/100`)),
    status,
    (seal.avisos || []).length ? h("div", { class: "pd-gate small text-warn" }, "⚠ ", seal.avisos.join(" · "), " (Checador não obrigatório nesta produção)") : "",
    seal.web_sem_licenca > 0 ? h("div", { class: "pd-gate small text-warn" }, `⚠ ${seal.web_sem_licenca} ${seal.web_sem_licenca === 1 ? "imagem da web" : "imagens da web"} sem licença conferida (não trava o Selo)`) : "",
    // itens que bloqueiam ficam à vista; a lista completa e o parecer vão para "Detalhes"
    ...(seal.itens || []).filter((it) => !it.ok && it.bloqueia).map((it) => h("div", { class: "pd-gate small text-bad" }, `✗ ${it.nome}: ${it.detalhe} · bloqueia`)),
    detalhes("Itens do Selo e parecer da IA",
      h("ul", { class: "ai-list small" }, (seal.itens || []).map((it) => h("li", {},
        h("strong", { class: it.aviso ? "text-warn" : it.ok ? "text-ok" : (it.bloqueia ? "text-bad" : "") }, `${it.aviso ? "⚠" : it.ok ? "✓" : "✗"} ${it.nome} (${it.peso})`), ` — ${it.detalhe}`,
        !it.ok && it.bloqueia ? h("span", { class: "small text-bad" }, " · bloqueia") : ""))),
      par ? h("div", { class: "card" }, h("div", { class: "card-label" }, "Parecer ", who("ai")), h("p", { class: "small" }, par)) : "",
      h("div", { class: "ai-actions" }, parBtn)), m,
    h("div", { class: "card-label" }, "Pronto para postar"),
    h("label", { class: "small" }, synth, " Marcar “conteúdo alterado ou sintético” no YouTube Studio",
      h("span", { class: "muted" }, synthDefault ? " (marcado por padrão: há cenas de IA realistas)" : seal.cenas_ia > 0 ? " (cenas de IA em estilo ilustrado)" : " (sem cenas de IA)")),
    h("div", { class: "ai-actions" }, zip, " ", queueBtn,
      h("span", { class: "small muted" }, seal.aprovado ? " vídeo final, 3 thumbs (16:9 e 9:16), legenda .srt e textos" : " liberado quando o Selo for aprovado")));
}


/** Lista agrupada por capítulo, com "uma fonte para várias" (só afirmações não protegidas do mesmo capítulo; exige o link). */
function groupByChapter(pr, items, rows, picks, save) {
  const groups = new Map();
  items.forEach((it, k) => {
    const cap = chapterOf(pr, it.cena);
    if (!groups.has(cap)) groups.set(cap, []);
    groups.get(cap).push({ it, row: rows[k] });
  });
  return h("div", {}, [...groups.entries()].map(([cap, list]) => {
    const mine = picks.filter((p) => list.some((x) => x.it.id === p.it.id) && p.it.status === "pendente");
    const gm = h("div", { class: "ai-status small" });
    const url = h("input", { class: "nf-search", type: "url", placeholder: "https://… uma fonte para as marcadas deste capítulo", maxlength: 500 });
    const go = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Anexar às marcadas");
    go.addEventListener("click", async () => {
      const v = url.value.trim();
      const ids = mine.filter((p) => p.pick.checked).map((p) => p.it.id);
      if (!/^https:\/\/[^\s]+\.[^\s]+/.test(v)) { say(gm, "cole o link https da fonte (sem link não resolve)", true); return; }
      if (!ids.length) { say(gm, "marque as afirmações deste capítulo que essa fonte confirma", true); return; }
      const now = new Date().toISOString();
      try {
        await save(pr.fact_checks.items.map((x) => (ids.includes(x.id) && !PROTEGIDO(x) && x.status === "pendente"
          ? { ...x, status: "fonte", fonte_url: v, fonte_em_lote: true, resolvido_em: now } : x)));
      } catch (e) { say(gm, e.message, true); }
    });
    return h("div", { class: "fc-chapter" },
      h("div", { class: "card-label" }, cap, h("span", { class: "small muted" }, ` · ${list.filter((x) => x.it.status === "pendente").length} pendentes`)),
      mine.length ? h("div", { class: "nf-filters" }, url, go, gm) : "",
      h("ol", { class: "fc-list" }, list.map((x) => x.row)));
  }));
}
