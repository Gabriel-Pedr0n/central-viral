// Laboratório de Clonagem (Fase 2): Ficha DNA do vídeo e Plano de canal PT-BR.
// Clonar = extrair o FORMATO e produzir algo original em PT-BR. Toda chamada paga passa pela Carteira.
import { supabase } from "../supabase.js";
import { h, fill, fmtCompact, fmtInt, fmtClock, fmtUsd, timeAgo, detalhes } from "../dom.js";
import { categoryLabel, flagImg } from "../labels.js";
import { engineRequest } from "../engine.js";
import { callAIPayload } from "../ai.js";
import { confirmCost } from "./wallet.js";
import { fmtAge } from "./niche-finder.js";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
const EST = { ficha: 0.10, ideias: 0.03, formula: 0.03, canal: 0.35 };
let poll = null;

const token = async () => (await supabase.auth.getSession()).data.session?.access_token;
const engine = async (path, opts = {}) => engineRequest(path, { ...opts, token: await token() });
const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };

const SECTIONS = [
  ["ideia_angulo", "Ideia e ângulo"], ["estrutura", "Estrutura"], ["ritmo", "Ritmo"], ["roteiro", "Roteiro"],
  ["estetica", "Estética"], ["modelos_3d_objetos", "Modelos 3D e objetos"], ["personagens", "Personagens"],
  ["ambiente_atmosfera", "Ambiente e atmosfera"], ["tipografia", "Tipografia"], ["efeitos_visuais", "Efeitos visuais"],
  ["audio", "Áudio"], ["thumbnail", "Thumbnail"], ["titulo", "Título"], ["como_nao_copiar", "O que NÃO copiar"],
];
const LABEL = (k) => k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

function valueView(v) {
  if (v == null || v === "") return h("span", { class: "muted" }, "—");
  if (Array.isArray(v)) return v.length ? h("ul", { class: "ai-list small" }, v.map((x) => h("li", {}, typeof x === "object" ? valueView(x) : String(x)))) : h("span", { class: "muted" }, "—");
  if (typeof v === "object") return h("div", { class: "lab-kv" }, Object.entries(v).map(([k, x]) => h("div", {}, h("strong", {}, `${LABEL(k)}: `), valueView(x))));
  return h("span", {}, String(v));
}

/** Seção da Ficha: leitura + "Editar" (JSON da seção), salvando no banco. */
function sectionCard(row, key, title) {
  const body = h("div", {}, valueView(row.sheet?.[key]));
  const edit = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Editar");
  const m = h("span", { class: "small" });
  edit.addEventListener("click", () => {
    const ta = h("textarea", { class: "si-note", rows: 10 });
    const cur = row.sheet?.[key];
    ta.value = typeof cur === "string" ? cur : JSON.stringify(cur ?? null, null, 2);
    const save = h("button", { class: "btn-gold bd-copy", type: "button" }, "Salvar seção");
    save.addEventListener("click", async () => {
      let v;
      if (typeof row.sheet?.[key] === "string") v = ta.value.trim();
      else { try { v = JSON.parse(ta.value); } catch { m.className = "small text-bad"; m.textContent = "JSON inválido"; return; } }
      const sheet = { ...row.sheet, [key]: v };
      const { data, error } = await supabase.from("dna_sheets").update({ sheet }).eq("id", row.id).select("id");
      if (error || !data?.length) { m.className = "small text-bad"; m.textContent = error?.message || "não gravou"; return; }
      row.sheet = sheet;
      fill(body, valueView(v));
      m.className = "small text-ok"; m.textContent = "salvo ✓";
    });
    fill(body, ta, h("div", { class: "ai-actions" }, save));
  });
  return h("details", { class: "card lab-sec", open: ["ideia_angulo", "estrutura", "ritmo", "estetica", "como_nao_copiar"].includes(key) },
    h("summary", { class: "card-label" }, title, " ", key === "ritmo" ? who("code") : who("ai")),
    body, h("div", { class: "ai-actions" }, edit, m));
}

