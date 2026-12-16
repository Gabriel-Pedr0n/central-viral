// Etapa Narração plugável: upload de áudio (padrão), voz provisória local (SAPI) e API ElevenLabs (desligada por padrão).
// O texto sai pronto para levar a qualquer ferramenta de voz; a duração é estimada (palavras ÷ ritmo) até haver áudio.
import { supabase } from "../supabase.js";
import { h, fill, fmtInt } from "../dom.js";

export const NARRATION_MODES = { upload: "Upload de áudio", provisoria: "Voz provisória local (SAPI)", elevenlabs: "API ElevenLabs" };
export const DEFAULT_WPM = 140;
const MAX_MIN = 30;
const words = (t) => (t || "").trim().split(/\s+/).filter(Boolean).length;
const fmtS = (s) => {
  s = Math.round(s);
  return s >= 60 ? `${Math.floor(s / 60)}min${String(s % 60).padStart(2, "0")}s` : `${s}s`;
};
const fmtT = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

export const channelWpm = (channel) => Number(channel?.wpm) || DEFAULT_WPM;

export async function elevenEnabled() {
  const { data } = await supabase.from("settings").select("value").eq("key", "narracao.elevenlabs").maybeSingle();
  return data?.value?.enabled === true;
}

/** Duração para as outras telas: real se houver áudio, senão estimada. */
export function durationInfo(pr, channel) {
  if (pr.narration?.duration_s) return { s: Number(pr.narration.duration_s), real: true };
  const sc = pr.script || {};
  return { s: words(`${sc.gancho_escolhido || ""} ${sc.narracao || ""}`) / channelWpm(channel) * 60, real: false };
}

