// Ideias Salvas: cópia salva do vídeo + status + nota.
import { supabase } from "../supabase.js";
import { h, fill, fmtCompact, fmtInt, fmtClock, fmtMultiplier, multTier, timeAgo } from "../dom.js";
import { flagImg } from "../labels.js";
import { cloneChannelBtn, cloneVideoBtn } from "./niche-finder.js";

const STATUSES = [
  ["nova", "Nova"],
  ["em_producao", "Em produção"],
  ["publicada", "Publicada"],
  ["descartada", "Descartada"],
];
const STATUS_LABEL = Object.fromEntries(STATUSES);
const SOURCE_LABEL = {
  outliers: "Vídeo viral", cacar_tema: "Caçar Tema (IA)", dobra_nicho: "Dobra de Nicho (IA)", desmontar: "Desmontar Vídeo (IA)",
};
const STORE_KEY = "cv.savedIdeas.status";

let ideas = [];
let filter = "";
let els = {};

function loadFilter() {
  try { filter = localStorage.getItem(STORE_KEY) || ""; } catch { filter = ""; }
  if (filter && !STATUS_LABEL[filter]) filter = "";
}
function saveFilter() {
  try { localStorage.setItem(STORE_KEY, filter); } catch { /* sem storage */ }
}

async function load() {
  fill(els.grid, h("div", { class: "nf-empty muted" }, "Carregando ideias…"));
  const { data, error } = await supabase.from("saved_ideas").select("*").is("deleted_at", null)
    .order("created_at", { ascending: false }).limit(1000);
  if (error) {
    console.error(error);
    fill(els.grid, h("div", { class: "nf-empty text-bad" }, `Erro ao carregar: ${error.message}`));
    return;
  }
  ideas = data;
  render();
}

function render() {
  const counts = Object.fromEntries(STATUSES.map(([k]) => [k, 0]));
  ideas.forEach((i) => { counts[i.status] = (counts[i.status] || 0) + 1; });

  const pill = (val, label, n) => h("button", {
    class: `pill-btn ${filter === val ? "active" : ""}`, type: "button", "aria-pressed": String(filter === val),
    onclick: () => { filter = val; saveFilter(); render(); },
  }, label, h("span", { class: "pill-count" }, fmtInt(n)));

  fill(els.controls, h("div", { class: "nf-pills" }, h("div", { class: "pill-group" },
    pill("", "Todas", ideas.length),
    STATUSES.map(([k, l]) => pill(k, l, counts[k])))));

  const list = filter ? ideas.filter((i) => i.status === filter) : ideas;
  if (!ideas.length) {
    fill(els.grid, h("div", { class: "nf-empty" },
      h("p", {}, "Nenhuma ideia salva ainda."),
      h("p", { class: "muted small" }, "Em ",
        h("a", { href: "#/videos-virais", class: "link-gold" }, "Vídeos Virais"),
        ", clique em “Salvar ideia” nos vídeos que quiser recriar.")));
    return;
  }
  if (!list.length) {
    fill(els.grid, h("div", { class: "nf-empty muted" }, `Nenhuma ideia com status “${STATUS_LABEL[filter]}”.`));
    return;
  }
  fill(els.grid, list.map(card));
}

async function update(idea, patch, statusEl) {
  statusEl.textContent = "Salvando…";
  statusEl.className = "si-saving muted";
  const { error } = await supabase.from("saved_ideas").update(patch).eq("id", idea.id);
  if (error) {
    console.error(error);
    statusEl.textContent = "Erro ao salvar";
    statusEl.className = "si-saving text-bad";
    return false;
  }
  Object.assign(idea, patch);
  statusEl.textContent = "Salvo ✓";
  statusEl.className = "si-saving text-ok";
  return true;
}

