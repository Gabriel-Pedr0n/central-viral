// B2 — "Gerar todas as imagens" (opção C). Só imagens; o vídeo continua por cena.
// - Plano por CÓDIGO (sem IA), ajustável por produção (productions.publish.imagem_ia.plano = {meta_unicas, max_herois}):
//   cenas-herói = gancho (0–30 s) + abertura de cada capítulo + fundo das thumbs → qualidade média; demais = apoio → baixa.
//   Você pode trocar o papel de uma cena (scene.img_papel = "heroi" | "apoio").
// - Reaproveitamento: o código SUGERE quais cenas de apoio usam a imagem de outra (com movimento do motor) até chegar à
//   meta de imagens únicas; só vale depois de "Aplicar sugestão" (você decide).
// - Nunca sobrescreve imagem já anexada (manual ou IA); cena que reaproveita outra não gera; cena sem prompt detalhado
//   aparece como "faltam campos: use Detalhar".
// - Antes de começar: resumo (médias, baixas, reaproveitadas, estimativa, quanto resta no mês) e UMA confirmação na
//   Carteira; acima de US$ 2, segunda confirmação digitando o nº de imagens.
// - Uma imagem por vez (o servidor faz wallet_check em cada uma); para no primeiro erro ou teto, sem repetir sozinho.
//   Botão Parar (o lote continua com a aba em segundo plano). Uma geração por produção de cada vez (trava em jobs,
//   vale entre abas). Se a aba fechar, "Retomar" gera só o que ainda não tem imagem; imagem já paga que ficou fora
//   da cena (gravação falhou ou foi apagada por outra tela) é religada a partir do Storage, sem pagar de novo.
import { supabase } from "../supabase.js";
import { h, fill, detalhes } from "../dom.js";
import { confirmCost } from "./wallet.js";
import { imagemStatus, estimar, gerarUma, motivoBloqueio, travar, reconciliar, ehRegeracao } from "./image-ia.js";

const LIMITE_SEGUNDA = 2.0;
const GANCHO_S = 30;
const MOVS = ["zoom_in", "pan_direita", "detalhe", "zoom_out", "pan_esquerda"];
const KEY = (pid) => `cv.lote.${pid}`;
const fmt = (v) => `US$ ${Number(v).toFixed(2).replace(".", ",")}`;
const words = (t) => (t || "").trim().split(/\s+/).filter(Boolean).length;

const lerLote = (pid) => { try { return JSON.parse(localStorage.getItem(KEY(pid)) || "null"); } catch { return null; } };
const gravarLote = (pid, v) => { try { v ? localStorage.setItem(KEY(pid), JSON.stringify(v)) : localStorage.removeItem(KEY(pid)); } catch { /* */ } };

/** Papel automático (por código) de cada cena: "heroi" ou "apoio", com o motivo. */
export function papeisAuto(pr, wpm = 140) {
  const scenes = pr.scenes || [];
  const thumbs = new Set((pr.publish?.thumb_concepts || []).map((t) => Number(t.cena_sugerida)).filter((n) => n >= 0));
  let t = 0;
  return scenes.map((s, i) => {
    const ini = t; t += Math.max(1, (words(s.frase) / wpm) * 60);
    if (ini < GANCHO_S) return { idx: s.idx, papel: "heroi", motivo: "gancho (0–30 s)", prioridade: 0 };
    if (i > 0 && (s.capitulo || "") !== (scenes[i - 1].capitulo || "")) return { idx: s.idx, papel: "heroi", motivo: "abertura de capítulo", prioridade: 1 };
    if (thumbs.has(s.idx)) return { idx: s.idx, papel: "heroi", motivo: "fundo de thumb", prioridade: 2 };
    return { idx: s.idx, papel: "apoio", motivo: "apoio", prioridade: 9 };
  });
}

