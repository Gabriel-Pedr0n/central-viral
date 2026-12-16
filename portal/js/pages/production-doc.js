// Modo Documental com Fontes: pesquisa (fontes → fatos → pessoas), checagens do roteiro,
// crédito/licença por cena e montagem da descrição com fontes, créditos e aviso.
// O texto integral das matérias nunca passa por aqui nem vai para o banco: só o motor o lê, em memória.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { confirmCost } from "./wallet.js";

export const DEFAULT_DISCLAIMER = "Conteúdo baseado em reportagens públicas; pessoas citadas são tratadas como suspeitas/acusadas até decisão final.";
const ROLES = { vitima: "vítima", suspeito: "suspeito", acusado: "acusado", condenado: "condenado", autoridade: "autoridade", testemunha: "testemunha", outro: "outro" };
const KINDS = { fato: "fato", alegacao: "alegação", citacao: "citação" };
const SRC_ST = {
  pendente: ["Pendente", "muted"], lido: ["Lido ✓", "text-ok"], colado: ["Texto colado ✓", "text-ok"],
  paywall: ["Paywall (não lido)", "pd-warn"], bloqueado_robots: ["Bloqueado pelo robots.txt", "pd-warn"], erro: ["Erro", "text-bad"],
};
export const UPLOAD_LICENSES = ["Própria (eu criei)", "CC0 / domínio público", "CC BY", "CC BY-SA", "Tenho permissão do autor", "Outra (descrever na fonte)"];
const BLOCKED = /\b(nc|nd)\b|non[\s-]*commercial|no[\s-]*deriv|fair\s*use|all rights reserved|todos os direitos/i;

const msg = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
// Grava e confirma: com RLS, um update bloqueado não dá erro, só altera 0 linhas. Por isso pedimos as linhas de volta.
const upd = async (table, id, data) => {
  const { data: rows, error } = await supabase.from(table).update(data).eq("id", id).select("id");
  if (error) throw new Error(`não gravou: ${error.message}`);
  if (!rows?.length) throw new Error("não gravou: nenhuma linha alterada (sessão expirada ou sem permissão). Recarregue a página e entre de novo.");
};
// Executa a gravação; se falhar, mostra o erro e desfaz o que o usuário mudou na tela.
const guard = async (box, fn, undo) => {
  try { await fn(); return true; } catch (e) { undo?.(); say(box, e.message, true); box.scrollIntoView?.({ block: "nearest" }); return false; }
};

// pessoa que exige confirmação: suspeito ou acusado (sem condenação)
export const needsConfirm = (p) => p.role === "suspeito" || p.role === "acusado";

export async function loadDoc(pid) {
  const [{ data: sources }, { data: facts }, { data: people }] = await Promise.all([
    supabase.from("production_sources").select("*").eq("production_id", pid).order("id"),
    supabase.from("production_facts").select("*").eq("production_id", pid).order("position").order("id"),
    supabase.from("production_people").select("*").eq("production_id", pid).order("id"),
  ]);
  return { sources: sources || [], facts: facts || [], people: people || [] };
}

