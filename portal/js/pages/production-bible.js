// Estúdio Visual (Fase 3): Bíblia Visual, prompts de todas as cenas, reaproveitamento de imagens, contador e 3 thumbs.
// Foco: vídeo longo 16:9 (50–75 cenas). Upload manual é o padrão; bancos livres em segundo; OpenAI/Gemini só com chave.
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, detalhes } from "../dom.js";
import { callAIPayload } from "../ai.js";

const PROVIDERS = {
  upload: "Upload manual (Gemini/ChatGPT)", banco: "Banco livre (Pixabay, Wikimedia, Openverse)",
  openai: "OpenAI GPT Image (sem chave)", gemini: "Gemini API (desligado)",
};
const FRAMINGS = { normal: "zoom lento", zoom_in: "zoom in", zoom_out: "zoom out", pan_esquerda: "pan ←", pan_direita: "pan →", detalhe: "detalhe" };
const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "muted"}`; el.textContent = t; };
const copyBtn = (label, getText, title) => {
  const b = h("button", { class: "btn-ghost bd-copy", type: "button", title: title || "" }, label);
  b.addEventListener("click", () => navigator.clipboard.writeText(getText()).then(() => { b.textContent = "Copiado ✓"; setTimeout(() => { b.textContent = label; }, 1500); }));
  return b;
};

/** Troca @CODIGO/#CODIGO pela descrição completa (para Gemini/ChatGPT, que não conhecem os códigos). */
export function expandCodes(prompt, bible) {
  if (!prompt || !bible) return prompt || "";
  let out = prompt;
  for (const e of [...(bible.characters || []), ...(bible.locations || [])]) {
    if (!e.codigo) continue;
    const esc = e.codigo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`${esc}(?![A-Z0-9_])`, "g"), `(${e.descricao_en})`);
  }
  return out;
}

/** Validação de coerência (código, sem custo). */
export function validateScene(s, bible) {
  const issues = [];
  const p = s.prompt_en || "";
  if (!p) return ["sem prompt"];
  const known = new Set([...(bible?.characters || []), ...(bible?.locations || [])].map((e) => e.codigo));
  for (const code of p.match(/[@#][A-Z0-9_]{2,}/g) || []) {
    if (/^#[0-9A-F]{3}([0-9A-F]{3})?$/.test(code)) continue; // cor hex, não é local
    if (!known.has(code)) issues.push(`código ${code} não está na Bíblia`);
  }
  const line = bible?.style?.linha_estilo_en;
  if (line && !p.toLowerCase().includes(line.toLowerCase().slice(0, 40))) issues.push("falta a linha de estilo da Bíblia");
  if (!(s.prompt_parts?.continuidade || "").trim()) issues.push("falta a linha de continuidade");
  return issues;
}

/** Contador de imagens únicas (cenas que reaproveitam não contam). */
export function imageCounter(scenes) {
  const uniq = scenes.filter((s) => s.reuse_of == null);
  const done = uniq.filter((s) => s.media?.path).length;
  return { scenes: scenes.length, unique: uniq.length, done, missing: uniq.length - done, reused: scenes.length - uniq.length };
}

async function loadBible(pr) {
  if (!pr.visual_bible_id) return null;
  const { data } = await supabase.from("visual_bibles").select("*").eq("id", pr.visual_bible_id).maybeSingle();
  return data;
}

async function saveScenes(pr, scenes) {
  const { data, error } = await supabase.from("productions").update({ scenes }).eq("id", pr.id).select("id");
  if (error || !data?.length) throw new Error(error?.message || "não gravou: recarregue e entre de novo");
  pr.scenes = scenes;
}

export async function stageBible(env) {
  const { pr } = env;
  const bible = await loadBible(pr);
  const longo = pr.format === "long";
  const m = msgBox();
  const scenes = pr.scenes || [];

  // ---- esboço do vídeo longo (teste; o roteiro em capítulos vem na etapa do vídeo longo) ----
  const outline = longo && !scenes.length && (() => {
    const b = h("button", { class: "btn-gold", type: "button" }, "Esboçar cenas do vídeo longo (~8 min, IA ~US$ 0,05)");
    b.addEventListener("click", async () => {
      b.disabled = true; say(m, "Esboçando capítulos e cenas…");
      try {
        const res = await callAIPayload("esboco_cenas", { production_id: pr.id, minutos: 8 });
        const list = [];
        res.output.capitulos.forEach((c) => c.cenas.forEach((s) => list.push({ idx: list.length, capitulo: c.titulo, frase: s.frase, visual_pt: s.visual_pt })));
        await saveScenes(pr, list);
        await supabase.from("productions").update({ script: { narracao: list.map((s) => s.frase).join(" "), capitulos: res.output.capitulos.map((c) => c.titulo) } }).eq("id", pr.id).select("id");
        env.reload();
      } catch (e) { say(m, e.message, true); b.disabled = false; }
    });
    return h("div", { class: "pd-gate" }, h("p", { class: "small" }, "Vídeo longo sem cenas ainda. Para testar o Estúdio Visual, gere um esboço (capítulos + cenas). O roteiro completo em capítulos chega na etapa do vídeo longo."), b);
  })();

  // ---- Bíblia ----
  const mkBible = h("button", { class: "btn-gold", type: "button" }, bible ? "Gerar a Bíblia de novo (IA)" : `Criar Bíblia Visual (IA ~${fmtUsd(0.02)})`);
  mkBible.addEventListener("click", async () => {
    mkBible.disabled = true; say(m, pr.dna_sheet_id ? "Criando a Bíblia a partir da Ficha DNA (só técnica e formato; estilo próprio)…" : "Criando a Bíblia…");
    try {
      const res = await callAIPayload("biblia_visual", { production_id: pr.id }, { force: !!bible });
      const o = res.output;
      const row = {
        production_id: pr.id, name: o.nome.slice(0, 120),
        style: { tecnica: o.tecnica, paleta: o.paleta, luz: o.luz, lente: o.lente, textura: o.textura, proporcao: o.proporcao, linha_estilo_en: o.linha_estilo_en },
        characters: o.personagens, locations: o.locais, typography: o.tipografia, negatives: o.negativas,
        source: pr.dna_sheet_id ? "ficha_dna" : "manual",
      };
      const q = bible ? supabase.from("visual_bibles").update(row).eq("id", bible.id).select("id").single()
        : supabase.from("visual_bibles").insert(row).select("id").single();
      const { data, error } = await q;
      if (error) throw error;
      await supabase.from("productions").update({ visual_bible_id: data.id, style_block: o.linha_estilo_en.slice(0, 3000) }).eq("id", pr.id).select("id");
      env.reload();
    } catch (e) { say(m, e.message, true); mkBible.disabled = false; }
  });

  const bibleView = bible && h("div", { class: "lab-kv small" },
    h("div", {}, h("strong", {}, "Linha de estilo (abre todos os prompts): "), h("code", {}, bible.style?.linha_estilo_en || "—")),
    h("div", {}, h("strong", {}, "Técnica: "), bible.style?.tecnica || "—"),
    h("div", {}, h("strong", {}, "Paleta: "), (bible.style?.paleta || []).join(" · ")),
    h("div", {}, h("strong", {}, "Luz / lente / textura: "), [bible.style?.luz, bible.style?.lente, bible.style?.textura].filter(Boolean).join(" · ")),
    h("div", {}, h("strong", {}, "Proporção: "), bible.style?.proporcao || (longo ? "16:9" : "9:16")),
    h("div", {}, h("strong", {}, "Personagens: "), (bible.characters || []).length ? h("ul", { class: "ai-list" }, bible.characters.map((c) => h("li", {}, h("code", {}, c.codigo), ` — ${c.descricao_pt}`))) : "nenhum"),
    h("div", {}, h("strong", {}, "Locais: "), h("ul", { class: "ai-list" }, (bible.locations || []).map((c) => h("li", {}, h("code", {}, c.codigo), ` — ${c.descricao_pt}`)))),
    h("div", {}, h("strong", {}, "Tipografia: "), bible.typography || "—"),
    h("div", {}, h("strong", {}, "Regras negativas: "), (bible.negatives || []).join("; ")),
    editBible(bible, env));

  const bibleCard = h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Bíblia Visual ", who("ai"), " ", who("you")),
      h("span", { class: "small muted" }, longo ? "vídeo longo · 16:9 (1920×1080)" : "Short · 9:16")),
    outline,
    bible ? h("div", { class: "small" }, h("strong", {}, bible.name || "Bíblia Visual"), h("span", { class: "muted" }, ` · ${bible.style?.tecnica || ""}`.slice(0, 160))) : "",
    bibleView ? detalhes("Estilo completo, personagens, locais e editor da Bíblia", bibleView) : "",
    h("div", { class: "ai-actions" }, mkBible), m);

  if (!bible || !scenes.length) return [bibleCard];
  // o bloco antigo "Prompts das cenas" (gerar prompts ~US$ 0,05 e a lista com upload/reaproveitar/enquadramento) saiu da tela:
  // cada cena da etapa Visual agora tem imagem → anexo → vídeo num lugar só, e o "Detalhar" novo substitui o gerador.
  // promptsCard continua no arquivo (dados e funções das produções antigas não mudam).
  return [bibleCard, thumbsCard(env, bible)];
}

function editBible(bible, env) {
  const ta = h("textarea", { class: "si-note", rows: 12 });
  ta.value = JSON.stringify({ style: bible.style, characters: bible.characters, locations: bible.locations, typography: bible.typography, negatives: bible.negatives }, null, 2);
  const save = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar Bíblia");
  const mm = h("span", { class: "small" });
  save.addEventListener("click", async () => {
    let v; try { v = JSON.parse(ta.value); } catch { mm.className = "small text-bad"; mm.textContent = "JSON inválido"; return; }
    const { data, error } = await supabase.from("visual_bibles").update(v).eq("id", bible.id).select("id");
    mm.className = error || !data?.length ? "small text-bad" : "small text-ok";
    mm.textContent = error ? error.message : data?.length ? "salvo ✓" : "não gravou";
    if (!error && data?.length) env.reload();
  });
  return h("details", { class: "ai-why" }, h("summary", {}, "Editar a Bíblia (você)"), ta, h("div", { class: "ai-actions" }, save, mm));
}

function promptsCard(env, bible) {
  const { pr } = env;
  const scenes = pr.scenes;
  const m = msgBox();
  const has = scenes.some((s) => s.prompt_en);
  const gen = h("button", { class: "btn-gold", type: "button" }, has ? "Gerar os prompts de novo (IA)" : `Gerar prompts de todas as cenas (IA ~${fmtUsd(scenes.length > 30 ? 0.12 : 0.05)})`);
  gen.addEventListener("click", async () => {
    gen.disabled = true;
    try {
      // em lotes de 14 cenas (a resposta inteira de um vídeo longo não cabe numa chamada); cada lote é salvo,
      // então dá para parar e continuar depois sem perder o que já foi feito
      const LOTE = 14;
      let cur = [...scenes];
      for (let desde = 0; desde < cur.length; desde += LOTE) {
        const ate = Math.min(desde + LOTE - 1, cur.length - 1);
        say(m, `Escrevendo os prompts das cenas ${desde + 1}–${ate + 1} de ${cur.length}…`);
        const res = await callAIPayload("prompts_cenas", { production_id: pr.id, desde, ate }, { force: has });
        cur = mergePrompts(cur, res.output.cenas);
        await saveScenes(pr, cur);
      }
      env.reload();
    } catch (e) { say(m, e.message, true); gen.disabled = false; }
  });
  function mergePrompts(scenes, cenas) {
      const byIdx = Object.fromEntries(cenas.map((c) => [c.idx, c]));
      return scenes.map((s, i) => {
        const c = byIdx[i];
        if (!c) return s;
        const reuse = Number.isInteger(c.reaproveitar_de) && c.reaproveitar_de >= 0 && c.reaproveitar_de < i ? c.reaproveitar_de : null;
        return { ...s, prompt_en: c.prompt_en, rotulo_pt: c.rotulo_pt, framing: c.enquadramento || "normal",
          prompt_parts: { sujeito: c.sujeito, acao: c.acao, cenario_luz: c.cenario_luz, camera: c.camera, continuidade: c.continuidade },
          reuse_of: s.media?.path ? (s.reuse_of ?? null) : reuse, provider: s.provider || "upload" };
      });
  }

  const cnt = imageCounter(scenes);
  const missingUnique = scenes.filter((s) => s.reuse_of == null && !s.media?.path && s.prompt_en);
  const counter = h("div", { class: `pd-gate ${cnt.missing ? "" : "ok"}` },
    h("strong", {}, `Imagens únicas: ${cnt.done} de ${cnt.unique} prontas — faltam ${cnt.missing}`), " ", who("code"),
    h("div", { class: "small muted" }, `${cnt.scenes} cenas · ${cnt.reused} reaproveitam a imagem de outra cena com outro enquadramento. Tudo fica salvo: dá para continuar outro dia.`),
    missingUnique.length ? h("div", { class: "ai-actions" },
      copyBtn(`Copiar os ${missingUnique.length} prompts que faltam (Gemini/ChatGPT)`, () => missingUnique.map((s) => `Cena ${s.idx + 1}:\n${expandCodes(s.prompt_en, bible)}`).join("\n\n"))) : null);

  const list = h("ol", { class: "vb-scenes" }, scenes.map((s, i) => sceneRow(env, bible, s, i)));
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Prompts das cenas ", who("ai")),
      h("span", { class: "small muted" }, `${scenes.length} cenas`)),
    h("p", { class: "small muted" }, "“Copiar” troca @personagem e #local pela descrição completa da Bíblia (o Gemini e o ChatGPT não conhecem os códigos). “Copiar p/ Flow” mantém o @: o personagem precisa estar cadastrado no Flow."),
    h("div", { class: "ai-actions" }, gen), m, counter, list);
}

function sceneRow(env, bible, s, i) {
  const { pr } = env;
  const issues = validateScene(s, bible);
  const prov = h("select", { "aria-label": `Provedor da cena ${i + 1}` }, Object.entries(PROVIDERS).map(([k, l]) =>
    h("option", { value: k, disabled: k === "openai" || k === "gemini" }, l)));
  prov.value = s.provider || "upload";
  const reuse = h("select", { "aria-label": `Imagem da cena ${i + 1}` },
    h("option", { value: "" }, "Imagem nova"),
    pr.scenes.filter((x, j) => j !== i).map((x) => h("option", { value: x.idx }, `Reaproveitar cena ${x.idx + 1}`)));  // qualquer cena (a abertura pode usar uma imagem de depois)
  reuse.value = s.reuse_of != null ? String(s.reuse_of) : "";
  const framing = h("select", { "aria-label": `Enquadramento da cena ${i + 1}` }, Object.entries(FRAMINGS).map(([k, l]) => h("option", { value: k }, l)));
  framing.value = s.framing || "normal";
  const mm = h("span", { class: "small" });
  const persist = async () => {
    const next = pr.scenes.map((x, j) => (j === i ? { ...x, provider: prov.value, reuse_of: reuse.value === "" ? null : Number(reuse.value), framing: framing.value } : x));
    try { await saveScenes(pr, next); mm.className = "small text-ok"; mm.textContent = "salvo ✓"; } catch (e) { mm.className = "small text-bad"; mm.textContent = e.message; }
  };
  [prov, reuse, framing].forEach((el) => el.addEventListener("change", persist));
  const instr = h("input", { class: "nf-search", placeholder: "Editar com instrução (ex.: mais escuro, de costas)", maxlength: 300 });
  const edit = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Aplicar (IA ~US$ 0,01)");
  edit.addEventListener("click", async () => {
    if (instr.value.trim().length < 3) return;
    edit.disabled = true;
    try {
      const res = await callAIPayload("editar_prompt", { production_id: pr.id, scene_idx: i, instrucao: instr.value.trim() });
      const next = pr.scenes.map((x, j) => (j === i ? { ...x, prompt_en: res.output.prompt_en } : x));
      await saveScenes(pr, next); env.reload();
    } catch (e) { mm.className = "small text-bad"; mm.textContent = e.message; edit.disabled = false; }
  });
  const status = s.media?.path ? h("span", { class: "text-ok" }, "✓ imagem")
    : s.reuse_of != null ? h("span", { class: "muted" }, `↺ usa a cena ${Number(s.reuse_of) + 1}`) : h("span", { class: "text-bad" }, "falta imagem");
  return h("li", { class: "vb-scene" },
    h("div", { class: "small" }, h("strong", {}, `Cena ${i + 1}`), s.capitulo ? h("span", { class: "muted" }, ` · ${s.capitulo}`) : "", " · ", status),
    h("div", { class: "small" }, s.rotulo_pt || s.visual_pt || s.frase),
    s.prompt_en && h("details", { class: "ai-why" }, h("summary", {}, "Prompt"), h("pre", { class: "bd-pre" }, s.prompt_en)),
    issues.length && s.prompt_en ? h("div", { class: "small text-bad" }, `Coerência: ${issues.join("; ")}`) : null,
    h("div", { class: "nf-filters" }, prov, reuse, framing,
      s.prompt_en && copyBtn("Copiar (Gemini/ChatGPT)", () => expandCodes(s.prompt_en, bible)),
      s.prompt_en && copyBtn("Copiar p/ Flow (@)", () => s.prompt_en, "Mantém @personagem: cadastre o personagem no Flow antes"), mm),
    s.prompt_en && h("div", { class: "nf-filters" }, instr, edit));
}

function thumbsCard(env, bible) {
  const { pr } = env;
  const pub = pr.publish || {};
  const m = msgBox();
  const box = h("div");
  const concepts = pub.thumb_concepts || [];
  const gen = h("button", { class: "btn-ghost", type: "button" }, concepts.length ? "Novos conceitos (IA)" : `3 conceitos de thumb (IA ~${fmtUsd(0.02)})`);
  gen.addEventListener("click", async () => {
    gen.disabled = true; say(m, "Pensando em 3 capas…");
    try {
      const res = await callAIPayload("thumbs_conceitos", { production_id: pr.id }, { force: concepts.length > 0 });
      await supabase.from("productions").update({ publish: { ...pub, thumb_concepts: res.output.conceitos } }).eq("id", pr.id).select("id");
      env.reload();
    } catch (e) { say(m, e.message, true); gen.disabled = false; }
  });
  const withImg = pr.scenes.filter((s) => s.media?.path && s.media.kind !== "video");
  // imagens guardadas (ex.: a antiga da cena 1) também servem de fundo
  const reserva = (pub.imagens_reserva || []).filter((x) => x?.path && x.kind !== "video");
  const rows = concepts.map((c, i) => {
    const txt = h("input", { class: "nf-search", maxlength: 40, value: c.texto });
    const wc = h("span", { class: "small" });
    const count = () => { const n = txt.value.trim().split(/\s+/).filter(Boolean).length; wc.textContent = `${n}/4 palavras`; wc.className = `small ${n > 4 ? "text-bad" : "muted"}`; };
    txt.addEventListener("input", count); count();
    const sel = h("select", { "aria-label": `Fundo da thumb ${i + 1}` }, h("option", { value: "" }, withImg.length ? "Escolha a cena de fundo" : "Nenhuma cena com imagem ainda"),
      withImg.map((s) => h("option", { value: s.idx }, `Cena ${s.idx + 1}`)),
      reserva.map((x, k) => h("option", { value: `r${k}` }, `Guardada: ${x.origem || `imagem ${k + 1}`}`)));
    if (withImg.some((s) => s.idx === c.cena_sugerida)) sel.value = String(c.cena_sugerida);
    else if (withImg[i]) sel.value = String(withImg[i].idx);
    else if (reserva.length) sel.value = "r0";
    return { c, txt, sel, el: h("div", { class: "card" }, h("strong", { class: "small" }, `Thumb ${i + 1}: `), h("span", { class: "small" }, c.conceito_pt),
      h("div", { class: "nf-filters" }, txt, wc, sel, copyBtn("Copiar prompt do fundo", () => expandCodes(c.prompt_fundo_en, bible)))) };
  });
  const make = concepts.length && h("button", { class: "btn-gold", type: "button", disabled: !env.online }, "Montar as 3 thumbs (motor, 1280×720 + 1080×1920)");
  make && make.addEventListener("click", async () => {
    make.disabled = true; say(m, "Montando no motor…");
    try {
      const items = rows.map((r) => {
        const v = r.sel.value;
        const bg = v.startsWith("r") ? { path: reserva[Number(v.slice(1))]?.path } : { scene_idx: v === "" ? null : Number(v) };
        return { texto: r.txt.value.trim() || r.c.texto, conceito: r.c.conceito_pt, ...bg };
      });
      // regra das 4 palavras primeiro (vale mesmo sem fundo escolhido)
      const longas = items.map((x, k) => [k + 1, x.texto.split(/\s+/).filter(Boolean).length]).filter(([, n]) => n > 4);
      if (longas.length) throw new Error(`texto com mais de 4 palavras na thumb ${longas.map(([k]) => k).join(", ")}: encurte antes de montar`);
      if (items.some((x) => !x.path && x.scene_idx == null)) throw new Error("escolha o fundo de cada thumb (cena com imagem ou imagem guardada)");
      await env.engine(`/producao/${pr.id}/thumbs`, { method: "POST", body: { items } });
      env.reload();
    } catch (e) { say(m, e.message, true); make.disabled = false; }
  });
  if (pub.thumbs?.length) {
    Promise.all(pub.thumbs.map(async (t) => Promise.all([env.signed(t.files["16x9"]), env.signed(t.files["9x16"])]))).then((urls) =>
      fill(box, h("div", { class: "vb-thumbs" }, urls.map(([a, b], i) => h("div", {},
        h("div", { class: "small muted" }, `Thumb ${i + 1}: ${pub.thumbs[i].texto}`),
        h("img", { class: "vb-thumb16", src: a, alt: `Thumb ${i + 1} 16:9` }), h("img", { class: "vb-thumb9", src: b, alt: `Thumb ${i + 1} 9:16` }))))));
  }
  return h("section", { class: "card bd-section pd-stage" },
    h("div", { class: "bd-section-head" }, h("h2", { class: "ai-group-title" }, "Thumbnails ", who("ai"), " ", who("code")),
      h("span", { class: "small muted" }, "texto aplicado pelo motor (nítido) · 1280×720 e 1080×1920")),
    h("div", { class: "ai-actions" }, gen), m, rows.map((r) => r.el), make && h("div", { class: "ai-actions" }, make), box);
}
