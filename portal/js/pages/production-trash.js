// Excluir produções: seleção (uma, várias ou "Selecionar tudo" do que está visível), Lixeira, Restaurar e
// "Excluir definitivamente".
// - Excluir = mover para a Lixeira (productions.deleted_at), reversível. Na Lixeira nada gera nem gasta (servidor,
//   motor e coletor recusam).
// - Excluir definitivamente: só na Lixeira e só com EXCLUIR digitado. Ordem: production_purge (banco) → se der certo,
//   apaga a pasta <usuário>/<produção>/ do Storage. Se a limpeza falhar, fica anotada e dá para tentar de novo.
// - Recusa com o motivo: geração em andamento (jobs/video_jobs das últimas 2 h, ou imagem sendo gerada neste navegador)
//   e, na exclusão definitiva, vídeo postado em acompanhamento. O custo (ai_usage) nunca é apagado.
import { supabase } from "../supabase.js";
import { h, fill, timeAgo } from "../dom.js";

const LIMPEZA_KEY = "cv.limpezaPendente";   // pastas do Storage que faltou apagar: [{uid, pid, titulo}]
const GERANDO_KEY = (pid) => `cv.gerando.${pid}`;

/** Trava do portal enquanto uma imagem é gerada (vale para todas as abas deste navegador; expira em 10 min). */
export function marcarGerando(pid, on) {
  try { on ? localStorage.setItem(GERANDO_KEY(pid), String(Date.now())) : localStorage.removeItem(GERANDO_KEY(pid)); } catch { /* */ }
}
function gerandoAqui(pid) {
  try { const t = Number(localStorage.getItem(GERANDO_KEY(pid))); return t && Date.now() - t < 10 * 60 * 1000; } catch { return false; }
}
const lerLimpeza = () => { try { return JSON.parse(localStorage.getItem(LIMPEZA_KEY) || "[]"); } catch { return []; } };
const gravarLimpeza = (v) => { try { localStorage.setItem(LIMPEZA_KEY, JSON.stringify(v)); } catch { /* */ } };

/** Lista todos os arquivos da pasta <uid>/<pid>/ (com subpastas). */
async function arquivosDa(uid, pid) {
  const out = [];
  const walk = async (prefix) => {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await supabase.storage.from("producoes").list(prefix, { limit: 1000, offset });
      if (error) throw error;
      for (const f of data || []) {
        if (f.id == null) await walk(`${prefix}/${f.name}`);   // pasta
        else out.push(`${prefix}/${f.name}`);
      }
      if (!data || data.length < 1000) break;
    }
  };
  await walk(`${uid}/${pid}`);
  return out;
}
async function limparPasta(uid, pid) {
  const files = await arquivosDa(uid, pid);
  for (let i = 0; i < files.length; i += 100) {
    const { error } = await supabase.storage.from("producoes").remove(files.slice(i, i + 100));
    if (error) throw error;
  }
  return files.length;
}

/** Motivo para não mexer agora (ou null). */
async function motivoAndamento(p) {
  if (gerandoAqui(p.id)) return "há imagem sendo gerada nesta produção (aguarde terminar)";
  const { data, error } = await supabase.rpc("production_purge_preview", { p_id: p.id });
  if (error) return error.message;
  if (data?.em_andamento > 0) return "há geração em andamento (montagem, narração ou vídeo)";
  return null;
}

export function modal({ titulo, itens, aviso, botao, digitar }) {
  return new Promise((resolve) => {
    const ok = h("button", { class: "btn-gold btn-danger", type: "button", disabled: !!digitar }, botao);
    const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const campo = digitar ? h("input", { class: "nf-search", placeholder: `digite ${digitar}`, "aria-label": `Digite ${digitar} para liberar` }) : null;
    campo?.addEventListener("input", () => { ok.disabled = campo.value.trim() !== digitar; });
    const box = h("div", { class: "cost-modal", role: "dialog", "aria-modal": "true", "aria-label": titulo },
      h("div", { class: "card" },
        h("div", { class: "card-label" }, titulo),
        h("ul", { class: "ai-list small" }, itens.map((t) => h("li", {}, t))),
        h("p", { class: "small text-warn" }, aviso),
        campo ? h("p", { class: "small" }, `Para liberar o botão, digite `, h("strong", {}, digitar), ":", h("br"), campo) : "",
        h("div", { class: "ai-actions" }, ok, no)));
    const close = (v) => { box.remove(); resolve(v); };
    ok.addEventListener("click", () => close(true));
    no.addEventListener("click", () => close(false));
    box.addEventListener("keydown", (e) => { if (e.key === "Escape") close(false); });
    document.body.append(box);
    (campo || no).focus();
  });
}