// ======================= repetidos (sem IA) =======================
// Dois fatos são "repetidos" quando dividem uma âncora (número, data/ano ou nome próprio raro)
// e têm texto parecido. Nomes que aparecem em mais de 25% dos fatos não contam como âncora.
const STOP = new Set("para pela pelo como mais entre sobre depois antes quando onde cada esse essa este esta isso que com sem uma uns umas dos das nos nas aos foi era ser sua seu suas seus tinha ter havia segundo".split(" "));
const MONTHS = new Set("janeiro fevereiro marco abril maio junho julho agosto setembro outubro novembro dezembro".split(" "));
const norm = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
function factFeatures(fact) {
  const nums = (fact.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => Number(n.replace(",", ".")));
  // nomes próprios: palavras com inicial maiúscula fora do começo de frase
  const names = new Set();
  fact.split(/(?<=[.!?])\s+/).forEach((sent) => sent.split(/\s+/).slice(1).forEach((w) => {
    const c = w.replace(/[^\p{L}-]/gu, "");
    if (c.length >= 3 && /^\p{Lu}/u.test(c) && !MONTHS.has(norm(c))) names.add(norm(c));
  }));
  const months = new Set(norm(fact).split(/\W+/).filter((w) => MONTHS.has(w)));
  const words = new Set(norm(fact).split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !STOP.has(w)));
  return { nums, names, months, words };
}
const nearNum = (a, b) => a === b || (a >= 10 && b >= 10 && Math.abs(a - b) / Math.max(a, b) <= 0.1);
export function findDuplicates(facts, { people = [], nameShare = 0.25, minOverlap = 0.35 } = {}) {
  const feats = facts.map((f) => ({ f, ...factFeatures(f.fact) }));
  // um nome visto no meio de qualquer frase também conta quando abre outra frase ("Nancy Anderson foi…")
  const known = new Set(feats.flatMap((x) => [...x.names]));
  feats.forEach((x) => { x.words.forEach((w) => { if (known.has(w)) x.names.add(w); }); });
  const count = new Map();
  feats.forEach((x) => x.names.forEach((n) => count.set(n, (count.get(n) || 0) + 1)));
  const common = new Set([...count].filter(([, c]) => c / Math.max(facts.length, 1) > nameShare).map(([n]) => n));
  // pessoas da tabela: conta fatos que citam QUALQUER parte do nome; se passar de 25%, o nome inteiro sai das âncoras
  people.forEach((p) => {
    const parts = norm(p.name).split(/[^a-z]+/).filter((w) => w.length >= 3);
    const hits = feats.filter((x) => parts.some((w) => x.names.has(w) || x.words.has(w))).length;
    if (parts.length && hits / Math.max(facts.length, 1) > nameShare) parts.forEach((w) => common.add(w));
  });
  feats.forEach((x) => { common.forEach((n) => x.words.delete(n)); x.rare = new Set([...x.names].filter((n) => !common.has(n))); });
  const pairs = [];
  for (let i = 0; i < feats.length; i++) for (let j = i + 1; j < feats.length; j++) {
    const a = feats[i], b = feats[j];
    const why = [];
    const numPair = a.nums.flatMap((n) => b.nums.filter((m) => nearNum(n, m)).map((m) => n === m ? `${n}` : `${n}/${m}`));
    if (numPair.length) why.push(`mesmo número: ${[...new Set(numPair)].join(", ")}`);
    const nm = [...a.rare].filter((n) => b.rare.has(n));
    if (nm.length) why.push(`mesmo nome: ${nm.join(", ")}`);
    if (!why.length) continue;
    const inter = [...a.words].filter((w) => b.words.has(w)).length;
    const overlap = inter / Math.max(1, Math.min(a.words.size, b.words.size));
    if (overlap >= minOverlap) pairs.push({ a: a.f.id, b: b.f.id, why: `${why.join(" · ")} · ${Math.round(overlap * 100)}% de palavras em comum` });
  }
  const dupIds = new Set(pairs.flatMap((p) => [p.a, p.b]));
  return { pairs, dupIds, common: [...common] };
}

