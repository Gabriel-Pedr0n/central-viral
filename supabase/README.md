# Supabase — Central Viral

- Projeto: `hsfpmimffnwzvnajkxkm` (São Paulo)
- URL: `https://hsfpmimffnwzvnajkxkm.supabase.co`

## Migrations
Ficam em `migrations/`, com o prefixo de versão igual ao registrado no banco
(`supabase_migrations.schema_migrations`). As duas primeiras (`0001_fundacao` e
`0002_is_admin_privado`) **já estão aplicadas**. Os arquivos existem só para versionamento.

Cada migration nova usa um número novo. Nunca edite uma migration que já foi aplicada.

## Tabelas atuais
| Tabela | Uso | RLS |
|---|---|---|
| `profiles` | papel `admin`/`membro` por usuário | lê/edita o próprio; admin vê todos |
| `settings` | preferências por usuário (sem segredos) | só o dono |
| `api_quota_log` | cota gasta por chamada (dia em fuso PT) | só admin; `service_role` ignora RLS |
| `api_quota_daily` (view) | soma por dia/API, % de 10.000 | herda o RLS da base |

## Chaves
- **Publishable key** (`sb_publishable_...`): pode ir no frontend (`portal/config.js`).
- **Secret / service_role**: **nunca** entra no repositório. Só em GitHub Secrets
  (coletor), Supabase Secrets (Edge Functions) ou `engine/.env` (ignorado pelo git).

## Edge Functions
Ficam em `functions/` (ainda vazio na Fase 0).
