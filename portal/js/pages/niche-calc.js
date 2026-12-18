// Calculadora de Nicho: views/mês do catálogo × RPM genérico (sem IA). Tudo é ESTIMATIVA.
import { supabase } from "../supabase.js";
import { h, fill, fmtCompact, fmtInt, detalhes } from "../dom.js";
import { categoryLabel, langLabel, categoryOptions, languageOptions } from "../labels.js";

const FORMAT = { long: "Long form", shorts: "Shorts" };
const money = (n) => (n == null ? "—" : `US$ ${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 }).format(n)}`);
const range = (a, b) => (a == null ? "—" : `${money(a)} – ${money(b)}`);
const rpmFmt = (n) => new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);

let rows = [];
let els = {};
let selected = null;
let isAdmin = false;

function warning() {
  return h("div", { class: "calc-warning" },
    h("strong", {}, "Estimativa, não previsão. "), "Compare nichos entre si; não é promessa de receita.",
    detalhes("De onde vêm os números", "As views/mês vêm dos canais do seu catálogo (views/dia × 30). O RPM é uma referência genérica que você pode editar abaixo. ",
    "O RPM real muda com o país do público, a época do ano, a duração do vídeo e a % de views monetizadas. ",
    "Use os números para comparar nichos entre si, não para prometer receita."));
}

function rowLabel(r) {
  return `${categoryLabel(r.category)} · ${langLabel(r.lang)} · ${FORMAT[r.format]}`;
}

function renderDetail() {
  if (!selected) { fill(els.detail, h("div", { class: "nf-empty muted" }, "Escolha um nicho na tabela ou nos filtros.")); return; }
  const r = selected;
  const views = h("input", { type: "number", min: 0, step: 1000, value: r.views_month_median ?? 0, "aria-label": "Views por mês" });
  const rpm = h("input", { type: "number", min: 0, step: 0.05, value: ((Number(r.rpm_low) + Number(r.rpm_high)) / 2).toFixed(2), "aria-label": "RPM" });
  const result = h("div", { class: "calc-result" });
  const update = () => {
    const v = Number(views.value) || 0, p = Number(rpm.value) || 0;
    fill(result, h("span", { class: "muted" }, "Receita estimada: "), h("strong", {}, `${money((v * p) / 1000)}/mês`));
  };
  views.addEventListener("input", update);
  rpm.addEventListener("input", update);
  update();

  fill(els.detail,
    h("div", { class: "card-label" }, rowLabel(r)),
    h("div", { class: "calc-stats" },
      h("div", {}, h("div", { class: "ch-stat-value" }, fmtInt(r.channels)), h("div", { class: "ch-stat-label" }, "canais no catálogo")),
      h("div", {}, h("div", { class: "ch-stat-value" }, fmtCompact(r.views_month_median)), h("div", { class: "ch-stat-label" }, "views/mês (mediana)")),
      h("div", {}, h("div", { class: "ch-stat-value" }, fmtCompact(r.views_month_p75)), h("div", { class: "ch-stat-label" }, "views/mês (top 25%)")),
      h("div", {}, h("div", { class: "ch-stat-value" }, `${rpmFmt(r.rpm_low)}–${rpmFmt(r.rpm_high)}`),
        h("div", { class: "ch-stat-label", title: `regra usada: ${r.rpm_source}` }, "RPM estimado (US$)"))),
    h("p", {}, "Canal típico (mediana): ", h("strong", {}, range(r.revenue_median_low, r.revenue_median_high)), " /mês"),
    h("p", {}, "Canal forte (top 25%): ", h("strong", {}, range(r.revenue_p75_low, r.revenue_p75_high)), " /mês"),
    r.channels < 3 && h("p", { class: "small text-bad" }, `Só ${r.channels} canal(is) nesse recorte: número pouco confiável.`),
    h("div", { class: "calc-sim" },
      h("div", { class: "card-label" }, "Simule com os seus números"),
      h("label", { class: "nf-select" }, h("span", {}, "Views/mês"), views),
      h("label", { class: "nf-select" }, h("span", {}, "RPM (US$)"), rpm),
      result));
}