// ======================= 0 · Pesquisa e fontes =======================
export function stagePesquisa(env, doc) {
  const { pr } = env;
  const approved = !!pr.facts_approved_at;
  const m = msg();
  const urls = h("textarea", { class: "si-note", rows: 4, placeholder: "Cole as URLs das matérias, uma por linha (até 8)" });
  urls.value = doc.sources.map((s) => s.url).join("\n");
  const pasteBoxes = {};
  const appendChk = h("input", { type: "checkbox", checked: doc.facts.length > 0 });
  const appendLbl = doc.facts.length > 0 && h("label", { class: "small pd-doc-toggle" }, appendChk, " Acrescentar só as fontes novas, sem apagar a tabela revisada");
  const run = h("button", { class: "btn-gold", type: "button", disabled: !env.online }, doc.sources.length ? "Ler de novo e extrair fatos (IA)" : "Ler matérias e extrair fatos (IA)");
  run.addEventListener("click", async () => {
    const list = [...new Set(urls.value.split(/\s+/).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u)))];
    if (!list.length) { say(m, "Cole ao menos uma URL que comece com http(s)://", true); return; }
    const append = appendChk.checked;
    const known = new Map(doc.sources.map((s) => [s.url, s.status]));
    const send = append ? list.filter((u) => !["lido", "colado"].includes(known.get(u)) || pasteBoxes[u]?.value.trim()) : list;
    if (!send.length) { say(m, "Nenhuma fonte nova para ler.", true); return; }
    // o limite de 8 vale para o que vai ser lido agora, não para a lista inteira
    if (send.length > 8) { say(m, `São ${send.length} fontes para ler; o limite é 8 por vez.`, true); return; }
    const pasted = Object.fromEntries(Object.entries(pasteBoxes).map(([u, t]) => [u, t.value.trim()]).filter(([, t]) => t.split(/\s+/).length >= 50));
    run.disabled = true; say(m, "Lendo as matérias (respeitando robots.txt e paywall) e extraindo fatos… até 2 minutos.");
    try {
      await confirmCost({ label: `Extrair fatos de ${send.length} matéria(s)`, category: "texto", estimateUsd: Math.min(0.40, 0.04 * send.length) });
      const r = await env.engine(`/documental/${pr.id}/fontes`, { method: "POST", body: { urls: send, pasted, append } });
      if (r.cost_usd) await upd("productions", pr.id, { ai_cost_usd: Number(pr.ai_cost_usd) + Number(r.cost_usd) });
      sessionStorage.setItem(`doc-contra-${pr.id}`, JSON.stringify(r.contradicoes || []));
      env.reload();
    } catch (e) { say(m, e.message, true); run.disabled = false; }
  });

  const srcName = (id) => { const s = doc.sources.find((x) => x.id === id); return s ? (s.outlet || new URL(s.url).hostname) : "?"; };
  const sourceList = doc.sources.length && h("div", { class: "pd-doc-sources" }, doc.sources.map((s) => {
    const [lbl, cls] = SRC_ST[s.status] || [s.status, "muted"];
    const closed = ["paywall", "bloqueado_robots", "erro"].includes(s.status);
    let paste = null;
    if (closed && !approved) {
      const ta = h("textarea", { class: "si-note", rows: 3, maxlength: 40000, placeholder: "Opcional: cole aqui trechos que VOCÊ leu (ex.: com a sua assinatura). Não é salvo; só os fatos com a fonte." });
      pasteBoxes[s.url] = ta;
      paste = h("details", { class: "ai-why" }, h("summary", {}, "Colar o texto à mão"), ta);
    }
    return h("div", { class: "pd-doc-src" },
      h("div", { class: "small" }, h("strong", {}, s.outlet || new URL(s.url).hostname), s.title ? ` — ${s.title}` : "",
        s.published_at ? ` (${s.published_at})` : "", " · ", h("span", { class: cls }, lbl), s.word_count ? h("span", { class: "muted" }, ` · ${s.word_count} palavras lidas (texto não salvo)`) : ""),
      h("a", { class: "small link-gold", href: s.url, target: "_blank", rel: "noopener noreferrer" }, s.url.slice(0, 90)),
      s.status_detail && h("div", { class: "small muted" }, s.status_detail), paste);
  }));

  let contra = [];
  try { contra = JSON.parse(sessionStorage.getItem(`doc-contra-${pr.id}`) || "[]"); } catch { /* vazio */ }

  // ---- tabela de fatos ----
  const dups = findDuplicates(doc.facts, { people: doc.people });
  const pairOf = new Map();
  dups.pairs.forEach((p, i) => { [p.a, p.b].forEach((id) => { if (!pairOf.has(id)) pairOf.set(id, []); pairOf.get(id).push({ n: i + 1, other: id === p.a ? p.b : p.a, why: p.why }); }); });
  const showDups = sessionStorage.getItem(`doc-dups-${pr.id}`) === "1";
  const sel = new Map(); // id -> checkbox de seleção (não grava nada)
  const factRows = doc.facts.map((f) => {
    const pick = h("input", { type: "checkbox", disabled: approved, "aria-label": "Selecionar para ação em massa", class: "pd-pick" });
    sel.set(f.id, pick);
    const chk = h("input", { type: "checkbox", checked: f.approved, disabled: approved, "aria-label": "Aprovar fato", title: "Aprovado" });
    const txt = h("textarea", { class: "si-note pd-fact-txt", rows: 2, maxlength: 600, disabled: approved }); txt.value = f.fact;
    const kind = h("select", { disabled: approved, "aria-label": "Tipo" }, Object.entries(KINDS).map(([k, l]) => h("option", { value: k, selected: k === f.kind }, l)));
    const attr = h("input", { class: "nf-search", maxlength: 200, value: f.attribution || "", placeholder: "atribuição (ex.: segundo a polícia)", disabled: approved });
    const del = !approved && h("button", { class: "btn-ghost bd-copy", type: "button", title: "Remover fato" }, "✕");
    const rowMsg = msg();
    const undo = () => { chk.checked = f.approved; txt.value = f.fact; kind.value = f.kind; attr.value = f.attribution || ""; };
    const save = () => {
      const edited = txt.value.trim() !== f.fact || kind.value !== f.kind || (attr.value.trim() || null) !== (f.attribution || null);
      return guard(rowMsg, () => upd("production_facts", f.id, { fact: txt.value.trim(), kind: kind.value, attribution: attr.value.trim() || null, approved: chk.checked, edited: f.edited || edited }), undo);
    };
    [txt, attr].forEach((el) => el.addEventListener("change", () => save()));
    [kind, chk].forEach((el) => el.addEventListener("change", async () => { if (await save()) env.reload(); }));
    del && del.addEventListener("click", async () => {
      const ok = await guard(rowMsg, async () => {
        const { data: rows, error } = await supabase.from("production_facts").delete().eq("id", f.id).select("id");
        if (error) throw new Error(`não apagou: ${error.message}`);
        if (!rows?.length) throw new Error("não apagou: nenhuma linha alterada (sessão expirada ou sem permissão).");
      });
      if (ok) env.reload();
    });
    const pairs = pairOf.get(f.id) || [];
    const badge = pairs.length > 0 && h("div", { class: `small ${showDups && !f.approved ? "pd-warn" : "muted"}` },
      pairs.map((p) => `Par ${p.n} com #${p.other} (${p.why})`).join(" · "), showDups && !f.approved ? " — escolha qual versão fica" : "");
    return h("div", { class: `pd-fact ${f.approved ? "on" : ""} ${showDups && pairs.length && !f.approved ? "pd-missing" : ""}`, id: `fato-${f.id}` },
      h("div", { class: "pd-fact-id small muted" }, `#${f.id}`, h("br"), pick), chk,
      h("div", { class: "pd-fact-main" }, badge, txt,
        f.quote && h("div", { class: "small" }, `Citação: “${f.quote}”`),
        h("div", { class: "nf-filters" }, kind, attr, h("span", { class: "small muted" }, `Fonte: ${srcName(f.source_id)}${f.manual ? " · manual" : ""}${f.edited ? " · editado" : ""}`)), rowMsg),
      del);
  });

  // ---- aprovação em massa ----
  const bulkMsg = msg();
  const last = sessionStorage.getItem(`doc-bulk-${pr.id}`);
  if (last) { say(bulkMsg, last); sessionStorage.removeItem(`doc-bulk-${pr.id}`); }
  const all = h("input", { type: "checkbox", disabled: approved, "aria-label": "Marcar todos" });
  const btnSel = h("button", { class: "btn-ghost", type: "button", disabled: approved }, "Aprovar marcados (0)");
  const btnAll = h("button", { class: "btn-ghost", type: "button", disabled: approved }, `Aprovar todos (${doc.facts.length})`);
  const btnUniq = h("button", { class: "btn-ghost", type: "button", disabled: approved }, "Aprovar todos exceto repetidos");
  const confirmBox = h("div", { class: "ai-actions" });
  const picked = () => [...sel].filter(([, c]) => c.checked).map(([id]) => id);
  const refreshCount = () => { btnSel.textContent = `Aprovar marcados (${picked().length})`; all.checked = picked().length === sel.size && sel.size > 0; };
  sel.forEach((c) => c.addEventListener("change", refreshCount));
  all.addEventListener("change", () => { sel.forEach((c) => { c.checked = all.checked; }); refreshCount(); });

  // grava approved=true só nos ids pedidos; confere quantas linhas mudaram; relê do banco
  const bulkApprove = async (ids, result) => {
    const ok = await guard(bulkMsg, async () => {
      const { data: rows, error } = await supabase.from("production_facts").update({ approved: true })
        .eq("production_id", pr.id).in("id", ids).select("id");
      if (error) throw new Error(`não gravou: ${error.message}`);
      if ((rows?.length || 0) !== ids.length) throw new Error(`não gravou: ${rows?.length || 0} de ${ids.length} fatos alterados (sessão expirada ou sem permissão). Recarregue a página e entre de novo.`);
    });
    if (!ok) { fill(confirmBox); return; }
    sessionStorage.setItem(`doc-bulk-${pr.id}`, result);
    env.reload();
  };
  const ask = (ids, label, result, onOk) => {
    if (!ids.length) { say(bulkMsg, "Nenhum fato para aprovar.", true); return; }
    const yes = h("button", { class: "btn-gold", type: "button" }, `Confirmar: aprovar ${ids.length} fato(s)`);
    const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    yes.addEventListener("click", () => { yes.disabled = no.disabled = true; onOk?.(); bulkApprove(ids, result); });
    no.addEventListener("click", () => fill(confirmBox));
    fill(confirmBox, h("span", { class: "small" }, label), yes, no);
  };
  btnSel.addEventListener("click", () => { const ids = picked(); ask(ids, `Aprovar ${ids.length} fato(s) marcado(s)?`, `${ids.length} aprovados (marcados).`); });
  btnAll.addEventListener("click", () => { const ids = doc.facts.map((f) => f.id); ask(ids, `Aprovar todos os ${ids.length} fatos?`, `${ids.length} aprovados.`); });
  btnUniq.addEventListener("click", () => {
    const ids = doc.facts.filter((f) => !dups.dupIds.has(f.id)).map((f) => f.id);
    const rep = doc.facts.length - ids.length;
    ask(ids, `Aprovar ${ids.length} fatos únicos e deixar ${rep} repetidos (${dups.pairs.length} pares) para você escolher?`,
      `${ids.length} aprovados, ${rep} repetidos para revisar (${dups.pairs.length} pares destacados).`,
      () => sessionStorage.setItem(`doc-dups-${pr.id}`, "1"));
  });
  const bulkBar = !approved && doc.facts.length > 0 && h("div", { class: "pd-bulk" },
    h("label", { class: "small pd-doc-toggle" }, all, " Marcar todos"), btnSel, btnAll, btnUniq,
    h("span", { class: "small muted" }, `${dups.pairs.length} par(es) parecidos detectados`), confirmBox, bulkMsg);

  // fato manual
  const addTxt = h("input", { class: "nf-search", maxlength: 600, placeholder: "Adicionar fato à mão (precisa de uma fonte)" });
  const addSrc = h("select", { "aria-label": "Fonte do fato" }, doc.sources.map((s) => h("option", { value: s.id }, s.outlet || new URL(s.url).hostname)));
  const addBtn = h("button", { class: "btn-ghost", type: "button" }, "Adicionar");
  addBtn.addEventListener("click", async () => {
    if (addTxt.value.trim().length < 5 || !addSrc.value) return;
    const { error } = await supabase.from("production_facts").insert({ user_id: env.uid, production_id: pr.id, source_id: Number(addSrc.value),
      fact: addTxt.value.trim(), manual: true, approved: true, position: doc.facts.length + 1 });
    if (error) { say(m, error.message, true); return; }
    env.reload();
  });

  // ---- pessoas ----
  const pending = doc.people.filter((p) => needsConfirm(p) && !p.confirmed);
  const peopleRows = doc.people.map((p) => {
    const role = h("select", { disabled: approved, "aria-label": "Papel" }, Object.entries(ROLES).map(([k, l]) => h("option", { value: k, selected: k === p.role }, l)));
    const alive = h("select", { disabled: approved, "aria-label": "Viva?" },
      [["sim", "viva", true], ["nao", "falecida", false], ["?", "não se sabe", null]].map(([v, l, b]) => h("option", { value: v, selected: p.alive === b }, l)));
    const conf = h("input", { type: "checkbox", checked: p.confirmed, disabled: approved });
    const rowMsg = msg();
    const undo = () => { role.value = p.role; alive.value = p.alive === true ? "sim" : p.alive === false ? "nao" : "?"; conf.checked = p.confirmed; };
    const save = async () => {
      const ok = await guard(rowMsg, () => upd("production_people", p.id, { role: role.value, alive: alive.value === "sim" ? true : alive.value === "nao" ? false : null, confirmed: conf.checked }), undo);
      if (ok) env.reload();
    };
    [role, alive, conf].forEach((el) => el.addEventListener("change", save));
    const must = needsConfirm(p);
    return h("div", { class: `pd-person ${must && !p.confirmed ? "pd-missing" : ""}` },
      h("strong", { class: "small" }, p.name), role, alive,
      h("span", { class: "small muted" }, p.legal_status || ""),
      must ? h("label", { class: "small" }, conf, " Confirmo: será tratado como suspeito/acusado, sem afirmar culpa")
        : h("span", { class: "small muted" }, "sem confirmação necessária"), rowMsg);
  });

  const nApproved = doc.facts.filter((f) => f.approved).length;
  const approve = h("button", { class: "btn-gold", type: "button", disabled: approved || !nApproved || pending.length > 0 },
    approved ? "Tabela aprovada ✓" : `Aprovar tabela (${nApproved} fatos)`);
  approve.addEventListener("click", async () => {
    approve.disabled = true;
    if (await guard(m, () => upd("productions", pr.id, { facts_approved_at: new Date().toISOString() }))) env.reload();
    else approve.disabled = false;
  });
  const reopen = approved && h("button", { class: "btn-ghost bd-copy", type: "button" }, "Reabrir para editar");
  reopen && reopen.addEventListener("click", async () => {
    if (await guard(m, () => upd("productions", pr.id, { facts_approved_at: null }))) env.reload();
  });

  const status = approved ? "pronto" : doc.facts.length ? "revisar" : "pendente";
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "0 · Pesquisa e fontes"),
      h("span", { class: `pd-st pd-${status}` }, { pronto: "Pronto", revisar: "Revisar", pendente: "Pendente" }[status])),
    h("p", { class: "small muted" }, "O motor lê só o texto das matérias para pesquisa, respeitando robots.txt e paywall. O texto integral nunca é salvo nem republicado: ficam só os fatos curtos com a fonte. ~US$ 0,02–0,05 por matéria."),
    !approved && [urls, h("div", { class: "ai-actions" }, run, appendLbl)], m,
    sourceList,
    contra.length > 0 && h("div", { class: "pd-gate" }, h("strong", { class: "small" }, "Contradições entre fontes: "), h("ul", { class: "ai-list small" }, contra.map((c) => h("li", {}, c)))),
    doc.facts.length > 0 && [
      h("div", { class: "card-label" }, `Tabela Fato → Fonte (${nApproved} de ${doc.facts.length} aprovados) — o roteiro só usa os aprovados`),
      bulkBar, factRows,
      !approved && doc.sources.length > 0 && h("div", { class: "nf-filters" }, addTxt, addSrc, addBtn),
    ],
    doc.people.length > 0 && [
      h("div", { class: "card-label" }, "Pessoas citadas"),
      pending.length > 0 && h("div", { class: "small text-bad" }, `Confirme ${pending.length} suspeito(s)/acusado(s) para liberar o roteiro.`),
      peopleRows,
    ],
    doc.facts.length > 0 && h("div", { class: "ai-actions" }, approve, reopen),
    h("p", { class: "small muted" }, "Não sou advogado: estas regras reduzem o risco, mas não substituem revisão jurídica em casos com pessoas vivas."));
}

