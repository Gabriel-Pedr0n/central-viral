// Produção de Shorts 9:16: ideia salva + fórmula → roteiro → visual → aprovar → narração (upload/provisória/ElevenLabs) → montagem → publicação.
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, fmtInt, timeAgo, detalhes } from "../dom.js";
import { engineRequest, onEngineChange } from "../engine.js";
import { callAIPayload } from "../ai.js";
import { approvalGate, MODES, stageVisual as stageVisualNew } from "./production-visual.js";
import { stageBible } from "./production-bible.js";
import { jobProgress, publicacaoLonga, stageRoteiroLongo } from "./production-long.js";
import { loadSeal, stageChecador, stageSelo } from "./production-selo.js";
import { stageEspecialistas } from "./production-experts.js";
import { durationInfo, elevenEnabled, NARRATION_MODES, previewBlock, stageNarracaoPlug } from "./production-narration.js";
import { avisoLixeira, listaComSelecao } from "./production-trash.js";
import { resumoCheck } from "./image-check.js";
import { buildDescription, creditEditor, DEFAULT_DISCLAIMER, loadDoc, sceneCreditOk, scriptChecks, stagePesquisa } from "./production-doc.js";

// Ordem: Roteiro → Visual → Aprovar → Narração (upload) → Montagem → Publicação
const STAGES = [
  ["roteiro", "1 · Roteiro"], ["visual", "2 · Visual"], ["narracao", "3 · Narração"],
  ["montagem", "4 · Montagem"], ["publicacao", "5 · Publicação"],
];
const ST_LABEL = { pendente: "Pendente", gerando: "Gerando…", revisar: "Revisar", pronto: "Pronto", erro: "Erro" };

let ctx = null;
let online = false;
let unsub = null;
let pollTimer = null;

const token = async () => (await supabase.auth.getSession()).data.session?.access_token;
const signed = async (path, secs = 3600) => (await supabase.storage.from("producoes").createSignedUrl(path, secs)).data?.signedUrl;
const engine = async (path, opts = {}) => engineRequest(path, { ...opts, token: await token() });
const statusPill = (s) => h("span", { class: `pd-st pd-${s}` }, ST_LABEL[s] || s);
const msgBox = () => h("div", { class: "ai-status small" });
const setMsg = (el, text, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = text; };

async function patch(pid, data) {
  const { error } = await supabase.from("productions").update(data).eq("id", pid);
  if (error) throw error;
}

// ======================= lista + nova produção =======================
async function renderList(main) {
  const lixeira = ctx.params?.get("lixeira") === "1";
  const [{ data: prods }, { data: ideas }, { data: forms }, { data: chans }, { data: act }] = await Promise.all([
    (() => { const q = supabase.from("productions").select("id,title,stage_status,created_at,ai_cost_usd,tts_chars,narration,deleted_at").order("created_at", { ascending: false }).limit(200);
      return lixeira ? q.not("deleted_at", "is", null) : q.is("deleted_at", null); })(),
    supabase.from("saved_ideas").select("id,title,status").neq("status", "descartada").is("deleted_at", null).order("created_at", { ascending: false }).limit(200),
    supabase.from("formulas").select("id,name,kind").is("deleted_at", null).order("kind", { ascending: false }),
    supabase.from("my_channels").select("*").order("name"),
    supabase.from("settings").select("value").eq("key", "formula.ativa").maybeSingle(),
  ]);
  const activeId = Number(act?.value?.value) || null;
  const opt = (v, l) => h("option", { value: v }, l);
  const ideaSel = h("select", { "aria-label": "Ideia" }, opt("", ideas?.length ? "Escolha uma ideia salva…" : "Nenhuma ideia salva"), (ideas || []).map((i) => opt(i.id, i.title)));
  const formSel = h("select", { "aria-label": "Fórmula" }, (forms || []).map((f) => opt(f.id, `${f.name} (${f.kind === "shorts" ? "Shorts" : "Longo"})${f.id === activeId ? " · em uso" : ""}`)));
  if (activeId) formSel.value = String(activeId);
  const chanSel = h("select", { "aria-label": "Canal" }, opt("", "Sem canal"), (chans || []).map((c) => opt(c.id, c.name)));
  const modeSel = h("select", { "aria-label": "Modo visual" }, Object.entries(MODES).map(([k, l]) => opt(k, l)));
  const chanOf = () => (chans || []).find((c) => String(c.id) === chanSel.value);
  chanSel.addEventListener("change", () => { modeSel.value = chanOf()?.default_visual_mode || "imagens"; });
  const fmtSel = h("select", { "aria-label": "Formato" }, opt("long", "Vídeo longo 16:9 (principal)"), opt("shorts", "Short 9:16"));
  const docChk = h("input", { type: "checkbox" });
  const btn = h("button", { class: "btn-gold", type: "button" }, "Criar produção");
  const m = msgBox();
  btn.addEventListener("click", async () => {
    const idea = (ideas || []).find((i) => String(i.id) === ideaSel.value);
    if (!idea) { setMsg(m, "Escolha uma ideia salva.", true); return; }
    const { data, error } = await supabase.from("productions").insert({
      user_id: ctx.session.user.id, idea_id: idea.id, formula_id: Number(formSel.value) || null,
      channel_id: Number(chanSel.value) || null, title: idea.title.slice(0, 300),
      visual_mode: modeSel.value, style_block: chanOf()?.default_style_block || null, format: fmtSel.value,
      narration_mode: chanOf()?.narration_mode === "elevenlabs" ? "elevenlabs" : (chanOf()?.narration_mode || "upload"),
      pronunciation_note: chanOf()?.pronunciation_note || null,
      documental: docChk.checked, disclaimer: docChk.checked ? DEFAULT_DISCLAIMER : null,
    }).select("id").single();
    if (error) { setMsg(m, error.message, true); return; }
    location.hash = `#/producao?id=${data.id}`;
  });

  fill(main,
    !lixeira && h("div", { class: "card bd-form" },
      h("div", { class: "card-label" }, "Nova produção"),
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select pd-grow" }, h("span", {}, "Ideia"), ideaSel),
        h("label", { class: "nf-select" }, h("span", {}, "Fórmula"), formSel),
        h("label", { class: "nf-select" }, h("span", {}, "Canal (voz)"), chanSel),
        h("label", { class: "nf-select" }, h("span", {}, "Formato"), fmtSel),
        h("label", { class: "nf-select" }, h("span", {}, "Modo visual"), modeSel),
        h("label", { class: "small pd-doc-toggle" }, docChk, " Documental com fontes (true crime / história real)")),
      h("div", { class: "ai-actions" }, btn), m),
    !lixeira && channelsCard(chans || [], await elevenEnabled()),
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, lixeira ? "Lixeira" : "Produções"),
      h("a", { class: "small link-gold", href: lixeira ? "#/producao" : "#/producao?lixeira=1" }, lixeira ? "← Voltar às produções" : "Lixeira")),
    listaComSelecao({ prods: prods || [], lixeira, uid: ctx.session.user.id, reload: () => renderList(main),
      item: (p) => h("a", { class: "bd-item pd-item", href: `#/producao?id=${p.id}` },
        h("div", { class: "bd-item-body" },
          h("div", { class: "bd-item-title" }, p.title),
          h("div", { class: "pd-stages" }, STAGES.map(([k, l]) => h("span", { class: "small" }, `${l.split(" · ")[1]} `, statusPill(p.stage_status[k])))),
          h("div", { class: "muted small" }, `${timeAgo(p.created_at, { withHours: true })} · IA ${fmtUsd(Number(p.ai_cost_usd))}`,
            p.deleted_at ? ` · na Lixeira desde ${timeAgo(p.deleted_at, { withHours: true })}` : "",
            p.narration?.duration_s ? ` · ${Math.round(p.narration.duration_s)}s de áudio${p.narration.provisional ? " (provisório)" : ""}` : "",
            p.tts_chars ? ` · ${fmtInt(p.tts_chars)} caracteres ElevenLabs` : ""))) }));
}

