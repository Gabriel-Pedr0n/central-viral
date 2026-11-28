# Motor local (FastAPI)

Roda no seu PC, em `http://127.0.0.1:8865`, e só escuta no localhost. Mais adiante vai
cuidar de `yt-dlp`, `ffmpeg`, transcrição, Claude, ElevenLabs e renderização.

## Rodar
```powershell
powershell -ExecutionPolicy Bypass -File engine\run.ps1
```
Na primeira execução ele cria o `.venv` com **Python 3.12** e instala as dependências.

## Endpoints
- `GET /health`: status, versão, uptime e se o `ffmpeg`/`yt-dlp` foram encontrados no PATH.

## CORS
Só as origens de `ENGINE_ALLOWED_ORIGINS` podem chamar o motor (o padrão está em `app/config.py`).
O motor também responde ao preflight de *Private Network Access* do Chrome, que é o que
permite o portal no GitHub Pages falar com o `127.0.0.1`.

## Segredos
Ficam em `engine/.env`, que o git ignora. O modelo está em `.env.example`.