// ======================= checagens do roteiro documental =======================
const ACCUSE = /\b(assassin[oa]s?|criminos[oa]s?|culpad[oa]s?|matou|assassinou|estuprou|roubou|monstro)\b/i;
export function scriptChecks(pr, doc) {
  const out = [];
  const scenes = pr.scenes || [];
  const ids = new Set(doc.facts.filter((f) => f.approved).map((f) => f.id));
  scenes.forEach((s) => {
    const used = (s.fatos_usados || []).filter((i) => ids.has(i));
    if (!used.length && s.idx > 0 && s.idx < scenes.length - 1) out.push(`Cena ${s.idx + 1}: nenhum fato da tabela citado — confira se não há afirmação sem fonte.`);
    if ((s.fatos_usados || []).some((i) => !ids.has(i))) out.push(`Cena ${s.idx + 1}: cita fato que não está aprovado.`);
  });
  const text = `${pr.script?.gancho_escolhido || ""} ${pr.script?.narracao || ""}`;
  doc.people.filter(needsConfirm).forEach((p) => {
    const first = p.name.split(/\s+/)[0];
    text.split(/(?<=[.!?])\s+/).forEach((sent) => {
      if (sent.includes(first) && ACCUSE.test(sent) && !/suspeit|acusad|segundo|investigad|denunciad/i.test(sent)) {
        out.push(`Possível acusação sem “suspeito/acusado/segundo…”: “${sent.slice(0, 140)}”`);
      }
    });
  });
  // trechos longos iguais a citações (> 25 palavras seguidas não deveriam existir)
  doc.facts.filter((f) => f.quote && f.quote.split(/\s+/).length > 25 && text.includes(f.quote)).forEach((f) => out.push(`Citação longa demais (fato #${f.id}).`));
  return out;
}