function renderTable() {
  const cat = els.fCat.value, lang = els.fLang.value, fmt = els.fFmt.value;
  const list = rows.filter((r) => (!cat || r.category === cat) && (!lang || r.lang === lang) && (!fmt || r.format === fmt));
  if (!list.length) { fill(els.table, h("div", { class: "nf-empty muted" }, "Nenhum nicho com esses filtros.")); return; }
  fill(els.table, h("table", { class: "calc-table" },
    h("thead", {}, h("tr", {},
      ["Nicho", "Canais", "Views/mês (mediana)", "RPM (US$)", "Receita típica/mês", "Receita top 25%/mês"].map((t) => h("th", {}, t)))),
    h("tbody", {}, list.map((r) => {
      const tr = h("tr", { class: selected === r ? "sel" : "", tabindex: 0 },
        h("td", {}, rowLabel(r)),
        h("td", {}, fmtInt(r.channels)),
        h("td", {}, fmtCompact(r.views_month_median)),
        h("td", {}, `${rpmFmt(r.rpm_low)}–${rpmFmt(r.rpm_high)}`),
        h("td", {}, range(r.revenue_median_low, r.revenue_median_high)),
        h("td", {}, range(r.revenue_p75_low, r.revenue_p75_high)));
      const pick = () => { selected = r; renderDetail(); renderTable(); };
      tr.addEventListener("click", pick);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
      return tr;
    }))));
}

async function loadRows() {
  const { data, error } = await supabase.from("niche_calculator").select("*").order("revenue_p75_high", { ascending: false, nullsFirst: false });
  if (error) { fill(els.table, h("div", { class: "nf-empty text-bad" }, error.message)); return; }
  rows = data;
  const cats = [...new Set(rows.map((r) => r.category))];
  const langs = [...new Set(rows.map((r) => r.lang))];
  fill(els.fCat, h("option", { value: "" }, "Todas"), categoryOptions(cats).filter(([k]) => cats.includes(k)).map(([v, l]) => h("option", { value: v }, l)));
  fill(els.fLang, h("option", { value: "" }, "Todos"), languageOptions(langs).filter(([k]) => langs.includes(k)).map(([v, l]) => h("option", { value: v }, l)));
  if (selected) selected = rows.find((r) => r.category === selected.category && r.lang === selected.lang && r.format === selected.format) || null;
  renderTable();
  renderDetail();
}

// ---------- tabela de RPM editável ----------
async function loadRpm() {
  const { data, error } = await supabase.from("rpm_estimates").select("*").order("format").order("lang").order("category");
  if (error) { fill(els.rpm, h("div", { class: "text-bad" }, error.message)); return; }
  const num = (v) => h("input", { type: "number", min: 0, step: 0.01, value: v, disabled: !isAdmin, class: "rpm-input" });

  fill(els.rpm,
    h("table", { class: "calc-table rpm-table" },
      h("thead", {}, h("tr", {}, ["Idioma", "Formato", "Categoria", "RPM mín.", "RPM máx.", ""].map((t) => h("th", {}, t)))),
      h("tbody", {}, data.map((r) => {
        const lo = num(r.rpm_low), hi = num(r.rpm_high);
        const msg = h("span", { class: "small muted" });
        const btn = isAdmin && h("button", { class: "btn-ghost", type: "button" }, "Salvar");
        btn && btn.addEventListener("click", async () => {
          btn.disabled = true;
          const { error: e } = await supabase.from("rpm_estimates")
            .update({ rpm_low: Number(lo.value), rpm_high: Number(hi.value), note: "editado" }).eq("id", r.id);
          btn.disabled = false;
          msg.textContent = e ? (e.message.includes("rpm_high") ? "máx. < mín." : "erro") : "salvo ✓";
          msg.className = e ? "small text-bad" : "small text-ok";
          if (!e) loadRows();
        });
        return h("tr", {},
          h("td", {}, r.lang === "*" ? "Qualquer" : langLabel(r.lang)),
          h("td", {}, FORMAT[r.format]),
          h("td", {}, r.category === "*" ? "Qualquer" : categoryLabel(r.category)),
          h("td", {}, lo), h("td", {}, hi), h("td", {}, btn, " ", msg));
      }))),
    isAdmin ? addRpmForm() : h("p", { class: "small muted" }, "Só administradores editam a tabela de RPM."));
}