function metricsCard(mt) {
  if (!mt) return null;
  const items = [
    ["Duração", mt.duracao_s != null ? fmtClock(mt.duracao_s) : null], ["Cortes/min", mt.cortes_por_minuto],
    ["Cena média", mt.duracao_media_cena_s != null ? `${mt.duracao_media_cena_s}s` : null], ["Cortes/min nos 30 s iniciais", mt.cortes_por_minuto_0_30s],
    ["Palavras/min", mt.palavras_por_minuto], ["Transcrição", mt.transcricao], ["Quadros analisados", mt.quadros_enviados],
  ].filter(([, v]) => v != null);
  return detalhes("Métricas medidas (cortes, ritmo, quadros)", h("div", { class: "card" }, h("div", { class: "card-label" }, "Medido pelo sistema ", who("code")),
    h("div", { class: "ch-stats" }, items.map(([l, v]) => h("div", { class: "ch-stat" }, h("div", { class: "ch-stat-value" }, String(v)), h("div", { class: "ch-stat-label" }, l))))));
}

// Análise "processando" sem andar há mais de 30 min: o motor foi fechado no meio (a fila roda dentro dele).
const PARADA_MIN = 30;
const parada = (row) => row?.status === "processando" && row.updated_at && Date.now() - new Date(row.updated_at).getTime() > PARADA_MIN * 60000;
function paradaBox(row, reload) {
  if (!parada(row)) return "";
  const horas = Math.round((Date.now() - new Date(row.updated_at).getTime()) / 36e5);
  const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Marcar como erro (sem custo)");
  const m = h("span", { class: "small" });
  b.addEventListener("click", async () => {
    b.disabled = true;
    const { error } = await supabase.from("dna_sheets").update({ status: "erro", step: null,
      error: "interrompida: o motor foi fechado ou reiniciado no meio da análise. Refazer pede confirmação de custo." })
      .eq("id", row.id).eq("status", "processando").select("id");
    if (error) { m.className = "small text-bad"; m.textContent = ` ${error.message}`; b.disabled = false; } else reload();
  });
  return h("div", { class: "pd-gate small text-warn" },
    `⚠ Análise parada há ${horas < 1 ? "menos de 1" : horas} h${row.step ? ` (no passo “${row.step}”)` : ""}: o motor provavelmente foi fechado no meio. Nada foi refeito nem cobrado. `, b, m);
}

function policy() {
  return h("div", { class: "card settings-card" },
    h("div", { class: "card-label" }, "Política de originalidade"),
    h("p", { class: "small muted" },
      "Clonar = extrair o formato (ideia, estrutura, ritmo, estética, técnica) e produzir uma versão original em PT-BR: ",
      "roteiro novo com palavras próprias, visual feito por nós e narração própria. Tradução/dublagem não é um modo do sistema. ",
      "O vídeo e os quadros da referência são apagados depois da análise; a transcrição fica só no motor local, para o medidor de originalidade."));
}