function channelsCard(chans, eleven) {
  const name = h("input", { class: "nf-search", placeholder: "Nome do canal", maxlength: 120 });
  const voiceSel = h("select", { "aria-label": "Voz" }, h("option", { value: "" }, "Carregue as vozes do ElevenLabs…"));
  const load = h("button", { class: "btn-ghost", type: "button" }, "Carregar vozes");
  const save = h("button", { class: "btn-gold", type: "button" }, "Salvar canal");
  const mode = h("select", { "aria-label": "Modo visual padrão" }, Object.entries(MODES).map(([k, l]) => h("option", { value: k }, `Padrão: ${l}`)));
  const narSel = (v) => { const el = h("select", { "aria-label": "Narração padrão" }, Object.entries(NARRATION_MODES).map(([k, l]) =>
    h("option", { value: k, disabled: k === "elevenlabs" && !eleven }, `Narração: ${l}${k === "elevenlabs" && !eleven ? " (desligado)" : ""}`))); el.value = v || "upload"; return el; };
  const wpmIn = (v) => h("input", { type: "number", min: 60, max: 260, step: 1, value: v ?? 140, class: "pd-wpm", "aria-label": "Palavras por minuto" });
  const nar = narSel("upload");
  const wpm = wpmIn(140);
  const style = h("textarea", { class: "si-note", rows: 2, maxlength: 3000, placeholder: "Bloco de estilo padrão do canal (estilo visual, personagem fixo…)" });
  const note = h("textarea", { class: "si-note", rows: 2, maxlength: 2000, placeholder: "Nota de pronúncia padrão do canal (nomes, siglas)" });
  const m = msgBox();
  let voices = [];
  load.addEventListener("click", async () => {
    try {
      voices = (await engine("/vozes")).voices;
      fill(voiceSel, h("option", { value: "" }, "Escolha a voz…"), voices.map((v) => h("option", { value: v.voice_id }, `${v.name}${v.labels?.accent ? ` · ${v.labels.accent}` : ""}`)));
      setMsg(m, `${voices.length} vozes da sua conta.`);
    } catch (e) { setMsg(m, e.message, true); }
  });
  save.addEventListener("click", async () => {
    if (name.value.trim().length < 2) { setMsg(m, "Dê um nome ao canal.", true); return; }
    const v = voices.find((x) => x.voice_id === voiceSel.value);
    const { error } = await supabase.from("my_channels").insert({
      user_id: ctx.session.user.id, name: name.value.trim(), eleven_voice_id: v?.voice_id || null, eleven_voice_name: v?.name || null,
      default_visual_mode: mode.value, default_style_block: style.value.trim() || null,
      narration_mode: nar.value, wpm: Math.min(260, Math.max(60, Number(wpm.value) || 140)), pronunciation_note: note.value.trim() || null,
    });
    if (error) { setMsg(m, error.message, true); return; }
    renderList(document.getElementById("content"));
  });
  const row = (c) => {
    const n = narSel(c.narration_mode), w = wpmIn(c.wpm);
    const pn = h("textarea", { class: "si-note", rows: 2, maxlength: 2000, placeholder: "Nota de pronúncia padrão" }); pn.value = c.pronunciation_note || "";
    const ok = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar");
    const mm = h("span", { class: "small" });
    ok.addEventListener("click", async () => {
      const { data, error } = await supabase.from("my_channels").update({ narration_mode: n.value,
        wpm: Math.min(260, Math.max(60, Number(w.value) || 140)), pronunciation_note: pn.value.trim() || null }).eq("id", c.id).select("id");
      mm.className = error || !data?.length ? "small text-bad" : "small text-ok";
      mm.textContent = error ? error.message : data?.length ? "salvo ✓" : "não gravou";
    });
    return h("li", {}, h("strong", {}, c.name),
      c.status === "planejado" ? h("span", { class: "st st-recente", title: "Criado pelo Laboratório (Plano de canal PT-BR)" }, " planejado ") : "",
      c.inspiration_channel_id ? h("a", { class: "link-gold small", href: `#/laboratorio-de-clonagem?canal=${c.inspiration_channel_id}` }, " · ver plano") : "",
      ` · modo: ${MODES[c.default_visual_mode] || "Imagens"}${eleven ? ` · voz ElevenLabs: ${c.eleven_voice_name || "nenhuma"}` : ""}`,
      c.measured_wpm ? h("span", { class: "muted" }, ` · ritmo medido no último áudio: ${c.measured_wpm} palavras/min`) : "",
      h("div", { class: "nf-filters" }, n, h("label", { class: "nf-select" }, h("span", {}, "Palavras/min (estimativa)"), w), ok, mm), pn);
  };
  return h("details", { class: "card pd-channels" },
    h("summary", { class: "card-label" }, `Meus canais (${chans.length})`),
    chans.length ? h("ul", { class: "ai-list" }, chans.map(row)) : null,
    h("div", { class: "card-label" }, "Novo canal"),
    h("div", { class: "nf-filters" }, name, mode, nar, h("label", { class: "nf-select" }, h("span", {}, "Palavras/min"), wpm), eleven && [voiceSel, load]),
    style, note, h("div", { class: "ai-actions" }, save), m);
}

