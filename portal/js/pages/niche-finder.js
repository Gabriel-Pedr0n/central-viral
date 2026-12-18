// Niche Finder: catálogo de canais com cards e filtros (dados de channel_metrics).
import { supabase } from "../supabase.js";
import {
  h, s, fill, detalhes, fmtCompact, fmtInt, fmtPct, fmtDateTime, timeAgo, fmtSpan, fmtDuration,
} from "../dom.js";
import {
  CATEGORY_LABELS, categoryLabel, themeLabel, categoryOptions as buildCategoryOptions, languageOptions, flagImg, langLabel,
} from "../labels.js";

const PAGE_SIZE = 24;
const STORE_KEYS = { normal: "cv.nicheFinder.filters", recentes: "cv.recentes.filters" };
let mode = "normal"; // "normal" (Niche Finder) | "recentes" (Recentes bombando)
const VPD_MAX = 500000;

// Tempo desde a criação do canal (data do YouTube), em dias: "min-max"
const AGE_OPTIONS = [
  ["", "Todos"], ["0-31", "1 mês ou menos"], ["0-92", "Até 3 meses"], ["0-183", "Até 6 meses"], ["0-366", "Até 1 ano"],
  ["0-1096", "Até 3 anos"], ["0-1827", "Até 5 anos"], ["1827-", "Mais de 5 anos"]];
const TARGET_LANGS = ["en", "es", "pt", "de", "fr", "it", "ja"];

export function fmtAge(days) {
  if (days == null) return null;
  if (days < 60) return `${days} dia${days === 1 ? "" : "s"}`;
  if (days < 730) return `${Math.round(days / 30.4)} meses`;
  const y = Math.floor(days / 365.25);
  return `${y} ano${y === 1 ? "" : "s"}`;
}

/** Botões Clonar (abrem o Laboratório; nenhuma chamada paga). */
export function cloneChannelBtn(id) {
  return h("a", { class: "btn-ghost ch-clone", href: `#/laboratorio-de-clonagem?canal=${encodeURIComponent(id)}`,
    title: "Abre o Laboratório de Clonagem com este canal como referência" }, "Clonar canal");
}
export function cloneVideoBtn(id, cls = "btn-ghost ch-clone") {
  return h("a", { class: cls, href: `#/laboratorio-de-clonagem?video=${encodeURIComponent(id)}`,
    title: "Abre o Laboratório de Clonagem com este vídeo como referência" }, "Clonar vídeo");
}
const STATUS_CLASS = {
  Explodindo: "st-explodindo", Subindo: "st-subindo", "Estável": "st-estavel", Caindo: "st-caindo",
};

// [valor, rótulo]; faixas "min-max" (max vazio = sem teto)
const SELECTS = [
  { key: "category", label: "Categoria", options: () => [["", "Todas"], ...categoryOptions] },
  { key: "lang", label: "Idioma", options: () => [["", "Todos"], ...langOptions] },
  { key: "subs", label: "Inscritos", col: "subscriber_count", options: () => [
    ["", "Todos"], ["0-1000", "Até 1 mil"], ["1000-10000", "1 mil – 10 mil"],
    ["10000-100000", "10 mil – 100 mil"], ["100000-1000000", "100 mil – 1 mi"], ["1000000-", "1 mi+"]] },
  { key: "age", label: "Criação do canal", col: "age_days", options: () => AGE_OPTIONS },
  { key: "vpd", label: "Views/dia", col: "views_per_day", options: () => [
    ["", "Todas"], ["0-1000", "Até 1 mil"], ["1000-10000", "1 mil – 10 mil"],
    ["10000-100000", "10 mil – 100 mil"], ["100000-", "100 mil+"]] },
  { key: "dur", label: "Duração", col: "avg_duration_s", options: () => [
    ["", "Todas"], ["0-60", "Até 1 min"], ["60-480", "1 – 8 min"], ["480-1200", "8 – 20 min"], ["1200-", "20 min+"]] },
  { key: "activity", label: "Atividade", options: () => [
    ["sem_derrubados", "Sem derrubados"], ["postando", "Postou em 30 dias"],
    ["parados", "Parados (60+ dias)"], ["derrubados", "Só derrubados"], ["todos", "Todos"]] },
  { key: "monet", label: "Monetização", options: () => [
    ["", "Todas"], ["provavel", "Provável (estimado)"], ["incerto", "Incerto"], ["nao_elegivel", "Não elegível"]] },
  { key: "order", label: "Ordenar", options: () => [
    ["views_per_day", "Mais views/dia"], ["growth_pct", "Maior crescimento"],
    ["growth_since_listed_pct", "Mais cresceu desde que entrou"], ["subscriber_count", "Mais inscritos"],
    ["posting_since", "Canais mais novos"], ["first_seen_at", "Adicionados recentemente"]] },
];