async function latestSheet(col, val) {
  const { data } = await supabase.from("dna_sheets").select("*").eq(col, val).eq("kind", col === "video_id" ? "video" : "canal")
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

function schedule(fn) { clearTimeout(poll); poll = setTimeout(fn, 4000); }

// ======================= vídeo =======================
async function renderVideo(main, video) {
  const row = await latestSheet("video_id", video);
  const { data: v } = await supabase.from("videos").select("id,title,thumbnail_url,duration_s,is_short,published_at,view_count,channel_id").eq("id", video).maybeSingle();
  const { data: ch } = v?.channel_id
    ? await supabase.from("channel_metrics").select("id,title,age_days").eq("id", v.channel_id).maybeSingle() : { data: null };
  const url = `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`;
  const m = msgBox();
  const gen = h("button", { class: "btn-gold btn-primary", type: "button" }, row?.status === "pronto" ? "Gerar a Ficha de novo" : `Gerar Ficha DNA (~${fmtUsd(EST.ficha)})`);
  gen.disabled = row?.status === "processando" && !parada(row);
  gen.addEventListener("click", async () => {
    gen.disabled = true;
    try {
      await confirmCost({ label: "Ficha DNA do vídeo (32 quadros + transcrição; tradução só para o medidor)", category: "texto", estimateUsd: EST.ficha, always: true });
      await engine("/laboratorio/video", { method: "POST", body: { video_id: video } });
      renderVideo(main, video);
    } catch (e) { say(m, e.message, true); gen.disabled = false; }
  });

  const head = h("div", { class: "card bd-head" },
    h("a", { href: url, target: "_blank", rel: "noopener noreferrer" },
      h("img", { class: "bd-head-img", src: v?.thumbnail_url || `https://i.ytimg.com/vi/${encodeURIComponent(video)}/hqdefault.jpg`, alt: "", referrerpolicy: "no-referrer" })),
    h("div", { class: "bd-head-body" },
      h("div", { class: "card-label" }, "Referência: vídeo"),
      h("h2", { class: "bd-title" }, row?.title || v?.title || video),
      h("div", { class: "muted small" }, [row?.channel_title || ch?.title, v?.is_short && "Short",
        v?.view_count != null && `${fmtCompact(v.view_count)} views`, v?.published_at && timeAgo(v.published_at),
        ch?.age_days != null && `canal criado há ${fmtAge(ch.age_days)}`].filter(Boolean).join(" · ")),
      h("div", { class: "bd-head-actions" }, gen,
        h("a", { class: "btn-ghost", href: url, target: "_blank", rel: "noopener noreferrer" }, "Abrir no YouTube"),
        ch && h("a", { class: "btn-ghost", href: `#/laboratorio-de-clonagem?canal=${encodeURIComponent(ch.id)}` }, "Clonar o canal")),
      row && h("div", { class: "small" }, `Ficha: ${row.status}`, row.step ? ` · ${row.step}…` : "",
        row.error ? h("span", { class: "text-bad" }, ` · ${row.error}`) : "", ` · custo ${fmtUsd(Number(row.cost_usd))}`),
      paradaBox(row, () => renderVideo(main, video)), m));

  if (row?.status === "processando" && !parada(row)) schedule(() => location.hash.includes(video) && renderVideo(main, video));
  if (row?.status !== "pronto") { fill(main, head, policy()); return; }

  fill(main, head, metricsCard(row.metrics),
    h("h2", { class: "ai-group-title" }, "Ficha DNA ", h("span", { class: "small muted" }, "(editável; a IA descreve o estilo, não copia)")),
    SECTIONS.map(([k, t]) => sectionCard(row, k, t)),
    ideasCard(row), policy());
}

function ideasCard(row) {
  const box = h("div");
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, row.ideas ? "Gerar de novo" : `Criar versão original PT-BR: 5 ideias (~${fmtUsd(EST.ideias)})`);
  gen.addEventListener("click", async () => {
    gen.disabled = true; say(m, "Pensando em 5 ideias novas no mesmo formato…");
    try {
      const res = await callAIPayload("dna_ideias", { sheet_id: row.id }, { force: !!row.ideas });
      if (res.status === "recusado") throw new Error("recusado pela IA");
      const ideas = res.output.ideias;
      await supabase.from("dna_sheets").update({ ideas, cost_usd: Number(row.cost_usd) + Number(res.cost_usd || 0) }).eq("id", row.id).select("id");
      row.ideas = ideas; say(m, res.from_cache ? "Do cache (sem custo)." : `Custo: ${fmtUsd(res.cost_usd)}`);
      fill(box, ideasList(row));
    } catch (e) { say(m, e.message, true); }
    gen.disabled = false;
  });
  if (row.ideas) fill(box, ideasList(row));
  return h("section", { class: "card" }, h("div", { class: "card-label" }, "Versão original PT-BR ", who("ai")),
    h("div", { class: "ai-actions" }, gen), m, box);
}