// ======================= detalhe =======================
async function renderDetail(main, pid) {
  clearTimeout(pollTimer);
  const { data: pr, error } = await supabase.from("productions").select("*").eq("id", pid).maybeSingle();
  if (error || !pr) { fill(main, h("div", { class: "nf-empty text-bad" }, error?.message || "Produção não encontrada.")); return; }
  // na Lixeira: só o aviso com "Restaurar" (nenhuma etapa, nenhum botão que gere ou gaste)
  if (pr.deleted_at) { fill(main, h("p", {}, h("a", { href: "#/producao", class: "link-gold small" }, "← Produções")), avisoLixeira(pr, () => renderDetail(main, pid)), h("h2", {}, pr.title)); return; }
  const [{ data: formula }, { data: channel }] = await Promise.all([
    pr.formula_id ? supabase.from("formulas").select("name,recipe").eq("id", pr.formula_id).maybeSingle() : { data: null },
    pr.channel_id ? supabase.from("my_channels").select("*").eq("id", pr.channel_id).maybeSingle() : { data: null },
  ]);
  const st = pr.stage_status;
  const doc = pr.documental ? await loadDoc(pr.id) : null;
  const eleven = await elevenEnabled();
  const useEleven = eleven && pr.narration_mode === "elevenlabs";
  const dur = durationInfo(pr, channel);
  const env = {
    pr, channel, eleven: useEleven, uid: ctx.session.user.id, signed, online, engine, token, stageCard, searchRow, doc,
    reload: () => reload(pr.id),
  };
  if (doc) {
    env.sceneExtra = (s, approved) => creditEditor(env, s, approved);
    env.sceneOk = sceneCreditOk;
  }
  env.seal = await loadSeal(pr);  // Selo calculado no banco (código), sem custo
  const sections = [
    doc && stagePesquisa(env, doc),
    pr.format === "long" ? stageRoteiroLongo(env) : stageRoteiro(pr, doc),
    ...(await stageBible(env)),
    stageVisualNew(env),
    pr.stage_status.roteiro === "pronto" && h("section", { class: "card bd-section pd-stage" },
      h("h2", { class: "ai-group-title" }, "Aprovar visual"),
      h("p", { class: "small muted" }, useEleven
        ? "Modo API ElevenLabs: a narração (créditos) é gerada depois desta aprovação, junto com a montagem."
        : "Trava as cenas. Depois, envie o áudio na etapa Narração (ou gere a voz provisória) e monte."),
      approvalGate(env), undoApproval(pr)),
    stageNarracaoPlug(env, eleven), await stageMontagem(pr, env),
    !pr.documental && (pr.script?.narracao || "") && stageChecador(env),
    pr.format === "long" ? publicacaoLonga(env) : await stagePublicacao(pr, doc),
    (pr.script?.narracao || "") && await stageEspecialistas(env),
    await stageSelo(env),
  ];
  fill(main,
    h("a", { class: "link-gold small bd-back", href: "#/producao" }, "← Produções"),
    nextStepBar(pr, st),
    h("div", { class: "card pd-head" },
      h("h2", { class: "bd-title" }, pr.title, pr.documental ? h("span", { class: "pd-doc-badge small" }, " · Documental com fontes") : ""),
      // avisos que importam ficam sempre à vista; o resto vai para "Detalhes"
      pr.narration?.provisional ? h("div", { class: "small text-bad" }, "⚠ VOZ PROVISÓRIA, NÃO PUBLICAR") : "",
      detalhes("Detalhes da produção",
        h("div", { class: "muted small" }, `Fórmula: ${formula?.name || "—"} · Canal: ${channel?.name || "—"} · IA ${fmtUsd(Number(pr.ai_cost_usd))} · `,
          `duração ${dur.real ? "" : "estimada ~"}${Math.round(dur.s)}s · narração: ${NARRATION_MODES[pr.narration_mode] || "Upload de áudio"}`,
          useEleven ? ` · ${fmtInt(pr.tts_chars)} caracteres ElevenLabs` : ""),
        h("div", { class: "pd-stages" }, STAGES.map(([k, l]) => h("span", { class: "small" }, `${l} `, statusPill(st[k]))))),
      !online && h("div", { class: "small text-bad" }, "Motor desconectado: narração, busca de mídia, montagem e thumb precisam do engine\\run.ps1.")),
    sections);
  if (Object.values(st).includes("gerando") || pr.preview?.status === "gerando") {
    pollTimer = setTimeout(() => { if (location.hash.includes(`id=${pid}`)) renderDetail(main, pid); }, 4000);
  }
}

