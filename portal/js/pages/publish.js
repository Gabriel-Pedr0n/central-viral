// Fase 9 do mapa: Publicar. Junta num lugar o que já existe (Selo, título/thumb final, checklist, pacote e Fila).
// Sem IA, sem cota, sem migration: tudo fica em productions.publish (jsonb):
//   publish.titulo_escolhido (mesmo campo que a Fila lê) · publish.thumb_escolhida (nº da thumb)
//   publish.checklist {item: true/false} (só lembrete, não trava nada) · publish.arquivada (esconde desta lista)
// A postagem continua manual (upload direto pelo YouTube fica para a fase 10).
import { supabase } from "../supabase.js";
import { h, fill, fmtDateTime, detalhes } from "../dom.js";
import { addToQueue } from "./queue.js";

const who = (k) => h("span", { class: `who who-${k}` }, { code: "Código", ai: "IA", you: "Você" }[k]);
const msgBox = () => h("div", { class: "ai-status small" });
const say = (el, t, bad = false) => { el.className = `ai-status small ${bad ? "text-bad" : "text-ok"}`; el.textContent = t; };
const STAGES = [["roteiro", "roteiro"], ["visual", "imagens"], ["narracao", "narração"], ["montagem", "montagem"]];

const CHECK_LONG = [
  ["titulo", "Título final colado no YouTube Studio"],
  ["thumb", "Thumb final enviada no Studio"],
  ["descricao", "Descrição com os capítulos colada"],
  ["tags", "Tags e hashtags coladas"],
  ["legenda", "Legenda .srt enviada"],
  ["sintetico", "“Conteúdo alterado ou sintético” marcado no Studio (se a produção tiver cenas de IA realistas)"],
  ["anuncios", "Anúncios no meio do vídeo conferidos (fins de capítulo)"],
  ["final", "Tela final e cards configurados"],
  ["comentario", "Comentário fixado publicado"],
  ["horario", "Agendado no horário sugerido (ou postado)"],
];
const CHECK_SHORT = CHECK_LONG.filter(([k]) => ["titulo", "descricao", "sintetico", "comentario", "horario"].includes(k));

const titlesOf = (pub) => (pub?.longo?.titulos || pub?.titulos || []).map((t) => (typeof t === "string" ? t : t?.titulo)).filter(Boolean);

/** Grava em productions.publish relendo antes (não sobrescreve o que mudou em paralelo). */
async function patchPublish(id, patch) {
  const { data: fresh, error } = await supabase.from("productions").select("publish").eq("id", id).single();
  if (error) throw error;
  const { data, error: e2 } = await supabase.from("productions").update({ publish: { ...(fresh.publish || {}), ...patch } }).eq("id", id).select("id");
  if (e2) throw e2;
  if (!data?.length) throw new Error("não gravou");
}

