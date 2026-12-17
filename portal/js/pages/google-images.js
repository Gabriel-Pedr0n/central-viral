// Busca no Google Imagens por cena (sem IA, sem scraping, sem download automático).
// O código monta a busca a partir da descrição visual e do texto da cena; você escolhe a imagem no Google, salva e
// arrasta para a cena (ou cola com Ctrl+V, ou cola o link da imagem). Imagens que vêm desse caminho ficam com origem
// "web" (source_type = 'web'): o Selo não trava, só mostra o aviso amarelo "N imagens da web sem licença conferida".
import { h } from "../dom.js";

const STOP_PT = new Set(("a o as os um uma uns umas no na nos nas em por para com sem sobre entre e ou que se " +
  "ao aos à às pelo pela pelos pelas seu sua seus suas ele ela eles elas isso esse essa este esta aquele aquela muito mais " +
  "menos como quando onde já não sim também só mas porém foi era são é está estava ser ter tinha tem há cena imagem").split(" "));
const STOP_EN = new Set(("a an the of in on at to for with without and or by from into over under is are was were be this that " +
  "these those it its his her their very more most as while scene image shot style cinematic photo photograph realistic detailed " +
  "high quality 16:9 9:16 aspect ratio lighting background foreground camera wide close up closeup medium").split(" "));

const clean = (t) => String(t || "").replace(/[@#][A-Z0-9_]+/g, " ").replace(/[“”"«»()[\]{}<>:;|]/g, " ").replace(/\s+/g, " ").trim();
const keyWords = (t, stop, max) => {
  const out = [];
  for (const w of clean(t).split(/[\s,.!?]+/)) {
    const k = w.toLowerCase();
    if (k.length < 3 || stop.has(k) || out.some((x) => x.toLowerCase() === k)) continue;
    out.push(w);
    if (out.length >= max) break;
  }
  return out.join(" ");
};

/** Busca em português (descrição visual + palavras fortes da frase) e em inglês (do prompt da cena, quando existir). */
export function sceneQueries(s) {
  const visual = s.visual_pt || s.rotulo_pt || "";
  const pt = keyWords(`${visual} ${visual ? "" : s.frase || ""}`, STOP_PT, 8) || keyWords(s.frase, STOP_PT, 8);
  const en = s.prompt_en ? keyWords(s.prompt_en, STOP_EN, 8) : "";
  return { pt, en };
}

/** Link do Google Imagens com tamanho grande e orientação (horizontal para 16:9, vertical para Shorts). */
export function googleImagesUrl(q, vertical = false) {
  const tbs = `isz:l,iar:${vertical ? "t" : "w"}`;
  return `https://www.google.com/search?tbm=isch&q=${encodeURIComponent(q)}&tbs=${encodeURIComponent(tbs)}`;
}

// cenas em que você abriu a busca nesta produção (para marcar a origem "web" no próximo anexo), só neste navegador
const key = (pid) => `cv.gimg.${pid}`;
export function markSearched(pid, idx) {
  try { const a = new Set(JSON.parse(sessionStorage.getItem(key(pid)) || "[]")); a.add(idx); sessionStorage.setItem(key(pid), JSON.stringify([...a])); } catch { /* sem storage */ }
}
export function wasSearched(pid, idx) {
  try { return new Set(JSON.parse(sessionStorage.getItem(key(pid)) || "[]")).has(idx); } catch { return false; }
}

/** Bloco da cena: campos PT/EN editáveis e botões que abrem o Google numa aba nova. */
export function googleBlock(pr, s) {
  const vertical = pr.format === "shorts";
  const q = sceneQueries(s);
  const pt = h("input", { class: "nf-search", value: q.pt, maxlength: 200, "aria-label": "Busca em português", style: "min-width:16em;flex:1" });
  const en = h("input", { class: "nf-search", value: q.en, maxlength: 200, placeholder: "sem prompt em inglês nesta cena: escreva aqui", "aria-label": "Busca em inglês", style: "min-width:16em;flex:1" });
  const open = (input) => {
    const v = input.value.trim();
    if (!v) { input.focus(); return; }
    markSearched(pr.id, s.idx);
    window.open(googleImagesUrl(v, vertical), "_blank", "noopener");
  };
  const bPt = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Buscar no Google Imagens (PT)");
  const bEn = h("button", { class: "btn-ghost bd-copy", type: "button" }, "(EN)");
  bPt.addEventListener("click", () => open(pt));
  bEn.addEventListener("click", () => open(en));
  return h("div", { class: "pd-gimg" },
    h("div", { class: "nf-filters small" }, "PT ", pt, bPt),
    h("div", { class: "nf-filters small" }, "EN ", en, bEn),
    h("div", { class: "small muted" }, `Filtros já aplicados: tamanho grande, ${vertical ? "vertical (Short)" : "horizontal (16:9)"}. Escolha, salve e arraste para a cena, ou cole a imagem (Ctrl+V) ou o link dela no campo abaixo.`));
}

/** Lista de links (um por cena sem imagem), para não abrir dezenas de abas de uma vez. */
export function googleList(pr) {
  const vertical = pr.format === "shorts";
  const todo = (pr.scenes || []).filter((s) => !s.media?.path && s.reuse_of == null);
  if (!todo.length) return h("p", { class: "small text-ok" }, "Todas as cenas já têm imagem.");
  return h("ol", { class: "ai-list small" }, todo.map((s) => {
    const q = sceneQueries(s);
    const link = (txt, label) => {
      const a = h("a", { href: googleImagesUrl(txt, vertical), target: "_blank", rel: "noopener" }, label);
      a.addEventListener("click", () => markSearched(pr.id, s.idx));
      return a;
    };
    return h("li", {}, h("a", { href: `#cena-${s.idx}`, onclick: (e) => { e.preventDefault(); document.getElementById(`cena-${s.idx}`)?.scrollIntoView({ behavior: "smooth", block: "center" }); } }, `Cena ${s.idx + 1}`),
      ": ", q.pt ? link(q.pt, `PT: ${q.pt}`) : "", q.en ? [" · ", link(q.en, `EN: ${q.en}`)] : "");
  }));
}

/** Arquivo de imagem a partir de um colar (Ctrl+V): imagem copiada ou link de imagem. */
export async function fileFromPaste(e) {
  const items = [...(e.clipboardData?.items || [])];
  const img = items.find((i) => i.kind === "file" && i.type.startsWith("image/"));
  if (img) {
    const f = img.getAsFile();
    return new File([f], `colada_${Date.now()}.${(f.type.split("/")[1] || "png").replace("jpeg", "jpg")}`, { type: f.type });
  }
  const text = e.clipboardData?.getData("text")?.trim();
  if (text && /^https?:\/\//i.test(text)) return fileFromUrl(text);
  return null;
}

export async function fileFromUrl(url) {
  let r;
  try { r = await fetch(url, { mode: "cors" }); } catch {
    throw new Error("o site dessa imagem não deixa copiar pelo link; salve a imagem e arraste para a cena (ou copie a imagem e cole com Ctrl+V)");
  }
  if (!r.ok) throw new Error(`o link respondeu ${r.status}`);
  const blob = await r.blob();
  if (!blob.type.startsWith("image/")) throw new Error("esse link não é de uma imagem (abra a imagem e copie o endereço dela)");
  return new File([blob], `link_${Date.now()}.${(blob.type.split("/")[1] || "jpg").replace("jpeg", "jpg")}`, { type: blob.type });
}