/** Plano completo (por código, sem custo). */
export function planoC(pr, wpm = 140, status = null) {
  const scenes = pr.scenes || [];
  const n = scenes.length;
  const cfg = pr.publish?.imagem_ia?.plano || {};
  const auto = papeisAuto(pr, wpm);
  const autoHerois = auto.filter((a) => a.papel === "heroi");
  const maxHerois = Number.isFinite(Number(cfg.max_herois)) && cfg.max_herois !== null && cfg.max_herois !== "" ? Math.max(0, Number(cfg.max_herois)) : autoHerois.length;
  // limita os heróis automáticos pela prioridade (gancho > capítulos > thumbs), na ordem do vídeo
  const keep = new Set([...autoHerois].sort((a, b) => a.prioridade - b.prioridade || a.idx - b.idx).slice(0, maxHerois).map((a) => a.idx));
  const papel = scenes.map((s, i) => {
    if (s.img_papel === "heroi" || s.img_papel === "apoio") return { papel: s.img_papel, motivo: "escolhido por você" };
    return keep.has(s.idx) ? { papel: "heroi", motivo: auto[i].motivo } : { papel: "apoio", motivo: auto[i].papel === "heroi" ? `${auto[i].motivo} (acima do máximo de heróis)` : "apoio" };
  });
  const meta = Number.isFinite(Number(cfg.meta_unicas)) && cfg.meta_unicas ? Math.max(1, Math.min(n, Number(cfg.meta_unicas))) : Math.max(1, Math.round(n * 0.55));

  // sugestão de reaproveitamento (só cenas de apoio sem imagem; fonte = cena única anterior do mesmo capítulo, nunca a vizinha)
  const unicas = scenes.filter((s) => s.reuse_of == null).length;
  let falta = Math.max(0, unicas - meta);
  const escolhidas = new Set();
  const sugestoes = [];
  for (let i = 1; i < n && falta > 0; i++) {
    const s = scenes[i];
    if (papel[i].papel !== "apoio" || s.media?.path || s.reuse_of != null || s.img_papel === "apoio_unica") continue;
    if (escolhidas.has(i - 1)) continue;   // não deixa duas cenas seguidas reaproveitando
    let j = -1;
    for (let k = i - 2; k >= 0; k--) {
      if ((scenes[k].capitulo || "") !== (s.capitulo || "")) break;
      if (scenes[k].reuse_of == null && !escolhidas.has(k)) { j = k; break; }
    }
    if (j < 0) continue;
    escolhidas.add(i);
    sugestoes.push({ idx: s.idx, de: scenes[j].idx, framing: MOVS[sugestoes.length % MOVS.length] });
    falta--;
  }

  // o que o lote vai gerar
  const linhas = scenes.map((s, i) => {
    const q = papel[i].papel === "heroi" ? "medium" : "low";
    if (s.media?.path) return { idx: s.idx, estado: "tem_imagem", papel: papel[i].papel };
    if (s.reuse_of != null) return { idx: s.idx, estado: "reusa", de: s.reuse_of, papel: papel[i].papel };
    // B4: cena que já teve imagem de IA é regeração: só pelo botão da cena (regeração N de 3, uma confirmação cada)
    const mot = ehRegeracao(s) ? "já teve imagem de IA: regere pelo botão da cena" : motivoBloqueio(pr, s, status);
    if (mot) return { idx: s.idx, estado: "bloqueada", motivo: mot, papel: papel[i].papel };
    return { idx: s.idx, estado: "gerar", quality: q, papel: papel[i].papel, motivo: papel[i].motivo };
  });
  const fila = linhas.filter((l) => l.estado === "gerar");
  return { n, meta, maxHerois, unicas, papel, sugestoes, linhas, fila,
    medias: fila.filter((l) => l.quality === "medium").length, baixas: fila.filter((l) => l.quality === "low").length,
    reusadas: linhas.filter((l) => l.estado === "reusa").length, comImagem: linhas.filter((l) => l.estado === "tem_imagem").length,
    bloqueadas: linhas.filter((l) => l.estado === "bloqueada") };
}

/**
 * Roda a fila uma imagem por vez. `gerar(idx, quality)` faz UMA geração (o servidor confere a Carteira em cada uma).
 * Para no primeiro erro, ou quando `deveParar()` for true. Continua com a aba em segundo plano.
 * Cada cena concluída sai do estado salvo (localStorage), para "Retomar" gerar só o que falta.
 */
