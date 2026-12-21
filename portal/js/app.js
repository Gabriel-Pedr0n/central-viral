import { supabase } from "./supabase.js";
import { AREAS, FOOTER, NAV, GROUPS, findSection } from "./sections.js";
import { startEngineWatch, onEngineChange, recheckEngine } from "./engine.js";
import { CONFIG } from "../config.js";
import { h, fill, $, fmtUsd, detalhes } from "./dom.js";
import { renderNicheFinder, renderRecentes } from "./pages/niche-finder.js";
import { renderLab } from "./pages/lab.js";
import { renderViralVideos } from "./pages/viral-videos.js";
import { renderSavedIdeas } from "./pages/saved-ideas.js";
import { renderHuntTopic } from "./pages/hunt-topic.js";
import { renderNicheFold } from "./pages/niche-fold.js";
import { renderNicheCalc } from "./pages/niche-calc.js";
import { renderSettings, currentMonthUsage, aiLimits } from "./pages/settings.js";
import { renderBreakdown } from "./pages/breakdown.js";
import { renderFormulas } from "./pages/formulas.js";
import { renderProduction } from "./pages/production.js";
import { renderWallet } from "./pages/wallet.js";
import { renderQueue, renderMural } from "./pages/queue.js";
import { renderChannels } from "./pages/channels.js";
import { renderPublish } from "./pages/publish.js";
import { renderTrash } from "./pages/trash.js";
import { renderCompareModels } from "./pages/compare-models.js";

// Seções com tela própria; as demais mostram "em breve".
const PAGES = {
  "niche-finder": renderNicheFinder,
  "videos-virais": renderViralVideos,
  "ideias-salvas": renderSavedIdeas,
  "cacar-tema": renderHuntTopic,
  "dobra-de-nicho": renderNicheFold,
  "calculadora-de-nicho": renderNicheCalc,
  "configuracoes": renderSettings,
  "desmontar-video": renderBreakdown,
  "formulas": renderFormulas,
  "producao": renderProduction,
  "carteira": renderWallet,
  "fila-de-postagem": renderQueue,
  "mural-de-resultados": renderMural,
  "meus-canais": renderChannels,
  "publicar": renderPublish,
  "lixeira": renderTrash,
  "comparar-modelos": renderCompareModels,
  "recentes-bombando": renderRecentes,
  "laboratorio-de-clonagem": renderLab,
  "redes-sociais": renderSocialSoon,
  "painel-de-especialistas": renderPanelSoon,
};

// Área do menu (YouTube | Redes Sociais), lembrada no navegador.
let area = "youtube";
try { if (localStorage.getItem("cv.area") === "social") area = "social"; } catch { /* sem storage */ }
function setArea(a) {
  area = a;
  try { localStorage.setItem("cv.area", a); } catch { /* sem storage */ }
  renderNav();
}

const todayPT = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());

let session = null;
let profile = null;
let engineState = { online: false, info: null };

// ---------- auth ----------
async function loadProfile() {
  const { data, error } = await supabase
    .from("profiles")
    .select("display_name, email, role")
    .eq("id", session.user.id)
    .maybeSingle();
  if (error) console.error(error);
  profile = data;
}

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#login-email").focus();
}

async function showApp() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  await loadProfile();
  renderUser();
  route();
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#login-submit");
  const err = $("#login-error");
  err.textContent = "";
  btn.disabled = true;
  btn.textContent = "Entrando…";
  const { error } = await supabase.auth.signInWithPassword({
    email: $("#login-email").value.trim(),
    password: $("#login-password").value,
  });
  btn.disabled = false;
  btn.textContent = "Entrar";
  if (error) {
    err.textContent =
      error.message === "Invalid login credentials" ? "E-mail ou senha incorretos." : error.message;
  }
});

$("#logout").addEventListener("click", () => supabase.auth.signOut());

supabase.auth.onAuthStateChange((event, s) => {
  const wasLogged = !!session;
  session = s;
  if (!s) return showLogin();
  // setTimeout: não chamar o supabase de dentro do callback (evita deadlock do auth lock)
  if (!wasLogged) setTimeout(showApp, 0);
});

// ---------- sidebar ----------
function navItem(i) {
  return h("a", { href: `#/${i.id}`, class: "nav-item", "data-id": i.id },
    h("span", { class: "nav-icon", "aria-hidden": "true" }, i.icon),
    h("span", {}, i.label),
    i.phase ? h("span", { class: "nav-soon", title: `Chega na Fase ${i.phase}` }, `F${i.phase}`) : null);
}

