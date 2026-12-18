// Fase 5B.2: Biblioteca de Conhecimento. O livro e o texto ficam só no motor local; aqui só aparecem metadados, partes
// com estimativa de custo e os princípios (palavras próprias) para você aprovar antes de entrarem nos especialistas.
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, detalhes } from "../dom.js";
import { engineRequest, engineOnline } from "../engine.js";
import { confirmCost, walletCheck } from "./wallet.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const token = async () => (await supabase.auth.getSession()).data.session?.access_token;
const engine = async (path, opts = {}) => engineRequest(path, { ...opts, token: await token() });
const TEMA = { gancho: "Gancho", retencao: "Retenção", roteiro: "Roteiro", titulo: "Título", thumbnail: "Thumbnail", seo: "SEO",
  nicho: "Nicho", monetizacao: "Monetização", consistencia: "Consistência do canal" };
const TIPO = { principio: "princípio", tatica: "tática", checklist: "checklist" };

let pollTimer = null;
let pollUntil = 0;   // depois de pedir uma extração, verifica por um tempo mesmo antes de o motor mudar a situação

export async function renderLibrary(main) {
  clearTimeout(pollTimer);
  const reload = () => renderLibrary(main);
  const [{ data: books }, { data: princ }] = await Promise.all([
    supabase.from("knowledge_books").select("*").order("created_at", { ascending: false }),
    supabase.from("knowledge_principles").select("*").order("created_at", { ascending: true }),
  ]);

  // ---------- envio ----------
  const um = msgBox();
  const file = h("input", { type: "file", accept: ".pdf,.epub,.txt" });
  const title = h("input", { class: "nf-search", placeholder: "Título (opcional)", maxlength: 300 });
  const send = h("button", { class: "btn-gold btn-primary", type: "button" }, "Enviar ao motor (sem custo)");
  send.addEventListener("click", async () => {
    const f = file.files?.[0];
    if (!f) { say(um, "escolha um arquivo PDF, EPUB ou TXT", true); return; }
    if (!engineOnline()) { say(um, "motor desconectado: o livro só é lido no seu PC", true); return; }
    send.disabled = true; say(um, "Lendo o arquivo no motor…");
    try {
      const b = await engine(`/biblioteca/livro?filename=${encodeURIComponent(f.name)}&title=${encodeURIComponent(title.value.trim())}`, { method: "POST", raw: f });
      say(um, b.ja_existia ? "Este arquivo já estava na biblioteca." : `Pronto: ${b.pages} páginas${b.pages_estimated ? " (estimadas)" : ""}.`);
      reload();
    } catch (e) { say(um, e.message, true); send.disabled = false; }
  });

  // ---------- livros e partes ----------
  const bookCards = (books || []).map((b) => {
    const bm = msgBox();
    const on = h("input", { type: "checkbox" }); on.checked = b.enabled;
    on.addEventListener("change", async () => {
      const { error } = await supabase.from("knowledge_books").update({ enabled: on.checked }).eq("id", b.id);
      if (error) say(bm, error.message, true); else reload();
    });
    const de = h("input", { class: "nf-search", type: "number", min: 1, max: b.pages, value: 1, style: "width:6em" });
    const ate = h("input", { class: "nf-search", type: "number", min: 1, max: b.pages, value: Math.min(b.pages, 100), style: "width:6em" });
    const addPart = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Criar parte (estimar custo)");
    addPart.addEventListener("click", async () => {
      try { await engine(`/biblioteca/${b.id}/parte`, { method: "POST", body: { de: Number(de.value), ate: Number(ate.value) } }); reload(); }
      catch (e) { say(bm, e.message, true); }
    });
    const rows = (b.parts || []).map((p) => {
      const pm = msgBox();
      const running = String(p.status || "").startsWith("extraindo");
      const go = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: running || p.status === "pronto" }, `Extrair (IA ~${fmtUsd(p.est_usd)})`);
      const start = async () => { await engine(`/biblioteca/${b.id}/parte/${p.n}/extrair`, { method: "POST" }); pollUntil = Date.now() + 60_000; reload(); };
      go.addEventListener("click", async () => {
        go.disabled = true;
        try {
          const chk = await walletCheck("texto", p.est_usd);
          if (!chk.ok) {
            // passa do teto do mês: nunca roda sozinho; oferece liberar SÓ esta parte (o teto geral não muda)
            const lib = h("button", { class: "btn-gold", type: "button" }, `Liberar só esta parte (até ${fmtUsd(p.est_usd * 1.5)})`);
            const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
            fill(pm, h("span", { class: "text-bad" }, `Passa do teto do mês (${chk.reason}). `), lib, " ", no);
            no.addEventListener("click", () => { fill(pm); go.disabled = false; });
            lib.addEventListener("click", async () => {
              const parts = b.parts.map((x) => (x.n === p.n ? { ...x, liberado_usd: p.est_usd, liberado_em: new Date().toISOString() } : x));
              const { error } = await supabase.from("knowledge_books").update({ parts }).eq("id", b.id);
              if (error) { say(pm, error.message, true); return; }
              try { await start(); } catch (e) { say(pm, e.message, true); }
            });
            return;
          }
          await confirmCost({ label: `IA · Biblioteca: ${b.title}, ${p.rotulo} (${p.blocos} ${p.blocos === 1 ? "chamada" : "chamadas"})`, category: "texto", estimateUsd: p.est_usd, always: true });
          await start();
        } catch (e) { say(pm, e.message, true); go.disabled = false; }
      });
      return h("tr", {},
        h("td", {}, p.rotulo), h("td", {}, String(p.blocos)), h("td", {}, fmtUsd(p.est_usd)),
        h("td", {}, p.custo_usd ? fmtUsd(p.custo_usd) : "—"),
        h("td", { class: p.status === "pronto" ? "text-ok" : String(p.status).startsWith("bloq") || String(p.status).startsWith("erro") ? "text-bad" : "" },
          p.status, p.principios != null ? ` · ${p.principios} princípios${p.repetidos ? `, ${p.repetidos} repetidos descartados` : ""}` : "",
          p.refeitos || p.descartados ? h("span", { class: "small text-warn" }, ` · trava contra cópia: ${p.refeitos || 0} refeitos, ${p.descartados || 0} descartados`) : "",
          p.liberado_usd ? h("span", { class: "small muted" }, ` · liberada até ${fmtUsd(p.liberado_usd * 1.5)}`) : ""),
        h("td", {}, go, pm));
    });
    return h("div", { class: "card" },
      h("div", { class: "bd-section-head" }, h("strong", {}, b.title),
        h("span", { class: "small muted" }, `${b.file_kind.toUpperCase()} · ${b.pages} páginas${b.pages_estimated ? " (estimadas por palavras)" : ""} · gasto ${fmtUsd(Number(b.cost_usd))}`)),
      h("label", { class: "small" }, on, " Livro ligado (etiqueta interna: desligado, nenhum princípio dele entra nos especialistas)"),
      h("table", { class: "lib-table small" },
        h("thead", {}, h("tr", {}, ["Parte", "Blocos", "Estimativa", "Custo real", "Situação", ""].map((x) => h("th", {}, x)))),
        h("tbody", {}, rows)),
      h("div", { class: "nf-filters small" }, "Parte personalizada: páginas ", de, " a ", ate, addPart),
      bm);
  });

  // ---------- aprovação de princípios ----------
  const bookName = Object.fromEntries((books || []).map((b) => [b.id, b]));
  const pend = (princ || []).filter((x) => x.status === "pendente");
  const setStatus = async (ids, status) => {
    const { error } = await supabase.from("knowledge_principles").update({ status, reviewed_at: new Date().toISOString() }).in("id", ids);
    if (error) throw new Error(error.message);
    reload();
  };
  const byTheme = Object.keys(TEMA).map((t) => {
    const list = (princ || []).filter((x) => x.theme === t && x.status !== "rejeitado");
    if (!list.length) return null;
    const pendT = list.filter((x) => x.status === "pendente");
    const tm = msgBox();
    const all = pendT.length && h("button", { class: "btn-ghost bd-copy", type: "button" }, `Aprovar os ${pendT.length} pendentes deste tema`);
    all && all.addEventListener("click", () => setStatus(pendT.map((x) => x.id), "aprovado").catch((e) => say(tm, e.message, true)));
    return h("div", { class: "card" },
      h("div", { class: "bd-section-head" }, h("strong", {}, TEMA[t]), h("span", { class: "small muted" }, `${list.filter((x) => x.status === "aprovado").length} aprovados · ${pendT.length} pendentes`), all || ""),
      ...(() => { const item = (x) => {
        const ok = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Aprovar");
        const no = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Rejeitar");
        ok.addEventListener("click", () => setStatus([x.id], "aprovado").catch((e) => say(tm, e.message, true)));
        no.addEventListener("click", () => setStatus([x.id], "rejeitado").catch((e) => say(tm, e.message, true)));
        const book = bookName[x.book_id];
        return h("li", { class: `small ${x.status === "aprovado" ? "lib-ok" : ""}` },
          h("span", { class: "muted" }, `[${TIPO[x.kind] || x.kind}] `), x.text,
          h("div", { class: "small muted" }, `livro: ${book?.title ?? "?"}${book && !book.enabled ? " (desligado)" : ""} · parte ${x.part} · ${x.status}`),
          x.status === "pendente" ? h("div", { class: "ai-actions" }, ok, no) : "");
      };
      // pendentes à vista; aprovados em "Detalhes"
      const aprov = list.filter((x) => x.status === "aprovado");
      return [pendT.length ? h("ul", { class: "lib-list" }, pendT.map(item)) : "",
        aprov.length ? detalhes(`Aprovados (${aprov.length})`, h("ul", { class: "lib-list" }, aprov.map(item))) : ""]; })(), tm);
  }).filter(Boolean);

  // andamento: enquanto alguma parte estiver extraindo, confere a cada 4 s (sem recarregar a página)
  const running = (books || []).some((b) => (b.parts || []).some((p) => String(p.status || "").startsWith("extraindo")));
  if (running || Date.now() < pollUntil) {
    pollTimer = setTimeout(() => { if (location.hash.startsWith("#/biblioteca") && main.isConnected) reload(); }, 4000);
  }

  fill(main,
    h("section", { class: "card bd-section" },
      h("h2", { class: "ai-group-title" }, "Biblioteca de Conhecimento ", who("code"), " ", who("ai"), " ", who("you")),
      h("p", { class: "small muted" }, "O arquivo e o texto ficam só no motor do seu PC (engine/workspace/biblioteca/), nunca no Git nem no Supabase. A IA extrai, uma vez, princípios com palavras próprias, sem citações (uma trava por código compara cada princípio com o trecho de origem e refaz ou descarta o que ficar parecido demais); eles só entram nos especialistas depois da sua aprovação e se o livro estiver ligado. Peso nas decisões: métricas reais > políticas do YouTube > biblioteca."),
      h("div", { class: "nf-filters" }, file, title, send), um),
    h("section", { class: "card bd-section" }, h("h2", { class: "ai-group-title" }, "Livros e partes"),
      h("p", { class: "small muted" }, "Partes de até 400 páginas, enviadas em blocos de ~40 páginas (1 chamada de IA por bloco). A estimativa aparece antes; se passar do teto do mês, a parte não roda sem você liberar só ela."),
      bookCards.length ? bookCards : h("p", { class: "small muted" }, "Nenhum livro ainda.")),
    h("section", { class: "card bd-section" }, h("h2", { class: "ai-group-title" }, "Princípios para aprovar ", who("you")),
      h("p", { class: "small muted" }, `${pend.length} pendentes. Só os aprovados de livros ligados vão para o Painel de Especialistas (no máximo 15 por especialista, sem citar a fonte).`),
      byTheme.length ? byTheme : h("p", { class: "small muted" }, "Nenhum princípio extraído ainda.")));
}
