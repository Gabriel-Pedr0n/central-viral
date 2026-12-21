// Carteira: chaves (sim/não), gasto do mês, tetos, preços editáveis e gasto por produção/canal.
// Também exporta a trava usada antes de qualquer chamada paga (estimativa → confirmação → registro no servidor).
import { supabase } from "../supabase.js";
import { h, fill, fmtUsd, fmtInt, detalhes } from "../dom.js";
import { engineOnline, engineRequest } from "../engine.js";

// Conexões de IA: o padrão é manual. Ligar um provedor só mostra os botões "Gerar com API" nas cenas;
// nada roda sozinho, tudo passa pela Carteira e você confirma. (`toggle` = chave em settings; sem toggle = sempre ligado)
const PROVIDERS = [
  { id: "anthropic", name: "Anthropic (Claude)", cats: ["texto"], where: "Supabase Secrets: ANTHROPIC_API_KEY",
    faz: "Texto da Central: roteiros, especialistas, Checador e Oráculo (Haiku para classificar títulos)." },
  { id: "google", name: "Google Gemini (imagem)", cats: ["imagem", "video", "texto"], where: "Supabase Secrets: GEMINI_API_KEY", toggle: "imagem_ia.google.ativo",
    faz: "Gerar a imagem da cena pela API com o prompt de imagem (EN) da cena. Hoje: sem botões ainda; o padrão é você gerar no Gemini e anexar." },
  { id: "openai", name: "OpenAI (imagem, padrão gpt-image-2.6-flare)", cats: ["imagem"], where: "Supabase Secrets: OPENAI_API_KEY", toggle: "imagem_ia.openai.ativo",
    faz: "Gerar a imagem da cena pela API com o prompt completo da IMAGEM (o mesmo do botão Copiar). Padrão gpt-image-2.6-flare em qualidade média (o gpt-image-2 é descontinuado); preços por imagem são estimativa até a primeira medição e o custo registrado vem dos tokens medidos. Cada imagem entra como “aguardando checagem”.",
    passos: ["Criar conta em platform.openai.com e pôr saldo.", "Criar uma chave de API e colocar como OPENAI_API_KEY em Supabase → Edge Functions → Secrets.",
      "Ligar o interruptor aqui.", "Primeiro teste: 1 imagem numa produção de teste em qualidade média e 1 em baixa (estimativa ~US$ 0,05 e ~US$ 0,03), confirmada por você na Carteira."] },
  { id: "minimax", name: "MiniMax (vídeo, padrão MiniMax-H3-Lite)", cats: ["video"], where: "Supabase Secrets: MINIMAX_API_KEY", toggle: "video_ia.ativo",
    faz: "Animar a imagem aprovada da cena (5 a 10 s) com o prompt de vídeo (EN) da cena. Só nos modos Misto/Animação, botão discreto por cena. Teto: US$ 0,05 por segundo.",
    passos: ["Criar conta em platform.minimax.io e pôr saldo.", "Colocar MINIMAX_API_KEY em Supabase → Edge Functions → Secrets.",
      "Ligar o interruptor aqui.", "Primeiro teste: 1 clipe de 5 s no Lite (~US$ 0,20), confirmado por você na Carteira."] },
  { id: "elevenlabs", name: "ElevenLabs", cats: ["voz"], where: "engine/.env: ELEVENLABS_API_KEY", off: true,
    faz: "Narração por API (desligada por padrão; a narração é sua)." },
];
const CAT_LABEL = { texto: "Texto (IA)", imagem: "Imagem IA", video: "Vídeo IA", voz: "Voz" };
const UNIT_LABEL = { mtok_in: "1M tokens entrada", mtok_out: "1M tokens saída", mtok_cache_read: "1M tokens cache (leitura)",
  mtok_cache_write: "1M tokens cache (escrita)", imagem: "imagem", segundo: "segundo de vídeo", caractere: "caractere" };
const LIMIT_KEYS = {
  texto: { monthly: "ai.monthly_budget_usd" },
  imagem: { monthly: "wallet.imagem.monthly_usd", per_call: "wallet.imagem.per_call_usd" },
  video: { monthly: "wallet.video.monthly_usd", per_call: "wallet.video.per_call_usd" },
};
const CONFIRM_KEY = "wallet.confirm_above_usd";
const DEFAULT_CONFIRM = 0.10;

// ======================= trava de custo =======================
export async function walletCheck(category, estimateUsd) {
  const { data, error } = await supabase.rpc("wallet_check", { cat: category, estimate_usd: estimateUsd });
  if (error) throw new Error(`Carteira: ${error.message}`);
  return data;
}

async function confirmThreshold() {
  const { data } = await supabase.from("settings").select("value").eq("key", CONFIRM_KEY).maybeSingle();
  const v = Number(data?.value?.value);
  return Number.isFinite(v) && v >= 0 ? v : DEFAULT_CONFIRM;
}

