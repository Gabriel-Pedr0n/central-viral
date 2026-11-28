// Caçar Tema: 20 pautas priorizadas a partir dos títulos dos outliers.
import { h, ytLink } from "../dom.js";
import { renderAIPage, saveIdeaButton } from "../ai-page.js";

const TRIGGERS = {
  curiosity_gap: "Curiosity gap",
  e_se: "E se…",
  situacao_extrema: "Situação extrema",
  contraintuitivo: "Contraintuitivo",
};

function dots(n) {
  return h("span", { class: "dots", "aria-label": `${n} de 5` },
    [1, 2, 3, 4, 5].map((i) => h("span", { class: i <= n ? "on" : "" })));
}

function pautaCard(p, saveIdea) {
  const note = [
    `Promessa dos 3s: ${p.promessa_3s}`,
    `Gatilho: ${TRIGGERS[p.gatilho] || p.gatilho}`,
    `Ângulo: ${p.angulo}`,
    `Visual ${p.potencial_visual.nota}/5 (${p.potencial_visual.motivo})`,
    `Comentários ${p.potencial_comentario.nota}/5 (${p.potencial_comentario.motivo})`,
    p.inspirado_em?.length ? `Referências: ${p.inspirado_em.map((id) => ytLink(id) || id).join(" ")}` : "",
  ].filter(Boolean).join("\n");

  return h("article", { class: "ai-card" },
    h("div", { class: "ai-card-head" },
      h("span", { class: "ai-rank" }, `#${p.prioridade}`),
      h("span", { class: `trigger tr-${p.gatilho}` }, TRIGGERS[p.gatilho] || p.gatilho),
      h("span", { class: "pill" }, p.formato === "shorts" ? "Shorts" : "Long form")),
    h("h3", { class: "ai-title" }, p.titulo),
    h("blockquote", { class: "ai-hook" }, h("span", { class: "muted small" }, "0–3s · "), `“${p.promessa_3s}”`),
    h("p", { class: "ai-text" }, p.angulo),
    h("div", { class: "ai-scores" },
      h("div", { title: p.potencial_visual.motivo }, h("span", { class: "muted small" }, "Visual "), dots(p.potencial_visual.nota)),
      h("div", { title: p.potencial_comentario.motivo }, h("span", { class: "muted small" }, "Comentários "), dots(p.potencial_comentario.nota))),
    h("details", { class: "ai-why" }, h("summary", {}, "Por quê"),
      h("p", {}, h("strong", {}, "Visual: "), p.potencial_visual.motivo),
      h("p", {}, h("strong", {}, "Comentários: "), p.potencial_comentario.motivo),
      p.inspirado_em?.length && h("p", {}, h("strong", {}, "Inspirado em: "),
        p.inspirado_em.map((id, i) => {
          const url = ytLink(id);
          return [i ? ", " : "", url ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: "link-gold" }, `vídeo ${i + 1}`) : id];
        }))),
    h("div", { class: "vv-actions" },
      saveIdeaButton(saveIdea, { title: p.titulo, note, source: "cacar_tema" })));
}

export function renderHuntTopic(main) {
  renderAIPage(main, {
    feature: "cacar_tema",
    storeKey: "cv.huntTopic.scope",
    buttonLabel: "Caçar 20 pautas",
    intro: "Escolha um nicho ou um canal de referência. A IA lê os títulos dos vídeos que estouraram (2x+ a mediana do canal) e devolve 20 pautas em PT-BR, priorizadas.",
    renderOutput(output, { saveIdea }) {
      const pautas = [...(output.pautas || [])].sort((a, b) => a.prioridade - b.prioridade);
      return [
        h("div", { class: "card ai-summary" }, h("div", { class: "card-label" }, "O que está funcionando"), h("p", {}, output.resumo)),
        h("div", { class: "nf-grid ai-grid" }, pautas.map((p) => pautaCard(p, saveIdea))),
      ];
    },
  });
}