function stageCard(key, title, pr, ...body) {
  const err = pr.stage_error?.[key];
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, title), statusPill(pr.stage_status[key])),
    err && h("div", { class: "small text-bad" }, err), body);
}

const reload = (pid) => renderDetail(document.getElementById("content"), pid);

// ---------- 1. Roteiro ----------
function stageRoteiro(pr, doc) {
  const s = pr.script || {};
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, s.narracao ? "Gerar de novo (pago)" : "Gerar roteiro (IA)");
  const docLocked = doc && !pr.facts_approved_at;
  if (docLocked) gen.disabled = true;
  gen.addEventListener("click", async () => {
    gen.disabled = true; setMsg(m, "Escrevendo o roteiro… (até 1 minuto)");
    try {
      const res = await callAIPayload(doc ? "producao_roteiro_doc" : "producao_roteiro", { production_id: pr.id }, { force: !!s.narracao });
      if (res.status === "recusado") throw new Error("recusado pela IA");
      const o = res.output;
      await patch(pr.id, {
        script: { ganchos: o.ganchos, gancho_escolhido: o.ganchos[0]?.texto || "", narracao: o.narracao },
        scenes: o.cenas.map((c, i) => ({ idx: i, ...c })),
        stage_status: { ...pr.stage_status, roteiro: "revisar", narracao: "pendente", visual: "pendente", montagem: "pendente" },
        ai_cost_usd: Number(pr.ai_cost_usd) + Number(res.cost_usd || 0),
      });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); gen.disabled = false; }
  });
  const lockMsg = docLocked && h("p", { class: "small text-bad" }, "Aprove a tabela de fatos (e confirme as pessoas) na etapa 0 para liberar o roteiro.");
  if (!s.narracao) return stageCard("roteiro", "1 · Roteiro", pr, lockMsg, h("p", { class: "muted small" }, doc ? "A IA escreve só com os fatos aprovados, com palavras próprias, e marca os fatos de cada cena. ~US$ 0,03." : "A IA escreve pela receita da fórmula, com 3 ganchos para você escolher. ~US$ 0,02–0,03."), h("div", { class: "ai-actions" }, gen), m);
  const checks = doc ? scriptChecks(pr, doc) : [];

  const hook = h("textarea", { class: "si-note", rows: 2, maxlength: 300 }); hook.value = s.gancho_escolhido || "";
  const body = h("textarea", { class: "si-note", rows: 8, maxlength: 3000 }); body.value = s.narracao;
  const words = () => `${(hook.value + " " + body.value).trim().split(/\s+/).length} palavras ≈ ${Math.round((hook.value + " " + body.value).trim().split(/\s+/).length / 2.5)}s`;
  const count = h("span", { class: "muted small" }, words());
  [hook, body].forEach((t) => t.addEventListener("input", () => { count.textContent = words(); }));
  const approve = h("button", { class: "btn-gold", type: "button" }, pr.stage_status.roteiro === "pronto" ? "Salvar alterações" : "Aprovar roteiro");
  approve.addEventListener("click", async () => {
    const script = { ...s, gancho_escolhido: hook.value.trim(), narracao: body.value.trim() };
    if (!pr.dna_sheet_id) {
      await patch(pr.id, { script, stage_status: { ...pr.stage_status, roteiro: "pronto" } });
      reload(pr.id);
      return;
    }
    // veio do Laboratório: o medidor de originalidade (código) decide se libera
    approve.disabled = true; setMsg(m, "Medindo a originalidade contra a referência…");
    try {
      await patch(pr.id, { script, stage_status: { ...pr.stage_status, roteiro: "revisar" } });
      const o = await engine(`/laboratorio/originalidade/${pr.id}`, { method: "POST" });
      if (!o.blocked) await patch(pr.id, { stage_status: { ...pr.stage_status, roteiro: "pronto" } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); approve.disabled = false; }
  });
  return stageCard("roteiro", "1 · Roteiro", pr,
    h("div", { class: "card-label" }, "Revisão do gancho (0–3s): escolha um ou edite"),
    h("div", { class: "pd-hooks" }, (s.ganchos || []).map((g) => {
      const b = h("button", { class: `pd-hook ${g.texto === hook.value ? "on" : ""}`, type: "button", title: g.por_que }, g.texto);
      b.addEventListener("click", () => { hook.value = g.texto; count.textContent = words(); b.parentNode.querySelectorAll(".pd-hook").forEach((x) => x.classList.toggle("on", x === b)); });
      return b;
    })),
    hook,
    h("div", { class: "card-label" }, "Narração (continua depois do gancho)"), body,
    pr.dna_sheet_id && originalityBox(pr),
    doc && [
      checks.length ? h("div", { class: "pd-gate" }, h("strong", { class: "small" }, `Checagens (${checks.length})`), h("ul", { class: "ai-list small" }, checks.map((c) => h("li", {}, c))))
        : h("div", { class: "pd-gate ok small" }, "✓ Checagens: todas as cenas citam fatos aprovados e não há acusação sem “suspeito/acusado”."),
      h("details", { class: "ai-why" }, h("summary", {}, "Fatos usados em cada cena"),
        h("ul", { class: "ai-list small" }, (pr.scenes || []).map((c) => h("li", {}, `Cena ${c.idx + 1}${c.capitulo ? ` [${c.capitulo}]` : ""}: `,
          (c.fatos_usados || []).length ? (c.fatos_usados || []).map((id) => { const f = doc.facts.find((x) => x.id === id); return h("span", { title: f?.fact || "fato não aprovado" }, `#${id} `); }) : h("span", { class: "text-bad" }, "nenhum"))))),
    ],
    h("div", { class: "ai-actions" }, approve, count, gen), m);
}