function addRpmForm() {
  const lang = h("input", { placeholder: "en, pt, * …", maxlength: 3, class: "rpm-input", "aria-label": "Idioma" });
  const fmt = h("select", { "aria-label": "Formato" }, h("option", { value: "long" }, "Long form"), h("option", { value: "shorts" }, "Shorts"));
  const cat = h("select", { "aria-label": "Categoria" }, h("option", { value: "*" }, "Qualquer"),
    categoryOptions().map(([v, l]) => h("option", { value: v }, l)));
  const lo = h("input", { type: "number", min: 0, step: 0.01, placeholder: "mín.", class: "rpm-input", "aria-label": "RPM mínimo" });
  const hi = h("input", { type: "number", min: 0, step: 0.01, placeholder: "máx.", class: "rpm-input", "aria-label": "RPM máximo" });
  const msg = h("span", { class: "small" });
  const btn = h("button", { class: "btn-ghost", type: "button" }, "Adicionar regra");
  btn.addEventListener("click", async () => {
    const l = lang.value.trim().toLowerCase();
    if (!(l === "*" || /^[a-z]{2,3}$/.test(l))) { msg.textContent = "idioma inválido"; msg.className = "small text-bad"; return; }
    const { error } = await supabase.from("rpm_estimates").insert({
      lang: l, format: fmt.value, category: cat.value, rpm_low: Number(lo.value), rpm_high: Number(hi.value), note: "manual",
    });
    msg.textContent = error ? (error.code === "23505" ? "essa regra já existe; edite acima" : error.message) : "adicionada ✓";
    msg.className = error ? "small text-bad" : "small text-ok";
    if (!error) { loadRpm(); loadRows(); }
  });
  return h("div", { class: "rpm-add" }, h("span", { class: "small muted" }, "Nova regra:"), lang, fmt, cat, lo, hi, btn, msg);
}

export function renderNicheCalc(main, ctx) {
  isAdmin = ctx.profile?.role === "admin";
  const sel = (label) => h("select", { "aria-label": label });
  els = {
    fCat: sel("Categoria"), fLang: sel("Idioma"),
    fFmt: h("select", { "aria-label": "Formato" },
      h("option", { value: "" }, "Todos"), h("option", { value: "long" }, "Long form"), h("option", { value: "shorts" }, "Shorts")),
    detail: h("div", { class: "card calc-detail" }),
    table: h("div", { class: "calc-table-wrap" }),
    rpm: h("div", { class: "calc-table-wrap" }),
  };
  [els.fCat, els.fLang, els.fFmt].forEach((s) => s.addEventListener("change", renderTable));

  fill(main,
    warning(),
    h("div", { class: "nf-filters calc-filters" },
      h("label", { class: "nf-select" }, h("span", {}, "Categoria"), els.fCat),
      h("label", { class: "nf-select" }, h("span", {}, "Idioma"), els.fLang),
      h("label", { class: "nf-select" }, h("span", {}, "Formato"), els.fFmt)),
    els.detail,
    h("h2", { class: "ai-group-title" }, "Nichos do catálogo"),
    els.table,
    h("h2", { class: "ai-group-title" }, "Tabela de RPM (referência genérica, editável)"),
    els.rpm);
  renderDetail();
  loadRows();
  loadRpm();
}