// ======================= crédito e licença por cena =======================
export function sceneCreditOk(s) {
  const m = s.media;
  if (!m?.path) return false;
  if (m.source_type === "ia") return true;
  if (m.provider && m.provider !== "upload") return !!m.license && !BLOCKED.test(m.license);
  return !!(m.author && m.source && m.license && !BLOCKED.test(m.license));
}

export function creditEditor(env, s, approved) {
  const m = s.media;
  if (!m?.path) return null;
  if (m.provider && m.provider !== "upload") {
    return h("div", { class: "small pd-credit" }, "Crédito: ", m.credit || "—", " · licença ", h("strong", {}, m.license || "?"),
      m.page_url && [" · ", h("a", { class: "link-gold", href: m.page_url, target: "_blank", rel: "noopener noreferrer" }, "origem")]);
  }
  const box = h("div", { class: "pd-credit" });
  const author = h("input", { class: "nf-search", maxlength: 200, placeholder: "Autor", value: m.author || "", disabled: approved });
  const source = h("input", { class: "nf-search", maxlength: 500, placeholder: "Fonte (URL ou descrição)", value: m.source || "", disabled: approved });
  const lic = h("select", { disabled: approved, "aria-label": "Licença" }, h("option", { value: "" }, "Licença…"),
    UPLOAD_LICENSES.map((l) => h("option", { value: l, selected: m.license === l }, l)));
  const ia = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: approved }, m.source_type === "ia" ? "✓ Ilustração gerada por IA" : "Marcar: ilustração gerada por IA (Gemini)");
  const save = async (media) => {
    const { data: fresh } = await supabase.from("productions").select("scenes").eq("id", env.pr.id).single();
    const scenes = fresh.scenes.map((x) => x.idx === s.idx ? { ...x, media: { ...x.media, ...media } } : x);
    await supabase.from("productions").update({ scenes, credits: buildCredits(scenes) }).eq("id", env.pr.id);
    env.reload();
  };
  const saveFields = () => {
    const a = author.value.trim(), so = source.value.trim(), l = lic.value;
    save({ author: a || null, source: so || null, license: l || "upload próprio", source_type: "upload",
      credit: a && so && l ? `${a} — ${so} (${l})` : null });
  };
  [author, source].forEach((el) => el.addEventListener("change", saveFields));
  lic.addEventListener("change", saveFields);
  ia.addEventListener("click", () => save(m.source_type === "ia"
    ? { source_type: "upload", credit: null, license: "upload próprio", author: null, source: null }
    : { source_type: "ia", author: "Google Gemini", source: "gerada sob instrução do canal", license: "Ilustração gerada por IA", credit: "Ilustração gerada por IA (Google Gemini)" }));
  fill(box,
    h("div", { class: "small pd-warn" }, "⚠ Imagens de terceiros sem licença podem gerar remoção ou strike por direitos autorais. Informe a fonte e a licença."),
    m.source_type === "ia" ? null : h("div", { class: "nf-filters" }, author, source, lic),
    h("div", { class: "nf-filters" }, ia, sceneCreditOk(s) ? h("span", { class: "small text-ok" }, "✓ crédito completo") : h("span", { class: "small text-bad" }, "crédito incompleto")));
  return box;
}

