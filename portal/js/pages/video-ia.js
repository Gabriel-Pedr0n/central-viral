// "Animar com IA" (opção extra, desligada por padrão). Só aparece com settings.video_ia.ativo = true, nos modos
// Misto/Animação e em cena com imagem. Nada roda sozinho: ajusta a imagem para 16:9 (ou 9:16) por código, mostra o
// texto exato que vai para a API, passa pela Carteira (categoria vídeo) e só envia depois que você confirma.
import { supabase } from "../supabase.js";
import { h, fill } from "../dom.js";
import { confirmCost } from "./wallet.js";
import { partsOf, buildVideoPrompt, missingFields } from "./scene-prompts.js";

let ativoCache = null;
export async function videoIaAtivo() {
  if (ativoCache !== null) return ativoCache;
  const { data } = await supabase.from("settings").select("value").eq("key", "video_ia.ativo").maybeSingle();
  ativoCache = data?.value?.value === true;
  return ativoCache;
}

async function invoke(body) {
  const { data, error } = await supabase.functions.invoke("video", { body });
  if (error) { let m = error.message; try { m = (await error.context.json()).error || m; } catch { /* */ } throw new Error(m); }
  return data;
}
export const videoStatus = () => invoke({ action: "status", provider: "minimax" });

/** Recorta a imagem da cena (cover, centro) para a proporção do vídeo e sobe uma cópia; devolve o caminho. */
async function cropToAspect(env, s, vertical) {
  const url = await env.signed(s.media.path);
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = () => rej(new Error("não consegui ler a imagem")); i.src = url; });
  const W = vertical ? 720 : 1280, H = vertical ? 1280 : 720;
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const sc = Math.max(W / img.width, H / img.height);
  const w = img.width * sc, hh = img.height * sc;
  c.getContext("2d").drawImage(img, (W - w) / 2, (H - hh) / 2, w, hh);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", 0.92));
  const path = `${env.uid}/${env.pr.id}/fonte_video_${String(s.idx).padStart(2, "0")}_${Date.now()}.jpg`;
  const { error } = await supabase.storage.from("producoes").upload(path, blob, { contentType: "image/jpeg", upsert: true });
  if (error) throw error;
  return path;
}

export function animarBox(env, s, { mode, est, approved, saveScenes }) {
  const box = h("div", {});
  if (approved || mode === "imagens" || !s.media?.path || s.media.kind !== "image") return box;
  videoIaAtivo().then((on) => {
    if (!on) return;   // desligado: nada aparece
    const pr = env.pr;
    const vertical = pr.format === "shorts";
    const dur = h("select", { "aria-label": "Duração do clipe" }, [5, 6, 7, 8, 9, 10].map((n) => h("option", { value: n }, `${n} s`)));
    dur.value = String(Math.max(5, Math.min(10, Math.round(est || 5))));
    const audio = h("input", { type: "checkbox" });
    const msg = h("div", { class: "ai-status small" });
    const preview = h("pre", { class: "bd-pre small" });
    const PRECO = 0.04;   // MiniMax-H3-Lite 768P (api_prices); a função confere o preço e o teto de novo
    const text = () => buildVideoPrompt(partsOf(s).en, { lang: "en", dur: Number(dur.value), aspect: vertical ? "9:16" : "16:9", cena: s.idx + 1 });
    const refresh = () => { const t = text(); preview.textContent = t; info.textContent = `${t.length} de 7.000 caracteres · ~US$ ${(PRECO * Number(dur.value)).toFixed(2).replace(".", ",")} (MiniMax-H3-Lite, 768P)`; };
    const info = h("div", { class: "small muted" });
    dur.addEventListener("change", refresh);
    const go = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Animar com IA");
    go.addEventListener("click", async () => {
      const miss = missingFields(partsOf(s).en);
      if (miss.length) { msg.className = "ai-status small text-bad"; msg.textContent = `Complete o prompt antes (faltam: ${miss.join(", ")}).`; return; }
      const t = text();
      if (t.length > 7000) { msg.className = "ai-status small text-bad"; msg.textContent = "O prompt passa de 7.000 caracteres: encurte (não corto sozinho)."; return; }
      go.disabled = true;
      try {
        await confirmCost({ label: `Vídeo IA · Animar a cena ${s.idx + 1} (MiniMax-H3-Lite, ${dur.value} s, 768P)`, category: "video", estimateUsd: PRECO * Number(dur.value), always: true });
        msg.className = "ai-status small muted"; msg.textContent = "Ajustando a imagem para a proporção do vídeo…";
        const source_path = await cropToAspect(env, s, vertical);
        msg.textContent = "Enviando…";
        const r = await invoke({ action: "criar", provider: "minimax", production_id: pr.id, scene_idx: s.idx, duration: Number(dur.value),
          resolution: "768P", prompt: t, source_path, audio: audio.checked });
        // acompanha a cada 10 s; falha não reenvia sozinha
        for (;;) {
          await new Promise((res) => setTimeout(res, 10000));
          const j = await invoke({ action: "consultar", job_id: r.job_id });
          msg.textContent = `Situação: ${j.status}`;
          if (j.status === "falhou") throw new Error(`falhou: ${j.error || ""} (nada é reenviado sozinho)`);
          if (j.status === "pronto") {
            await saveScenes(pr.id, { [s.idx]: { media_imagem_original: s.media,
              media: { path: j.result_path, kind: "video", provider: "minimax", source_type: "ia_video", license: "gerado por IA (MiniMax)", name: `clipe IA ${dur.value} s`, duration: Number(dur.value) } } });
            env.reload(); return;
          }
        }
      } catch (e) { msg.className = "ai-status small text-bad"; msg.textContent = e.message; go.disabled = false; }
    });
    refresh();
    fill(box, h("details", { class: "ai-why" }, h("summary", {}, "Animar com IA (opcional, pago)"),
      h("div", { class: "nf-filters small" }, "Duração ", dur, h("label", {}, audio, " manter o áudio do clipe")),
      h("div", { class: "card-label" }, "Texto exato enviado à API"), preview, info,
      h("div", { class: "ai-actions" }, go), msg));
  });
  return box;
}
