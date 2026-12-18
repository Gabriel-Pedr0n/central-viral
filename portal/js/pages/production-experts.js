// Fase 5B.1: Painel de Especialistas. A IA analisa (6 papéis, critérios fixos); o código guarda, mostra a diferença
// e aplica a correção que VOCÊ escolher (cena, título, thumb, descrição, tags, capítulo), mantendo o Checador em dia.
import { supabase } from "../supabase.js";
import { h, fmtUsd, detalhes } from "../dom.js";
import { callAIPayload } from "../ai.js";
import { confirmCost } from "./wallet.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const EST = 0.05;  // estimativa por especialista (roteiro longo inteiro na entrada)
export const EXPERTS = [
  ["monetizacao", "Monetização (YPP)"], ["retencao", "Gancho e retenção"], ["roteirista", "Roteirista"],
  ["titulo_thumb", "Título e thumbnail"], ["seo", "SEO e descoberta"], ["canal_nicho", "Canal e nicho"],
];
const ALVO = { cena: "cena", titulo: "título", thumb_texto: "texto da thumb", resumo_descricao: "resumo da descrição", tags: "tags",
  hashtags: "hashtags", comentario_fixado: "comentário fixado", titulo_capitulo: "título do capítulo", geral: "conselho geral" };
const clean = (t) => String(t || "").replace(/[{}[\]<>]+/g, "").replace(/\s{2,}/g, " ").trim();
const words = (t) => String(t || "").trim().split(/\s+/).filter(Boolean).length;

