// B3 — Checagem das imagens geradas por IA (sem custo; nada é regerado aqui: isso é a B4).
// - Só imagens de IA (media.source_type "ia") precisam de checagem; imagem anexada por você não precisa.
// - Estado na própria cena: media.check = "pendente" | "aprovada" | "reprovada", media.check_motivo, media.check_em.
// - Cena que reaproveita a imagem de outra (reuse_of) segue o estado da cena original.
// - O visual não pode ser aprovado com imagem de IA pendente ou reprovada.
import { h, fill } from "../dom.js";

const ROT = { pendente: "⏳ pendente", aprovada: "✓ aprovada", reprovada: "✗ reprovada" };
const FILTRO_KEY = (pid) => `cv.filtroCheck.${pid}`;

const ehIA = (m) => !!m?.path && m.source_type === "ia" && m.kind !== "video";

/** Estado efetivo de uma cena: "pendente" | "aprovada" | "reprovada" | "manual" | "sem" (+ de qual cena vem). */
export function estadoCheck(scenes, s) {
  const base = s.reuse_of != null ? scenes.find((x) => x.idx === Number(s.reuse_of)) : s;
  const m = base?.media;
  const de = s.reuse_of != null ? Number(s.reuse_of) : null;
  if (!m?.path) return { estado: "sem", de };
  if (!ehIA(m)) return { estado: "manual", de };
  return { estado: m.check === "aprovada" || m.check === "reprovada" ? m.check : "pendente", de, motivo: m.check_motivo || null };
}

/** Contagem das imagens de IA (próprias de cada cena) e das cenas que travam a aprovação do visual. */
export function resumoCheck(scenes) {
  const proprias = scenes.filter((s) => s.reuse_of == null && ehIA(s.media));
  const c = { pendente: 0, aprovada: 0, reprovada: 0 };
  proprias.forEach((s) => { c[estadoCheck(scenes, s).estado]++; });
  const travam = scenes.filter((s) => ["pendente", "reprovada"].includes(estadoCheck(scenes, s).estado)).map((s) => s.idx);
  return { ...c, total: proprias.length, travam };
}

const agora = () => new Date().toISOString();

/** Botões da cena: Aprovar / Reprovar (com motivo opcional). Dá para mudar de ideia. */
export function checkBox(env, s, { saveScenes, approved }) {
  const scenes = env.pr.scenes || [];
  const st = estadoCheck(scenes, s);
  if (st.de != null) {
    if (st.estado === "sem" || st.estado === "manual") return "";
    return h("div", { class: `small pd-check pd-check-${st.estado}` }, `Segue a imagem da cena ${st.de + 1}: ${ROT[st.estado]}`);
  }
  if (!ehIA(s.media)) return "";
  const msg = h("span", { class: "small" });
  const salvar = async (check, motivo = null) => {
    try { await saveScenes(env.pr.id, { [s.idx]: { media: { ...s.media, check, check_motivo: motivo, check_em: agora() } } }); env.reload(); }
    catch (e) { msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; }
  };
  const ok = h("button", { class: `btn-ghost bd-copy pd-ok ${st.estado === "aprovada" ? "on" : ""}`, type: "button", disabled: approved, "aria-pressed": String(st.estado === "aprovada") }, "✓ Aprovar");
  const no = h("button", { class: `btn-ghost bd-copy pd-no ${st.estado === "reprovada" ? "on" : ""}`, type: "button", disabled: approved, "aria-pressed": String(st.estado === "reprovada") }, "✗ Reprovar");
  const motivo = h("input", { class: "nf-search", maxlength: 300, placeholder: "motivo (opcional): texto na imagem, pessoa, estilo fora da Bíblia…", value: s.media.check_motivo || "", hidden: st.estado !== "reprovada" });
  const conf = h("button", { class: "btn-ghost bd-copy", type: "button", hidden: true }, "Confirmar reprovação");
  ok.addEventListener("click", () => salvar("aprovada"));
  no.addEventListener("click", () => { motivo.hidden = false; conf.hidden = false; motivo.focus(); });
  conf.addEventListener("click", () => salvar("reprovada", motivo.value.trim() || null));
  motivo.addEventListener("keydown", (e) => { if (e.key === "Enter") salvar("reprovada", motivo.value.trim() || null); });
  return h("div", { class: `pd-check pd-check-${st.estado}` },
    h("span", { class: "small" }, h("strong", {}, "Checagem: "), ROT[st.estado], st.motivo ? ` — ${st.motivo}` : ""),
    h("div", { class: "ai-actions" }, ok, no, motivo, conf, msg));
}

