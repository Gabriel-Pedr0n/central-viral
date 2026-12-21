// Interface genérica de provedor de IMAGEM (prompt → imagem). Para adicionar Gemini ou outro:
// escreva um objeto com estas funções e registre em PROVIDERS. Carteira, Storage e ai_usage não mudam.
export interface GerarIn { prompt: string; model: string; quality: string; size: string }
export interface Gerada { bytes: Uint8Array; mime: string; usage: { input_text: number; input_image: number; output_image: number } | null }
export interface ImageProvider {
  id: string;                    // igual a api_prices.provider
  secret: string;                // nome da chave em Supabase Secrets
  promptMax: number;             // limite usado (sem limite oficial publicado: ver CLAUDE.md)
  models: Record<string, { qualities: string[]; sizes: Record<string, string>; perImage: boolean }>;
  gerar(key: string, p: GerarIn): Promise<Gerada>;
}

const OPENAI_SIZES = { "16:9": "1536x1024", "9:16": "1024x1536", "1:1": "1024x1024" };

// OpenAI Images API (https://developers.openai.com/api/docs/guides/image-generation). Uma imagem por chamada.
const OPENAI: ImageProvider = {
  id: "openai",
  secret: "OPENAI_API_KEY",
  promptMax: 32000,
  models: {
    "gpt-image-2": { qualities: ["low", "medium", "high"], sizes: OPENAI_SIZES, perImage: true },
    "gpt-image-2.6-flare": { qualities: ["low", "medium", "high"], sizes: OPENAI_SIZES, perImage: false },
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
