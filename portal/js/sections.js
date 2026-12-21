// Menu lateral em duas áreas (YouTube e Redes Sociais) + rodapé (vale para tudo).
// `id` é usado na URL (#/id); os ids antigos não mudam, então links como #/producao?id=3 continuam valendo.
// `phase`: seção planejada que ainda não tem tela (mostra "chega na Fase X").
export const AREAS = {
  youtube: { label: "YouTube", icon: "▶" },
  social: { label: "Redes Sociais", icon: "◍", badge: "Em construção" },
};

export const NAV = {
  youtube: [
    { id: "inicio", label: "Início", icon: "◈" },
    { id: "niche-finder", label: "Niche Finder", icon: "◎" },
    { id: "recentes-bombando", label: "Recentes bombando", icon: "✷" },
    { id: "videos-virais", label: "Vídeos Virais", icon: "▲" },
    { id: "cacar-tema", label: "Caçar Tema", icon: "⌖" },
    { id: "dobra-de-nicho", label: "Dobra de Nicho", icon: "⧉" },
    { id: "calculadora-de-nicho", label: "Calculadora de Nicho", icon: "∑" },
    { id: "canais-derrubados", label: "Canais Derrubados", icon: "✕" },
    { id: "laboratorio-de-clonagem", label: "Laboratório de Clonagem", icon: "⚛", phase: 2 },
    { id: "formulas", label: "Fórmulas", icon: "⚗" },
    { id: "desmontar-video", label: "Desmontar Vídeo", icon: "✂" },
    { id: "producao", label: "Produção", icon: "▶" },
    { id: "estudio-visual", label: "Estúdio Visual", icon: "◐", phase: 3 },
    { id: "estudio-de-video", label: "Estúdio de Vídeo", icon: "◫", phase: 4 },
    { id: "banco-de-imagens", label: "Banco de Imagens", icon: "▦" },
    { id: "efeitos-sonoros", label: "Efeitos Sonoros", icon: "♪", phase: 4 },
    { id: "publicar", label: "Publicar", icon: "⇪" },
    { id: "fila-de-postagem", label: "Fila de postagem", icon: "☰" },
    { id: "meus-canais", label: "Meus Canais", icon: "▣" },
    { id: "ideias-salvas", label: "Ideias Salvas", icon: "✦" },
    { id: "mural-de-resultados", label: "Mural de Resultados", icon: "★" },
    { id: "painel-de-especialistas", label: "Painel de Especialistas", icon: "⚖" },
    { id: "oraculo", label: "Oráculo", icon: "◉" },
  ],
  social: [
    { id: "redes-sociais", label: "Redes Sociais", icon: "◍" },
  ],
};

// Menu agrupado (tema Neo e clássico): Criar, Descobrir, Publicar, Sistema; "Em breve" fica recolhido.
export const GROUPS = [
  ["criar", "Criar", ["producao", "estudio-visual", "formulas", "laboratorio-de-clonagem", "desmontar-video", "painel-de-especialistas"]],
  ["descobrir", "Descobrir", ["niche-finder", "recentes-bombando", "videos-virais", "cacar-tema", "dobra-de-nicho", "calculadora-de-nicho", "oraculo", "ideias-salvas"]],
  ["publicar", "Publicar", ["publicar", "fila-de-postagem", "mural-de-resultados", "meus-canais"]],
  ["sistema", "Sistema", ["carteira", "configuracoes", "lixeira", "comparar-modelos"]],
  ["embreve", "Em breve", ["canais-derrubados", "estudio-de-video", "banco-de-imagens", "efeitos-sonoros", "plugins-skills", "links-uteis"]],
];

export const FOOTER = [
  { id: "plugins-skills", label: "Plugins/Skills", icon: "⬡" },
  { id: "links-uteis", label: "Links Úteis", icon: "⛓" },
  { id: "carteira", label: "Carteira", icon: "¤" },
  { id: "configuracoes", label: "Configurações", icon: "⚙" },
  { id: "lixeira", label: "Lixeira", icon: "♲" },
  { id: "comparar-modelos", label: "Comparar modelos", icon: "⇄" },
];

export const ALL_SECTIONS = [
  ...Object.entries(NAV).flatMap(([area, items]) => items.map((i) => ({ ...i, area, group: AREAS[area].label }))),
  ...FOOTER.map((i) => ({ ...i, area: null, group: "Sistema" })),
];
export const findSection = (id) => ALL_SECTIONS.find((s) => s.id === id);