export async function rodarFila({ pid, fila, gerar, aindaSemImagem, onItem, deveParar }) {
  gravarLote(pid, { fila: fila.map((f) => ({ idx: f.idx, quality: f.quality })), at: new Date().toISOString() });
  const feitas = [];
  for (const item of fila) {
    if (deveParar()) return { parou: true, feitas };
    if (!(await aindaSemImagem(item.idx))) {   // já tem imagem (você anexou ou outra aba gerou): nunca sobrescreve
      onItem?.({ idx: item.idx, estado: "pulada (já tem imagem)" });
    } else {
      onItem?.({ idx: item.idx, estado: "gerando…" });
      try { const r = await gerar(item.idx, item.quality); feitas.push({ idx: item.idx, r }); onItem?.({ idx: item.idx, estado: "pronta", r }); }
      catch (e) { onItem?.({ idx: item.idx, estado: "erro", erro: e.message }); return { erro: e.message, emIdx: item.idx, feitas }; }
    }
    const st = lerLote(pid);
    if (st) gravarLote(pid, { ...st, fila: st.fila.filter((f) => f.idx !== item.idx) });
  }
  gravarLote(pid, null);
  return { ok: true, feitas };
}

function segundaConfirmacao(n, total) {
  return new Promise((resolve) => {
    const ok = h("button", { class: "btn-gold", type: "button", disabled: true }, "Confirmar o lote");
    const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const inp = h("input", { class: "nf-search", inputmode: "numeric", "aria-label": "Digite o número de imagens" });
    inp.addEventListener("input", () => { ok.disabled = inp.value.trim() !== String(n); });
    const box = h("div", { class: "cost-modal", role: "dialog", "aria-modal": "true", "aria-label": "Segunda confirmação" },
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Segunda confirmação"),
        h("p", { class: "small text-warn" }, `⚠ Este lote passa de ${fmt(LIMITE_SEGUNDA)}: ${n} imagens, estimativa ${fmt(total)}.`),
        h("p", { class: "small" }, "Para confirmar, digite o número de imagens: ", inp),
        h("div", { class: "ai-actions" }, ok, no)));
    const close = (v) => { box.remove(); resolve(v); };
    ok.addEventListener("click", () => close(true)); no.addEventListener("click", () => close(false));
    document.body.append(box); inp.focus();
  });
}