const DEFAULTS = {
  format: "all", novos: false, oportunidades: false, favoritos: false, q: "",
  category: "", lang: "", subs: "", age: "", vpd: "", dur: "", activity: "sem_derrubados", monet: "", order: "views_per_day",
};

// Recentes bombando: canais de até 90 dias com 3+ vídeos, views/dia desde a criação
const RECENT_SELECTS = [
  { key: "rage", label: "Idade do canal", options: () => [["30", "Até 30 dias"], ["60", "Até 60 dias"], ["90", "Até 90 dias"]] },
  { key: "category", label: "Categoria", options: () => [["", "Todas"], ...categoryOptions] },
  { key: "lang", label: "Idioma", options: () => [["", "Todos"], ...langOptions] },
  { key: "activity", label: "Atividade", options: () => [
    ["sem_derrubados", "Sem derrubados"], ["postando", "Postou em 30 dias"], ["todos", "Todos"]] },
  { key: "monet", label: "Monetização", options: () => [
    ["", "Todas"], ["provavel", "Provável (estimado)"], ["incerto", "Incerto"], ["nao_elegivel", "Não elegível"]] },
  { key: "order", label: "Ordenar", options: () => [
    ["lifetime_views_per_day", "Mais views/dia"], ["published_at", "Mais novos"],
    ["subscriber_count", "Mais inscritos"], ["view_count", "Mais views totais"]] },
];
const RECENT_DEFAULTS = {
  format: "all", favoritos: false, q: "", rage: "90", vmin: 1000, vmax: VPD_MAX,
  category: "", lang: "", activity: "sem_derrubados", monet: "", order: "lifetime_views_per_day",
};

let categoryOptions = buildCategoryOptions();
let langOptions = languageOptions();
let state = { ...DEFAULTS };
let ctx = null;
let onlyChannel = null; // "Ver canal" vindo de Vídeos Virais (#/niche-finder?canal=UC...)
let reqSeq = 0;
let offset = 0;
let els = {};

const defaults = () => (mode === "recentes" ? RECENT_DEFAULTS : DEFAULTS);
function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEYS[mode]) || "{}");
    state = { ...defaults(), ...saved };
    // até a Fase 1, "category" guardava o tema da busca; agora é a categoria real
    if (state.category && !CATEGORY_LABELS[state.category]) state.category = "";
  } catch { state = { ...defaults() }; }
}
function saveState() {
  try { localStorage.setItem(STORE_KEYS[mode], JSON.stringify(state)); } catch { /* sem storage */ }
}

const weekAgo = () => new Date(Date.now() - 7 * 864e5).toISOString();
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();

