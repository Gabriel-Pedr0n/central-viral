"""Testes do filtro de tutoriais (casos reais vistos na 1ª coleta). Rodar: python collector/test_tutorial_filter.py"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tutorial_filter import channel_reason, titles_reason  # noqa: E402

# --- nome/descrição: devem SAIR ---
assert channel_reason("Offscreen", "We teach you how to build a faceless YouTube channel using AI.")
assert channel_reason("Grow With Kaz", "Achieve Financial Freedom with Faceless YouTube and AI!")
assert channel_reason("Jyoti", "learn how to build, grow, and monetise your digital presence")
assert channel_reason("X", "Aprenda a ganhar dinheiro com canal dark sem aparecer")
assert channel_reason("X", "Cómo ganar dinero y monetizar tu canal")
assert channel_reason("Fanel", "t'accompagner à générer de vrais revenus grâce à YouTube")
assert channel_reason("Dr Ameen", "Let's Grow together, Convert Social Media into Cash")

# --- nome/descrição: devem FICAR (falsos positivos já vistos) ---
assert not channel_reason("The Faceless Files Ireland", "Turn off the lights. Every week we bring you true crime.")
assert not channel_reason("Nitesh Narrates", "Podcast with legendary people. Email: Nitesh@monetiscope.com")
assert not channel_reason("Islamic Stories", "history comes alive through cinematic historical documentaries")
assert not channel_reason("Shattered Seal", "we enter the tombs of the pharaohs and follow the evidence")
assert not channel_reason("X", "This channel is not affiliated with anyone. https://monetize.example.com")

# --- títulos de vídeo ---
tutorial_titles = [
    "How My Faceless Channel Made $300/day in 2 Weeks (Claude Only)",
    "Hey Claude, Build Me a $400/Day Faceless Channel",
    "Smaller Channels Are BREAKING YouTube",
    "Long AI Video Kaise Banaye (10 Min) Using Just 1 Click",
]
assert titles_reason(tutorial_titles)

history_titles = [
    "Who was buried in the FACELESS coffin of tomb KV55?",
    "Tutankhamun's BODY Revealed a TERRIFYING SECRET About His DEATH",
    "THE FALL OF CONSTANTINOPLE 1453 — History Short #faceless",
    "How Islam Spread in 30 Years: Rashidun Conquests Explained on a Map (AI Animated History)",
    "The Highest-Paid Actress on Earth Was Rejected 3 Times",
]
assert not titles_reason(history_titles)
assert not titles_reason(["How to Make Money"])  # poucos títulos: não decide

print("ok: filtro de tutoriais")
