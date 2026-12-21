// Desmontar Vídeo: pede ao motor local e mostra o que ficou salvo em breakdowns.
import { supabase } from "../supabase.js";
import { h, s, fill, fmtCompact, fmtInt, fmtUsd, fmtDateTime, fmtClock, timeAgo } from "../dom.js";
import { engineRequest, onEngineChange } from "../engine.js";
import { generateFormula } from "../formula-view.js";
import { confirmCost } from "./wallet.js";
import { cloneVideoBtn } from "./niche-finder.js";

const PARTS = [
  ["roteiro", "Roteiro", "gancho 0–3s, escada de retenção, entrega final, CTAs, estrutura"],
  ["thumbs", "Thumbs", "composição, cores, texto, rosto e 5 prompts para o seu nicho"],
  ["titulos", "Títulos", "fórmulas que se repetem nos que mais performaram"],
  ["ritmo", "Ritmo", "cortes por minuto (baixa 10 min em 360p sem áudio, sem IA)"],
];
const PART_LABEL = Object.fromEntries(PARTS.map(([k, l]) => [k, l]));
const STATUS = { pendente: "Na fila", processando: "Processando", pronto: "Pronto", erro: "Erro" };
const TIPO = {
  pergunta_aberta: "Pergunta aberta", promessa: "Promessa", revelacao: "Revelação", virada: "Virada",
  cliffhanger: "Cliffhanger", prova: "Prova", contagem: "Contagem", outro: "Outro",
};

let ctx = null;
let pollTimer = null;
let unsubEngine = null;

function stopPolling() { clearTimeout(pollTimer); pollTimer = null; }

function dots(n) {
  return h("span", { class: "dots", "aria-label": `${n} de 5` }, [1, 2, 3, 4, 5].map((i) => h("span", { class: i <= n ? "on" : "" })));
}

function copyBtn(text, label = "Copiar") {
  const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, label);
  b.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); b.textContent = "Copiado ✓"; } catch { b.textContent = "Não copiou"; }
    setTimeout(() => { b.textContent = label; }, 1500);
  });
  return b;
}

// ======================= formulário + histórico =======================
async function renderHome(main) {
  const prefill = ctx.params.get("url") || (ctx.params.get("video") ? `https://www.youtube.com/watch?v=${ctx.params.get("video")}` : "");
  const url = h("input", { class: "nf-search", type: "url", placeholder: "Link de vídeo, Short ou canal do YouTube", value: prefill, "aria-label": "Link" });
  const checks = PARTS.map(([k, l, d]) => {
    const cb = h("input", { type: "checkbox", value: k, checked: true });
    return h("label", { class: "bd-part" }, cb, h("span", {}, h("strong", {}, l), h("span", { class: "muted small" }, ` · ${d}`)));
  });
  const nicheList = h("datalist", { id: "bd-niches" });
  const niche = h("input", { class: "nf-search", type: "text", maxlength: 200, list: "bd-niches", "aria-label": "Meu nicho",
    placeholder: "Meu nicho (opcional), ex.: documentários de história em PT-BR" });
  const btn = h("button", { class: "btn-gold ai-run", type: "button" }, "Desmontar");
  const status = h("div", { class: "ai-status small muted" });
  const engineNote = h("span", { class: "small" });
  const list = h("div", { class: "bd-list" }, h("div", { class: "nf-empty muted" }, "Carregando…"));

  unsubEngine = onEngineChange(({ online }) => {
    btn.disabled = !online;
    engineNote.className = `small ${online ? "text-ok" : "text-bad"}`;
    engineNote.textContent = online ? "Motor conectado." : "Motor desconectado: rode engine\\run.ps1 no seu PC para desmontar.";
  });

  btn.addEventListener("click", async () => {
    const parts = checks.map((l) => l.querySelector("input")).filter((c) => c.checked).map((c) => c.value);
    if (!url.value.trim()) { status.textContent = "Cole um link do YouTube."; return; }
    if (!parts.length) { status.textContent = "Escolha pelo menos uma parte."; return; }
    btn.disabled = true;
    status.className = "ai-status small muted";
    status.textContent = "Enviando para o motor…";
    try {
      await confirmCost({ label: `Desmontar vídeo (${parts.length} parte(s) com IA)`, category: "texto", estimateUsd: 0.03 * parts.length });
      const { data: { session } } = await supabase.auth.getSession();
      const { id } = await engineRequest("/desmontar", {
        method: "POST", token: session?.access_token,
        body: { url: url.value.trim(), parts, niche: niche.value.trim() || null },
      });
      location.hash = `#/desmontar-video?id=${id}`;
    } catch (e) {
      status.className = "ai-status small text-bad";
      status.textContent = e.message;
      btn.disabled = false;
    }
  });

  fill(main,
    h("div", { class: "card bd-form" },
      h("div", { class: "card-label" }, "Desmontar vídeo ou canal"),
      url,
      h("div", { class: "bd-parts" }, checks),
      niche, nicheList,
      h("div", { class: "ai-actions" }, btn, engineNote),
      h("p", { class: "muted small" },
        "Custo típico com IA: US$ 0,10 a 0,20 por vídeo com Roteiro + Thumbs + Títulos (Ritmo não usa IA). ",
        "Desmontar de novo o mesmo vídeo com o mesmo nicho sai do cache, sem custo. Leva de 1 a 3 minutos."),
      status),
    h("h2", { class: "ai-group-title" }, "Desmontes anteriores"),
    list);

  const { data } = await supabase.from("breakdowns")
    .select("id,title,channel_title,thumbnail_url,parts,status,step,niche,cost_usd,created_at,target_type").is("deleted_at", null)
    .order("created_at", { ascending: false }).limit(100);
  const rows = data || [];
  const niches = [...new Set(rows.map((r) => r.niche).filter(Boolean))];
  fill(nicheList, niches.map((n) => h("option", { value: n })));
  if (niches.length && !niche.value) niche.placeholder = `Meu nicho (opcional) · último: ${niches[0]}`;
  fill(list, rows.length ? rows.map(historyItem) : h("div", { class: "nf-empty muted" }, "Nenhum desmonte ainda."));
}

