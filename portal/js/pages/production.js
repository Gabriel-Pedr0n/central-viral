// Produção de Shorts 9:16: ideia salva + fórmula → roteiro → narração → visual → montagem → publicação.
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, fmtInt, timeAgo } from "../dom.js";
import { engineRequest, onEngineChange } from "../engine.js";
import { callAIPayload } from "../ai.js";

const STAGES = [
  ["roteiro", "1 · Roteiro"], ["narracao", "2 · Narração"], ["visual", "3 · Visual"],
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
  const [{ data: prods }, { data: ideas }, { data: forms }, { data: chans }, { data: act }] = await Promise.all([
    supabase.from("productions").select("id,title,stage_status,created_at,ai_cost_usd,tts_chars").order("created_at", { ascending: false }).limit(50),
    supabase.from("saved_ideas").select("id,title,status").neq("status", "descartada").order("created_at", { ascending: false }).limit(200),
    supabase.from("formulas").select("id,name,kind").order("kind", { ascending: false }),
    supabase.from("my_channels").select("*").order("name"),
    supabase.from("settings").select("value").eq("key", "formula.ativa").maybeSingle(),
  ]);
  const activeId = Number(act?.value?.value) || null;
  const opt = (v, l) => h("option", { value: v }, l);
  const ideaSel = h("select", { "aria-label": "Ideia" }, opt("", ideas?.length ? "Escolha uma ideia salva…" : "Nenhuma ideia salva"), (ideas || []).map((i) => opt(i.id, i.title)));
  const formSel = h("select", { "aria-label": "Fórmula" }, (forms || []).map((f) => opt(f.id, `${f.name} (${f.kind === "shorts" ? "Shorts" : "Longo"})${f.id === activeId ? " · em uso" : ""}`)));
  if (activeId) formSel.value = String(activeId);
  const chanSel = h("select", { "aria-label": "Canal" }, opt("", "Sem canal"), (chans || []).map((c) => opt(c.id, `${c.name}${c.eleven_voice_name ? ` · voz ${c.eleven_voice_name}` : ""}`)));
  const btn = h("button", { class: "btn-gold", type: "button" }, "Criar produção");
  const m = msgBox();
  btn.addEventListener("click", async () => {
    const idea = (ideas || []).find((i) => String(i.id) === ideaSel.value);
    if (!idea) { setMsg(m, "Escolha uma ideia salva.", true); return; }
    const { data, error } = await supabase.from("productions").insert({
      user_id: ctx.session.user.id, idea_id: idea.id, formula_id: Number(formSel.value) || null,
      channel_id: Number(chanSel.value) || null, title: idea.title.slice(0, 300),
    }).select("id").single();
    if (error) { setMsg(m, error.message, true); return; }
    location.hash = `#/producao?id=${data.id}`;
  });

  fill(main,
    h("div", { class: "nf-summary muted" }, "Shorts verticais 9:16 a partir de uma ideia salva e de uma fórmula. O vídeo longo vem numa próxima etapa."),
    h("div", { class: "card bd-form" },
      h("div", { class: "card-label" }, "Nova produção"),
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select pd-grow" }, h("span", {}, "Ideia"), ideaSel),
        h("label", { class: "nf-select" }, h("span", {}, "Fórmula"), formSel),
        h("label", { class: "nf-select" }, h("span", {}, "Canal (voz)"), chanSel)),
      h("div", { class: "ai-actions" }, btn), m),
    channelsCard(chans || []),
    h("h2", { class: "ai-group-title" }, "Produções"),
    (prods || []).length
      ? h("div", { class: "bd-list" }, prods.map((p) => h("a", { class: "bd-item pd-item", href: `#/producao?id=${p.id}` },
          h("div", { class: "bd-item-body" },
            h("div", { class: "bd-item-title" }, p.title),
            h("div", { class: "pd-stages" }, STAGES.map(([k, l]) => h("span", { class: "small" }, `${l.split(" · ")[1]} `, statusPill(p.stage_status[k])))),
            h("div", { class: "muted small" }, `${timeAgo(p.created_at, { withHours: true })} · IA ${fmtUsd(Number(p.ai_cost_usd))} · ${fmtInt(p.tts_chars)} caracteres de narração`)))))
      : h("div", { class: "nf-empty muted" }, "Nenhuma produção ainda."));
}

