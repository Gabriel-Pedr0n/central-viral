// Interface genérica de provedor de IMAGEM (prompt → imagem). Para adicionar Gemini ou outro:
// escreva um objeto com estas funções e registre em PROVIDERS. Carteira, Storage e ai_usage não mudam.
export interface GerarIn { prompt: string; model: string; quality: string; size: string }
export interface Gerada { bytes: Uint8Array; mime: string; usage: { input_text: number; input_image: number; output_image: number } | null }
export interface ImageProvider {
  id: string;                    // igual a api_prices.provider
  secret: string;                // nome da chave em Supabase Secrets
  promptMax: number;             // limite usado (sem limite oficial publicado: ver CLAUDE.md)
  // est: estimativa por imagem (US$) por qualidade, usada ANTES de gerar; o custo registrado é sempre pelos tokens medidos
  models: Record<string, { qualities: string[]; sizes: Record<string, string>; est: Record<string, number>; estFonte: string }>;
  gerar(key: string, p: GerarIn): Promise<Gerada>;
}

// 16:9 e 9:16 de verdade (lados múltiplos de 16, entre 655.360 e 8.294.400 pixels; aceitos pelos dois modelos segundo
// https://developers.openai.com/api/docs/api-reference/images/create, conferido em 21/12/2026).
const OPENAI_SIZES = { "16:9": "1536x864", "9:16": "864x1536" };

// OpenAI Images API (https://developers.openai.com/api/docs/guides/image-generation). Uma imagem por chamada.
const OPENAI: ImageProvider = {
  id: "openai",
  secret: "OPENAI_API_KEY",
  promptMax: 32000,
  models: {
    // padrão: o gpt-image-2 é descontinuado (desligamento em 10/02/2027)
    "gpt-image-2.6-flare": { qualities: ["low", "medium", "high"], sizes: OPENAI_SIZES,
      est: { low: 0.025, medium: 0.053, high: 0.2145 }, estFonte: "estimativa (ainda não medida)" },
    // descontinuado; estimativa = preço publicado em 1536×1024 (teto conhecido; 1536×864 não tem preço publicado)
    "gpt-image-2": { qualities: ["low", "medium", "high"], sizes: OPENAI_SIZES,
      est: { low: 0.005, medium: 0.041, high: 0.165 }, estFonte: "estimativa pelo preço publicado em 1536×1024" },
  },
  async gerar(key, p) {
    const r = await fetch("https://api.openai.com/v1/images/generations", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: p.model, prompt: p.prompt, size: p.size, quality: p.quality, n: 1 }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`OpenAI recusou (${r.status}): ${String(j?.error?.message ?? JSON.stringify(j)).slice(0, 300)}`);
    const b64 = j?.data?.[0]?.b64_json;
    if (!b64) throw new Error("OpenAI não devolveu a imagem");
    const bin = atob(b64); const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const u = j.usage;
    return { bytes, mime: "image/png", usage: u ? {
      input_text: Number(u.input_tokens_details?.text_tokens ?? u.input_tokens ?? 0),
      input_image: Number(u.input_tokens_details?.image_tokens ?? 0),
      output_image: Number(u.output_tokens ?? 0) } : null };
  },
};

export const PROVIDERS: Record<string, ImageProvider> = { openai: OPENAI };