/** Cartão no topo da etapa Visual. */
export function loteBox(env, { saveScenes, wpm, approved }) {
  const pr = env.pr;
  const box = h("div", { class: "card pd-lote" }, h("div", { class: "small muted" }, "Calculando o plano de imagens…"));
  if (approved || !(pr.scenes || []).length) return "";
  (async () => {
    const st = await imagemStatus();
    const recuperadas = await reconciliar(env, saveScenes).catch(() => 0);
    if (recuperadas) { env.reload(); return; }   // religou imagens já pagas: recarrega com elas
    const p = planoC(pr, wpm, st);
    const cfg = pr.publish?.imagem_ia?.plano || {};
    const msg = h("div", { class: "ai-status small" });
    const say = (t, bad = false) => { msg.className = `ai-status small ${bad ? "text-bad" : "muted"}`; msg.textContent = t; };

    // ajustes da produção (código, sem custo)
    const metaIn = h("input", { type: "number", min: 1, max: p.n, value: p.meta, class: "pd-wpm", "aria-label": "Meta de imagens únicas" });
    const heroIn = h("input", { type: "number", min: 0, max: p.n, value: p.maxHerois, class: "pd-wpm", "aria-label": "Máximo de cenas-herói" });
    const salvar = async () => {
      const { data } = await supabase.from("productions").select("publish").eq("id", pr.id).single();
      const imagem_ia = { ...(data.publish?.imagem_ia || {}), plano: { ...cfg, meta_unicas: Number(metaIn.value) || null, max_herois: heroIn.value === "" ? null : Number(heroIn.value) } };
      const { error } = await supabase.from("productions").update({ publish: { ...(data.publish || {}), imagem_ia } }).eq("id", pr.id);
      if (error) say(error.message, true); else env.reload();
    };
    metaIn.addEventListener("change", salvar); heroIn.addEventListener("change", salvar);

    // estimativa (sem chamada externa: a Edge só lê a tabela de estimativas)
    let estMed = null, estLow = null;
    try { [estMed, estLow] = await Promise.all([estimar(pr, 1, "medium").then((r) => r.por_imagem), estimar(pr, 1, "low").then((r) => r.por_imagem)]); }
    catch (e) { say(`estimativa indisponível: ${e.message}`, true); }
    const total = estMed != null ? Math.round((p.medias * estMed + p.baixas * estLow) * 100) / 100 : null;
    const { data: lim } = await supabase.rpc("wallet_limits", { cat: "imagem" });
    const resta = lim ? Math.max(0, Number(lim.monthly_usd) - Number(lim.spent_usd)) : null;

    // sugestão de reaproveitamento
    const aplicar = h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !p.sugestoes.length },
      p.sugestoes.length ? `Aplicar a sugestão: ${p.sugestoes.length} cenas reaproveitam outra imagem (sem custo)` : "Nenhum reaproveitamento a sugerir");
    aplicar.addEventListener("click", async () => {
      aplicar.disabled = true;
      try { await saveScenes(pr.id, Object.fromEntries(p.sugestoes.map((g) => [g.idx, { reuse_of: g.de, framing: g.framing }]))); env.reload(); }
      catch (e) { say(e.message, true); aplicar.disabled = false; }
    });

    // papéis por cena (clique troca herói ⇄ apoio)
    const chips = h("div", { class: "pd-lote-chips" }, (pr.scenes || []).map((s, i) => {
      const l = p.linhas[i];
      const lbl = l.estado === "tem_imagem" ? "✓" : l.estado === "reusa" ? "↺" : l.estado === "bloqueada" ? "!" : (l.papel === "heroi" ? "★" : "·");
      const b = h("button", { type: "button", class: `pd-chip ${l.papel === "heroi" ? "heroi" : ""} ${l.estado}`,
        title: `Cena ${s.idx + 1}: ${l.papel === "heroi" ? "herói (média)" : "apoio (baixa)"} — ${p.papel[i].motivo}${l.motivo && l.estado === "bloqueada" ? ` · ${l.motivo}` : ""}. Clique para trocar.` },
        `${s.idx + 1}${lbl}`);
      b.addEventListener("click", () => saveScenes(pr.id, { [s.idx]: { img_papel: l.papel === "heroi" ? "apoio" : "heroi" } }).then(env.reload).catch((e) => say(e.message, true)));
      return b;
    }));

    // botão principal
    const motivo = !st?.ativo ? "OpenAI desligada (Carteira → Conexões de IA)" : !st.chave ? "OpenAI não configurado: falta a chave"
      : !p.fila.length ? "nenhuma cena para gerar" : total == null ? "estimativa indisponível" : null;
    const go = h("button", { class: "btn-gold btn-primary", type: "button", disabled: !!motivo, title: motivo || "" },
      `Gerar todas as imagens (${p.fila.length}${total != null ? ` · estimativa ~${fmt(total)}` : ""})`);
    const parar = h("button", { class: "btn-ghost bd-copy", type: "button", hidden: true }, "Parar");
    const prog = h("ol", { class: "ai-list small pd-lote-prog" });
    let stop = false;
    parar.addEventListener("click", () => { stop = true; parar.disabled = true; say("Parando depois da imagem atual…"); });

    const executar = async (fila) => {
      const tot = Math.round(fila.reduce((a, f) => a + (f.quality === "medium" ? estMed : estLow), 0) * 100) / 100;
      const med = fila.filter((f) => f.quality === "medium").length, low = fila.length - med;
      try {
        await confirmCost({ label: `Imagens da produção: ${med} em média e ${low} em baixa (${p.reusadas} cenas reaproveitam outra imagem; ${p.comImagem} já têm imagem e não são tocadas) · resta no mês ${resta != null ? fmt(resta) : "?"}`,
          category: "imagem", estimateUsd: tot, always: true });
      } catch (e) { say(e.message, true); return; }
      if (tot > LIMITE_SEGUNDA && !(await segundaConfirmacao(fila.length, tot))) { say("Lote cancelado."); return; }
      let trava;
      try { trava = await travar(pr.id, "lote de imagens"); } catch (e) { say(e.message, true); return; }
      go.disabled = true; parar.hidden = false; stop = false;
      fill(prog, fila.map((f) => h("li", { id: `lote-${f.idx}` }, `Cena ${f.idx + 1} (${f.quality === "medium" ? "média" : "baixa"}): na fila`)));
      const r = await rodarFila({
        pid: pr.id, fila,
        gerar: async (idx, quality) => { const s = (await supabase.from("productions").select("scenes").eq("id", pr.id).single()).data.scenes.find((x) => x.idx === idx); return gerarUma(env, s, saveScenes, { quality }); },
        aindaSemImagem: async (idx) => { const { data } = await supabase.from("productions").select("scenes").eq("id", pr.id).single(); const s = data.scenes.find((x) => x.idx === idx); return !!s && !s.media?.path && s.reuse_of == null; },
        onItem: ({ idx, estado, erro, r: res }) => { const li = document.getElementById(`lote-${idx}`); if (li) li.textContent = `Cena ${idx + 1}: ${estado}${res ? ` (${res.custo_medido ? "custo medido" : "estimado"} ${fmt(res.cost_usd)})` : ""}${erro ? ` — ${erro}` : ""}`; },
        deveParar: () => stop,
      });
      await trava.liberar(r.erro ? "erro" : r.parou ? "cancelado" : "pronto", r.erro || null);
      await reconciliar(env, saveScenes).catch(() => 0);   // religa o que ficou fora da cena, sem pagar de novo
      parar.hidden = true;
      if (r.erro) say(`Parou na cena ${r.emIdx + 1}: ${r.erro}. Nada foi repetido. ${r.feitas.length} imagens geradas; as que faltam ficam para “Retomar”.`, true);
      else if (r.parou) say(`Parado por você. ${r.feitas.length} imagens geradas; as que faltam ficam para “Retomar”.`);
      else say(`Lote concluído: ${r.feitas.length} imagens, todas aguardando checagem.`);
      setTimeout(() => env.reload(), 1500);
    };
    go.addEventListener("click", () => executar(p.fila));

    // lote interrompido (aba fechada, Parar ou erro): retoma só o que ainda não tem imagem
    const salvo = lerLote(pr.id);
    const pend = salvo ? salvo.fila.filter((f) => p.fila.some((x) => x.idx === f.idx)) : [];
    if (salvo && !pend.length) gravarLote(pr.id, null);
    const retomar = pend.length ? h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !!motivo }, `Retomar o lote: faltam ${pend.length} (nova confirmação)`) : "";
    retomar && retomar.addEventListener("click", () => executar(pend));

    fill(box,
      h("div", { class: "bd-section-head" }, h("strong", {}, "Gerar todas as imagens"), h("span", { class: "who who-code" }, "Código")),
      h("div", { class: "small" },
        `${p.n} cenas · ${p.comImagem} já com imagem · ${p.reusadas} reaproveitam outra · `,
        h("strong", {}, `a gerar: ${p.medias} em média (heróis) + ${p.baixas} em baixa`),
        p.bloqueadas.length ? h("span", { class: "text-warn" }, ` · ${p.bloqueadas.length} com faltam campos: use Detalhar`) : "",
        total != null ? ` · estimativa ~${fmt(total)}` : "", resta != null ? ` · resta no mês ${fmt(resta)}` : ""),
      h("div", { class: "nf-filters small" }, "Meta de imagens únicas ", metaIn, ` (hoje ${p.unicas}) · máximo de heróis `, heroIn),
      p.sugestoes.length ? h("div", { class: "small muted" }, `Sugestão por código: ${p.sugestoes.map((g) => `${g.idx + 1}←${g.de + 1}`).join(", ")} (cena←imagem de; movimento do motor diferente)`) : "",
      h("div", { class: "ai-actions" }, go, parar, retomar, aplicar),
      motivo ? h("div", { class: "small muted" }, motivo) : "",
      detalhes("Papel de cada cena (★ herói em média · · apoio em baixa · ✓ já tem imagem · ↺ reaproveita · ! faltam campos)", chips,
        p.bloqueadas.length ? h("ul", { class: "ai-list small" }, p.bloqueadas.map((b) => h("li", {}, `Cena ${b.idx + 1}: ${b.motivo}`))) : ""),
      msg, prog);
  })().catch((e) => fill(box, h("div", { class: "small text-bad" }, `Plano de imagens: ${e.message}`)));
  return box;
}