function historyItem(r) {
  return h("a", { class: "bd-item", href: `#/desmontar-video?id=${r.id}` },
    r.thumbnail_url ? h("img", { src: r.thumbnail_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }) : h("div", { class: "bd-noimg" }),
    h("div", { class: "bd-item-body" },
      h("div", { class: "bd-item-title" }, r.title || "(carregando…)"),
      h("div", { class: "muted small" },
        [r.target_type === "channel" ? "Canal" : r.channel_title, r.parts.map((p) => PART_LABEL[p]).join(" · "), r.niche && `nicho: ${r.niche}`]
          .filter(Boolean).join(" · ")),
      h("div", { class: "small" },
        h("span", { class: `bd-status st-${r.status}` }, STATUS[r.status] || r.status),
        r.step ? h("span", { class: "muted" }, ` · ${r.step}`) : null,
        h("span", { class: "muted" }, ` · ${timeAgo(r.created_at, { withHours: true })}`),
        Number(r.cost_usd) > 0 ? h("span", { class: "muted" }, ` · ${fmtUsd(Number(r.cost_usd))}`) : null)));
}

// ======================= detalhe =======================
async function renderDetail(main, id) {
  const { data: b, error } = await supabase.from("breakdowns").select("*").eq("id", id).maybeSingle();
  if (error || !b) {
    fill(main, h("div", { class: "nf-empty text-bad" }, error?.message || "Desmonte não encontrado."), backLink());
    return;
  }
  const running = b.status === "processando" || b.status === "pendente";
  const result = b.result || {};
  const ytUrl = b.video_id ? `https://www.youtube.com/watch?v=${b.video_id}` : b.source_url;
  const formulaBox = h("div", { class: "fm-from-bd" });
  const hasAI = ["roteiro", "thumbs", "titulos"].some((p) => result[p]?.output);
  const toFormula = b.status === "pronto" && hasAI && h("button", { class: "btn-gold", type: "button" }, "Virar fórmula");
  toFormula && toFormula.addEventListener("click", () => {
    stopPolling();
    generateFormula(formulaBox, "formula_de_desmonte", { breakdown_id: b.id },
      { origin: "desmonte", breakdown_id: b.id, niche: b.niche || null });
  });

  fill(main,
    backLink(),
    h("div", { class: "card bd-head" },
      b.thumbnail_url && h("a", { href: ytUrl, target: "_blank", rel: "noopener noreferrer" },
        h("img", { class: "bd-head-img", src: b.thumbnail_url, alt: "", referrerpolicy: "no-referrer" })),
      h("div", { class: "bd-head-body" },
        h("h2", { class: "bd-title" }, b.title || b.source_url),
        h("div", { class: "muted small" },
          [b.channel_title, b.metadata?.video?.duration_s && fmtClock(b.metadata.video.duration_s),
            b.metadata?.video?.views != null && `${fmtCompact(b.metadata.video.views)} views`,
            b.niche && `nicho: ${b.niche}`].filter(Boolean).join(" · ")),
        h("div", { class: "small" },
          h("span", { class: `bd-status st-${b.status}` }, STATUS[b.status]),
          running && h("span", { class: "muted" }, ` · ${b.step || "aguardando"}…`),
          b.error && h("span", { class: "text-bad" }, ` · ${b.error}`),
          h("span", { class: "muted" }, ` · ${fmtDateTime(b.created_at)} · custo ${fmtUsd(Number(b.cost_usd))}`)),
        h("div", { class: "bd-head-actions" },
          toFormula,
          b.video_id && cloneVideoBtn(b.video_id, "btn-ghost"),
          h("a", { class: "btn-ghost", href: ytUrl, target: "_blank", rel: "noopener noreferrer" }, "Abrir no YouTube"),
          removeButton(b.id)))),
    formulaBox,
    b.parts.map((p) => section(p, result[p], b, running)));

  stopPolling();
  if (running) pollTimer = setTimeout(() => { if (location.hash.includes(`id=${id}`)) renderDetail(main, id); }, 3000);
}

