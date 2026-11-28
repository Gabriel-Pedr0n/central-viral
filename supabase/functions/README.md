# Edge Functions

Uma pasta por função. As chaves vêm dos Supabase Secrets (`supabase secrets set ...`) e nunca do código.

## `ai`: única porta do portal para o Claude
- **Autenticação:** `verify_jwt` está ligado. A função também valida o usuário com `auth.getUser`. Sem login, a resposta é 401.
- **Segredo:** `ANTHROPIC_API_KEY`, guardado nos Supabase Secrets. As variáveis `SUPABASE_URL`, `SUPABASE_ANON_KEY` e `SUPABASE_SERVICE_ROLE_KEY` o runtime já fornece.
- **Modelo:** `claude-sonnet-5-5`, com esforço `medium` e saída JSON por schema (`output_config.format`). Não há fallback de modelo: uma recusa volta como `status: "recusado"`.
- **Ferramentas:** `cacar_tema` (20 pautas) e `dobra_nicho` (cerca de 12 variações).
- **Dados:** o portal manda só parâmetros. A função lê `video_outliers`/`channel_metrics` com o JWT do usuário, então o RLS vale. Títulos de terceiros vão em `<dados>`, e o prompt manda tratá-los só como dados.
- **Cache:** a tabela `ai_results` guarda o hash de (ferramenta, parâmetros, ids dos outliers, versão do prompt, modelo). A mesma pergunta não é paga de novo. Com `force: true`, a função gera de novo.
- **Custo:** a tabela `ai_usage` recebe 1 linha por chamada. O custo segue o preço do modelo: US$ 2 por 1M de tokens de entrada e US$ 10 por 1M de saída.
- **Trava de gasto:** fica em `settings`, nas chaves `ai.monthly_budget_usd` (padrão 3) e `ai.daily_calls` (padrão 30). Dá para editar no portal, em Configurações.

Deploy: pelo MCP do Supabase, ou `supabase functions deploy ai`.