function channelsCard(chans) {
  const name = h("input", { class: "nf-search", placeholder: "Nome do canal", maxlength: 120 });
  const voiceSel = h("select", { "aria-label": "Voz" }, h("option", { value: "" }, "Carregue as vozes do ElevenLabs…"));
  const load = h("button", { class: "btn-ghost", type: "button" }, "Carregar vozes");
  const save = h("button", { class: "btn-gold", type: "button" }, "Salvar canal");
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
    });
    if (error) { setMsg(m, error.message, true); return; }
    renderList(document.getElementById("content"));
  });
  return h("details", { class: "card pd-channels" },
    h("summary", { class: "card-label" }, `Meus canais e vozes (${chans.length})`),
    chans.length ? h("ul", { class: "ai-list" }, chans.map((c) => h("li", {}, h("strong", {}, c.name), ` · voz: ${c.eleven_voice_name || "nenhuma"}`))) : null,
    h("div", { class: "nf-filters" }, name, voiceSel, load, save), m);
}

// ======================= detalhe =======================
async function renderDetail(main, pid) {
  clearTimeout(pollTimer);
  const { data: pr, error } = await supabase.from("productions").select("*").eq("id", pid).maybeSingle();
  if (error || !pr) { fill(main, h("div", { class: "nf-empty text-bad" }, error?.message || "Produção não encontrada.")); return; }
  const [{ data: formula }, { data: channel }] = await Promise.all([
    pr.formula_id ? supabase.from("formulas").select("name,recipe").eq("id", pr.formula_id).maybeSingle() : { data: null },
    pr.channel_id ? supabase.from("my_channels").select("*").eq("id", pr.channel_id).maybeSingle() : { data: null },
  ]);
  const st = pr.stage_status;
  const sections = [
    stageRoteiro(pr), stageNarracao(pr, channel), stageVisual(pr), await stageMontagem(pr), await stagePublicacao(pr),
  ];
  fill(main,
    h("a", { class: "link-gold small bd-back", href: "#/producao" }, "← Produções"),
    h("div", { class: "card pd-head" },
      h("h2", { class: "bd-title" }, pr.title),
      h("div", { class: "muted small" }, `Fórmula: ${formula?.name || "—"} · Canal: ${channel?.name || "—"} · IA ${fmtUsd(Number(pr.ai_cost_usd))} · ${fmtInt(pr.tts_chars)} caracteres de narração`),
      h("div", { class: "pd-stages" }, STAGES.map(([k, l]) => h("span", { class: "small" }, `${l} `, statusPill(st[k])))),
      !online && h("div", { class: "small text-bad" }, "Motor desconectado: narração, busca de mídia, montagem e thumb precisam do engine\\run.ps1.")),
    sections);
  if (Object.values(st).includes("gerando")) {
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
function stageRoteiro(pr) {
  const s = pr.script || {};
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, s.narracao ? "Gerar de novo (pago)" : "Gerar roteiro (IA)");
  gen.addEventListener("click", async () => {
    gen.disabled = true; setMsg(m, "Escrevendo o roteiro… (até 1 minuto)");
    try {
      const res = await callAIPayload("producao_roteiro", { production_id: pr.id }, { force: !!s.narracao });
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
  if (!s.narracao) return stageCard("roteiro", "1 · Roteiro", pr, h("p", { class: "muted small" }, "A IA escreve pela receita da fórmula, com 3 ganchos para você escolher. ~US$ 0,02–0,03."), h("div", { class: "ai-actions" }, gen), m);

  const hook = h("textarea", { class: "si-note", rows: 2, maxlength: 300 }); hook.value = s.gancho_escolhido || "";
  const body = h("textarea", { class: "si-note", rows: 8, maxlength: 3000 }); body.value = s.narracao;
  const words = () => `${(hook.value + " " + body.value).trim().split(/\s+/).length} palavras ≈ ${Math.round((hook.value + " " + body.value).trim().split(/\s+/).length / 2.5)}s`;
  const count = h("span", { class: "muted small" }, words());
  [hook, body].forEach((t) => t.addEventListener("input", () => { count.textContent = words(); }));
  const approve = h("button", { class: "btn-gold", type: "button" }, pr.stage_status.roteiro === "pronto" ? "Salvar alterações" : "Aprovar roteiro");
  approve.addEventListener("click", async () => {
    await patch(pr.id, { script: { ...s, gancho_escolhido: hook.value.trim(), narracao: body.value.trim() },
      stage_status: { ...pr.stage_status, roteiro: "pronto" } });
    reload(pr.id);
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
    h("div", { class: "ai-actions" }, approve, count, gen), m);
}

// ---------- 2. Narração ----------
function stageNarracao(pr, channel) {
  const m = msgBox();
  const voice = h("input", { class: "nf-search pd-voice", placeholder: "voice_id do ElevenLabs", value: channel?.eleven_voice_id || "" });
  const btn = h("button", { class: "btn-gold", type: "button" }, pr.narration ? "Narrar de novo" : "Gerar narração");
  btn.disabled = pr.stage_status.roteiro !== "pronto" || !online;
  btn.addEventListener("click", async () => {
    if (!/^[A-Za-z0-9]{10,40}$/.test(voice.value.trim())) { setMsg(m, "Informe a voz (salve uma no canal ou cole o voice_id).", true); return; }
    btn.disabled = true; setMsg(m, "Narrando com ElevenLabs (eleven_multilingual_v2)…");
    try { await engine(`/producao/${pr.id}/narracao`, { method: "POST", body: { voice_id: voice.value.trim() } }); reload(pr.id); }
    catch (e) { setMsg(m, e.message, true); btn.disabled = false; }
  });
  const player = h("div");
  if (pr.narration?.path) signed(pr.narration.path).then((u) => u && fill(player, h("audio", { controls: true, src: u, class: "pd-audio" })));
  return stageCard("narracao", "2 · Narração", pr,
    pr.stage_status.roteiro !== "pronto" && h("p", { class: "muted small" }, "Aprove o roteiro primeiro."),
    h("div", { class: "nf-filters" }, voice, btn),
    pr.narration && h("p", { class: "small muted" }, `${pr.narration.duration_s}s · ${fmtInt(pr.narration.chars)} caracteres · ${pr.narration.words.length} palavras com tempo (usadas nas legendas)`),
    player, m);
}

// ---------- 3. Visual ----------
function stageVisual(pr) {
  const scenes = pr.scenes || [];
  if (!scenes.length) return stageCard("visual", "3 · Visual", pr, h("p", { class: "muted small" }, "As cenas aparecem quando o roteiro for gerado."));
  const done = scenes.filter((s) => s.media?.path).length;
  return stageCard("visual", "3 · Visual", pr,
    h("p", { class: "small muted" }, `${done} de ${scenes.length} cenas com mídia. Escolha uma imagem/vídeo por cena (busca ou upload).`),
    scenes.map((s) => sceneRow(pr, s)),
    pr.credits?.length && h("details", { class: "ai-why" }, h("summary", {}, `Créditos (${pr.credits.length}) — vão para a descrição`),
      h("ul", { class: "ai-list" }, pr.credits.map((c) => h("li", {}, c.credit)))));
}

function sceneRow(pr, s) {
  const thumb = h("div", { class: "pd-scene-media" });
  if (s.media?.path) signed(s.media.path).then((u) => u && fill(thumb, s.media.kind === "video"
    ? h("video", { src: u, muted: true, loop: true, autoplay: true, playsinline: true })
    : h("img", { src: u, alt: "" })));
  const q = h("input", { class: "nf-search", value: s.busca_en || "", "aria-label": "Busca" });
  const provider = h("select", { "aria-label": "Base" },
    h("option", { value: "pixabay:image" }, "Pixabay · imagens"), h("option", { value: "pixabay:video" }, "Pixabay · vídeos"),
    h("option", { value: "wikimedia:image" }, "Wikimedia · imagens"));
  const results = h("div", { class: "pd-results" });
  const m = msgBox();
  const search = h("button", { class: "btn-ghost", type: "button" }, "Buscar");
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
          const use = h("button", { class: "btn-gold pd-use", type: "button" }, "Usar");
          use.addEventListener("click", async () => {
            use.disabled = true; use.textContent = "Baixando…";
            try { await engine(`/producao/${pr.id}/cena/${s.idx}/midia`, { method: "POST", body: { item: it } }); reload(pr.id); }
            catch (e) { setMsg(m, e.message, true); use.disabled = false; use.textContent = "Usar"; }
          });
          return h("div", { class: "pd-result" },
            h("img", { src: it.preview_url, alt: "", loading: "lazy", referrerpolicy: "no-referrer" }),
            h("div", { class: "pd-lic", title: it.credit }, `${it.kind === "video" ? "🎞 " : ""}${it.license}`),
            it.page_url && h("a", { class: "small link-gold", href: it.page_url, target: "_blank", rel: "noopener noreferrer" }, "origem"),
            use);
        }));
    } catch (e) { setMsg(m, e.message, true); }
  });
  const file = h("input", { type: "file", accept: "image/jpeg,image/png,image/webp,video/mp4", "aria-label": "Upload manual" });
  file.addEventListener("change", async () => {
    const f = file.files[0]; if (!f) return;
    if (f.size > 45e6) { setMsg(m, "Arquivo maior que 45 MB.", true); return; }
    setMsg(m, "Enviando…");
    const ext = f.name.split(".").pop().toLowerCase().replace(/[^a-z0-9]/g, "");
    const path = `${ctx.session.user.id}/${pr.id}/cena_${String(s.idx).padStart(2, "0")}_upload.${ext}`;
    const { error } = await supabase.storage.from("producoes").upload(path, f, { upsert: true, contentType: f.type });
    if (error) { setMsg(m, error.message, true); return; }
    // relê as cenas agora: o motor pode ter gravado mídia em outra cena enquanto a tela estava aberta
    const { data: fresh } = await supabase.from("productions").select("scenes,stage_status").eq("id", pr.id).single();
    const scenes = fresh.scenes.map((x) => x.idx === s.idx ? { ...x, media: { path, kind: f.type.startsWith("video") ? "video" : "image", provider: "upload", license: "upload próprio" } } : x);
    const done = scenes.every((x) => x.media?.path);
    await patch(pr.id, { scenes, stage_status: { ...fresh.stage_status, visual: done ? "pronto" : "pendente" } });
    reload(pr.id);
  });
  return h("div", { class: "pd-scene" },
    thumb,
    h("div", { class: "pd-scene-body" },
      h("div", { class: "small" }, h("strong", {}, `Cena ${s.idx + 1}: `), s.frase),
      h("div", { class: "small muted pd-prompt", title: "Prompt para gerar a imagem por IA" }, `Prompt: ${s.prompt_en}`),
      s.media && h("div", { class: "small text-ok" }, `✓ ${s.media.provider} · ${s.media.license || ""}`),
      h("div", { class: "nf-filters" }, provider, q, search, h("label", { class: "btn-ghost pd-upload" }, "Upload", file)),
      m, results));
}

