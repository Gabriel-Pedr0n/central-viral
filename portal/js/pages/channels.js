// Fase 2 do mapa: Meus Canais. Cadastro e edição dos canais (sem DELETE: arquivar usa archived_at).
// O id do YouTube é validado por código (UC + 22 caracteres); de um endereço /channel/UC… o id é extraído.
// Números públicos vêm do que o coletor já guarda (channel_metrics, videos); o coletor passa a acompanhar os canais com id.
import { supabase } from "../supabase.js";
import { h, fill, fmtInt, fmtDateTime, detalhes } from "../dom.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "text-ok"}`; el.textContent = t; };
const UC = /^UC[A-Za-z0-9_-]{22}$/;
const STATUS = { ativo: "Ativo", planejado: "Planejado" };
const NARR = { upload: "Upload de áudio", provisoria: "Voz provisória local", elevenlabs: "API ElevenLabs" };
const VIS = { imagens: "Imagens", animacao: "Animação 100% vídeo", misto: "Misto" };

/** "UC…", ".../channel/UC…" → id; "@nome" → erro explicado; vazio → null. */
export function parseChannelId(raw) {
  const v = String(raw || "").trim();
  if (!v) return { id: null };
  if (UC.test(v)) return { id: v };
  const m = v.match(/(?:youtube\.com\/channel\/)(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)/);
  if (m) return { id: m[1] };
  if (/@[\w.-]+/.test(v) || /youtube\.com\/(c|user)\//.test(v)) {
    return { erro: "Endereço com @nome (ou /c/, /user/) não traz o id. Abra o canal no YouTube → “Mais informações” (ou “Sobre”) → “Compartilhar canal” → “Copiar ID do canal”; ou, no YouTube Studio, Configurações → Canal → Configurações avançadas. O id começa com UC e tem 24 caracteres." };
  }
  return { erro: "Id inválido: precisa começar com UC e ter 24 caracteres (ou cole o endereço youtube.com/channel/UC…)." };
}

const ORDER = (a, b) => (a.status === b.status ? 0 : a.status === "ativo" ? -1 : 1) || a.name.localeCompare(b.name, "pt-BR");

