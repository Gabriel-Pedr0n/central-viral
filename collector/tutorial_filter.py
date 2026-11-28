"""Detecta canais de tutorial/"negócio de YouTube" (criar canal, monetizar, ganhar dinheiro).

Dois estágios:
  1. channel_reason(): nome + descrição do canal contra termos FORTES.
     Um único termo basta.
  2. titles_reason(): títulos dos vídeos contra termos FORTES + sinais de
     tutorial. O canal sai se TITLE_RATIO ou mais dos títulos baterem.

Os termos são aplicados em texto minúsculo e sem acentos.
"""
from __future__ import annotations

import re
import unicodedata

TITLE_RATIO = 0.30
MIN_TITLES = 3

# Termos de negócio de YouTube: bastam no nome/descrição.
_STRONG = [
    # EN
    r"faceless (youtube|channel|channels|video|videos|niche|niches|shorts|business|content)",
    r"youtube automation", r"cash ?cow",
    r"(make|making|earn|earned|earning|made) (money|\$)", r"earn online", r"passive income", r"side hustle", r"financial freedom",
    r"\bmoneti[sz]\w* (your|a|my|the|on|youtube|channel|videos?|content|digital)",
    r"(youtube|channel|get|getting|got|before|without|for) moneti[sz]",
    r"online earning", r"high rpm",
    r"grow (your|a|my) (youtube|channel)", r"youtube (growth|strategy|strategist|tips|course|coach)",
    r"start (a|your) (faceless |youtube )*channel", r"become (a )?youtuber",
    r"(ai|a\.i\.) (tutorials?|tools? (review|tutorial)|automation|influencers?|video generator)",
    r"content creation (business|tips|course)",
    r"learn (&|and) earn", r"creat(e|ing) with ai", r"ai (video |content )?(platform|creators?|bootcamp)",
    r"(built|made) for creators", r"for creators", r"social media into cash", r"runs on ai",
    # ES
    r"ganar dinero", r"ingresos pasivos", r"canal(es)? sin (mostrar|cara)", r"sin mostrar (la )?cara",
    r"automatizacion (de|en) youtube", r"crecer en youtube", r"crear (un|tu) canal",
    r"\bmonetizar (tu|un|el|mi) canal", r"monetizacion (en|de) youtube",
    # PT
    r"ganhar dinheiro", r"renda (extra|passiva)", r"canal dark", r"sem aparecer", r"crescer no youtube",
    r"criar (um|seu) canal", r"automacao (no|do|de) youtube",
    r"\bmonetizar (seu|o|um|meu) canal", r"monetizacao (no|do|de) youtube",
    # FR
    r"lancer (une|ta|votre) chaine", r"generer (de vrais )?revenus", r"chaine youtube a \d",
    # Hinglish (muito comum nesses canais)
    r"paise kaise kamaye", r"kaise banaye", r"youtube par grow",
]

# Sinais de tutorial: só contam nos títulos dos vídeos (proporção).
_TUTORIAL = [
    r"how (to|i) (make|create|start|build|edit|use|get|clone|automate|made|built|found)",
    r"full (tutorial|course|workflow|method|automation)", r"step[- ]by[- ]step", r"complete (course|tutorial|guide)",
    r"(free|0\$|\$0) (ai|tool|tools|method|skill|plugin)", r"(with|using) (ai|claude|chatgpt|gemini|capcut|higgsfield|google flow)",
    r"\$\s?\d[\d,.]*\s?k?\s?(/|per |a )(day|month|mo)\b", r"\d+k?\s?views? in \d+ (days|weeks|months)",
    r"niches? (to start|worth|blowing up|ideas)", r"\bniche\b.*\b20\d\d\b",
    r"como (fazer|criar|ganhar)", r"como (hacer|crear|ganar)",
    # dicas de "como crescer no YouTube"
    r"youtube (niches?|seo|tips|trends|keywords|journey|algorithm)", r"channel (tips|ideas|reach|identity|growth)",
    r"demoneti[sz]", r"watch ?(time|hours)", r"(get|gain|grow) (more )?(views|subscribers|subs)\b",
]

_STRONG_RE = re.compile("|".join(f"(?:{p})" for p in _STRONG))
_ANY_RE = re.compile("|".join(f"(?:{p})" for p in _STRONG + _TUTORIAL))


_LINKS = re.compile(r"\S+@\S+|https?://\S+|www\.\S+")


def normalize(text: str | None) -> str:
    """Minúsculo, sem acentos, sem e-mails/URLs (domínios como 'monetiscope.com' davam falso positivo)."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = _LINKS.sub(" ", text.lower())
    return re.sub(r"\s+", " ", text)


def channel_reason(title: str | None, description: str | None) -> str | None:
    m = _STRONG_RE.search(normalize(f"{title or ''} {description or ''}"))
    return f"tutorial: nome/descrição contém '{m.group(0)}'" if m else None


def titles_reason(titles: list[str]) -> str | None:
    titles = [t for t in titles if t]
    if len(titles) < MIN_TITLES:
        return None
    hits = sum(1 for t in titles if _ANY_RE.search(normalize(t)))
    ratio = hits / len(titles)
    if ratio >= TITLE_RATIO:
        return f"tutorial: {hits}/{len(titles)} títulos de vídeo parecem tutorial ({ratio:.0%})"
    return None