/**
 * Antes de uma chamada paga: confere o teto (bloqueia com explicação) e pede confirmação
 * quando a estimativa passa do limite de confirmação (ou sempre, para imagem/vídeo).
 * Resolve true para seguir; lança Error se bloqueado ou cancelado.
 */
export async function confirmCost({ label, category = "texto", estimateUsd, always = false }) {
  const chk = await walletCheck(category, estimateUsd);
  if (!chk.ok) throw new Error(`Bloqueado pela Carteira: ${chk.reason}.`);
  const need = always || category !== "texto" || estimateUsd >= await confirmThreshold();
  if (!need) return true;
  return new Promise((resolve, reject) => {
    const ok = h("button", { class: "btn-gold", type: "button" }, "Confirmar e gastar");
    const no = h("button", { class: "btn-ghost", type: "button" }, "Cancelar");
    const box = h("div", { class: "cost-modal", role: "dialog", "aria-modal": "true", "aria-label": "Confirmar custo" },
      h("div", { class: "card" },
        h("div", { class: "card-label" }, "Confirmar gasto"),
        h("p", {}, `${label} ≈ `, h("strong", {}, fmtUsd(estimateUsd))),
        h("p", { class: "small muted" }, `${CAT_LABEL[category]}: gasto no mês ${fmtUsd(chk.spent_usd)} de ${fmtUsd(chk.monthly_usd)}`,
          chk.per_call_usd != null ? ` · teto por chamada ${fmtUsd(chk.per_call_usd)}` : "", "."),
        h("p", { class: "small muted" }, "O custo real é registrado depois na Carteira."),
        h("div", { class: "ai-actions" }, ok, no)));
    const close = () => box.remove();
    ok.addEventListener("click", () => { close(); resolve(true); });
    no.addEventListener("click", () => { close(); reject(new Error("cancelado")); });
    document.body.append(box);
    ok.focus();
  });
}