export async function renderPublish(main) {
  const reload = () => renderPublish(main);
  const showAll = location.hash.includes("todas=1");
  const [{ data: prods, error }, { data: queue }] = await Promise.all([
    supabase.from("productions").select("id,title,format,stage_status,publish,render,created_at,channel_id,my_channels(name)").is("deleted_at", null).order("created_at", { ascending: false }).limit(100),
    supabase.from("post_queue").select("production_id,status,scheduled_at,posted_at").neq("status", "cancelado"),
  ]);
  if (error) { fill(main, h("p", { class: "text-bad" }, error.message)); return; }
  const qBy = Object.fromEntries((queue || []).map((q) => [q.production_id, q]));
  const visible = (prods || []).filter((p) => showAll || !p.publish?.arquivada);
  // Selo só para quem já tem vídeo montado (calculado no banco, código)
  const seals = {};
  await Promise.all(visible.filter((p) => p.render?.path).map(async (p) => {
    const { data } = await supabase.rpc("originality_seal", { p_id: p.id });
    seals[p.id] = data;
  }));
  const ready = (p) => !!p.render?.path && seals[p.id]?.aprovado === true;
  const score = (p) => (ready(p) ? 2 : p.render?.path ? 1 : 0);
  visible.sort((a, b) => score(b) - score(a) || new Date(b.created_at) - new Date(a.created_at));

  const signed = async (path) => (await supabase.storage.from("producoes").createSignedUrl(path, 3600)).data?.signedUrl;

  const card = (p) => {
    const m = msgBox();
    const pub = p.publish || {};
    const seal = seals[p.id];
    const long = p.format !== "shorts";
    const progress = h("div", { class: "small" }, STAGES.map(([k, l]) => h("span", { class: p.stage_status?.[k] === "pronto" ? "text-ok" : "muted" }, `${p.stage_status?.[k] === "pronto" ? "✓" : "○"} ${l}  `)),
      h("span", { class: p.render?.path ? "text-ok" : "muted" }, p.render?.path ? "✓ vídeo montado" : "○ vídeo montado"));
    const sealLine = !p.render?.path ? h("div", { class: "small muted" }, "Selo: calculado depois da montagem.")
      : seal?.aprovado ? h("div", { class: "small text-ok" }, `✓ Selo aprovado: ${seal.nota}/100`)
      : h("div", { class: "small text-bad" }, `Selo ${seal?.nota ?? "—"}/100: ${seal?.resumo || "veja a produção"}`);
    const warns = [
      seal?.checador_obrigatorio === false && (seal?.avisos || []).length ? `Checador desligado: ${seal.avisos.join(" · ")} (o pacote vai com o lembrete “publicado sem checagem”)` : null,
      seal?.web_sem_licenca > 0 ? `${seal.web_sem_licenca} imagens da web sem licença conferida` : null,
      seal?.cenas_ia > 0 ? `${seal.cenas_ia} cenas de IA: marcar “conteúdo alterado ou sintético” no Studio` : null,
    ].filter(Boolean);

    // título final
    const titles = titlesOf(pub);
    const tSel = h("select", { "aria-label": "Título final" }, titles.length ? titles.map((t) => h("option", { value: t }, `${t} (${t.length})`)) : h("option", { value: "" }, "sem títulos gerados"));
    tSel.value = pub.titulo_escolhido || titles[0] || "";
    tSel.addEventListener("change", () => patchPublish(p.id, { titulo_escolhido: tSel.value }).then(() => say(m, "título salvo ✓")).catch((e) => say(m, e.message, true)));

    // thumb final
    const thumbs = pub.thumbs || [];
    const thumbBox = h("div", { class: "pub-thumbs" });
    thumbs.forEach((t, i) => {
      const path = t.files?.["16x9"] || t.files?.["9x16"];
      const b = h("button", { class: `pub-thumb ${pub.thumb_escolhida === i + 1 ? "on" : ""}`, type: "button", title: t.texto || "" }, h("span", { class: "small" }, `Thumb ${i + 1}: ${t.texto || ""}`));
      if (path) signed(path).then((u) => { if (u) b.prepend(h("img", { src: u, alt: `Thumb ${i + 1}` })); });
      b.addEventListener("click", () => patchPublish(p.id, { thumb_escolhida: i + 1 }).then(reload).catch((e) => say(m, e.message, true)));
      thumbBox.append(b);
    });

    // checklist (só lembrete)
    const items = long ? CHECK_LONG : CHECK_SHORT;
    const chk = pub.checklist || {};
    const done = items.filter(([k]) => chk[k]).length;
    const list = h("ul", { class: "ai-list small pub-check" }, items.map(([k, l]) => {
      const cb = h("input", { type: "checkbox" }); cb.checked = !!chk[k];
      cb.addEventListener("change", async () => {
        try { const { data } = await supabase.from("productions").select("publish").eq("id", p.id).single();
          await patchPublish(p.id, { checklist: { ...(data.publish?.checklist || {}), [k]: cb.checked } }); say(m, "salvo ✓"); }
        catch (e) { say(m, e.message, true); cb.checked = !cb.checked; }
      });
      return h("li", {}, h("label", {}, cb, " ", l));
    }));

    // fila e pacote
    const q = qBy[p.id];
    const queueBtn = q ? h("a", { class: "btn-ghost bd-copy", href: "#/fila-de-postagem" }, `Na fila (${q.status}) →`)
      : h("button", { class: "btn-ghost bd-copy", type: "button", disabled: !ready(p) }, "Adicionar à fila de postagem");
    if (!q) queueBtn.addEventListener("click", async () => {
      queueBtn.disabled = true;
      try { const { data: pr } = await supabase.from("productions").select("id,title,channel_id,publish").eq("id", p.id).single(); await addToQueue(pr); reload(); }
      catch (e) { say(m, e.message, true); queueBtn.disabled = false; }
    });
    const zip = h("a", { class: "btn-gold", href: `#/producao?id=${p.id}`, title: "O pacote é montado no motor, na etapa do Selo da produção (leva os textos de publicação)" }, "Baixar pacote (.zip) na produção →");
    const arch = h("button", { class: "btn-ghost bd-copy", type: "button" }, pub.arquivada ? "Voltar para a lista" : "Arquivar desta lista");
    arch.addEventListener("click", () => patchPublish(p.id, { arquivada: !pub.arquivada }).then(reload).catch((e) => say(m, e.message, true)));

    return h("section", { class: `card bd-section ${ready(p) ? "pub-ready" : ""}` },
      h("div", { class: "bd-section-head" }, h("strong", {}, `#${p.id} · ${p.title || "sem título"}`),
        h("span", { class: "small muted" }, `${long ? "Vídeo longo 16:9" : "Short 9:16"} · ${p.my_channels?.name || "sem canal"}${pub.arquivada ? " · arquivada" : ""}`)),
      progress, sealLine, ...warns.map((w) => h("div", { class: "pd-gate small text-warn" }, `⚠ ${w}`)),
      h("div", { class: "card-label" }, "Título final ", who("you")), tSel,
      thumbs.length ? [h("div", { class: "card-label" }, "Thumb final ", who("you")), thumbBox] : h("p", { class: "small muted" }, "Sem thumbs ainda (são geradas no Estúdio Visual da produção)."),
      h("div", { class: `small ${done === items.length ? "text-ok" : "muted"}` }, `checklist: ${done} de ${items.length}`),
      detalhes("Checklist para o YouTube Studio (só lembrete)", list),
      h("div", { class: "ai-actions" }, zip, queueBtn, arch),
      q?.posted_at ? h("div", { class: "small text-ok" }, `Postado em ${fmtDateTime(q.posted_at)}`) : q?.scheduled_at ? h("div", { class: "small" }, `Agendado para ${fmtDateTime(q.scheduled_at)}`) : "",
      m);
  };

  const toggle = h("a", { href: showAll ? "#/publicar" : "#/publicar?todas=1", class: "small" }, showAll ? "Esconder as arquivadas" : "Mostrar todas (inclusive arquivadas)");
  fill(main,
    h("section", { class: "card bd-section" },
      h("h2", { class: "ai-group-title" }, "Publicar ", who("code"), " ", who("you")),
      h("p", { class: "small muted" }, "Prontas no topo (vídeo montado e Selo aprovado). Título e thumb escolhidos aqui valem na produção, no pacote e na Fila. O checklist é só lembrete e não trava nada. A postagem é manual pelo YouTube Studio; o envio direto chega na fase de OAuth."),
      toggle),
    visible.length ? visible.map(card) : h("p", { class: "small muted" }, "Nenhuma produção."));
}