function ideasList(row) {
  return h("ol", { class: "lab-ideas" }, row.ideas.map((i) => {
    const m = msgBox();
    const go = h("button", { class: "btn-gold bd-copy", type: "button" }, `Criar produção com esta ideia (~${fmtUsd(EST.formula)})`);
    go.addEventListener("click", async () => {
      go.disabled = true; say(m, "Montando a fórmula a partir da Ficha…");
      try {
        const { data: { session } } = await supabase.auth.getSession();
        const f = (await callAIPayload("dna_formula", { sheet_id: row.id, idea: i })).output;
        const { data: fm, error: e1 } = await supabase.from("formulas").insert({
          user_id: session.user.id, name: f.name.slice(0, 120), kind: f.kind, origin: "desmonte",
          target_duration_s: Math.min(Math.max(f.target_duration_s || 60, 5), 14400), duration_label: (f.duration_label || "").slice(0, 40),
          effort_level: f.effort_level, description: f.description.slice(0, 2000), recipe: f.recipe,
        }).select("id").single();
        if (e1) throw e1;
        const { data: idea, error: e2 } = await supabase.from("saved_ideas").insert({
          title: i.titulo.slice(0, 500), source: "laboratorio", status: "em_producao",
          note: `${i.premissa}\nGancho: ${i.gancho}\nAdaptação BR: ${i.adaptacao_brasil}\nDiferença da referência: ${i.diferenca_da_referencia}`.slice(0, 5000),
        }).select("id").single();
        if (e2) throw e2;
        const est = row.sheet?.estetica;
        const style = (typeof est === "string" ? est : [est?.estilo_visual, (est?.paleta || []).join(", "), est?.contraste].filter(Boolean).join("; ")).slice(0, 3000);
        const { data: pr, error: e3 } = await supabase.from("productions").insert({
          user_id: session.user.id, idea_id: idea.id, formula_id: fm.id, title: i.titulo.slice(0, 300), dna_sheet_id: row.id,
          style_block: style || null, visual_mode: "imagens",
        }).select("id").single();
        if (e3) throw e3;
        location.hash = `#/producao?id=${pr.id}`;
      } catch (e) { say(m, e.message, true); go.disabled = false; }
    });
    return h("li", { class: "card" },
      h("strong", {}, i.titulo), h("p", { class: "small" }, i.premissa),
      h("p", { class: "small" }, h("strong", {}, "Gancho: "), i.gancho),
      h("p", { class: "small muted" }, h("strong", {}, "Adaptação ao Brasil: "), i.adaptacao_brasil),
      h("p", { class: "small muted" }, h("strong", {}, "Por que funciona: "), i.por_que_funciona),
      h("p", { class: "small muted" }, h("strong", {}, "Diferença da referência: "), i.diferenca_da_referencia),
      h("div", { class: "ai-actions" }, go), m);
  }));
}

// ======================= canal =======================
async function renderChannel(main, canal) {
  const row = await latestSheet("channel_id", canal);
  const { data: c } = await supabase.from("channel_metrics")
    .select("id,title,thumbnail_url,lang,yt_category,subscriber_count,hidden_subscriber_count,view_count,video_count,age_days,views_per_day")
    .eq("id", canal).maybeSingle();
  const url = `https://www.youtube.com/channel/${encodeURIComponent(canal)}`;
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, row?.status === "pronto" ? "Gerar o plano de novo" : `Gerar Plano de canal PT-BR (~${fmtUsd(EST.canal)})`);
  gen.disabled = row?.status === "processando" && !parada(row);
  gen.addEventListener("click", async () => {
    gen.disabled = true;
    try {
      await confirmCost({ label: "Plano de canal PT-BR (3 fichas resumidas + plano)", category: "texto", estimateUsd: EST.canal, always: true });
      await engine("/laboratorio/canal", { method: "POST", body: { channel_id: canal } });
      renderChannel(main, canal);
    } catch (e) { say(m, e.message, true); gen.disabled = false; }
  });
  const head = h("div", { class: "card bd-head" },
    c?.thumbnail_url && h("img", { class: "bd-head-img", src: c.thumbnail_url, alt: "", referrerpolicy: "no-referrer" }),
    h("div", { class: "bd-head-body" },
      h("div", { class: "card-label" }, "Referência: canal"),
      h("h2", { class: "bd-title" }, c?.title || row?.title || canal, " ", c && flagImg(c.lang)),
      c && h("div", { class: "muted small" }, [categoryLabel(c.yt_category),
        c.hidden_subscriber_count ? "inscritos ocultos" : `${fmtCompact(c.subscriber_count)} inscritos`,
        `${fmtCompact(c.view_count)} views`, `${fmtInt(c.video_count)} vídeos`, c.age_days != null && `criado há ${fmtAge(c.age_days)}`,
        c.views_per_day != null && `${fmtCompact(c.views_per_day)} views/dia`].filter(Boolean).join(" · ")),
      h("div", { class: "bd-head-actions" }, gen, h("a", { class: "btn-ghost", href: url, target: "_blank", rel: "noopener noreferrer" }, "Abrir no YouTube")),
      row && h("div", { class: "small" }, `Plano: ${row.status}`, row.step ? ` · ${row.step}…` : "",
        row.error ? h("span", { class: "text-bad" }, ` · ${row.error}`) : "", ` · custo ${fmtUsd(Number(row.cost_usd))}`),
      paradaBox(row, () => renderChannel(main, canal)), m));
  if (row?.status === "processando" && !parada(row)) schedule(() => location.hash.includes(canal) && renderChannel(main, canal));
  if (row?.status !== "pronto") { fill(main, head, policy()); return; }
  const p = row.sheet;
  const comp = row.metrics?.concorrencia_pt || {};
  fill(main, head,
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Análise do canal de referência ", who("ai")), valueView(p.analise)),
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Proposta de canal brasileiro original ", who("ai")), valueView(p.proposta_ptbr),
      h("p", { class: "small muted" }, "Salvo em Meus Canais como “planejado”. ", h("a", { class: "link-gold", href: "#/producao" }, "Ver em Produção → Meus canais"))),
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Concorrência no Brasil (Niche Finder) ", who("code")),
      Object.keys(comp).length ? h("ul", { class: "ai-list small" }, Object.entries(comp).map(([k, x]) =>
        h("li", {}, `${LABEL(k)} (${x.valor}): ${fmtInt(x.canais_pt)} canais em PT, média ${fmtCompact(x.views_dia_media)} views/dia`, x.top3?.length ? ` · ex.: ${x.top3.join(", ")}` : "")))
        : h("p", { class: "small muted" }, "Canal fora do catálogo: sem cruzamento.")),
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Risco de monetização por nicho ", who("ai")),
      p.riscos_monetizacao?.length
        ? h("ul", { class: "ai-list small" }, [...p.riscos_monetizacao].sort((a, b) => ["baixo", "medio", "alto"].indexOf(a.risco) - ["baixo", "medio", "alto"].indexOf(b.risco))
          .map((r) => h("li", {}, h("strong", { class: r.risco === "alto" ? "text-bad" : r.risco === "baixo" ? "text-ok" : "" }, `Risco ${r.risco === "medio" ? "médio" : r.risco}`), ` · ${r.nicho} — ${r.motivo}`)))
        : h("p", { class: "small muted" }, "Plano gerado antes da Fase 5: gere de novo para ver o risco de monetização.")),
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Estilo visual do canal ", who("ai")), valueView(p.estilo_visual)),
    h("section", { class: "card" }, h("div", { class: "card-label" }, `20 ideias `, who("ai")),
      h("ol", { class: "ai-list small" }, (p.ideias || []).map((i) => h("li", {}, h("strong", {}, i.titulo), ` (${i.formato === "shorts" ? "Short" : "longo"}) — ${i.angulo}`)))),
    h("section", { class: "card" }, h("div", { class: "card-label" }, "Calendário de 4 semanas ", who("ai")),
      h("ul", { class: "ai-list small" }, (p.calendario || []).map((d) => h("li", {}, `Semana ${d.semana}, ${d.dia}: ${d.ideia} (${d.formato === "shorts" ? "Short" : "longo"})`)))),
    policy());
}