function backLink() {
  return h("a", { class: "link-gold small bd-back", href: "#/desmontar-video" }, "← Voltar para Desmontar Vídeo");
}

function removeButton(id) {
  const btn = h("button", { class: "btn-ghost si-remove", type: "button" }, "Mover para a Lixeira");
  let armed = null;
  btn.addEventListener("click", async () => {
    if (!armed) {
      btn.textContent = "Confirmar";
      btn.classList.add("armed");
      armed = setTimeout(() => { armed = null; btn.textContent = "Mover para a Lixeira"; btn.classList.remove("armed"); }, 4000);
      return;
    }
    // vai para a Lixeira (reversível); o banco recusa se a análise estiver em andamento
    const { data: lx, error } = await supabase.rpc("item_lixeira", { p_tipo: "desmonte", p_ids: [id], p_lixeira: true });
    const recusa = error?.message || lx?.recusados?.[0]?.motivo;
    if (recusa) { btn.textContent = `Não dá: ${recusa}`; return; }
    location.hash = "#/desmontar-video";
  });
  return btn;
}

function partMeta(r) {
  if (!r || r.error) return null;
  if (r.from_cache) return h("span", { class: "text-ok small" }, "do cache · sem custo");
  if (Number(r.cost_usd) > 0) return h("span", { class: "muted small" }, fmtUsd(Number(r.cost_usd)));
  return h("span", { class: "muted small" }, "sem IA");
}

function section(part, r, b, running) {
  let body;
  if (!r) body = h("p", { class: "muted" }, running ? "Aguardando…" : "Não processado.");
  else if (r.error) body = h("p", { class: "text-bad" }, r.error);
  else if (part === "roteiro") body = roteiro(r.output, b);
  else if (part === "thumbs") body = thumbs(r.output);
  else if (part === "titulos") body = titulos(r.output, b);
  else body = ritmo(r.output);
  return h("section", { class: "card bd-section" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, PART_LABEL[part]), partMeta(r)),
    body);
}