export function stageNarracaoPlug(env, eleven) {
  const { pr, channel } = env;
  const sc = pr.script || {};
  const full = `${sc.gancho_escolhido || ""} ${sc.narracao || ""}`.trim();
  const wpm = channelWpm(channel);
  const scenes = pr.scenes || [];
  const nar = pr.narration;
  const al = pr.alignment || {};
  const busy = pr.stage_status.narracao === "gerando";
  const msg = h("div", { class: "ai-status small" });
  const say = (t, bad = false) => { msg.className = `ai-status small ${bad ? "text-bad" : "muted"}`; msg.textContent = t; };

  // ---- modo ----
  const mode = h("select", { "aria-label": "Modo de narração" }, Object.entries(NARRATION_MODES).map(([k, l]) =>
    h("option", { value: k, disabled: k === "elevenlabs" && !eleven }, k === "elevenlabs" && !eleven ? `${l} (desligado)` : l)));
  mode.value = pr.narration_mode === "elevenlabs" && !eleven ? "upload" : (pr.narration_mode || channel?.narration_mode || "upload");
  mode.addEventListener("change", async () => {
    const { error } = await supabase.from("productions").update({ narration_mode: mode.value }).eq("id", pr.id).select("id");
    if (error) say(error.message, true); else env.reload();
  });

  // ---- texto ----
  const copyBtn = (label, txt) => {
    const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, label);
    b.addEventListener("click", () => navigator.clipboard.writeText(txt).then(() => { b.textContent = "Copiado ✓"; setTimeout(() => { b.textContent = label; }, 1500); }));
    return b;
  };
  const perScene = scenes.map((s, i) => `[Cena ${i + 1}] ${i === 0 && sc.gancho_escolhido ? `${sc.gancho_escolhido} ` : ""}${s.frase || ""}`).join("\n\n");
  const totalW = words(full);
  const est = totalW / wpm * 60;

  const note = h("textarea", { class: "si-note", rows: 3, maxlength: 2000,
    placeholder: "Pronúncia: nomes estrangeiros, siglas… ex.: Chirila = “Kirila”; Ala Moana = “Ála Moána”; FBI = “éfe-bi-ái”" });
  note.value = pr.pronunciation_note ?? channel?.pronunciation_note ?? "";
  const saveNote = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar nota");
  saveNote.addEventListener("click", async () => {
    const { data, error } = await supabase.from("productions").update({ pronunciation_note: note.value.trim() || null }).eq("id", pr.id).select("id");
    say(error ? error.message : data?.length ? "Nota salva ✓ (também vai como dica para o Whisper reconhecer os nomes)." : "não gravou: recarregue e entre de novo", !!error || !data?.length);
  });

  const textBlock = h("details", { class: "ai-why", open: !nar },
    h("summary", {}, "Texto da narração"),
    h("div", { class: "nf-filters" }, copyBtn("Copiar texto completo", full), copyBtn("Copiar por cena", perScene)),
    h("p", { class: "small muted" }, `${fmtInt(full.length)} caracteres · ${fmtInt(totalW)} palavras · ~${fmtS(est)} a ${fmtInt(wpm)} palavras/min`,
      channel?.measured_wpm ? ` (último ritmo medido: ${channel.measured_wpm})` : ""),
    h("pre", { class: "bd-pre pd-nar-text" }, full),
    h("ol", { class: "ai-list small pd-nar-scenes" }, scenes.map((s, i) => {
      const t = `${i === 0 && sc.gancho_escolhido ? `${sc.gancho_escolhido} ` : ""}${s.frase || ""}`;
      return h("li", {}, h("span", { class: "muted" }, `~${fmtS(words(t) / wpm * 60)} · ${t.length} car. · `), t, " ", copyBtn("Copiar", t));
    })),
    h("div", { class: "card-label" }, "Nota de pronúncia"), note, h("div", { class: "ai-actions" }, saveNote));

  // ---- ação conforme o modo ----
  let action;
  if (mode.value === "upload") {
    const whole = h("input", { type: "file", accept: ".mp3,.wav,.m4a,.ogg,.flac,audio/*", "aria-label": "Áudio da narração inteira" });
    const parts = h("input", { type: "file", multiple: true, accept: ".mp3,.wav,.m4a,.ogg,.flac,audio/*", "aria-label": "Um áudio por cena" });
    const send = h("button", { class: "btn-gold", type: "button", disabled: busy || !env.online }, nar ? "Enviar outro áudio" : "Enviar e alinhar");
    send.addEventListener("click", async () => {
      const list = whole.files[0] ? [whole.files[0]] : [...parts.files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (!list.length) { say("Escolha o arquivo da narração (ou um por cena).", true); return; }
      if (list.length > 1 && list.length !== scenes.length) { say(`Você escolheu ${list.length} arquivos para ${scenes.length} cenas.`, true); return; }
      const bad = list.find((f) => !/\.(mp3|wav|m4a|ogg|flac)$/i.test(f.name));
      if (bad) { say(`${bad.name}: formato não aceito (MP3, WAV, M4A, OGG ou FLAC).`, true); return; }
      // duração no navegador antes de subir (o motor confere de novo)
      let total = 0;
      for (const f of list) total += await audioSeconds(f);
      if (total > MAX_MIN * 60) { say(`Áudio com ${(total / 60).toFixed(1)} min; o limite é ${MAX_MIN} min.`, true); return; }
      send.disabled = true;
      try {
        await env.engine(`/producao/${pr.id}/audio/cancelar`, { method: "POST" });
        for (let i = 0; i < list.length; i++) {
          say(`Enviando ${i + 1}/${list.length}: ${list[i].name}…`);
          await env.engine(`/producao/${pr.id}/audio/parte?idx=${i}&filename=${encodeURIComponent(list[i].name)}`, { method: "POST", raw: list[i] });
        }
        await env.engine(`/producao/${pr.id}/audio/processar`, { method: "POST" });
        env.reload();
      } catch (e) { say(e.message, true); send.disabled = false; }
    });
    action = h("div", {},
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select" }, h("span", {}, "Narração inteira"), whole),
        h("label", { class: "nf-select" }, h("span", {}, `ou um por cena (${scenes.length}, em ordem de nome)`), parts), send),
      h("p", { class: "small muted" }, `MP3/WAV/M4A até ${MAX_MIN} min. O motor normaliza o volume, transcreve com Whisper (local, grátis) e alinha com o roteiro: tempo de cada cena e legenda palavra por palavra.`));
  } else if (mode.value === "provisoria") {
    const rate = h("input", { type: "range", min: -5, max: 5, step: 1, value: 0, "aria-label": "Velocidade" });
    const go = h("button", { class: "btn-ghost", type: "button", disabled: busy || !env.online }, "Gerar voz provisória (Windows)");
    go.addEventListener("click", async () => {
      go.disabled = true; say("Gerando com a voz do Windows e alinhando…");
      try { await env.engine(`/producao/${pr.id}/voz-provisoria`, { method: "POST", body: { rate: Number(rate.value) } }); env.reload(); }
      catch (e) { say(e.message, true); go.disabled = false; }
    });
    action = h("div", {},
      h("div", { class: "nf-filters" }, h("label", { class: "nf-select" }, h("span", {}, "Velocidade"), rate), go),
      h("p", { class: "small text-bad" }, "Só para testar ritmo e montagem: fica marcada “provisória, não publicar”."));
  } else {
    action = h("p", { class: "small muted" }, "Modo API ElevenLabs: a narração é gerada ao confirmar a aprovação (gasta créditos).");
  }

  // ---- resultado ----
  const player = h("div");
  if (nar?.path) env.signed(nar.path).then((u) => u && fill(player, h("audio", { controls: true, src: u, class: "pd-audio", id: `pd-aud-${pr.id}` })));
  const seek = (t) => { const a = document.getElementById(`pd-aud-${pr.id}`); if (a) { a.currentTime = Math.max(0, t - 0.5); a.play(); } };
  const tBtn = (t) => { const b = h("button", { class: "btn-ghost bd-copy", type: "button" }, `▶ ${fmtT(t)}`); b.addEventListener("click", () => seek(t)); return b; };

  const result = nar && h("div", { class: "pd-nar-result" },
    nar.provisional && h("div", { class: "pd-gate small text-bad" }, h("strong", {}, "PROVISÓRIA, NÃO PUBLICAR"), " · voz do Windows só para teste."),
    h("p", { class: "small muted" }, `${fmtS(nar.duration_s)} de áudio · ${NARRATION_MODES[nar.source] || nar.source || "—"}`,
      al.wpm ? ` · ritmo real ${al.wpm} palavras/min` : "", al.match_pct != null ? ` · ${al.match_pct}% das palavras batem com o roteiro` : "",
      ` (estimativa era ~${fmtS(est)})`),
    player,
    (al.misheard || []).length > 0 && h("div", { class: "pd-gate" },
      h("strong", { class: "small" }, `Ouça antes de montar: ${al.misheard.length} trecho(s) que o Whisper entendeu diferente`),
      h("ul", { class: "ai-list small" }, al.misheard.map((x) => h("li", {}, tBtn(x.s), ` ${x.tipo ? `[${x.tipo}] ` : ""}roteiro “${x.esperado}” · ouvido “${x.ouvido}”`))),
      h("p", { class: "small muted" }, "Se a leitura estiver certa, ignore: a legenda usa sempre a grafia do roteiro.")),
    (al.warnings || []).length > 0 && h("div", { class: "pd-gate" },
      h("strong", { class: "small text-bad" }, `Áudio × roteiro: ${al.warnings.length} aviso(s)`),
      h("ul", { class: "ai-list small" }, al.warnings.map((x) => h("li", {}, x.s != null ? tBtn(x.s) : "", ` ${x.tipo}: `,
        x.esperado ? `roteiro “${x.esperado}”` : "", x.ouvido ? ` · ouvido “${x.ouvido}”` : "")))),
    (al.scene_times || []).length > 0 && h("details", { class: "ai-why" }, h("summary", {}, "Tempo de cada cena"),
      h("ul", { class: "ai-list small" }, al.scene_times.map(([a, b], i) => h("li", {}, tBtn(a), ` Cena ${i + 1}: ${(b - a).toFixed(1)}s`,
        scenes[i]?.dur_est ? h("span", { class: "muted" }, ` (estimada ${scenes[i].dur_est}s)`) : "")))),
    pr.stage_status.narracao === "revisar" && (() => {
      const ok = h("button", { class: "btn-gold", type: "button" }, "Ouvi, está certo");
      ok.addEventListener("click", async () => {
        const { data } = await supabase.from("productions").update({ stage_status: { ...pr.stage_status, narracao: "pronto" } }).eq("id", pr.id).select("id");
        if (data?.length) env.reload(); else say("não gravou: recarregue e entre de novo", true);
      });
      return h("div", { class: "ai-actions" }, ok);
    })());

  return env.stageCard("narracao", "3 · Narração", pr,
    h("div", { class: "nf-filters" }, h("label", { class: "nf-select" }, h("span", {}, "Modo"), mode),
      !eleven && h("span", { class: "small muted" }, "ElevenLabs desligado: nada é chamado nem gasto.")),
    busy && h("p", { class: "small muted" }, "Processando o áudio (normalizar → transcrever → alinhar)… pode levar alguns minutos."),
    textBlock, action, result, msg);
}

