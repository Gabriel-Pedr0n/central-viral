// Vídeos Virais: outliers = views ÷ mediana do canal (view video_outliers).
import { supabase } from "../supabase.js";
import { h, fill, detalhes, fmtCompact, fmtInt, fmtClock, fmtMultiplier, multTier, timeAgo } from "../dom.js";
import { CATEGORY_LABELS, categoryLabel, categoryOptions, languageOptions, flagImg } from "../labels.js";
import { cloneChannelBtn, cloneVideoBtn, fmtAge } from "./niche-finder.js";

const PAGE_SIZE = 24;
const STORE_KEY = "cv.viralVideos.filters";

const DEFAULTS = {
  format: "all", q: "", lang: "", category: "", published: "", age: "", force: "2", order: "multiplier",
};

const SELECTS = [
  { key: "lang", label: "Idioma", options: () => [["", "Todos"], ...langOpts] },
  { key: "category", label: "Categoria", options: () => [["", "Todas"], ...catOptions] },
  { key: "published", label: "Publicado", options: () => [
    ["", "Qualquer data"], ["7", "Últimos 7 dias"], ["30", "Últimos 30 dias"], ["90", "Últimos 90 dias"]] },
  { key: "age", label: "Criação do canal", options: () => [
    ["", "Todos"], ["0-31", "1 mês ou menos"], ["0-92", "Até 3 meses"], ["0-183", "Até 6 meses"], ["0-366", "Até 1 ano"],
    ["0-1096", "Até 3 anos"], ["0-1827", "Até 5 anos"], ["1827-", "Mais de 5 anos"]] },
  { key: "force", label: "Força", options: () => [
    ["", "Todos"], ["2", "2x+"], ["5", "5x+"], ["10", "10x+"], ["100", "100x+"]] },
  { key: "order", label: "Ordenar", options: () => [
    ["multiplier", "Maior multiplicador"], ["view_count", "Mais views"],
    ["published_at", "Mais recentes"], ["views_per_day", "Mais views/dia"]] },
];

let state = { ...DEFAULTS };
let els = {};
let offset = 0;
let reqSeq = 0;
let catOptions = categoryOptions();
let langOpts = languageOptions();

function loadState() {
  try {
    state = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_KEY) || "{}") };
    if (state.category && !CATEGORY_LABELS[state.category]) state.category = "";
  } catch { state = { ...DEFAULTS }; }
}
function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* sem storage */ }
}

// ---------- consulta ----------
function buildQuery() {
  let q = supabase.from("video_outliers").select("*", { count: "exact" });
  if (state.format !== "all") q = q.eq("format", state.format);
  if (state.lang) q = q.eq("lang", state.lang);
  if (state.category) q = q.eq("yt_category", state.category);
  if (state.published) q = q.gte("published_at", new Date(Date.now() - Number(state.published) * 864e5).toISOString());
  if (state.force) q = q.gte("multiplier", Number(state.force));
  if (state.age) {
    const [min, max] = state.age.split("-");
    if (min) q = q.gte("channel_age_days", Number(min));
    if (max) q = q.lt("channel_age_days", Number(max));
  }
  const term = state.q.trim().replace(/[%*,()\\]/g, " ").trim();
  if (term) q = q.ilike("title", `%${term}%`);
  q = q.order(state.order, { ascending: false, nullsFirst: false }).order("id");
  return q.range(offset, offset + PAGE_SIZE - 1);
}

async function load({ append = false } = {}) {
  const seq = ++reqSeq;
  if (!append) {
    offset = 0;
    fill(els.grid, h("div", { class: "nf-empty muted" }, "Carregando vídeos…"));
  }
  els.more.hidden = true;
  const { data, count, error } = await buildQuery();
  if (seq !== reqSeq) return;
  if (error) {
    console.error(error);
    fill(els.grid, h("div", { class: "nf-empty text-bad" }, `Erro ao carregar: ${error.message}`));
    return;
  }
  const cards = data.map(card);
  if (append) els.grid.append(...cards);
  else if (!cards.length) fill(els.grid, h("div", { class: "nf-empty" },
    h("p", {}, "Nenhum vídeo com esses filtros."),
    h("p", { class: "muted small" }, "Tente baixar a Força ou ampliar o período de publicação.")));
  else fill(els.grid, cards);
  offset += data.length;
  els.count.textContent = `${fmtInt(count ?? 0)} vídeo${count === 1 ? "" : "s"}`;
  els.more.hidden = offset >= (count ?? 0);
}

/** Preenche Categoria e Idioma com o que existe no catálogo. */
async function loadFilterOptions() {
  const { data } = await supabase.from("niche_finder_summary").select("categories,languages").maybeSingle();
  catOptions = categoryOptions(data?.categories || []);
  langOpts = languageOptions(data?.languages || []);
  for (const sel of SELECTS.filter((x) => x.key === "category" || x.key === "lang")) {
    const el = els.selects?.[sel.key];
    if (!el) continue;
    fill(el, sel.options().map(([v, l]) => h("option", { value: v }, l)));
    el.value = state[sel.key];
  }
}