// ---------- 4. Montagem ----------
async function stageMontagem(pr) {
  const m = msgBox();
  const ready = pr.stage_status.narracao === "pronto" && pr.stage_status.visual === "pronto";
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
      await engine(`/producao/${pr.id}/montar`, { method: "POST", body: { music: mus, volume_db: Number(vol.value) } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); btn.disabled = false; }
  });
  const player = h("div");
  if (pr.render?.path) signed(pr.render.path).then((u) => u && fill(player, h("video", { class: "pd-video", controls: true, src: u, playsinline: true })));
  return stageCard("montagem", "4 · Montagem", pr,
    !ready && h("p", { class: "muted small" }, "Precisa da narração e de mídia em todas as cenas."),
    h("p", { class: "small muted" }, "1080×1920 · legendas palavra a palavra · zoom lento nas imagens · música abaixa sozinha quando há voz. Freesound entra numa próxima etapa."),
    h("div", { class: "nf-filters" }, music, h("label", { class: "nf-select" }, h("span", {}, "ou upload"), up),
      h("label", { class: "nf-select" }, h("span", {}, "Volume da música"), vol), volLbl, btn),
    pr.render && h("p", { class: "small muted" }, `${pr.render.duration_s}s · ${pr.render.size_mb} MB · ${pr.render.width}×${pr.render.height}${pr.music ? ` · música: ${pr.music.name}` : ""}`),
    player, m);
}