function audioSeconds(file) {
  return new Promise((resolve) => {
    const a = new Audio();
    const url = URL.createObjectURL(file);
    a.preload = "metadata";
    a.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(a.duration) ? a.duration : 0); };
    a.onerror = () => { URL.revokeObjectURL(url); resolve(0); };
    a.src = url;
  });
}

/** Prévia muda (cenas na duração estimada, sem voz). */
export function previewBlock(env) {
  const { pr } = env;
  const pv = pr.preview || {};
  const longo = pr.format === "long"; // vídeo longo: cena sem imagem vira cartela "imagem pendente"
  const ready = (pr.scenes || []).length && (longo || (pr.scenes || []).every((s, i, all) => s.media?.path || (s.reuse_of != null && all[s.reuse_of]?.media?.path)));
  const btn = h("button", { class: "btn-ghost", type: "button", disabled: !ready || !env.online || pv.status === "gerando" },
    pv.status === "gerando" ? "Gerando prévia…" : pv.path ? "Gerar prévia muda de novo" : "Prévia muda (sem voz)");
  const msg = h("div", { class: "ai-status small" });
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    try { await env.engine(`/producao/${pr.id}/previa`, { method: "POST" }); env.reload(); }
    catch (e) { msg.className = "ai-status small text-bad"; msg.textContent = e.message; btn.disabled = false; }
  });
  const player = h("div");
  if (pv.path) env.signed(pv.path).then((u) => u && fill(player, h("video", { class: "pd-video", controls: true, src: u, playsinline: true })));
  return h("div", { class: "pd-preview" },
    h("div", { class: "ai-actions" }, btn, !ready && h("span", { class: "small muted" }, " Preencha todas as cenas."), longo && h("span", { class: "small muted" }, " Cenas sem imagem aparecem como “imagem pendente”.")),
    pv.status === "erro" && h("div", { class: "small text-bad" }, pv.error),
    pv.path && h("p", { class: "small muted" }, `Prévia: ${pv.duration_s}s estimados a ${pv.wpm} palavras/min · sem voz · não publicar`),
    player, msg);
}