// ---------- Roteiro ----------
function roteiro(o, b) {
  const ti = b.transcript_info || {};
  return [
    h("p", {}, o.resumo),
    h("div", { class: "bd-hook" },
      h("div", { class: "card-label" }, "Gancho 0–3s"),
      h("blockquote", { class: "ai-hook" }, `“${o.gancho.texto}”`),
      h("p", { class: "ai-text" }, h("strong", {}, "Técnica: "), o.gancho.tecnica, " · ", dots(o.gancho.nota)),
      h("p", { class: "ai-text" }, o.gancho.por_que_prende)),
    h("div", { class: "card-label" }, "Escada de retenção"),
    h("ol", { class: "bd-ladder" }, o.escada_retencao.map((d) =>
      h("li", {}, h("span", { class: "bd-time" }, d.tempo), h("span", { class: "pill" }, TIPO[d.tipo] || d.tipo), " ", d.gancho))),
    h("div", { class: "bd-two" },
      h("div", {},
        h("div", { class: "card-label" }, "Entrega final"),
        h("p", { class: "ai-text" }, h("span", { class: "bd-time" }, o.entrega_final.tempo), o.entrega_final.descricao),
        h("p", { class: `small ${o.entrega_final.cumpre_promessa ? "text-ok" : "text-bad"}` },
          o.entrega_final.cumpre_promessa ? "✓ Cumpre a promessa. " : "✕ Não cumpre totalmente a promessa. ", o.entrega_final.comentario)),
      h("div", {},
        h("div", { class: "card-label" }, "CTA explícito"),
        o.cta_explicito.length
          ? h("ul", { class: "ai-list" }, o.cta_explicito.map((c) => h("li", {}, h("span", { class: "bd-time" }, c.tempo), c.texto)))
          : h("p", { class: "muted small" }, "Nenhum."),
        h("div", { class: "card-label" }, "CTA oculto"),
        o.cta_oculto.length
          ? h("ul", { class: "ai-list" }, o.cta_oculto.map((c) => h("li", {}, h("span", { class: "bd-time" }, c.tempo), c.descricao)))
          : h("p", { class: "muted small" }, "Nenhum."))),
    h("div", { class: "card-label" }, "Estrutura"),
    h("div", { class: "calc-table-wrap" }, h("table", { class: "calc-table bd-table" },
      h("thead", {}, h("tr", {}, ["Trecho", "Bloco", "Função"].map((t) => h("th", {}, t)))),
      h("tbody", {}, o.estrutura.map((e) => h("tr", {}, h("td", {}, `${e.inicio}–${e.fim}`), h("td", {}, e.bloco), h("td", {}, e.funcao)))))),
    h("div", { class: "card-label" }, "Ritmo"),
    h("p", { class: "ai-text" },
      ti.words_per_minute ? h("strong", {}, `${fmtInt(Math.round(ti.words_per_minute))} palavras/min · `) : null, o.ritmo.comentario),
    h("div", { class: "card-label" }, "Lições"),
    h("ul", { class: "ai-list" }, o.licoes.map((l) => h("li", {}, l))),
    h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Esqueleto para o seu nicho"), copyBtn(o.esqueleto_para_meu_nicho)),
    h("pre", { class: "bd-pre" }, o.esqueleto_para_meu_nicho),
    b.transcript && h("details", { class: "ai-why" },
      h("summary", {}, `Legenda usada (${ti.kind === "manual" ? "manual" : "automática"}, ${ti.lang || "?"}${ti.truncated ? ", cortada no meio por tamanho" : ""})`),
      h("pre", { class: "bd-pre bd-transcript" }, b.transcript)),
  ];
}

