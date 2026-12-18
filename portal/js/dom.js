// Helpers de DOM e formatação compartilhados pelas páginas.

/** Normaliza filhos: achata arrays (qualquer nível), ignora null/false, texto via TextNode. */
function toNodes(children) {
  return children
    .flat(Infinity)
    .filter((c) => c != null && c !== false)
    .map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));
}

/** Substitui o conteúdo de `el`. Use no lugar de el.replaceChildren(), que não achata arrays. */
export function fill(el, ...children) {
  el.replaceChildren(...toNodes(children));
  return el;
}

function setAttrs(el, attrs) {
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.setAttribute("class", v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
}

/** Cria elemento HTML sem innerHTML (texto sempre via TextNode). */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  setAttrs(el, attrs);
  return fill(el, ...children);
}

/** Cria elemento SVG. */
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  setAttrs(el, attrs);
  return fill(el, ...children);
}

export const $ = (sel, root = document) => root.querySelector(sel);

// ---------- formatação ----------
const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const integer = new Intl.NumberFormat("pt-BR");
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

export const fmtCompact = (n) => (n == null ? "—" : compact.format(n));
export const fmtInt = (n) => (n == null ? "—" : integer.format(n));
export const fmtDateTime = (d) => (d ? dateTime.format(new Date(d)) : "—");
export const fmtPct = (n) => (n == null ? "—" : `${n > 0 ? "+" : ""}${integer.format(Math.round(n))}%`);

/** "hoje", "ontem", "há 3 dias", "há 2 meses"… (withHours: "há 5 h" para < 1 dia) */
export function timeAgo(d, { withHours = false } = {}) {
  if (!d) return "—";
  const ms = Date.now() - new Date(d).getTime();
  const hours = ms / 36e5;
  const days = Math.floor(hours / 24);
  if (days < 1) return withHours && hours >= 1 ? `há ${Math.floor(hours)} h` : "hoje";
  if (days === 1) return withHours ? "há 1 dia" : "ontem";
  if (days < 30) return `há ${days} dias`;
  const months = Math.floor(days / 30);
  if (months < 12) return `há ${months} ${months === 1 ? "mês" : "meses"}`;
  const years = Math.floor(days / 365);
  return `há ${years} ${years === 1 ? "ano" : "anos"}`;
}

/** 15 → "15d", 90 → "3 meses", 800 → "2 anos" */
export function fmtSpan(days) {
  if (days == null) return "—";
  if (days < 60) return `${days}d`;
  if (days < 730) return `${Math.round(days / 30)} meses`;
  return `${Math.round(days / 365)} anos`;
}

/** 543 → "9:03", 3723 → "1:02:03" (formato de duração do YouTube) */
export function fmtClock(sec) {
  if (sec == null) return "";
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60), ss = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hh ? `${hh}:${pad(mm)}:${pad(ss)}` : `${mm}:${pad(ss)}`;
}

/** 12.4 → "12,4x", 1430.3 → "1.430x" */
export function fmtMultiplier(m) {
  if (m == null) return "—";
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: m >= 100 ? 0 : 1 }).format(m)}x`;
}

/** 0.0213 → "US$ 0,0213"; 1.5 → "US$ 1,50" */
export function fmtUsd(n) {
  if (n == null) return "—";
  const digits = n > 0 && n < 0.1 ? 4 : 2;
  return `US$ ${new Intl.NumberFormat("pt-BR", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n)}`;
}

/** Link do YouTube para um id de vídeo (11 caracteres) ou canal (UC…). */
export function ytLink(id) {
  if (/^UC[A-Za-z0-9_-]{22}$/.test(id)) return `https://www.youtube.com/channel/${id}`;
  if (/^[A-Za-z0-9_-]{11}$/.test(id)) return `https://www.youtube.com/watch?v=${id}`;
  return null;
}

/** Classe de cor do selo do multiplicador. */
export function multTier(m) {
  if (m >= 100) return "m-100";
  if (m >= 10) return "m-10";
  if (m >= 5) return "m-5";
  if (m >= 2) return "m-2";
  return "m-1";
}

/** 540 → "9 min", 45 → "45 s" */
export function fmtDuration(sec) {
  if (sec == null) return "—";
  return sec >= 60 ? `${Math.round(sec / 60)} min` : `${sec} s`;
}

/** Bloco recolhível "Detalhes" (redesign): o que sai da vista continua aqui, nada é removido. */
export function detalhes(label, ...children) {
  return h("details", { class: "neo-details ai-why" }, h("summary", {}, label || "Detalhes"), ...children);
}
