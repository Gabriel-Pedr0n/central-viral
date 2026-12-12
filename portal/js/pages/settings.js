// Configurações: limites de gasto da IA (lidos pela Edge Function "ai").
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, fmtInt } from "../dom.js";

const KEYS = { budget: "ai.monthly_budget_usd", daily: "ai.daily_calls" };
const DEFAULTS = { budget: 3, daily: 30 };

export async function currentMonthUsage() {
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" })
    .format(new Date()) + "-01";
  const { data } = await supabase.from("ai_usage_monthly").select("*").eq("month", month).maybeSingle();
  return data || { cost_usd: 0, paid_calls: 0, cache_hits: 0, refusals: 0 };
}

export async function aiLimits() {
  const { data } = await supabase.from("settings").select("key,value").in("key", Object.values(KEYS));
  const get = (k, d) => {
    const v = Number((data || []).find((r) => r.key === k)?.value?.value);
    return Number.isFinite(v) && v >= 0 ? v : d;
  };
  return { budget: get(KEYS.budget, DEFAULTS.budget), daily: get(KEYS.daily, DEFAULTS.daily) };
}

export async function renderSettings(main, ctx) {
  fill(main, h("div", { class: "nf-empty muted" }, "Carregando…"));
  const [limits, usage] = await Promise.all([aiLimits(), currentMonthUsage()]);

  const budget = h("input", { type: "number", min: 0, max: 1000, step: 0.5, value: limits.budget, "aria-label": "Orçamento mensal em US$" });
  const daily = h("input", { type: "number", min: 0, max: 1000, step: 1, value: limits.daily, "aria-label": "Chamadas por dia" });
  const msg = h("span", { class: "small" });
  const save = h("button", { class: "btn-gold", type: "button" }, "Salvar limites");
  save.addEventListener("click", async () => {
    const b = Number(budget.value), d = Number(daily.value);
    if (!(b >= 0 && b <= 1000 && Number.isInteger(d) && d >= 0 && d <= 1000)) {
      msg.textContent = "valores inválidos"; msg.className = "small text-bad"; return;
    }
    save.disabled = true;
    const uid = ctx.session.user.id;
    const { error } = await supabase.from("settings").upsert([
      { user_id: uid, key: KEYS.budget, value: { value: b } },
      { user_id: uid, key: KEYS.daily, value: { value: d } },
    ], { onConflict: "user_id,key" });
    save.disabled = false;
    msg.textContent = error ? `erro: ${error.message}` : "salvo ✓";
    msg.className = error ? "small text-bad" : "small text-ok";
  });

  fill(main,
    h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "Limites da IA"),
      h("p", { class: "muted small" },
        "A Edge Function recusa novas chamadas pagas quando um limite é atingido. Respostas vindas do cache não contam. ",
        "Mês e dia seguem o horário de Brasília."),
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select" }, h("span", {}, "Orçamento por mês (US$)"), budget),
        h("label", { class: "nf-select" }, h("span", {}, "Chamadas pagas por dia"), daily),
        save, msg),
      h("p", { class: "small" },
        `Este mês: ${fmtUsd(Number(usage.cost_usd))} gastos · ${fmtInt(usage.paid_calls)} chamadas pagas · `,
        `${fmtInt(usage.cache_hits)} do cache · ${fmtInt(usage.refusals)} recusadas.`)),
    narrationCard(ctx),
    h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "RPM da Calculadora"),
      h("p", { class: "small" }, "A tabela de RPM estimado fica na ",
        h("a", { href: "#/calculadora-de-nicho", class: "link-gold" }, "Calculadora de Nicho"), ".")));
}

// Interruptor do ElevenLabs: desligado por padrão. Desligado, o motor recusa qualquer chamada (nada é gasto).
function narrationCard(ctx) {
  const chk = h("input", { type: "checkbox" });
  const msg = h("span", { class: "small" });
  supabase.from("settings").select("value").eq("key", "narracao.elevenlabs").maybeSingle()
    .then(({ data }) => { chk.checked = data?.value?.enabled === true; });
  chk.addEventListener("change", async () => {
    const { error } = await supabase.from("settings").upsert(
      { user_id: ctx.session.user.id, key: "narracao.elevenlabs", value: { enabled: chk.checked } }, { onConflict: "user_id,key" });
    msg.className = error ? "small text-bad" : "small text-ok";
    msg.textContent = error ? `erro: ${error.message}` : chk.checked ? "ligado ✓ (precisa de ELEVENLABS_API_KEY no engine/.env e créditos)" : "desligado ✓";
  });
  return h("div", { class: "card settings-card" },
    h("div", { class: "card-label" }, "Narração"),
    h("p", { class: "muted small" }, "Padrão: upload do áudio gravado em qualquer ferramenta. O motor transcreve localmente (Whisper, grátis) e alinha com o roteiro. ",
      "A voz provisória do Windows serve só para testar ritmo e montagem."),
    h("label", { class: "small" }, chk, " Ligar a API do ElevenLabs (gasta créditos; contador de créditos só aparece nesse modo)"), " ", msg);
}