// ---------- card ----------
function saveButton(v) {
  const btn = h("button", { class: "btn-gold vv-save", type: "button" });
  const render = () => {
    btn.textContent = v.is_saved ? "✓ Salva" : "Salvar ideia";
    btn.classList.toggle("saved", !!v.is_saved);
    btn.title = v.is_saved ? "Ver em Ideias Salvas" : "Guardar este vídeo como ideia";
  };
  render();
  btn.addEventListener("click", async () => {
    if (v.is_saved) { location.hash = "#/ideias-salvas"; return; }
    btn.disabled = true;
    btn.textContent = "Salvando…";
    const { error } = await supabase.from("saved_ideas").insert({
      video_id: v.id, channel_id: v.channel_id, title: v.title, thumbnail_url: v.thumbnail_url,
      channel_title: v.channel_title, view_count: v.view_count, channel_median_views: v.channel_median_views,
      multiplier: v.multiplier, duration_s: v.duration_s, published_at: v.published_at, lang: v.lang,
      source: "outliers",
    });
    btn.disabled = false;
    if (error && error.code !== "23505") { // 23505 = já estava salva
      console.error(error);
      btn.textContent = "Erro — tentar de novo";
      return;
    }
    v.is_saved = true;
    render();
  });
  return btn;
}

function card(v) {
  const videoUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`;
  const subs = v.hidden_subscriber_count ? "inscritos ocultos" : `${fmtCompact(v.subscriber_count)} inscritos`;
  return h("article", { class: "vv-card" },
    h("a", { class: "vv-thumb", href: videoUrl, target: "_blank", rel: "noopener noreferrer", title: v.title },
      v.thumbnail_url && h("img", { src: v.thumbnail_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
      h("span", { class: `vv-mult ${multTier(v.multiplier)}`, title: "Views ÷ mediana do canal (mesmo formato)" },
        fmtMultiplier(v.multiplier)),
      v.is_short && h("span", { class: "vv-short" }, "Short"),
      h("span", { class: "vv-dur" }, fmtClock(v.duration_s))),
    h("div", { class: "vv-body" },
      h("a", { class: "vv-title", href: videoUrl, target: "_blank", rel: "noopener noreferrer" }, v.title),
      h("div", { class: "vv-channel" },
        h("span", { class: "vv-channel-name" }, v.channel_title), ` · ${subs} · `, flagImg(v.lang, "vv-flag")),
      h("div", { class: "vv-views" },
        h("strong", {}, `${fmtCompact(v.view_count)} views`),
        h("span", { class: "muted" }, ` · canal costuma ${fmtCompact(v.channel_median_views)}`)),
      h("div", { class: "vv-meta muted" },
        `${timeAgo(v.published_at, { withHours: true })} · ${categoryLabel(v.yt_category)}`,
        v.channel_age_days != null ? ` · canal criado há ${fmtAge(v.channel_age_days)}` : ""),
      h("div", { class: "vv-actions" },
        saveButton(v),
        h("a", { class: "btn-ghost vv-channel-btn", href: `#/desmontar-video?video=${encodeURIComponent(v.id)}`,
          title: "Desmontar roteiro, thumbs, títulos e ritmo (motor local)" }, "Desmontar"),
        h("a", { class: "btn-ghost vv-channel-btn", href: `#/niche-finder?canal=${encodeURIComponent(v.channel_id)}` },
          "Ver canal"),
        cloneVideoBtn(v.id, "btn-ghost vv-channel-btn"),
        cloneChannelBtn(v.channel_id))));
}

// ---------- controles ----------
function renderControls() {
  const pills = [["all", "Todos"], ["long", "Long form"], ["shorts", "Shorts"]].map(([val, label]) =>
    h("button", {
      class: `pill-btn ${state.format === val ? "active" : ""}`, type: "button", "aria-pressed": String(state.format === val),
      onclick: () => { state.format = val; saveState(); renderControls(); load(); },
    }, label));

  let timer;
  const search = h("input", {
    class: "nf-search", type: "search", placeholder: "Buscar por título", value: state.q, "aria-label": "Buscar vídeos",
  });
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = search.value; saveState(); load(); }, 300);
  });

  els.selects = {};
  const selects = SELECTS.map((sel) => {
    const el = h("select", { "aria-label": sel.label }, sel.options().map(([v, l]) => h("option", { value: v }, l)));
    el.value = state[sel.key];
    el.addEventListener("change", () => { state[sel.key] = el.value; saveState(); load(); });
    els.selects[sel.key] = el;
    return h("label", { class: "nf-select" }, h("span", {}, sel.label), el);
  });
  const reset = h("button", { class: "btn-ghost nf-reset", type: "button" }, "Limpar filtros");
  reset.addEventListener("click", () => { state = { ...DEFAULTS }; saveState(); renderControls(); load(); });

  const ativos = Object.keys(els.selects).filter((k) => String(state[k] ?? "") !== String(DEFAULTS[k] ?? "")).length;
  fill(els.controls,
    h("div", { class: "nf-pills" }, h("div", { class: "pill-group" }, pills)),
    search,
    detalhes(`Filtros avançados${ativos ? ` (${ativos} ativos)` : ""}`, h("div", { class: "nf-filters" }, selects, reset)));
}

export function renderViralVideos(main) {
  loadState();
  els = {
    intro: h("div", { class: "nf-summary muted" },
      "Multiplicador = views ÷ mediana do canal, comparando Shorts com Shorts e longos com longos ",
      "(mínimo de 5 vídeos do formato; base: vídeos recentes coletados)."),
    controls: h("div", { class: "nf-controls" }),
    count: h("div", { class: "nf-count muted small" }),
    grid: h("div", { class: "nf-grid vv-grid" }),
    more: h("button", { class: "btn-ghost nf-more", type: "button", hidden: true }, "Carregar mais"),
  };
  els.more.addEventListener("click", () => load({ append: true }));
  renderControls();
  fill(main, els.intro, els.controls, els.count, els.grid, els.more);
  loadFilterOptions();
  load();
}