// ---------- consulta ----------
function buildQuery() {
  let q = supabase.from("channel_metrics").select("*", { count: "exact" });
  if (onlyChannel) {
    return q.eq("id", onlyChannel).range(0, 0);
  }

  if (mode === "recentes") return buildRecentQuery(q);

  if (state.format === "long") q = q.in("format", ["long", "misto"]);
  if (state.format === "shorts") q = q.in("format", ["shorts", "misto"]);
  if (state.novos) q = q.gte("first_seen_at", weekAgo());
  if (state.oportunidades) q = q.eq("is_opportunity", true);
  if (state.favoritos) q = q.eq("is_favorite", true);

  const term = state.q.trim().replace(/[%*,()\\]/g, " ").trim();
  if (term) q = q.ilike("search_text", `%${term}%`);

  if (state.category) q = q.eq("yt_category", state.category);
  if (state.lang) q = q.eq("lang", state.lang);
  for (const sel of SELECTS.filter((x) => x.col)) {
    const v = state[sel.key];
    if (!v) continue;
    const [min, max] = v.split("-");
    if (min) q = q.gte(sel.col, Number(min));
    if (max) q = q.lt(sel.col, Number(max));
  }

  switch (state.activity) {
    case "sem_derrubados": q = q.eq("yt_status", "active"); break;
    case "postando": q = q.eq("yt_status", "active").gte("last_upload_at", daysAgo(30)); break;
    case "parados": q = q.eq("yt_status", "active").lt("last_upload_at", daysAgo(60)); break;
    case "derrubados": q = q.eq("yt_status", "terminated"); break;
    default: break;
  }
  if (state.monet) q = q.eq("monetization", state.monet);

  q = q.order(state.order, { ascending: false, nullsFirst: false }).order("id");
  return q.range(offset, offset + PAGE_SIZE - 1);
}

function buildRecentQuery(q) {
  q = q.eq("is_recent", true).gte("published_at", daysAgo(Number(state.rage) || 90));
  if (state.format === "long") q = q.in("format", ["long", "misto"]);
  if (state.format === "shorts") q = q.in("format", ["shorts", "misto"]);
  if (state.favoritos) q = q.eq("is_favorite", true);
  const term = state.q.trim().replace(/[%*,()\\]/g, " ").trim();
  if (term) q = q.ilike("search_text", `%${term}%`);
  if (state.category) q = q.eq("yt_category", state.category);
  if (state.lang) q = q.eq("lang", state.lang);
  const vmin = Math.max(0, Number(state.vmin) || 0), vmax = Math.min(VPD_MAX, Number(state.vmax) || VPD_MAX);
  if (vmin > 0) q = q.gte("lifetime_views_per_day", vmin);
  if (vmax < VPD_MAX) q = q.lte("lifetime_views_per_day", vmax);
  if (state.activity === "sem_derrubados") q = q.eq("yt_status", "active");
  if (state.activity === "postando") q = q.eq("yt_status", "active").gte("last_upload_at", daysAgo(30));
  if (state.monet) q = q.eq("monetization", state.monet);
  q = q.order(state.order, { ascending: false, nullsFirst: false }).order("id");
  return q.range(offset, offset + PAGE_SIZE - 1);
}

async function load({ append = false } = {}) {
  const seq = ++reqSeq;
  if (!append) {
    offset = 0;
    fill(els.grid, h("div", { class: "nf-empty muted" }, "Carregando canais…"));
  }
  els.more.hidden = true;
  const { data, count, error } = await buildQuery();
  if (seq !== reqSeq) return; // resposta antiga
  if (error) {
    console.error(error);
    fill(els.grid, h("div", { class: "nf-empty text-bad" }, `Erro ao carregar: ${error.message}`));
    return;
  }
  const cards = data.map(card);
  if (append) els.grid.append(...cards);
  else if (!cards.length) fill(els.grid, emptyState());
  else fill(els.grid, cards);
  offset += data.length;
  els.count.textContent = `${fmtInt(count ?? 0)} resultado${count === 1 ? "" : "s"}`;
  els.more.hidden = offset >= (count ?? 0);
}

function emptyState() {
  return h("div", { class: "nf-empty" },
    h("p", {}, "Nenhum canal com esses filtros."),
    h("p", { class: "muted small" },
      "O coletor roda às 09h e 21h (Brasília). Você também pode disparar manualmente em GitHub → Actions → Coletor."));
}