export async function renderChannels(main) {
  const reload = () => renderChannels(main);
  const [{ data: chans, error }, { data: bibles }, { data: formulas }] = await Promise.all([
    supabase.from("my_channels").select("*"),
    supabase.from("visual_bibles").select("id,name").is("deleted_at", null).order("id", { ascending: false }),
    supabase.from("formulas").select("id,name").is("deleted_at", null).order("id", { ascending: false }),
  ]);
  if (error) { fill(main, h("p", { class: "text-bad" }, error.message)); return; }
  const hasArchive = (chans || []).some((c) => "archived_at" in c);
  const list = (chans || []).filter((c) => !c.archived_at).sort(ORDER);
  const archived = (chans || []).filter((c) => c.archived_at);
  const ids = list.map((c) => c.yt_channel_id).filter(Boolean);
  const [{ data: metrics }, { data: vids }] = ids.length ? await Promise.all([
    supabase.from("channel_metrics").select("id,title,subscriber_count,video_count,views_per_day,last_upload_at,videos_per_month").in("id", ids),
    supabase.from("videos").select("id,channel_id,title,published_at,view_count").in("channel_id", ids).order("published_at", { ascending: false }).limit(200),
  ]) : [{ data: [] }, { data: [] }];
  const med = {};
  for (const id of ids) {   // mediana calculada no banco (a mesma do Mural/Outliers)
    const { data } = await supabase.from("video_outliers").select("channel_median_views").eq("channel_id", id).limit(1).maybeSingle();
    med[id] = data?.channel_median_views ?? null;
  }

  const form = (c = {}) => {
    const m = msgBox();
    const f = {
      name: h("input", { class: "nf-search", maxlength: 120, value: c.name || "", placeholder: "Nome do canal" }),
      status: h("select", {}, Object.entries(STATUS).map(([k, l]) => h("option", { value: k }, l))),
      lang: h("input", { class: "nf-search", maxlength: 3, value: c.lang || "pt", style: "width:5em" }),
      yt: h("input", { class: "nf-search", value: c.yt_channel_id || "", placeholder: "UC… ou youtube.com/channel/UC…", style: "min-width:22em" }),
      insp: h("input", { class: "nf-search", value: c.inspiration_channel_id || "", placeholder: "canal de inspiração (UC…, opcional)", style: "min-width:22em" }),
      wpm: h("input", { class: "nf-search", type: "number", min: 60, max: 260, value: c.wpm ?? 140, style: "width:6em" }),
      narr: h("select", {}, Object.entries(NARR).map(([k, l]) => h("option", { value: k }, l))),
      vis: h("select", {}, Object.entries(VIS).map(([k, l]) => h("option", { value: k }, l))),
      bible: h("select", {}, h("option", { value: "" }, "—"), (bibles || []).map((b) => h("option", { value: b.id }, `#${b.id} ${b.name || ""}`))),
      formula: h("select", {}, h("option", { value: "" }, "—"), (formulas || []).map((x) => h("option", { value: x.id }, `#${x.id} ${x.name || ""}`))),
      style: h("textarea", { class: "si-note small", rows: 3, maxlength: 3000, placeholder: "Bloco de estilo padrão (vai para as produções novas)" }),
      pron: h("textarea", { class: "si-note small", rows: 2, maxlength: 2000, placeholder: "Notas de pronúncia (opcional)" }),
    };
    f.status.value = c.status || "planejado"; f.narr.value = c.narration_mode || "upload"; f.vis.value = c.default_visual_mode || "imagens";
    f.bible.value = c.visual_bible_id ?? ""; f.formula.value = c.default_formula_id ?? ""; f.style.value = c.default_style_block || ""; f.pron.value = c.pronunciation_note || "";
    const save = h("button", { class: "btn-gold", type: "button" }, c.id ? "Salvar" : "Criar canal");
    save.addEventListener("click", async () => {
      const yt = parseChannelId(f.yt.value), insp = parseChannelId(f.insp.value);
      if (yt.erro) { say(m, yt.erro, true); return; }
      if (insp.erro) { say(m, `Canal de inspiração: ${insp.erro}`, true); return; }
      const wpm = Number(f.wpm.value);
      if (!(wpm >= 60 && wpm <= 260)) { say(m, "ritmo da voz entre 60 e 260 palavras/min", true); return; }
      if (f.name.value.trim().length < 2) { say(m, "nome com pelo menos 2 letras", true); return; }
      const row = { name: f.name.value.trim(), status: f.status.value, lang: f.lang.value.trim().toLowerCase() || "pt", yt_channel_id: yt.id,
        inspiration_channel_id: insp.id, wpm, narration_mode: f.narr.value, default_visual_mode: f.vis.value,
        visual_bible_id: f.bible.value ? Number(f.bible.value) : null, default_formula_id: f.formula.value ? Number(f.formula.value) : null,
        default_style_block: f.style.value.trim() || null, pronunciation_note: f.pron.value.trim() || null };
      const q = c.id ? supabase.from("my_channels").update(row).eq("id", c.id).select("id") : supabase.from("my_channels").insert(row).select("id");
      const { data, error: e } = await q;
      if (e || !data?.length) { say(m, e?.message || "não gravou", true); return; }
      reload();
    });
    if (f.narr.value !== "elevenlabs") f.narr.querySelector('option[value="elevenlabs"]').disabled = true;   // ElevenLabs desligado por padrão
    return h("div", { class: "card" },
      h("div", { class: "nf-filters small" }, "Nome ", f.name, " Situação ", f.status, " Idioma ", f.lang),
      h("div", { class: "nf-filters small" }, "Id do YouTube ", f.yt, " ", who("code")),
      h("div", { class: "small muted" }, "Endereço com @nome não traz o id: no canal, “Mais informações” → “Compartilhar canal” → “Copiar ID do canal”."),
      h("div", { class: "nf-filters small" }, "Inspiração ", f.insp),
      h("div", { class: "nf-filters small" }, "Ritmo da voz ", f.wpm, " palavras/min · Narração ", f.narr, " · Visual ", f.vis),
      h("div", { class: "nf-filters small" }, "Bíblia Visual padrão ", f.bible, " · Fórmula padrão ", f.formula),
      f.style, f.pron, h("div", { class: "ai-actions" }, save), m);
  };

  const card = (c) => {
    const m = msgBox();
    const mt = (metrics || []).find((x) => x.id === c.yt_channel_id);
    const last = (vids || []).filter((v) => v.channel_id === c.yt_channel_id).slice(0, 5);
    const editBox = h("div", {});
    const edit = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Editar");
    edit.addEventListener("click", () => { fill(editBox, form(c)); edit.disabled = true; });
    const useMeasured = c.measured_wpm && Number(c.measured_wpm) !== Number(c.wpm) && h("button", { class: "btn-ghost bd-copy", type: "button" }, `Usar o medido (${Math.round(c.measured_wpm)})`);
    useMeasured && useMeasured.addEventListener("click", async () => {
      const { data, error: e } = await supabase.from("my_channels").update({ wpm: Math.round(c.measured_wpm) }).eq("id", c.id).select("id");
      if (e || !data?.length) say(m, e?.message || "não gravou", true); else reload();
    });
    let arch = "";
    if (hasArchive) {
      arch = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Arquivar");
      let armed = false;
      arch.addEventListener("click", async () => {
        if (!armed) { armed = true; arch.textContent = "Confirmar: arquivar (nada é apagado)"; return; }
        const { data, error: e } = await supabase.from("my_channels").update({ archived_at: new Date().toISOString() }).eq("id", c.id).select("id");
        if (e || !data?.length) say(m, e?.message || "não gravou", true); else reload();
      });
    }
    const plano = c.plan && detalhes("Plano de canal (somente leitura, IA)",
      h("pre", { class: "bd-pre small" }, JSON.stringify(c.plan, null, 2).slice(0, 6000)));
    return h("section", { class: "card bd-section" },
      h("div", { class: "bd-section-head" }, h("strong", {}, c.name), h("span", { class: `small ${c.status === "ativo" ? "text-ok" : "muted"}` }, STATUS[c.status] || c.status)),
      h("div", { class: "small" }, "YouTube: ", c.yt_channel_id
        ? h("a", { href: `https://www.youtube.com/channel/${c.yt_channel_id}`, target: "_blank", rel: "noopener" }, c.yt_channel_id)
        : h("span", { class: "text-warn" }, "sem id (a mediana no Mural e o acompanhamento precisam dele)")),
      h("div", { class: "small" }, `Ritmo da voz: ${c.wpm ?? 140} palavras/min (configurado)`,
        c.measured_wpm ? ` · ${Math.round(c.measured_wpm)} medido nas narrações` : " · ainda sem medição", " ", useMeasured || ""),
      h("div", { class: "small muted" }, `Narração: ${NARR[c.narration_mode] || "—"} · Visual: ${VIS[c.default_visual_mode] || "—"} · Bíblia: ${c.visual_bible_id ? `#${c.visual_bible_id}` : "—"} · Fórmula: ${c.default_formula_id ? `#${c.default_formula_id}` : "—"} · Idioma: ${c.lang || "pt"}`),
      c.inspiration_channel_id ? h("div", { class: "small muted" }, "Inspiração: ", h("a", { href: `https://www.youtube.com/channel/${c.inspiration_channel_id}`, target: "_blank", rel: "noopener" }, c.inspiration_channel_id)) : "",
      c.yt_channel_id ? (mt
        ? h("div", { class: "small" }, "Números públicos ", who("code"), `: ${fmtInt(mt.subscriber_count)} inscritos · ${fmtInt(mt.video_count)} vídeos · mediana ${med[c.yt_channel_id] != null ? fmtInt(Math.round(med[c.yt_channel_id])) : "—"} views · último envio ${fmtDateTime(mt.last_upload_at)}`)
        : h("div", { class: "small muted" }, "Números públicos: aparecem depois da próxima coleta (09h ou 21h).")) : "",
      last.length ? detalhes(`Últimos ${last.length} vídeos do canal`, h("ul", { class: "ai-list small" }, last.map((v) => h("li", {}, h("a", { href: `https://www.youtube.com/watch?v=${v.id}`, target: "_blank", rel: "noopener" }, v.title), ` · ${fmtInt(v.view_count)} views · ${fmtDateTime(v.published_at)}`)))) : "",
      plano || "",
      h("div", { class: "ai-actions" }, edit, arch), editBox, m);
  };

  const novoBox = h("div", {});
  const novo = h("button", { class: "btn-gold btn-primary", type: "button" }, "Novo canal");
  novo.addEventListener("click", () => { fill(novoBox, form()); novo.disabled = true; });
  fill(main,
    h("section", { class: "card bd-section" },
      h("h2", { class: "ai-group-title" }, "Meus Canais ", who("you"), " ", who("code")),
      h("p", { class: "small muted" }, "Com o id do YouTube preenchido, o coletor passa a acompanhar o canal (1 unidade de cota quando entra) e o Mural mostra a mediana dele. Nada é apagado: canal fora de uso é arquivado."),
      h("div", { class: "ai-actions" }, novo), novoBox),
    list.length ? list.map(card) : h("p", { class: "small muted" }, "Nenhum canal ainda."),
    archived.length ? h("details", { class: "card ai-why" }, h("summary", {}, `Arquivados (${archived.length})`),
      h("ul", { class: "ai-list small" }, archived.map((c) => h("li", {}, `${c.name} · arquivado em ${fmtDateTime(c.archived_at)}`)))) : "");
}