// ======================= tela =======================
export async function renderWallet(main, ctx) {
  fill(main, h("div", { class: "nf-empty muted" }, "Carregando…"));
  const month = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit" }).format(new Date()) + "-01";
  const [{ data: prices }, { data: spent }, { data: sets }, { data: prods }, { data: chans }, keys, eng, limits] = await Promise.all([
    supabase.from("api_prices").select("*").order("provider").order("model").order("unit").order("variant"),
    supabase.from("wallet_monthly").select("*").eq("month", month),
    supabase.from("settings").select("key,value"),
    supabase.from("production_costs").select("*").gt("cost_usd", 0).order("cost_usd", { ascending: false }).limit(30),
    supabase.from("channel_costs").select("*").order("cost_usd", { ascending: false }),
    Promise.all([
      supabase.functions.invoke("ai", { body: { action: "carteira_status" } }).then((r) => r.data?.keys || {}).catch(() => ({})),
      supabase.functions.invoke("video", { body: { action: "status", provider: "minimax" } }).then((r) => r.data).catch(() => null),
      supabase.functions.invoke("imagem", { body: { action: "status", provider: "openai" } }).then((r) => r.data).catch(() => null),
    ]).then(([k, v, im]) => ({ ...k, ...(v ? { minimax: !!v.chave } : {}), ...(im ? { openai: !!im.chave } : {}) })),
    engineOnline() ? engineRequest("/health").catch(() => null) : Promise.resolve(null),
    Promise.all(["texto", "imagem", "video", "voz"].map((c) => supabase.rpc("wallet_limits", { cat: c }).then((r) => [c, r.data]))).then(Object.fromEntries),
  ]);
  const setting = (k) => (sets || []).find((r) => r.key === k)?.value?.value;
  const eleven = (sets || []).find((r) => r.key === "narracao.elevenlabs")?.value?.enabled === true;
  const provSpent = (p) => (spent || []).filter((r) => r.provider === p).reduce((s, r) => s + Number(r.cost_usd), 0);
  const keyState = (p) => p === "elevenlabs" ? (eng ? !!eng.keys?.elevenlabs : null) : (p in keys ? keys[p] : undefined);
  const uid = ctx.session.user.id;

  const saveSetting = async (key, value, msg) => {
    const { error } = await supabase.from("settings").upsert({ user_id: uid, key, value: { value } }, { onConflict: "user_id,key" });
    msg.className = error ? "small text-bad" : "small text-ok";
    msg.textContent = error ? `erro: ${error.message}` : "salvo ✓";
  };

  const limitRow = (cat) => {
    const k = LIMIT_KEYS[cat];
    if (!k) return null;
    const l = limits[cat] || {};
    const mIn = h("input", { type: "number", min: 0, max: 1000, step: 0.5, value: setting(k.monthly) ?? l.monthly_usd, "aria-label": `Teto mensal ${CAT_LABEL[cat]}` });
    const pIn = k.per_call && h("input", { type: "number", min: 0, max: 100, step: 0.1, value: setting(k.per_call) ?? l.per_call_usd ?? "", placeholder: "sem teto", "aria-label": `Teto por chamada ${CAT_LABEL[cat]}` });
    const msg = h("span", { class: "small" });
    const save = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar");
    save.addEventListener("click", async () => {
      const m = Number(mIn.value);
      if (!(m >= 0 && m <= 1000)) { msg.textContent = "valor inválido"; msg.className = "small text-bad"; return; }
      await saveSetting(k.monthly, m, msg);
      if (pIn && pIn.value !== "") await saveSetting(k.per_call, Number(pIn.value), msg);
    });
    const pct = l.monthly_usd ? Math.min(100, (Number(l.spent_usd) / Number(l.monthly_usd)) * 100) : 0;
    return h("div", { class: "wl-limit" },
      h("div", { class: "small" }, h("strong", {}, CAT_LABEL[cat]), ` · gasto no mês ${fmtUsd(Number(l.spent_usd || 0))} de ${fmtUsd(Number(l.monthly_usd || 0))}`),
      h("div", { class: `wl-bar${pct >= 100 ? " over" : ""}` }, h("span", { style: `width:${pct}%` })),
      h("div", { class: "nf-filters" },
        h("label", { class: "nf-select" }, h("span", {}, "Teto mensal (US$)"), mIn),
        pIn && h("label", { class: "nf-select" }, h("span", {}, "Teto por chamada (US$)"), pIn), save, msg));
  };

  const priceTable = (p) => {
    const rows = (prices || []).filter((r) => r.provider === p.id);
    if (!rows.length) return h("p", { class: "small muted" }, "Nenhum preço cadastrado.");
    return h("table", { class: "wl-prices" },
      h("thead", {}, h("tr", {}, ["Modelo", "Unidade", "US$", "Fonte"].map((t) => h("th", {}, t)))),
      h("tbody", {}, rows.map((r) => {
        const inp = h("input", { type: "number", min: 0, step: 0.0001, value: r.price_usd ?? "", placeholder: "sem preço", "aria-label": `Preço ${r.model} ${r.variant}` });
        const st = h("span", { class: "small" });
        inp.addEventListener("change", async () => {
          const v = inp.value === "" ? null : Number(inp.value);
          const { data, error } = await supabase.from("api_prices").update({ price_usd: v, checked_at: new Date().toISOString().slice(0, 10) }).eq("id", r.id).select("id");
          st.className = error || !data?.length ? "small text-bad" : "small text-ok";
          st.textContent = error ? error.message : data?.length ? "✓" : "não gravou";
        });
        return h("tr", { class: r.price_usd == null ? "wl-off" : "" },
          h("td", {}, r.model, r.variant ? h("div", { class: "muted" }, r.variant) : null),
          h("td", {}, UNIT_LABEL[r.unit] || r.unit, r.note ? h("div", { class: "muted" }, r.note) : null),
          h("td", {}, inp, " ", st, r.price_usd == null ? h("div", { class: "text-bad" }, "sem preço: chamadas bloqueadas") : null),
          h("td", {}, r.source_url ? h("a", { href: r.source_url, target: "_blank", rel: "noopener noreferrer", class: "link-gold" }, "página oficial") : "—",
            r.checked_at ? h("div", { class: "muted" }, `conferido em ${r.checked_at.split("-").reverse().join("/")}`) : null));
      })));
  };

  const confIn = h("input", { type: "number", min: 0, max: 10, step: 0.05, value: setting(CONFIRM_KEY) ?? DEFAULT_CONFIRM, "aria-label": "Confirmar acima de" });
  const confMsg = h("span", { class: "small" });
  const confSave = h("button", { class: "btn-ghost bd-copy", type: "button" }, "Salvar");
  confSave.addEventListener("click", () => saveSetting(CONFIRM_KEY, Math.max(0, Number(confIn.value) || 0), confMsg));

  fill(main,
    h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "Como a Carteira funciona"),
      h("p", { class: "small muted" }, "Nenhuma chamada paga sai sem passar por aqui: ",
        h("strong", {}, "estimativa antes"), ", confirmação (sempre para imagem e vídeo; para texto, acima do valor abaixo), ",
        h("strong", {}, "bloqueio acima do teto"), " e ", h("strong", {}, "registro do custo real"), " depois. Respostas em cache não custam nada."),
      h("p", { class: "small" }, "Quem calcula: ", h("span", { class: "who who-code" }, "Código"), " estimativas, tetos e somas (sem IA, sem custo)."),
      h("div", { class: "nf-filters" }, h("label", { class: "nf-select" }, h("span", {}, "Pedir confirmação de texto acima de (US$)"), confIn), confSave, confMsg)),
    h("h2", { class: "ai-group-title" }, "Conexões de IA"),
    h("p", { class: "small muted" }, "O padrão é manual (Gemini/ChatGPT/Google Imagens fora daqui, você anexa). Ligar um provedor só mostra os botões “Gerar com API” nas cenas; nada roda sozinho e toda chamada passa pela Carteira com a sua confirmação. A chave nunca aparece: só sim/não."),
    h("div", { class: "wl-grid" }, PROVIDERS.map((p) => {
      const k = keyState(p.id);
      const off = p.off && !eleven;
      return h("section", { class: `card wl-card${off ? " wl-off" : ""}` },
        h("h3", {}, p.name),
        h("div", { class: "wl-key" }, "Chave: ",
          k === true ? h("span", { class: "text-ok" }, "configurada ✓") : k === false ? h("span", { class: "text-bad" }, "não configurada")
            : k === undefined ? h("span", { class: "muted" }, "conferida quando a função de vídeo for publicada") : h("span", { class: "muted" }, "motor desconectado"),
          h("div", { class: "muted" }, p.where)),
        off && h("p", { class: "small text-bad" }, "Desligado (ElevenLabs desligado por padrão). Liga em Configurações → Narração."),
        h("p", { class: "small muted" }, p.faz),
        p.toggle && h("p", { class: "small" }, `Ligado: ${setting(p.toggle) === true ? "sim" : "não"}`),
        p.passos && h("details", { class: "ai-why" }, h("summary", {}, "Como ligar no futuro"), h("ol", { class: "ai-list small" }, p.passos.map((t) => h("li", {}, t)))),
        p.toggle ? (() => {
          const cb = h("input", { type: "checkbox" }); cb.checked = setting(p.toggle) === true;
          const st = h("span", { class: "small" });
          cb.addEventListener("change", () => saveSetting(p.toggle, cb.checked, st));
          return h("label", { class: "small" }, cb, " Ligado (mostra os botões “Gerar com API”; nada roda sozinho) ", st);
        })() : h("p", { class: "small" }, p.off ? "" : "Ligado (núcleo da Central)."),
        h("p", { class: "small" }, `Gasto no mês: ${fmtUsd(provSpent(p.id))}`),
        p.cats.filter((c) => LIMIT_KEYS[c] && (p.id !== "google" || c !== "texto")).map(limitRow),
        detalhes("Preços usados na estimativa (com fonte e data)", priceTable(p)));
    })),
    // B5: só informação. A trava de US$ 2 é por lote (segunda confirmação no "Gerar todas"); o acumulado não pede nada.
    h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "Imagens por produção (acumulado)"),
      (prods || []).some((p) => Number(p.imagem_usd) > 0)
        ? h("ul", { class: "ai-list small" }, prods.filter((p) => Number(p.imagem_usd) > 0)
            .sort((a, b) => Number(b.imagem_usd) - Number(a.imagem_usd))
            .map((p) => h("li", {}, h("a", { href: `#/producao?id=${p.production_id}`, class: "link-gold" }, p.title),
              ` · imagens: ${fmtUsd(Number(p.imagem_usd))}`)))
        : h("p", { class: "small muted" }, "Nenhuma imagem paga ainda."),
      h("p", { class: "small muted" }, "Só informação. Lote de imagens acima de US$ 2 pede uma segunda confirmação (você digita o nº de imagens).")),
    detalhes("Histórico: gasto por produção e por canal", h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "Gasto por produção"),
      (prods || []).length
        ? h("ul", { class: "ai-list small" }, prods.map((p) => h("li", {}, h("a", { href: `#/producao?id=${p.production_id}`, class: "link-gold" }, p.title),
            ` · este vídeo custou ${fmtUsd(Number(p.cost_usd))} (texto ${fmtUsd(Number(p.texto_usd))}, imagem ${fmtUsd(Number(p.imagem_usd))}, vídeo ${fmtUsd(Number(p.video_usd))}) · ${fmtInt(p.paid_calls)} chamadas`)))
        : h("p", { class: "small muted" }, "Nenhum gasto ligado a produções ainda (o registro por produção começa agora; gastos antigos ficam só no total do mês).")),
    h("div", { class: "card settings-card" },
      h("div", { class: "card-label" }, "Gasto por canal"),
      (chans || []).length
        ? h("ul", { class: "ai-list small" }, chans.map((c) => h("li", {}, `${c.name}: ${fmtUsd(Number(c.cost_usd))} em ${fmtInt(c.productions)} produções`)))
        : h("p", { class: "small muted" }, "Nenhum canal cadastrado."))));
}