// ---------- 5. Publicação ----------
async function stagePublicacao(pr) {
  const p = pr.publish || {};
  const m = msgBox();
  const gen = h("button", { class: "btn-gold", type: "button" }, p.titulos ? "Gerar de novo (pago)" : "Gerar títulos, descrição e tags (IA)");
  gen.disabled = pr.stage_status.roteiro !== "pronto";
  gen.addEventListener("click", async () => {
    gen.disabled = true; setMsg(m, "Escrevendo…");
    try {
      const res = await callAIPayload("producao_publicacao", { production_id: pr.id }, { force: !!p.titulos });
      if (res.status === "recusado") throw new Error("recusado pela IA");
      await patch(pr.id, { publish: { ...p, ...res.output }, ai_cost_usd: Number(pr.ai_cost_usd) + Number(res.cost_usd || 0),
        stage_status: { ...pr.stage_status, publicacao: p.thumb_path ? "pronto" : "revisar" } });
      reload(pr.id);
    } catch (e) { setMsg(m, e.message, true); gen.disabled = false; }
  });
  const credits = (pr.credits || []).map((c) => c.credit);
  const desc = p.descricao ? `${p.descricao}${credits.length ? `\n\nCréditos:\n${credits.join("\n")}` : ""}` : "";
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
    h("div", { class: "ai-actions" }, gen), m,
    p.titulos && [
      h("div", { class: "card-label" }, "3 títulos"),
      h("ul", { class: "bd-titles" }, p.titulos.map((t) => h("li", {}, h("span", {}, t), copy(t, "Copiar")))),
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Descrição (com créditos)"), copy(desc, "Copiar")),
      h("pre", { class: "bd-pre" }, desc),
      h("div", { class: "bd-section-head" }, h("div", { class: "card-label" }, "Tags"), copy(p.tags.join(", "), "Copiar")),
      h("p", { class: "small" }, p.tags.join(", ")),
    ],
    h("div", { class: "card-label" }, "Thumb (capa 1080×1920)"),
    h("div", { class: "nf-filters" }, sceneSel, ttxt, tbtn),
    thumbImg,
    h("p", { class: "muted small" }, "O envio para o YouTube (OAuth oficial) entra na etapa Publicar."));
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
