// Menu lateral: grupos e seções. `id` é usado na URL (#/id).
export const NAV = [
  { group: "Visão geral", items: [
    { id: "inicio", label: "Início", icon: "◈" },
  ]},
  { group: "Descoberta", items: [
    { id: "niche-finder", label: "Niche Finder", icon: "◎" },
    { id: "videos-virais", label: "Vídeos Virais", icon: "▲" },
    { id: "cacar-tema", label: "Caçar Tema", icon: "⌖" },
    { id: "dobra-de-nicho", label: "Dobra de Nicho", icon: "⧉" },
    { id: "calculadora-de-nicho", label: "Calculadora de Nicho", icon: "∑" },
    { id: "canais-derrubados", label: "Canais Derrubados", icon: "✕" },
  ]},
  { group: "Criação", items: [
    { id: "formulas", label: "Fórmulas", icon: "⚗" },
    { id: "desmontar-video", label: "Desmontar Vídeo", icon: "✂" },
    { id: "producao", label: "Produção", icon: "▶" },
    { id: "publicar", label: "Publicar", icon: "⇪" },
    { id: "banco-de-imagens", label: "Banco de Imagens", icon: "▦" },
    { id: "efeitos-sonoros", label: "Efeitos Sonoros", icon: "♪" },
  ]},
  { group: "Acompanhamento", items: [
    { id: "meus-canais", label: "Meus Canais", icon: "▣" },
    { id: "ideias-salvas", label: "Ideias Salvas", icon: "✦" },
    { id: "mural-de-resultados", label: "Mural de Resultados", icon: "★" },
  ]},
  { group: "IA", items: [
    { id: "oraculo", label: "Oráculo", icon: "◉" },
  ]},
  { group: "Sistema", items: [
    { id: "plugins-skills", label: "Plugins/Skills", icon: "⬡" },
    { id: "links-uteis", label: "Links Úteis", icon: "⛓" },
    { id: "configuracoes", label: "Configurações", icon: "⚙" },
  ]},
];

export const ALL_SECTIONS = NAV.flatMap((g) => g.items.map((i) => ({ ...i, group: g.group })));
export const findSection = (id) => ALL_SECTIONS.find((s) => s.id === id);
