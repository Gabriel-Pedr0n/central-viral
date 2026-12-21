// Fórmulas: cards (sistema + minhas), Ver receita, Adaptar ao meu nicho, Usar esta fórmula, Criar fórmula.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { engineRequest, onEngineChange } from "../engine.js";
import { formulaSummary, generateFormula, recipeView } from "../formula-view.js";
import { confirmCost } from "./wallet.js";

const ACTIVE_KEY = "formula.ativa";
const ORIGIN = { seed: "Do sistema", adaptada: "Adaptada", criada_texto: "Criada por texto", desmonte: "De um desmonte" };
const YT_LINK = /^https?:\/\/(www\.|m\.)?(youtube\.com|youtu\.be)\//i;

let ctx = null;
let els = {};
let activeId = null;
let niches = [];
let unsubEngine = null;
let engineIsOnline = false;

async function loadActive() {
  const { data } = await supabase.from("settings").select("value").eq("key", ACTIVE_KEY).maybeSingle();
  activeId = Number(data?.value?.value) || null;
}

async function setActive(id) {
  await supabase.from("settings").upsert(
    { user_id: ctx.session.user.id, key: ACTIVE_KEY, value: { value: id } }, { onConflict: "user_id,key" });
  activeId = id;
  load();
}

function nicheInput() {
  const id = `fm-niches-${Math.random().toString(36).slice(2)}`;
  const input = h("input", { class: "nf-search", type: "text", maxlength: 200, list: id, placeholder: "Seu nicho, ex.: mitologia nórdica em PT-BR" });
  return [input, h("datalist", { id }, niches.map((n) => h("option", { value: n })))];
}

function card(f) {
  const isMine = !!f.user_id;
  const isActive = f.id === activeId;
  const panel = h("div", { class: "fm-panel" });

  const verBtn = h("button", { class: "btn-ghost", type: "button" }, "Ver receita");
  verBtn.addEventListener("click", () => {
    const open = panel.dataset.open === "receita";
    panel.dataset.open = open ? "" : "receita";
    fill(panel, open ? [] : recipeView(f));
    verBtn.textContent = open ? "Ver receita" : "Fechar receita";
  });

  const adaptBtn = h("button", { class: "btn-ghost", type: "button" }, "Adaptar ao meu nicho");
  adaptBtn.addEventListener("click", () => {
    const [input, list] = nicheInput();
    const go = h("button", { class: "btn-gold", type: "button" }, "Adaptar (IA)");
    const out = h("div");
    go.addEventListener("click", () => {
      if (input.value.trim().length < 3) { input.focus(); return; }
      generateFormula(out, "formula_adaptar", { formula_id: f.id, niche: input.value.trim() },
        { origin: "adaptada", parent_formula_id: f.id, niche: input.value.trim() }, { onSaved: () => load() });
    });
    panel.dataset.open = "adaptar";
    fill(panel, h("div", { class: "fm-adapt" }, input, list, go,
      h("span", { class: "muted small" }, "Custo típico US$ 0,02–0,05; o mesmo nicho repetido sai do cache.")), out);
  });

  const useBtn = h("button", { class: `btn-gold ${isActive ? "saved" : ""}`, type: "button" }, isActive ? "✓ Em uso" : "Usar esta fórmula");
  useBtn.addEventListener("click", () => setActive(isActive ? null : f.id));

  const actions = [useBtn, verBtn, adaptBtn];
  if (isMine) {
    const del = h("button", { class: "btn-ghost si-remove", type: "button" }, "Mover para a Lixeira");
    let armed = null;
    del.addEventListener("click", async () => {
      if (!armed) { del.textContent = "Confirmar"; del.classList.add("armed"); armed = setTimeout(() => { armed = null; del.textContent = "Mover para a Lixeira"; del.classList.remove("armed"); }, 4000); return; }
      // vai para a Lixeira (reversível); o banco recusa se a fórmula estiver em uso
      const { data: lx, error } = await supabase.rpc("item_lixeira", { p_tipo: "formula", p_ids: [f.id], p_lixeira: true });
      const recusa = error?.message || lx?.recusados?.[0]?.motivo;
      if (recusa) { del.textContent = `Não dá: ${recusa}`; return; }
      if (isActive) await setActive(null); else load();
    });
    actions.push(del);
  }

  return h("article", { class: `ai-card fm-card ${isActive ? "fm-active" : ""}` },
    h("div", { class: "fm-origin small muted" }, ORIGIN[f.origin] || f.origin, f.niche ? ` · nicho: ${f.niche}` : ""),
    ...formulaSummary(f),
    h("div", { class: "fm-actions" }, actions),
    panel);
}