function confirmar(titulo, texto, botao) {
  return new Promise((resolve) => {
    const ok = h("button", { class: "btn-gold", type: "button" }, botao);
    const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const box = h("div", { class: "cost-modal", role: "dialog", "aria-modal": "true", "aria-label": titulo },
      h("div", { class: "card" }, h("div", { class: "card-label" }, titulo), h("p", { class: "small" }, texto), h("div", { class: "ai-actions" }, ok, no)));
    const close = (v) => { box.remove(); resolve(v); };
    ok.addEventListener("click", () => close(true)); no.addEventListener("click", () => close(false));
    document.body.append(box); no.focus();
  });
}

/** Aplica o filtro nas cenas da tela (pelo atributo data-check de cada .pd-scene). */
export function aplicarFiltro(pid) {
  let f = "todas"; try { f = sessionStorage.getItem(FILTRO_KEY(pid)) || "todas"; } catch { /* */ }
  document.querySelectorAll(".pd-scene[data-check]").forEach((el) => {
    el.hidden = f !== "todas" && el.dataset.check !== f.replace(/s$/, "");
  });
  return f;
}

/** Barra no topo da etapa Visual: contador, filtro e "Aprovar todas as pendentes". */
export function checagemBar(env, { saveScenes, approved }) {
  const scenes = env.pr.scenes || [];
  const r = resumoCheck(scenes);
  if (!r.total) return "";
  const sel = h("select", { "aria-label": "Filtrar cenas pela checagem" },
    [["todas", "Todas as cenas"], ["pendentes", `Pendentes (${r.pendente})`], ["reprovadas", `Reprovadas (${r.reprovada})`], ["aprovadas", `Aprovadas (${r.aprovada})`]]
      .map(([v, l]) => h("option", { value: v }, l)));
  try { sel.value = sessionStorage.getItem(FILTRO_KEY(env.pr.id)) || "todas"; } catch { /* */ }
  sel.addEventListener("change", () => { try { sessionStorage.setItem(FILTRO_KEY(env.pr.id), sel.value); } catch { /* */ } aplicarFiltro(env.pr.id); });
  setTimeout(() => aplicarFiltro(env.pr.id), 0);
  const msg = h("span", { class: "small" });
  const pend = scenes.filter((s) => s.reuse_of == null && ehIA(s.media) && estadoCheck(scenes, s).estado === "pendente");
  const todas = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: approved || !pend.length }, `Aprovar todas as pendentes (${pend.length})`);
  todas.addEventListener("click", async () => {
    if (!(await confirmar("Aprovar todas as pendentes", `Marcar como aprovadas ${pend.length} imagens pendentes (cenas ${pend.map((s) => s.idx + 1).join(", ")}). As reprovadas não mudam. Confira as imagens antes.`, "Aprovar as pendentes"))) return;
    try {
      // relê na hora: só as que continuam pendentes
      const fresh = (await (await import("../supabase.js")).supabase.from("productions").select("scenes").eq("id", env.pr.id).single()).data.scenes;
      const updates = {};
      fresh.forEach((s) => { if (s.reuse_of == null && ehIA(s.media) && (s.media.check || "pendente") === "pendente") updates[s.idx] = { media: { ...s.media, check: "aprovada", check_motivo: null, check_em: agora() } }; });
      await saveScenes(env.pr.id, updates); env.reload();
    } catch (e) { msg.className = "small text-bad"; msg.textContent = ` ${e.message}`; }
  });
  return h("div", { class: "pd-gate pd-check-bar" },
    h("strong", {}, `Checagem das imagens de IA: `),
    h("span", { class: "text-warn" }, `${r.pendente} pendentes`), " · ", h("span", { class: "text-bad" }, `${r.reprovada} reprovadas`), " · ",
    h("span", { class: "text-ok" }, `${r.aprovada} aprovadas`), ` de ${r.total} `,
    h("span", { class: "who who-you" }, "Você"),
    h("div", { class: "ai-actions" }, sel, todas, msg),
    r.travam.length ? h("div", { class: "small muted" }, `O visual só pode ser aprovado com todas aprovadas (cenas pendentes ou reprovadas: ${r.travam.map((i) => i + 1).join(", ")}). Reprovar não gera de novo.`) : "");
}
