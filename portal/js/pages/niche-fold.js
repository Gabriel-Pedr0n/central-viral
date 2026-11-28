// Dobra de Nicho: variações de um nicho que funciona.
import { h, ytLink } from "../dom.js";
import { renderAIPage, saveIdeaButton } from "../ai-page.js";

const GROUPS = [
  ["formato_outro_tema", "Mesmo formato, outro tema"],
  ["tema_outro_formato", "Mesmo tema, outro formato"],
  ["versao_ptbr", "Versão PT-BR de nicho gringo"],
];
const FORMAT = { long: "Long form", shorts: "Shorts", misto: "Long + Shorts" };

function variationCard(v, saveIdea) {
  const note = [
    v.descricao,
    `Títulos de exemplo:\n- ${v.titulos_exemplo.join("\n- ")}`,
    `Por que funciona: ${v.por_que_funciona}`,
    `Riscos: ${v.riscos}`,
  ].join("\n\n");

  return h("article", { class: "ai-card" },
    h("div", { class: "ai-card-head" }, h("span", { class: "pill" }, FORMAT[v.formato] || v.formato)),
    h("h3", { class: "ai-title" }, v.nome),
    h("p", { class: "ai-text" }, v.descricao),
    h("ul", { class: "ai-list" }, v.titulos_exemplo.map((t) => h("li", {}, t))),
    h("p", { class: "ai-text" }, h("strong", {}, "Por que funciona: "), v.por_que_funciona),
    h("p", { class: "ai-text muted" }, h("strong", {}, "Riscos: "), v.riscos),
    v.evidencias?.length && h("p", { class: "small muted" }, "Evidências: ",
      v.evidencias.map((id, i) => {
        const url = ytLink(id);
        return [i ? ", " : "", url ? h("a", { href: url, target: "_blank", rel: "noopener noreferrer", class: "link-gold" }, `ref ${i + 1}`) : id];
      })),
    h("div", { class: "vv-actions" }, saveIdeaButton(saveIdea, { title: v.nome, note, source: "dobra_nicho" })));
}

export function renderNicheFold(main) {
  renderAIPage(main, {
    feature: "dobra_nicho",
    storeKey: "cv.nicheFold.scope",
    buttonLabel: "Gerar variações",
    intro: "Escolha um nicho que funciona (ou um canal de referência). A IA cruza os outliers e os canais desse nicho e propõe variações: mesmo formato em outro tema, mesmo tema em outro formato e a versão PT-BR.",
    renderOutput(output, { saveIdea }) {
      const vars = output.variacoes || [];
      return [
        h("div", { class: "card ai-summary" }, h("div", { class: "card-label" }, "Por que esse nicho funciona"), h("p", {}, output.resumo)),
        GROUPS.map(([key, label]) => {
          const items = vars.filter((v) => v.tipo === key);
          return items.length && h("section", { class: "ai-group" },
            h("h2", { class: "ai-group-title" }, label),
            h("div", { class: "nf-grid ai-grid" }, items.map((v) => variationCard(v, saveIdea))));
        }),
      ];
    },
  });
}