async function loadSummary() {
  const { data } = await supabase.from("niche_finder_summary").select("*").maybeSingle();
  const sum = data || { channels: 0, new_this_week: 0, updated_at: null, categories: [] };
  fill(els.summary,
    h("strong", {}, `${fmtInt(sum.channels)} canais`), " · ",
    h("span", { class: "text-ok" }, `+${fmtInt(sum.new_this_week)} novos esta semana`), " · ",
    `Números atualizados em ${fmtDateTime(sum.updated_at)}`);
  categoryOptions = buildCategoryOptions(sum.categories || []);
  langOptions = languageOptions(sum.languages || []);
  const present = new Set(sum.languages || []);
  langOptions = [...langOptions, ...TARGET_LANGS.filter((l) => !present.has(l) && !langOptions.some(([c]) => c === l))
    .map((l) => [l, `${langLabel(l)} (0 canais)`, true])];
  if (onlyChannel) return; // sem pílulas/selects nesse modo
  els.novosCount.textContent = fmtInt(sum.new_this_week);
  for (const sel of (mode === "recentes" ? RECENT_SELECTS : SELECTS).filter((x) => x.key === "category" || x.key === "lang")) {
    const el = els.selects[sel.key];
    fill(el, sel.options().map(([v, l, off]) => h("option", { value: v, disabled: !!off }, l)));
    el.value = state[sel.key];
  }
}

// ---------- card ----------
function autoSummary(ch) {
  const dur = ch.avg_duration_s != null ? `~${fmtDuration(ch.avg_duration_s)}` : "";
  if (ch.format === "shorts") return `Shorts de ${dur || "curta duração"}`;
  if (ch.format === "long") return `Vídeos longos de ${dur || "duração variada"}`;
  if (ch.format === "misto") return `Mistura de vídeos longos e Shorts${dur ? ` (média ${dur})` : ""}`;
  return "Formato em análise (vídeos ainda não coletados)";
}

function sparkline(values) {
  const pts = (values || []).filter((v) => v != null);
  if (pts.length < 2) return null;
  const W = 90, H = 26, P = 2;
  const min = Math.min(...pts), max = Math.max(...pts);
  const span = max - min || 1;
  const coords = pts.map((v, i) =>
    `${(P + (i * (W - 2 * P)) / (pts.length - 1)).toFixed(1)},${(H - P - ((v - min) * (H - 2 * P)) / span).toFixed(1)}`);
  return s("svg", { class: "spark", viewBox: `0 0 ${W} ${H}`, width: W, height: H, "aria-hidden": "true" },
    s("polyline", { points: coords.join(" "), fill: "none", stroke: "currentColor", "stroke-width": 1.6,
      "stroke-linejoin": "round", "stroke-linecap": "round" }));
}

function growthLine(ch) {
  const since = ch.growth_since_listed_pct;
  const listedFor = ch.first_snapshot_at ? (Date.now() - new Date(ch.first_snapshot_at)) / 36e5 : 0;
  const tip = ch.growth_pct != null
    ? `Views/dia, período recente vs anterior: ${fmtPct(ch.growth_pct)}`
    : "Crescimento das views/dia aparece após ~2 dias de coleta";
  if (since == null || listedFor < 12) {
    return h("div", { class: "ch-growth muted", title: tip }, "● Histórico em formação (entrou na lista agora)");
  }
  const up = since >= 0;
  return h("div", { class: `ch-growth ${up ? "up" : "down"}`, title: tip },
    h("span", {}, `${up ? "▲" : "▼"} ${fmtPct(since)} desde que entrou na lista`),
    sparkline(ch.sparkline));
}