// ---------- medidor de originalidade (produções do Laboratório) ----------
function originalityBox(pr) {
  const o = pr.originality;
  const m = msgBox();
  const measure = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !online }, o ? "Medir de novo" : "Medir originalidade");
  measure.addEventListener("click", async () => {
    measure.disabled = true; setMsg(m, "Comparando com a transcrição da referência (no motor)…");
    try { await engine(`/laboratorio/originalidade/${pr.id}`, { method: "POST" }); reload(pr.id); }
    catch (e) { setMsg(m, e.message, true); measure.disabled = false; }
  });
  const rewrite = o?.passages?.length && h("button", { class: "btn-gold bd-copy", type: "button" }, "Reescrever estes trechos (IA, ~US$ 0,03)");
  rewrite && rewrite.addEventListener("click", async () => {
    rewrite.disabled = true; setMsg(m, "Reescrevendo só os trechos parecidos…");
    try {
      const res = await callAIPayload("reescrever_trechos", { production_id: pr.id, passages: o.passages.map((x) => x.trecho) });
      if (res.status === "recusado") throw new Error("recusado pela IA");
      await patch(pr.id, { script: { ...pr.script, narracao: res.output.narracao }, ai_cost_usd: Number(pr.ai_cost_usd) + Number(res.cost_usd || 0) });
      await engine(`/laboratorio/originalidade/${pr.id}`, { method: "POST" });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); rewrite.disabled = false; }
  });
  return h("div", { class: `pd-gate ${o && !o.blocked ? "ok" : ""}` },
    h("strong", { class: "small" }, "Medidor de originalidade "), h("span", { class: "who who-code" }, "Código"),
    o ? h("p", { class: `small ${o.blocked ? "text-bad" : ""}` },
      `Semelhança com a referência: ${String(o.pct).replace(".", ",")}% (limite ${o.limit_pct}%) — `,
      o.blocked ? "BLOQUEADO: reescreva os trechos abaixo." : "liberado.",
      ` Comparado com: ${o.compared_with === "traducao_pt" ? "a tradução da transcrição" : "a transcrição original"}. `,
      h("span", { class: "muted" }, o.method))
      : h("p", { class: "small muted" }, "Ainda não medido. O roteiro só é aprovado se ficar abaixo do limite."),
    o?.passages?.length ? h("ul", { class: "ai-list small" }, o.passages.map((x) => h("li", {}, `${x.pct}% · “${x.trecho}”`))) : null,
    h("div", { class: "ai-actions" }, measure, rewrite), m);
}

