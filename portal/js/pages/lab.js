// Laboratório de Clonagem (página de espera até a Fase 2): mostra a referência escolhida pelos botões "Clonar".
// Nenhuma chamada paga aqui. Na Fase 2 entram a Ficha DNA (vídeo) e o Plano de canal PT-BR (canal).
import { supabase } from "../supabase.js";
import { h, fill, fmtCompact, fmtInt, fmtClock, timeAgo } from "../dom.js";
import { categoryLabel, flagImg } from "../labels.js";
import { fmtAge } from "./niche-finder.js";

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

function policy() {
  return h("div", { class: "card settings-card" },
    h("div", { class: "card-label" }, "Política de originalidade"),
    h("p", { class: "small muted" },
      "Clonar = extrair o formato (ideia, estrutura, ritmo, estética, técnica) e produzir uma versão original em PT-BR: ",
      "roteiro novo com palavras próprias, visual feito por nós e narração própria. Tradução/dublagem de vídeo de terceiros não é um modo do sistema; ",
      "frames e transcrições da referência ficam só no motor local, para análise."));
}

function waiting(kind) {
  return h("div", { class: "card soon" },
    h("div", { class: "soon-icon", "aria-hidden": "true" }, "⚛"),
    h("h2", {}, kind === "video" ? "Ficha DNA do vídeo" : "Plano de canal PT-BR"),
    h("p", { class: "muted" }, "Em construção: a análise chega na Fase 2 da Central Viral v2. ",
      kind === "video"
        ? "O motor vai ler o vídeo só para análise local e a IA vai montar a Ficha DNA (ideia, estrutura, ritmo, estética, áudio, thumbnail, título)."
        : "O sistema vai ler os vídeos mais vistos e mais recentes do canal e propor um canal brasileiro original (nomes, posicionamento, Bíblia Visual, 20 ideias e calendário)."));
}

export async function renderLab(main, ctx) {
  const video = ctx.params?.get("video");
  const canal = ctx.params?.get("canal");
  if (video && VIDEO_ID.test(video)) {
    fill(main, h("div", { class: "nf-empty muted" }, "Carregando a referência…"));
    const { data: v } = await supabase.from("videos")
      .select("id,title,thumbnail_url,duration_s,is_short,published_at,view_count,channel_id").eq("id", video).maybeSingle();
    const { data: ch } = v?.channel_id
      ? await supabase.from("channel_metrics").select("id,title,lang,yt_category,subscriber_count,hidden_subscriber_count,age_days").eq("id", v.channel_id).maybeSingle()
      : { data: null };
    const url = `https://www.youtube.com/watch?v=${encodeURIComponent(video)}`;
    fill(main,
      h("div", { class: "card bd-head" },
        h("a", { href: url, target: "_blank", rel: "noopener noreferrer" },
          h("img", { class: "bd-head-img", src: v?.thumbnail_url || `https://i.ytimg.com/vi/${encodeURIComponent(video)}/hqdefault.jpg`, alt: "", referrerpolicy: "no-referrer" })),
        h("div", { class: "bd-head-body" },
          h("div", { class: "card-label" }, "Referência: vídeo"),
          h("h2", { class: "bd-title" }, v?.title || video),
          h("div", { class: "muted small" }, [
            ch?.title, v?.duration_s && fmtClock(v.duration_s), v?.is_short && "Short",
            v?.view_count != null && `${fmtCompact(v.view_count)} views`, v?.published_at && timeAgo(v.published_at),
            ch?.age_days != null && `canal criado há ${fmtAge(ch.age_days)}`,
          ].filter(Boolean).join(" · ")),
          h("div", { class: "bd-head-actions" },
            h("a", { class: "btn-ghost", href: url, target: "_blank", rel: "noopener noreferrer" }, "Abrir no YouTube"),
            h("a", { class: "btn-ghost", href: `#/desmontar-video?video=${encodeURIComponent(video)}` }, "Desmontar (já disponível)"),
            ch && h("a", { class: "btn-ghost", href: `#/laboratorio-de-clonagem?canal=${encodeURIComponent(ch.id)}` }, "Clonar o canal")))),
      waiting("video"), policy());
    return;
  }
  if (canal && CHANNEL_ID.test(canal)) {
    fill(main, h("div", { class: "nf-empty muted" }, "Carregando a referência…"));
    const { data: c } = await supabase.from("channel_metrics")
      .select("id,title,thumbnail_url,lang,yt_category,subscriber_count,hidden_subscriber_count,view_count,video_count,age_days,lifetime_views_per_day,views_per_day,top_videos,format")
      .eq("id", canal).maybeSingle();
    const url = `https://www.youtube.com/channel/${encodeURIComponent(canal)}`;
    fill(main,
      h("div", { class: "card bd-head" },
        c?.thumbnail_url && h("img", { class: "bd-head-img", src: c.thumbnail_url, alt: "", referrerpolicy: "no-referrer" }),
        h("div", { class: "bd-head-body" },
          h("div", { class: "card-label" }, "Referência: canal"),
          h("h2", { class: "bd-title" }, c?.title || canal, " ", c && flagImg(c.lang)),
          c && h("div", { class: "muted small" }, [
            categoryLabel(c.yt_category),
            c.hidden_subscriber_count ? "inscritos ocultos" : `${fmtCompact(c.subscriber_count)} inscritos`,
            `${fmtCompact(c.view_count)} views`, `${fmtInt(c.video_count)} vídeos`,
            c.age_days != null && `criado há ${fmtAge(c.age_days)}`,
            c.views_per_day != null && `${fmtCompact(c.views_per_day)} views/dia`,
          ].filter(Boolean).join(" · ")),
          h("div", { class: "bd-head-actions" },
            h("a", { class: "btn-ghost", href: url, target: "_blank", rel: "noopener noreferrer" }, "Abrir no YouTube"),
            h("a", { class: "btn-ghost", href: `#/niche-finder?canal=${encodeURIComponent(canal)}` }, "Ver no Niche Finder")),
          (c?.top_videos || []).length > 0 && h("div", { class: "small" }, "Vídeos mais vistos: ",
            c.top_videos.map((v) => h("a", { class: "link-gold", href: `#/laboratorio-de-clonagem?video=${encodeURIComponent(v.id)}`, title: v.title },
              `${(v.title || v.id).slice(0, 40)}… `))))),
      waiting("canal"), policy());
    return;
  }
  fill(main,
    h("div", { class: "card soon" },
      h("div", { class: "soon-icon", "aria-hidden": "true" }, "⚛"),
      h("h2", {}, "Laboratório de Clonagem"),
      h("p", { class: "muted" }, "Escolha uma referência pelos botões “Clonar canal” ou “Clonar vídeo” no Niche Finder, em Recentes bombando, Vídeos Virais, Ideias Salvas ou Desmontar Vídeo. ",
        "A análise (Ficha DNA e Plano de canal PT-BR) chega na Fase 2.")),
    policy());
}