function thumbs(ch) {
  const vids = ch.top_videos || [];
  if (!vids.length) return h("div", { class: "ch-thumbs empty muted small" }, "Vídeos ainda não coletados");
  return h("div", { class: "ch-thumbs" },
    vids.map((v) =>
      h("a", { class: "ch-thumb", href: `https://www.youtube.com/watch?v=${encodeURIComponent(v.id)}`,
        target: "_blank", rel: "noopener noreferrer", title: v.title },
        v.thumb && h("img", { src: v.thumb, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
        h("span", { class: "ch-thumb-views" }, `${fmtCompact(v.views)} views`))),
    h("div", { class: "ch-thumb-actions" }, vids.map((v) => cloneVideoBtn(v.id, "link-gold small ch-clone-v"))));
}

function stat(label, value, title) {
  return h("div", { class: "ch-stat", title },
    h("div", { class: "ch-stat-value" }, value),
    h("div", { class: "ch-stat-label" }, label));
}

function favButton(ch) {
  const btn = h("button", {
    class: `ch-fav ${ch.is_favorite ? "on" : ""}`, type: "button",
    "aria-pressed": String(!!ch.is_favorite), "aria-label": "Favoritar canal", title: "Favoritar",
  }, ch.is_favorite ? "♥" : "♡");
  btn.addEventListener("click", async () => {
    const on = !ch.is_favorite;
    const apply = (v) => {
      ch.is_favorite = v;
      btn.classList.toggle("on", v);
      btn.setAttribute("aria-pressed", String(v));
      btn.textContent = v ? "♥" : "♡";
    };
    apply(on);
    btn.disabled = true;
    const res = on
      ? await supabase.from("channel_favorites").insert({ channel_id: ch.id })
      : await supabase.from("channel_favorites").delete()
          .eq("channel_id", ch.id).eq("user_id", ctx.session.user.id);
    btn.disabled = false;
    if (res.error) { console.error(res.error); apply(!on); }
  });
  return btn;
}

function card(ch) {
  const ytUrl = `https://www.youtube.com/channel/${encodeURIComponent(ch.id)}`;
  const statusBadge = ch.yt_status === "terminated"
    ? h("span", { class: "st st-derrubado" }, "Derrubado")
    : ch.status && h("span", { class: `st ${STATUS_CLASS[ch.status] || ""}` }, ch.status);
  const badges = [
    ch.is_recent && h("span", { class: "st st-recente", title: "Canal criado há até 90 dias, com 3+ vídeos" }, "Recente"),
    ch.exploding_recent && h("span", { class: "st st-explodindo", title: "Views/dia dos últimos dias ≥ 1,5× a média desde a criação (calculado pelo sistema)" }, "Explodindo"),
    ch.reuse_warning && h("span", { class: "st st-reuse", title: "Aviso (não exclui): canal novo com mais de 3 vídeos/dia em média ou 20+ vídeos nos 3 primeiros dias. Pode ser conteúdo reaproveitado." }, "⚠ Possível reaproveitamento"),
  ].filter(Boolean);

  const footer = [
    [
      ch.days_posting != null && `${fmtSpan(ch.days_posting)} postando`,
      ch.videos_per_month != null && `${String(ch.videos_per_month).replace(".", ",")} vid/mês`,
      ch.avg_duration_s != null && `~${fmtDuration(ch.avg_duration_s)}/vídeo`,
    ].filter(Boolean).join(" · "),
    ch.last_upload_at && `Último vídeo: ${timeAgo(ch.last_upload_at, { withHours: true })}`,
    `Adicionado ${timeAgo(ch.first_seen_at)}`,
  ].filter(Boolean);
  const vpd = mode === "recentes" ? ch.lifetime_views_per_day : ch.views_per_day;

  return h("article", { class: "ch-card" },
    h("header", { class: "ch-head" },
      h("a", { class: "ch-avatar", href: ytUrl, target: "_blank", rel: "noopener noreferrer" },
        ch.thumbnail_url
          ? h("img", { src: ch.thumbnail_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })
          : h("span", {}, (ch.title || "?").slice(0, 1).toUpperCase()),
        flagImg(ch.lang)),
      h("div", { class: "ch-id" },
        h("a", { class: "ch-name", href: ytUrl, target: "_blank", rel: "noopener noreferrer" }, ch.title),
        h("div", { class: "ch-cat" }, categoryLabel(ch.yt_category),
          themeLabel(ch.category) && h("span", { class: "ch-theme", title: "Tema da busca que encontrou o canal" },
            ` · tema: ${themeLabel(ch.category)}`)),
        ch.age_days != null && h("div", { class: "ch-age small" }, `Canal criado há ${fmtAge(ch.age_days)}`),
        h("div", { class: "ch-desc" }, ch.format_summary || autoSummary(ch))),
      h("div", { class: "ch-side" }, mode === "recentes" ? null : statusBadge, favButton(ch))),
    badges.length ? h("div", { class: "ch-badges" }, badges) : null,
    thumbs(ch),
    h("div", { class: "ch-stats" },
      stat("Inscritos", ch.hidden_subscriber_count ? "oculto" : fmtCompact(ch.subscriber_count)),
      stat("Views", fmtCompact(ch.view_count)),
      stat("Vídeos", fmtInt(ch.video_count)),
      stat("Views/dia", fmtCompact(vpd), mode === "recentes"
        ? "Views totais ÷ dias desde a criação do canal (calculado pelo sistema)"
        : ch.views_per_day_basis === "historico" ? "Medido nos últimos dias" : "Média desde o início (sem histórico ainda)")),
    mode === "recentes" && h("div", { class: "ch-growth small" },
      ch.recent_views_per_day != null
        ? `Últimos dias: ${fmtCompact(ch.recent_views_per_day)} views/dia (crescimento real)`
        : h("span", { class: "muted" }, "Crescimento real aparece após ~2 dias de coleta"),
      ch.videos_per_month != null ? ` · ${String(ch.videos_per_month).replace(".", ",")} vídeos/mês` : ""),
    mode !== "recentes" && growthLine(ch),
    h("div", { class: "ch-actions" }, cloneChannelBtn(ch.id)),
    h("footer", { class: "ch-foot" }, footer.map((t) => h("div", {}, t))));
}

// ---------- controles ----------
function pill(label, active, onClick, extra) {
  return h("button", { class: `pill-btn ${active ? "active" : ""}`, type: "button", "aria-pressed": String(active), onclick: onClick },
    label, extra);
}

function activeFilters() {
  const d = defaults();
  return SELECTS.filter((sel) => String(state[sel.key] ?? "") !== String(d[sel.key] ?? "")).length;
}

function renderControls() {
  const formatPills = [["all", "Os dois"], ["long", "Long form"], ["shorts", "Shorts"]].map(([v, l]) =>
    pill(l, state.format === v, () => { state.format = v; refresh(); }));

  els.novosCount = h("span", { class: "pill-count" }, "…");
  const toggles = [
    pill("Novos ", state.novos, () => { state.novos = !state.novos; refresh(); }, els.novosCount),
    pill("Oportunidades", state.oportunidades, () => { state.oportunidades = !state.oportunidades; refresh(); }),
    pill("♥ Favoritos", state.favoritos, () => { state.favoritos = !state.favoritos; refresh(); }),
  ];

  let timer;
  const search = h("input", {
    class: "nf-search", type: "search", placeholder: "Buscar por nome, assunto, título",
    value: state.q, "aria-label": "Buscar canais",
  });
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { state.q = search.value; saveState(); load(); }, 300);
  });

  els.selects = {};
  const selects = (mode === "recentes" ? RECENT_SELECTS : SELECTS).map((sel) => {
    const el = h("select", { "aria-label": sel.label },
      sel.options().map(([v, l, off]) => h("option", { value: v, disabled: !!off }, l)));
    el.value = state[sel.key];
    el.addEventListener("change", () => { state[sel.key] = el.value; saveState(); load(); });
    els.selects[sel.key] = el;
    return h("label", { class: "nf-select" }, h("span", {}, sel.label), el);
  });

  const reset = h("button", { class: "btn-ghost nf-reset", type: "button" }, "Limpar filtros");
  reset.addEventListener("click", () => { state = { ...defaults() }; refresh(); });

  if (onlyChannel) {
    fill(els.controls,
      h("div", { class: "nf-banner" },
        "Mostrando um canal específico. ",
        h("a", { href: "#/niche-finder", class: "link-gold" }, "Ver todos os canais")));
    return;
  }

  if (mode === "recentes") {
    fill(els.controls,
      h("div", { class: "nf-pills" },
        h("div", { class: "pill-group" }, formatPills),
        h("div", { class: "pill-group" }, pill("♥ Favoritos", state.favoritos, () => { state.favoritos = !state.favoritos; refresh(); }))),
      search, vpdRange(),
      h("div", { class: "nf-filters" }, selects, reset));
    return;
  }

  fill(els.controls,
    h("div", { class: "nf-pills" },
      h("div", { class: "pill-group" }, formatPills),
      h("div", { class: "pill-group" }, toggles)),
    search,
    // filtros avançados (criação do canal, idioma, mínimos…) recolhidos; o rótulo mostra quantos estão ativos
    detalhes(`Filtros avançados${activeFilters() ? ` (${activeFilters()} ativos)` : ""}`, h("div", { class: "nf-filters" }, selects, reset)));
}

