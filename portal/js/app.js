import { supabase } from "./supabase.js";
import { NAV, findSection } from "./sections.js";
import { startEngineWatch, onEngineChange, recheckEngine } from "./engine.js";
import { CONFIG } from "../config.js";

// ---------- helpers ----------
const $ = (sel) => document.querySelector(sel);

/** Cria elemento sem innerHTML (texto sempre via textContent). */
function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : v);
  }
  return fill(el, ...children);
}

/** Normaliza filhos: achata arrays (qualquer nível), ignora null/false, texto via TextNode. */
function toNodes(children) {
  return children
    .flat(Infinity)
    .filter((c) => c != null && c !== false)
    .map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));
}

/** Substitui o conteúdo de `el`. Use no lugar de el.replaceChildren(), que não achata arrays. */
function fill(el, ...children) {
  el.replaceChildren(...toNodes(children));
  return el;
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
  const id = location.hash.replace(/^#\/?/, "") || "inicio";
  const section = findSection(id) || findSection("inicio");
  document.querySelectorAll(".nav-item").forEach((a) =>
    a.classList.toggle("active", a.dataset.id === section.id));
  document.body.classList.remove("nav-open");
  document.title = `${section.label} · Central Viral`;
  $("#page-group").textContent = section.group;
  $("#page-title").textContent = section.label;
  const main = $("#content");
  if (section.id === "inicio") renderHome(main);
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

  fill(main, 
    h("div", { class: "grid" },
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Conta"),
        h("div", { class: "card-value small" }, profile?.display_name || "—"),
        h("div", { class: "muted" }, session.user.email),
        h("span", { class: `pill ${profile?.role === "admin" ? "gold" : ""}` },
          profile?.role === "admin" ? "admin" : "membro")),
      quotaCard,
      engineCard,
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Status do projeto"),
        h("div", { class: "card-value small" }, "Fase 0 · Fundação"),
        h("p", { class: "muted" },
          "Portal, login, motor local e pipeline de deploy prontos. As seções vão ganhar vida fase a fase."))),
  );
  fillEngineCard();
  loadQuota(quotaCard);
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