// ---------- desfazer a aprovação do visual ----------
function undoApproval(pr) {
  const busy = Object.values(pr.stage_status).includes("gerando");
  const undo = pr.visual_approved_at && !busy && h("button", { class: "btn-ghost bd-copy", type: "button" }, "Desfazer aprovação (voltar a editar o visual)");
  undo && undo.addEventListener("click", async () => {
    await patch(pr.id, { visual_approved_at: null, stage_status: { ...pr.stage_status, visual: "revisar" } });
    reload(pr.id);
  });
  return undo || null;
}

// ---------- busca automática (só quando o usuário pede, numa cena) ----------
function searchRow(pr, s) {
  const q = h("input", { class: "nf-search", value: s.busca_en || "", "aria-label": "Busca" });
  const provider = h("select", { "aria-label": "Base" },
    h("option", { value: "pixabay:image" }, "Pixabay · imagens"), h("option", { value: "pixabay:video" }, "Pixabay · vídeos"),
    h("option", { value: "wikimedia:image" }, "Wikimedia · imagens"), h("option", { value: "openverse:image" }, "Openverse · imagens CC"),
    h("option", { value: "archive:image" }, "Internet Archive · imagens"), h("option", { value: "loc:image" }, "Library of Congress · fotos"));
  const results = h("div", { class: "pd-results" });
  const m = msgBox();
  const search = h("button", { class: "btn-ghost", type: "button" }, "Buscar automático");
  provider.addEventListener("change", () => { q.value = provider.value.startsWith("wikimedia") ? (s.busca_pt || s.busca_en || "") : (s.busca_en || ""); });
  search.addEventListener("click", async () => {
    const [prov, kind] = provider.value.split(":");
    setMsg(m, "Buscando…");
    try {
      const r = await engine(`/midia/buscar?provider=${prov}&kind=${kind}&q=${encodeURIComponent(q.value.trim())}`);
      setMsg(m, `${r.items.length} resultados${r.cached ? " (cache de 24h)" : ""}`);
      fill(results,
        r.attribution && h("div", { class: "pd-attrib small" }, r.attribution),
        r.items.map((it) => {
          const use = h("button", { class: "btn-gold pd-use", type: "button", disabled: it.allowed === false, title: it.block_reason || "" }, it.allowed === false ? "Bloqueada" : "Usar");
          use.addEventListener("click", async () => {
            use.disabled = true; use.textContent = "Baixando…";
            try { await engine(`/producao/${pr.id}/cena/${s.idx}/midia`, { method: "POST", body: { item: it } }); reload(pr.id); }
            catch (e) { setMsg(m, e.message, true); use.disabled = false; use.textContent = "Usar"; }
          });
          return h("div", { class: "pd-result" },
            h("img", { src: it.preview_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
            h("div", { class: `pd-lic ${it.allowed === false ? "text-bad" : ""}`, title: it.credit }, `${it.kind === "video" ? "🎞 " : ""}${it.license || "sem licença"}`),
            it.allowed === false && h("div", { class: "small text-bad" }, it.block_reason),
            it.page_url && h("a", { class: "small link-gold", href: it.page_url, target: "_blank", rel: "noopener noreferrer" }, "origem"),
            use);
        }));
    } catch (e) { setMsg(m, e.message, true); }
  });
  return h("div", { class: "pd-search" }, h("div", { class: "nf-filters" }, provider, q, search), m, results);
}

// ---------- 4. Montagem ----------
async function stageMontagem(pr, env) {
  const m = msgBox();
  const longo = pr.format === "long";
  const pend = h("input", { type: "checkbox" });
  const narrOk = pr.stage_status.narracao === "pronto" && !!pr.narration?.path;
  const ready = narrOk && !!pr.visual_approved_at;
  let files = [];
  if (online) { try { files = (await engine("/musicas")).files; } catch { /* sem motor */ } }
  const music = h("select", { "aria-label": "Música" }, h("option", { value: "" }, "Sem música"),
    files.map((f) => h("option", { value: `pasta:${f}` }, `engine/musicas · ${f}`)));
  const up = h("input", { type: "file", accept: "audio/mpeg,audio/wav,audio/mp4,audio/ogg", "aria-label": "Upload de música" });
  const vol = h("input", { type: "range", min: -30, max: -6, step: 1, value: pr.music?.volume_db ?? -18, "aria-label": "Volume da música" });
  const volLbl = h("span", { class: "small muted" }, `${vol.value} dB`);
  vol.addEventListener("input", () => { volLbl.textContent = `${vol.value} dB`; });
  const btn = h("button", { class: "btn-gold", type: "button" }, pr.render ? "Montar de novo" : "Montar vídeo");
  btn.disabled = !ready || !online || pr.stage_status.montagem === "gerando";
  pend.addEventListener("change", () => { btn.disabled = !(ready || (pend.checked && narrOk)) || !online || pr.stage_status.montagem === "gerando"; });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try {
      let mus = null;
      if (up.files[0]) {
        const f = up.files[0];
        const path = `${ctx.session.user.id}/${pr.id}/musica_upload.${f.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "")}`;
        const { error } = await supabase.storage.from("producoes").upload(path, f, { upsert: true, contentType: f.type });
        if (error) throw error;
        mus = { source: "upload", path, name: f.name };
      } else if (music.value) mus = { source: "pasta", name: music.value.slice(6) };
      await engine(`/producao/${pr.id}/montar`, { method: "POST", body: { music: mus, volume_db: Number(vol.value), allow_placeholders: pend.checked } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); btn.disabled = false; }
  });
  const player = h("div");
  if (pr.render?.path) signed(pr.render.path).then((u) => u && fill(player, h("video", { class: "pd-video", controls: true, src: u, playsinline: true })));
  return stageCard("montagem", "4 · Montagem", pr,
    h("div", { class: "card-label" }, "Prévia muda"),
    h("p", { class: "small muted" }, "Sem áudio: as cenas na duração estimada, com a legenda estimada, para conferir imagens e clipes."),
    previewBlock(env),
    h("div", { class: "card-label" }, "Vídeo final"),
    !ready && h("p", { class: "muted small" }, !pr.narration?.path ? "Envie o áudio na etapa Narração para montar o vídeo final."
      : pr.stage_status.narracao === "revisar" ? "Ouça os avisos da narração e clique em “Ouvi, está certo”." : "Aprove o visual para montar."),
    pr.narration?.provisional && h("p", { class: "small text-bad" }, "Voz provisória: o vídeo sai marcado para não publicar."),
    h("p", { class: "small muted" }, `${longo ? "1920×1080 (vídeo longo) · cartela de capítulo por ~2 s" : "1080×1920"} · legendas palavra a palavra em dourado (tempos do áudio real) · zoom/pan nas imagens · música abaixa sozinha quando há voz.`),
    await jobProgress(pr),
    longo && h("label", { class: "small" }, pend, " Montar mesmo com cenas sem imagem (cartela “imagem pendente”) — só para teste"),
    h("div", { class: "nf-filters" }, music, h("label", { class: "nf-select" }, h("span", {}, "ou upload"), up),
      h("label", { class: "nf-select" }, h("span", {}, "Volume da música"), vol), volLbl, btn),
    pr.render && h("p", { class: "small muted" }, `${pr.render.duration_s}s · ${pr.render.size_mb} MB · ${pr.render.width}×${pr.render.height}${pr.music ? ` · música: ${pr.music.name}` : ""}`,
      pr.render.placeholders ? h("span", { class: "text-bad" }, ` · ${pr.render.placeholders} cenas em cartela (teste, não publicar)`) : ""),
    player, m);
}

// ---------- 5. Publicação ----------
async function stagePublicacao(pr, doc) {
  const p = pr.publish || {};
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, p.titulos ? "Gerar de novo (pago)" : "Gerar títulos, descrição e tags (IA)");
  gen.disabled = pr.stage_status.roteiro !== "pronto";
  gen.addEventListener("click", async () => {
    gen.disabled = true; setMsg(m, "Escrevendo…");
    try {
      const res = await callAIPayload(doc ? "producao_publicacao_doc" : "producao_publicacao", { production_id: pr.id }, { force: !!p.titulos });
      if (res.status === "recusado") throw new Error("recusado pela IA");
      await patch(pr.id, { publish: { ...p, ...res.output }, ai_cost_usd: Number(pr.ai_cost_usd) + Number(res.cost_usd || 0),
        stage_status: { ...pr.stage_status, publicacao: p.thumb_path ? "pronto" : "revisar" } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); gen.disabled = false; }
  });
  const credits = (pr.credits || []).map((c) => c.credit);
  const desc = doc ? (p.titulos ? (p.descricao_final || buildDescription(pr, doc, p)) : "") : p.descricao ? `${p.descricao}${credits.length ? `\n\nCréditos:\n${credits.join("\n")}` : ""}` : "";
  const copy = (txt, l) => { const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, l); b.addEventListener("click", () => navigator.clipboard.writeText(txt).then(() => { b.textContent = "Copiado ✓"; })); return b; };

  const sceneSel = h("select", { "aria-label": "Cena da capa" }, (pr.scenes || []).map((s) => h("option", { value: s.idx }, `Cena ${s.idx + 1}`)));
  const ttxt = h("input", { class: "nf-search", maxlength: 60, value: p.texto_thumb || "", placeholder: "Texto da capa (até 4 palavras)" });
  const tbtn = h("button", { class: "btn-ghost", type: "button" }, "Gerar thumb");
  tbtn.disabled = !pr.render || !online;
  tbtn.addEventListener("click", async () => {
    tbtn.disabled = true; setMsg(m, "Gerando a thumb…");
    try {
      await engine(`/producao/${pr.id}/thumb`, { method: "POST", body: { scene_idx: Number(sceneSel.value), text: ttxt.value.trim() || "…" } });
      const { data: fresh } = await supabase.from("productions").select("publish,stage_status").eq("id", pr.id).single();
      if (fresh.publish?.titulos) await patch(pr.id, { stage_status: { ...fresh.stage_status, publicacao: "pronto" } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); tbtn.disabled = false; }
  });
  const thumbImg = h("div");
  if (p.thumb_path) signed(p.thumb_path).then((u) => u && fill(thumbImg, h("img", { class: "pd-thumb", src: u, alt: "Thumb" })));

  return stageCard("publicacao", "5 · Publicação", pr,
    pr.narration?.provisional && h("div", { class: "pd-gate small text-bad" }, h("strong", {}, "Voz provisória: não publicar."), " Envie a narração definitiva e monte de novo antes de publicar."),
    h("div", { class: "ai-actions" }, gen), m,
    p.titulos && [
      h("div", { class: "card-label" }, "3 títulos"),
      h("ul", { class: "bd-titles" }, p.titulos.map((t) => h("li", {}, h("span", {}, t), copy(t, "Copiar")))),
      doc ? docDescEditor(pr, doc, p, desc) : [
        h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Descrição (com créditos)"), copy(desc, "Copiar")),
        h("pre", { class: "bd-pre" }, desc)],
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Tags"), copy(p.tags.join(", "), "Copiar")),
      h("p", { class: "small" }, p.tags.join(", ")),
    ],
    h("div", { class: "card-label" }, "Thumb (capa 1080×1920)"),
    h("div", { class: "nf-filters" }, sceneSel, ttxt, tbtn),
    thumbImg,
    h("p", { class: "muted small" }, "O envio para o YouTube (OAuth oficial) entra na etapa Publicar."));
}

function docDescEditor(pr, doc, p, desc) {
  const ta = h("textarea", { class: "si-note", rows: 16, maxlength: 5000 }); ta.value = desc;
  const disc = h("input", { class: "nf-search", maxlength: 1000, value: pr.disclaimer || DEFAULT_DISCLAIMER, "aria-label": "Aviso" });
  const m = msgBox();
  const save = h("button", { class: "btn-ghost", type: "button" }, "Salvar descrição");
  save.addEventListener("click", async () => {
    try { await patch(pr.id, { publish: { ...p, descricao_final: ta.value }, disclaimer: disc.value.trim() }); setMsg(m, "Salvo ✓"); }
    catch (e) { setMsg(m, e.message, true); }
  });
  const rebuild = h("button", { class: "btn-ghost", type: "button" }, "Remontar fontes e créditos");
  rebuild.addEventListener("click", () => { ta.value = buildDescription({ ...pr, disclaimer: disc.value.trim() }, doc, p); });
  const cp = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Copiar");
  cp.addEventListener("click", () => navigator.clipboard.writeText(ta.value).then(() => { cp.textContent = "Copiado ✓"; }));
  return [
    h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Descrição (resumo, capítulos, fontes, créditos e aviso) — editável"), cp),
    ta, h("label", { class: "nf-select" }, h("span", {}, "Aviso"), disc),
    h("div", { class: "ai-actions" }, save, rebuild), m,
    p.hashtags?.length && h("p", { class: "small" }, p.hashtags.join(" ")),
  ];
}

// ======================= entrada =======================
export function renderProduction(main, context) {
  ctx = context;
  clearTimeout(pollTimer);
  if (unsub) unsub();
  let first = true;
  unsub = onEngineChange(({ online: o }) => {
    const changed = o !== online;
    online = o;
    if (first) { first = false; return; }
    if (changed && location.hash.startsWith("#/producao")) route();
  });
  const route = () => {
    const id = Number(ctx.params.get("id"));
    if (id > 0) renderDetail(main, id); else renderList(main);
  };
  route();
}

// ---------- barra de "próximo passo" (tema Neo): a próxima ação necessária + etapas em pontinhos ----------
function nextStepBar(pr, st) {
  const scenes = pr.scenes || [];
  const faltam = scenes.filter((s) => s.reuse_of == null && !s.media?.path);
  const primeira = faltam[0];
  const go = (id) => (e) => { e.preventDefault(); document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "center" }); };
  let txt, label, href = "#", onclick = null;
  if (st.roteiro !== "pronto") { txt = "Roteiro ainda não aprovado"; label = "Revisar o roteiro"; }
  else if (faltam.length) { txt = `Faltam ${faltam.length} ${faltam.length === 1 ? "imagem" : "imagens"}`; label = "Anexar imagens"; onclick = go(`cena-${primeira.idx}`); }
  else if (!pr.visual_approved_at && resumoCheck(scenes).travam.length) {
    const r = resumoCheck(scenes);
    const alvo = scenes.find((s) => s.idx === r.travam[0]);
    txt = `Checar as imagens: ${r.pendente} pendentes, ${r.reprovada} reprovadas`; label = "Checar as imagens"; onclick = go(`cena-${alvo.idx}`);
  }
  else if (!pr.visual_approved_at) { txt = "Imagens prontas"; label = "Aprovar o visual"; }
  else if (st.narracao !== "pronto") { txt = "Falta a narração"; label = "Enviar a narração"; }
  else if (st.montagem !== "pronto") { txt = "Tudo pronto para montar"; label = "Montar o vídeo"; }
  else { txt = "Vídeo montado"; label = "Ir para Publicar"; href = "#/publicar"; }
  const dots = [["roteiro", "Roteiro"], ["visual", "Imagens"], ["narracao", "Narração"], ["montagem", "Montagem"], ["publicacao", "Publicação"]];
  const btn = h("a", { class: "btn-gold btn-primary", href }, `${label} →`);
  if (onclick) btn.addEventListener("click", onclick);
  return h("div", { class: "neo-next" },
    h("div", {}, h("div", { class: "small muted" }, "Próximo passo"), h("strong", {}, txt)),
    h("div", { class: "neo-steps" }, dots.map(([k, l]) => h("span", {}, h("span", { class: `neo-dot ${st[k] === "pronto" ? "ok" : st[k] === "gerando" ? "now" : ""}` }), l))),
    btn);
}