/** Faixa de views/dia (0 a 500 mil): campos + controles deslizantes. */
function vpdRange() {
  const mk = (key, label) => {
    const num = h("input", { type: "number", min: 0, max: VPD_MAX, step: 100, value: state[key], "aria-label": label });
    const rng = h("input", { type: "range", min: 0, max: VPD_MAX, step: 500, value: state[key], "aria-label": `${label} (deslizante)` });
    let t;
    const set = (v, from) => {
      const n = Math.min(VPD_MAX, Math.max(0, Number(v) || 0));
      state[key] = n;
      if (from !== num) num.value = n;
      if (from !== rng) rng.value = n;
      clearTimeout(t); t = setTimeout(() => { saveState(); load(); }, 350);
    };
    num.addEventListener("input", () => set(num.value, num));
    rng.addEventListener("input", () => set(rng.value, rng));
    return h("label", { class: "nf-select nf-range" }, h("span", {}, label), num, rng);
  };
  return h("div", { class: "nf-filters" }, mk("vmin", "Views/dia mínimo"), mk("vmax", "Views/dia máximo"),
    h("span", { class: "small muted" }, "Views/dia = views totais ÷ dias desde a criação do canal. ", h("span", { class: "who who-code" }, "Código")));
}

/** Re-renderiza controles (estado visual das pílulas) e recarrega. */
function refresh() {
  saveState();
  const novos = els.novosCount?.textContent;
  renderControls();
  if (novos) els.novosCount.textContent = novos;
  load();
}

