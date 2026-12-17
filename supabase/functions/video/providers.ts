// Interface genérica de provedor de vídeo (imagem → vídeo). Para adicionar Veo, Higgsfield ou outro:
// escreva um objeto com estas funções e registre em PROVIDERS. O resto (Carteira, video_jobs, Storage) não muda.
export interface CriarIn { imageUrl: string; prompt: string; duration: number; resolution: string; audio: boolean; model: string }
export interface Consulta { status: "na_fila" | "gerando" | "pronto" | "falhou"; url?: string; error?: string }
export interface VideoProvider {
  id: string;                       // igual a api_prices.provider
  secret: string;                   // nome da chave em Supabase Secrets
  promptMax: number;                // limite oficial de caracteres do prompt
  models: Record<string, { resolutions: string[]; minS: number; maxS: number }>;
  criar(key: string, p: CriarIn): Promise<string>;      // devolve o id da tarefa
  consultar(key: string, taskId: string): Promise<Consulta>;
}

// MiniMax (API oficial V2, https://platform.minimax.io/docs/api-reference/video-generation-v2-create.md)
const MINIMAX: VideoProvider = {
  id: "minimax",
  secret: "MINIMAX_API_KEY",
  promptMax: 7000,
  models: {
    "MiniMax-H3-Lite": { resolutions: ["768P"], minS: 4, maxS: 15 },
    "MiniMax-H3": { resolutions: ["768P", "2K"], minS: 4, maxS: 15 },
  },
  async criar(key, p) {
    const r = await fetch("https://api.minimax.io/v2/video_generation", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: p.model,
        content: [
          { type: "text", text: p.prompt },
          { type: "image_url", image_url: { url: p.imageUrl }, role: "first_frame" },
        ],
        duration: p.duration,
        resolution: p.resolution,
        generate_audio: p.audio,
      }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok || !j.task_id) throw new Error(`MiniMax recusou (${r.status}): ${JSON.stringify(j).slice(0, 300)}`);
    return String(j.task_id);
  },
  async consultar(key, taskId) {
    const r = await fetch(`https://api.minimax.io/v2/query/video_generation/${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(`MiniMax consulta (${r.status}): ${JSON.stringify(j).slice(0, 300)}`);
    const t = j.task ?? j;
    const st = String(t.status ?? "");
    if (st === "succeeded") return { status: "pronto", url: t.content?.url };
    if (st === "failed" || st === "cancelled") return { status: "falhou", error: JSON.stringify(t.error ?? t).slice(0, 500) };
    return { status: st === "running" ? "gerando" : "na_fila" };
  },
};

export const PROVIDERS: Record<string, VideoProvider> = { minimax: MINIMAX };
