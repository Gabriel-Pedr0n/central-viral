// Fase 5B.3: Fila de postagem e Mural de Resultados.
// - Só entra na fila produção com o Selo aprovado (o banco confere de novo por gatilho).
// - Horário sugerido por código (post_suggest_time): canal -> nicho ("fraca") -> 18h, sempre com a origem.
// - Postagem é manual: você cola o endereço do vídeo e o banco valida o id. O coletor lê os números 2x/dia por 90 dias.
import { supabase } from "../supabase.js";
import { h, fill, fmtDateTime, fmtInt, detalhes } from "../dom.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const STATUS = { pronto: "Pronto", agendado: "Agendado", postado: "Postado", cancelado: "Cancelado" };
const ORIGEM = { canal: "do seu canal", nicho: "do nicho (fraca)", padrao: "padrão" };

const friendly = (msg) => (/post_queue_one_active/.test(msg) ? "esta produção já está na fila" : msg);

// datetime-local <-> ISO (horário do navegador)
const toLocal = (iso) => { if (!iso) return ""; const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const fromLocal = (v) => (v ? new Date(v).toISOString() : null);

/** Botão "Adicionar à fila" usado na etapa do Selo da produção. */
export async function addToQueue(pr) {
  const { data: sug, error: e1 } = await supabase.rpc("post_suggest_time", { p_channel: pr.channel_id ?? null });
  if (e1) throw new Error(e1.message);
  const pub = pr.publish || {};
  const title = String(pub.titulo_escolhido || pub.longo?.titulos?.[0]?.titulo || pub.titulos?.[0] || pr.title || "").slice(0, 100) || null;
  const { error } = await supabase.from("post_queue").insert({ production_id: pr.id, title, suggested_at: sug.quando, suggested_why: sug });
  if (error) throw new Error(friendly(error.message));
}

export async function renderQueue(main) {
  const reload = () => renderQueue(main);
  const { data: rows, error } = await supabase.from("post_queue")
    .select("*, productions(id,title,format), my_channels(name)").neq("status", "cancelado").order("created_at", { ascending: false });
  if (error) { fill(main, h("p", { class: "text-bad" }, error.message)); return; }
  const { data: snaps } = await supabase.from("post_snapshots").select("queue_id,day,views,taken_at").order("taken_at");
  const byQ = {};
  (snaps || []).forEach((s) => (byQ[s.queue_id] ||= []).push(s));

  const card = (q) => {
    const m = msgBox();
    const why = q.suggested_why || {};
    const when = h("input", { class: "nf-search", type: "datetime-local", value: toLocal(q.scheduled_at || q.suggested_at) });
    const sched = h("button", { class: "btn-ghost bd-copy", type: "button" }, q.status === "agendado" ? "Salvar horário" : "Agendar");
    sched.addEventListener("click", async () => {
      const { error: e } = await supabase.from("post_queue").update({ status: "agendado", scheduled_at: fromLocal(when.value) }).eq("id", q.id);
      if (e) say(m, friendly(e.message), true); else reload();
    });
    const url = h("input", { class: "nf-search", placeholder: "https://www.youtube.com/watch?v=… ou youtu.be/…", maxlength: 300, style: "min-width:22em" });
    const posted = h("button", { class: "btn-gold", type: "button" }, "Marcar como postado");
    posted.addEventListener("click", async () => {
      if (!url.value.trim()) { say(m, "cole o endereço do vídeo no YouTube", true); return; }
      const { error: e } = await supabase.from("post_queue").update({ status: "postado", post_url: url.value.trim() }).eq("id", q.id);
      if (e) say(m, friendly(e.message), true); else reload();
    });
    const cancel = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Cancelar");
    cancel.addEventListener("click", async () => {
      const { error: e } = await supabase.from("post_queue").update({ status: "cancelado" }).eq("id", q.id);
      if (e) say(m, e.message, true); else reload();
    });
    const head = h("div", { class: "bd-section-head" },
      h("strong", {}, q.title || q.productions?.title || `Produção ${q.production_id}`),
      h("span", { class: "small muted" }, `${STATUS[q.status]} · ${q.format === "shorts" ? "Short" : "Vídeo longo"} · ${q.my_channels?.name || "sem canal"}`));
    const warn = q.sem_checagem ? h("div", { class: "pd-gate small text-warn" }, "⚠ publicado sem checagem de fatos (Checador desligado nesta produção)") : "";
    const open = h("a", { href: `#/producao?id=${q.production_id}`, class: "small" }, "Abrir produção e pacote");

    if (q.status === "postado") {
      const list = byQ[q.id] || [];
      const last = list[list.length - 1];
      const at = (d) => list.find((s) => s.day >= d && s.day <= d + 2)?.views;
      // "Remover do acompanhamento": só muda para cancelado (nada é apagado; as leituras ficam no banco)
      const stop = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Remover do acompanhamento");
      let armed = false;
      stop.addEventListener("click", async () => {
        if (!armed) { armed = true; stop.textContent = "Confirmar: parar de acompanhar"; say(m, "O coletor deixa de ler este vídeo; as leituras já feitas continuam guardadas."); return; }
        stop.disabled = true;
        const { error: e } = await supabase.from("post_queue").update({ status: "cancelado" }).eq("id", q.id);
        if (e) { say(m, e.message, true); stop.disabled = false; } else reload();
      });
      return h("div", { class: "card" }, head, warn,
        h("div", { class: "ai-actions" }, stop), m,
        h("p", { class: "small" }, h("a", { href: q.post_url, target: "_blank", rel: "noopener" }, q.post_url), ` · postado ${fmtDateTime(q.posted_at)} · acompanhando até ${fmtDateTime(q.track_until)}`),
        h("p", { class: "small" }, "Views ", who("code"), ` agora: ${last ? fmtInt(last.views) : "— (o coletor lê às 09h e 21h)"}`),
        detalhes("Leituras por dia (1, 7 e 30) e gráfico", h("p", { class: "small" }, `dia 1: ${fmtInt(at(1))} · dia 7: ${fmtInt(at(7))} · dia 30: ${fmtInt(at(30))}`), sparkline(list)), open);
    }
    return h("div", { class: "card" }, head, warn,
      h("p", { class: "small" }, "Horário sugerido ", who("code"), `: ${fmtDateTime(q.suggested_at)} — `,
        h("span", { class: why.origem === "nicho" ? "text-warn" : "muted" }, `${ORIGEM[why.origem] || "padrão"}: ${why.texto || ""}`)),
      h("div", { class: "nf-filters small" }, "Postar em ", when, sched, cancel),
      h("div", { class: "nf-filters small" }, url, posted),
      h("p", { class: "small muted" }, "Poste pelo YouTube Studio e cole aqui o endereço; o código confere o id do vídeo."),
      open, m);
  };

  const { data: ready } = await supabase.from("productions").select("id,title,format").is("deleted_at", null).order("id", { ascending: false });
  const inQueue = new Set((rows || []).map((q) => q.production_id));
  const am = msgBox();
  const pick = h("select", { class: "nf-search" }, h("option", { value: "" }, "Escolha uma produção…"),
    (ready || []).filter((p) => !inQueue.has(p.id)).map((p) => h("option", { value: p.id }, `#${p.id} · ${p.title || "sem título"}`)));
  const add = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Adicionar à fila (precisa do Selo aprovado)");
  add.addEventListener("click", async () => {
    if (!pick.value) return;
    add.disabled = true;
    try {
      const { data: pr } = await supabase.from("productions").select("id,title,channel_id,publish").eq("id", Number(pick.value)).single();
      await addToQueue(pr); reload();
    } catch (e) { say(am, e.message, true); add.disabled = false; }
  });

  const groups = ["pronto", "agendado", "postado"].map((st) => {
    const list = (rows || []).filter((q) => q.status === st);
    return h("section", { class: "card bd-section" }, h("h2", { class: "ai-group-title" }, `${STATUS[st]} (${list.length})`),
      list.length ? list.map(card) : h("p", { class: "small muted" }, "Nada aqui."));
  });
  fill(main,
    h("section", { class: "card bd-section" },
      h("h2", { class: "ai-group-title" }, "Fila de postagem ", who("code"), " ", who("you")),
      h("p", { class: "small muted" }, "Só entram produções com o Selo aprovado. O horário vem do histórico do seu canal; sem ele, dos vídeos que estouraram no nicho (sugestão fraca); sem nenhum, 18h. Depois de postado, o coletor lê views, curtidas e comentários 2x por dia por 90 dias (1 unidade de cota a cada 50 vídeos)."),
      h("div", { class: "nf-filters" }, pick, add), am),
    ...groups);
}

function sparkline(list) {
  const pts = list.filter((s) => s.views != null);
  if (pts.length < 2) return "";
  const W = 220, H = 40, max = Math.max(...pts.map((s) => s.views)) || 1;
  const d = pts.map((s, i) => `${(i / (pts.length - 1)) * W},${H - (s.views / max) * (H - 4) - 2}`).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("width", W); svg.setAttribute("height", H);
  const pl = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
  pl.setAttribute("points", d); pl.setAttribute("fill", "none"); pl.setAttribute("stroke", "#C9A54C"); pl.setAttribute("stroke-width", "2");
  svg.append(pl);
  return svg;
}

export async function renderMural(main) {
  const { data: rows, error } = await supabase.from("post_results").select("*").order("posted_at", { ascending: false });
  if (error) { fill(main, h("p", { class: "text-bad" }, error.message)); return; }
  const ratio = (v, med) => (v == null || !med ? "" : ` (${(v / med).toFixed(1)}×)`);
  const cell = (v, med) => h("td", {}, v == null ? "—" : fmtInt(v), h("span", { class: "muted" }, ratio(v, med)));
  fill(main, h("section", { class: "card bd-section" },
    h("h2", { class: "ai-group-title" }, "Mural de Resultados ", who("code")),
    h("p", { class: "small muted" }, "Views no dia 1, 7, 30 e 90 depois da postagem (leituras do coletor) comparadas com a mediana do canal: views totais dos vídeos do seu canal no YouTube (precisa do id do canal em Meus Canais). O número entre parênteses é quantas vezes a mediana."),
    rows?.length
      ? h("table", { class: "lib-table small" },
        h("thead", {}, h("tr", {}, ["Vídeo", "Canal", "Postado", "Dia 1", "Dia 7", "Dia 30", "Dia 90", "Agora", "Mediana do canal"].map((x) => h("th", {}, x)))),
        h("tbody", {}, rows.map((r) => h("tr", {},
          h("td", {}, h("a", { href: r.post_url, target: "_blank", rel: "noopener" }, r.title || r.video_id), r.sem_checagem ? h("span", { class: "text-warn" }, " ⚠ sem checagem") : ""),
          h("td", {}, r.channel_name || "—"), h("td", {}, fmtDateTime(r.posted_at)),
          cell(r.views_d1, r.channel_median), cell(r.views_d7, r.channel_median), cell(r.views_d30, r.channel_median), cell(r.views_d90, r.channel_median),
          cell(r.views_last, r.channel_median), h("td", {}, r.channel_median == null ? "—" : fmtInt(Math.round(r.channel_median)))))))
      : h("p", { class: "small muted" }, "Nenhum vídeo postado ainda. Marque um vídeo como postado na Fila de postagem.")));
}
