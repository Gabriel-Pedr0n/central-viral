import { supabase } from "./supabase.js";
import { NAV, findSection } from "./sections.js";
import { startEngineWatch, onEngineChange, recheckEngine } from "./engine.js";
import { CONFIG } from "../config.js";
import { h, fill, $, fmtUsd } from "./dom.js";
import { renderNicheFinder } from "./pages/niche-finder.js";
import { renderViralVideos } from "./pages/viral-videos.js";
import { renderSavedIdeas } from "./pages/saved-ideas.js";
import { renderHuntTopic } from "./pages/hunt-topic.js";
import { renderNicheFold } from "./pages/niche-fold.js";
import { renderNicheCalc } from "./pages/niche-calc.js";
import { renderSettings, currentMonthUsage, aiLimits } from "./pages/settings.js";
import { renderBreakdown } from "./pages/breakdown.js";
import { renderFormulas } from "./pages/formulas.js";
import { renderProduction } from "./pages/production.js";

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
};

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
function renderNav() {
  const nav = $("#nav");
  fill(nav, 
    ...NAV.map((g) =>
      h("div", { class: "nav-group" },
        h("div", { class: "nav-group-title" }, g.group),
        ...g.items.map((i) =>
          h("a", { href: `#/${i.id}`, class: "nav-item", "data-id": i.id },
            h("span", { class: "nav-icon", "aria-hidden": "true" }, i.icon),
            h("span", {}, i.label)))))
  );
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
function route() {
  if (!session) return;
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const params = new URLSearchParams(query);
  const section = findSection(path || "inicio") || findSection("inicio");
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
      h("p", { class: "muted" }, "Em breve. Esta seção chega numa das próximas fases."))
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

  fill(main, 
    h("div", { class: "grid" },
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Conta"),
        h("div", { class: "card-value small" }, profile?.display_name || "—"),
        h("div", { class: "muted" }, session.user.email),
        h("span", { class: `pill ${profile?.role === "admin" ? "gold" : ""}` },
          profile?.role === "admin" ? "admin" : "membro")),
      quotaCard,
      aiCard,
      engineCard,
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Status do projeto"),
        h("div", { class: "card-value small" }, "Fase 5 · Fórmulas"),
        h("p", { class: "muted" },
          "Coleta 2x por dia (09h e 21h). Veja ",
          h("a", { href: "#/niche-finder", class: "link-gold" }, "Niche Finder"), ", ",
          h("a", { href: "#/videos-virais", class: "link-gold" }, "Vídeos Virais"), " e ",
          h("a", { href: "#/ideias-salvas", class: "link-gold" }, "Ideias Salvas"), "."))),
  );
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