// ======================= entrada =======================
export async function renderLab(main, ctx) {
  clearTimeout(poll);
  const video = ctx.params?.get("video");
  const canal = ctx.params?.get("canal");
  fill(main, h("div", { class: "nf-empty muted" }, "Carregando…"));
  if (video && VIDEO_ID.test(video)) return renderVideo(main, video);
  if (canal && CHANNEL_ID.test(canal)) return renderChannel(main, canal);
  const { data: rows } = await supabase.from("dna_sheets").select("id,kind,video_id,channel_id,title,status,cost_usd,created_at,updated_at").is("deleted_at", null)
    .order("created_at", { ascending: false }).limit(30);
  fill(main,
    h("div", { class: "card soon" },
      h("h2", {}, "Laboratório de Clonagem"),
      h("p", { class: "muted" }, "Escolha uma referência pelos botões “Clonar canal” ou “Clonar vídeo” no Niche Finder, em Recentes bombando, Vídeos Virais, Ideias Salvas ou Desmontar Vídeo.")),
    (rows || []).length ? h("div", { class: "card" }, h("div", { class: "card-label" }, "Análises feitas"),
      h("ul", { class: "ai-list small" }, rows.map((r) => h("li", {},
        h("a", { class: "link-gold", href: `#/laboratorio-de-clonagem?${r.kind === "video" ? `video=${r.video_id}` : `canal=${r.channel_id}`}` },
          `${r.kind === "video" ? "Ficha DNA" : "Plano de canal"}: ${r.title || r.video_id || r.channel_id}`),
        ` · ${parada(r) ? "parada (o motor foi fechado no meio)" : r.status} · ${fmtUsd(Number(r.cost_usd))} · ${timeAgo(r.created_at)}`)))) : null,
    policy());
}