async function fingerprint(pr) {
  const p = pr.publish || {};
  const txt = JSON.stringify([pr.script?.narracao, p.longo?.titulos, p.longo?.resumo, p.longo?.tags, (p.thumb_concepts || []).map((t) => t.texto),
    (pr.script?.estrutura?.capitulos || []).map((c) => c.titulo)]);
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(txt));
  return [...new Uint8Array(buf)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Mantém o Checador em dia quando uma cena muda: resolvidas continuam resolvidas; pendentes são reconferidas. */
function syncChecks(pr, scenes, narracao, idx) {
  const fc = pr.fact_checks;
  if (!fc) return undefined;
  const items = fc.items.map((it) => (it.cena === idx && it.status === "pendente"
    ? { ...it, achado: scenes[idx].frase.includes(it.trecho), nota: scenes[idx].frase.includes(it.trecho) ? it.nota : "a frase mudou (especialista): confira de novo" }
    : it));
  return { ...fc, base: narracao, items };
}

/** Aplica uma correção por código. Devolve {data (update de productions), antes, depois} ou lança erro em português. */
function applyFix(pr, c) {
  const novo = clean(c.texto_novo);
  const p = pr.publish || {};
  const longo = p.longo || {};
  if (!novo && c.alvo !== "geral") throw new Error("a correção veio sem texto novo");
  switch (c.alvo) {
    case "cena": {
      const s = pr.scenes[c.indice];
      if (!s) throw new Error("cena inválida");
      if (clean(c.texto_atual) && clean(s.frase) !== clean(c.texto_atual)) throw new Error(`a cena ${c.indice + 1} mudou desde a análise: rode o especialista de novo`);
      const scenes = pr.scenes.map((x, i) => (i === c.indice ? { ...x, frase: novo } : x));
      const narracao = scenes.map((x) => (x.frase || "").trim()).join(" ");
      const data = { scenes, script: { ...pr.script, narracao } };
      const fc = syncChecks(pr, scenes, narracao, c.indice);
      if (fc) data.fact_checks = fc;
      return { data, antes: s.frase, depois: novo };
    }
    case "titulo": {
      if (novo.length > 100) throw new Error(`título com ${novo.length} caracteres (máximo 100)`);
      const t = [...(longo.titulos || [])]; const i = Math.max(0, Math.min(2, c.indice)); const antes = t[i] || ""; t[i] = novo;
      return { data: { publish: { ...p, longo: { ...longo, titulos: t } } }, antes, depois: novo };
    }
    case "thumb_texto": {
      if (words(novo) > 4) throw new Error(`texto da thumb com ${words(novo)} palavras (máximo 4)`);
      const tc = [...(p.thumb_concepts || [])]; const i = Math.max(0, Math.min(tc.length - 1, c.indice));
      if (!tc[i]) throw new Error("thumb inválida");
      const antes = tc[i].texto; tc[i] = { ...tc[i], texto: novo.toUpperCase() };
      return { data: { publish: { ...p, thumb_concepts: tc } }, antes, depois: novo.toUpperCase() };
    }
    case "resumo_descricao":
      return { data: { publish: { ...p, longo: { ...longo, resumo: novo } } }, antes: longo.resumo || "", depois: novo };
    case "comentario_fixado":
      return { data: { publish: { ...p, longo: { ...longo, comentario_fixado: novo } } }, antes: longo.comentario_fixado || "", depois: novo };
    case "tags": case "hashtags": {
      const list = novo.split(",").map((x) => x.trim()).filter(Boolean);
      const key = c.alvo;
      return { data: { publish: { ...p, longo: { ...longo, [key]: list } } }, antes: (longo[key] || []).join(", "), depois: list.join(", ") };
    }
    case "titulo_capitulo": {
      const caps = [...(pr.script?.estrutura?.capitulos || [])]; const cap = caps[c.indice];
      if (!cap) throw new Error("capítulo inválido");
      caps[c.indice] = { ...cap, titulo: novo };
      const scenes = pr.scenes.map((x, i) => (i >= cap.primeira_cena && i <= cap.ultima_cena ? { ...x, capitulo: novo } : x));
      return { data: { scenes, script: { ...pr.script, estrutura: { ...pr.script.estrutura, capitulos: caps } } }, antes: cap.titulo, depois: novo };
    }
    default: throw new Error("conselho geral: não há texto para trocar");
  }
}

export async function stageEspecialistas(env) {
  const { pr } = env;
  const m = msgBox();
  const { data: rows } = await supabase.from("expert_reviews").select("*").eq("production_id", pr.id).order("created_at", { ascending: false });
  const latest = Object.fromEntries(EXPERTS.map(([k]) => [k, (rows || []).find((r) => r.expert === k)]));
  const fp = await fingerprint(pr);

  const runOne = async (key, { skipConfirm = false } = {}) => {
    const res = await callAIPayload("especialista", { production_id: pr.id, expert: key });
    if (res.status !== "ok") throw new Error("a IA recusou a análise");
    const { error } = await supabase.from("expert_reviews").insert({
      production_id: pr.id, expert: key, prompt_version: String(res.output?._v ?? "1"),
      result: { ...res.output, _base: fp }, cost_usd: res.cost_usd ?? 0, from_cache: !!res.from_cache,
    });
    if (error) throw new Error(error.message);
    return res.cost_usd ?? 0;
  };

  const full = h("button", { class: "btn-gold", type: "button" }, `Revisão completa: 6 especialistas (IA ~${fmtUsd(EST * 6)})`);
  full.addEventListener("click", async () => {
    full.disabled = true;
    try {
      await confirmCost({ label: "IA · Revisão completa (6 especialistas)", category: "texto", estimateUsd: EST * 6, always: true });
      let total = 0;
      for (const [k, nome] of EXPERTS) { say(m, `Analisando: ${nome}…`); total += await runOne(k); }
      say(m, `Pronto. Custo real: ${fmtUsd(total)}.`);
      env.reload();
    } catch (e) { say(m, e.message, true); full.disabled = false; }
  });

  const cards = EXPERTS.map(([key, nome]) => {
    const r = latest[key];
    const cm = msgBox();
    const run = h("button", { class: "btn-ghost bd-copy", type: "button" }, r ? `Rodar de novo (IA ~${fmtUsd(EST)})` : `Rodar (IA ~${fmtUsd(EST)})`);
    run.addEventListener("click", async () => {
      run.disabled = true;
      try {
        await confirmCost({ label: `IA · Especialista: ${nome}`, category: "texto", estimateUsd: EST, always: true });
        say(cm, "Analisando…"); const c = await runOne(key); say(cm, `Custo real: ${fmtUsd(c)}.`); env.reload();
      } catch (e) { say(cm, e.message, true); run.disabled = false; }
    });
    if (!r) return h("div", { class: "card ex-card" }, h("div", { class: "bd-section-head" }, h("strong", {}, nome), h("span", { class: "small muted" }, "sem análise")), run, cm);
    const out = r.result;
    const stale = out._base !== fp;
    const applied = r.applied || [];
    const fixes = (out.correcoes || []).map((c, i) => {
      const done = applied.find((a) => a.correcao === i);
      const fm = msgBox();
      const btn = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: c.alvo === "geral" || !!done }, done ? "Aplicada ✓" : "Aplicar");
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const { data, antes, depois } = applyFix(pr, c);
          const { data: ok, error } = await supabase.from("productions").update(data).eq("id", pr.id).select("id");
          if (error || !ok?.length) throw new Error(error?.message || "não gravou");
          const entry = { correcao: i, alvo: c.alvo, indice: c.indice, antes, depois, em: new Date().toISOString() };
          await supabase.from("expert_reviews").update({ applied: [...applied, entry] }).eq("id", r.id);
          env.reload();
        } catch (e) { say(fm, e.message, true); btn.disabled = false; }
      });
      return h("li", { class: "small" },
        h("strong", {}, `${ALVO[c.alvo] || c.alvo}${c.alvo === "cena" ? ` ${c.indice + 1}` : c.alvo === "titulo" || c.alvo === "thumb_texto" ? ` ${c.indice + 1}` : ""}: `), c.motivo,
        c.alvo !== "geral" ? h("div", { class: "ex-diff" },
          h("div", { class: "ex-old" }, "− ", done ? done.antes : c.texto_atual || "(vazio)"),
          h("div", { class: "ex-new" }, "+ ", done ? done.depois : c.texto_novo)) : "",
        h("div", { class: "ai-actions" }, btn, fm));
    });
    return h("div", { class: "card ex-card" },
      h("div", { class: "bd-section-head" }, h("strong", {}, nome, " ", who("ai")),
        h("span", { class: `pd-seal ${out.nota >= 70 ? "pd-seal-ok" : "pd-seal-bad"}` }, `${out.nota}/100`)),
      stale ? h("div", { class: "small text-bad" }, "O roteiro ou o pacote mudou desde esta análise.") : "",
      h("p", { class: "small" }, out.resumo),
      out.pontos_fortes?.length ? h("div", { class: "small text-ok" }, "Fortes: ", out.pontos_fortes.join(" · ")) : "",
      h("ul", { class: "ai-list small" }, (out.problemas || []).map((p) => h("li", {}, h("strong", { class: p.gravidade === "alta" ? "text-bad" : "" }, `[${p.gravidade}] `), p.problema, h("span", { class: "muted" }, ` — critério: ${p.criterio}`)))),
      h("div", { class: "card-label" }, "Correções ", who("you"), " ", who("code")),
      h("ol", { class: "ai-list" }, fixes),
      h("div", { class: "small muted" }, `Custo: ${fmtUsd(Number(r.cost_usd))}${r.from_cache ? " (cache)" : ""} · ${new Date(r.created_at).toLocaleString("pt-BR")}`),
      run, cm);
  });

  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Painel de Especialistas ", who("ai"), " ", who("you"), " ", who("code")),
      h("span", { class: "small muted" }, "notas da IA pelos critérios de cada papel; nenhum número de desempenho é inventado")),
    h("div", { class: "ai-actions" }, full), m,
    detalhes(`Pareceres dos especialistas (${cards.length})`, h("div", { class: "ex-grid" }, cards)));
}