async function load() {
  const [{ data, error }, { data: bks }] = await Promise.all([
    supabase.from("formulas").select("*").is("deleted_at", null).order("origin").order("created_at", { ascending: false }),
    supabase.from("breakdowns").select("niche").is("deleted_at", null).not("niche", "is", null).order("created_at", { ascending: false }).limit(100),
  ]);
  if (error) { fill(els.grid, h("div", { class: "nf-empty text-bad" }, error.message)); return; }
  niches = [...new Set([...(bks || []).map((b) => b.niche), ...data.map((f) => f.niche).filter(Boolean)])];
  const mine = data.filter((f) => f.user_id), sys = data.filter((f) => !f.user_id);
  const active = data.find((f) => f.id === activeId);
  fill(els.active, active
    ? h("div", { class: "nf-banner" }, "Fórmula em uso: ", h("strong", {}, active.name), " · a tela Produção (próxima fase) vai partir dela.")
    : h("div", { class: "muted small" }, "Nenhuma fórmula em uso. Clique em “Usar esta fórmula” em um card."));
  fill(els.grid,
    mine.length ? [h("h2", { class: "ai-group-title" }, "Minhas fórmulas"), h("div", { class: "nf-grid ai-grid" }, mine.map(card))] : [],
    h("h2", { class: "ai-group-title" }, "Fórmulas do sistema"),
    h("div", { class: "nf-grid ai-grid" }, sys.map(card)));
}

// ---------- Criar fórmula ----------
function createSection() {
  const text = h("textarea", { class: "si-note fm-create", rows: 4, maxlength: 3000,
    placeholder: "Descreva o canal (formato, tema, duração, estilo) ou cole o link de um canal/vídeo de referência do YouTube" });
  const btn = h("button", { class: "btn-gold btn-primary", type: "button" }, "Criar fórmula");
  const note = h("span", { class: "muted small" });
  const out = h("div");

  const refresh = () => {
    const isLink = YT_LINK.test(text.value.trim());
    note.textContent = isLink
      ? (engineIsOnline ? "Link: vou desmontar (Roteiro + Thumbs + Títulos) pelo motor e depois virar fórmula. ~US$ 0,15–0,20, com cache."
        : "Link: precisa do motor local ligado (rode engine\\run.ps1).")
      : "Texto: a IA monta a fórmula a partir da descrição. ~US$ 0,02–0,05.";
    btn.disabled = isLink && !engineIsOnline;
  };
  text.addEventListener("input", refresh);
  unsubEngine = onEngineChange(({ online }) => { engineIsOnline = online; refresh(); });

  btn.addEventListener("click", async () => {
    const v = text.value.trim();
    if (v.length < 15) { out.replaceChildren(h("div", { class: "text-bad small" }, "Escreva um pouco mais (ou cole um link).")); return; }
    if (!YT_LINK.test(v)) {
      generateFormula(out, "formula_criar", { description: v }, { origin: "criada_texto" }, { onSaved: () => load() });
      return;
    }
    // link: reaproveita o Desmontar Vídeo
    btn.disabled = true;
    const status = h("div", { class: "ai-status muted small" }, "Enviando para o motor…");
    out.replaceChildren(status);
    try {
      await confirmCost({ label: "Desmontar vídeo de referência (3 partes com IA)", category: "texto", estimateUsd: 0.09 });
      const { data: { session } } = await supabase.auth.getSession();
      const { id } = await engineRequest("/desmontar", { method: "POST", token: session.access_token,
        body: { url: v, parts: ["roteiro", "thumbs", "titulos"], niche: null } });
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const { data: b } = await supabase.from("breakdowns").select("status,step,error").eq("id", id).single();
        if (b.status === "erro") throw new Error(`desmonte falhou: ${b.error}`);
        if (b.status === "pronto") {
          generateFormula(out, "formula_de_desmonte", { breakdown_id: id }, { origin: "desmonte", breakdown_id: id }, { onSaved: () => load() });
          return;
        }
        status.textContent = `Desmontando: ${b.step || "na fila"}… (desmonte #${id})`;
      }
      throw new Error("o desmonte demorou demais; veja em Desmontar Vídeo");
    } catch (e) {
      out.replaceChildren(h("div", { class: "text-bad small" }, e.message));
    } finally {
      refresh();
    }
  });

  return h("div", { class: "card bd-form" },
    h("div", { class: "card-label" }, "Criar fórmula"), text, h("div", { class: "ai-actions" }, btn, note), out);
}

export async function renderFormulas(main, context) {
  ctx = context;
  if (unsubEngine) { unsubEngine(); unsubEngine = null; }
  els = { active: h("div", { class: "fm-active-bar" }), grid: h("div") };
  fill(main,
    h("div", { class: "nf-summary muted" }, "Receitas de canal: formato, roteiro, voz, visual, thumb, título e CTAs. Use uma, adapte ao seu nicho ou crie a sua."),
    els.active, createSection(), els.grid);
  await loadActive();
  load();
}
