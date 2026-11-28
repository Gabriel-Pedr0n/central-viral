// Seletor de recorte usado por Caçar Tema e Dobra de Nicho: nicho (categoria/tema/idioma/formato) ou canal.
import { supabase } from "./supabase.js";
import { h, fill } from "./dom.js";
import { THEME_LABELS, categoryOptions, languageOptions } from "./labels.js";

const DEFAULTS = { mode: "nicho", category: "", theme: "", lang: "", format: "all", channel_id: "" };

/**
 * Cria o seletor dentro de `container`. Retorna { getParams(), describe() }.
 * `storeKey` guarda a última escolha no navegador.
 */
export function createNichePicker(container, storeKey) {
  let state = { ...DEFAULTS };
  try { state = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(storeKey) || "{}") }; } catch { /* sem storage */ }
  const save = () => { try { localStorage.setItem(storeKey, JSON.stringify(state)); } catch { /* sem storage */ } };

  let cats = categoryOptions();
  let langs = languageOptions();
  let channels = [];

  const select = (key, label, options) => {
    const el = h("select", { "aria-label": label }, options.map(([v, l]) => h("option", { value: v }, l)));
    el.value = state[key];
    el.addEventListener("change", () => { state[key] = el.value; save(); });
    return h("label", { class: "nf-select" }, h("span", {}, label), el);
  };

  function render() {
    const modePills = [["nicho", "Por nicho"], ["canal", "Por canal de referência"]].map(([v, l]) =>
      h("button", {
        class: `pill-btn ${state.mode === v ? "active" : ""}`, type: "button", "aria-pressed": String(state.mode === v),
        onclick: () => { state.mode = v; save(); render(); },
      }, l));
    const formatSel = select("format", "Formato", [["all", "Todos"], ["long", "Long form"], ["shorts", "Shorts"]]);

    const fields = state.mode === "nicho"
      ? [
          select("category", "Categoria", [["", "Todas"], ...cats]),
          select("theme", "Tema da busca", [["", "Todos"], ...Object.entries(THEME_LABELS)]),
          select("lang", "Idioma", [["", "Todos"], ...langs]),
          formatSel,
        ]
      : [
          h("label", { class: "nf-select picker-channel" }, h("span", {}, "Canal"),
            (() => {
              const el = h("select", { "aria-label": "Canal de referência" },
                h("option", { value: "" }, channels.length ? "Escolha um canal…" : "Carregando canais…"),
                channels.map((c) => h("option", { value: c.id }, c.title)));
              el.value = state.channel_id;
              el.addEventListener("change", () => { state.channel_id = el.value; save(); });
              return el;
            })()),
          formatSel,
        ];

    fill(container,
      h("div", { class: "nf-pills" }, h("div", { class: "pill-group" }, modePills)),
      h("div", { class: "nf-filters" }, fields));
  }

  async function loadOptions() {
    const [{ data: sum }, { data: chans }] = await Promise.all([
      supabase.from("niche_finder_summary").select("categories,languages").maybeSingle(),
      supabase.from("channel_metrics").select("id,title").eq("yt_status", "active").order("title").limit(1000),
    ]);
    cats = categoryOptions(sum?.categories || []);
    langs = languageOptions(sum?.languages || []);
    channels = chans || [];
    render();
  }

  render();
  loadOptions();

  return {
    getParams() {
      return state.mode === "canal"
        ? { mode: "canal", channel_id: state.channel_id || null, format: state.format }
        : {
            mode: "nicho", category: state.category || null, theme: state.theme || null,
            lang: state.lang || null, format: state.format,
          };
    },
    channelTitle(id) { return channels.find((c) => c.id === id)?.title || id; },
  };
}
