// Lixeira dos itens (0040): fichas DNA, ideias, fórmulas, Bíblias, resultados de IA, Fila e desmontes.
// Restaurar = item_lixeira(tipo, ids, false). Excluir definitivamente = prévia (item_purge_preview) + EXCLUIR digitado
// + item_purge, um item por vez; o banco confere dono, Lixeira e travas de novo. Produções têm a Lixeira própria.
import { supabase } from "../supabase.js";
import { h, fill, timeAgo } from "../dom.js";
import { modal } from "./production-trash.js";

const TIPOS = [
  ["ficha", "Fichas DNA", "dna_sheets", "id,title,channel_title,kind,deleted_at", (r) => r.title || r.channel_title || `Ficha #${r.id}`],
  ["ideia", "Ideias", "saved_ideas", "id,title,deleted_at", (r) => r.title],
  ["formula", "Fórmulas", "formulas", "id,name,niche,deleted_at", (r) => r.name + (r.niche ? ` · ${r.niche}` : "")],
  ["biblia", "Bíblias Visuais", "visual_bibles", "id,name,deleted_at", (r) => r.name || `Bíblia #${r.id}`],
  ["resultado", "Resultados de IA", "ai_results", "id,feature,created_at,deleted_at", (r) => `${r.feature} · ${new Date(r.created_at).toLocaleDateString("pt-BR")}`],
  ["fila", "Fila de postagem", "post_queue", "id,title,status_antes_lixeira,deleted_at", (r) => `${r.title || "(sem título)"} · era ${r.status_antes_lixeira || "?"}`],
  ["desmonte", "Desmontes", "breakdowns", "id,title,deleted_at", (r) => r.title || `Desmonte #${r.id}`],
];
const TAB_KEY = "cv.lixeira.tipo";

let els = {};
let tipo = "ideia";

function rotuloPrevia(p) {
  const nomes = {
    dna_sheets: "ficha", saved_ideas: "ideia", formulas: "fórmula", visual_bibles: "Bíblia", ai_results: "resultado",
    post_queue: "entrada da Fila", post_snapshots: "leituras do Mural", breakdowns: "desmonte",
    formulas_derivadas_perdem_a_origem: "fórmulas derivadas perdem a origem (continuam existindo)",
  };
  const itens = Object.entries(p.apaga || {}).filter(([, n]) => n > 0).map(([k, n]) => `${n} × ${nomes[k] || k}`);
  if ((p.arquivos_no_motor || []).length) itens.push(`arquivos no PC (o portal não apaga; ficam em engine/workspace/dna): ${p.arquivos_no_motor.join(", ")}`);
  itens.push("fica: o custo já pago continua na Carteira");
  return itens;
}

async function load() {
  const [t, nome, tabela, cols, label] = TIPOS.find((x) => x[0] === tipo);
  fill(els.list, h("div", { class: "nf-empty muted" }, "Carregando…"));
  const { data, error } = await supabase.from(tabela).select(cols).not("deleted_at", "is", null)
    .order("deleted_at", { ascending: false }).limit(500);
  if (error) { fill(els.list, h("div", { class: "nf-empty text-bad" }, error.message)); return; }
  if (!data.length) { fill(els.list, h("div", { class: "nf-empty muted" }, `Nenhum item em ${nome} na Lixeira.`)); return; }
  fill(els.list, h("div", { class: "lx-list" }, data.map((r) => linha(t, r, label(r)))));
}

function linha(t, r, texto) {
  const msg = h("span", { class: "small" });
  const restaurar = h("button", { class: "btn-gold", type: "button" }, "Restaurar");
  const excluir = h("button", { class: "btn-ghost btn-danger", type: "button" }, "Excluir definitivamente");
  restaurar.addEventListener("click", async () => {
    restaurar.disabled = true;
    const { data, error } = await supabase.rpc("item_lixeira", { p_tipo: t, p_ids: [r.id], p_lixeira: false });
    const recusa = error?.message || data?.recusados?.[0]?.motivo;
    if (recusa) { msg.className = "small text-bad"; msg.textContent = `Não dá: ${recusa}`; restaurar.disabled = false; return; }
    load();
  });
  excluir.addEventListener("click", async () => {
    excluir.disabled = true;
    const { data: p, error } = await supabase.rpc("item_purge_preview", { p_tipo: t, p_id: r.id });
    if (error || p?.bloqueio) {
      msg.className = "small text-bad"; msg.textContent = `Não dá: ${error?.message || p.bloqueio}`; excluir.disabled = false; return;
    }
    const ok = await modal({ titulo: `Excluir definitivamente: ${texto}`, itens: rotuloPrevia(p),
      aviso: "Não dá para desfazer.", botao: "Excluir definitivamente", digitar: "EXCLUIR" });
    if (!ok) { excluir.disabled = false; return; }
    const { error: e2 } = await supabase.rpc("item_purge", { p_tipo: t, p_id: r.id });
    if (e2) { msg.className = "small text-bad"; msg.textContent = `Não excluído: ${e2.message}`; excluir.disabled = false; return; }
    load();
  });
  return h("div", { class: "card lx-row", "data-id": r.id },
    h("div", {}, h("strong", {}, texto), h("div", { class: "small muted" }, `#${r.id} · na Lixeira ${timeAgo(r.deleted_at)}`)),
    h("div", { class: "ai-actions" }, restaurar, excluir, msg));
}

function tabs() {
  fill(els.tabs, h("div", { class: "pill-group", role: "tablist" }, TIPOS.map(([t, nome]) => h("button", {
    class: `pill-btn ${t === tipo ? "active" : ""}`, type: "button", role: "tab", "aria-selected": String(t === tipo),
    onclick: () => { tipo = t; try { localStorage.setItem(TAB_KEY, t); } catch { /* sem storage */ } tabs(); load(); },
  }, nome))));
}

export function renderTrash(main) {
  try { const s = localStorage.getItem(TAB_KEY); if (TIPOS.some((x) => x[0] === s)) tipo = s; } catch { /* sem storage */ }
  els = { tabs: h("div", { class: "nf-pills" }), list: h("div") };
  fill(main,
    h("div", { class: "nf-summary muted" }, "Itens que você mandou para a Lixeira. Restaurar devolve o item; Excluir definitivamente mostra antes o que sai e pede EXCLUIR. Produções têm a Lixeira própria em ",
      h("a", { href: "#/producao?lixeira=1", class: "link-gold" }, "Produção"), "."),
    els.tabs, els.list);
  tabs();
  load();
}