export function buildCredits(scenes) {
  const seen = new Set(); const out = [];
  for (const s of scenes) {
    const m = s.media || {};
    if (!m.path || !m.credit || seen.has(m.credit)) continue;
    seen.add(m.credit);
    out.push({ provider: m.provider, credit: m.credit, license: m.license, author: m.author, page_url: m.page_url || m.source || null });
  }
  return out;
}

// ======================= descrição final =======================
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
export function chapters(pr) {
  const times = pr.render?.scene_times || [];
  const out = []; let last = null;
  (pr.scenes || []).forEach((s, i) => {
    if (s.capitulo && s.capitulo !== last) { out.push([times[i]?.[0] ?? null, s.capitulo]); last = s.capitulo; }
  });
  if (out.length && out[0][0] !== 0) out[0][0] = 0;
  return out.filter(([t]) => t !== null);
}

export function buildDescription(pr, doc, p) {
  const used = new Set(doc.facts.filter((f) => f.approved).map((f) => f.source_id));
  const srcs = doc.sources.filter((s) => used.has(s.id));
  const chs = chapters(pr);
  const parts = [p.resumo || ""];
  if (chs.length >= 3) parts.push(`Capítulos:\n${chs.map(([t, n]) => `${mmss(t)} ${n}`).join("\n")}`);
  if (p.hashtags?.length) parts.push(p.hashtags.join(" "));
  parts.push(`Fontes e referências:\n${srcs.map((s) => `${s.outlet || new URL(s.url).hostname} — ${s.title || "sem título"} — ${s.url}${s.published_at ? ` (${s.published_at})` : ""}`).join("\n")}`);
  const cr = (pr.scenes || []).map((s) => s.media).filter((m) => m?.credit);
  const uniq = [...new Map(cr.map((m) => [m.credit, m])).values()];
  if (uniq.length) parts.push(`Créditos das imagens:\n${uniq.map((m) => m.source_type === "ia" ? m.credit : `${m.author || "autor desconhecido"} — ${m.page_url || m.source || m.provider} — ${m.license}`).join("\n")}`);
  parts.push(pr.disclaimer || DEFAULT_DISCLAIMER);
  return parts.filter(Boolean).join("\n\n");
}