/**
 * Bloco da lista de produções com seleção. `lixeira` = mostra a Lixeira (Restaurar / Excluir definitivamente).
 * `item(p)` desenha o cartão de uma produção (o mesmo da lista normal).
 */
export function listaComSelecao({ prods, lixeira, uid, item, reload }) {
  const sel = new Set();
  const filtro = h("input", { class: "nf-search", type: "search", placeholder: "Filtrar pelo título", "aria-label": "Filtrar produções" });
  const todos = h("input", { type: "checkbox", "aria-label": "Selecionar tudo o que está visível" });
  const contador = h("span", { class: "small" });
  const msg = h("div", { class: "ai-status small" });
  const say = (t, bad = false) => { msg.className = `ai-status small ${bad ? "text-bad" : "muted"}`; msg.textContent = t; };
  const lista = h("div", { class: "bd-list" });
  const acoes = h("span", { class: "ai-actions" });
  const visiveis = () => prods.filter((p) => !filtro.value.trim() || (p.title || "").toLowerCase().includes(filtro.value.trim().toLowerCase()));

  const btnExcluir = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Excluir selecionadas");
  const btnRestaurar = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Restaurar selecionadas");
  const btnPurge = h("button", { class: "btn-ghost bd-copy text-bad", type: "button" }, "Excluir definitivamente");

  const atualizar = () => {
    const vis = visiveis();
    [...sel].forEach((id) => { if (!prods.some((p) => p.id === id)) sel.delete(id); });
    todos.checked = vis.length > 0 && vis.every((p) => sel.has(p.id));
    contador.textContent = sel.size ? `${sel.size} selecionada${sel.size > 1 ? "s" : ""}` : "";
    fill(acoes, sel.size ? (lixeira ? [btnRestaurar, btnPurge] : [btnExcluir]) : "");
    fill(lista, vis.length ? vis.map((p) => {
      const cb = h("input", { type: "checkbox", "aria-label": `Selecionar ${p.title}` });
      cb.checked = sel.has(p.id);
      cb.addEventListener("change", () => { cb.checked ? sel.add(p.id) : sel.delete(p.id); atualizar(); });
      return h("div", { class: "pd-sel-row" }, h("label", { class: "pd-sel-cb" }, cb), item(p));
    }) : h("div", { class: "nf-empty muted" }, lixeira ? "A Lixeira está vazia." : "Nenhuma produção com esse filtro."));
  };
  filtro.addEventListener("input", atualizar);
  todos.addEventListener("change", () => { visiveis().forEach((p) => (todos.checked ? sel.add(p.id) : sel.delete(p.id))); atualizar(); });

  const escolhidas = () => prods.filter((p) => sel.has(p.id));

  btnExcluir.addEventListener("click", async () => {
    const ps = escolhidas();
    for (const p of ps) { const mot = await motivoAndamento(p); if (mot) { say(`“${p.title}”: ${mot}. Nada foi excluído.`, true); return; } }
    const ok = await modal({ titulo: `Excluir ${ps.length} produç${ps.length > 1 ? "ões" : "ão"}`, itens: ps.map((p) => p.title),
      aviso: "Vão para a Lixeira: somem da lista e não geram nem gastam nada. Lá você pode restaurar ou excluir definitivamente (isso apaga roteiro, cenas, imagens e áudios dessas produções).",
      botao: "Excluir", digitar: ps.length >= 2 ? "EXCLUIR" : null });
    if (!ok) return;
    const { error } = await supabase.from("productions").update({ deleted_at: new Date().toISOString() }).in("id", ps.map((p) => p.id)).is("deleted_at", null);
    if (error) { say(error.message, true); return; }
    reload();
  });

  btnRestaurar.addEventListener("click", async () => {
    const ps = escolhidas();
    const { error } = await supabase.from("productions").update({ deleted_at: null }).in("id", ps.map((p) => p.id));
    if (error) { say(error.message, true); return; }
    reload();
  });

  btnPurge.addEventListener("click", async () => {
    const ps = escolhidas();
    const linhas = [];
    for (const p of ps) {
      if (gerandoAqui(p.id)) { say(`“${p.title}”: há imagem sendo gerada (aguarde). Nada foi excluído.`, true); return; }
      const { data: pv, error } = await supabase.rpc("production_purge_preview", { p_id: p.id });
      if (error) { say(error.message, true); return; }
      if (pv.em_andamento > 0) { say(`“${p.title}”: há geração em andamento. Nada foi excluído.`, true); return; }
      if (pv.postado) { say(`“${p.title}”: tem vídeo postado com resultados no Mural; remova do acompanhamento antes. Nada foi excluído.`, true); return; }
      const a = pv.apaga || {};
      const partes = Object.entries(a).filter(([, n]) => n > 0).map(([t, n]) => `${t}: ${n}`).join(", ");
      linhas.push(`${p.title} — apaga ${partes}, e a pasta de arquivos (imagens, áudios, vídeos); mantém ${pv.mantem?.ai_usage ?? 0} registros de custo`);
    }
    const ok = await modal({ titulo: `Excluir definitivamente ${ps.length} produç${ps.length > 1 ? "ões" : "ão"}`, itens: linhas,
      aviso: "Esta ação apaga roteiro, cenas, imagens e áudios dessas produções e não pode ser desfeita. O histórico de custos continua na Carteira.",
      botao: "Excluir definitivamente", digitar: "EXCLUIR" });
    if (!ok) return;
    const falhas = [];
    for (const p of ps) {
      // 1) banco primeiro; 2) só se der certo, a pasta do Storage
      const { error } = await supabase.rpc("production_purge", { p_id: p.id });
      if (error) { falhas.push(`“${p.title}”: ${error.message} (nada foi apagado)`); continue; }
      try { await limparPasta(uid, p.id); }
      catch (e) {
        gravarLimpeza([...lerLimpeza().filter((x) => x.pid !== p.id), { uid, pid: p.id, titulo: p.title }]);
        falhas.push(`“${p.title}”: excluída, mas os arquivos não foram apagados (${e.message}); use “Tentar limpar de novo”.`);
      }
    }
    if (falhas.length) { say(falhas.join(" · "), true); setTimeout(reload, 4000); } else reload();
  });

  // limpeza do Storage que ficou pendente
  const pend = lerLimpeza().filter((x) => x.uid === uid);
  const limpezaBox = pend.length ? (() => {
    const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, `Tentar limpar de novo (${pend.length})`);
    b.addEventListener("click", async () => {
      b.disabled = true;
      const resto = [];
      for (const x of pend) { try { await limparPasta(uid, x.pid); } catch { resto.push(x); } }
      gravarLimpeza([...lerLimpeza().filter((x) => x.uid !== uid), ...resto]);
      say(resto.length ? `Ainda faltam ${resto.length} pastas.` : "Arquivos apagados ✓", !!resto.length);
      b.disabled = false; if (!resto.length) b.remove();
    });
    return h("div", { class: "pd-gate small text-warn" }, `⚠ Arquivos de ${pend.length} produç${pend.length > 1 ? "ões excluídas" : "ão excluída"} ainda no Storage: ${pend.map((x) => x.titulo).join(", ")} `, b);
  })() : "";

  atualizar();
  return h("div", {},
    limpezaBox,
    h("div", { class: "nf-filters" }, h("label", { class: "small" }, todos, " Selecionar tudo"), filtro, contador, acoes),
    msg, lista);
}

/** Aviso no topo de uma produção que está na Lixeira (ela não gera nem gasta). */
export function avisoLixeira(pr, reload) {
  const b = h("button", { class: "btn-gold btn-primary", type: "button" }, "Restaurar");
  const m = h("span", { class: "small" });
  b.addEventListener("click", async () => {
    const { error } = await supabase.from("productions").update({ deleted_at: null }).eq("id", pr.id);
    if (error) { m.className = "small text-bad"; m.textContent = error.message; } else reload();
  });
  return h("div", { class: "card pd-gate text-warn" },
    h("strong", {}, "Esta produção está na Lixeira"), ` (desde ${timeAgo(pr.deleted_at, { withHours: true })}). Nada aqui gera nem gasta até você restaurar. `,
    h("a", { href: "#/producao?lixeira=1", class: "link-gold" }, "Abrir a Lixeira"), " ", b, m);
}