function card(idea) {
  const videoUrl = idea.video_id ? `https://www.youtube.com/watch?v=${encodeURIComponent(idea.video_id)}` : null;
  const saving = h("span", { class: "si-saving muted" });

  const status = h("select", { class: `si-status st-${idea.status}`, "aria-label": "Status da ideia" },
    STATUSES.map(([k, l]) => h("option", { value: k }, l)));
  status.value = idea.status;
  status.addEventListener("change", async () => {
    const prev = idea.status;
    if (!(await update(idea, { status: status.value }, saving))) { status.value = prev; return; }
    status.className = `si-status st-${idea.status}`;
    if (filter && filter !== idea.status) render(); // saiu do filtro atual
    else refreshCounts();
  });

  const note = h("textarea", {
    class: "si-note", rows: 3, maxlength: 5000, placeholder: "Notas: ângulo, gancho, título alternativo…",
    "aria-label": "Nota",
  });
  note.value = idea.note || "";
  let timer;
  note.addEventListener("input", () => {
    clearTimeout(timer);
    saving.textContent = "…";
    timer = setTimeout(() => update(idea, { note: note.value || null }, saving), 800);
  });

  // remoção em 2 cliques (sem diálogo do navegador)
  const remove = h("button", { class: "btn-ghost si-remove", type: "button" }, "Mover para a Lixeira");
  let armed = null;
  remove.addEventListener("click", async () => {
    if (!armed) {
      remove.textContent = "Confirmar remoção";
      remove.classList.add("armed");
      armed = setTimeout(() => { armed = null; remove.textContent = "Mover para a Lixeira"; remove.classList.remove("armed"); }, 4000);
      return;
    }
    clearTimeout(armed);
    remove.disabled = true;
    // vai para a Lixeira (reversível); o banco recusa se a ideia estiver em uso por uma produção
    const { data: lx, error } = await supabase.rpc("item_lixeira", { p_tipo: "ideia", p_ids: [idea.id], p_lixeira: true });
    const recusa = lx?.recusados?.[0]?.motivo;
    if (error || recusa) { console.error(error || recusa); remove.disabled = false; remove.textContent = recusa ? `Não dá: ${recusa}` : "Erro — tentar de novo"; return; }
    ideas = ideas.filter((i) => i.id !== idea.id);
    render();
  });

  const thumb = h(videoUrl ? "a" : "div", {
    class: "vv-thumb", href: videoUrl, target: videoUrl ? "_blank" : null, rel: videoUrl ? "noopener noreferrer" : null,
  },
  idea.thumbnail_url && h("img", { src: idea.thumbnail_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
  idea.multiplier != null && h("span", { class: `vv-mult ${multTier(Number(idea.multiplier))}` }, fmtMultiplier(Number(idea.multiplier))),
  idea.duration_s != null && h("span", { class: "vv-dur" }, fmtClock(idea.duration_s)));

  const fromVideo = idea.video_id || idea.thumbnail_url;
  return h("article", { class: "vv-card si-card" },
    fromVideo && thumb,
    h("div", { class: "vv-body" },
      h("span", { class: "pill si-source" }, SOURCE_LABEL[idea.source] || idea.source),
      videoUrl
        ? h("a", { class: "vv-title", href: videoUrl, target: "_blank", rel: "noopener noreferrer" }, idea.title)
        : h("div", { class: "vv-title" }, idea.title),
      idea.channel_title && h("div", { class: "vv-channel" },
        h("span", { class: "vv-channel-name" }, idea.channel_title), " ", flagImg(idea.lang, "vv-flag")),
      idea.view_count != null && h("div", { class: "vv-views" },
        h("strong", {}, `${fmtCompact(idea.view_count)} views`),
        idea.channel_median_views != null && h("span", { class: "muted" }, ` · canal costumava ${fmtCompact(idea.channel_median_views)}`)),
      h("div", { class: "vv-meta muted" },
        `Salva ${timeAgo(idea.created_at)}`, fromVideo ? " · números do dia em que foi salva" : ""),
      h("div", { class: "si-row" }, status, saving),
      note,
      h("div", { class: "vv-actions" },
        idea.channel_id && h("a", { class: "btn-ghost vv-channel-btn", href: `#/niche-finder?canal=${encodeURIComponent(idea.channel_id)}` }, "Ver canal"),
        idea.video_id && cloneVideoBtn(idea.video_id, "btn-ghost vv-channel-btn"),
        idea.channel_id && cloneChannelBtn(idea.channel_id),
        remove)));
}

/** Atualiza só os números das pílulas (sem re-renderizar os cards e perder o foco das notas). */
function refreshCounts() {
  const counts = Object.fromEntries(STATUSES.map(([k]) => [k, 0]));
  ideas.forEach((i) => { counts[i.status] += 1; });
  els.controls.querySelectorAll(".pill-btn").forEach((btn, idx) => {
    const n = idx === 0 ? ideas.length : counts[STATUSES[idx - 1][0]];
    btn.querySelector(".pill-count").textContent = fmtInt(n);
  });
}

export function renderSavedIdeas(main) {
  loadFilter();
  els = {
    intro: h("div", { class: "nf-summary muted" }, "Vídeos que você guardou para recriar. Os números são de quando a ideia foi salva."),
    controls: h("div", { class: "nf-controls" }),
    grid: h("div", { class: "nf-grid vv-grid" }),
  };
  fill(main, els.intro, els.controls, els.grid);
  load();
}