// ---------- Thumbs ----------
function thumbs(o) {
  return [
    h("p", {}, o.padrao_geral),
    h("div", { class: "nf-grid bd-thumbs" }, o.thumbs.map((t) => h("article", { class: "ai-card" },
      h("a", { href: `https://www.youtube.com/watch?v=${encodeURIComponent(t.video_id)}`, target: "_blank", rel: "noopener noreferrer" },
        h("img", { class: "bd-thumb", src: `https://i.ytimg.com/vi/${encodeURIComponent(t.video_id)}/hqdefault.jpg`, alt: "", loading: "lazy", referrerpolicy: "no-referrer" })),
      h("div", { class: "small" }, "Clique: ", dots(t.nota_clique)),
      h("p", { class: "ai-text" }, h("strong", {}, "Composição: "), t.composicao),
      h("div", { class: "bd-colors" }, t.cores.map((c) => {
        const hex = (c.match(/#[0-9a-fA-F]{6}/) || [])[0];
        return h("span", { class: "bd-color" }, hex && h("span", { class: "bd-swatch", style: `background:${hex}` }), c);
      })),
      h("p", { class: "ai-text" }, h("strong", {}, "Texto: "), t.texto.tem_texto ? `“${t.texto.conteudo}” (${t.texto.palavras} palavras)` : "sem texto"),
      h("p", { class: "ai-text" }, h("strong", {}, "Rosto: "), t.rosto.tem_rosto ? t.rosto.expressao : "sem rosto"),
      h("p", { class: "ai-text" }, h("strong", {}, "Curiosidade: "), t.elemento_curiosidade)))),
    h("div", { class: "card-label" }, "Prompts de thumb para o seu nicho"),
    h("div", { class: "bd-prompts" }, o.prompts.map((p) => h("div", { class: "bd-prompt" },
      h("div", { class: "bd-section-head" }, h("strong", {}, p.titulo_video_exemplo), copyBtn(p.prompt_en, "Copiar prompt")),
      h("p", { class: "ai-text muted" }, p.descricao_pt),
      h("pre", { class: "bd-pre" }, p.prompt_en),
      h("p", { class: "small" }, "Texto na thumb: ", h("strong", {}, p.texto_na_thumb))))),
  ];
}

// ---------- Títulos ----------
function titulos(o, b) {
  const p = o.padroes;
  return [
    h("div", { class: "nf-grid ai-grid" }, o.formulas.map((f) => h("article", { class: "ai-card" },
      h("div", { class: "ai-card-head" }, h("span", { class: "pill" }, `${f.frequencia}×`)),
      h("h3", { class: "ai-title" }, f.nome),
      h("pre", { class: "bd-pre" }, f.estrutura),
      h("ul", { class: "ai-list muted" }, f.exemplos.slice(0, 4).map((e) => h("li", {}, e))),
      h("p", { class: "ai-text" }, f.por_que_funciona)))),
    h("p", { class: "ai-text" },
      h("strong", {}, "Padrões: "), `~${p.tamanho_medio_caracteres} caracteres · números: ${p.numeros} · ${p.maiusculas_emoji}`),
    h("p", { class: "ai-text" }, h("strong", {}, "Palavras-gatilho: "), p.palavras_gatilho.join(", ")),
    h("div", { class: "card-label" }, "10 títulos para o seu nicho"),
    h("ul", { class: "bd-titles" }, o.titulos_para_meu_nicho.map((t) => h("li", {}, h("span", {}, t), saveTitleBtn(t, b)))),
  ];
}

function saveTitleBtn(title, b) {
  const btn = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar ideia");
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const { error } = await supabase.from("saved_ideas").insert({
      title, source: "desmontar", status: "nova",
      note: `Título gerado ao desmontar: ${b.title || b.source_url}\n${b.source_url}${b.niche ? `\nNicho: ${b.niche}` : ""}`,
    });
    btn.textContent = error ? "Erro" : "✓ Salva";
  });
  return btn;
}

// ---------- Ritmo ----------
function ritmo(c) {
  const W = 640, H = 120, P = 18;
  const max = Math.max(1, ...c.buckets);
  const bw = (W - 2 * P) / c.buckets.length;
  const chart = s("svg", { class: "bd-chart", viewBox: `0 0 ${W} ${H + 18}`, role: "img",
    "aria-label": `Cortes a cada ${c.bucket_s} segundos` },
  c.buckets.map((n, i) => {
    const bh = (n / max) * (H - P);
    return s("g", {},
      s("rect", { x: P + i * bw + 2, y: H - bh, width: Math.max(1, bw - 4), height: bh, rx: 2, class: i === 0 ? "bar-hook" : "bar" },
        s("title", {}, `${fmtClock(i * c.bucket_s)}–${fmtClock((i + 1) * c.bucket_s)}: ${n} cortes`)),
      i % 2 === 0 && s("text", { x: P + i * bw + bw / 2, y: H + 14, "text-anchor": "middle", class: "bar-label" }, fmtClock(i * c.bucket_s)));
  }));
  const stat = (v, l) => h("div", {}, h("div", { class: "ch-stat-value" }, v), h("div", { class: "ch-stat-label" }, l));
  return [
    h("div", { class: "calc-stats" },
      stat(c.cuts_per_min ?? "—", "cortes/min"),
      stat(c.avg_shot_s != null ? `${String(c.avg_shot_s).replace(".", ",")}s` : "—", "cena média"),
      stat(c.first30_cuts_per_min, "cortes/min nos 30s iniciais"),
      stat(c.rest_cuts_per_min, "cortes/min no resto")),
    chart,
    h("p", { class: "muted small" },
      `${c.cuts} cortes em ${fmtClock(c.analyzed_s)} analisados`,
      c.video_duration_s > c.analyzed_s ? ` (de ${fmtClock(c.video_duration_s)}; só os primeiros 10 min)` : "",
      ` · baixados ${c.downloaded_mb} MB em 360p sem áudio, já apagados · limiar de cena ${c.scene_threshold}.`),
  ];
}

// ======================= entrada =======================
export function renderBreakdown(main, context) {
  ctx = context;
  stopPolling();
  if (unsubEngine) { unsubEngine(); unsubEngine = null; }
  const id = Number(ctx.params.get("id"));
  if (id > 0) renderDetail(main, id);
  else renderHome(main);
}
