// Rótulos compartilhados entre as páginas.
import { h } from "./dom.js";

/** Tema = de qual busca de descoberta o canal veio (channels.category). */
export const THEME_LABELS = {
  documentario: "Documentário",
  curiosidades: "Curiosidades",
  historia: "História",
  animacao_3d: "Animação 3D",
  mapas: "Mapas",
};

/** Categoria real (categoryId do YouTube; "podcast" por nome/descrição). */
export const CATEGORY_LABELS = {
  filmes_animacao: "Filmes e animação",
  autos: "Autos e veículos",
  musica: "Música",
  animais: "Animais",
  esportes: "Esportes",
  viagens: "Viagens e eventos",
  jogos: "Jogos",
  pessoas_blogs: "Pessoas e blogs",
  comedia: "Comédia",
  entretenimento: "Entretenimento",
  noticias: "Notícias e política",
  estilo: "Estilo e beleza",
  educacao: "Educação",
  ciencia_tecnologia: "Ciência e tecnologia",
  ativismo: "ONGs e ativismo",
  podcast: "Podcast",
};

export const LANGS = {
  en: { label: "Inglês", flag: "us" },
  es: { label: "Espanhol", flag: "es" },
  pt: { label: "Português", flag: "br" },
};

export const categoryLabel = (slug) => CATEGORY_LABELS[slug] || slug || "Sem categoria";
export const themeLabel = (slug) => THEME_LABELS[slug] || slug || null;

/** Opções [valor, rótulo] de categoria, com as conhecidas + as que vierem do banco. */
export function categoryOptions(fromDb = []) {
  const known = Object.entries(CATEGORY_LABELS);
  const extra = fromDb.filter((c) => c && !CATEGORY_LABELS[c]).map((c) => [c, c]);
  const present = new Set(fromDb);
  // as que existem no catálogo primeiro
  return [...known.filter(([k]) => present.has(k)), ...extra, ...known.filter(([k]) => !present.has(k))];
}

export function flagImg(lang, cls = "ch-flag") {
  const l = LANGS[lang];
  if (!l) return null;
  return h("img", {
    class: cls, src: `https://flagcdn.com/w40/${l.flag}.png`, alt: l.label, title: l.label,
    width: 18, height: 13, loading: "lazy",
  });
}
