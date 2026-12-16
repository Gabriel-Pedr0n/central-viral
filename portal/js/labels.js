// Rótulos compartilhados entre as páginas.
import { h } from "./dom.js";

/** Tema = de qual busca de descoberta o canal veio (channels.category). */
export const THEME_LABELS = {
  documentario: "Documentário",
  curiosidades: "Curiosidades",
  historia: "História",
  animacao_3d: "Animação 3D",
  mapas: "Mapas",
  desenvolvimento_pessoal: "Desenvolvimento pessoal",
  crime_real: "Crime real",
  financas: "Finanças",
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

/** Idioma (código ISO 639-1, já sem região) → rótulo e bandeira mais associada. */
export const LANGS = {
  en: { label: "Inglês", flag: "us" },
  es: { label: "Espanhol", flag: "es" },
  pt: { label: "Português", flag: "br" },
  hi: { label: "Hindi", flag: "in" },
  bn: { label: "Bengali", flag: "bd" },
  ta: { label: "Tâmil", flag: "in" },
  te: { label: "Telugo", flag: "in" },
  mr: { label: "Marati", flag: "in" },
  gu: { label: "Guzerate", flag: "in" },
  kn: { label: "Canarês", flag: "in" },
  ml: { label: "Malaiala", flag: "in" },
  pa: { label: "Punjabi", flag: "in" },
  ur: { label: "Urdu", flag: "pk" },
  ar: { label: "Árabe", flag: "sa" },
  fa: { label: "Persa", flag: "ir" },
  tr: { label: "Turco", flag: "tr" },
  fr: { label: "Francês", flag: "fr" },
  de: { label: "Alemão", flag: "de" },
  it: { label: "Italiano", flag: "it" },
  nl: { label: "Holandês", flag: "nl" },
  pl: { label: "Polonês", flag: "pl" },
  ru: { label: "Russo", flag: "ru" },
  uk: { label: "Ucraniano", flag: "ua" },
  ja: { label: "Japonês", flag: "jp" },
  ko: { label: "Coreano", flag: "kr" },
  zh: { label: "Chinês", flag: "cn" },
  id: { label: "Indonésio", flag: "id" },
  ms: { label: "Malaio", flag: "my" },
  th: { label: "Tailandês", flag: "th" },
  vi: { label: "Vietnamita", flag: "vn" },
  fil: { label: "Filipino", flag: "ph" },
  tl: { label: "Tagalo", flag: "ph" },
  am: { label: "Amárico", flag: "et" },
  ne: { label: "Nepalês", flag: "np" },
  hr: { label: "Croata", flag: "hr" },
  or: { label: "Oriá", flag: "in" },
  ab: { label: "Abecásio", flag: "ge" },
  si: { label: "Cingalês", flag: "lk" },
  sw: { label: "Suaíli", flag: "ke" },
  ro: { label: "Romeno", flag: "ro" },
  cs: { label: "Tcheco", flag: "cz" },
  sv: { label: "Sueco", flag: "se" },
  el: { label: "Grego", flag: "gr" },
  he: { label: "Hebraico", flag: "il" },
  hu: { label: "Húngaro", flag: "hu" },
};

const _dn = (() => { try { return new Intl.DisplayNames(["pt-BR"], { type: "language" }); } catch { return null; } })();
/** Nome do idioma por extenso; códigos fora da tabela usam o nome do navegador (nunca só "AM", "NE"). */
export const langLabel = (code) => {
  if (!code) return "—";
  if (LANGS[code]) return LANGS[code].label;
  try { const n = _dn?.of(code); if (n && n.toLowerCase() !== code.toLowerCase()) return n.charAt(0).toUpperCase() + n.slice(1); } catch { /* código inválido */ }
  return code.toUpperCase();
};

/** Opções [valor, rótulo] de idioma: os presentes no catálogo (EN/ES/PT sempre primeiro). */
export function languageOptions(fromDb = []) {
  const first = ["en", "es", "pt"];
  const rest = fromDb.filter((c) => c && !first.includes(c))
    .sort((a, b) => langLabel(a).localeCompare(langLabel(b), "pt-BR"));
  return [...first, ...rest].map((c) => [c, langLabel(c)]);
}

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

/** Bandeira do idioma; idioma sem bandeira conhecida vira um selo com o código (ex.: "SW"). */
export function flagImg(lang, cls = "ch-flag") {
  if (!lang) return null;
  const l = LANGS[lang];
  if (!l) return h("span", { class: `${cls} lang-code`, title: langLabel(lang) }, lang.toUpperCase());
  return h("img", {
    class: cls, src: `https://flagcdn.com/w40/${l.flag}.png`, alt: l.label, title: l.label,
    width: 18, height: 13, loading: "lazy",
  });
}