function groupedNav() {
  const byId = Object.fromEntries([...NAV.youtube, ...FOOTER].map((i) => [i.id, i]));
  const used = new Set(GROUPS.flatMap(([, , ids]) => ids));
  const sobra = [...NAV.youtube, ...FOOTER].filter((i) => i.id !== "inicio" && !used.has(i.id));   // nada some do menu
  return h("div", { class: "nav-groups" },
    h("div", { class: "nav-group" }, navItem(byId.inicio)),
    GROUPS.map(([k, label, ids]) => {
      const items = [...ids.map((id) => byId[id]).filter(Boolean), ...(k === "embreve" ? sobra : [])];
      if (k === "embreve") return h("details", { class: "nav-group nav-soon-group" }, h("summary", { class: "nav-group-title" }, `${label} (${items.length})`), items.map(navItem));
      return h("div", { class: "nav-group" }, h("div", { class: "nav-group-title" }, label), items.map(navItem));
    }));
}

function renderNav() {
  const nav = $("#nav");
  const current = location.hash.replace(/^#\/?/, "").split("?")[0] || "inicio";
  fill(nav,
    h("div", { class: "nav-areas", role: "tablist", "aria-label": "Área" },
      Object.entries(AREAS).map(([k, a]) => {
        const b = h("button", { type: "button", role: "tab", class: `nav-area${k === area ? " active" : ""}`, "aria-selected": String(k === area) },
          h("span", { "aria-hidden": "true" }, a.icon), " ", a.label, a.badge ? h("span", { class: "nav-badge" }, a.badge) : null);
        b.addEventListener("click", () => {
          setArea(k);
          if (k === "social") location.hash = "#/redes-sociais";
          else if (findSection(current)?.area === "social") location.hash = "#/inicio";
        });
        return b;
      })),
    area === "youtube" ? groupedNav() : [h("div", { class: "nav-group" }, NAV[area].map(navItem)), h("div", { class: "nav-group nav-footer" }, FOOTER.map(navItem))]);
  document.querySelectorAll(".nav-item").forEach((a) => a.classList.toggle("active", a.dataset.id === current));
}

function renderUser() {
  const name = profile?.display_name || session?.user?.email || "";
  $("#user-name").textContent = name;
  $("#user-role").textContent = profile?.role === "admin" ? "Administrador" : "Membro";
}

function renderEngineBadge() {
  const b = $("#engine-badge");
  b.classList.toggle("on", engineState.online);
  b.querySelector(".label").textContent = engineState.online ? "Motor conectado" : "Motor desconectado";
  b.title = engineState.online
    ? `Motor v${engineState.info.version} em ${CONFIG.engineUrl}`
    : `Nada respondendo em ${CONFIG.engineUrl}. Rode engine\\run.ps1`;
}

$("#menu-toggle").addEventListener("click", () => document.body.classList.toggle("nav-open"));
$("#engine-badge").addEventListener("click", recheckEngine);

// ---------- rotas ----------
// Regra do botão único (tema Neo): UM botão cheio por tela (.btn-primary); os outros .btn-gold viram contorno.
// Se a tela não marcar o seu, o primeiro .btn-gold visível e habilitado vira o principal.
function enforcePrimary() {
  const main = document.getElementById("content");
  if (!main) return;
  // tema clássico: os "Detalhes" do redesign ficam abertos (visual antigo, nada escondido)
  if (!document.documentElement.classList.contains("neo")) { main.querySelectorAll("details.neo-details:not([open])").forEach((d) => { d.open = true; }); return; }
  const prims = [...main.querySelectorAll(".btn-primary")];
  prims.slice(1).forEach((b) => b.classList.remove("btn-primary"));
  if (prims.length) return;
  const first = [...main.querySelectorAll(".btn-gold")].find((b) => !b.disabled && b.offsetParent !== null && !b.closest(".cost-modal"));
  if (first) first.classList.add("btn-primary");
}
let primTimer = null;
new MutationObserver(() => { clearTimeout(primTimer); primTimer = setTimeout(enforcePrimary, 60); })
  .observe(document.getElementById("content"), { childList: true, subtree: true });

function neoToggle() {
  const bar = document.querySelector(".topbar");
  if (!bar || bar.querySelector(".neo-toggle")) return;
  const cb = document.createElement("input"); cb.type = "checkbox";
  try { cb.checked = localStorage.getItem("cv.tema") === "classico"; } catch { /* */ }
  cb.addEventListener("change", () => { try { localStorage.setItem("cv.tema", cb.checked ? "classico" : "neo"); } catch { /* */ } route(); });
  const lab = document.createElement("label"); lab.className = "neo-toggle"; lab.append(cb, " Tema clássico");
  bar.insertBefore(lab, bar.querySelector("#engine-badge"));
}

function route() {
  if (!session) return;
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  const section = findSection(path || "inicio") || findSection("inicio");
  // Tema "Neo" (prévia): só no Início e nas produções; "Tema clássico" fica guardado neste navegador
  let classico = false; try { classico = localStorage.getItem("cv.tema") === "classico"; } catch { /* sem storage */ }
  document.documentElement.classList.toggle("neo", !classico);
  neoToggle();
  if (section.area && section.area !== area) setArea(section.area);  // link direto troca a área sozinho
  document.querySelectorAll(".nav-item").forEach((a) =>
    a.classList.toggle("active", a.dataset.id === section.id));
  document.body.classList.remove("nav-open");
  document.title = `${section.label} · Central Viral`;
  $("#page-group").textContent = section.group;
  $("#page-title").textContent = section.label;
  const main = $("#content");
  if (section.id === "inicio") renderHome(main);
  else if (PAGES[section.id]) PAGES[section.id](main, { session, profile, params });
  else renderSoon(main, section);
  main.focus({ preventScroll: true });
}
window.addEventListener("hashchange", route);

function renderSoon(main, section) {
  fill(main, 
    h("div", { class: "card soon" },
      h("div", { class: "soon-icon", "aria-hidden": "true" }, section.icon),
      h("h2", {}, section.label),
      h("p", { class: "muted" }, section.phase ? `Em construção: chega na Fase ${section.phase} da Central Viral v2.` : "Em breve. Esta seção chega numa das próximas fases."))
  );
}

// ---------- Início ----------
function renderHome(main) {
  const engineCard = h("div", { class: "card", id: "card-engine" });
  const quotaCard = h("div", { class: "card", id: "card-quota" },
    h("div", { class: "card-label" }, "Cota YouTube hoje"),
    h("div", { class: "card-value muted" }, "…"));
  const aiCard = h("div", { class: "card", id: "card-ai" },
    h("div", { class: "card-label" }, "IA este mês"),
    h("div", { class: "card-value muted" }, "…"));

  // botão principal: continuar a produção mais recente (sem produção: criar)
  const cont = h("a", { class: "btn-gold btn-primary", href: "#/producao" }, "Criar produção →");
  supabase.from("productions").select("id,title").is("deleted_at", null).order("updated_at", { ascending: false }).limit(1)
    .then(({ data }) => { const p = data?.[0]; if (p) { cont.href = `#/producao?id=${p.id}`; cont.textContent = `Continuar produção: ${p.title || "#" + p.id} →`; } });
  fill(main,
    h("div", { class: "ai-actions" }, cont),
    h("div", { class: "grid" }, quotaCard, aiCard, engineCard),
    detalhes("Conta e status do projeto",
      h("div", { class: "grid" },
        h("div", { class: "card" },
          h("div", { class: "card-label" }, "Conta"),
          h("div", { class: "card-value small" }, profile?.display_name || "—"),
          h("div", { class: "muted" }, session.user.email),
          h("span", { class: `pill ${profile?.role === "admin" ? "gold" : ""}` },
            profile?.role === "admin" ? "admin" : "membro")),
        h("div", { class: "card" },
          h("div", { class: "card-label" }, "Status do projeto"),
          h("p", { class: "muted" },
            "Coleta 2x por dia (09h e 21h). Veja ",
            h("a", { href: "#/niche-finder", class: "link-gold" }, "Niche Finder"), ", ",
            h("a", { href: "#/videos-virais", class: "link-gold" }, "Vídeos Virais"), " e ",
            h("a", { href: "#/ideias-salvas", class: "link-gold" }, "Ideias Salvas"), ".")))));
  fillEngineCard();
  loadQuota(quotaCard);
  loadAiCard(aiCard);
}

async function loadAiCard(card) {
  const [usage, limits] = await Promise.all([currentMonthUsage(), aiLimits()]);
  const spent = Number(usage.cost_usd) || 0;
  const pct = limits.budget > 0 ? Math.min(100, (spent / limits.budget) * 100) : 100;
  fill(card,
    h("div", { class: "card-label" }, "IA este mês"),
    h("div", { class: "card-value" }, fmtUsd(spent), h("span", { class: "muted unit" }, ` / ${fmtUsd(limits.budget)}`)),
    h("div", { class: "bar" }, h("div", { class: "bar-fill", style: `width:${pct}%` })),
    h("div", { class: "muted" },
      `${usage.paid_calls} chamadas · ${usage.cache_hits} do cache`, usage.refusals ? ` · ${usage.refusals} recusadas` : "",
      " · ", h("a", { href: "#/configuracoes", class: "link-gold" }, "limites")));
}

function fillEngineCard() {
  const card = document.getElementById("card-engine");
  if (!card) return;
  const { online, info } = engineState;
  const tool = (name, ok) =>
    h("li", { class: ok ? "ok" : "bad" }, ok ? "✓ " : "✕ ", name);
  fill(card, 
    h("div", { class: "card-label" }, "Motor local"),
    h("div", { class: `card-value small ${online ? "text-ok" : "text-bad"}` },
      online ? "Conectado" : "Desconectado"),
    online
      ? [
          h("div", { class: "muted" }, `v${info.version} · Python ${info.python}`),
          h("ul", { class: "tools" }, tool("ffmpeg", info.tools?.ffmpeg), tool("yt-dlp", info.tools?.yt_dlp)),
        ]
      : h("p", { class: "muted" }, "Rode ", h("code", {}, "engine\\run.ps1"), " no seu PC."),
  );
}

async function loadQuota(card) {
  const { data, error } = await supabase
    .from("api_quota_daily")
    .select("units_used, calls")
    .eq("day", todayPT())
    .eq("api", "youtube_data_v3")
    .maybeSingle();
  const used = data?.units_used ?? 0;
  const limit = CONFIG.youtubeDailyQuota;
  const pct = Math.min(100, (used / limit) * 100);
  fill(card, 
    h("div", { class: "card-label" }, "Cota YouTube hoje"),
    error
      ? h("div", { class: "text-bad" }, "Erro ao ler a cota")
      : [
          h("div", { class: "card-value" },
            used.toLocaleString("pt-BR"),
            h("span", { class: "muted unit" }, ` / ${limit.toLocaleString("pt-BR")}`)),
          h("div", { class: "bar" }, h("div", { class: "bar-fill", style: `width:${pct}%` })),
          h("div", { class: "muted" }, `${data?.calls ?? 0} chamadas · zera à meia-noite (horário do Pacífico)`),
        ],
  );
}

// ---------- boot ----------
renderNav();
onEngineChange((s) => {
  engineState = s;
  renderEngineBadge();
  fillEngineCard();
});
startEngineWatch();


function renderSocialSoon(main) {
  fill(main, h("div", { class: "card soon" },
    h("div", { class: "soon-icon", "aria-hidden": "true" }, "◍"),
    h("h2", {}, "Redes Sociais ", h("span", { class: "nav-badge" }, "Em construção")),
    h("p", { class: "muted" }, "Esta área vai reunir Reels, TikTok, cortes e legendas. Por enquanto o foco é o YouTube: nada aqui funciona ainda."),
    h("p", {}, h("a", { href: "#/inicio", class: "link-gold" }, "Voltar para o YouTube"))));
}

function renderPanelSoon(main) {
  fill(main, h("div", { class: "card soon" },
    h("div", { class: "soon-icon", "aria-hidden": "true" }, "⚖"),
    h("h2", {}, "Painel de Especialistas"),
    h("p", { class: "muted" }, "IA com papéis de especialista (não são pessoas): monetização, gancho e retenção, roteiro, título e thumbnail, SEO, canal e originalidade. ",
      "Nenhuma nota garante aprovação do YouTube: é uma revisão preventiva baseada nas políticas públicas. Os cartões aparecem na Produção nas próximas fases."),
    h("p", { class: "small" }, "Quem faz cada análise: ", h("span", { class: "who who-code" }, "Código"), " cálculo do sistema, sem custo · ",
      h("span", { class: "who who-ai" }, "IA"), " Painel de Especialistas, com custo e cache · ", h("span", { class: "who who-you" }, "Você"), " aprovação final.")));
}