// ---------- entrada ----------
export function renderRecentes(main, context) {
  mode = "recentes";
  start(main, context);
}

export function renderNicheFinder(main, context) {
  mode = "normal";
  start(main, context);
}

function start(main, context) {
  ctx = context;
  const canal = mode === "normal" ? context.params?.get("canal") : null;
  onlyChannel = canal && /^UC[A-Za-z0-9_-]{22}$/.test(canal) ? canal : null;
  loadState();
  els = {
    summary: h("div", { class: "nf-summary muted" }, "…"),
    controls: h("div", { class: "nf-controls" }),
    count: h("div", { class: "nf-count muted small" }),
    grid: h("div", { class: "nf-grid" }),
    more: h("button", { class: "btn-ghost nf-more", type: "button", hidden: true }, "Carregar mais"),
  };
  els.more.addEventListener("click", () => load({ append: true }));
  renderControls();
  fill(main,
    mode === "recentes" && detalhes("O que é e o que significam os selos",
      h("div", { class: "nf-summary muted" },
        "Canais criados há até 90 dias, com pelo menos 3 vídeos, que já fazem muitas views por dia. ",
        "Selos: ", h("strong", {}, "Explodindo"), " (últimos dias ≥ 1,5× a média) e ", h("strong", {}, "⚠ Possível reaproveitamento"), " (só aviso). ",
        h("span", { class: "who who-code" }, "Código"))),
    els.summary, els.controls, els.count, els.grid, els.more);
  loadSummary();
  load();
}
